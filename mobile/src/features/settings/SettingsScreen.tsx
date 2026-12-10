// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SettingsScreen — the business configuration hub of the mobile application
 * (the pushed route /settings, reached from More → Settings; the behavioral
 * reference is the web SettingsPage): the business profile summary + its
 * edit sheet, the five messaging-automation switches (per-row optimistic
 * save), the payment-details summary strip + its manage sheet, and the
 * owner-only Users administration row.
 *
 * Owner-only capabilities render as LOCKED actions with the explanation for
 * non-owners (the position is preserved and the user is told why — never
 * hidden, the same contract as the web page).
 */
import { useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Lock, Send, Store, Users } from 'lucide-react-native'

import { ScreenHeader } from '@/components/ScreenHeader'
import { useSession } from '@/platform/session'
import { useStore } from '@/features/store/use-store'
import { useAutomationSettings } from './use-automation'
import { usePaymentDetailsSummary } from './payment-details'
import { BusinessProfileSheet } from './BusinessProfileSheet'
import { PaymentDetailsSheet } from './PaymentDetailsSheet'
import { Button } from '@/ui/Button'
import { Card } from '@/ui/Card'
import { ListRow } from '@/ui/ListRow'
import { SectionHeading } from '@/ui/SectionHeading'
import { Skeleton } from '@/ui/Skeleton'
import { StatusBadge } from '@/ui/StatusBadge'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { AUTO_SEND_FIELDS } from '@fusion-one/core'

/** One key/value fact row of a summary card. */
function FactRow({
  label,
  value,
  pending = false,
}: {
  label: string
  value: string | null
  pending?: boolean
}) {
  return (
    <View style={styles.factRow}>
      <Text style={styles.factLabel}>{label}</Text>
      {pending ? (
        <Skeleton width={72} height={14} />
      ) : (
        <Text numberOfLines={1} style={styles.factValue}>
          {value != null && value.length > 0 ? value : '—'}
        </Text>
      )}
    </View>
  )
}

/** A locked capability — the explanation, never a hidden action. */
function LockedNote({ text }: { text: string }) {
  return (
    <View style={styles.lockedRow}>
      <Lock size={14} color={TEXT_DISABLED} />
      <Text style={styles.lockedText}>{text}</Text>
    </View>
  )
}

// ── Business profile ───────────────────────────────────────────────────────

function BusinessProfileCard({ onEdit }: { onEdit: () => void }) {
  const { isOwner } = useSession()
  const { store, isLoading } = useStore()

  return (
    <Card style={styles.card}>
      <View style={styles.cardHead}>
        <View style={styles.cardHeadLeft}>
          <Store size={16} color={TEXT_SECONDARY} />
          <Text style={styles.cardTitle}>Business profile</Text>
        </View>
        {isOwner ? (
          <Button title="Edit" variant="outline" onPress={onEdit} />
        ) : (
          <StatusBadge tone="neutral">Owner only</StatusBadge>
        )}
      </View>
      <Text style={styles.cardDescription}>Used on all bills and PDFs.</Text>
      <View style={styles.factList}>
        <FactRow label="Store name" value={store?.name ?? null} pending={isLoading} />
        <FactRow label="Phone" value={store?.phone ?? null} pending={isLoading} />
        <FactRow label="Email" value={store?.email ?? null} pending={isLoading} />
        <FactRow label="Address" value={store?.address ?? null} pending={isLoading} />
        <FactRow label="GSTIN" value={store?.gstin ?? null} />
        <FactRow label="Website" value={store?.website ?? null} />
      </View>
      {!isOwner ? <LockedNote text="Only the owner can change store details." /> : null}
    </Card>
  )
}

// ── Messaging automation ──────────────────────────────────────────────────

function MessagingAutomationCard() {
  const { settings, pending, saving, error, toggle, isOwner } = useAutomationSettings()

  return (
    <Card style={styles.card}>
      <View style={styles.cardHead}>
        <View style={styles.cardHeadLeft}>
          <Send size={16} color={TEXT_SECONDARY} />
          <Text style={styles.cardTitle}>Messaging automation</Text>
        </View>
      </View>
      <Text style={styles.cardDescription}>What FUSION ONE sends automatically on WhatsApp.</Text>
      {!isOwner ? (
        <View style={styles.readOnlyBand}>
          <Lock size={14} color={TEXT_DISABLED} />
          <Text style={styles.lockedText}>Read-only — only the owner can change message settings.</Text>
        </View>
      ) : null}

      <View accessibilityLabel="Automatic sending switches">
        {AUTO_SEND_FIELDS.map(({ key, label }) => {
          const isSaving = saving.has(key)
          return (
            <View key={key} style={styles.switchRow}>
              <View style={styles.switchTextBlock}>
                <Text style={styles.switchTitle}>{label}</Text>
                {isSaving ? <Text style={styles.savingLabel}>Saving…</Text> : null}
              </View>
              <Switch
                accessibilityLabel={`${label} automatic send`}
                value={pending ? false : settings[key]}
                onValueChange={(next) => toggle(key, next)}
                disabled={pending || !isOwner || isSaving}
              />
            </View>
          )
        })}
      </View>
      {error != null ? (
        <Text accessibilityRole="alert" style={styles.switchError}>
          {error}
        </Text>
      ) : null}
      <View style={styles.footerBand}>
        <Send size={14} color={TEXT_SECONDARY} />
        <Text style={styles.footerText}>Changes save automatically.</Text>
      </View>
    </Card>
  )
}

// ── Payment details ───────────────────────────────────────────────────────

function PaymentDetailsCard({ onManage }: { onManage: () => void }) {
  const { isOwner } = useSession()
  const details = usePaymentDetailsSummary()
  const pending = details == null

  return (
    <Card style={styles.card}>
      <View style={styles.cardHead}>
        <View style={styles.cardHeadLeft}>
          <Text style={styles.cardTitle}>Payment details</Text>
        </View>
        {isOwner ? (
          <Button title="Manage" variant="outline" onPress={onManage} />
        ) : (
          <StatusBadge tone="neutral">Owner only</StatusBadge>
        )}
      </View>
      <Text style={styles.cardDescription}>
        The UPI destination customers receive on Pay now.
      </Text>
      <View style={styles.paymentFacts}>
        <View style={styles.paymentFact}>
          <Text style={styles.factLabel}>UPI ID</Text>
          {pending ? (
            <Skeleton width={96} height={14} />
          ) : (
            <Text numberOfLines={1} style={styles.factValue}>
              {details.upiId != null && details.upiId.length > 0 ? details.upiId : 'Not set'}
            </Text>
          )}
        </View>
        <View style={styles.paymentFact}>
          <Text style={styles.factLabel}>QR code</Text>
          {pending ? (
            <Skeleton width={64} height={16} />
          ) : (
            <StatusBadge tone={details.qrConfigured ? 'ok' : 'warn'}>
              {details.qrConfigured ? 'Configured' : 'Not configured'}
            </StatusBadge>
          )}
        </View>
        <View style={styles.paymentFact}>
          <Text style={styles.factLabel}>Pay now</Text>
          {pending ? (
            <Skeleton width={48} height={16} />
          ) : (
            <StatusBadge tone={details.enabled ? 'ok' : 'neutral'}>
              {details.enabled ? 'On' : 'Off'}
            </StatusBadge>
          )}
        </View>
      </View>
      {!isOwner ? <LockedNote text="Only the owner can change payment details." /> : null}
    </Card>
  )
}

// ── The screen ────────────────────────────────────────────────────────────

export function SettingsScreen() {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const { isOwner } = useSession()
  const [editOpen, setEditOpen] = useState(false)
  const [manageOpen, setManageOpen] = useState(false)

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Settings" fallbackHref="/more" />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingTop: SPACE.lg, paddingBottom: insets.bottom + SPACE.xl },
        ]}
      >
        <SectionHeading
          title="Settings"
          description="Business configuration and integrations"
        />

        <BusinessProfileCard onEdit={() => setEditOpen(true)} />
        <MessagingAutomationCard />
        <PaymentDetailsCard onManage={() => setManageOpen(true)} />

        {isOwner ? (
          <View style={styles.usersBlock}>
            <SectionHeading title="Administration" />
            <ListRow
              title="Users"
              description="Manage who can access FUSION ONE and their roles."
              icon={Users}
              onPress={() => router.push('/settings/users' as Href)}
            />
          </View>
        ) : null}
      </ScrollView>

      <BusinessProfileSheet visible={editOpen} onClose={() => setEditOpen(false)} />
      <PaymentDetailsSheet visible={manageOpen} onClose={() => setManageOpen(false)} />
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
    gap: SPACE.sm,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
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
  cardDescription: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  factList: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
    marginTop: SPACE.xs,
  },
  factRow: {
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: SURFACE_BACKGROUND,
    paddingVertical: SPACE.xs,
  },
  factLabel: {
    flexShrink: 0,
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  factValue: {
    flexShrink: 1,
    textAlign: 'right',
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  lockedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    marginTop: SPACE.xs,
  },
  lockedText: {
    flexShrink: 1,
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  readOnlyBand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_BACKGROUND,
    padding: SPACE.md,
  },
  switchRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    borderBottomWidth: 1,
    borderBottomColor: SURFACE_BACKGROUND,
  },
  switchTextBlock: {
    flexShrink: 1,
    gap: 2,
  },
  switchTitle: {
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  savingLabel: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  switchError: {
    fontSize: FONT.caption,
    color: DANGER,
  },
  footerBand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.sm,
  },
  footerText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  paymentFacts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACE.xl,
  },
  paymentFact: {
    gap: SPACE.xs,
  },
  usersBlock: {
    gap: SPACE.md,
    marginTop: SPACE.xs,
  },
})
