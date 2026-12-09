// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Tooltip — the shared styled tooltip primitive's behavior contract
 * (§ the centralized tooltip redesign). These tests exercise ACTUAL
 * interaction behavior (pointer enter/leave, focus/blur, Escape,
 * navigation), not just component markup:
 *
 *   - hover after the ~300ms delay opens the application-styled layer;
 *   - pointer exit, focus loss and Escape dismiss it;
 *   - route navigation removes stale tooltip layers;
 *   - touch pointers never open it (no lingering tooltip after touch);
 *   - the disabled prop suppresses it entirely;
 *   - the layer is non-interactive (pointer-events none) — it can never
 *     block its own trigger;
 *   - `whenTruncated` opens only for elements that actually overflow;
 *   - the trigger keeps its accessible name (the tooltip is never the only
 *     label of an icon-only control).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Link } from 'react-router'
import { Tooltip } from '@/components/ui/Tooltip'

const DELAY = 300

function TestHost() {
  return (
    <MemoryRouter initialEntries={['/']}>
      <Tooltip label="Save the form">
        <button type="button" aria-label="Save">S</button>
      </Tooltip>
    </MemoryRouter>
  )
}

/**
 * Fires the pointerover/pointerout pair React synthesizes onPointerEnter/
 * onPointerLeave from (dispatching the non-bubbling enter/leave events
 * directly never reaches React's delegated listeners).
 */
function hover(element: Element, pointerType: 'mouse' | 'touch' = 'mouse') {
  act(() => {
    element.dispatchEvent(
      new PointerEvent('pointerover', { bubbles: true, pointerType }),
    )
  })
}

function pointerLeave(element: Element) {
  act(() => {
    element.dispatchEvent(
      new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }),
    )
  })
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Tooltip — interaction behavior', () => {
  it('opens the styled layer after the hover delay and dismisses on pointer exit', async () => {
    render(<TestHost />)
    const trigger = screen.getByRole('button', { name: 'Save' })
    hover(trigger)
    // Not yet visible before the delay.
    expect(screen.queryByRole('tooltip')).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELAY + 50)
    })
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.textContent).toContain('Save the form')
    // The layer is a NONINTERACTIVE informational surface.
    expect(tooltip.className).toContain('pointer-events-none')
    // Pointer exit dismisses it.
    pointerLeave(trigger)
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  })

  it('opens immediately on keyboard focus and dismisses on blur', async () => {
    render(<TestHost />)
    const trigger = screen.getByRole('button', { name: 'Save' })
    act(() => {
      trigger.focus()
      fireEvent.focus(trigger)
    })
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.textContent).toContain('Save the form')
    act(() => {
      trigger.blur()
      fireEvent.blur(trigger)
    })
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  })

  it('Escape dismisses the open tooltip', async () => {
    render(<TestHost />)
    const trigger = screen.getByRole('button', { name: 'Save' })
    hover(trigger)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELAY + 50)
    })
    expect(await screen.findByRole('tooltip')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  })

  it('route navigation removes the stale tooltip layer', async () => {
    render(
      <MemoryRouter initialEntries={['/a']}>
        <Tooltip label="Navigation tip">
          <Link to="/b">Go</Link>
        </Tooltip>
      </MemoryRouter>,
    )
    const link = screen.getByRole('link', { name: 'Go' })
    hover(link)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELAY + 50)
    })
    expect(await screen.findByRole('tooltip')).toBeTruthy()
    // Navigating away dismisses the stale layer — it never outlives the
    // page that owns its trigger.
    fireEvent.click(link)
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  })

  it('touch pointers never open the tooltip (no lingering surface after touch interaction)', async () => {
    render(<TestHost />)
    const trigger = screen.getByRole('button', { name: 'Save' })
    act(() => {
      hover(trigger, 'touch')
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELAY * 3)
    })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('the disabled prop suppresses the tooltip entirely', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Tooltip label="Suppressed" disabled>
          <button type="button" aria-label="Silent">X</button>
        </Tooltip>
      </MemoryRouter>,
    )
    const trigger = screen.getByRole('button', { name: 'Silent' })
    hover(trigger)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELAY * 3)
    })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('whenTruncated opens only for elements that actually overflow', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <Tooltip label="The complete value" whenTruncated>
          <span className="truncate" style={{ display: 'block', width: '40px', overflow: 'hidden', whiteSpace: 'nowrap' }}>
            A genuinely truncated long piece of text
          </span>
        </Tooltip>
      </MemoryRouter>,
    )
    const el = container.querySelector('span')!
    // jsdom does not perform layout — scrollWidth reports the same as
    // clientWidth (0), so the truncation gate keeps the tooltip closed.
    // Simulate a measured overflow by overriding the properties.
    Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => 480 })
    Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => 40 })
    hover(el)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELAY + 50)
    })
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.textContent).toContain('The complete value')
  })

  it('whenTruncated stays closed when the content is not clipped', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <Tooltip label="Never shown" whenTruncated>
          <span style={{ display: 'block', width: '40px' }}>short</span>
        </Tooltip>
      </MemoryRouter>,
    )
    const el = container.querySelector('span')!
    Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => 40 })
    Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => 40 })
    hover(el)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELAY * 3)
    })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('the trigger keeps its accessible name (the tooltip is never the only label)', async () => {
    render(<TestHost />)
    const trigger = screen.getByRole('button', { name: 'Save' })
    expect(trigger.getAttribute('aria-label')).toBe('Save')
    hover(trigger)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELAY + 50)
    })
    await screen.findByRole('tooltip')
    expect(trigger.getAttribute('aria-label')).toBe('Save')
  })

  it('hovering the layer never blocks clicking the trigger (noninteractive layer)', async () => {
    const onClick = vi.fn()
    render(
      <MemoryRouter initialEntries={['/']}>
        <Tooltip label="A tip">
          <button type="button" aria-label="Go" onClick={onClick}>G</button>
        </Tooltip>
      </MemoryRouter>,
    )
    const trigger = screen.getByRole('button', { name: 'Go' })
    hover(trigger)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DELAY + 50)
    })
    const tooltip = await screen.findByRole('tooltip')
    // The layer sits in the DOM but ignores pointer events.
    expect(tooltip.className).toContain('pointer-events-none')
    fireEvent.click(trigger)
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

