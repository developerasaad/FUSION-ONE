// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * UsersList — the managed-user list rendered INLINE in the Profile page's
 * Team & access card. The list moved OUT of the management dialog: the
 * section itself shows who has access, while the dialog handles the
 * focused actions only (Add user / per-user manage).
 *
 * Each row: avatar → name/email/status → role pill → a "Manage" button
 * (replaces the old 3-dot icon menu) that opens the User details dialog
 * through `onManage`. Loading is structural (skeleton rows reserve the
 * final layout); the error state offers an in-place retry; the list
 * scrolls past ~10 rows (max-h-96) so a large team never blows up the
 * card. Deliberately NO search: the team is small and the full list is
 * always visible.
 */
import { AlertCircle, Clock } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Skeleton, useSkeletonDelay } from '@/components/ui/Skeleton'
import { cn } from '@/components/ui/utils'
import { RoleBadge } from '@/features/users/RoleBadge'
import { STATE_LABEL, formatLastSeen, rowName } from '@/features/users/userView'
import type { AppUserView } from '@/features/users/api'

export function UsersList({
  users,
  isLoading,
  isError,
  onRetry,
  onManage,
}: {
  users: AppUserView[] | undefined
  isLoading: boolean
  isError: boolean
  onRetry: () => void
  /** Open the User details dialog for this user. */
  onManage: (user: AppUserView) => void
}) {
  const shimmering = useSkeletonDelay(isLoading)
  const list = users ?? []

  return (
    <div className="flex flex-col">
      {isLoading ? (
        <div className={cn('space-y-3 py-2', shimmering && 'skeleton-shimmer')} role="status" aria-live="polite">
          <span className="sr-only">Loading users…</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton className="h-8 w-8 rounded-full" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3 w-48" />
                <Skeleton className="h-2.5 w-28" />
              </div>
              <span className="w-16 shrink-0" aria-hidden />
            </div>
          ))}
        </div>
      ) : isError ? (
        <div className="flex flex-col items-center gap-3 py-8 text-center">
          <AlertCircle className="h-5 w-5 text-rose-400" />
          <p className="text-xs text-slate-500">Could not load users.</p>
          <Button size="sm" variant="outline" className="text-xs h-7" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : (
        <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto" data-testid="users-list">
          {list.map((u) => {
            const name = rowName(u)
            const lastSeen = formatLastSeen(u)
            return (
              <li key={u.id} className="flex items-center gap-3 py-3" data-testid="user-row">
                <div
                  className={cn(
                    'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                    u.state === 'blocked' ? 'bg-rose-50 text-rose-500' : 'bg-indigo-50 text-indigo-700',
                  )}
                >
                  {(name ?? u.email ?? '?')[0]?.toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  {name ? (
                    <>
                      <p className="truncate text-xs font-semibold text-slate-900">{name}</p>
                      <p className="truncate text-[11px] text-slate-500">{u.email ?? '—'}</p>
                    </>
                  ) : (
                    <p className="truncate text-xs font-semibold text-slate-900">{u.email ?? '—'}</p>
                  )}
                  <p className="mt-0.5 text-[10px] text-slate-400">
                    {u.state === 'blocked' ? (
                      <span className="text-rose-600">{name ? 'Blocked' : 'Name not set · Blocked'}</span>
                    ) : u.state === 'ready' ? (
                      <>
                        {!name && <span className="text-slate-500">Name not set</span>}
                        {!name && <span aria-hidden> · </span>}
                        <span className="text-emerald-600">Ready</span>
                        {lastSeen && (
                          <>
                            <span aria-hidden> · </span>
                            <Clock className="inline h-2.5 w-2.5 -mt-0.5" />
                            {' Last seen '}
                            {lastSeen}
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        {!name && <span className="text-slate-500">Name not set</span>}
                        {!name && <span aria-hidden> · </span>}
                        <span className="text-amber-600">{STATE_LABEL[u.state]}</span>
                      </>
                    )}
                  </p>
                </div>
                <RoleBadge role={u.userType} />
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 text-[11px]"
                  onClick={() => onManage(u)}
                  aria-label={`Manage ${name ?? u.email ?? 'user'}`}
                >
                  Manage
                </Button>
              </li>
            )
          })}
          {list.length === 0 && (
            <li className="px-2 py-8 text-center text-xs text-slate-400">
              No users yet. Use the Add user button to invite someone.
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
