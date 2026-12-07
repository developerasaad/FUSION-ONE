// Copyright (c) 2026 developerasaad
// All rights reserved.

// ─────────────────────────────────────────────────────────────────────────────
// FUSION ONE WhatsApp template operator tool — environment handling.
//
// The environment is the ONLY configuration authority (same rule as the Go
// runtime). This module NEVER prints or exposes values: missing variables are
// reported by NAME only. The optional env file only fills gaps — real
// environment variables always win.
// ─────────────────────────────────────────────────────────────────────────────

import { access, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const REQUIRED_ENV_VARS = ["META_ACCESS_TOKEN", "WHATSAPP_WABA_ID", "WHATSAPP_GRAPH_VERSION"] as const;

/**
 * Graph API versions look like "v21.0". Checked (and rejected loudly) so a
 * malformed value fails before any request is built — this tool uses the
 * configured version EXACTLY and never guesses or substitutes it.
 */
export const GRAPH_VERSION_PATTERN = /^v\d+\.\d+$/;

/**
 * Default env file: the Go server's environment file, resolved relative to
 * THIS file (tools/whatsapp-templates/env.ts → <repo>/server/.env). Loaded
 * only when it exists; real environment variables take precedence.
 */
export const DEFAULT_ENV_FILE_PATH = fileURLToPath(new URL("../../server/.env", import.meta.url));

/**
 * Parses simple KEY=VALUE lines. Handles: blank lines, # comments, optional
 * `export ` prefixes, values containing '=', and matching surrounding single
 * or double quotes. No interpolation, no multi-line values.
 */
export function parseEnvFileText(text: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const eq = withoutExport.indexOf("=");
    if (eq <= 0) continue;
    const key = withoutExport.slice(0, eq).trim();
    let value = withoutExport.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    if (key !== "") vars[key] = value;
  }
  return vars;
}

export interface ResolvedEnv {
  accessToken: string;
  wabaId: string;
  graphVersion: string;
}

export type EnvResolution =
  | { ok: true; env: ResolvedEnv }
  | { ok: false; missing: string[] }
  | { ok: false; invalidGraphVersion: true };

/** Resolves the three required variables. Empty/whitespace values count as missing. */
export function resolveRequiredEnv(vars: Record<string, string | undefined>): EnvResolution {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const name of REQUIRED_ENV_VARS) {
    const raw = vars[name];
    const value = typeof raw === "string" ? raw.trim() : "";
    if (value === "") {
      missing.push(name);
    } else {
      values[name] = value;
    }
  }
  if (missing.length > 0) return { ok: false, missing };
  const graphVersion = values["WHATSAPP_GRAPH_VERSION"];
  if (graphVersion === undefined || !GRAPH_VERSION_PATTERN.test(graphVersion)) {
    return { ok: false, invalidGraphVersion: true };
  }
  return {
    ok: true,
    env: {
      accessToken: values["META_ACCESS_TOKEN"] ?? "",
      wabaId: values["WHATSAPP_WABA_ID"] ?? "",
      graphVersion,
    },
  };
}

export interface EnvFileLoad {
  exists: boolean;
  vars: Record<string, string>;
}

/** Loads an env file if it exists; never throws for a missing file. */
export async function loadEnvFile(path: string): Promise<EnvFileLoad> {
  try {
    await access(path);
  } catch {
    return { exists: false, vars: {} };
  }
  const text = await readFile(path, "utf8");
  return { exists: true, vars: parseEnvFileText(text) };
}

/** Merges env-file variables UNDER the real environment (process wins). */
export function mergeEnv(
  fileVars: Record<string, string>,
  processVars: Record<string, string | undefined>,
): Record<string, string> {
  const merged: Record<string, string> = { ...fileVars };
  for (const [key, value] of Object.entries(processVars)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}
