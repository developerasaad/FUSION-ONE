// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Tooltip — the application's ONE styled tooltip primitive.
 *
 * Replaces the native browser/OS tooltip presentation (HTML `title`
 * attributes) with the FUSION ONE design language: a dark-slate surface,
 * high-contrast light text, the application font, a soft 6px radius,
 * compact padding, a small directional arrow and a subtle fade — never
 * the Windows-native white rectangle.
 *
 * Rendering rides the app's ONE overlay-positioning mechanism
 * (useAnchoredOverlay): the tooltip is a fixed-position layer portalled to
 * document.body, so it can never be clipped by the Sidebar's overflow
 * container, a dialog or any scroll ancestor, it flips or clamps at
 * viewport edges, and it stays glued to its trigger while ancestors scroll
 * or the window resizes.
 *
 * Behavior:
 *  - opens on pointer hover after a ~300ms delay (touch pointers never
 *    open it — a tooltip must not linger after touch interaction);
 *  - opens on keyboard focus immediately (focus is an explicit intent);
 *  - closes on pointer exit, focus loss and Escape;
 *  - closes on route navigation (a stale tooltip never outlives its page);
 *  - unmounts together with its trigger (the layer is owned by the child's
 *    subtree);
 *  - never blocks interaction: the layer carries pointer-events:none.
 *
 * It is a NONINTERACTIVE informational surface (role="tooltip"): it is
 * never the only accessible label of a control — triggers keep their
 * aria-labels; the tooltip supplements them for sighted pointer/keyboard
 * users.
 *
 * `whenTruncated` restricts the tooltip to elements that actually overflow
 * (the truncation use case: a `truncate`d label exposes its complete
 * value only when it is genuinely clipped).
 */
import { Children, cloneElement, isValidElement } from 'react'
import { useEffect, useRef, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useInRouterContext, useLocation } from 'react-router'
import { cn } from '@/components/ui/utils'
import { useAnchoredOverlay } from '@/components/ui/anchored-overlay'
import type { AnchoredOverlayPlacement } from '@/components/ui/anchored-overlay'

/** The appearance delay for pointer hover (250–350ms window, tuned to 300). */
const OPEN_DELAY_MS = 300

export interface TooltipProps {
  /** The tooltip's text (kept small and informational). */
  label: ReactNode
  /** Preferred side of the trigger. Default 'bottom' (header controls);
   *  the Sidebar rail uses 'right'. */
  placement?: AnchoredOverlayPlacement
  /** Suppress the tooltip entirely (e.g. while a menu is open, or on the
   *  expanded Sidebar where the label is fully readable). */
  disabled?: boolean
  /** Open only when the child element actually overflows its box (the
   *  truncation-tooltip use case). */
  whenTruncated?: boolean
  children: ReactElement
}

export function Tooltip({ label, placement = 'bottom', disabled = false, whenTruncated = false, children }: TooltipProps) {
  const [open, setOpen] = useState(false)
  const [arrow, setArrow] = useState<'up' | 'down' | 'left' | 'right'>('up')
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { triggerRef, overlayRef, style } = useAnchoredOverlay<HTMLDivElement, HTMLDivElement>({
    open,
    placement,
    gap: 6,
    viewportPadding: 8,
  })
  // Route navigation dismisses the tooltip (when a Router context exists —
  // the dismissal watcher is a child component that only mounts in-router,
  // so the primitive also works in router-less renders).
  const inRouter = useInRouterContext()

  // Escape dismisses an open tooltip (keyboard dismissal).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        clearTimer()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  // A trigger that becomes suppressed (its menu opens, the sidebar expands)
  // must close immediately — never keep showing over the now-open surface.
  useEffect(() => {
    if (disabled) {
      clearTimer()
      setOpen(false)
    }
  }, [disabled])

  function clearTimer() {
    if (openTimer.current != null) {
      clearTimeout(openTimer.current)
      openTimer.current = null
    }
  }

  function scheduleOpen() {
    clearTimer()
    openTimer.current = setTimeout(() => setOpen(true), OPEN_DELAY_MS)
  }

  function showNow() {
    clearTimer()
    setOpen(true)
  }

  function hide() {
    clearTimer()
    setOpen(false)
  }

  // Which edge the arrow sits on, derived from the ACTUAL rendered
  // position (the overlay may have flipped) — measured once positioned.
  useEffect(() => {
    if (!open || !style) return
    const trigger = triggerRef.current
    const overlay = overlayRef.current
    if (!trigger || !overlay) return
    const t = trigger.getBoundingClientRect()
    const o = overlay.getBoundingClientRect()
    const horizontal = placement === 'right' || placement === 'left'
    if (horizontal) {
      setArrow(o.left > t.right ? 'left' : 'right')
    } else {
      setArrow(o.top > t.bottom ? 'up' : 'down')
    }
  }, [open, style, placement, triggerRef, overlayRef])

  if (!isValidElement(children)) return children
  const child = Children.only(children) as ReactElement<{
    onPointerEnter?: (e: React.PointerEvent) => void
    onPointerLeave?: (e: React.PointerEvent) => void
    onFocus?: (e: React.FocusEvent) => void
    onBlur?: (e: React.FocusEvent) => void
    ref?: unknown
  }>
  const existing = child.props

  const triggerIsTruncated = (): boolean => {
    if (!whenTruncated) return true
    const el = triggerRef.current
    if (!el) return false
    // An element with hidden overflow reports scrollWidth beyond its box
    // exactly when its content is clipped (the `truncate` class case).
    return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
  }

  const trigger = cloneElement(child, {
    ...existing,
    onPointerEnter: (e: React.PointerEvent) => {
      existing.onPointerEnter?.(e)
      if (disabled) return
      // Touch pointers never open the tooltip (no lingering tooltip after
      // touch interaction); mouse/pen hover opens after the delay.
      if (e.pointerType === 'touch') return
      if (!triggerIsTruncated()) return
      scheduleOpen()
    },
    onPointerLeave: (e: React.PointerEvent) => {
      existing.onPointerLeave?.(e)
      hide()
    },
    onFocus: (e: React.FocusEvent) => {
      existing.onFocus?.(e)
      if (disabled) return
      if (!triggerIsTruncated()) return
      showNow()
    },
    onBlur: (e: React.FocusEvent) => {
      existing.onBlur?.(e)
      hide()
    },
    ref: (node: HTMLDivElement | null) => {
      // Merge our trigger ref with any ref the child already carries.
      (triggerRef as React.MutableRefObject<HTMLDivElement | null>).current = node
      const prev = existing.ref
      if (typeof prev === 'function') prev(node)
      else if (prev && typeof prev === 'object' && 'current' in prev)
        (prev as React.MutableRefObject<unknown>).current = node
    },
  })

  return (
    <>
      {trigger}
      {inRouter && <TooltipRouteDismiss onClose={hide} />}
      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={overlayRef}
            role="tooltip"
            style={style ?? undefined}
            className={cn(
              'tooltip-pop pointer-events-none z-[70] max-w-[240px] px-2.5 py-1.5 rounded-md text-[11px] font-medium leading-snug text-slate-100 bg-slate-800 shadow-sm',
              !style && 'invisible',
            )}
          >
            {label}
            <span data-tooltip-arrow={arrow} aria-hidden="true" />
          </div>,
          document.body,
        )}
    </>
  )
}

/** Route navigation dismisses the tooltip — it must never outlive the page
 *  that owns its trigger. Mounted only inside a Router context (via the
 *  Tooltip's useInRouterContext gate) so the primitive also works in
 *  router-less renders such as dialog unit tests. */
function TooltipRouteDismiss({ onClose }: { onClose: () => void }) {
  const location = useLocation()
  useEffect(() => {
    onClose()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location])
  return null
}
