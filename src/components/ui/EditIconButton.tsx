// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * EditIconButton — the shared compact pencil action for list rows.
 *
 * Icon-only controls must keep an accessible label — aria-label "Edit" —
 * and the shared Tooltip carries the same text for sighted pointer/keyboard
 * users (the app's styled tooltip, never the native browser tooltip).
 */
import { Pencil } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';

export function EditIconButton({
  onClick,
  disabled,
  title = 'Edit',
}: {
  onClick: () => void;
  disabled?: boolean;
  /** Accessible label / tooltip — defaults to "Edit". */
  title?: string;
}) {
  return (
    <Tooltip label={title}>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={title}
        className="shrink-0 h-7 w-7 flex items-center justify-center text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <Pencil className="h-3.5 w-3.5" />
      </button>
    </Tooltip>
  );
}
