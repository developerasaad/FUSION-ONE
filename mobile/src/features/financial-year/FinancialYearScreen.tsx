// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * FinancialYearScreen — the financial-year lifecycle surface of the mobile
 * application (the pushed route /financial-year, reached from More →
 * Financial Year; the behavioral reference is the web target's
 * FinancialYearPage — migration 0021's three-state model).
 *
 *   - upcoming: created in advance; shows an owner-gated "Open year" action
 *     once its start date has arrived (opening applies the opening balances
 *     derived from the predecessor's closing record);
 *   - open: the single operating year; "Review & close" opens the readiness
 *     review (the shared closing-readiness read), whose Confirm Close is
 *     enabled only when the year is actually closable;
 *   - closed: read-only history; "View closing record" shows the PERSISTED
 *     closing record, and "Browse history" enters the explicit historical
 *     FY context (the mobile equivalent of the web page's `?fy=` browse —
 *     the registers, dashboard and analytics then request the closed year
 *     and every creation surface disables through useFyReadOnly). There is
 *     no reopen of any kind.
 *
 * The "set default financial year" feature is GONE: the store pointer moves
 * only through the open-year transition (the owner-checked server
 * transactions enforce every rule; this screen only calls the lifecycle
 * mutations and renders their results).
 */
import { useMemo, useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { Calendar, Plus, RotateCw } from 'lucide-react-native'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { formatMoney, type ClosingFinding, type ClosingRecordSummary, type CloseFinancialYearResult, type FinancialYear } from '@fusion-one/core'
import { BORDER, DANGER, FONT, INDIGO, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, WARNING } from '@/theme/tokens'
import { Button, DateField, ModalSheet, Skeleton, StatusBadge, isIsoDateShape, withAlpha } from '@/ui'
import { EmptyState } from '@/ui/EmptyState'
import { ScreenHeader } from '@/components/ScreenHeader'
import { HistoricalFYBanner } from '@/components/HistoricalFYBanner'
import { useSession } from '@/platform/session'
import { alertDialog } from '@/platform/confirm'
import { useHistoricalFY } from '@/features/fy/fy-context'
import { invalidateFinancialYears } from '@/features/invalidate'
import { useClosingReadiness, useFinancialYears } from './api'
import {
  closeFinancialYear,
  createFinancialYear,
  friendlyCreateError,
  openFinancialYear,
  toMessage,
} from './mutations'

// ── Small shared helpers (the web page's exact derivations) ────────────────

/** Today as a local ISO date — the client-side half of the "start date has
 *  arrived" rule (open_financial_year re-checks it authoritatively). */
function todayISO(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

function hasArrived(fy: FinancialYear): boolean {
  return fy.start_date <= todayISO()
}

function formatClosedAt(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

/** The page's own two-year label ("FY 2026–2027") — the working-year
 *  indicator's derivation, distinct from the core's canonical FY label. */
function workingYearLabel(startDate: string, endDate: string): string {
  const s = new Date(startDate).getFullYear()
  const e = new Date(endDate).getFullYear()
  return `FY ${s}–${e}`
}

// ── Readiness / closing-record display pieces ───────────────────────────────

const SEVERITY_BADGES: Record<ClosingFinding['severity'], { tone: 'bad' | 'warn' | 'neutral'; label: string }> = {
  blocking: { tone: 'bad', label: 'blocking' },
  warning: { tone: 'warn', label: 'warning' },
  info: { tone: 'neutral', label: 'info' },
}

const SEVERITY_GROUPS: ReadonlyArray<{ severity: ClosingFinding['severity']; title: string }> = [
  { severity: 'blocking', title: 'Blocking' },
  { severity: 'warning', title: 'Warnings' },
  { severity: 'info', title: 'Informational' },
]

/** Findings grouped by severity — the shared display for BOTH the pre-close
 *  review and the persisted closing-record viewer. */
function FindingsList({ findings }: { findings: ClosingFinding[] }) {
  if (findings.length === 0) {
    return <Text style={sheetStyles.quietText}>No findings recorded.</Text>
  }
  return (
    <View style={sheetStyles.findings}>
      {SEVERITY_GROUPS.map(({ severity, title }) => {
        const rows = findings.filter((f) => f.severity === severity)
        if (rows.length === 0) return null
        return (
          <View key={severity} style={sheetStyles.findingGroup}>
            <Text style={sheetStyles.findingGroupTitle}>
              {title} ({rows.length})
            </Text>
            {rows.map((f, i) => (
              <View key={`${severity}-${f.code}-${i}`} style={sheetStyles.findingRow}>
                <StatusBadge tone={SEVERITY_BADGES[f.severity].tone}>
                  {SEVERITY_BADGES[f.severity].label}
                </StatusBadge>
                <Text style={sheetStyles.findingCode}>{f.code}</Text>
                <Text style={sheetStyles.findingMessage}>{f.message}</Text>
              </View>
            ))}
          </View>
        )
      })}
    </View>
  )
}

function SummaryCounts({ blocking, warnings, info }: { blocking: number; warnings: number; info: number }) {
  return (
    <Text style={sheetStyles.summaryLine}>
      Summary — {blocking} blocking · {warnings} warnings · {info} informational
    </Text>
  )
}

/** The close eligibility line: ready, or the RPC's reason it is not. */
function EligibilityLine({ canClose, reason }: { canClose: boolean; reason?: string | null }) {
  return (
    <Text style={[sheetStyles.eligibility, canClose ? sheetStyles.eligibilityReady : sheetStyles.eligibilityBlocked]}>
      {canClose ? 'Ready to close' : reason || 'This year cannot be closed yet.'}
    </Text>
  )
}

/** The success summary shown after closeFinancialYear resolves — every figure
 * comes from the RPC result, never recomputed client-side. */
function CloseSuccessSummary({ result }: { result: CloseFinancialYearResult }) {
  return (
    <View style={sheetStyles.closeSummary}>
      <Text style={sheetStyles.closeSummaryTitle}>Financial year closed.</Text>
      <View style={sheetStyles.closeSummaryList}>
        <Text style={sheetStyles.closeSummaryItem}>
          • {result.warnings} warning(s) and {result.info} informational note(s) recorded in the closing record.
        </Text>
        <Text style={sheetStyles.closeSummaryItem}>
          • Receivables frozen at ₹{formatMoney(result.total_receivables)}; payables frozen at ₹
          {formatMoney(result.total_payables)}.
        </Text>
        <Text style={sheetStyles.closeSummaryItem}>
          • Closing inventory: {result.closing_inventory_count} devices valued at ₹
          {formatMoney(result.closing_inventory_value)}.
        </Text>
        <Text style={sheetStyles.closeSummaryItem}>
          • The next financial year is prepared as UPCOMING — open it when its start date arrives.
        </Text>
      </View>
    </View>
  )
}

/** Header facts of the PERSISTED closing record (the closed-year viewer). */
function ClosingRecordFacts({ record }: { record: ClosingRecordSummary }) {
  return (
    <View style={sheetStyles.factList}>
      <FactRow label="Closed on" value={formatClosedAt(record.closed_at)} />
      <FactRow label="Receivables frozen" value={`₹${formatMoney(record.total_receivables)}`} />
      <FactRow label="Payables frozen" value={`₹${formatMoney(record.total_payables)}`} />
      <FactRow
        label="Closing inventory"
        value={`${record.closing_inventory_count} devices · ₹${formatMoney(record.closing_inventory_value)}`}
      />
      <FactRow
        label="Documents at close"
        value={`${record.sale_counter} sales · ${record.purchase_counter} purchases · ${record.proforma_counter} proformas`}
      />
      {record.synthesized ? (
        <Text style={sheetStyles.synthesizedNote}>
          This record was synthesized by migration 0021 from live data — the original close time and actor are unknown
          and are not fabricated.
        </Text>
      ) : null}
    </View>
  )
}

function FactRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={sheetStyles.factRow}>
      <Text style={sheetStyles.factLabel}>{label}</Text>
      <Text style={sheetStyles.factValue}>{value}</Text>
    </View>
  )
}

// ── Readiness review sheet (OPEN years) ─────────────────────────────────────

/**
 * The pre-close review, powered by the shared closing-readiness read — the
 * same validation the close RPC reruns transactionally, so the preview and
 * the final close can never disagree. Confirm Close is enabled ONLY when
 * the review says can_close; after a successful close the sheet shows the
 * RPC's result summary.
 */
function ReadinessSheet({
  fy,
  onClose,
}: {
  fy: FinancialYear
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [isClosing, setIsClosing] = useState(false)
  const [closeResult, setCloseResult] = useState<CloseFinancialYearResult | null>(null)
  const readiness = useClosingReadiness(fy.id)
  const data = readiness.data

  const handleConfirmClose = async () => {
    if (!data?.can_close) return
    setIsClosing(true)
    try {
      const result = await closeFinancialYear(fy.id)
      await invalidateFinancialYears(queryClient)
      setCloseResult(result)
    } catch (err) {
      // The RPC's rejections are clear English sentences — surface verbatim.
      alertDialog({
        title: 'Could not close financial year',
        message: toMessage(err),
      })
    } finally {
      setIsClosing(false)
    }
  }

  return (
    <ModalSheet visible onClose={isClosing ? () => {} : onClose}>
      <Text accessibilityRole="header" style={sheetStyles.title}>
        Review &amp; Close Financial Year
      </Text>
      <Text style={sheetStyles.description}>
        {fy.start_date} → {fy.end_date}
      </Text>

      {closeResult ? (
        <>
          <CloseSuccessSummary result={closeResult} />
          <Button title="Done" onPress={onClose} fullWidth />
        </>
      ) : (
        <>
          {readiness.isPending ? (
            <Text style={sheetStyles.quietText}>Reviewing readiness…</Text>
          ) : readiness.isError ? (
            <Text style={sheetStyles.errorText}>
              Could not load the readiness review: {toMessage(readiness.error)}
            </Text>
          ) : data ? (
            <View style={sheetStyles.reviewBody}>
              <EligibilityLine canClose={data.can_close} reason={data.close_blocked_reason} />
              <FindingsList findings={data.findings} />
              {data.summary ? (
                <SummaryCounts blocking={data.summary.blocking} warnings={data.summary.warnings} info={data.summary.info} />
              ) : null}
              <Text style={sheetStyles.permanenceNote}>
                Closing a year is permanent — a closed year cannot be reopened.
              </Text>
            </View>
          ) : null}
          <View style={sheetStyles.actionsRow}>
            <Button title="Cancel" variant="outline" onPress={onClose} disabled={isClosing} />
            <Button
              title="Confirm Close"
              variant="destructive"
              onPress={() => void handleConfirmClose()}
              loading={isClosing}
              disabled={!data?.can_close}
            />
          </View>
        </>
      )}
    </ModalSheet>
  )
}

// ── Closing-record sheet (CLOSED years) ─────────────────────────────────────

/**
 * The read-only viewer for a closed year's PERSISTED closing record — the
 * same closing-readiness read in its 'closed' form (record + findings from
 * the record). No reopen action exists anywhere.
 */
function ClosingRecordSheet({ fy, onClose }: { fy: FinancialYear; onClose: () => void }) {
  const record = useClosingReadiness(fy.id)
  const data = record.data
  const closing = data?.closing_record ?? null

  return (
    <ModalSheet visible onClose={onClose}>
      <Text accessibilityRole="header" style={sheetStyles.title}>
        Closing Record
      </Text>
      <Text style={sheetStyles.description}>
        {fy.start_date} → {fy.end_date}
      </Text>

      {record.isPending ? (
        <Text style={sheetStyles.quietText}>Loading closing record…</Text>
      ) : record.isError ? (
        <Text style={sheetStyles.errorText}>Could not load the closing record: {toMessage(record.error)}</Text>
      ) : data ? (
        <View style={sheetStyles.reviewBody}>
          {closing ? (
            <ClosingRecordFacts record={closing} />
          ) : (
            <Text style={sheetStyles.errorText}>No closing record is attached to this financial year.</Text>
          )}
          <FindingsList findings={data.findings} />
          {closing ? (
            <SummaryCounts blocking={closing.blocking_error_count} warnings={closing.warning_count} info={closing.info_count} />
          ) : null}
        </View>
      ) : null}
      <Button title="Done" variant="outline" onPress={onClose} fullWidth />
    </ModalSheet>
  )
}

// ── The screen ───────────────────────────────────────────────────────────────

/** One FY list row's status presentation (the web StatusCell). */
function YearStatus({ fy }: { fy: FinancialYear }) {
  if (fy.status === 'open') {
    return <StatusBadge tone="ok">Open</StatusBadge>
  }
  if (fy.status === 'upcoming') {
    return <StatusBadge tone="warn">Upcoming</StatusBadge>
  }
  return (
    <View style={styles.closedStatusBlock}>
      <StatusBadge tone="neutral">Closed</StatusBadge>
      {fy.closed_at ? <Text style={styles.closedAt}>{formatClosedAt(fy.closed_at)}</Text> : null}
    </View>
  )
}

/** One small inline action row (the web RowActions' text buttons). */
function ActionLink({
  label,
  tone,
  onPress,
  disabled,
}: {
  label: string
  tone: 'primary' | 'danger' | 'success'
  onPress: () => void
  disabled?: boolean
}) {
  const color = tone === 'danger' ? DANGER : tone === 'success' ? SUCCESS : INDIGO
  return (
    <Text
      accessibilityRole="button"
      onPress={disabled ? undefined : onPress}
      style={[styles.actionLink, { color }, disabled && styles.actionLinkDisabled]}
      numberOfLines={1}
    >
      {label}
    </Text>
  )
}

export function FinancialYearScreen() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()
  const { isOwner } = useSession()
  const { isHistorical, enterHistorical } = useHistoricalFY()

  // The FY list query — THIS screen is one of the genuine FY-list surfaces
  // (lifecycle management + the historical-entry point). Normal business
  // surfaces never fetch it.
  const financialYearsQuery = useFinancialYears()
  const financialYears = financialYearsQuery.data ?? []
  // The working year IS the single open year (the backend resolves it for
  // every normal request; this display is informational).
  const openYear = useMemo(
    () => financialYears.find((y) => y.status === 'open') ?? null,
    [financialYears],
  )

  // ── Sheet state ─────────────────────────────────────────────────────────
  const [createOpen, setCreateOpen] = useState(false)
  const [reviewTarget, setReviewTarget] = useState<FinancialYear | null>(null)
  const [recordTarget, setRecordTarget] = useState<FinancialYear | null>(null)
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [dateError, setDateError] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [isOpening, setIsOpening] = useState<string | null>(null)

  const handleCreate = async () => {
    // The web page's field contract: both dates present, start before end.
    if (!isIsoDateShape(startDate) || !isIsoDateShape(endDate) || new Date(startDate) >= new Date(endDate)) {
      setDateError(
        !isIsoDateShape(startDate)
          ? 'Start date is required.'
          : 'End date must be after the start date.',
      )
      return
    }
    setDateError(null)
    setIsCreating(true)
    try {
      await createFinancialYear(startDate, endDate)
      await invalidateFinancialYears(queryClient)
      setCreateOpen(false)
      setStartDate('')
      setEndDate('')
    } catch (err) {
      setDateError(friendlyCreateError(err))
    } finally {
      setIsCreating(false)
    }
  }

  const handleOpenYear = async (fy: FinancialYear) => {
    setIsOpening(fy.id)
    try {
      const result = await openFinancialYear(fy.id)
      await invalidateFinancialYears(queryClient)
      // The web success toast, verbatim.
      alertDialog({
        title: 'Success',
        message: `Financial year opened — opening balances applied from the closing record (${result.accounts_applied} accounts)`,
      })
    } catch (err) {
      // The RPC's rejections are clear English sentences — surface verbatim.
      alertDialog({
        title: 'Could not open financial year',
        message: toMessage(err),
      })
    } finally {
      setIsOpening(null)
    }
  }

  // The historical-mode entry point (mandate §8): choosing a closed FY sets
  // the explicit historical context and navigates into the FY-scoped Sales
  // register (the same destination the web page browses into). Upcoming
  // years are never browsable; the open year needs no entry.
  const handleBrowse = (fy: FinancialYear) => {
    enterHistorical(fy.id)
    router.push('/sales' as Href)
  }

  const listPending = financialYearsQuery.isLoading
  const listFailed = financialYearsQuery.isError && financialYears.length === 0

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Financial Years" fallbackHref="/more" />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + SPACE.xl },
        ]}
      >
        <HistoricalFYBanner />

        {/* ── Header ───────────────────────────────────────────────────── */}
        <View style={styles.headerRow}>
          <View style={styles.headerTextBlock}>
            <Text accessibilityRole="header" style={styles.title}>
              Financial Years
            </Text>
            <Text style={styles.subtitle}>
              Manage financial periods, review closings, and browse closed-year history
            </Text>
          </View>
          <Button
            title="Create Year"
            icon={Plus}
            onPress={() => {
              setDateError(null)
              setCreateOpen(true)
            }}
          />
        </View>

        {/* Current working year indicator (informational — the backend
            resolves it for every normal request). While a closed year is
            being browsed, the banner above carries the browsing state. */}
        {openYear && !isHistorical ? (
          <View style={styles.workingYearBand}>
            <Calendar size={14} color={INDIGO} />
            <Text style={styles.workingYearText}>
              Working year: <Text style={styles.workingYearLabel}>{workingYearLabel(openYear.start_date, openYear.end_date)}</Text>
            </Text>
          </View>
        ) : null}

        {/* ── The FY list ─────────────────────────────────────────────── */}
        {listPending ? (
          <View style={styles.listSkeleton}>
            {Array.from({ length: 3 }, (_, i) => (
              <View key={i} style={styles.yearCard}>
                <Skeleton width={150} height={14} />
                <Skeleton width={90} height={12} />
                <Skeleton width={120} height={10} />
              </View>
            ))}
          </View>
        ) : listFailed ? (
          <View style={styles.listError}>
            <RotateCw size={20} color={withAlpha(DANGER, 0.6)} />
            <Text style={styles.listErrorText}>Couldn&apos;t load the financial years.</Text>
            <Button
              title="Retry"
              variant="outline"
              onPress={() => void financialYearsQuery.refetch()}
            />
          </View>
        ) : financialYears.length === 0 ? (
          <EmptyState
            icon={Calendar}
            title="No financial years found."
            description="Create a financial year to start recording business."
          />
        ) : (
          <View style={styles.list}>
            {financialYears.map((fy) => (
              <View
                key={fy.id}
                style={[styles.yearCard, fy.status === 'open' && styles.yearCardOpen]}
              >
                <View style={styles.yearHead}>
                  <Text style={styles.yearPeriod} numberOfLines={1}>
                    {fy.start_date} → {fy.end_date}
                    {fy.status === 'open' ? <Text style={styles.currentMark}> ● Current</Text> : null}
                  </Text>
                  <YearStatus fy={fy} />
                </View>
                <View style={styles.yearActions}>
                  {fy.status === 'closed' ? (
                    <>
                      <ActionLink label="Browse history" tone="primary" onPress={() => handleBrowse(fy)} />
                      <ActionLink label="View closing record" tone="primary" onPress={() => setRecordTarget(fy)} />
                    </>
                  ) : null}
                  {fy.status === 'open' ? (
                    <ActionLink
                      label="Review & close"
                      tone="danger"
                      onPress={() => setReviewTarget(fy)}
                    />
                  ) : null}
                  {fy.status === 'upcoming' && hasArrived(fy) && isOwner ? (
                    <ActionLink
                      label={isOpening === fy.id ? 'Opening…' : 'Open year'}
                      tone="success"
                      onPress={() => void handleOpenYear(fy)}
                      disabled={isOpening != null}
                    />
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      {/* Create Year — an UPCOMING year (the Indian-FY shape is validated
          server-side; overlaps reject with FY_OVERLAPS → friendly copy). */}
      <ModalSheet visible={createOpen} onClose={isCreating ? () => {} : () => setCreateOpen(false)}>
        <Text accessibilityRole="header" style={sheetStyles.title}>
          Create Financial Year
        </Text>
        <DateField
          label="Start Date"
          value={startDate}
          onChangeText={setStartDate}
          error={dateError != null && !isIsoDateShape(startDate) ? 'Start date is required.' : null}
          required
        />
        <DateField
          label="End Date"
          value={endDate}
          onChangeText={setEndDate}
          error={
            dateError != null && isIsoDateShape(startDate)
              ? 'End date must be after the start date.'
              : null
          }
          required
        />
        <Text style={sheetStyles.permanenceNote}>
          Financial years run from 1 April to 31 March and span exactly one year — the server rejects any other shape
          or an overlapping range.
        </Text>
        <View style={sheetStyles.actionsRow}>
          <Button title="Cancel" variant="outline" onPress={() => setCreateOpen(false)} disabled={isCreating} />
          <Button
            title="Create"
            onPress={() => void handleCreate()}
            loading={isCreating}
            disabled={!isIsoDateShape(startDate) || !isIsoDateShape(endDate)}
          />
        </View>
      </ModalSheet>

      {/* Readiness review — an OPEN year's pre-close review (Confirm Close
          is enabled only when the shared validation says can_close). */}
      {reviewTarget ? (
        <ReadinessSheet
          fy={reviewTarget}
          onClose={() => setReviewTarget(null)}
        />
      ) : null}

      {/* Closing-record viewer — a CLOSED year's persisted record, read-only.
          No reopen action of any kind exists. */}
      {recordTarget ? (
        <ClosingRecordSheet
          fy={recordTarget}
          onClose={() => setRecordTarget(null)}
        />
      ) : null}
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
    paddingTop: SPACE.md,
    gap: SPACE.lg,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
    flexWrap: 'wrap',
  },
  headerTextBlock: {
    flexShrink: 1,
    flex: 1,
    minWidth: 180,
    gap: SPACE.xs,
  },
  title: {
    fontSize: FONT.heading,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  subtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 16,
  },
  workingYearBand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: withAlpha(INDIGO, 0.15),
    backgroundColor: withAlpha(INDIGO, 0.06),
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  workingYearText: {
    fontSize: FONT.caption,
    color: INDIGO,
  },
  workingYearLabel: {
    fontWeight: '700',
  },
  list: {
    gap: SPACE.md,
  },
  listSkeleton: {
    gap: SPACE.md,
  },
  listError: {
    alignItems: 'center',
    gap: SPACE.md,
    padding: SPACE.xl,
  },
  listErrorText: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
  },
  yearCard: {
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: BORDER,
    padding: SPACE.md,
    gap: SPACE.sm,
  },
  yearCardOpen: {
    borderColor: withAlpha(INDIGO, 0.3),
    backgroundColor: withAlpha(INDIGO, 0.03),
  },
  yearHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
    flexWrap: 'wrap',
  },
  yearPeriod: {
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  currentMark: {
    color: INDIGO,
    fontWeight: '700',
    fontSize: 10,
  },
  closedStatusBlock: {
    alignItems: 'flex-end',
    gap: 2,
  },
  closedAt: {
    fontSize: 10,
    color: TEXT_DISABLED,
  },
  yearActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: SPACE.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: withAlpha(BORDER, 0.6),
    paddingTop: SPACE.sm,
  },
  actionLink: {
    fontSize: FONT.caption,
    fontWeight: '600',
    textDecorationLine: 'underline',
    minHeight: 32,
    textAlignVertical: 'center',
  },
  actionLinkDisabled: {
    opacity: 0.5,
  },
})

const sheetStyles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  description: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    fontVariant: ['tabular-nums'],
  },
  quietText: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    paddingVertical: SPACE.lg,
    textAlign: 'center',
  },
  errorText: {
    fontSize: FONT.caption,
    color: DANGER,
    paddingVertical: SPACE.sm,
  },
  reviewBody: {
    gap: SPACE.md,
  },
  findings: {
    gap: SPACE.md,
  },
  findingGroup: {
    gap: SPACE.xs,
  },
  findingGroupTitle: {
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_DISABLED,
  },
  findingRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACE.sm,
    flexWrap: 'wrap',
  },
  findingCode: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    fontVariant: ['tabular-nums'],
  },
  findingMessage: {
    flexShrink: 1,
    flex: 1,
    minWidth: 160,
    fontSize: FONT.caption,
    color: TEXT_PRIMARY,
    lineHeight: 16,
  },
  summaryLine: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  eligibility: {
    fontSize: FONT.bodyLarge,
    fontWeight: '600',
  },
  eligibilityReady: {
    color: SUCCESS,
  },
  eligibilityBlocked: {
    color: DANGER,
  },
  permanenceNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    lineHeight: 16,
  },
  closeSummary: {
    gap: SPACE.md,
  },
  closeSummaryTitle: {
    fontSize: FONT.bodyLarge,
    fontWeight: '600',
    color: SUCCESS,
  },
  closeSummaryList: {
    gap: SPACE.xs,
  },
  closeSummaryItem: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 18,
  },
  factList: {
    gap: SPACE.xs,
  },
  factRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  factLabel: {
    flexShrink: 1,
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  factValue: {
    flexShrink: 1,
    fontSize: FONT.caption,
    fontWeight: '500',
    color: TEXT_PRIMARY,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  synthesizedNote: {
    marginTop: SPACE.sm,
    fontSize: FONT.caption,
    color: WARNING,
    lineHeight: 16,
    borderWidth: 1,
    borderColor: withAlpha(WARNING, 0.3),
    backgroundColor: withAlpha(WARNING, 0.08),
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  actionsRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    gap: SPACE.md,
  },
})
