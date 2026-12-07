// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useState } from 'react'
import { useSession } from '@/components/providers/SessionProvider'
import { validateDisplayName, updateOwnDisplayName } from '@/features/profile/display-name'
import { useUsers } from '@/features/users/api'
import { UsersList } from '@/features/users/UsersList'
import { RoleBadge } from '@/features/users/RoleBadge'
import { UsersManagerDialog, type UsersDialogRequest } from '@/features/users/UsersManagerDialog'
import {
  ChangeEmailDialog,
  ChangePasswordDialog,
  PhoneDialog,
  PreferenceToggle,
  SessionsDialog,
} from '@/features/auth/SecurityDialogs'
import { useQuery } from '@tanstack/react-query'
import { fetchContacts } from '@/features/auth/api'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { useToast } from '@/components/ui/Toast'
import { PageContainer } from '@/components/ui/PageContainer'
import { PageGrid, PageGridColumn } from '@/components/ui/PageGrid'
import { SummaryCard } from '@/components/ui/SummaryCard'
import { KeyValueRow } from '@/components/ui/KeyValueRow'
import { StatusBadge } from '@/components/ui/StatusBadge'
import { Skeleton, SkeletonGroup } from '@/components/ui/Skeleton'
import {
  User,
  UserRound,
  Pencil,
  Mail,
  MessageCircle,
  ShieldCheck,
  KeyRound,
  Users,
  UserPlus,
  BadgeCheck,
  MonitorSmartphone,
} from 'lucide-react'

/** ACCOUNT — the identity card (left of the pair). Name (with the role
 *  pill at the ROW'S RIGHT EDGE — the trailing state slot, like the
 *  Verified pill; the role never occupies its own row), Email and
 *  WhatsApp number — the email appears exactly ONCE on the page, here.
 *  Every change happens through a focused dialog (never permanent forms);
 *  "Edit profile" in the card header opens the name dialog. The contacts
 *  read uses the SAME query key as the Security card's, so React Query
 *  serves both cards from one cached request.
 *
 *  The card is NATURAL height: the PageGrid top-aligns the pair
 *  (`items-start`) and no card stretches to its neighbour — rows keep
 *  their own comfortable rhythm (stretched cards strand dead space and
 *  artificially spread rows).
 *
 *  Loading-state contract: all three rows ALWAYS render from frame 1.
 *  While the contacts read pends, the contact-driven atoms (email and
 *  WhatsApp values, their pills) are Skeleton placeholders and their
 *  actions render as REAL disabled buttons (never hidden, never
 *  skeleton-shaped). The session-driven Name row (value + role pill)
 *  renders real values immediately. */
function AccountCard() {
  const { appUser, user, refreshAccess } = useSession()
  const { success } = useToast()
  const { data: contacts, isLoading, refetch } = useQuery({
    queryKey: ['auth', 'contacts'],
    queryFn: fetchContacts,
  })
  const pending = isLoading || !contacts

  const [editOpen, setEditOpen] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [emailOpen, setEmailOpen] = useState(false)
  const [phoneOpen, setPhoneOpen] = useState(false)

  const openEdit = () => {
    setNameDraft(appUser?.displayName ?? '')
    setEditError(null)
    setEditOpen(true)
  }

  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    const userId = user?.id
    if (!userId) return
    // Client-side pre-validation mirrors the database contract exactly.
    const validation = validateDisplayName(nameDraft)
    if (!validation.valid) {
      setEditError(validation.message)
      return
    }
    setSaving(true)
    setEditError(null)
    const result = await updateOwnDisplayName(userId, nameDraft)
    setSaving(false)
    if (!result.ok) {
      setEditError(result.message)
      return
    }
    // Confirmed success: refresh the session so the principal (and the
    // displayed name) updates — display_name stays the single source of truth.
    await refreshAccess()
    setEditOpen(false)
    success('Profile updated', 'Your name has been saved.')
  }

  return (
    <SummaryCard
      icon={User}
      title="Account"
      action={
        <Button variant="outline" size="sm" className="h-7 text-[11px]" onClick={openEdit}>
          <Pencil className="h-3 w-3" />
          Edit profile
        </Button>
      }
    >
      <SkeletonGroup active={pending}>
        <KeyValueRow
          icon={UserRound}
          label="Name"
          value={appUser?.displayName || 'Not set'}
          state={
            /* The role pill sits at the ROW'S RIGHT EDGE (the trailing
               state slot, like the Verified pill) — never its own row. */
            <RoleBadge role={appUser?.userType ?? null} />
          }
        />
        <KeyValueRow
          icon={Mail}
          label="Email"
          value={pending ? <Skeleton className="h-3.5 w-44" /> : contacts.email}
          state={
            pending ? (
              <Skeleton className="h-4 w-16 rounded-full" />
            ) : (
              <StatusBadge tone={contacts.emailVerified ? 'ok' : 'warn'} icon={BadgeCheck}>
                {contacts.emailVerified ? 'Verified' : 'Not verified'}
              </StatusBadge>
            )
          }
          action={
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => setEmailOpen(true)}
              disabled={pending}
              aria-label="Change email"
            >
              Change
            </Button>
          }
        />
        <KeyValueRow
          icon={MessageCircle}
          label="WhatsApp"
          value={
            pending ? (
              <Skeleton className="h-3.5 w-32" />
            ) : (
              contacts.phoneNumber ?? 'Not configured'
            )
          }
          state={
            pending ? null : contacts.phoneNumber ? (
              <StatusBadge tone={contacts.phoneVerified ? 'ok' : 'warn'} icon={BadgeCheck}>
                {contacts.phoneVerified ? 'Verified' : 'Not verified'}
              </StatusBadge>
            ) : undefined
          }
          action={
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => setPhoneOpen(true)}
              disabled={pending}
              aria-label="Manage WhatsApp number"
            >
              {pending ? 'Manage' : contacts.phoneNumber ? 'Change' : 'Add'}
            </Button>
          }
        />
      </SkeletonGroup>

      <Modal isOpen={editOpen} onClose={() => setEditOpen(false)} title="Edit profile" className="max-w-sm">
        <form onSubmit={saveEdit} className="space-y-3">
          <div className="space-y-1">
            <label htmlFor="account-name" className="text-xs font-medium text-slate-700">
              Name
            </label>
            <Input
              id="account-name"
              type="text"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              autoFocus
              autoComplete="name"
              icon={<UserRound className="h-4 w-4" />}
              aria-invalid={editError != null}
              disabled={saving}
            />
          </div>
          {editError && (
            <p className="text-xs text-rose-600" role="alert">
              {editError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={() => setEditOpen(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" className="h-8 bg-indigo-600 text-xs hover:bg-indigo-700" isLoading={saving} disabled={saving}>
              Save
            </Button>
          </div>
        </form>
      </Modal>
      <ChangeEmailDialog
        isOpen={emailOpen}
        onClose={() => setEmailOpen(false)}
        onContactsChanged={() => void refetch()}
      />
      <PhoneDialog
        isOpen={phoneOpen}
        onClose={() => setPhoneOpen(false)}
        contacts={contacts}
        onContactsChanged={() => void refetch()}
      />
    </SummaryCard>
  )
}

/** SECURITY — the security card (right of the pair). Password, the
 *  Verification method, and Signed-in devices. The verification-method
 *  control is a COMPACT segmented toggle that rides its row's trailing
 *  slot — IN FRONT of its text on the same line, never a full-width
 *  block stacked above/below it.
 *
 *  The card is NATURAL height (the PageGrid top-aligns the pair — no
 *  stretch, no flex-grow rows).
 *
 *  Loading-state contract: all three rows ALWAYS render from frame 1.
 *  While the contacts read pends, the toggle is a Skeleton placeholder;
 *  every action is a REAL button (disabled only while its data pends).
 *  The static rows (Password, Devices) render real values immediately.
 *  The contacts read shares the Account card's query key — one cached
 *  request serves both cards, and either card's refetch refreshes both. */
function SecurityCard() {
  const { data: contacts, isLoading, refetch } = useQuery({
    queryKey: ['auth', 'contacts'],
    queryFn: fetchContacts,
  })
  const pending = isLoading || !contacts

  const [passwordOpen, setPasswordOpen] = useState(false)
  const [sessionsOpen, setSessionsOpen] = useState(false)

  return (
    <SummaryCard icon={ShieldCheck} title="Security">
      <SkeletonGroup active={pending}>
        <KeyValueRow
          icon={KeyRound}
          label="Password"
          value="••••••••"
          action={
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => setPasswordOpen(true)}
              aria-label="Change password"
            >
              Change
            </Button>
          }
        />
        {/* Verification method — the compact segmented toggle rides the
            row's trailing slot: IN FRONT of its text on the same line,
            never a block stacked above/below it. */}
        <KeyValueRow
          icon={ShieldCheck}
          label="Verification method"
          value="Where verification codes are sent first"
          action={
            pending ? (
              <Skeleton className="h-7 w-44 rounded-lg" />
            ) : (
              <PreferenceToggle contacts={contacts} onChanged={() => void refetch()} />
            )
          }
        />
        <KeyValueRow
          icon={MonitorSmartphone}
          label="Signed-in devices"
          value="Manage where you're signed in"
          action={
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => setSessionsOpen(true)}
              aria-label="Manage signed-in devices"
            >
              Manage
            </Button>
          }
        />
      </SkeletonGroup>

      <ChangePasswordDialog isOpen={passwordOpen} onClose={() => setPasswordOpen(false)} />
      <SessionsDialog isOpen={sessionsOpen} onClose={() => setSessionsOpen(false)} />
    </SummaryCard>
  )
}

/** TEAM & ACCESS (owner only) — the full-width card that carries the user
 *  list INLINE: count line and one row per managed user (avatar,
 *  name/email/status, role pill, a "Manage" button — the old 3-dot icon is
 *  gone; deliberately NO search — the team is small and the full list is
 *  always visible). The focused dialogs handle the actions: the header
 *  "Add user" button opens the invitation dialog; a row's "Manage" button
 *  opens that user's details dialog. The dialog component is mounted ONLY
 *  while a request is active (request-driven), so every open starts from
 *  clean draft state and a confirmed action closes straight back to the
 *  refreshed list. Non-owners do not see this card at all (the
 *  authorization model hides the feature entirely — a regular user must
 *  not know team management exists). The count reads `users?.length ?? 0`
 *  in place — no collapse-then-expand, just the digit updating. */
function TeamAccessCard() {
  const { isOwner } = useSession()
  const { data: users, isLoading, isError, refetch } = useUsers(isOwner)
  const [request, setRequest] = useState<UsersDialogRequest | null>(null)

  if (!isOwner) return null
  const count = users?.length ?? 0

  return (
    <SummaryCard
      icon={Users}
      title="Team & access"
      description="Manage who can access FUSION ONE and their roles."
      action={
        <Button
          size="sm"
          className="h-7 bg-indigo-600 text-[11px] hover:bg-indigo-700"
          onClick={() => setRequest({ kind: 'add' })}
        >
          <UserPlus className="h-3.5 w-3.5" />
          Add user
        </Button>
      }
    >
      <div className="px-5 py-4">
        <p className="text-xs font-semibold text-slate-900">
          {count} {count === 1 ? 'person' : 'people'} {count === 1 ? 'has' : 'have'} access to FUSION ONE.
        </p>
        <div className="mt-3">
          <UsersList
            users={users}
            isLoading={isLoading}
            isError={isError}
            onRetry={() => void refetch()}
            onManage={(user) => setRequest({ kind: 'details', user })}
          />
        </div>
      </div>
      {/* Mounted only while a request is active — mount-fresh draft state. */}
      {request !== null && <UsersManagerDialog request={request} onClose={() => setRequest(null)} />}
    </SummaryCard>
  )
}

/**
 * /profile — the personal account + security hub, and (owner-only) Team &
 * access. Summary-driven and premium — every change happens through a
 * focused dialog, never a dumped form.
 *
 * Desktop composition (lg+): Account (6 cols) and Security (6 cols) side
 * by side, TOP-ALIGNED at NATURAL height — the grid never stretches a
 * card to its neighbour (`items-start`; stretched cards strand dead
 * space and spread rows artificially). Account carries the identity rows
 * (Name with the role pill at the row's right edge, Email, WhatsApp — the email
 * appears exactly ONCE); Security carries Password, Verification method
 * with its compact inline toggle, and Signed-in devices. Team & access is
 * a full-width card below carrying the user LIST INLINE (rows with
 * per-row Manage buttons — no search); its dialogs handle the focused
 * actions (Add user, per-user details). Below lg the cards stack in
 * source order. The
 * page itself is FLUID (PageContainer standard) — the content reflows
 * with the viewport, no stranded side margins at any screen size.
 *
 * Content is top-aligned and flows downward (never vertically centered).
 * Loading is structural (skeletons reserve the final layout); the static
 * chrome (card headers, row labels, action buttons) is stable from frame 1.
 */
export default function ProfilePage() {
  return (
    <PageContainer variant="standard">
      <div className="space-y-5">
        <div>
          <h1 className="text-sm font-semibold leading-none tracking-tight text-slate-900">Profile</h1>
          <p className="mt-1 text-[11px] text-slate-400">Your account, security and application access</p>
        </div>
        <PageGrid>
          <PageGridColumn span={6}>
            <AccountCard />
          </PageGridColumn>
          <PageGridColumn span={6}>
            <SecurityCard />
          </PageGridColumn>
        </PageGrid>
        <TeamAccessCard />
      </div>
    </PageContainer>
  )
}
