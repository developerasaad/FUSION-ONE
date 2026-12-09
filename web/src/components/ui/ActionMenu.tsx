// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ActionMenu — the shared quick-action menu (the invoice lists' ⋮ menu and
 * the header's consolidated "New ▾" control).
 *
 * One implementation of the trigger button, open state, outside-click and
 * Escape handling, the portal layer, and the anchored positioning (flips
 * above the trigger when the viewport has more room there). The pages only
 * declare their menu items.
 *
 * The trigger is customizable: the default renders the compact ⋮ icon
 * button; `triggerContent` renders a custom labeled trigger (the header's
 * "New ▾" consolidation) with an accessible name from `triggerLabel`.
 *
 * Keyboard behavior: opening the menu focuses its first item (the menu is
 * real focusable content, not a hover surface), ArrowUp/ArrowDown move
 * between items, and Escape closes the menu and returns focus to the
 * trigger. Outside pointer presses dismiss.
 *
 * Event isolation (the list rows are clickable): both the trigger and the
 * portal layer stop propagation, so opening the menu or running an action
 * never bubbles into the row's navigation onClick.
 */
import { useEffect, useRef, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MoreVertical } from 'lucide-react';
import { cn } from '@/components/ui/utils';
import { Tooltip } from '@/components/ui/Tooltip';
import { useAnchoredOverlay } from '@/components/ui/anchored-overlay';

export interface ActionMenuItem {
  icon: ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
  /**
   * 'warning' renders the destructive style — amber text, semibold, with a
   * top separator (used by Cancel Invoice).
   */
  tone?: 'default' | 'warning';
}

export interface ActionMenuProps {
  items: ActionMenuItem[];
  /** Accessible name of the trigger button (default "More actions"). */
  triggerLabel?: string;
  /** Custom trigger content (icon + visible label). The default is the ⋮ icon. */
  triggerContent?: ReactNode;
  /** Extra classes for the trigger button (sizing/variant of custom triggers). */
  triggerClassName?: string;
  /** Disable the trigger entirely (e.g. read-only historical mode). */
  disabled?: boolean;
}

export function ActionMenu({
  items,
  triggerLabel = 'More actions',
  triggerContent,
  triggerClassName,
  disabled = false,
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerButtonRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const { triggerRef, overlayRef, style } = useAnchoredOverlay<HTMLButtonElement, HTMLDivElement>({
    open,
    align: 'right',
    gap: 4,
  });

  // Close on outside click. The menu lives in a portal, so its clicks are
  // outside the trigger in the DOM — the portal layer must count as "inside".
  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (
        triggerRef.current?.contains(e.target as Node) ||
        overlayRef.current?.contains(e.target as Node)
      ) return;
      setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open, triggerRef, overlayRef]);

  // Close on Escape — focus returns to the trigger (keyboard dismissal).
  useEffect(() => {
    if (!open) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerButtonRef.current?.focus();
      }
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open]);

  // Focus management: the open menu focuses its first item, and the items
  // own arrow-key navigation between them.
  useEffect(() => {
    if (!open) return;
    itemRefs.current[0]?.focus();
  }, [open]);

  const onItemKeyDown = (index: number) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const count = items.length;
    const next = e.key === 'ArrowDown' ? (index + 1) % count : (index - 1 + count) % count;
    itemRefs.current[next]?.focus();
  };

  const setItemRef = (index: number) => (node: HTMLButtonElement | null) => {
    itemRefs.current[index] = node;
  };

  const defaultTrigger = (
    <MoreVertical className="h-3.5 w-3.5" />
  );

  return (
    <>
      <Tooltip label={triggerLabel} disabled={open || disabled}>
        <button
          ref={(node: HTMLButtonElement | null) => {
            triggerButtonRef.current = node;
            (triggerRef as React.MutableRefObject<HTMLButtonElement | null>).current = node;
          }}
          onClick={e => {
            e.stopPropagation();
            setOpen(v => !v);
          }}
          disabled={disabled}
          aria-label={triggerLabel}
          aria-haspopup="menu"
          aria-expanded={open}
          className={cn(
            'shrink-0 h-7 w-7 flex items-center justify-center rounded-md transition-colors',
            triggerContent && 'gap-1.5 px-2 w-auto h-8 border rounded-lg bg-white border-slate-300 text-slate-700 hover:bg-slate-50 hover:text-slate-900 shadow-sm',
            triggerContent && open && 'bg-slate-100 border-slate-300 text-slate-900',
            !triggerContent && (open ? 'bg-slate-100 text-slate-700' : 'text-slate-400 hover:text-slate-700 hover:bg-slate-100'),
            triggerClassName,
          )}
        >
          {triggerContent ?? defaultTrigger}
        </button>
      </Tooltip>

      {open && typeof window !== 'undefined' && createPortal(
        <div
          ref={overlayRef}
          role="menu"
          aria-label={triggerLabel}
          onClick={e => e.stopPropagation()}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              setOpen(false);
              triggerButtonRef.current?.focus();
            }
          }}
          style={style ?? undefined}
          className={cn(
            'z-[60] w-44 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden menu-fade-in',
            !style && 'invisible',
          )}
        >
          {items.map((item, i) => (
            <button
              key={i}
              ref={setItemRef(i)}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
              onKeyDown={onItemKeyDown(i)}
              className={cn(
                'w-full flex items-center gap-2.5 px-3.5 py-2.5 text-xs transition-colors',
                item.tone === 'warning'
                  ? 'font-semibold text-amber-700 hover:bg-amber-50 border-t border-slate-100'
                  : 'font-medium text-slate-700 hover:bg-slate-50',
              )}
            >
              <item.icon className={cn('h-3.5 w-3.5', item.tone !== 'warning' && 'text-slate-400')} />
              {item.label}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
