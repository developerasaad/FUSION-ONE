// Copyright (c) 2026 developerasaad
// All rights reserved.

// ─────────────────────────────────────────────────────────────────────────────
// FUSION ONE WhatsApp template operator tool — manifest loading + validation.
// Phase 6, mandate §40: a one-time, operator-only TypeScript tool.
//
// The canonical manifest is the single source-controlled contract shared with
// the Go runtime, which embeds it from server/internal/domain/messages/
// templates.json. This tool reads that SAME file BY PATH ONLY — it never
// imports server code, never touches PostgreSQL, and never calls the
// application runtime. Pure module: file reading + parsing + validation only.
// ─────────────────────────────────────────────────────────────────────────────

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** One positional variable declaration. */
export interface TemplateVariableSpec {
  name: string;
  sample: string;
}

/** One manifest entry — the application-owned contract, NOT Meta's remote state. */
export interface TemplateManifestEntry {
  logicalKey: string;
  metaTemplateName: string;
  version: number;
  language: string;
  category: string;
  body: string;
  variables: TemplateVariableSpec[];
  footer: string;
  hasPayButton: boolean;
  /** AUTHENTICATION-category only: Meta's OTP (COPY_CODE) button. */
  hasOtpButton?: boolean;
  /** Button label (≤25 chars). Required when hasOtpButton is true. */
  otpButtonText?: string;
}

/** sharedConstants block of the manifest (creation-time facts this tool needs). */
export interface ManifestSharedConstants {
  footerText: string;
  payNowButtonText: string;
  payNowActionPayload: string;
  documentHeaderFormat: string;
}

/** The parsed, validated manifest. */
export interface TemplateManifest {
  manifestVersion: number;
  sharedConstants: ManifestSharedConstants;
  entries: TemplateManifestEntry[];
}

export type ManifestLoadResult =
  | { ok: true; manifest: TemplateManifest }
  | { ok: false; errors: string[] };

/** Only manifestVersion 1 has this shape. */
export const SUPPORTED_MANIFEST_VERSION = 1;

/**
 * Default manifest path: the canonical file the Go runtime embeds, resolved
 * relative to THIS file (tools/whatsapp-templates/manifest.ts →
 * <repo>/server/internal/domain/messages/templates.json), so the tool works
 * from any working directory. Override with --manifest <path>.
 */
export const DEFAULT_MANIFEST_PATH = fileURLToPath(
  new URL("../../server/internal/domain/messages/templates.json", import.meta.url),
);

// Meta template rules enforced before any network call, so a manifest bug
// fails loudly here instead of as a cryptic Meta rejection.
const META_TEMPLATE_NAME_PATTERN = /^[a-z0-9_]+$/;
const META_TEMPLATE_NAME_MAX = 512;
const CREATABLE_CATEGORIES = new Set(["AUTHENTICATION", "MARKETING", "UTILITY"]);
const MAX_BODY_CHARS = 1024;
const MAX_FOOTER_CHARS = 60;
const MAX_QUICK_REPLY_TEXT_CHARS = 25;

/** Distinct positional placeholder indexes ({{1}}, {{2}}, …) used by a body. */
export function bodyPlaceholderIndexes(body: string): number[] {
  const found = new Set<number>();
  for (const match of body.matchAll(/\{\{(\d+)\}\}/g)) {
    found.add(Number(match[1]));
  }
  return [...found].sort((a, b) => a - b);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireNonEmptyString(value: unknown, label: string, errors: string[]): string | null {
  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`${label} must be a non-empty string`);
    return null;
  }
  return value;
}

function validateSharedConstants(raw: unknown, errors: string[]): ManifestSharedConstants | null {
  if (!isPlainObject(raw)) {
    errors.push("sharedConstants must be an object");
    return null;
  }
  const footerText = typeof raw.footerText === "string" ? raw.footerText : "";
  const payNowActionPayload = typeof raw.payNowActionPayload === "string" ? raw.payNowActionPayload : "";
  const payNowButtonText = requireNonEmptyString(raw.payNowButtonText, "sharedConstants.payNowButtonText", errors);
  const documentHeaderFormat = requireNonEmptyString(raw.documentHeaderFormat, "sharedConstants.documentHeaderFormat", errors);
  if (payNowButtonText !== null && payNowButtonText.length > MAX_QUICK_REPLY_TEXT_CHARS) {
    errors.push(`sharedConstants.payNowButtonText must be at most ${MAX_QUICK_REPLY_TEXT_CHARS} characters (Meta quick-reply button limit)`);
  }
  if (footerText.length > MAX_FOOTER_CHARS) {
    errors.push(`sharedConstants.footerText must be at most ${MAX_FOOTER_CHARS} characters (Meta footer limit)`);
  }
  if (payNowButtonText === null || documentHeaderFormat === null) {
    return null;
  }
  return { footerText, payNowButtonText, payNowActionPayload, documentHeaderFormat };
}

function validateEntry(
  raw: unknown,
  index: number,
  seenKeys: Set<string>,
  errors: string[],
): TemplateManifestEntry | null {
  const where = `templates[${index}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${where} must be an object`);
    return null;
  }
  let ok = true;

  const logicalKey = requireNonEmptyString(raw.logicalKey, `${where}.logicalKey`, errors);
  if (logicalKey === null) {
    ok = false;
  } else if (seenKeys.has(logicalKey)) {
    errors.push(`${where}: duplicate logicalKey "${logicalKey}" — logical keys must be unique`);
    ok = false;
  } else {
    seenKeys.add(logicalKey);
  }

  const metaTemplateName = requireNonEmptyString(raw.metaTemplateName, `${where}.metaTemplateName`, errors);
  if (metaTemplateName === null) {
    ok = false;
  } else {
    if (!META_TEMPLATE_NAME_PATTERN.test(metaTemplateName)) {
      errors.push(
        `${where}.metaTemplateName must contain only lowercase alphanumeric characters and underscores (Meta rule; got "${metaTemplateName}")`,
      );
      ok = false;
    }
    if (metaTemplateName.length > META_TEMPLATE_NAME_MAX) {
      errors.push(`${where}.metaTemplateName exceeds ${META_TEMPLATE_NAME_MAX} characters (Meta limit)`);
      ok = false;
    }
  }

  const language = requireNonEmptyString(raw.language, `${where}.language`, errors);
  if (language === null) ok = false;

  const category = requireNonEmptyString(raw.category, `${where}.category`, errors);
  if (category === null) {
    ok = false;
  } else if (!CREATABLE_CATEGORIES.has(category)) {
    errors.push(`${where}.category must be one of AUTHENTICATION, MARKETING, UTILITY (Meta creatable categories; got "${category}")`);
    ok = false;
  }

  const body = requireNonEmptyString(raw.body, `${where}.body`, errors);
  if (body === null) {
    ok = false;
  } else if (body.length > MAX_BODY_CHARS) {
    errors.push(`${where}.body exceeds ${MAX_BODY_CHARS} characters (Meta limit)`);
    ok = false;
  }

  const variables: TemplateVariableSpec[] = [];
  if (!Array.isArray(raw.variables)) {
    errors.push(`${where}.variables must be an array`);
    ok = false;
  } else {
    raw.variables.forEach((variable, vi) => {
      if (!isPlainObject(variable)) {
        errors.push(`${where}.variables[${vi}] must be an object`);
        ok = false;
        return;
      }
      const name = requireNonEmptyString(variable.name, `${where}.variables[${vi}].name`, errors);
      const sample = requireNonEmptyString(variable.sample, `${where}.variables[${vi}].sample`, errors);
      if (name === null || sample === null) {
        ok = false;
        return;
      }
      variables.push({ name, sample });
    });
  }

  // footer is a required key; an empty string is allowed (the FOOTER
  // component is then simply omitted at creation time).
  if (!("footer" in raw) || typeof raw.footer !== "string") {
    errors.push(`${where}.footer must be a string`);
    ok = false;
  }
  const footer = typeof raw.footer === "string" ? raw.footer : "";
  if (footer.length > MAX_FOOTER_CHARS) {
    errors.push(`${where}.footer exceeds ${MAX_FOOTER_CHARS} characters (Meta limit)`);
    ok = false;
  }

  // hasPayButton is optional; default false.
  let hasPayButton = false;
  if (raw.hasPayButton !== undefined) {
    if (typeof raw.hasPayButton !== "boolean") {
      errors.push(`${where}.hasPayButton must be a boolean`);
      ok = false;
    } else {
      hasPayButton = raw.hasPayButton;
    }
  }

  // hasOtpButton is optional; default false. Mutually
  // exclusive with hasPayButton and reserved for AUTHENTICATION.
  let hasOtpButton = false;
  if (raw.hasOtpButton !== undefined) {
    if (typeof raw.hasOtpButton !== "boolean") {
      errors.push(`${where}.hasOtpButton must be a boolean`);
      ok = false;
    } else {
      hasOtpButton = raw.hasOtpButton;
    }
  }
  if (hasOtpButton && hasPayButton) {
    errors.push(`${where}: hasOtpButton and hasPayButton are mutually exclusive`);
    ok = false;
  }
  if (hasOtpButton && category !== "AUTHENTICATION") {
    errors.push(`${where}.hasOtpButton requires category AUTHENTICATION`);
    ok = false;
  }
  let otpButtonText: string | undefined;
  if (raw.otpButtonText !== undefined) {
    if (typeof raw.otpButtonText !== "string") {
      errors.push(`${where}.otpButtonText must be a string`);
      ok = false;
    } else {
      otpButtonText = raw.otpButtonText;
    }
  }
  if (hasOtpButton) {
    if (!otpButtonText || otpButtonText.trim() === "") {
      errors.push(`${where}.otpButtonText is required when hasOtpButton is true`);
      ok = false;
    } else if (otpButtonText.length > 25) {
      errors.push(`${where}.otpButtonText must be at most 25 characters`);
      ok = false;
    }
  }

  // version is optional; default 1.
  let version = 1;
  if (raw.version !== undefined) {
    if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 1) {
      errors.push(`${where}.version must be a positive integer`);
      ok = false;
    } else {
      version = raw.version;
    }
  }

  // Body placeholders must line up exactly with the declared variables —
  // Meta requires sequential {{1}}…{{N}} with an example for each.
  if (body !== null && Array.isArray(raw.variables)) {
    const used = bodyPlaceholderIndexes(body);
    const expected = variables.map((_, i) => i + 1);
    if (used.length !== expected.length || used.some((value, i) => value !== expected[i])) {
      const usedDesc = used.length > 0 ? used.map((i) => `{{${i}}}`).join(", ") : "none";
      errors.push(
        `${where}: body placeholders (${usedDesc}) do not match the ${variables.length} declared variable(s) — Meta requires sequential {{1}}…{{${variables.length}}} with an example for each`,
      );
      ok = false;
    }
  }

  if (!ok || logicalKey === null || metaTemplateName === null || language === null || category === null || body === null) {
    return null;
  }
  if (hasOtpButton) {
    return { logicalKey, metaTemplateName, version, language, category, body, variables, footer, hasPayButton, hasOtpButton, otpButtonText };
  }
  return { logicalKey, metaTemplateName, version, language, category, body, variables, footer, hasPayButton };
}

/**
 * Parses and validates manifest JSON text. Pure — no file system access.
 * On failure, returns ALL validation errors (not just the first).
 */
export function parseManifest(text: string): ManifestLoadResult {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, errors: [`manifest is not valid JSON: ${reason}`] };
  }
  if (!isPlainObject(root)) {
    return { ok: false, errors: ["manifest root must be a JSON object"] };
  }
  if (root.manifestVersion !== SUPPORTED_MANIFEST_VERSION) {
    return {
      ok: false,
      errors: [`unsupported manifestVersion ${JSON.stringify(root.manifestVersion)} (expected ${SUPPORTED_MANIFEST_VERSION})`],
    };
  }
  const errors: string[] = [];
  const sharedConstants = validateSharedConstants(root.sharedConstants, errors);
  if (sharedConstants === null) {
    return { ok: false, errors };
  }
  if (!Array.isArray(root.templates) || root.templates.length === 0) {
    errors.push("templates must be a non-empty array");
    return { ok: false, errors };
  }
  const seenKeys = new Set<string>();
  const entries: TemplateManifestEntry[] = [];
  root.templates.forEach((raw, index) => {
    const entry = validateEntry(raw, index, seenKeys, errors);
    if (entry !== null) entries.push(entry);
  });
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, manifest: { manifestVersion: SUPPORTED_MANIFEST_VERSION, sharedConstants, entries } };
}

/** Reads and validates a manifest file. Read failures are reported as errors. */
export async function loadManifestFile(path: string): Promise<ManifestLoadResult> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, errors: [`failed to read manifest file ${path}: ${reason}`] };
  }
  return parseManifest(text);
}
