// Copyright (c) 2026 developerasaad
// All rights reserved.

// ─────────────────────────────────────────────────────────────────────────────
// FUSION ONE WhatsApp template operator tool — Meta Graph API client.
//
// Thin, explicit wrappers over the CURRENT documented Meta contract (see
// reference/docs/docs/research/META_TEMPLATES.md, distilled from official
// Meta developer documentation):
//   - List:   GET  {base}/{VERSION}/{WABA_ID}/message_templates
//             ?fields=id,name,status,category,language&limit=100
//             followed across pages via paging.cursors.after.
//   - Create: POST {base}/{VERSION}/{WABA_ID}/message_templates
//             with { name, language, category,
//                    parameter_format: "POSITIONAL", components }.
//   - Auth:   Authorization: Bearer <access token>.
//
// The graphVersion string from the environment is used EXACTLY as configured
// — this tool never substitutes or upgrades it. Errors surface Meta's own
// error code / message so the operator sees the real rejection reason.
//
// Pure parts (buildCreatePayload, isDuplicateTemplateError) are unit-tested;
// network wrappers are intentionally dumb and only run when an operator
// invokes the tool. This module never touches the FUSION ONE database and
// never calls application runtime APIs.
// ─────────────────────────────────────────────────────────────────────────────

import type { ManifestSharedConstants, TemplateManifestEntry } from "./manifest.ts";
import type { MetaTemplateSummary } from "./match.ts";

export const GRAPH_API_BASE_URL = "https://graph.facebook.com";

export interface MetaConfig {
  accessToken: string;
  wabaId: string;
  /** Used EXACTLY as configured (e.g. "v21.0"); never substituted or upgraded. */
  graphVersion: string;
  /** Graph base URL override (deterministic tests only). Default: https://graph.facebook.com. */
  baseUrl?: string;
  /** Fetch implementation override (deterministic tests only). Default: global fetch. */
  fetchFn?: typeof fetch;
  /** Page size for template listing. Default: 100. */
  listPageSize?: number;
  /** Sanity cap on listing pages. Default: 100 (10,000 templates). */
  maxListPages?: number;
}

/** An error from (or before) the Graph API, carrying Meta's own error data. */
export class MetaApiError extends Error {
  readonly httpStatus: number | undefined;
  /** Meta's `error.code`. */
  readonly metaCode: number | undefined;
  /** Meta's `error.error_subcode`. */
  readonly metaSubcode: number | undefined;
  readonly fbtraceId: string | undefined;

  constructor(
    message: string,
    details: { httpStatus?: number; metaCode?: number; metaSubcode?: number; fbtraceId?: string } = {},
  ) {
    super(message);
    this.name = "MetaApiError";
    this.httpStatus = details.httpStatus;
    this.metaCode = details.metaCode;
    this.metaSubcode = details.metaSubcode;
    this.fbtraceId = details.fbtraceId;
  }
}

// ─── Graph response shapes (only the fields this tool uses) ─────────────────

interface GraphErrorEnvelope {
  error?: {
    message?: unknown;
    type?: unknown;
    code?: unknown;
    error_subcode?: unknown;
    fbtrace_id?: unknown;
    error_user_msg?: unknown;
  };
}

interface GraphListResponse {
  data?: unknown;
  paging?: { cursors?: { before?: unknown; after?: unknown } };
}

interface GraphCreateResponse {
  id?: unknown;
  status?: unknown;
  category?: unknown;
  language?: unknown;
}

// ─── Shared request plumbing ─────────────────────────────────────────────────

function baseUrlOf(cfg: MetaConfig): string {
  return (cfg.baseUrl ?? GRAPH_API_BASE_URL).replace(/\/+$/, "");
}

function authHeaders(cfg: MetaConfig): Record<string, string> {
  return { authorization: `Bearer ${cfg.accessToken}` };
}

function toMetaApiError(httpStatus: number, body: unknown, rawText: string): MetaApiError {
  let message = "";
  let type: string | undefined;
  let code: number | undefined;
  let subcode: number | undefined;
  let fbtraceId: string | undefined;
  let userMessage: string | undefined;
  const envelope = body as GraphErrorEnvelope | undefined;
  const err = envelope !== undefined && typeof envelope.error === "object" && envelope.error !== null
    ? envelope.error
    : undefined;
  if (err !== undefined) {
    if (typeof err.message === "string") message = err.message;
    if (typeof err.type === "string") type = err.type;
    if (typeof err.code === "number") code = err.code;
    if (typeof err.error_subcode === "number") subcode = err.error_subcode;
    if (typeof err.fbtrace_id === "string") fbtraceId = err.fbtrace_id;
    if (typeof err.error_user_msg === "string") userMessage = err.error_user_msg;
  }
  if (message === "") {
    message = rawText.trim().slice(0, 300);
    if (message === "") message = `empty response body (HTTP ${httpStatus})`;
  }
  const parts: string[] = [`HTTP ${httpStatus}`];
  if (code !== undefined) parts.push(`code ${code}`);
  if (subcode !== undefined) parts.push(`subcode ${subcode}`);
  let full = `Meta API error (${parts.join(", ")}): ${message}`;
  if (userMessage !== undefined && userMessage !== message) full += ` — ${userMessage}`;
  if (type !== undefined) full += ` (type: ${type})`;
  if (fbtraceId !== undefined) full += ` [fbtrace_id: ${fbtraceId}]`;
  return new MetaApiError(full, { httpStatus, metaCode: code, metaSubcode: subcode, fbtraceId });
}

async function graphRequest(cfg: MetaConfig, url: string, init?: RequestInit): Promise<unknown> {
  const doFetch = cfg.fetchFn ?? fetch;
  let response: Response;
  try {
    response = await doFetch(url, init);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new MetaApiError(`Meta Graph API request failed before a response was received: ${reason}`);
  }
  const text = await response.text();
  let body: unknown = undefined;
  if (text.trim() !== "") {
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
  }
  const envelope = body as GraphErrorEnvelope | undefined;
  const carriesError = envelope !== undefined && envelope.error !== undefined;
  if (!response.ok || carriesError) {
    throw toMetaApiError(response.status, body, text);
  }
  return body;
}

// ─── Listing ─────────────────────────────────────────────────────────────────

function extractData(body: unknown): unknown[] {
  if (typeof body === "object" && body !== null) {
    const data = (body as GraphListResponse).data;
    if (Array.isArray(data)) return data;
  }
  return [];
}

function extractAfterCursor(body: unknown): string | undefined {
  if (typeof body === "object" && body !== null) {
    const paging = (body as GraphListResponse).paging;
    if (paging !== undefined && typeof paging === "object" && paging.cursors !== undefined && typeof paging.cursors === "object") {
      const after = paging.cursors.after;
      if (typeof after === "string" && after !== "") return after;
    }
  }
  return undefined;
}

function toTemplateSummaries(items: readonly unknown[]): MetaTemplateSummary[] {
  const out: MetaTemplateSummary[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const t = item as Record<string, unknown>;
    out.push({
      id: t.id === undefined ? "" : String(t.id),
      name: t.name === undefined ? "" : String(t.name),
      status: t.status === undefined ? "" : String(t.status),
      category: t.category === undefined ? undefined : String(t.category),
      language: t.language === undefined ? "" : String(t.language),
    });
  }
  return out;
}

/**
 * Lists ALL message templates on the WABA, following cursor pagination
 * (paging.cursors.after) until Meta stops returning data.
 */
export async function listTemplates(cfg: MetaConfig): Promise<MetaTemplateSummary[]> {
  const pageSize = cfg.listPageSize ?? 100;
  const maxPages = cfg.maxListPages ?? 100;
  const out: MetaTemplateSummary[] = [];
  let after: string | undefined = undefined;
  for (let page = 0; ; page++) {
    if (page >= maxPages) {
      throw new MetaApiError(`template listing exceeded ${maxPages} pages — refusing to continue; re-run the tool`);
    }
    const params = new URLSearchParams({
      fields: "id,name,status,category,language",
      limit: String(pageSize),
    });
    if (after !== undefined) params.set("after", after);
    const url = `${baseUrlOf(cfg)}/${cfg.graphVersion}/${cfg.wabaId}/message_templates?${params.toString()}`;
    const body = await graphRequest(cfg, url, { method: "GET", headers: authHeaders(cfg) });
    const pageData = toTemplateSummaries(extractData(body));
    out.push(...pageData);
    const nextAfter = extractAfterCursor(body);
    if (pageData.length === 0 || nextAfter === undefined || nextAfter === after) break;
    after = nextAfter;
  }
  return out;
}

// ─── Creation ────────────────────────────────────────────────────────────────

/** The exact POST body sent to /{WABA_ID}/message_templates. */
export interface CreateTemplatePayload {
  name: string;
  language: string;
  category: string;
  parameter_format: "POSITIONAL";
  components: Record<string, unknown>[];
}

export interface CreateTemplateResult {
  id: string;
  status: string | undefined;
  category: string | undefined;
  language: string | undefined;
}

/**
 * Builds the creation-time payload for one manifest entry. NOTE: creation-time
 * components intentionally differ from send-time components.
 *
 *  - HEADER: the manifest's header format (DOCUMENT) WITHOUT an example — a
 *    DOCUMENT header example requires a sample media handle uploaded via the
 *    Graph Resumable Upload API (POST /{APP_ID}/uploads …). Per mandate §40
 *    this tool stays simple and does NOT upload sample media; if Meta rejects
 *    the create for a missing header example, attach the sample manually in
 *    Meta Business Manager (see README).
 *  - BODY: positional text with per-variable sample values. Per the API
 *    reference, example.body_text is an ARRAY OF ARRAYS: one inner array per
 *    sample set, holding the sample value for each {{1}}, {{2}}, … variable.
 *  - FOOTER: static text (never parameterizable), omitted when empty.
 *  - BUTTONS: a single QUICK_REPLY with the shared "Pay now" label for
 *    payable templates (send-time button payloads are the runtime's concern;
 *    current Meta docs define quick-reply creation by label text only).
 */
export function buildCreatePayload(
  entry: TemplateManifestEntry,
  sharedConstants: ManifestSharedConstants,
): CreateTemplatePayload {
  const components: Record<string, unknown>[] = [];

  const bodyComponent: Record<string, unknown> = { type: "BODY", text: entry.body };
  if (entry.variables.length > 0) {
    bodyComponent.example = { body_text: [entry.variables.map((v) => v.sample)] };
  }

  if (entry.category === "AUTHENTICATION") {
    // Meta's authentication templates (Graph v26+): BODY carrying the OTP
    // variable example — WITHOUT a text field (Meta rejects a text field on
    // authentication-template BODY components; the body text is derived by
    // Meta from the add_security_recommendation flow) — plus exactly one
    // OTP button of type "OTP". No header, no footer, no quick replies.
    const authBody: Record<string, unknown> = { type: "BODY" };
    if (entry.variables.length > 0) {
      authBody.example = { body_text: [entry.variables.map((v) => v.sample)] };
    }
    components.push(authBody);
    components.push({
      type: "BUTTONS",
      buttons: [
        {
          type: "OTP",
          text: entry.otpButtonText ?? "Copy code",
          otp_type: "COPY_CODE",
        },
      ],
    });
    return {
      name: entry.metaTemplateName,
      language: entry.language,
      category: entry.category,
      parameter_format: "POSITIONAL",
      components,
    };
  }

  components.push({ type: "HEADER", format: sharedConstants.documentHeaderFormat });
  components.push(bodyComponent);

  if (entry.footer.trim() !== "") {
    components.push({ type: "FOOTER", text: entry.footer });
  }

  if (entry.hasPayButton) {
    components.push({
      type: "BUTTONS",
      buttons: [{ type: "QUICK_REPLY", text: sharedConstants.payNowButtonText }],
    });
  }

  return {
    name: entry.metaTemplateName,
    language: entry.language,
    category: entry.category,
    parameter_format: "POSITIONAL",
    components,
  };
}

/** Creates one template. Throws MetaApiError with Meta's code/message on rejection. */
export async function createTemplate(cfg: MetaConfig, payload: CreateTemplatePayload): Promise<CreateTemplateResult> {
  const url = `${baseUrlOf(cfg)}/${cfg.graphVersion}/${cfg.wabaId}/message_templates`;
  const body = await graphRequest(cfg, url, {
    method: "POST",
    headers: { ...authHeaders(cfg), "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const res = (body ?? {}) as GraphCreateResponse;
  if (res.id === undefined || res.id === null || String(res.id) === "") {
    throw new MetaApiError("Meta accepted the create request but returned no template id");
  }
  return {
    id: String(res.id),
    status: res.status === undefined ? undefined : String(res.status),
    category: res.category === undefined ? undefined : String(res.category),
    language: res.language === undefined ? undefined : String(res.language),
  };
}

/**
 * Detects Meta's duplicate-template rejection (creating a template whose
 * exact name+language already exists). Meta documents this as error code 100
 * with error_subcode 2388024 ("Content in This Language Already Exists").
 * Message-based fallbacks cover wording drift; a false positive is harmless —
 * the caller simply re-reads Meta and reports the actual status.
 */
export function isDuplicateTemplateError(err: unknown): boolean {
  if (!(err instanceof MetaApiError)) return false;
  if (err.metaSubcode === 2388024) return true;
  return /already exists|already a template|duplicate/i.test(err.message);
}

/** Formats any thrown error concisely for operator output. */
export function describeError(err: unknown): string {
  if (err instanceof MetaApiError) return err.message;
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}
