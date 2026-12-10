// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * UsersScreen — the owner-only Team & access administration of the mobile
 * application (the pushed route /settings/users, reached from Settings →
 * Users; the behavioral references are the web target's ProfilePage Team &
 * access card + UsersList + UsersManagerDialog): the managed-user list and
 * the focused administration actions over the core users contracts —
 * provision (invite), invite resend, block/unblock, admin-requested password
 * reset, role change, removal — with the owner gate and the exact web
 * eligibility rules (owners can't be blocked or removed; role changes need
 * a ready account; resend only while setup is pending; removal preserves
 * shared business data).
 *
 * The backend re-resolves the caller (owner) on every request; the
 * client-side gate is UX only — a non-owner sees the honest notice.
 */
import { useState } from 'react'
import { FlatList, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AlertCircle, UserPlus, Users } from 'lucide-react-native'

import { ScreenHeader } from '@/components/ScreenHeader'
import { EmptyState } from '@/ui/EmptyState'
import { Button, Field, ModalSheet, PickerField, Skeleton, StatusBadge } from '@/ui'
import { useSession } from '@/platform/session'
import { alertDialog, confirmDialog } from '@/platform/confirm'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import type { AppRole, AppUserView } from '@fusion-one/core'

import {
  blockUser,
  removeUser,
  resetUserPassword,
  resendInvite,
  unblockUser,
  useChangeUserRole,
  useInviteUser,
  useUserAction,
  useUsers,
} from './api'
import { STATE_DOT, formatLastSeen, roleLabel, rowName, setupPending, stateLabel } from './user-view'

// ── The add-user sheet ──────────────────────────────────────────────────────

function AddUserSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const invite = useInviteUser()
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [role, setRole] = useState<AppRole>('user')
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    const trimmed = email.trim()
    if (trimmed.length === 0 || invite.isPending) return
    setError(null)
    try {
      await invite.mutateAsync({
        email: trimmed,
        phone: phone.trim() || undefined,
        role,
        displayName: displayName.trim() || undefined,
      })
      alertDialog({
        title: 'Account created',
        message: `${trimmed} will receive an email to set up their account (no password was set — they verify their email with a code).`,
      })
      setEmail('')
      setPhone('')
      setDisplayName('')
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Please try again.')
    }
  }

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.sheetTitle}>
        Add user
      </Text>
      <Field
        label="Email"
        required
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        error={error}
        hint="The invitation email points at the account-setup page."
      />
      <Field
        label="Phone (optional)"
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
      />
      <Field
        label="Display name (optional)"
        value={displayName}
        onChangeText={setDisplayName}
        hint={null}
      />
      <PickerField
        label="Role"
        value={role}
        options={[
          { value: 'user', label: 'User — day-to-day operations' },
          { value: 'owner', label: 'Owner — full access incl. settings & users' },
        ]}
        onSelect={(value) => setRole(value === 'owner' ? 'owner' : 'user')}
        placeholder="User"
        sheetTitle="Role"
      />
      <Text style={styles.sheetNote}>
        No password is set here — the account stays locked until the user verifies their email
        with a code and creates their own password.
      </Text>
      <View style={styles.sheetActions}>
        <Button title="Cancel" variant="outline" onPress={onClose} disabled={invite.isPending} />
        <Button
          title="Send invitation"
          onPress={() => void submit()}
          disabled={email.trim().length === 0 || invite.isPending}
          loading={invite.isPending}
        />
      </View>
    </ModalSheet>
  )
}

// ── The per-user manage sheet ───────────────────────────────────────────────

type ConfirmKind = 'block' | 'unblock' | 'reset' | 'remove' | 'resend' | 'role'

/** The web dialog's exact confirmation + success copy. */
function confirmCopy(kind: ConfirmKind, email: string, role?: AppRole) {
  switch (kind) {
    case 'block':
      return {
        title: 'Block user?',
        body: `${email} will no longer be able to access FUSION ONE until you unblock them.`,
        confirm: 'Block user',
        destructive: true,
      }
    case 'unblock':
      return {
        title: 'Unblock user?',
        body: `${email} will be able to access FUSION ONE again.`,
        confirm: 'Unblock',
        destructive: false,
      }
    case 'reset':
      return {
        title: 'Send password reset?',
        body: `${email} receives a notification email and completes the reset themselves on the sign-in page with a verification code.`,
        confirm: 'Send notification',
        destructive: false,
      }
    case 'resend':
      return {
        title: 'Resend setup email?',
        body: `A setup reminder email will be sent to ${email}, pointing at the account-setup page.`,
        confirm: 'Resend email',
        destructive: false,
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
            destructive: false,
          }
        : {
            title: 'Change owner to user?',
            body: `${email} will no longer have owner privileges — they keep access to shared business data, but lose store settings and user management. Another active owner will remain.`,
            confirm: 'Change to user',
            destructive: false,
          }
  }
}

function successCopy(kind: Exclude<ConfirmKind, 'role'>, email: string): { title: string; message: string } {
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

function ManageUserSheet({
  user,
  onClose,
}: {
  user: AppUserView
  onClose: () => void
}) {
  const block = useUserAction(blockUser)
  const unblock = useUserAction(unblockUser)
  const reset = useUserAction(resetUserPassword)
  const remove = useUserAction(removeUser)
  const resend = useUserAction(resendInvite)
  const roleMutation = useChangeUserRole()

  const [roleDraft, setRoleDraft] = useState<AppRole>(user.userType === 'owner' ? 'owner' : 'user')
  const [busy, setBusy] = useState(false)

  const emailOf = user.email ?? 'this user'
  const targetRole: AppRole = user.userType === 'owner' ? 'owner' : 'user'
  const roleEditable = user.state === 'ready'

  const runConfirmed = async (kind: ConfirmKind) => {
    const copy = confirmCopy(kind, emailOf, roleDraft)
    const confirmed = await confirmDialog({
      title: copy.title,
      message: copy.body,
      confirmLabel: copy.confirm,
      cancelLabel: 'Cancel',
      destructive: copy.destructive,
    })
    if (!confirmed) return
    setBusy(true)
    try {
      if (kind === 'role') {
        await roleMutation.mutateAsync({ userId: user.id, role: roleDraft })
        alertDialog({
          title: 'Role updated',
          message: `${emailOf} is now ${roleDraft === 'owner' ? 'an Owner' : 'a User'}.`,
        })
      } else {
        const action = { block, unblock, reset, remove, resend }[kind]
        await action.mutateAsync(user.id)
        const toast = successCopy(kind, emailOf)
        alertDialog({ title: toast.title, message: toast.message })
      }
      onClose()
    } catch (cause) {
      // The notice keeps the sheet open: the owner can retry or dismiss.
      alertDialog({
        title: 'Action failed',
        message: cause instanceof Error ? cause.message : 'Please try again.',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <ModalSheet visible onClose={onClose}>
      <View style={styles.sheetIdentity}>
        {rowName(user) != null ? (
          <>
            <Text style={styles.sheetTitle}>{rowName(user)}</Text>
            <Text style={styles.sheetSubtitle}>{user.email ?? '—'}</Text>
          </>
        ) : (
          <Text style={styles.sheetTitle}>{user.email ?? '—'}</Text>
        )}
      </View>

      <PickerField
        label="Role"
        value={roleDraft}
        options={[
          { value: 'user', label: 'User' },
          { value: 'owner', label: 'Owner' },
        ]}
        onSelect={(value) => setRoleDraft(value === 'owner' ? 'owner' : 'user')}
        placeholder="User"
        sheetTitle="Role"
        disabled={!roleEditable}
        hint={
          user.state === 'blocked'
            ? 'Unblock this user to change their role.'
            : roleEditable
              ? null
              : 'This user has not finished account setup.'
        }
      />

      <View style={styles.statusRow}>
        <Text style={styles.statusLabel}>Status</Text>
        <View style={styles.statusValueRow}>
          <View style={[styles.statusDot, { backgroundColor: STATE_DOT[user.state] }]} />
          <Text style={styles.statusValue}>{stateLabel(user)}</Text>
        </View>
      </View>

      <View style={styles.actionList}>
        <Text
          accessibilityRole="button"
          onPress={() => void runConfirmed('role')}
          style={[styles.actionLabel, (!roleEditable || roleDraft === targetRole || busy) && styles.actionDisabled]}
        >
          Change role
        </Text>
        {targetRole === 'owner' ? (
          <Text style={styles.ownerNote}>
            Owners can&apos;t be blocked or removed. Change the role to User first.
          </Text>
        ) : (
          <>
            {user.state === 'ready' ? (
              <>
                <Text
                  accessibilityRole="button"
                  onPress={() => void runConfirmed('reset')}
                  style={[styles.actionLabel, busy && styles.actionDisabled]}
                >
                  Reset password
                </Text>
                <Text
                  accessibilityRole="button"
                  onPress={() => void runConfirmed('block')}
                  style={[styles.actionLabel, busy && styles.actionDisabled]}
                >
                  Block user
                </Text>
              </>
            ) : null}
            {user.state === 'blocked' ? (
              <>
                <Text
                  accessibilityRole="button"
                  onPress={() => void runConfirmed('unblock')}
                  style={[styles.actionLabel, busy && styles.actionDisabled]}
                >
                  Unblock user
                </Text>
                <Text
                  accessibilityRole="button"
                  onPress={() => void runConfirmed('reset')}
                  style={[styles.actionLabel, busy && styles.actionDisabled]}
                >
                  Reset password
                </Text>
              </>
            ) : null}
            {setupPending(user) ? (
              <Text
                accessibilityRole="button"
                onPress={() => void runConfirmed('resend')}
                style={[styles.actionLabel, busy && styles.actionDisabled]}
              >
                Resend setup email
              </Text>
            ) : null}
            <View style={styles.removeBlock}>
              <Text
                accessibilityRole="button"
                onPress={() => void runConfirmed('remove')}
                style={[styles.actionDanger, busy && styles.actionDisabled]}
              >
                Remove user
              </Text>
            </View>
          </>
        )}
      </View>
    </ModalSheet>
  )
}

// ── The screen ──────────────────────────────────────────────────────────────

function UserListRow({ user, onManage }: { user: AppUserView; onManage: () => void }) {
  const name = rowName(user)
  const lastSeen = formatLastSeen(user)
  return (
    <View style={styles.row}>
      <View style={[styles.avatar, user.state === 'blocked' && styles.avatarBlocked]}>
        <Text style={[styles.avatarText, user.state === 'blocked' && styles.avatarTextBlocked]}>
          {(name ?? user.email ?? '?')[0]?.toUpperCase()}
        </Text>
      </View>
      <View style={styles.rowText}>
        {name != null ? (
          <>
            <Text numberOfLines={1} style={styles.rowTitle}>
              {name}
            </Text>
            <Text numberOfLines={1} style={styles.rowSubtitle}>
              {user.email ?? '—'}
            </Text>
          </>
        ) : (
          <Text numberOfLines={1} style={styles.rowTitle}>
            {user.email ?? '—'}
          </Text>
        )}
        <Text numberOfLines={1} style={styles.rowState}>
          {user.state === 'blocked'
            ? name != null
              ? 'Blocked'
              : 'Name not set · Blocked'
            : user.state === 'ready'
              ? `${name == null ? 'Name not set · ' : ''}Ready${lastSeen != null ? ` · Last seen ${lastSeen}` : ''}`
              : `${name == null ? 'Name not set · ' : ''}${stateLabel(user)}`}
        </Text>
      </View>
      <StatusBadge tone={user.userType === 'owner' ? 'ok' : 'neutral'}>{roleLabel(user.userType)}</StatusBadge>
      <Button title="Manage" variant="outline" onPress={onManage} />
    </View>
  )
}

export function UsersScreen() {
  const insets = useSafeAreaInsets()
  const { isOwner } = useSession()
  const usersQuery = useUsers(isOwner)
  const [addOpen, setAddOpen] = useState(false)
  const [manageTarget, setManageTarget] = useState<AppUserView | null>(null)

  const users = usersQuery.data ?? []

  if (!isOwner) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Users" fallbackHref="/settings" />
        <View style={styles.centerBody}>
          <EmptyState
            icon={Users}
            title="Only the owner can manage users"
            description="Team & access administration is an owner capability."
          />
        </View>
      </View>
    )
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Users" fallbackHref="/settings" />
      <View style={styles.headRow}>
        <Text style={styles.countLine}>
          {users.length} {users.length === 1 ? 'person has' : 'people have'} access to FUSION ONE.
        </Text>
        <Button title="Add user" icon={UserPlus} onPress={() => setAddOpen(true)} />
      </View>
      <FlatList
        data={users}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => (
          <UserListRow user={item} onManage={() => setManageTarget(item)} />
        )}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + SPACE.xl },
        ]}
        ListEmptyComponent={
          usersQuery.isLoading ? (
            <View style={styles.skeletonBlock} accessibilityLabel="Loading users">
              {[0, 1, 2].map((i) => (
                <View key={i} style={styles.row}>
                  <Skeleton width={32} height={32} style={styles.avatarSkeleton} />
                  <View style={styles.skeletonText}>
                    <Skeleton width="60%" height={12} />
                    <Skeleton width="40%" height={10} />
                  </View>
                </View>
              ))}
            </View>
          ) : usersQuery.isError ? (
            <EmptyState
              icon={AlertCircle}
              title="Could not load users."
              description="Something went wrong. Please try again."
            />
          ) : (
            <EmptyState
              icon={Users}
              title="No users yet."
              description="Use the Add user button to invite someone."
            />
          )
        }
      />

      <AddUserSheet visible={addOpen} onClose={() => setAddOpen(false)} />
      {manageTarget != null ? (
        <ManageUserSheet user={manageTarget} onClose={() => setManageTarget(null)} />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  centerBody: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: SPACE.lg,
  },
  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
  },
  countLine: {
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  content: {
    paddingHorizontal: SPACE.lg,
    gap: SPACE.sm,
  },
  row: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 999,
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarBlocked: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  avatarText: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  avatarTextBlocked: {
    color: DANGER,
  },
  rowText: {
    flexShrink: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  rowSubtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  rowState: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  skeletonBlock: {
    gap: SPACE.sm,
  },
  avatarSkeleton: {
    borderRadius: 999,
  },
  skeletonText: {
    flexShrink: 1,
    gap: SPACE.xs,
  },
  sheetTitle: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  sheetSubtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  sheetIdentity: {
    gap: SPACE.xs,
  },
  sheetNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    lineHeight: 17,
  },
  sheetActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: SPACE.sm,
    paddingBottom: SPACE.xs,
  },
  statusRow: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  statusLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
  },
  statusValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
  },
  statusValue: {
    fontSize: FONT.caption,
    color: TEXT_PRIMARY,
  },
  actionList: {
    gap: SPACE.sm,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  actionLabel: {
    minHeight: 44,
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
    textAlignVertical: 'center',
  },
  actionDanger: {
    minHeight: 44,
    fontSize: FONT.body,
    fontWeight: '600',
    color: DANGER,
    textAlignVertical: 'center',
  },
  actionDisabled: {
    color: TEXT_DISABLED,
  },
  ownerNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    lineHeight: 17,
  },
  removeBlock: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
    marginTop: SPACE.xs,
    paddingTop: SPACE.xs,
  },
})
