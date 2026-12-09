// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Skeleton — the ONE shared loading-placeholder system.
 *
 * PREMIUM RESTRAINT PRINCIPLE: skeletons communicate "a meaningful content
 * region is loading" — they do not advertise every fetch. The application
 * should feel settled before all data is ready, so:
 *
 *   - DO keep the static chrome (titles, tabs, headings, button shells,
 *     icons, table headers, filters, descriptions) rendering from frame 1.
 *   - DO skeletonize meaningful content regions: the PDF/document canvas,
 *     substantial table/list rows, major dashboard card VALUES, chart plot
 *     areas, large content panels.
 *   - DO NOT shimmer data atoms: tiny text values, dates, names, short
 *     amounts, labels, metadata, badges, icons, static buttons, simple
 *     status values, small inline fields. For fast unresolved values prefer
 *     a static "—" or reserved blank space — never an animated bar.
 *   - DO render interactive-looking chrome (buttons, inputs, checkboxes) as
 *     REAL disabled controls while their data pends — never as a stronger
 *     placeholder surface.
 *   - DO keep ONE synchronized shimmer sweep per loading surface (never per
 *     bar), gated by the 150ms threshold so a fast load never flashes.
 *   - DO keep actions visible (real buttons, disabled while their data
 *     pends) — never replace a button with an anonymous skeleton rectangle.
 *
 * Three exports:
 *
 *   `Skeleton`          a static placeholder bar. Geometry comes entirely
 *                       from `className` (height/width/rounded) so each
 *                       skeleton matches the exact geometry of the real UI
 *                       it replaces (height, spacing, button sizes, action
 *                       groups). One tone only; it NEVER animates on its own.
 *
 *   `SkeletonGroup`     the loading-surface container: applies ONE
 *                       synchronized shimmer sweep (`skeleton-shimmer`) to
 *                       the whole group after the threshold, so a surface
 *                       reads as a single coherent highlight instead of
 *                       many unrelated gradients.
 *
 *   `useSkeletonDelay`  the loading threshold gate. It delays ONLY the
 *                       visual shimmer treatment, never the request and
 *                       never the content: requests that resolve inside the
 *                       grace period swap straight to content without a
 *                       shimmer flash, and a slow request only starts
 *                       showing motion after the grace period.
 *
 *   `Spinner`           the ONE shared inline spinner for ACTION states
 *                       (a real button showing work in flight) — replaces
 *                       every hand-rolled ring recipe.
 *
 * Motion behavior is defined centrally in `src/index.css` (the single base
 * surface, sweep direction/duration/easing, reduced-motion fallback).
 *
 * Usage (a meaningful content region skeletonizing together):
 *   <SkeletonGroup active={query.isLoading} className="grid grid-cols-2 gap-3">
 *     <Skeleton className="h-3.5 w-28" />
 *     <Skeleton className="h-3.5 w-24" />
 *   </SkeletonGroup>
 *
 * Static "—" for a fast unresolved atomic value (preferred over a bar):
 *   <InfoRow label="Customer" value={loading ? '—' : customer} />
 */
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { cn } from '@/components/ui/utils';

/**
 * Visual-only loading threshold.
 *
 * Returns false while `active` has been true for less than `delayMs`, and
 * true afterwards. Returns false immediately whenever `active` is false
 * (and resets), so a resolved request can never show a delayed skeleton.
 */
export function useSkeletonDelay(active: boolean, delayMs = 150): boolean {
  const [elapsed, setElapsed] = useState(false);

  useEffect(() => {
    if (!active) {
      setElapsed(false);
      return;
    }
    const t = window.setTimeout(() => setElapsed(true), delayMs);
    return () => window.clearTimeout(t);
  }, [active, delayMs]);

  return active && elapsed;
}

/**
 * A static placeholder bar. Geometry comes entirely from `className`
 * (height/width/rounded) so each skeleton can match the exact geometry of
 * the real UI it replaces (height, spacing, button sizes, action groups).
 */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('skeleton-bar', className)} />;
}

/**
 * A loading-surface container: renders its children inside the real layout
 * (pass the real layout classes as `className`) and applies ONE synchronized
 * shimmer sweep across the whole surface once the wait becomes noticeable.
 *
 * While active it carries `aria-busy` so assistive tech can announce the
 * region as loading; the geometry is identical in both states, so the
 * loading → loaded transition causes no layout shift.
 */
export function SkeletonGroup({
  active,
  delayMs = 150,
  className,
  children,
}: {
  /** True while the surface's data is unresolved. */
  active: boolean;
  delayMs?: number;
  className?: string;
  children: ReactNode;
}) {
  const shimmering = useSkeletonDelay(active, delayMs);
  return (
    <div className={cn(className, shimmering && 'skeleton-shimmer')} aria-busy={active || undefined}>
      {children}
    </div>
  );
}

/**
 * The ONE shared inline spinner — the ACTION-state indicator (a real button
 * showing work in flight, an inline control fetching its options). It is
 * essential feedback, so it is preserved under prefers-reduced-motion.
 *
 * Overlays (the current-colored variant used inside solid buttons) pass
 * `className="border-current border-t-transparent"`.
 */
export function Spinner({
  size = 'sm',
  className,
}: {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const sizeCls = {
    xs: 'h-3 w-3 border-[1.5px]',
    sm: 'h-3.5 w-3.5 border-2',
    md: 'h-5 w-5 border-2',
    lg: 'h-6 w-6 border-2',
  }[size];
  return (
    <span
      aria-hidden="true"
      className={cn('inline-block animate-spin rounded-full border-slate-300 border-t-slate-600', sizeCls, className)}
    />
  );
}
