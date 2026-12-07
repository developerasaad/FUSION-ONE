#!/usr/bin/env bun
// Copyright (c) 2026 developerasaad
// All rights reserved.

// ─────────────────────────────────────────────────────────────────────────────
// FUSION ONE WhatsApp template operator tool — CLI entry. Phase 6, mandate §40.
//
// Operator-only, run by hand, exits when done. Meta is the AUTHORITY for
// template existence and approval status; this tool only inspects (check) and,
// on EXPLICIT operator request, provisions missing templates. It never:
//   - touches the FUSION ONE database (PostgreSQL) or updates any app table;
//   - calls application runtime APIs;
//   - runs on server startup or automatically in deployment;
//   - deletes templates or replaces/recreates existing ones;
//   - substitutes or upgrades the configured Graph API version.
// The application runtime NEVER consults this tool.
//
// Exit codes: 0 success · 1 error · 2 usage.
// ─────────────────────────────────────────────────────────────────────────────

import { resolve } from "node:path";
import {
  DEFAULT_ENV_FILE_PATH,
  loadEnvFile,
  mergeEnv,
  REQUIRED_ENV_VARS,
  resolveRequiredEnv,
} from "./env.ts";
import {
  DEFAULT_MANIFEST_PATH,
  loadManifestFile,
  type TemplateManifest,
  type TemplateManifestEntry,
} from "./manifest.ts";
import {
  matchAllEntries,
  matchEntry,
  summarizeStatuses,
  countUnmatchedMetaTemplates,
  type EntryMatchResult,
  type MetaTemplateSummary,
} from "./match.ts";
import {
  buildCreatePayload,
  createTemplate,
  describeError,
  isDuplicateTemplateError,
  listTemplates,
  type MetaConfig,
} from "./meta.ts";

const USAGE = `FUSION ONE WhatsApp template operator tool (mandate §40)

Meta is the authority for template existence and approval. This tool only
inspects and — when explicitly asked — provisions missing templates. It never
touches the FUSION ONE database, never calls application runtime APIs, never
deletes templates, never replaces existing ones, and never runs automatically.

Usage:
  bun run index.ts [options]

Actions (default: check):
  (default)              Check: list every manifest entry's current Meta
                         status by exact template name + language.
  --create-missing       Create ONLY entries whose exact name+language is
                         absent from Meta. Existing templates are never
                         modified. Meta is re-read after each create.
  --create <logicalKey>  Create exactly this manifest entry; errors out if
                         it already exists on Meta (never replaces).

Options:
  --dry-run              Print the exact create payload(s) instead of sending
                         them (credentials are still required to determine
                         what is missing).
  --manifest <path>      Manifest path (default: the canonical manifest at
                         <repo>/server/internal/domain/messages/templates.json,
                         resolved relative to this tool).
  --env-file <path>      KEY=VALUE env file (default: <repo>/server/.env when
                         it exists). Real environment variables win.
  -h, --help             Show this help.

Environment (required; missing names are reported, values are NEVER printed):
  META_ACCESS_TOKEN   Meta system-user access token
  WHATSAPP_WABA_ID        WhatsApp Business Account id
  WHATSAPP_GRAPH_VERSION  Graph API version, used EXACTLY as configured
                          (never substituted or upgraded), e.g. v21.0

Reported statuses: APPROVED, PENDING, REJECTED, MISSING (no exact name+
language on Meta), or OTHER-STATUS:<raw Meta status> (e.g. PAUSED, DISABLED,
ARCHIVED, PENDING_DELETION, IN_APPEAL, LIMIT_EXCEEDED, DELETED).

Exit codes: 0 success · 1 error (missing env, manifest invalid, Meta failure)
· 2 usage error`;

// ─── CLI argument parsing (pure) ─────────────────────────────────────────────

export interface CliOptions {
  action: "check" | "create-missing" | "create";
  createKey: string | null;
  manifestPath: string | null;
  envFilePath: string | null;
  dryRun: boolean;
  help: boolean;
}

export type CliParseResult = { ok: true; options: CliOptions } | { ok: false; error: string };

const VALUE_OPTIONS = new Set(["--create", "--manifest", "--env-file"]);

export function parseCliArgs(argv: readonly string[]): CliParseResult {
  const options: CliOptions = {
    action: "check",
    createKey: null,
    manifestPath: null,
    envFilePath: null,
    dryRun: false,
    help: false,
  };
  const chooseAction = (action: "create-missing" | "create"): string | null => {
    if (options.action !== "check") {
      return "--create-missing and --create are mutually exclusive — pick one";
    }
    options.action = action;
    return null;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) break;
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      return { ok: true, options };
    }
    if (!arg.startsWith("--")) {
      return { ok: false, error: `unexpected argument "${arg}" — options start with -- (see --help)` };
    }
    let key = arg;
    let inlineValue: string | null = null;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      key = arg.slice(0, eq);
      inlineValue = arg.slice(eq + 1);
    }
    if (key === "--dry-run") {
      if (inlineValue !== null) return { ok: false, error: "option --dry-run does not take a value" };
      options.dryRun = true;
      continue;
    }
    if (key === "--create-missing") {
      if (inlineValue !== null) return { ok: false, error: "option --create-missing does not take a value" };
      const problem = chooseAction("create-missing");
      if (problem !== null) return { ok: false, error: problem };
      continue;
    }
    if (VALUE_OPTIONS.has(key)) {
      let value = inlineValue;
      if (value === null) {
        value = argv[++i] ?? null;
      }
      if (value === null || value === "") {
        return { ok: false, error: `option ${key} requires a non-empty value (usage: ${key} <value>)` };
      }
      if (key === "--create") {
        const problem = chooseAction("create");
        if (problem !== null) return { ok: false, error: problem };
        options.createKey = value;
      } else if (key === "--manifest") {
        options.manifestPath = value;
      } else {
        options.envFilePath = value;
      }
      continue;
    }
    return { ok: false, error: `unknown option "${key}" — see --help` };
  }
  return { ok: true, options };
}

// ─── Output helpers ──────────────────────────────────────────────────────────

function printStatusTable(results: readonly EntryMatchResult[]): void {
  const rows = results.map((r) => ({
    key: r.entry.logicalKey,
    name: r.entry.metaTemplateName,
    lang: r.entry.language,
    status: r.matches.length > 1 ? `${r.status} (${r.matches.length} exact matches)` : r.status,
  }));
  const widthKey = Math.max("logicalKey".length, ...rows.map((r) => r.key.length)) + 2;
  const widthName = Math.max("metaTemplateName".length, ...rows.map((r) => r.name.length)) + 2;
  const widthLang = Math.max("language".length, ...rows.map((r) => r.lang.length)) + 2;
  console.log(`${"logicalKey".padEnd(widthKey)}${"metaTemplateName".padEnd(widthName)}${"language".padEnd(widthLang)}status`);
  console.log("-".repeat(widthKey + widthName + widthLang + "status".length));
  for (const row of rows) {
    console.log(`${row.key.padEnd(widthKey)}${row.name.padEnd(widthName)}${row.lang.padEnd(widthLang)}${row.status}`);
  }
}

function printSummary(results: readonly EntryMatchResult[], metaTemplates: readonly MetaTemplateSummary[]): void {
  const parts = summarizeStatuses(results).map((s) => `${s.count} ${s.status}`);
  const entriesWord = results.length === 1 ? "entry" : "entries";
  console.log(`\nSummary: ${parts.join(" · ")} — ${results.length} manifest ${entriesWord} checked, ${metaTemplates.length} template(s) listed on Meta.`);
  const unmatched = countUnmatchedMetaTemplates(results, metaTemplates);
  if (unmatched > 0) {
    console.log(`${unmatched} Meta template(s) are not in the manifest — left untouched (this tool never deletes or modifies existing templates).`);
  }
}

// ─── Meta access (list with error handling) ─────────────────────────────────

async function listFromMeta(cfg: MetaConfig): Promise<MetaTemplateSummary[] | null> {
  try {
    return await listTemplates(cfg);
  } catch (err) {
    console.error(`Error: listing templates from Meta failed — ${describeError(err)}`);
    return null;
  }
}

// ─── Create flow (idempotent, race-tolerant) ────────────────────────────────

type ProvisionOutcome = "created" | "already-existed" | "dry-run" | "failed";

async function provisionEntry(
  cfg: MetaConfig,
  manifest: TemplateManifest,
  entry: TemplateManifestEntry,
  dryRun: boolean,
): Promise<ProvisionOutcome> {
  const payload = buildCreatePayload(entry, manifest.sharedConstants);
  if (dryRun) {
    console.log(`\n[dry-run] ${entry.logicalKey} — would POST /${cfg.graphVersion}/${cfg.wabaId}/message_templates with:`);
    console.log(JSON.stringify(payload, null, 2));
    return "dry-run";
  }
  console.log(`\nCreating ${entry.logicalKey} (${entry.metaTemplateName} / ${entry.language}) …`);
  let created = false;
  let duplicateRace = false;
  try {
    const result = await createTemplate(cfg, payload);
    created = true;
    const extras = result.status !== undefined ? `, reported status ${result.status}` : "";
    console.log(`  Created on Meta — id ${result.id}${extras}.`);
  } catch (err) {
    if (isDuplicateTemplateError(err)) {
      duplicateRace = true;
      console.log("  Meta reports this name+language already exists (duplicate-create race) — re-reading Meta for the actual status.");
    } else {
      console.error(`  Create failed — ${describeError(err)}`);
    }
  }
  // Re-read Meta after EVERY create attempt: idempotent verification and
  // duplicate-create race tolerance. Meta stays the authority.
  let currentStatus: string | null = null;
  try {
    const fresh = await listTemplates(cfg);
    currentStatus = matchEntry(entry, fresh).status;
  } catch (err) {
    console.error(`  Re-reading Meta failed — ${describeError(err)}`);
  }
  if (currentStatus !== null) {
    console.log(`  Meta status now: ${currentStatus}`);
  }
  if (created) return "created";
  if (currentStatus !== null && currentStatus !== "MISSING") {
    if (!duplicateRace) {
      console.log("  (The create call failed, but the template exists on Meta — nothing else will be done; reporting its actual status.)");
    }
    return "already-existed";
  }
  return "failed";
}

// ─── Actions ────────────────────────────────────────────────────────────────

async function runCheck(cfg: MetaConfig, manifest: TemplateManifest): Promise<number> {
  const meta = await listFromMeta(cfg);
  if (meta === null) return 1;
  const results = matchAllEntries(manifest.entries, meta);
  console.log("");
  printStatusTable(results);
  printSummary(results, meta);
  return 0;
}

async function runCreateMissing(cfg: MetaConfig, manifest: TemplateManifest, dryRun: boolean): Promise<number> {
  const meta = await listFromMeta(cfg);
  if (meta === null) return 1;
  const results = matchAllEntries(manifest.entries, meta);
  console.log("\nCurrent state:");
  printStatusTable(results);
  const missing = results.filter((r) => r.status === "MISSING");
  if (missing.length === 0) {
    console.log("\nNothing to create — every manifest entry already exists on Meta (exact name + language).");
    printSummary(results, meta);
    return 0;
  }
  const entriesWord = missing.length === 1 ? "entry is" : "entries are";
  console.log(`\n${missing.length} manifest ${entriesWord} MISSING on Meta. Existing templates are never touched.`);
  let failures = 0;
  for (const result of missing) {
    const outcome = await provisionEntry(cfg, manifest, result.entry, dryRun);
    if (outcome === "failed") failures += 1;
  }
  if (dryRun) {
    console.log(`\n[dry-run] ${missing.length} create payload(s) printed above — nothing was sent to Meta.`);
    return 0;
  }
  const finalMeta = await listFromMeta(cfg);
  if (finalMeta !== null) {
    const finalResults = matchAllEntries(manifest.entries, finalMeta);
    console.log("\nFinal state:");
    printStatusTable(finalResults);
    printSummary(finalResults, finalMeta);
  }
  if (failures > 0) {
    console.error(`\n${failures} create attempt(s) failed — see the errors above. This tool is idempotent: fix the cause and re-run.`);
    return 1;
  }
  return 0;
}

async function runCreateOne(cfg: MetaConfig, manifest: TemplateManifest, options: CliOptions): Promise<number> {
  const key = options.createKey;
  if (key === null) {
    console.error("Error: --create requires a logical key (usage: --create <logicalKey>).");
    return 2;
  }
  const entry: TemplateManifestEntry | undefined = manifest.entries.find((e) => e.logicalKey === key);
  if (entry === undefined) {
    console.error(`Error: unknown logical key "${key}". Known keys: ${manifest.entries.map((e) => e.logicalKey).join(", ")}`);
    return 1;
  }
  const meta = await listFromMeta(cfg);
  if (meta === null) return 1;
  const existing = matchEntry(entry, meta);
  if (existing.status !== "MISSING") {
    console.error(`Error: ${entry.logicalKey} (${entry.metaTemplateName} / ${entry.language}) already exists on Meta with status ${existing.status}.`);
    console.error("This tool never replaces or recreates existing templates — Meta is the authority. Nothing was changed.");
    return 1;
  }
  console.log(`\n${entry.logicalKey} is MISSING on Meta.`);
  const outcome = await provisionEntry(cfg, manifest, entry, options.dryRun);
  if (outcome === "dry-run") {
    console.log("\n[dry-run] Nothing was sent to Meta.");
    return 0;
  }
  return outcome === "failed" ? 1 : 0;
}

// ─── Main ───────────────────────────────────────────────────────────────────

export async function main(argv: readonly string[]): Promise<number> {
  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    console.error(`Error: ${parsed.error}\n`);
    console.error(USAGE);
    return 2;
  }
  const options = parsed.options;
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  // 1. Manifest — the canonical contract, read by path only.
  const manifestPath = options.manifestPath !== null ? resolve(process.cwd(), options.manifestPath) : DEFAULT_MANIFEST_PATH;
  const manifestResult = await loadManifestFile(manifestPath);
  if (!manifestResult.ok) {
    console.error(`Error: manifest failed to load or validate: ${manifestPath}`);
    for (const problem of manifestResult.errors) console.error(`  - ${problem}`);
    return 1;
  }
  const manifest = manifestResult.manifest;

  // 2. Environment — env file only fills gaps; the real environment wins;
  //    values are never printed (missing variables are named only).
  const envFilePath = options.envFilePath !== null ? resolve(process.cwd(), options.envFilePath) : DEFAULT_ENV_FILE_PATH;
  const envFile = await loadEnvFile(envFilePath);
  if (options.envFilePath !== null && !envFile.exists) {
    console.error(`Error: --env-file not found: ${envFilePath}`);
    return 1;
  }
  const resolvedEnv = resolveRequiredEnv(mergeEnv(envFile.vars, process.env));
  if (!resolvedEnv.ok) {
    if ("invalidGraphVersion" in resolvedEnv) {
      console.error('Error: WHATSAPP_GRAPH_VERSION does not match the Meta Graph API version format (expected something like "v21.0").');
      console.error("This tool uses the configured Graph API version EXACTLY and never substitutes or upgrades it — fix the value and re-run.");
      return 1;
    }
    console.error(`Error: missing required environment variables: ${resolvedEnv.missing.join(", ")}`);
    console.error(
      `Required: ${REQUIRED_ENV_VARS.join(", ")}. Set them in the environment or in a KEY=VALUE env file ` +
        `(this run: ${envFile.exists ? envFilePath : "no env file loaded"}; ` +
        `default env file: ${DEFAULT_ENV_FILE_PATH} when it exists). Values are never printed.`,
    );
    return 1;
  }

  const cfg: MetaConfig = {
    accessToken: resolvedEnv.env.accessToken,
    wabaId: resolvedEnv.env.wabaId,
    graphVersion: resolvedEnv.env.graphVersion,
  };

  console.log("FUSION ONE WhatsApp template operator tool — Meta is the authority; this tool only inspects/provisions.");
  console.log(`Manifest: ${manifestPath} (${manifest.entries.length} template${manifest.entries.length === 1 ? "" : "s"})`);
  console.log(`Env file: ${envFile.exists ? `${envFilePath}${options.envFilePath !== null ? "" : " (default)"}` : "none"}`);
  console.log(`Meta Graph API: ${cfg.graphVersion} (used exactly as configured — never substituted) · WABA: ${cfg.wabaId}`);

  if (options.action === "create") {
    return runCreateOne(cfg, manifest, options);
  }
  if (options.action === "create-missing") {
    return runCreateMissing(cfg, manifest, options.dryRun);
  }
  return runCheck(cfg, manifest);
}

// Entry point — only when executed directly (never when imported by tests).
if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(`Error: unexpected failure — ${describeError(err)}`);
      process.exitCode = 1;
    });
}
