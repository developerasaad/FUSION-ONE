// Copyright (c) 2026 developerasaad
// All rights reserved.

// ─────────────────────────────────────────────────────────────────────────────
// FUSION ONE WhatsApp template operator tool — pure matching + classification.
//
// Matching is EXACT and case-sensitive on BOTH the Meta template name AND the
// language code: a manifest entry counts as existing only when Meta lists a
// template with the identical name and identical language. Meta is the
// authority; this module only compares what Meta returned against the
// manifest contract.
// ─────────────────────────────────────────────────────────────────────────────

import type { TemplateManifestEntry } from "./manifest.ts";

/** A template as listed by Meta (GET /{WABA_ID}/message_templates). */
export interface MetaTemplateSummary {
  id: string;
  name: string;
  status: string;
  category?: string;
  language: string;
}

/**
 * The status this tool reports per manifest entry:
 *  - APPROVED / PENDING / REJECTED: Meta's review statuses, reported directly.
 *  - MISSING: no template with the exact name + language exists on Meta.
 *  - OTHER-STATUS:<raw>: any other Meta status (PAUSED, DISABLED, ARCHIVED,
 *    DELETED, IN_APPEAL, LIMIT_EXCEEDED, PENDING_DELETION, …) — shown raw so
 *    nothing is silently hidden from the operator.
 */
export type ClassifiedStatus = "APPROVED" | "PENDING" | "REJECTED" | "MISSING" | `OTHER-STATUS:${string}`;

const DIRECTLY_REPORTED_STATUSES = new Set(["APPROVED", "PENDING", "REJECTED"]);

export function classifyStatus(rawStatus: string | null | undefined): ClassifiedStatus {
  if (rawStatus == null) return "MISSING";
  const trimmed = rawStatus.trim();
  if (trimmed === "") return "MISSING";
  const normalized = trimmed.toUpperCase();
  if (DIRECTLY_REPORTED_STATUSES.has(normalized)) {
    return normalized as "APPROVED" | "PENDING" | "REJECTED";
  }
  return `OTHER-STATUS:${trimmed}`;
}

/** Exact, case-sensitive match on BOTH name AND language. */
export function findExactMatches(
  metaTemplates: readonly MetaTemplateSummary[],
  name: string,
  language: string,
): MetaTemplateSummary[] {
  return metaTemplates.filter((t) => t.name === name && t.language === language);
}

export interface EntryMatchResult {
  entry: TemplateManifestEntry;
  /** Exact name+language matches on Meta (normally 0 or 1). */
  matches: MetaTemplateSummary[];
  /** MISSING when no exact match exists. */
  status: ClassifiedStatus;
}

export function matchEntry(
  entry: TemplateManifestEntry,
  metaTemplates: readonly MetaTemplateSummary[],
): EntryMatchResult {
  const matches = findExactMatches(metaTemplates, entry.metaTemplateName, entry.language);
  const first = matches.length > 0 ? matches[0] : undefined;
  // An EXISTING template with an empty/unrecognized status must never be
  // reported as MISSING — that would invite a duplicate create. It surfaces
  // as OTHER-STATUS:UNKNOWN instead. Only a true absence is MISSING.
  const status =
    first === undefined
      ? "MISSING"
      : classifyStatus(first.status.trim() === "" ? "UNKNOWN" : first.status);
  return { entry, matches, status };
}

export function matchAllEntries(
  entries: readonly TemplateManifestEntry[],
  metaTemplates: readonly MetaTemplateSummary[],
): EntryMatchResult[] {
  return entries.map((entry) => matchEntry(entry, metaTemplates));
}

/** Meta templates not matched by any manifest entry — reported, never touched. */
export function countUnmatchedMetaTemplates(
  results: readonly EntryMatchResult[],
  metaTemplates: readonly MetaTemplateSummary[],
): number {
  const matched = new Set<string>();
  for (const result of results) {
    for (const m of result.matches) matched.add(`${m.id}\u0000${m.name}\u0000${m.language}`);
  }
  return metaTemplates.filter((t) => !matched.has(`${t.id}\u0000${t.name}\u0000${t.language}`)).length;
}

/** Status → count, in first-seen order (for the summary line). */
export function summarizeStatuses(results: readonly EntryMatchResult[]): { status: ClassifiedStatus; count: number }[] {
  const counts = new Map<ClassifiedStatus, number>();
  for (const result of results) {
    counts.set(result.status, (counts.get(result.status) ?? 0) + 1);
  }
  return [...counts.entries()].map(([status, count]) => ({ status, count }));
}
