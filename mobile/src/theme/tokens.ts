// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FUSION ONE mobile design tokens — the shared product design language
 * expressed for React Native (unified-application §35).
 *
 * The SAME design decisions as the web application: Roboto typography,
 * indigo primary actions, slate backgrounds, white surfaces, restrained
 * borders, Lucide-compatible icon geometry, and the existing
 * financial-status colors. Extracted as semantic tokens so every screen
 * expresses the same decisions; values mirror the web stylesheet.
 */

/** The ONE primary action color (indigo 600). */
export const INDIGO = '#4F46E5'
export const INDIGO_PRESSED = '#4338CA'
/** Financial-success green (paid / settled / active). */
export const SUCCESS = '#16A34A'
/** Financial-alert red (due / failed / cancelled). */
export const DANGER = '#DC2626'
/** Pending / warning amber. */
export const WARNING = '#D97706'
/** The violet financial-chart accent (dashboard/analytics series). */
export const VIOLET = '#8B5CF6'

/**
 * The dashboard chart-series register — the mobile mirror of the web
 * target's chart family (the softer presentation tones of the analytics
 * chart palette, plus the payments-direction pair). Declared ONCE here so
 * every dashboard visualization composes tokens and never hand-writes a
 * chart hex (the same register web/src/components/analytics/charts.tsx
 * renders with).
 */
export const CHART = {
  /** The softer indigo Sales series of the Business Activity graph. */
  softSales: '#7060DC',
  /** The softer violet Purchases series of the Business Activity graph. */
  softPurchases: '#B48FE6',
  /** The payments-received series (emerald). */
  moneyIn: '#059669',
  /** The payments-paid-out series (rose). */
  moneyOut: '#E11D48',
  /** The trade-in composition series of the stock overview (sky — the
   *  regular/trade-in pair the web stock bar renders). */
  tradeIn: '#0284C7',
  /** The settlement-arc gradient stops (the violet settlement family). */
  settlementGradientStart: '#6250D9',
  settlementGradientMid: '#8971E8',
  settlementGradientEnd: '#C394EF',
  /** The pale-lavender outstanding track under a settled arc. */
  settlementTrackOutstanding: '#D4C9F5',
  // ── The Analytics workspace's saturated series register (the exact hexes
  // the web charts module keeps in SERIES — the tab trends, the payment-state
  // donut, the ageing bars). Declared here so the analytics surfaces compose
  // tokens exactly like every other chart family.
  /** The Analytics indigo-600 Sales / Regular-purchase series. */
  sales: '#4F46E5',
  /** The Analytics violet-600 Purchases series. */
  purchases: '#7C3AED',
  /** The partially-settled state series (amber-600). */
  partial: '#D97706',
} as const

/** Slate page background (slate-100). */
export const SURFACE_BACKGROUND = '#F1F5F9'
/** White card surface. */
export const SURFACE_CARD = '#FFFFFF'
/** Restrained border (slate-200). */
export const BORDER = '#E2E8F0'
/** Primary text (slate-900). */
export const TEXT_PRIMARY = '#0F172A'
/** Secondary text (slate-500). */
export const TEXT_SECONDARY = '#64748B'
/** Disabled text (slate-400). */
export const TEXT_DISABLED = '#94A3B8'

/** Spacing scale (dp). */
export const SPACE = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const

/** Border radius scale (dp). */
export const RADIUS = {
  sm: 6,
  md: 10,
  lg: 16,
  pill: 9999,
} as const

/** Typography scale (dp = px at 1:1 device scaling). */
export const FONT = {
  caption: 12,
  body: 14,
  bodyLarge: 16,
  heading: 20,
  title: 24,
  display: 32,
} as const

/** The minimum accessible touch target (dp). */
export const TOUCH_TARGET_MIN = 44
