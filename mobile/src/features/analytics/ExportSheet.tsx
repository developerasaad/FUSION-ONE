// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ExportSheet — the ONE shared report-export sheet of the Analytics
 * workspace (the mobile mirror of the web target's ExportDialog —
 * implementation spec §6): every tab's Export action opens THIS sheet, the
 * active tab determines the report, so the user never picks a report from a
 * list and there are no per-tab dialog implementations.
 *
 *   Overview  → Business Summary
 *   Sales     → Sales Register
 *   Money     → Money Register
 *   Inventory → Current Inventory Snapshot | Inventory Acquisitions (scope)
 *   Purchase  → Purchase Register
 *
 * The sheet owns the VALIDATED export period (This Month, Last Month,
 * Financial Year, Custom Period with From/To dates — inclusive boundaries,
 * resolved against the selected financial year and displayed explicitly —
 * the core reports contracts' pure model). It opens on EXACTLY the
 * Analytics workspace's current period, never a silently different range
 * (initialExportState). Cancelling or closing never starts an export.
 *
 * THE EXPORT TARGET (the honest platform seam): the Go API renders the
 * workbook server-side; on the Expo web target the browser download is
 * REAL (the export-report.web.ts adapter over the shared authenticated
 * binary transport). On native, saving or sharing the workbook needs the
 * native file-adapter batch — this sheet renders its clearly-labeled
 * NEXT-BATCH note and never fakes a download.
 */
import { useEffect, useMemo, useState } from 'react'
import { AlertCircle, CalendarRange, FileSpreadsheet } from 'lucide-react-native'
import { StyleSheet, Text, View } from 'react-native'

import {
  EXPORT_PRESETS,
  formatDateLabel,
  initialExportState,
  isEmptyExportRange,
  reportInfo,
  resolveExportPeriod,
  todayStr,
  type AnalyticsPeriod,
  type ExportPreset,
  type FYContext,
  type ReportExportInput,
  type ReportId,
} from '@fusion-one/core'
import { DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, TEXT_PRIMARY, TEXT_SECONDARY, TEXT_DISABLED, WARNING } from '@/theme/tokens'
import { Button, DateField, ModalSheet, SegmentedTabs, withAlpha } from '@/ui'
import { exportReport, REPORT_EXPORT_AVAILABLE, REPORT_EXPORT_NEXT_BATCH_NOTE } from '@/features/reports/export-report'
import { SECTION_REPORTS, type AnalyticsSection } from './workspace'

type InventoryScope = 'inventory-snapshot' | 'inventory-acquisitions'

export interface ExportSheetProps {
  visible: boolean
  onClose: () => void
  /** The Analytics section whose export this sheet runs. */
  section: AnalyticsSection
  /** The workspace's resolved-FY echo (the export period's FY bounds). */
  fyEcho: FYContext | null
  /** The explicit historical FY id from the workspace (historical browse). */
  fy: string | null
  /** The workspace's resolved period — the dialog opens on exactly it. */
  period: AnalyticsPeriod
}

export function ExportSheet({ visible, onClose, section, fyEcho, fy, period }: ExportSheetProps) {
  // The FY bounds for the export period — from the active tab's resolved-FY
  // echo (the backend's authoritative context). Wide bounds are a fallback
  // for the brief moment before the first response lands.
  const fyBounds = fyEcho
    ? { start_date: fyEcho.start_date, end_date: fyEcho.end_date }
    : null
  // The export request's `fyId`: prefer the resolved echo's id (always
  // present once the active tab has loaded); fall back to the explicit
  // historical selection; empty when neither is available yet.
  const fyId = fyEcho?.id ?? fy ?? ''

  // ── Sheet state (re-initialized from the workspace period on open) ────────
  const [preset, setPreset] = useState<ExportPreset>('financial-year')
  const [custom, setCustom] = useState({ from: period.from, to: period.to })
  const [scope, setScope] = useState<InventoryScope>('inventory-snapshot')
  const [exporting, setExporting] = useState(false)
  const [failed, setFailed] = useState(false)

  const today = todayStr()

  // Open on EXACTLY the workspace's current period (spec §6.1: default to
  // the current Analytics period; never a silently different range).
  useEffect(() => {
    if (visible) {
      const initial = initialExportState(period)
      setPreset(initial.preset)
      setCustom(initial.custom)
      setScope('inventory-snapshot')
      setFailed(false)
    }
    // The workspace period is captured at open time by design — later
    // workspace changes never silently move the sheet's selection (the
    // effect's dependency list is deliberately [visible, section]).
  }, [visible, section])

  const isInventory = section === 'inventory'
  const reportId: ReportId = isInventory ? scope : SECTION_REPORTS[section]
  const info = reportInfo(reportId)
  const isSnapshot = info.dateKind === 'as-of'

  const resolved = useMemo(
    () => resolveExportPeriod(preset, fyBounds, custom, today),
    [preset, fyBounds, custom, today],
  )

  const rangeEmpty = isEmptyExportRange(resolved)
  const invalidCustom = preset === 'custom' && (!custom.from || !custom.to)
  const canExport = !exporting && !invalidCustom && !rangeEmpty && !!fyId && REPORT_EXPORT_AVAILABLE

  function setCustomDate(side: 'from' | 'to', value: string) {
    if (!value) return
    setPreset('custom')
    setCustom((c) => ({ ...c, [side]: value }))
  }

  async function runExport(): Promise<void> {
    if (!fyId || !canExport) return
    setExporting(true)
    setFailed(false)
    try {
      // The VALIDATED, inclusive range — it drives the server's dataset, the
      // workbook metadata and the filename.
      const input: ReportExportInput = {
        fyId,
        preset,
        ...(preset === 'custom' ? { from: resolved.from, to: resolved.to } : {}),
        fy: fyBounds,
      }
      await exportReport(reportId, input)
      setExporting(false)
      onClose()
    } catch {
      setFailed(true)
    } finally {
      setExporting(false)
    }
  }

  return (
    <ModalSheet visible={visible} onClose={exporting ? () => {} : onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        Export {info.title}
      </Text>
      <Text style={styles.description}>{info.description}</Text>

      {/* ── Inventory: the two export scopes (the same shared sheet) ─────── */}
      {isInventory ? (
        <View style={styles.scopeBlock}>
          <SegmentedTabs
            tabs={[
              { value: 'inventory-snapshot' as const, label: 'Snapshot' },
              { value: 'inventory-acquisitions' as const, label: 'Acquisitions' },
            ]}
            value={scope}
            onChange={(v) => setScope(v)}
            accessibilityLabel="Inventory export scope"
          />
          <Text style={styles.scopeNote}>
            {scope === 'inventory-snapshot'
              ? "The current state of this financial year's inventory records, with an explicit As of date."
              : 'The individual inventory acquisitions recorded during the selected period.'}
          </Text>
        </View>
      ) : null}

      {/* ── Period controls (period reports; the snapshot is As-of) ───────── */}
      {isSnapshot ? (
        <View style={styles.periodNoteBand}>
          <CalendarRange size={16} color={TEXT_SECONDARY} />
          <Text style={styles.periodNoteText}>
            Snapshot reports show the current state — exported{' '}
            <Text style={styles.periodNoteStrong}>as of {formatDateLabel(today)}</Text>. No period selection applies.
          </Text>
        </View>
      ) : (
        <View style={styles.periodBlock}>
          <SegmentedTabs
            tabs={EXPORT_PRESETS.map((p) => ({ value: p.value, label: p.label }))}
            value={preset}
            onChange={(next) => {
              setPreset(next)
              // Seed the date fields with the new preset's resolved bounds —
              // editing either one switches to Custom.
              setCustom(resolveExportPeriod(next, fyBounds, custom, today))
            }}
            accessibilityLabel="Export period preset"
          />
          <View style={styles.dateRow}>
            <View style={styles.dateCell}>
              <DateField
                label="From date"
                value={preset === 'custom' ? custom.from : resolved.from}
                onChangeText={(v) => setCustomDate('from', v)}
                error={preset === 'custom' && !custom.from ? 'Enter the date as YYYY-MM-DD.' : null}
                editable={preset === 'custom'}
              />
            </View>
            <View style={styles.dateCell}>
              <DateField
                label="To date"
                value={preset === 'custom' ? custom.to : resolved.to}
                onChangeText={(v) => setCustomDate('to', v)}
                error={preset === 'custom' && !custom.to ? 'Enter the date as YYYY-MM-DD.' : null}
                editable={preset === 'custom'}
              />
            </View>
          </View>
          <View
            style={[
              styles.rangeBand,
              (rangeEmpty || invalidCustom) && styles.rangeBandWarning,
            ]}
          >
            {(rangeEmpty || invalidCustom) && <AlertCircle size={16} color={WARNING} />}
            <Text style={styles.rangeText}>
              {invalidCustom
                ? 'Choose both dates for the custom period.'
                : rangeEmpty
                  ? 'The selected period has no dates inside this financial year — switch the period or the financial year.'
                  : `Reporting period ${formatDateLabel(resolved.from)} – ${formatDateLabel(resolved.to)} (inclusive).`}
            </Text>
          </View>
        </View>
      )}

      {/* ── The honest platform seam (native) / the failure note (web) ───── */}
      {!REPORT_EXPORT_AVAILABLE ? (
        <View style={styles.nextBatchBand}>
          <Text style={styles.nextBatchTitle}>Native export arrives with the next batch</Text>
          <Text style={styles.nextBatchBody}>{REPORT_EXPORT_NEXT_BATCH_NOTE}</Text>
        </View>
      ) : failed ? (
        <Text style={styles.failedNote}>
          The export failed before the workbook was written. Nothing was downloaded — try again.
        </Text>
      ) : null}

      {/* ── Actions ───────────────────────────────────────────────────────── */}
      <View style={styles.actions}>
        <Button title="Cancel" variant="outline" onPress={onClose} disabled={exporting} />
        <Button
          title="Export Excel"
          icon={FileSpreadsheet}
          onPress={() => void runExport()}
          disabled={!canExport}
          loading={exporting}
          accessibilityHint={
            REPORT_EXPORT_AVAILABLE
              ? 'Downloads the server-rendered workbook'
              : 'Saving or sharing workbooks on this device arrives with the native file-adapter batch'
          }
        />
      </View>
    </ModalSheet>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  description: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 16,
  },
  scopeBlock: {
    gap: SPACE.xs,
  },
  scopeNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    lineHeight: 16,
  },
  periodBlock: {
    gap: SPACE.md,
  },
  periodNoteBand: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACE.sm,
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
  },
  periodNoteText: {
    flexShrink: 1,
    flex: 1,
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 16,
  },
  periodNoteStrong: {
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
  dateRow: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
  dateCell: {
    flex: 1,
    minWidth: 0,
  },
  rangeBand: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACE.sm,
    backgroundColor: SURFACE_BACKGROUND,
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
  },
  rangeBandWarning: {
    backgroundColor: withAlpha(WARNING, 0.08),
  },
  rangeText: {
    flexShrink: 1,
    flex: 1,
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 16,
  },
  nextBatchBand: {
    gap: SPACE.xs,
    borderWidth: 1,
    borderColor: withAlpha(WARNING, 0.3),
    backgroundColor: withAlpha(WARNING, 0.08),
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
  },
  nextBatchTitle: {
    fontSize: FONT.caption,
    fontWeight: '700',
    color: withAlpha(WARNING, 1),
  },
  nextBatchBody: {
    fontSize: FONT.caption,
    color: withAlpha(WARNING, 0.95),
    lineHeight: 16,
  },
  failedNote: {
    fontSize: FONT.caption,
    color: DANGER,
    lineHeight: 16,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    gap: SPACE.md,
  },
})
