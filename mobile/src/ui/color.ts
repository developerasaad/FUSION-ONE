// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Token-derived color helpers for the mobile UI kit.
 *
 * The design language owns every COLOR (theme/tokens.ts — no raw hex may
 * exist outside it). Some surfaces need a TINT of a token (badge
 * backgrounds, scrim overlays, sheet backdrops). This helper DERIVES those
 * tints from the token values as 8-digit RRGGBBAA hex — the same design
 * decisions, expressed with an alpha channel, so no new color ever enters
 * the product.
 */

/** Append an alpha channel to a 6-digit token hex (0–1 → RRGGBBAA). */
export function withAlpha(hex: string, alpha: number): string {
  const clamped = Math.min(1, Math.max(0, alpha))
  const a = Math.round(clamped * 255)
    .toString(16)
    .padStart(2, '0')
  return `${hex}${a}`
}
