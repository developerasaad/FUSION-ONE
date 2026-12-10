// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * AccountsScreen — the accounts workspace overview of the mobile application
 * (the pushed route /accounts, reached from More → Accounts; the behavioral
 * reference is the web target's AccountsPage): the FY-scoped balances
 * overview over the core accounts contract (accountSummaryPath — the
 * server-owned credits-minus-debits fold rendered verbatim, the resolved-FY
 * echo labeling the screen and deriving the open-year eligibility), the
 * per-account money actions (Add Funds / Transfer as ModalSheets over the
 * core funds-movement bodies, posting into the OPEN year) and the History
 * navigation to the per-account ledger screen.
 *
 * BUSINESS AUTHORITY: account money movements post into the OPEN year —
 * the resolved FY echo IS the open year in normal mode; when the echo
 * reports no open year the money actions stay disabled with the same notice
 * the web page renders (account activity can only be recorded in the open
 * financial year). The funds movement posts no payment-register row and
 * touches no party's dues (§45 split).
 *
 * BANKING-SETUP MANAGEMENT (owner-only): the Add Account action, the
 * account rename and the payment-mode add/remove render only for the owner
 * (useSession().isOwner — the batch mandate's role gate; the backend
 * re-verifies accounts.write authoritatively). The web page's other exact
 * eligibility rules mirror 1:1: only non-cash accounts are editable, cash
 * accounts carry no payment modes, and there is no account delete.
 */
import { useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { AlertTriangle, ArrowLeftRight, Banknote, History, Landmark, Pencil, Plus, Wallet, X } from 'lucide-react-native'
import type { LucideIcon } from 'lucide-react-native'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import type { BankAccountRow, FYContext } from '@fusion-one/core'
import { formatMoney } from '@fusion-one/core'
import { BORDER, DANGER, FONT, INDIGO, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, WARNING } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'
import { ScreenHeader } from '@/components/ScreenHeader'
import { HistoricalFYBanner } from '@/components/HistoricalFYBanner'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { useSession } from '@/platform/session'
import { confirmDialog } from '@/platform/confirm'
import { Skeleton } from '@/ui/Skeleton'
import { Button } from '@/ui/Button'
import { StatusBadge } from '@/ui/StatusBadge'
import { withAlpha } from '@/ui/color'
import { invalidateBanking } from '@/features/invalidate'
import { useAccountBalances, useBankAccounts, usePaymentModes } from './api'
import { deletePaymentMode } from './mutations'
import { AddFundsSheet } from './AddFundsSheet'
import { TransferFundsSheet } from './TransferFundsSheet'
import { AccountNameSheet } from './AccountNameSheet'
import { PaymentModeSheet } from './PaymentModeSheet'

// ── The screen ───────────────────────────────────────────────────────────────

export function AccountsScreen() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const { isOwner } = useSession()

  // ── Data: the shared banking directories + the FY-scoped fold ────────
  const accountsQuery = useBankAccounts()
  const modesQuery = usePaymentModes()
  // The FY-scoped balances fold — `fy` follows the explicit historical
  // context: null in normal operation (the backend resolves the open year
  // itself), a closed-fy id while the user browses history.
  const { fy } = useHistoricalFY()
  const balancesQuery = useAccountBalances(fy)

  const accounts = accountsQuery.data ?? []
  const paymentModes = modesQuery.data ?? []
  // The modes grouped per account (one pass over the directory — the same
  // filter the web card runs, hoisted out of the render map).
  const modesByAccount = useMemo(() => {
    const byAccount = new Map<string, { id: string; name: string }[]>()
    for (const mode of paymentModes) {
      const list = byAccount.get(mode.bank_account_id)
      if (list != null) list.push(mode)
      else byAccount.set(mode.bank_account_id, [mode])
    }
    return byAccount
  }, [paymentModes])
  // The backend echoes the resolved FY in the summary response — it labels
  // the screen and derives the open-year / read-only eligibility (the
  // backend-authoritative data architecture: no prior FY fetch).
  const fyEcho: FYContext | null = balancesQuery.data?.fy ?? null
  const balances = balancesQuery.data?.balances ?? {}
  // In normal mode the resolved FY IS the open year; a non-open echo leaves
  // the money actions disabled (the same rule the web page applies).
  const openYear: FYContext | null = fyEcho?.status === 'open' ? fyEcho : null
  const isReadOnly = fyEcho?.readOnly ?? false

  // Loading gates — each region waits ONLY on the query that feeds it: the
  // card grid on the accounts directory, the balance VALUES on the fold,
  // the mode chips on the modes read. A pending balances query never counts
  // as loaded for the balances — a "₹0.00" balance must never paint before
  // the fold arrives.
  const accountsPending = accountsQuery.isLoading
  const balancesPending = balancesQuery.isLoading || !fyEcho
  const modesPending = modesQuery.isLoading

  // ── Sheet state ───────────────────────────────────────────────────────
  const [addFundsOpen, setAddFundsOpen] = useState(false)
  const [addFundsAccount, setAddFundsAccount] = useState<string | undefined>(undefined)
  const [transferOpen, setTransferOpen] = useState(false)
  const [transferFrom, setTransferFrom] = useState<string | undefined>(undefined)
  const [accountSheetOpen, setAccountSheetOpen] = useState(false)
  const [editingAccount, setEditingAccount] = useState<BankAccountRow | null>(null)
  const [modeSheetOpen, setModeSheetOpen] = useState(false)
  const [modeBankId, setModeBankId] = useState<string | null>(null)
  const [modeBankName, setModeBankName] = useState('')
  const [removingModeId, setRemovingModeId] = useState<string | null>(null)

  const openAddFunds = (accountId?: string) => {
    if (!openYear) return
    setAddFundsAccount(accountId)
    setAddFundsOpen(true)
  }
  const openTransfer = (fromAccountId?: string) => {
    if (!openYear) return
    setTransferFrom(fromAccountId)
    setTransferOpen(true)
  }

  const openAddMode = (bankAccountId: string, bankAccountName: string) => {
    setModeBankId(bankAccountId)
    setModeBankName(bankAccountName)
    setModeSheetOpen(true)
  }

  const removeMode = async (modeId: string, modeName: string) => {
    if (removingModeId != null) return
    setRemovingModeId(modeId)
    const confirmed = await confirmDialog({
      title: 'Remove Payment Mode',
      message: `Remove '${modeName}'?`,
      confirmLabel: 'Remove',
      cancelLabel: 'Cancel',
      destructive: true,
    })
    if (!confirmed) {
      setRemovingModeId(null)
      return
    }
    try {
      // 204 No Content on success.
      await deletePaymentMode(modeId)
      await invalidateBanking(queryClient)
    } catch {
      // Deterministic domain error — surfaced through the mode chip's
      // disabled state clearing; the next refresh re-reads the truth.
    } finally {
      setRemovingModeId(null)
    }
  }

  const fyLabel = fyEcho?.label

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Accounts" fallbackHref="/more" />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <HistoricalFYBanner />
        <View style={styles.headerRow}>
          <View style={styles.headerTextBlock}>
            <Text style={styles.subtitle}>
              {fyLabel != null
                ? `${fyLabel} · bank accounts, balances, fund management and transactions`
                : 'Bank accounts, balances, fund management and transactions'}
            </Text>
          </View>
        </View>

        {/* The money actions — offered once the open year resolves, disabled
            (with the notice below) otherwise. */}
        <View style={styles.actionRow}>
          <Button
            title="Add Funds"
            variant="outline"
            icon={Wallet}
            onPress={() => openAddFunds()}
            disabled={!openYear || accountsPending}
            accessibilityHint={
              openYear ? undefined
                : 'Account activity can only be recorded in the open financial year.'
            }
          />
          <Button
            title="Transfer"
            variant="outline"
            onPress={() => openTransfer()}
            disabled={!openYear || accountsPending}
            accessibilityHint={
              openYear ? undefined
                : 'Account activity can only be recorded in the open financial year.'
            }
          />
          {/* The owner-only account-create action (the banking-setup
              management surface; the server provisions non-cash). */}
          {isOwner && !isReadOnly ? (
            <Button
              title="Add Account"
              icon={Plus}
              onPress={() => {
                setEditingAccount(null)
                setAccountSheetOpen(true)
              }}
            />
          ) : null}
        </View>

        {/* No open year: account activity cannot be recorded — the same
            notice the web page renders (hidden while the echo pends). */}
        {fyEcho != null && openYear == null ? (
          <View style={styles.noticeBand}>
            <AlertTriangle size={ICON_SIZE.sm} color={WARNING} />
            <Text style={styles.noticeText}>
              Account activity can only be recorded in the open financial year.
            </Text>
          </View>
        ) : null}

        {/* The account cards — the grid waits ONLY on the accounts
            directory; each card's balance value and mode chips hold their
            own placeholders while their queries pend. */}
        {accountsPending ? (
          <View style={styles.cardsBlock}>
            {Array.from({ length: 3 }, (_, i) => (
              <AccountCardSkeleton key={i} />
            ))}
          </View>
        ) : (
          <View style={styles.cardsBlock}>
            {accounts.map((account) => (
              <AccountCard
                key={account.id}
                account={account}
                balances={balances}
                balancesPending={balancesPending}
                modes={modesByAccount.get(account.id) ?? []}
                modesPending={modesPending}
                openYear={openYear}
                isOwner={isOwner}
                isReadOnly={isReadOnly}
                removingModeId={removingModeId}
                onAddFunds={() => openAddFunds(account.id)}
                onTransfer={() => openTransfer(account.id)}
                onHistory={() =>
                  router.push({
                    pathname: '/accounts/[id]',
                    params: { id: account.id, name: account.name },
                  } as Href)
                }
                onEdit={() => {
                  setEditingAccount(account)
                  setAccountSheetOpen(true)
                }}
                onAddMode={() => openAddMode(account.id, account.name)}
                onRemoveMode={(modeId, modeName) => void removeMode(modeId, modeName)}
              />
            ))}
          </View>
        )}
      </ScrollView>

      {/* The funds-movement sheets (posting into the open year). */}
      {openYear != null ? (
        <>
          <AddFundsSheet
            visible={addFundsOpen}
            onClose={() => setAddFundsOpen(false)}
            accounts={accounts}
            openYear={openYear}
            preselectedAccountId={addFundsAccount}
          />
          <TransferFundsSheet
            visible={transferOpen}
            onClose={() => setTransferOpen(false)}
            accounts={accounts}
            balances={balances}
            openYear={openYear}
            preselectedFromId={transferFrom}
          />
        </>
      ) : null}

      {/* The owner-only banking-setup sheets. */}
      <AccountNameSheet
        visible={accountSheetOpen}
        onClose={() => setAccountSheetOpen(false)}
        editing={editingAccount}
      />
      {modeBankId != null ? (
        <PaymentModeSheet
          visible={modeSheetOpen}
          onClose={() => setModeSheetOpen(false)}
          bankAccountId={modeBankId}
          bankAccountName={modeBankName}
        />
      ) : null}
    </View>
  )
}

// ── The account card ─────────────────────────────────────────────────────────

interface AccountCardProps {
  account: BankAccountRow
  balances: Record<string, number>
  balancesPending: boolean
  modes: { id: string; name: string }[]
  modesPending: boolean
  openYear: FYContext | null
  isOwner: boolean
  isReadOnly: boolean
  removingModeId: string | null
  onAddFunds: () => void
  onTransfer: () => void
  onHistory: () => void
  onEdit: () => void
  onAddMode: () => void
  onRemoveMode: (modeId: string, modeName: string) => void
}

function AccountCard({
  account,
  balances,
  balancesPending,
  modes,
  modesPending,
  openYear,
  isOwner,
  isReadOnly,
  removingModeId,
  onAddFunds,
  onTransfer,
  onHistory,
  onEdit,
  onAddMode,
  onRemoveMode,
}: AccountCardProps) {
  const balance = balances[account.id] ?? 0

  return (
    <View style={styles.card}>
      {/* Top row: icon + name + the owner-only rename control. */}
      <View style={styles.cardHead}>
        <View style={styles.cardHeadLeft}>
          <View
            style={[
              styles.iconTile,
              { backgroundColor: withAlpha(account.is_cash ? SUCCESS : TEXT_PRIMARY, 0.06) },
            ]}
          >
            {account.is_cash ? (
              <Banknote size={ICON_SIZE.md} color={SUCCESS} />
            ) : (
              <Landmark size={ICON_SIZE.md} color={INDIGO} />
            )}
          </View>
          <View style={styles.cardHeadText}>
            <View style={styles.nameRow}>
              <Text numberOfLines={1} style={styles.accountName}>
                {account.name}
              </Text>
              {account.is_cash ? <StatusBadge tone="ok">Cash</StatusBadge> : null}
            </View>
            <Text style={styles.balanceCaption}>This FY balance</Text>
          </View>
        </View>
        {/* The rename control — the web page's exact eligibility rules:
            never for cash accounts, never in read-only mode, and (the
            batch's role gate) only for the owner. */}
        {isOwner && !isReadOnly && !account.is_cash ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Rename ${account.name}`}
            hitSlop={SPACE.xs}
            onPress={onEdit}
            style={({ pressed }) => [styles.iconButton, pressed && styles.pressedSurface]}
          >
            <Pencil size={ICON_SIZE.sm} color={TEXT_SECONDARY} />
          </Pressable>
        ) : null}
      </View>

      {/* The balance — the FY-scoped fold's value; placeholder until it
          resolves (a "₹0.00" balance must never paint early). */}
      <View style={styles.balanceRow}>
        {balancesPending ? (
          <Skeleton width={128} height={30} />
        ) : (
          <View style={styles.balanceValueRow}>
            <Text
              style={[styles.balanceValue, balance < 0 && styles.balanceDeficit]}
              accessibilityLabel={`${account.name} balance ₹${formatMoney(balance)}${balance < 0 ? ', deficit' : ''}`}
            >
              ₹{formatMoney(balance)}
            </Text>
            {balance < 0 ? <Text style={styles.deficitCaption}>deficit</Text> : null}
          </View>
        )}
      </View>

      {/* The money actions — gated on the open year exactly like the web
          page's buttons (History always works: reads succeed in any year). */}
      <View style={styles.cardActions}>
        <CardAction label="Add Funds" icon={Wallet} onPress={onAddFunds} disabled={openYear == null} tone={SUCCESS} />
        <CardAction label="Transfer" icon={ArrowLeftRight} onPress={onTransfer} disabled={openYear == null} tone={TEXT_PRIMARY} />
        <CardAction label="History" icon={History} onPress={onHistory} tone={TEXT_SECONDARY} />
      </View>

      {/* Payment modes (non-cash only) — the owner-only add/remove beside
          the chips; cash accounts state the reason they have none. */}
      {account.is_cash ? (
        <Text style={styles.cashNote}>Cash — no payment modes needed.</Text>
      ) : (
        <View style={styles.modesBlock}>
          <View style={styles.modesHead}>
            <Text style={styles.modesLabel}>Payment Modes</Text>
            {isOwner && !isReadOnly ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Add a payment mode to ${account.name}`}
                onPress={onAddMode}
                style={({ pressed }) => [styles.addModeButton, pressed && styles.pressedSurface]}
              >
                <Plus size={ICON_SIZE.xs} color={TEXT_PRIMARY} />
                <Text style={styles.addModeText}>Add</Text>
              </Pressable>
            ) : null}
          </View>
          <View style={styles.modeChips}>
            {modesPending ? (
              <Skeleton width={176} height={26} />
            ) : modes.length === 0 ? (
              <Text style={styles.noModesText}>No modes added</Text>
            ) : (
              modes.map((m) => (
                <View key={m.id} style={styles.modeChip}>
                  <Wallet size={ICON_SIZE.xs} color={TEXT_DISABLED} />
                  <Text numberOfLines={1} style={styles.modeChipText}>
                    {m.name}
                  </Text>
                  {isOwner && !isReadOnly ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove payment mode ${m.name}`}
                      hitSlop={SPACE.xs}
                      disabled={removingModeId != null}
                      onPress={() => onRemoveMode(m.id, m.name)}
                      style={({ pressed }) => [styles.chipRemove, pressed && styles.pressedSurface]}
                    >
                      <X size={ICON_SIZE.xs} color={TEXT_DISABLED} />
                    </Pressable>
                  ) : null}
                </View>
              ))
            )}
          </View>
        </View>
      )}
    </View>
  )
}

/** One of the card's small action buttons. */
function CardAction({
  label,
  icon: Icon,
  onPress,
  disabled,
  tone,
}: {
  label: string
  icon: LucideIcon
  onPress: () => void
  disabled?: boolean
  tone: string
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled ?? false }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.cardActionButton,
        pressed && !disabled && styles.pressedSurface,
        disabled && styles.cardActionDisabled,
      ]}
    >
      <Icon size={ICON_SIZE.xs} color={disabled ? TEXT_DISABLED : tone} />
      <Text
        style={[styles.cardActionLabel, { color: disabled ? TEXT_DISABLED : tone }]}
      >
        {label}
      </Text>
    </Pressable>
  )
}

/** One account card's first-load placeholder — the loaded card's REAL
 *  structure with quiet value bars. */
function AccountCardSkeleton() {
  return (
    <View style={styles.card}>
      <View style={styles.cardHead}>
        <View style={styles.cardHeadLeft}>
          <View style={[styles.iconTile, { backgroundColor: withAlpha(TEXT_PRIMARY, 0.06) }]}>
            <Landmark size={ICON_SIZE.md} color={TEXT_DISABLED} />
          </View>
          <View style={styles.cardHeadText}>
            <Skeleton width={96} height={14} />
            <Text style={styles.balanceCaption}>This FY balance</Text>
          </View>
        </View>
      </View>
      <View style={styles.balanceRow}>
        <Skeleton width={128} height={30} />
      </View>
      <View style={styles.cardActions}>
        <Skeleton width={88} height={30} />
        <Skeleton width={80} height={30} />
        <Skeleton width={80} height={30} />
      </View>
      <View style={styles.modesBlock}>
        <Text style={styles.modesLabel}>Payment Modes</Text>
        <View style={styles.modeChips}>
          <Skeleton width={176} height={26} />
        </View>
      </View>
    </View>
  )
}

// ── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  scroll: {
    flex: 1,
  },
  content: {
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  headerRow: {
    flexDirection: 'row',
  },
  headerTextBlock: {
    flexShrink: 1,
  },
  subtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACE.sm,
  },
  noticeBand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    borderWidth: 1,
    borderColor: withAlpha(WARNING, 0.3),
    backgroundColor: withAlpha(WARNING, 0.08),
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  noticeText: {
    flexShrink: 1,
    fontSize: FONT.caption,
    color: WARNING,
  },
  cardsBlock: {
    gap: SPACE.md,
  },
  card: {
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  cardHeadLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    flexShrink: 1,
  },
  iconTile: {
    width: 36,
    height: 36,
    borderRadius: RADIUS.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardHeadText: {
    gap: 2,
    flexShrink: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  accountName: {
    fontSize: FONT.body,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  balanceCaption: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    marginTop: 1,
  },
  iconButton: {
    width: 32,
    height: 32,
    borderRadius: RADIUS.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  balanceRow: {
    minHeight: 30,
    justifyContent: 'center',
  },
  balanceValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: SPACE.xs,
  },
  balanceValue: {
    fontSize: FONT.heading,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  balanceDeficit: {
    color: DANGER,
  },
  deficitCaption: {
    fontSize: FONT.caption,
    color: DANGER,
  },
  cardActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACE.sm,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  cardActionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
    minHeight: 32,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
  },
  cardActionLabel: {
    fontSize: FONT.caption,
    fontWeight: '700',
  },
  cardActionDisabled: {
    opacity: 0.5,
  },
  cashNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
  },
  modesBlock: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
    gap: SPACE.sm,
  },
  modesHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modesLabel: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_DISABLED,
  },
  addModeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
    minHeight: 32,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.xs,
  },
  addModeText: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  modeChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACE.sm,
  },
  modeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.xs,
    borderWidth: 1,
    borderColor: BORDER,
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    minHeight: 32,
  },
  modeChipText: {
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  chipRemove: {
    width: 24,
    height: 24,
    borderRadius: RADIUS.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noModesText: {
    fontSize: FONT.caption,
    fontStyle: 'italic',
    color: TEXT_DISABLED,
  },
  pressedSurface: {
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.04),
  },
})
