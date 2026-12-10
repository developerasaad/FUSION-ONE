// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * /proformas/new — the New Quotation editor (a hidden pushed route of the
 * application group; full-bleed surface — the shell-visibility contract in
 * components/shell.ts). The behavioral reference is the web target's
 * NewProformaPage: quotations quote REAL in-stock devices at quoted prices
 * with PROPOSED free-text trade-ins; creating one never touches inventory,
 * payments or accounting. The editor composition lives in
 * features/proformas/editor/ProformaEditor; this route owns the create
 * mutation (ONE transactional RPC — the backend resolves the single open
 * year and computes every total server-side) and the post-save navigation
 * contract: the successful save replaces the editor entry with the
 * resulting quotation — Back from the detail returns to where the editor
 * was entered from, never to the completed editor.
 */
import { useState } from 'react'
import { useRouter } from 'expo-router'
import type { Href } from 'expo-router'
import { useQueryClient } from '@tanstack/react-query'

import { ApiError } from '@/platform/api/client'
import { invalidateProformas } from '@/features/invalidate'
import { ProformaEditor, type ProformaEditorSubmit } from '@/features/proformas/editor/ProformaEditor'
import { createProforma } from '@/features/proformas/mutations'

export default function NewProformaRoute() {
  const router = useRouter()
  const queryClient = useQueryClient()

  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const handleSubmit = async (value: ProformaEditorSubmit) => {
    if (isSaving) return
    setIsSaving(true)
    setSaveError(null)
    try {
      // One transactional RPC: counter + quotation + quoted items +
      // proposed trade-ins (totals computed server-side). The backend
      // resolves the open year (no financial_year_id in the payload).
      const { proformaId } = await createProforma({
        partyId: value.partyId,
        date: value.date,
        discount: value.discount,
        items: value.items,
        tradeIns: value.tradeIns,
      })

      await invalidateProformas(queryClient)

      // Successful save replaces the editor with the resulting quotation.
      router.replace({ pathname: '/proformas/[id]', params: { id: proformaId } } as Href)
    } catch (err: unknown) {
      setSaveError(err instanceof ApiError ? err.message : 'Failed to create the quotation.')
      setIsSaving(false)
    }
  }

  return (
    <ProformaEditor
      mode="create"
      headerTitle="New Quotation"
      fallbackHref="/proformas"
      isSaving={isSaving}
      submitError={saveError}
      submitLabel="Save Quotation"
      onSubmit={(value) => void handleSubmit(value)}
    />
  )
}
