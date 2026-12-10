// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * ProformaDetailScreen — the quotation detail surface of the mobile
 * application (the pushed route /proformas/[id]; the behavioral reference
 * is the web target's ProformaDetailPage — the mobile-appropriate
 * presentation of the same core contracts): the full detail over GET
 * /api/proformas/{id} (the normalized ProformaDetail — the quoted lines
 * with their inventory embeds and availability, the PROPOSED trade-ins,
 * the document-version presence and the quotation row's authoritative
 * totals).
 *
 * LIFECYCLE: the conversion restrictions are the server's — the client only
 * renders the status. An ACTIVE quotation exposes the three lifecycle
 * actions (Convert to Sale — the canonical sale conversion via the sales
 * create endpoint in proforma mode, a later section's full-screen editor;
 * Edit — the quotation editor; Void — the destructive confirmation over the
 * status-only void RPC, which affects no inventory, payment or accounting
 * records because a quotation never had any). A CONVERTED quotation is
 * permanent history — the converted-sale link navigates to the sale; a
 * VOID quotation states that plainly.
 *
 * THE DOCUMENT PIPELINE (milestone 5, mandate §68–§72): the Document card
 * renders the canonical document actions — Preview · Save PDF · Share ·
 * Print operating on the ONE backend-rendered artifact (the acquisition
 * ladder in features/documents), plus the backend-owned WhatsApp send; no
 * next-batch placeholders remain there.
 */
import { useState } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { Ban, FileText, Pencil, RefreshCw, ShoppingCart } from 'lucide-react-native'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import type { ProformaDetail } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SUCCESS, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import { ICON_SIZE } from '@/theme/layout'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/ui/Button'
import { MoneyText } from '@/ui/MoneyText'
import { Skeleton } from '@/ui/Skeleton'
import { StatusBadge, type BadgeTone } from '@/ui/StatusBadge'
import { SectionHeading } from '@/ui/SectionHeading'
import { confirmDialog } from '@/platform/confirm'
import { ApiError } from '@/platform/api/client'
import { invalidateProformas } from '@/features/invalidate'
import { DocumentActionsSection } from '@/features/documents/DocumentActionsSection'
import { useProformaDetail } from './api'
import { voidProforma } from './mutations'

// ── The permanent-region row vocabulary ─────────────────────────────────────

/** One label + value row of the summary region (placeholder-safe: the value
 *  region renders the skeleton, the em-dash or the authoritative text). */
function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <View style={styles.detailValue}>{children}</View>
    </View>
  )
}

/** The quotation status badge (the register's status vocabulary). */
function ProformaStatusBadge({ status }: { status: string }) {
  const tone: BadgeTone = status === 'converted' ? 'ok' : status === 'void' ? 'bad' : 'neutral'
  return <StatusBadge tone={tone}>{status}</StatusBadge>
}

// ── The screen ───────────────────────────────────────────────────────────────

export function ProformaDetailScreen() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const params = useLocalSearchParams<{ id: string }>()
  const id = typeof params.id === 'string' ? params.id : ''

  const detailQuery = useProformaDetail(id)
  const detail: ProformaDetail | undefined = detailQuery.data
  const proforma = detail?.proforma ?? null
  const convertedSale = detail?.convertedSale ?? null
  // The compact view's honest COUNTS + the AUTHORITATIVE action surface (the
  // per-line device rows deliberately never travel on this view — the
  // quotation PDF and the editable representation carry them).
  const counts = detail?.counts ?? null
  const actions = detail?.actions ?? null
  const document = detail?.document ?? null

  // The quotation row is unresolved until the detail query delivers it. The
  // REAL page always renders: only the values hold their placeholder
  // skeletons while `!proforma`, and the data-dependent actions stay
  // disabled/hidden.
  const unresolved = !proforma && !detailQuery.isError
  const isActive = proforma?.status === 'active'

  // The AUTHORITATIVE capability surface gates the lifecycle actions (the
  // server computes convert/edit/void from the status + the record's own
  // financial-year state; the client never second-guesses) — the web
  // sidebar's discipline, mirrored. Each write endpoint revalidates
  // authoritatively regardless.
  const canConvert = actions?.convert ?? false
  const canEdit = actions?.edit ?? false
  const canVoid = actions?.void ?? false

  // ── Lifecycle state ───────────────────────────────────────────────────
  const [voiding, setVoiding] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const handleVoid = async () => {
    if (voiding || proforma == null) return
    const confirmed = await confirmDialog({
      title: `Void ${proforma.bill_number}?`,
      message:
        'The quotation will be permanently marked void. It cannot be converted or edited afterwards. No inventory, payment, or accounting records are affected — a quotation never had any.',
      confirmLabel: 'Void Quotation',
      cancelLabel: 'Keep Quotation',
      destructive: true,
    })
    if (!confirmed) return

    setVoiding(true)
    setActionError(null)
    try {
      // Status-only RPC: no inventory / payment / accounting effects.
      await voidProforma(id)
      // Voiding affects the quotation's own year's surfaces (§45 — only
      // THIS quotation's detail family).
      await invalidateProformas(queryClient, id)
    } catch (err: unknown) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to void the quotation.')
    } finally {
      setVoiding(false)
    }
  }

  if (detailQuery.isError) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Quotation" fallbackHref="/proformas" />
        <View style={styles.errorBlock}>
          <RefreshCw size={ICON_SIZE.lg} color={TEXT_DISABLED} />
          <Text style={styles.errorTitle}>The quotation could not be loaded.</Text>
          <Text style={styles.errorNote}>Please try again.</Text>
          <Button title="Retry" variant="outline" onPress={() => void detailQuery.refetch()} />
        </View>
      </View>
    )
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader title={proforma?.bill_number ?? 'Quotation'} fallbackHref="/proformas" />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingBottom: SPACE.xl }]}
        keyboardShouldPersistTaps="handled"
      >
        {/* The summary card — the quotation number, the status, the party,
            the date and the authoritative totals. The regions stay
            mounted through the unresolved state (placeholder values
            only). */}
        <View style={styles.card}>
          <View style={styles.summaryHead}>
            <View style={styles.summaryHeadText}>
              {unresolved ? (
                <Skeleton width={140} height={20} />
              ) : (
                <Text numberOfLines={1} style={styles.billNumber}>
                  {proforma?.bill_number ?? '—'}
                </Text>
              )}
              <Text numberOfLines={1} style={styles.partyLine}>
                {proforma?.parties?.name != null ? `Quotation · ${proforma.parties.name}` : 'Quotation'}
              </Text>
              <Text numberOfLines={1} style={styles.dateLine}>
                {proforma?.date ?? ''}
              </Text>
            </View>
            {proforma != null ? <ProformaStatusBadge status={proforma.status} /> : null}
          </View>
          <View style={styles.totalsBlock}>
            <DetailRow label="Total">
              {unresolved ? <Skeleton width={96} height={18} /> : <MoneyText value={Number(proforma?.total ?? 0)} />}
            </DetailRow>
            <DetailRow label="Discount">
              {unresolved ? (
                <Skeleton width={96} height={18} />
              ) : (
                <MoneyText value={Number(proforma?.discount ?? 0)} tone="muted" />
              )}
            </DetailRow>
            <DetailRow label="Trade-In Credit">
              {unresolved ? (
                <Skeleton width={96} height={18} />
              ) : (
                <MoneyText value={Number(proforma?.trade_in_credit ?? 0)} tone="success" />
              )}
            </DetailRow>
            <DetailRow label="Final Total">
              {unresolved ? (
                <Skeleton width={96} height={18} />
              ) : (
                <MoneyText value={Number(proforma?.final_total ?? 0)} size="lg" />
              )}
            </DetailRow>
          </View>
        </View>

        {/* ── Lifecycle — the AUTHORITATIVE action surface, status-dependent
            exactly like the web sidebar ── */}
        <View style={styles.card}>
          <SectionHeading title="Quotation" />
          {unresolved ? (
            <View style={styles.lifecyclePending}>
              <Skeleton width="100%" height={44} />
            </View>
          ) : isActive ? (
            <View style={styles.lifecycleBlock}>
              <Button
                title="Convert to Sale"
                icon={ShoppingCart}
                onPress={() =>
                  router.push({ pathname: '/proformas/[id]/convert', params: { id } } as Href)
                }
                disabled={!canConvert}
                accessibilityHint="Opens the conversion editor"
              />
              <Button
                title="Edit Quotation"
                variant="outline"
                icon={Pencil}
                onPress={() =>
                  router.push({ pathname: '/proformas/[id]/edit', params: { id } } as Href)
                }
                disabled={!canEdit || voiding}
              />
              <Button
                title={voiding ? 'Voiding…' : 'Void Quotation'}
                variant="destructive"
                icon={Ban}
                onPress={() => void handleVoid()}
                disabled={!canVoid || voiding}
                accessibilityHint="Marks the quotation void"
              />
            </View>
          ) : proforma?.status === 'converted' ? (
            <View style={styles.lifecycleBlock}>
              <View style={styles.convertedBanner}>
                <ShoppingCart size={ICON_SIZE.sm} color={SURFACE_CARD} />
                <Text style={styles.convertedBannerText}>Converted to Sale</Text>
              </View>
              {convertedSale != null ? (
                <Button
                  title={`Sale ${convertedSale.bill_number}`}
                  variant="outline"
                  icon={FileText}
                  onPress={() =>
                    router.push({
                      pathname: '/sales/[id]',
                      params: { id: convertedSale.id },
                    } as Href)
                  }
                  accessibilityHint="Opens the sale this quotation became"
                />
              ) : null}
            </View>
          ) : (
            <View style={styles.voidedBanner}>
              <Ban size={ICON_SIZE.sm} color={DANGER} />
              <Text style={styles.voidedBannerText}>Voided Quotation</Text>
            </View>
          )}
        </View>

        {/* The lifecycle action errors (the void RPC's deterministic
            domain errors — surfaced, never swallowed). */}
        {actionError != null ? (
          <View style={styles.errorBanner}>
            <Text accessibilityRole="alert" style={styles.errorBannerText}>
              {actionError}
            </Text>
          </View>
        ) : null}

        {/* The recorded-lines card — the compact view's honest COUNTS (the
            per-line device rows live on the quotation PDF and in the
            editable representation, never on this view). */}
        <View style={styles.card}>
          <SectionHeading
            title="Quoted Items"
            description={
              counts != null
                ? `${counts.items} quoted item${counts.items === 1 ? '' : 's'}${
                    counts.trade_ins > 0
                      ? ` · ${counts.trade_ins} proposed trade-in${counts.trade_ins === 1 ? '' : 's'}`
                      : ''
                  }`
                : undefined
            }
          />
          {unresolved ? (
            <Skeleton width="60%" height={16} />
          ) : (
            <Text style={styles.emptyNote}>
              The quotation PDF carries the recorded lines. Open the document below to view them.
            </Text>
          )}
        </View>

        {/* The document card — the version presence + the clearly-disabled
            next-batch document actions (the invoice-artifact pipeline —
            preview/share — is a later batch; honest indications, never fake
            buttons). */}
        <View style={styles.card}>
          <SectionHeading
            title="Document"
            description={
              document != null
                ? `Quotation PDF available (version ${document.version})`
                : unresolved
                  ? ''
                  : 'The quotation PDF is not currently renderable.'
            }
          />
          <DocumentActionsSection
            invoiceId={id}
            invoiceType="proforma"
            version={document?.version}
            renderable={document != null}
            noun="Quotation"
            billNumber={proforma?.bill_number ?? null}
          />
        </View>
      </ScrollView>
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
  card: {
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    padding: SPACE.lg,
    gap: SPACE.md,
  },
  summaryHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  summaryHeadText: {
    flexShrink: 1,
    gap: 2,
  },
  billNumber: {
    fontSize: FONT.bodyLarge,
    fontWeight: '700',
    color: TEXT_PRIMARY,
    fontVariant: ['tabular-nums'],
  },
  partyLine: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  dateLine: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  totalsBlock: {
    borderTopWidth: 1,
    borderTopColor: BORDER,
    paddingTop: SPACE.md,
    gap: SPACE.sm,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  detailLabel: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  detailValue: {
    alignItems: 'flex-end',
  },
  errorBanner: {
    borderWidth: 1,
    borderColor: DANGER,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  errorBannerText: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  lifecyclePending: {
    gap: SPACE.sm,
  },
  lifecycleBlock: {
    gap: SPACE.sm,
  },
  convertedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    backgroundColor: SUCCESS,
    borderRadius: RADIUS.sm,
    minHeight: 44,
  },
  convertedBannerText: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: SURFACE_CARD,
  },
  voidedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    borderWidth: 1,
    borderColor: DANGER,
    backgroundColor: SURFACE_CARD,
    borderRadius: RADIUS.sm,
    minHeight: 44,
  },
  voidedBannerText: {
    fontSize: FONT.body,
    fontWeight: '700',
    color: DANGER,
  },
  emptyNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  errorBlock: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.sm,
    padding: SPACE.xl,
  },
  errorTitle: {
    fontSize: FONT.bodyLarge,
    fontWeight: '600',
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  errorNote: {
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
})
