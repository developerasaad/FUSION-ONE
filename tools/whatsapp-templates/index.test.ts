// Copyright (c) 2026 developerasaad
// All rights reserved.

// ─────────────────────────────────────────────────────────────────────────────
// Unit tests for the PURE parts of the FUSION ONE WhatsApp template operator
// tool (mandate §40): manifest loading/validation, exact name+language
// matching, status classification, the Meta create-payload builder, env-file
// parsing/resolution, duplicate-create race detection, and CLI parsing.
// NO test performs a network call to Meta or reads the database.
// Run with: bun test
// ─────────────────────────────────────────────────────────────────────────────

import { beforeAll, afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MANIFEST_PATH,
  loadManifestFile,
  parseManifest,
  type TemplateManifestEntry,
} from "./manifest.ts";
import {
  classifyStatus,
  countUnmatchedMetaTemplates,
  findExactMatches,
  matchAllEntries,
  matchEntry,
  type MetaTemplateSummary,
} from "./match.ts";
import { buildCreatePayload, isDuplicateTemplateError, MetaApiError } from "./meta.ts";
import { parseEnvFileText, resolveRequiredEnv, REQUIRED_ENV_VARS } from "./env.ts";
import { parseCliArgs } from "./index.ts";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const SHARED_CONSTANTS = {
  footerText: "FUSION GADGETS",
  payNowButtonText: "Pay now",
  payNowActionPayload: "payment_details",
  documentHeaderFormat: "DOCUMENT",
};

const SALE_INVOICE_ENTRY: TemplateManifestEntry = {
  logicalKey: "sale_invoice",
  metaTemplateName: "fusionone_sale_invoice_v1",
  version: 1,
  language: "en_US",
  category: "UTILITY",
  body: "Hi {{1}},\n\nYour invoice {{2}} is attached.\n\nTotal: ₹{{3}}",
  variables: [
    { name: "party_name", sample: "Rahul Sharma" },
    { name: "invoice_number", sample: "SAL-1048" },
    { name: "grand_total", sample: "18,500.00" },
  ],
  footer: "FUSION GADGETS",
  hasPayButton: false,
};

const PAYABLE_ENTRY: TemplateManifestEntry = {
  ...SALE_INVOICE_ENTRY,
  logicalKey: "sale_invoice_payable",
  metaTemplateName: "fusionone_sale_invoice_payable_v1",
  hasPayButton: true,
};

function validManifestObject(): Record<string, unknown> {
  return {
    manifestVersion: 1,
    sharedConstants: { ...SHARED_CONSTANTS },
    templates: [structuredClone(SALE_INVOICE_ENTRY), structuredClone(PAYABLE_ENTRY)],
  };
}

let tempDir: string;

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), "fusionone-wa-templates-test-"));
});

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function writeTempFixture(name: string, content: string): string {
  const path = join(tempDir, name);
  writeFileSync(path, content);
  return path;
}

// ─── Manifest loading + validation ───────────────────────────────────────────

describe("manifest loading and validation", () => {
  test("parses a valid manifest, including variables and shared constants", () => {
    const result = parseManifest(JSON.stringify(validManifestObject()));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.manifestVersion).toBe(1);
    expect(result.manifest.sharedConstants.payNowButtonText).toBe("Pay now");
    expect(result.manifest.sharedConstants.documentHeaderFormat).toBe("DOCUMENT");
    expect(result.manifest.entries).toHaveLength(2);
    const entry = result.manifest.entries[0];
    expect(entry?.logicalKey).toBe("sale_invoice");
    expect(entry?.metaTemplateName).toBe("fusionone_sale_invoice_v1");
    expect(entry?.variables).toEqual([
      { name: "party_name", sample: "Rahul Sharma" },
      { name: "invoice_number", sample: "SAL-1048" },
      { name: "grand_total", sample: "18,500.00" },
    ]);
    expect(entry?.hasPayButton).toBe(false);
    expect(result.manifest.entries[1]?.hasPayButton).toBe(true);
  });

  test("loads and validates the canonical manifest from the default path", async () => {
    const result = await loadManifestFile(DEFAULT_MANIFEST_PATH);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.entries.length).toBeGreaterThanOrEqual(10);
    const keys = result.manifest.entries.map((e) => e.logicalKey);
    expect(new Set(keys).size).toBe(keys.length); // unique logical keys
    const categories = new Set(result.manifest.entries.map((e) => e.category));
    expect(categories.has("UTILITY")).toBe(true);
    expect(categories.has("AUTHENTICATION")).toBe(true); // the Auth V2 OTP template
    for (const entry of result.manifest.entries) {
      expect(entry.metaTemplateName).toMatch(/^[a-z0-9_]+$/); // Meta name rule
      expect(entry.language).not.toBe("");
      expect(entry.body).not.toBe("");
      expect(entry.variables.length).toBeGreaterThan(0);
      if (entry.category === "AUTHENTICATION") {
        expect(entry.hasOtpButton).toBe(true);
        expect(entry.otpButtonText).toBeTruthy();
      } else {
        expect(entry.category).toBe("UTILITY");
      }
    }
  });

  test("rejects malformed JSON", () => {
    const result = parseManifest("{ this is not json");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.length).toBe(1);
    expect(result.errors[0]).toMatch(/not valid JSON/i);
  });

  test("rejects a non-object root", () => {
    const result = parseManifest(JSON.stringify([1, 2, 3]));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toMatch(/root must be a JSON object/);
  });

  test("rejects an unsupported manifestVersion", () => {
    const manifest = validManifestObject();
    manifest.manifestVersion = 2;
    const result = parseManifest(JSON.stringify(manifest));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toMatch(/unsupported manifestVersion 2/);
  });

  test("rejects an empty templates array", () => {
    const manifest = validManifestObject();
    manifest.templates = [];
    const result = parseManifest(JSON.stringify(manifest));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toMatch(/templates must be a non-empty array/);
  });

  test("rejects entries missing required fields (body, metaTemplateName, variables, footer)", () => {
    const manifest = validManifestObject();
    const templates = manifest.templates as Record<string, unknown>[];
    delete templates[0]?.body;
    delete templates[0]?.metaTemplateName;
    delete templates[0]?.variables;
    delete templates[0]?.footer;
    const result = parseManifest(JSON.stringify(manifest));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const joined = result.errors.join("\n");
    expect(joined).toMatch(/templates\[0\]\.body must be a non-empty string/);
    expect(joined).toMatch(/templates\[0\]\.metaTemplateName must be a non-empty string/);
    expect(joined).toMatch(/templates\[0\]\.variables must be an array/);
    expect(joined).toMatch(/templates\[0\]\.footer must be a string/);
  });

  test("rejects duplicate logical keys", () => {
    const manifest = validManifestObject();
    (manifest.templates as unknown[])[1] = structuredClone(SALE_INVOICE_ENTRY); // same logicalKey
    const result = parseManifest(JSON.stringify(manifest));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join("\n")).toMatch(/duplicate logicalKey "sale_invoice"/);
  });

  test("rejects a metaTemplateName that violates Meta's naming rule", () => {
    const manifest = validManifestObject();
    (manifest.templates as Record<string, unknown>[])[0]!.metaTemplateName = "FusionOne-Sale-V1";
    const result = parseManifest(JSON.stringify(manifest));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join("\n")).toMatch(/lowercase alphanumeric characters and underscores/);
  });

  test("rejects a non-creatable category", () => {
    const manifest = validManifestObject();
    (manifest.templates as Record<string, unknown>[])[0]!.category = "FREE_SERVICE";
    const result = parseManifest(JSON.stringify(manifest));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join("\n")).toMatch(/category must be one of AUTHENTICATION, MARKETING, UTILITY/);
  });

  test("rejects body placeholders that do not match the declared variables", () => {
    const tooMany = validManifestObject();
    (tooMany.templates as Record<string, unknown>[])[0]!.body = "Hi {{1}}, invoice {{2}} total {{3}} due {{4}}.";
    const gap = validManifestObject();
    (gap.templates as Record<string, unknown>[])[0]!.body = "Hi {{1}}, invoice {{2}} total {{3}} due {{5}}.";
    const unused = validManifestObject();
    (unused.templates as Record<string, unknown>[])[0]!.body = "Hi {{1}}.";
    for (const manifest of [tooMany, gap, unused]) {
      const result = parseManifest(JSON.stringify(manifest));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.join("\n")).toMatch(/do not match the 3 declared variable/);
      }
    }
  });

  test("rejects a variable without a sample (Meta requires examples)", () => {
    const manifest = validManifestObject();
    const templates = manifest.templates as Record<string, unknown>[];
    (templates[0]!.variables as Record<string, unknown>[])[0]!.sample = "";
    const result = parseManifest(JSON.stringify(manifest));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.join("\n")).toMatch(/variables\[0\]\.sample must be a non-empty string/);
  });

  test("loadManifestFile reports an unreadable file", async () => {
    const result = await loadManifestFile(join(tempDir, "does-not-exist.json"));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toMatch(/failed to read manifest file/);
  });

  test("loadManifestFile reads and validates a file from disk", async () => {
    const path = writeTempFixture("good-manifest.json", JSON.stringify(validManifestObject()));
    const result = await loadManifestFile(path);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.entries).toHaveLength(2);
  });
});

// ─── Exact name + language matching ──────────────────────────────────────────

describe("exact name + language matching", () => {
  const metaList: MetaTemplateSummary[] = [
    { id: "111", name: "fusionone_sale_invoice_v1", status: "APPROVED", category: "UTILITY", language: "en_US" },
    { id: "222", name: "fusionone_sale_invoice_v1", status: "PENDING", category: "UTILITY", language: "en_GB" },
    { id: "333", name: "fusionone_purchase_bill_v1", status: "REJECTED", category: "UTILITY", language: "en_US" },
    { id: "444", name: "unrelated_promo", status: "APPROVED", category: "MARKETING", language: "en_US" },
  ];

  test("matches only the exact name AND language", () => {
    expect(findExactMatches(metaList, "fusionone_sale_invoice_v1", "en_US")).toHaveLength(1);
    expect(findExactMatches(metaList, "fusionone_sale_invoice_v1", "en_US")[0]?.id).toBe("111");
    expect(findExactMatches(metaList, "fusionone_purchase_bill_v1", "en_US")[0]?.status).toBe("REJECTED");
  });

  test("same name but different language is MISSING", () => {
    const result = matchEntry(SALE_INVOICE_ENTRY, metaList.filter((t) => t.language === "en_GB"));
    expect(result.status).toBe("MISSING");
    expect(result.matches).toHaveLength(0);
  });

  test("matching is case-sensitive on both name and language", () => {
    const caseList: MetaTemplateSummary[] = [
      { id: "1", name: "FUSIONONE_SALE_INVOICE_V1", status: "APPROVED", language: "en_US" },
      { id: "2", name: "fusionone_sale_invoice_v1", status: "APPROVED", language: "EN_US" },
    ];
    expect(findExactMatches(caseList, "fusionone_sale_invoice_v1", "en_US")).toHaveLength(0);
    const result = matchEntry(SALE_INVOICE_ENTRY, caseList);
    expect(result.status).toBe("MISSING");
  });

  test("an absent name is MISSING", () => {
    const result = matchEntry(PAYABLE_ENTRY, metaList);
    expect(result.status).toBe("MISSING");
  });

  test("matchAllEntries classifies a full manifest against Meta state", () => {
    const results = matchAllEntries([SALE_INVOICE_ENTRY, PAYABLE_ENTRY], metaList);
    expect(results.map((r) => r.status)).toEqual(["APPROVED", "MISSING"]);
  });

  test("multiple exact matches are surfaced, first decides status", () => {
    const duplicated: MetaTemplateSummary[] = [
      { id: "a", name: "fusionone_sale_invoice_v1", status: "PENDING", language: "en_US" },
      { id: "b", name: "fusionone_sale_invoice_v1", status: "APPROVED", language: "en_US" },
    ];
    const result = matchEntry(SALE_INVOICE_ENTRY, duplicated);
    expect(result.matches).toHaveLength(2);
    expect(result.status).toBe("PENDING");
  });

  test("countUnmatchedMetaTemplates counts Meta templates the manifest does not know", () => {
    const results = matchAllEntries([SALE_INVOICE_ENTRY], metaList);
    expect(countUnmatchedMetaTemplates(results, metaList)).toBe(3);
  });
});

// ─── Status classification ───────────────────────────────────────────────────

describe("status classification", () => {
  test("maps Meta review statuses directly", () => {
    expect(classifyStatus("APPROVED")).toBe("APPROVED");
    expect(classifyStatus("PENDING")).toBe("PENDING");
    expect(classifyStatus("REJECTED")).toBe("REJECTED");
    expect(classifyStatus("approved")).toBe("APPROVED"); // normalized, not hidden
  });

  test("absence is MISSING", () => {
    expect(classifyStatus(undefined)).toBe("MISSING");
    expect(classifyStatus(null)).toBe("MISSING");
    expect(classifyStatus("")).toBe("MISSING");
    expect(classifyStatus("   ")).toBe("MISSING");
  });

  test("every other Meta status is surfaced raw as OTHER-STATUS", () => {
    expect(classifyStatus("PAUSED")).toBe("OTHER-STATUS:PAUSED");
    expect(classifyStatus("DISABLED")).toBe("OTHER-STATUS:DISABLED");
    expect(classifyStatus("ARCHIVED")).toBe("OTHER-STATUS:ARCHIVED");
    expect(classifyStatus("PENDING_DELETION")).toBe("OTHER-STATUS:PENDING_DELETION");
    expect(classifyStatus("IN_APPEAL")).toBe("OTHER-STATUS:IN_APPEAL");
    expect(classifyStatus("LIMIT_EXCEEDED")).toBe("OTHER-STATUS:LIMIT_EXCEEDED");
    expect(classifyStatus("DELETED")).toBe("OTHER-STATUS:DELETED");
  });

  test("an entry with no exact Meta match classifies as MISSING", () => {
    expect(matchEntry(SALE_INVOICE_ENTRY, []).status).toBe("MISSING");
  });

  test("an existing template with an empty status is never reported MISSING (would invite duplicate creates)", () => {
    const result = matchEntry(SALE_INVOICE_ENTRY, [
      { id: "1", name: "fusionone_sale_invoice_v1", status: "", language: "en_US" },
    ]);
    expect(result.status).toBe("OTHER-STATUS:UNKNOWN");
  });
});

// ─── Meta create payload (pure builder; locks the documented contract) ───────

describe("create payload builder", () => {
  test("builds HEADER(DOCUMENT, no example) + BODY(text + array-of-arrays examples) + FOOTER", () => {
    const payload = buildCreatePayload(SALE_INVOICE_ENTRY, SHARED_CONSTANTS);
    expect(payload.name).toBe("fusionone_sale_invoice_v1");
    expect(payload.language).toBe("en_US");
    expect(payload.category).toBe("UTILITY");
    expect(payload.parameter_format).toBe("POSITIONAL");
    const header = payload.components.find((c) => c.type === "HEADER");
    expect(header).toEqual({ type: "HEADER", format: "DOCUMENT" }); // deliberately no example/handle
    const body = payload.components.find((c) => c.type === "BODY");
    expect(body).toEqual({
      type: "BODY",
      text: SALE_INVOICE_ENTRY.body,
      example: { body_text: [["Rahul Sharma", "SAL-1048", "18,500.00"]] },
    });
    const footer = payload.components.find((c) => c.type === "FOOTER");
    expect(footer).toEqual({ type: "FOOTER", text: "FUSION GADGETS" });
    expect(payload.components.find((c) => c.type === "BUTTONS")).toBeUndefined();
  });

  test("payable entries get a single QUICK_REPLY button with the shared label", () => {
    const payload = buildCreatePayload(PAYABLE_ENTRY, SHARED_CONSTANTS);
    expect(payload.components.find((c) => c.type === "BUTTONS")).toEqual({
      type: "BUTTONS",
      buttons: [{ type: "QUICK_REPLY", text: "Pay now" }],
    });
  });

  test("an empty footer omits the FOOTER component", () => {
    const entry: TemplateManifestEntry = { ...SALE_INVOICE_ENTRY, footer: "" };
    const payload = buildCreatePayload(entry, SHARED_CONSTANTS);
    expect(payload.components.find((c) => c.type === "FOOTER")).toBeUndefined();
  });

  test("AUTHENTICATION entries get BODY (example only, no text) + OTP(COPY_CODE) button and no HEADER/FOOTER", () => {
    const entry: TemplateManifestEntry = {
      ...SALE_INVOICE_ENTRY,
      logicalKey: "auth_otp",
      metaTemplateName: "fusionone_auth_otp_v1",
      category: "AUTHENTICATION",
      footer: "",
      hasPayButton: false,
      hasOtpButton: true,
      otpButtonText: "Copy code",
      body: "{{1}} is your FUSION ONE verification code. For your security, do not share it with anyone.",
      variables: [{ name: "otp_code", sample: "493721" }],
    };
    const payload = buildCreatePayload(entry, SHARED_CONSTANTS);
    expect(payload.category).toBe("AUTHENTICATION");
    expect(payload.components.find((c) => c.type === "HEADER")).toBeUndefined();
    expect(payload.components.find((c) => c.type === "FOOTER")).toBeUndefined();
    // Graph v26: the AUTHENTICATION BODY component must NOT carry a text
    // field — only the type and the example structure.
    expect(payload.components.find((c) => c.type === "BODY")).toEqual({
      type: "BODY",
      example: { body_text: [["493721"]] },
    });
    expect(payload.components.find((c) => c.type === "BUTTONS")).toEqual({
      type: "BUTTONS",
      buttons: [{ type: "OTP", text: "Copy code", otp_type: "COPY_CODE" }],
    });
  });

  test("business (UTILITY/MARKETING) BODY keeps its text and is unaffected by the AUTHENTICATION rules", () => {
    const payload = buildCreatePayload(SALE_INVOICE_ENTRY, SHARED_CONSTANTS);
    const body = payload.components.find((c) => c.type === "BODY");
    expect(body).toEqual({
      type: "BODY",
      text: SALE_INVOICE_ENTRY.body,
      example: { body_text: [["Rahul Sharma", "SAL-1048", "18,500.00"]] },
    });
  });
});

// ─── Duplicate-create race detection ─────────────────────────────────────────

describe("duplicate-create race detection", () => {
  test("recognizes Meta's documented duplicate rejection (code 100, subcode 2388024)", () => {
    const err = new MetaApiError(
      "Meta API error (HTTP 400, code 100, subcode 2388024): Content in This Language Already Exists",
      { httpStatus: 400, metaCode: 100, metaSubcode: 2388024 },
    );
    expect(isDuplicateTemplateError(err)).toBe(true);
  });

  test("recognizes duplicate wording without a subcode", () => {
    const err = new MetaApiError("Meta API error (HTTP 400, code 100): A template with this name already exists", {
      httpStatus: 400,
      metaCode: 100,
    });
    expect(isDuplicateTemplateError(err)).toBe(true);
  });

  test("non-duplicate Meta errors are not misclassified", () => {
    const err = new MetaApiError("Meta API error (HTTP 400, code 132000): Invalid parameter", {
      httpStatus: 400,
      metaCode: 132000,
    });
    expect(isDuplicateTemplateError(err)).toBe(false);
  });

  test("non-Meta errors are not misclassified", () => {
    expect(isDuplicateTemplateError(new Error("duplicate of something else, but not a MetaApiError"))).toBe(false);
    expect(isDuplicateTemplateError("not an error")).toBe(false);
  });
});

// ─── Env file parsing + required-variable resolution ─────────────────────────

describe("env file parsing and resolution", () => {
  test("parses KEY=VALUE lines with comments, quotes, exports, and embedded '='", () => {
    const text = [
      "# FUSIONONE server env",
      "",
      "META_ACCESS_TOKEN=secret-token",
      "WHATSAPP_WABA_ID= 1029384756 ",
      'WHATSAPP_GRAPH_VERSION="v21.0"',
      "export OPTIONAL_QUOTED='quoted value'",
      "URL=https://example.com/a=b",
      "BROKEN_LINE_WITHOUT_EQUALS",
    ].join("\n");
    const vars = parseEnvFileText(text);
    expect(vars["META_ACCESS_TOKEN"]).toBe("secret-token");
    expect(vars["WHATSAPP_WABA_ID"]).toBe("1029384756");
    expect(vars["WHATSAPP_GRAPH_VERSION"]).toBe("v21.0");
    expect(vars["OPTIONAL_QUOTED"]).toBe("quoted value");
    expect(vars["URL"]).toBe("https://example.com/a=b");
    expect("BROKEN_LINE_WITHOUT_EQUALS" in vars).toBe(false);
  });

  test("resolves all three required variables", () => {
    const result = resolveRequiredEnv({
      META_ACCESS_TOKEN: "token",
      WHATSAPP_WABA_ID: "123",
      WHATSAPP_GRAPH_VERSION: "v21.0",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.env.graphVersion).toBe("v21.0");
    }
  });

  test("reports missing variables by name only, in canonical order", () => {
    const result = resolveRequiredEnv({ WHATSAPP_GRAPH_VERSION: "v21.0" });
    expect(result.ok).toBe(false);
    if (result.ok || "invalidGraphVersion" in result) return;
    expect(result.missing).toEqual(["META_ACCESS_TOKEN", "WHATSAPP_WABA_ID"]);
    expect(REQUIRED_ENV_VARS).toEqual(["META_ACCESS_TOKEN", "WHATSAPP_WABA_ID", "WHATSAPP_GRAPH_VERSION"]);
  });

  test("empty or whitespace values count as missing", () => {
    const result = resolveRequiredEnv({
      META_ACCESS_TOKEN: "   ",
      WHATSAPP_WABA_ID: "",
      WHATSAPP_GRAPH_VERSION: "v21.0",
    });
    expect(result.ok).toBe(false);
    if (result.ok || "invalidGraphVersion" in result) return;
    expect(result.missing).toEqual(["META_ACCESS_TOKEN", "WHATSAPP_WABA_ID"]);
  });

  test("rejects a malformed Graph version instead of guessing", () => {
    const result = resolveRequiredEnv({
      META_ACCESS_TOKEN: "token",
      WHATSAPP_WABA_ID: "123",
      WHATSAPP_GRAPH_VERSION: "21.0", // missing the v prefix
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect("invalidGraphVersion" in result).toBe(true);
  });
});

// ─── CLI argument parsing ────────────────────────────────────────────────────

describe("CLI argument parsing", () => {
  test("defaults to check", () => {
    const result = parseCliArgs([]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.options.action).toBe("check");
    expect(result.options.dryRun).toBe(false);
  });

  test("parses --create-missing and --dry-run", () => {
    const result = parseCliArgs(["--create-missing", "--dry-run"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.options.action).toBe("create-missing");
    expect(result.options.dryRun).toBe(true);
  });

  test("parses --create <key> (space and = forms)", () => {
    const spaced = parseCliArgs(["--create", "sale_invoice"]);
    expect(spaced.ok).toBe(true);
    if (spaced.ok) expect(spaced.options.createKey).toBe("sale_invoice");
    const inline = parseCliArgs(["--create=sale_invoice"]);
    expect(inline.ok).toBe(true);
    if (inline.ok) {
      expect(inline.options.action).toBe("create");
      expect(inline.options.createKey).toBe("sale_invoice");
    }
  });

  test("rejects --create without a value", () => {
    const result = parseCliArgs(["--create"]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/--create requires a non-empty value/);
  });

  test("rejects combining --create-missing with --create", () => {
    const result = parseCliArgs(["--create-missing", "--create", "sale_invoice"]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/mutually exclusive/);
  });

  test("rejects unknown options and positional arguments", () => {
    expect(parseCliArgs(["--unknown"]).ok).toBe(false);
    expect(parseCliArgs(["positional"]).ok).toBe(false);
    expect(parseCliArgs(["--dry-run=true"]).ok).toBe(false); // flags take no value
  });

  test("recognizes --help/-h and passes through --manifest/--env-file", () => {
    const help = parseCliArgs(["--help"]);
    expect(help.ok).toBe(true);
    if (help.ok) expect(help.options.help).toBe(true);
    const shortHelp = parseCliArgs(["-h"]);
    expect(shortHelp.ok).toBe(true);
    if (shortHelp.ok) expect(shortHelp.options.help).toBe(true);
    const withPaths = parseCliArgs(["--manifest", "/tmp/m.json", "--env-file=/tmp/e"]);
    expect(withPaths.ok).toBe(true);
    if (withPaths.ok) {
      expect(withPaths.options.manifestPath).toBe("/tmp/m.json");
      expect(withPaths.options.envFilePath).toBe("/tmp/e");
    }
  });
});
