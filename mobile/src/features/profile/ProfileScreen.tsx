// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ProfileScreen — the personal account + security hub of the mobile
 * application (the pushed route /profile, reached from More → Profile; the
 * behavioral reference is the web ProfilePage): the identity rows (name
 * with the role pill, email with its verified state, phone — the email
 * appears exactly ONCE), every change through a focused sheet, the email
 * replacement WITH the recent-verification proof flow (the OTP goes to the
 * NEW address; a stale proof opens the reusable identity-verification sheet
 * and the operation resumes automatically), the password change (fresh
 * proof + current password; other sessions revoke), the signed-in devices
 * manager (session listing + revocation), and sign out.
 *
 * The phone number is ordinary profile TEXT: no verification badge, no
 * OTP, no delivery role — read/edited/cleared like the name.
 */
import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import type { ReactNode } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useQuery } from '@tanstack/react-query'
import {
  KeyRound,
  LogOut,
  Mail,
  MonitorSmartphone,
  Pencil,
  Phone,
  ShieldCheck,
  UserRound,
} from 'lucide-react-native'

import { ScreenHeader } from '@/components/ScreenHeader'
import { Button, Field, ModalSheet, Skeleton, StatusBadge } from '@/ui'
import { useSession } from '@/platform/session'
import { alertDialog } from '@/platform/confirm'
import { authErrorCopy } from '@/features/auth/error-copy'
import { roleLabel } from '@/features/users/user-view'
import { BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'
import type { SessionView } from '@fusion-one/core'

import {
  changePassword,
  confirmEmailChange,
  fetchContacts,
  fetchSessions,
  profileKeys,
  revokeSession,
  sendCurrentCode,
  startEmailChange,
  updateOwnProfile,
  validateDisplayName,
} from './api'
import { OtpChallengeSheet, type ChallengeState } from './OtpChallengeSheet'
import { useSensitiveAction } from './use-sensitive-action'

// ── Shared row atoms ────────────────────────────────────────────────────────

/** One identity row: leading icon, label, value, trailing state/action. */
function IdentityRow({
  icon: Icon,
  label,
  value,
  pending = false,
  state,
  action,
}: {
  icon: typeof Mail
  label: string
  value: string
  pending?: boolean
  state?: ReactNode
  action?: ReactNode
}) {
  return (
    <View style={styles.row}>
      <Icon size={ICON_SIZE.md} color={TEXT_SECONDARY} />
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        {pending ? (
          <Skeleton width={110} height={14} />
        ) : (
          <Text numberOfLines={1} style={styles.rowValue}>
            {value}
          </Text>
        )}
      </View>
      {state != null ? <View style={styles.rowState}>{state}</View> : null}
      {action != null ? <View style={styles.rowAction}>{action}</View> : null}
    </View>
  )
}

// ── Edit profile (name + phone) ─────────────────────────────────────────────

function EditProfileSheet({
  visible,
  onClose,
  onSaved,
  currentPhone,
}: {
  visible: boolean
  onClose: () => void
  onSaved: () => Promise<void>
  /** The contacts read's current phone value ('' when not set). */
  currentPhone: string
}) {
  const { appUser } = useSession()
  const [nameDraft, setNameDraft] = useState('')
  const [phoneDraft, setPhoneDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Mount-fresh drafts: the sheet seeds the current values when it opens.
  useEffect(() => {
    if (!visible) return
    setNameDraft(appUser?.displayName ?? '')
    setPhoneDraft(currentPhone)
    setError(null)
  }, [visible, appUser, currentPhone])

  const save = async () => {
    if (saving) return
    const validation = validateDisplayName(nameDraft)
    if (!validation.valid) {
      setError(validation.message)
      return
    }
    // Send ONLY the fields that changed — omitted fields keep their current
    // values server-side; an empty phone string clears the number.
    const nameChanged = nameDraft.trim() !== (appUser?.displayName ?? '')
    const phoneChanged = phoneDraft.trim() !== currentPhone
    if (!nameChanged && !phoneChanged) {
      onClose()
      return
    }
    const input: { displayName?: string; phoneNumber?: string } = {}
    if (nameChanged) input.displayName = nameDraft.trim()
    if (phoneChanged) input.phoneNumber = phoneDraft.trim()
    setSaving(true)
    setError(null)
    const result = await updateOwnProfile(input)
    setSaving(false)
    if (!result.ok) {
      setError(result.message)
      return
    }
    // Confirmed success: refresh the session (the principal carries the
    // name) and the contacts (the phone value).
    await onSaved()
    alertDialog({ title: 'Profile updated', message: 'Your profile has been saved.' })
    onClose()
  }

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.sheetTitle}>
        Edit profile
      </Text>
      <Field
        label="Name"
        value={nameDraft}
        onChangeText={setNameDraft}
        error={error}
        editable={!saving}
      />
      <Field
        label="Phone (optional)"
        value={phoneDraft}
        onChangeText={setPhoneDraft}
        keyboardType="phone-pad"
        hint="Clear the field to remove your phone number."
        editable={!saving}
      />
      <View style={styles.sheetActions}>
        <Button title="Cancel" variant="outline" onPress={onClose} disabled={saving} />
        <Button title="Save" onPress={() => void save()} loading={saving} disabled={saving} />
      </View>
    </ModalSheet>
  )
}

// ── Change email (prove-before-persist + the recent-verification proof) ─────

function ChangeEmailSheet({
  visible,
  onClose,
  onContactsChanged,
}: {
  visible: boolean
  onClose: () => void
  onContactsChanged: () => Promise<void>
}) {
  const { runSensitive, verificationSheet } = useSensitiveAction()
  const [newEmail, setNewEmail] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [challenge, setChallenge] = useState<ChallengeState | null>(null)

  const close = () => {
    setChallenge(null)
    setNewEmail('')
    setFormError(null)
    onClose()
  }

  const start = async () => {
    const value = newEmail.trim()
    if (value.length === 0 || !value.includes('@')) {
      setFormError('Enter a valid email address.')
      return
    }
    setFormError(null)
    setBusy(true)
    try {
      await runSensitive('changing your email', async () => {
        const status = await startEmailChange(value)
        // The email-change OTP proves the NEW email — email is the ONLY
        // transport.
        setChallenge({
          destinationMask: status.destinationMask ?? value,
          challengeExpiresAt: status.challengeExpiresAt,
          resendAvailableAt: status.resendAvailableAt,
        })
      })
    } catch (err) {
      alertDialog({ title: 'Could Not Start', message: authErrorCopy(err) })
    } finally {
      setBusy(false)
    }
  }

  const confirm = async (code: string) => {
    await confirmEmailChange(code)
    alertDialog({
      title: 'Email Changed',
      message: 'Your email was updated and verified.',
    })
    close()
    await onContactsChanged()
  }

  return (
    <>
      <ModalSheet visible={visible && challenge == null} onClose={close}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>
          Change email
        </Text>
        <Text style={styles.sheetSubtitle}>
          We will send a verification code to the new address. Your current email stays active
          until the new one is verified.
        </Text>
        <Field
          label="New email"
          value={newEmail}
          onChangeText={setNewEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          error={formError}
          editable={!busy}
        />
        <Button
          title="Send verification code"
          onPress={() => void start()}
          disabled={busy}
          loading={busy}
          fullWidth
        />
      </ModalSheet>

      {challenge != null ? (
        <OtpChallengeSheet
          visible={challenge != null}
          onClose={close}
          title="Confirm your new email"
          prompt={`Enter the 6-digit code we sent to ${challenge.destinationMask ?? 'your new email'}.`}
          challenge={challenge}
          onVerify={confirm}
          onSend={async () => {
            const next = await sendCurrentCode()
            return {
              destinationMask: next.destinationMask ?? challenge.destinationMask,
              challengeExpiresAt: next.challengeExpiresAt ?? challenge.challengeExpiresAt,
              resendAvailableAt: next.resendAvailableAt,
            }
          }}
          verifyLabel="Confirm Change"
        />
      ) : null}
      {verificationSheet}
    </>
  )
}

// ── Change password ─────────────────────────────────────────────────────────

function ChangePasswordSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { runSensitive, verificationSheet } = useSensitiveAction()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmValue, setConfirmValue] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const close = () => {
    setCurrentPassword('')
    setNewPassword('')
    setConfirmValue('')
    setFormError(null)
    onClose()
  }

  const submit = async () => {
    if (
      newPassword.length < 10 ||
      !/[A-Z]/.test(newPassword) ||
      !/[a-z]/.test(newPassword) ||
      !/\d/.test(newPassword)
    ) {
      setFormError('Use at least 10 characters with upper case, lower case and a number.')
      return
    }
    if (newPassword !== confirmValue) {
      setFormError('The new passwords do not match.')
      return
    }
    setFormError(null)
    setBusy(true)
    try {
      await runSensitive('changing your password', async () => {
        await changePassword(currentPassword, newPassword)
        alertDialog({
          title: 'Password Changed',
          message: 'Other devices were signed out.',
        })
        close()
      })
    } catch (err) {
      setFormError(authErrorCopy(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <ModalSheet visible={visible} onClose={close}>
        <Text accessibilityRole="header" style={styles.sheetTitle}>
          Change password
        </Text>
        <Field
          label="Current password"
          value={currentPassword}
          onChangeText={setCurrentPassword}
          secureTextEntry
          error={formError}
          editable={!busy}
        />
        <Field
          label="New password"
          value={newPassword}
          onChangeText={setNewPassword}
          secureTextEntry
          editable={!busy}
        />
        <Field
          label="Confirm new password"
          value={confirmValue}
          onChangeText={setConfirmValue}
          secureTextEntry
          editable={!busy}
        />
        <View style={styles.sheetActions}>
          <Button title="Cancel" variant="outline" onPress={close} disabled={busy} />
          <Button
            title="Change password"
            onPress={() => void submit()}
            loading={busy}
            disabled={busy}
          />
        </View>
      </ModalSheet>
      {verificationSheet}
    </>
  )
}

// ── Signed-in devices (sessions) ─────────────────────────────────────────────

function relativeTime(iso: string | null): string {
  if (iso == null) return 'recently'
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return new Date(iso).toLocaleDateString()
}

function SessionsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const query = useQuery({
    queryKey: profileKeys.sessions,
    queryFn: fetchSessions,
    enabled: visible,
  })
  const [revoking, setRevoking] = useState<string | null>(null)

  const handleRevoke = async (session: SessionView) => {
    setRevoking(session.id)
    try {
      await revokeSession(session.id)
      alertDialog({
        title: 'Device Signed Out',
        message: 'That device can no longer access your account.',
      })
      await query.refetch()
    } catch (err) {
      alertDialog({ title: 'Could Not Sign Out', message: authErrorCopy(err) })
    } finally {
      setRevoking(null)
    }
  }

  const sessions = query.data?.sessions ?? []

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.sheetTitle}>
        Signed-in devices
      </Text>
      {query.isLoading ? (
        <Text style={styles.sheetState}>Loading devices…</Text>
      ) : sessions.length === 0 ? (
        <Text style={styles.sheetState}>No active sessions.</Text>
      ) : (
        <View style={styles.sessionList}>
          {sessions.map((session) => (
            <View key={session.id} style={styles.sessionRow}>
              <View style={styles.sessionText}>
                <Text numberOfLines={1} style={styles.sessionTitle}>
                  {session.userAgent ?? 'Unknown device'}
                </Text>
                <Text numberOfLines={1} style={styles.sessionMeta}>
                  {session.ip ?? '—'} · active{' '}
                  {relativeTime(session.lastSeenAt ?? session.createdAt)} · password + email code
                </Text>
              </View>
              {session.current ? (
                <StatusBadge tone="neutral">This device</StatusBadge>
              ) : (
                <Button
                  title={revoking === session.id ? 'Signing out…' : 'Sign out'}
                  variant="destructive"
                  onPress={() => void handleRevoke(session)}
                  disabled={revoking === session.id}
                />
              )}
            </View>
          ))}
        </View>
      )}
    </ModalSheet>
  )
}

// ── The screen ──────────────────────────────────────────────────────────────

export function ProfileScreen() {
  const insets = useSafeAreaInsets()
  const { appUser, signOut, refreshAccess } = useSession()
  const contactsQuery = useQuery({
    queryKey: profileKeys.contacts,
    queryFn: fetchContacts,
  })
  const contacts = contactsQuery.data
  const pending = contactsQuery.isLoading || contacts == null

  const [editOpen, setEditOpen] = useState(false)
  const [emailOpen, setEmailOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [sessionsOpen, setSessionsOpen] = useState(false)

  const refreshIdentity = async () => {
    await contactsQuery.refetch()
  }

  const onProfileSaved = async () => {
    await refreshAccess()
    await refreshIdentity()
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Profile" fallbackHref="/more" />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingTop: SPACE.lg, paddingBottom: insets.bottom + SPACE.xl },
        ]}
      >
        {/* ACCOUNT — the identity card. */}
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <View style={styles.cardHeadLeft}>
              <UserRound size={16} color={TEXT_SECONDARY} />
              <Text style={styles.cardTitle}>Account</Text>
            </View>
            <Button
              title="Edit profile"
              variant="outline"
              icon={Pencil}
              onPress={() => setEditOpen(true)}
            />
          </View>
          <IdentityRow
            icon={UserRound}
            label="Name"
            value={appUser?.displayName || 'Not set'}
            state={
              <StatusBadge tone={appUser?.userType === 'owner' ? 'ok' : 'neutral'}>
                {roleLabel(appUser?.userType)}
              </StatusBadge>
            }
          />
          <IdentityRow
            icon={Mail}
            label="Email"
            value={pending ? '' : contacts.email}
            pending={pending}
            state={
              pending ? null : (
                <StatusBadge tone={contacts.emailVerified ? 'ok' : 'warn'}>
                  {contacts.emailVerified ? 'Verified' : 'Not verified'}
                </StatusBadge>
              )
            }
            action={
              <Button
                title="Change"
                variant="outline"
                onPress={() => setEmailOpen(true)}
                disabled={pending}
              />
            }
          />
          <IdentityRow
            icon={Phone}
            label="Phone"
            value={pending ? '' : contacts.phoneNumber ?? 'Not set'}
            pending={pending}
          />
        </View>

        {/* SECURITY — password + signed-in devices + sign out. */}
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <View style={styles.cardHeadLeft}>
              <ShieldCheck size={16} color={TEXT_SECONDARY} />
              <Text style={styles.cardTitle}>Security</Text>
            </View>
          </View>
          <IdentityRow
            icon={KeyRound}
            label="Password"
            value="••••••••"
            action={
              <Button title="Change" variant="outline" onPress={() => setPasswordOpen(true)} />
            }
          />
          <IdentityRow
            icon={MonitorSmartphone}
            label="Signed-in devices"
            value="Manage where you're signed in"
            action={
              <Button title="Manage" variant="outline" onPress={() => setSessionsOpen(true)} />
            }
          />
          <IdentityRow
            icon={LogOut}
            label="Sign out"
            value="Signs out of every device"
            action={
              <Button
                title="Sign out"
                variant="destructive"
                icon={LogOut}
                onPress={() => void signOut()}
              />
            }
          />
        </View>
      </ScrollView>

      <EditProfileSheet
        visible={editOpen}
        onClose={() => setEditOpen(false)}
        onSaved={onProfileSaved}
        currentPhone={pending ? '' : contacts.phoneNumber ?? ''}
      />
      <ChangeEmailSheet
        visible={emailOpen}
        onClose={() => setEmailOpen(false)}
        onContactsChanged={refreshIdentity}
      />
      <ChangePasswordSheet visible={passwordOpen} onClose={() => setPasswordOpen(false)} />
      <SessionsSheet visible={sessionsOpen} onClose={() => setSessionsOpen(false)} />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  content: {
    paddingHorizontal: SPACE.lg,
    gap: SPACE.md,
  },
  card: {
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    padding: SPACE.md,
    gap: SPACE.sm,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    marginBottom: SPACE.xs,
  },
  cardHeadLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    flexShrink: 1,
  },
  cardTitle: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  row: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: SURFACE_BACKGROUND,
    paddingVertical: SPACE.sm,
  },
  rowText: {
    flexShrink: 1,
    gap: 2,
  },
  rowLabel: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  rowValue: {
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  rowState: {
    flexShrink: 0,
  },
  rowAction: {
    flexShrink: 0,
  },
  sheetTitle: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  sheetSubtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 18,
  },
  sheetActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: SPACE.sm,
    paddingBottom: SPACE.xs,
  },
  sheetState: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    paddingVertical: SPACE.xl,
    textAlign: 'center',
  },
  sessionList: {
    gap: SPACE.sm,
  },
  sessionRow: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: SURFACE_BACKGROUND,
    paddingVertical: SPACE.sm,
  },
  sessionText: {
    flexShrink: 1,
    gap: 2,
  },
  sessionTitle: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  sessionMeta: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
})
