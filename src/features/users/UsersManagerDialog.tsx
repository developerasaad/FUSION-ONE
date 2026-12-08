// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The Team & access action dialogs — request-driven and mount-fresh. The
 * user LIST lives inline in the Profile page's Team & access card
 * (UsersList); this component renders the focused action surfaces only:
 *
 *   { kind: 'add' }                 → the Add user form
 *   { kind: 'details', user }       → one user's manage view (role, block,
 *                                     reset, resend, remove)
 *
 * The card mounts this component only while a request is active, so every
 * open starts from clean draft state; after a confirmed mutation (or a
 * successful invitation) the dialog closes and the refreshed inline list
 * shows the result. Provisioning is users-domain only: mandatory email,
 * optional phone / display name / role, NO password, nothing pre-verified
 * — the invitee verifies their EMAIL by code and creates their own
 * password through the static /account-setup page (the phone is
 * ordinary optional text).
 */
import { useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { useToast } from '@/components/ui/Toast'
import { cn } from '@/components/ui/utils'
import {
  useInviteUser,
  useUserAction,
  useChangeUserRole,
  blockUser,
  unblockUser,
  resetUserPassword,
  removeUser,
  resendInvite,
  type AppUserView,
  type AppRole,
} from '@/features/users/api'
import { STATE_DOT, stateLabel, setupPending } from '@/features/users/userView'
import {
  Mail,
  KeyRound,
  ArrowLeftRight,
  Ban,
  Unlock,
  Trash2,
  Send,
} from 'lucide-react'

type ConfirmKind = 'block' | 'unblock' | 'reset' | 'remove' | 'resend' | 'role'

interface ConfirmCopy {
  title: string
  body: string
  confirm: string
  destructive?: boolean
}

function confirmCopy(kind: ConfirmKind, email: string, role?: AppRole): ConfirmCopy {
  switch (kind) {
    case 'block':
      return {
        title: 'Block user?',
        body: `${email} will no longer be able to access FUSION ONE until you unblock them.`,
        confirm: 'Block user',
        destructive: true,
      }
    case 'unblock':
      return { title: 'Unblock user?', body: `${email} will be able to access FUSION ONE again.`, confirm: 'Unblock' }
    case 'reset':
      return {
        title: 'Send password reset?',
        body: `${email} receives a notification email and completes the reset themselves on the sign-in page with a verification code.`,
        confirm: 'Send notification',
      }
    case 'resend':
      return {
        title: 'Resend setup email?',
        body: `A setup reminder email will be sent to ${email}, pointing at the account-setup page.`,
        confirm: 'Resend email',
      }
    case 'remove':
      return {
        title: 'Remove user?',
        body: 'This permanently removes their FUSION ONE account. Their invoices, parties, transactions, and store data will not be deleted.',
        confirm: 'Remove',
        destructive: true,
      }
    case 'role':
      return role === 'owner'
        ? {
            title: 'Make this user an owner?',
            body: `${email} will gain owner privileges — full access to store settings, WhatsApp message settings and user management, including changing roles.`,
            confirm: 'Make owner',
          }
        : {
            title: 'Change owner to user?',
            body: `${email} will no longer have owner privileges — they keep access to shared business data, but lose store settings and user management. Another active owner will remain.`,
            confirm: 'Change to user',
          }
  }
}

function successToast(kind: Exclude<ConfirmKind, 'role'>, email: string): { title: string; message: string } {
  switch (kind) {
    case 'block':
      return { title: 'User blocked', message: `${email} can no longer access FUSION ONE.` }
    case 'unblock':
      return { title: 'User unblocked', message: `${email} can access FUSION ONE again.` }
    case 'reset':
      return {
        title: 'Reset notification sent',
        message: `${email} will receive an email to set a new password with a verification code.`,
      }
    case 'resend':
      return { title: 'Setup email resent', message: `A new setup email was sent to ${email}.` }
    case 'remove':
      return { title: 'User removed', message: `${email} no longer has a FUSION ONE account.` }
  }
}

/** A full-width action row inside the User Details view. */
function ActionRow({
  icon: Icon,
  label,
  destructive,
  disabled,
  onClick,
}: {
  icon: typeof Mail
  label: string
  destructive?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-lg text-xs transition-colors text-left disabled:opacity-50 disabled:pointer-events-none',
        destructive
          ? 'font-semibold text-rose-600 hover:bg-rose-50'
          : 'font-medium text-slate-700 hover:bg-slate-50',
      )}
    >
      <Icon className={cn('h-3.5 w-3.5 shrink-0', !destructive && 'text-slate-400')} />
      {label}
    </button>
  )
}

/** What the card asks this dialog to show — exactly one surface at a time. */
export type UsersDialogRequest = { kind: 'add' } | { kind: 'details'; user: AppUserView }

export function UsersManagerDialog({ request, onClose }: { request: UsersDialogRequest; onClose: () => void }) {
  const invite = useInviteUser()
  const block = useUserAction(blockUser)
  const unblock = useUserAction(unblockUser)
  const reset = useUserAction(resetUserPassword)
  const remove = useUserAction(removeUser)
  const resend = useUserAction(resendInvite)
  const roleMutation = useChangeUserRole()
  const { success, error } = useToast()

  const isAdd = request.kind === 'add'
  const target = request.kind === 'details' ? request.user : null

  // Draft state — the component mounts fresh per request, so a previous
  // session's drafts never leak between opens or between users. The role
  // dropdown in User Details is a DRAFT too: changing it alone never saves
  // anything; only the confirmed "Change role" action mutates.
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [inviteRole, setInviteRole] = useState<'owner' | 'user'>('user')
  const [displayName, setDisplayName] = useState('')
  const [roleDraft, setRoleDraft] = useState<AppRole>(target?.userType === 'owner' ? 'owner' : 'user')
  const [confirm, setConfirm] = useState<{ kind: ConfirmKind; user: AppUserView; role?: AppRole } | null>(null)

  const mutationFor = (kind: Exclude<ConfirmKind, 'role'>) =>
    ({ block, unblock, reset, remove, resend })[kind]

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = email.trim()
    if (!trimmed) return
    try {
      await invite.mutateAsync({
        email: trimmed,
        phone: phone.trim() || undefined,
        role: inviteRole,
        displayName: displayName.trim() || undefined,
      })
      success(
        'Account created',
        `${trimmed} will receive an email to set up their account (no password was set — they verify their email with a code).`,
      )
      // Done — back to the card, where the refreshed list shows the newcomer.
      onClose()
    } catch (err) {
      error('Invite failed', err instanceof Error ? err.message : 'Please try again.')
    }
  }

  // Confirmation stacks on top of the open dialog (Cancel returns to it);
  // a CONFIRMED action closes everything — the inline list shows the result.
  const openConfirm = (kind: ConfirmKind, user: AppUserView, role?: AppRole) => {
    setConfirm({ kind, user, role })
  }

  const pendingMutation = confirm && confirm.kind !== 'role' ? mutationFor(confirm.kind) : null
  const confirmBusy = confirm
    ? confirm.kind === 'role'
      ? roleMutation.isPending
      : (pendingMutation?.isPending ?? false)
    : false

  const handleConfirm = async () => {
    if (!confirm || confirmBusy) return
    const emailOf = confirm.user.email ?? 'this user'
    try {
      if (confirm.kind === 'role' && confirm.role) {
        await roleMutation.mutateAsync({ userId: confirm.user.id, role: confirm.role })
        success('Role updated', `${emailOf} is now ${confirm.role === 'owner' ? 'an Owner' : 'a User'}.`)
      } else if (pendingMutation && confirm.kind !== 'role') {
        await pendingMutation.mutateAsync(confirm.user.id)
        const toast = successToast(confirm.kind, emailOf)
        success(toast.title, toast.message)
      }
      setConfirm(null)
      onClose()
    } catch (err) {
      // Keep the confirmation open: the owner can retry or cancel.
      error('Action failed', err instanceof Error ? err.message : 'Please try again.')
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={isAdd ? 'Add user' : 'User details'}
      className="max-w-md"
    >
      {isAdd && (
        <form onSubmit={handleInvite} className="space-y-4">
          <div className="space-y-1">
            <label htmlFor="invite-email" className="text-xs font-medium text-slate-700">
              Email <span className="text-rose-500">*</span>
            </label>
            <Input
              id="invite-email"
              type="email"
              placeholder="user@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus
              icon={<Mail className="h-4 w-4" />}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="invite-phone" className="text-xs font-medium text-slate-700">
              Phone <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <Input
              id="invite-phone"
              type="tel"
              placeholder="+919876543210"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="invite-name" className="text-xs font-medium text-slate-700">
              Display name <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <Input
              id="invite-name"
              type="text"
              placeholder="Full name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={120}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="invite-role" className="text-xs font-medium text-slate-700">
              Role
            </label>
            <Select
              value={inviteRole}
              onChange={(value) => setInviteRole(value === 'owner' ? 'owner' : 'user')}
              options={[
                { value: 'user', label: 'User — day-to-day operations' },
                { value: 'owner', label: 'Owner — full access incl. settings & users' },
              ]}
            />
          </div>
          <p className="text-[11px] leading-relaxed text-slate-400">
            No password is set here — the account stays locked until the user verifies their email
            with a code and creates their own password.
          </p>
          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="submit"
              size="sm"
              className="h-8 bg-indigo-600 text-xs hover:bg-indigo-700"
              isLoading={invite.isPending}
              disabled={invite.isPending || !email.trim()}
            >
              Send invitation
            </Button>
          </div>
        </form>
      )}

      {!isAdd && target && (
        <div>
          <div className="space-y-1 px-1">
            {target.displayName?.trim() ? (
              <>
                <p className="truncate text-sm font-semibold text-slate-900">
                  {target.displayName.trim()}
                </p>
                <p className="truncate text-xs text-slate-500">{target.email}</p>
              </>
            ) : (
              <p className="truncate text-sm font-semibold text-slate-900">{target.email}</p>
            )}
          </div>

          <div className="mt-4 space-y-3.5 px-1">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-700">Role</span>
              <Select
                value={roleDraft}
                onChange={(v) => setRoleDraft(v === 'owner' ? 'owner' : 'user')}
                options={[
                  { value: 'user', label: 'User' },
                  { value: 'owner', label: 'Owner' },
                ]}
                disabled={target.state !== 'ready'}
              />
              {target.state !== 'ready' && (
                <p className="text-[11px] text-slate-400">
                  {target.state === 'blocked'
                    ? 'Unblock this user to change their role.'
                    : 'This user has not finished account setup.'}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-700">Status</span>
              <p className="flex items-center gap-1.5 text-xs text-slate-700">
                <span
                  aria-hidden
                  className={cn('h-1.5 w-1.5 shrink-0 rounded-full', STATE_DOT[target.state])}
                />
                {stateLabel(target)}
              </p>
            </div>
          </div>

          <div className="mt-4 space-y-1">
            {(() => {
              const targetRole: AppRole = target.userType === 'owner' ? 'owner' : 'user'
              const roleEditable = target.state === 'ready'
              return (
                <>
                  <ActionRow
                    icon={ArrowLeftRight}
                    label="Change role"
                    disabled={!roleEditable || roleDraft === targetRole}
                    onClick={() => openConfirm('role', target, roleDraft)}
                  />
                  {targetRole === 'owner' ? (
                    <p className="px-3.5 pt-1 text-[11px] leading-relaxed text-slate-400">
                      Owners can&apos;t be blocked or removed. Change the role to User first.
                    </p>
                  ) : (
                    <>
                      {target.state === 'ready' && (
                        <>
                          <ActionRow
                            icon={KeyRound}
                            label="Reset password"
                            onClick={() => openConfirm('reset', target)}
                          />
                          <ActionRow icon={Ban} label="Block user" onClick={() => openConfirm('block', target)} />
                        </>
                      )}
                      {target.state === 'blocked' && (
                        <>
                          <ActionRow
                            icon={Unlock}
                            label="Unblock user"
                            onClick={() => openConfirm('unblock', target)}
                          />
                          <ActionRow
                            icon={KeyRound}
                            label="Reset password"
                            onClick={() => openConfirm('reset', target)}
                          />
                        </>
                      )}
                      {setupPending(target) && (
                        <ActionRow
                          icon={Send}
                          label="Resend setup email"
                          onClick={() => openConfirm('resend', target)}
                        />
                      )}
                      <div className="mt-2 border-t border-slate-100 pt-2">
                        <ActionRow
                          icon={Trash2}
                          label="Remove user"
                          destructive
                          onClick={() => openConfirm('remove', target)}
                        />
                      </div>
                    </>
                  )}
                </>
              )
            })()}
          </div>
        </div>
      )}

      {/* Purpose-specific confirmation for the chosen action. */}
      <Modal
        isOpen={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm ? confirmCopy(confirm.kind, confirm.user.email ?? 'this user', confirm.role).title : ''}
        hideClose
        className="max-w-md"
        footer={
          confirm && (
            <>
              <Button
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => setConfirm(null)}
                disabled={confirmBusy}
              >
                Cancel
              </Button>
              <Button
                variant={confirmCopy(confirm.kind, '', confirm.role).destructive ? 'danger' : 'primary'}
                size="sm"
                className="h-8 text-xs"
                onClick={() => void handleConfirm()}
                isLoading={confirmBusy}
                disabled={confirmBusy}
              >
                {confirmCopy(confirm.kind, confirm.user.email ?? 'this user', confirm.role).confirm}
              </Button>
            </>
          )
        }
      >
        {confirm && (
          <p className="text-sm leading-relaxed text-slate-600">
            {confirmCopy(confirm.kind, confirm.user.email ?? 'this user', confirm.role).body}
          </p>
        )}
      </Modal>
    </Modal>
  )
}
