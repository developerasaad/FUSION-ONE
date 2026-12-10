// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * /proformas/[id]/edit — the Edit Quotation editor (a hidden pushed route
 * of the application group; full-bleed surface — the shell-visibility
 * contract in components/shell.ts). The behavioral reference is the web
 * target's EditProformaPage: only an ACTIVE quotation is editable; saving
 * is ONE transactional RPC (update_proforma) that replaces the quoted lines
 * and proposed trade-ins wholesale and recomputes totals server-side — the
 * bill number and the FY counter are preserved (a revision, not a new
 * document). The route owns the edit-view read (the editor's separate
 * cache key, so it never serves a stale detail payload), the non-active
 * guard and the create-mutation/navigation contracts; the composition
 * lives in features/proformas/editor/ProformaEditor.
 */
import { useMemo, useState } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { StyleSheet, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import { SURFACE_BACKGROUND, SPACE } from '@/theme/tokens'
import { ScreenHeader } from '@/components/ScreenHeader'
import { Button } from '@/ui/Button'
import { EmptyState } from '@/ui/EmptyState'
import { ApiError } from '@/platform/api/client'
import { invalidateProformas } from '@/features/invalidate'
import {
  ProformaEditor,
  type ProformaEditorInitial,
  type ProformaEditorSubmit,
} from '@/features/proformas/editor/ProformaEditor'
import { useProformaEditView } from '@/features/proformas/api'
import { updateProforma } from '@/features/proformas/mutations'

/** Map the cached edit view to the editor's seed (the web page's toDrafts:
 *  inventory-backed lines load their quoted price; legacy free-text lines
 *  load UNMAPPED — the editor requires an explicit device selection before
 *  saving). */
function toInitial(view: {
  proforma:
    | {
        party_id: string
        date: string
        discount: number
        parties?: { name: string | null } | null
      }
    | null
    | undefined
  items: Array<{
    id: string
    inventory_item_id: string | null
    rate: number
    description?: string | null
    inventory_items?: {
      brand: string | null
      model: string | null
      imei: string | null
      ram_rom: string | null
      color: string | null
      base_selling_price: number | null
    } | null
  }>
  tradeIns: Array<{ id: string; description: string; qty: number | null; rate: number }>
}): ProformaEditorInitial | null {
  const proforma = view.proforma
  if (proforma == null) return null
  return {
    partyId: proforma.party_id,
    partyName: proforma.parties?.name ?? null,
    date: proforma.date,
    discount: String(proforma.discount ?? 0),
    items: view.items.map((item) => ({
      key: item.id,
      inventory_item_id: item.inventory_item_id ?? null,
      brand: item.inventory_items?.brand ?? '',
      model: item.inventory_items?.model ?? '',
      imei: item.inventory_items?.imei ?? '',
      ram_rom: item.inventory_items?.ram_rom ?? '',
      color: item.inventory_items?.color ?? '',
      base_selling_price: item.inventory_items
        ? String(item.inventory_items.base_selling_price ?? '')
        : '',
      rate: String(item.rate ?? ''),
      legacyDescription: item.inventory_item_id ? undefined : item.description ?? undefined,
    })),
    tradeIns: view.tradeIns.map((ti) => ({
      key: ti.id,
      description: ti.description,
      qty: ti.qty === null ? '' : String(ti.qty),
      rate: String(ti.rate ?? ''),
    })),
  }
}

export default function EditProformaRoute() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const params = useLocalSearchParams<{ id: string }>()
  const id = typeof params.id === 'string' ? params.id : ''

  const viewQuery = useProformaEditView(id)
  const view = viewQuery.data
  const proforma = view?.proforma ?? null

  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // The editor's seed — applied by a FRESH REMOUNT when the editable
  // representation lands (a later refetch of the same id never remounts —
  // in-progress edits are never clobbered).
  const initial = useMemo(() => (view != null ? toInitial(view) : null), [view])
  const editorKey = initial != null ? `loaded-${id}` : `pending-${id}`

  // Guards: only an ACTIVE quotation can be edited (the server re-validates
  // authoritatively on every write; the client renders the honest state).
  const notEditable = viewQuery.isSuccess && proforma != null && proforma.status !== 'active'

  const handleSubmit = async (value: ProformaEditorSubmit) => {
    if (isSaving || proforma == null) return
    setIsSaving(true)
    setSaveError(null)
    try {
      await updateProforma({
        proformaId: id,
        partyId: value.partyId,
        date: value.date,
        discount: value.discount,
        items: value.items,
        tradeIns: value.tradeIns,
      })
      await invalidateProformas(queryClient, id)
      // Successful save replaces the editor with the resulting quotation.
      router.replace({ pathname: '/proformas/[id]', params: { id } } as Href)
    } catch (err: unknown) {
      setSaveError(err instanceof ApiError ? err.message : 'Failed to update the quotation.')
      setIsSaving(false)
    }
  }

  if (viewQuery.isError) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Edit Quotation" fallbackHref={`/proformas/${id}`} />
        <View style={styles.gateBlock}>
          <EmptyState
            title="The quotation could not be loaded."
            description="Please try again."
            action={<Button title="Retry" variant="outline" onPress={() => void viewQuery.refetch()} />}
          />
        </View>
      </View>
    )
  }

  if (notEditable) {
    return (
      <View style={styles.screen}>
        <ScreenHeader title="Edit Quotation" fallbackHref={`/proformas/${id}`} />
        <View style={styles.gateBlock}>
          <EmptyState
            title="This quotation is no longer editable."
            description={`The quotation is ${proforma?.status} — only an active quotation can be edited.`}
            action={
              <Button
                title="Back to quotation"
                variant="outline"
                onPress={() => router.replace({ pathname: '/proformas/[id]', params: { id } } as Href)}
              />
            }
          />
        </View>
      </View>
    )
  }

  return (
    <ProformaEditor
      key={editorKey}
      mode="edit"
      headerTitle={proforma != null ? `Edit ${proforma.bill_number}` : 'Edit Quotation'}
      fallbackHref={`/proformas/${id}`}
      initial={initial ?? undefined}
      isSaving={isSaving}
      submitError={saveError}
      submitLabel="Save Changes"
      onSubmit={(value) => void handleSubmit(value)}
    />
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  gateBlock: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: SPACE.lg,
  },
})
