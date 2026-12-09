// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * RoleBadge — the application's ONE compact role pill for managed users
 * (Owner / User). Shared by the Profile identity row (the role rides
 * beside the name instead of occupying its own row) and the Team &
 * access list, so both surfaces speak the same visual language.
 */
import { cn } from '@/components/ui/utils'
import type { AppRole } from '@/features/users/api'

export function RoleBadge({ role, className }: { role: AppRole | null; className?: string }) {
  const owner = role === 'owner'
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold',
        owner
          ? 'border-indigo-100 bg-indigo-50 text-indigo-700'
          : 'border-slate-200 bg-slate-50 text-slate-600',
        className,
      )}
    >
      {owner ? 'Owner' : 'User'}
    </span>
  )
}
