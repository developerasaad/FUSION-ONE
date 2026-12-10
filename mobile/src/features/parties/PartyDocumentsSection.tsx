// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PartyDocumentsSection — the party detail's Documents surface (the mobile
 * mirror of the web PartyDetailPage's third tab, PartyDocumentsTab): the
 * party's REAL document records (active + archived, newest first) with
 * their metadata — original filename, file type, human-readable size,
 * added date, lifecycle status — and the Add / Replace / Archive actions.
 *
 *   - Add / Replace go through the ONE document-upload adapter
 *     (pick-file): the browser input on the Expo web target; on native the
 *     adapter honestly reports unavailability and the section renders its
 *     clearly-labeled next-batch note instead of a fake picker (the native
 *     document-picker module is a later batch).
 *   - Replace exists ONLY here (the party's Documents surface) — nowhere
 *     else in the application; the uploaded file becomes the active
 *     document and the superseded row archives (nothing is ever deleted).
 *   - Archive is the only disposition action — a confirmation, then the
 *     archive endpoint (the same eligibility as the web tab: active rows
 *     only).
 *   - Preview / Download are clearly-labeled next-batch rows (the native
 *     in-app document preview is a later batch) — honest indications, never
 *     fake buttons.
 *
 * Every operation goes through the authenticated backend routes
 * (features/party-documents/api.ts over the shared core contracts) — the
 * client never touches storage.
 */
import { useMemo, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Archive, FileImage, FileText, Plus, RefreshCw } from 'lucide-react-native'
import { useQueryClient } from '@tanstack/react-query'

import type { PartyDocument } from '@fusion-one/core'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, TOUCH_TARGET_MIN } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { EmptyState } from '@/ui/EmptyState'
import { LoadingIndicator } from '@/ui/LoadingIndicator'
import { StatusBadge } from '@/ui/StatusBadge'
import { withAlpha } from '@/ui/color'
import { confirmDialog } from '@/platform/confirm'
import { ApiError } from '@/platform/api/client'
import { invalidatePartyDocuments } from '@/features/invalidate'
import {
  archivePartyDocument,
  replacePartyDocument,
  uploadPartyDocument,
  usePartyDocuments,
} from '@/features/party-documents/api'
import { DOCUMENT_PICKER_AVAILABLE, pickDocumentFile } from '@/features/party-documents/pick-file'

const fmtSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const fmtDate = (iso: string): string => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

const typeLabel = (mime: string): string =>
  mime === 'application/pdf' ? 'PDF' : mime === 'image/jpeg' ? 'JPEG' : mime.replace('image/', '').toUpperCase()

/** The document-kind icon: a PDF icon for PDFs, an image icon for images. */
function TypeIcon({ mime }: { mime: string }) {
  return mime === 'application/pdf' ? (
    <FileText size={16} color={TEXT_DISABLED} />
  ) : (
    <FileImage size={16} color={TEXT_DISABLED} />
  )
}

export interface PartyDocumentsSectionProps {
  partyId: string
}

export function PartyDocumentsSection({ partyId }: PartyDocumentsSectionProps) {
  const queryClient = useQueryClient()
  const documentsQuery = usePartyDocuments(partyId)

  const [busyAction, setBusyAction] = useState<'upload' | 'replace' | 'archive' | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  /** The document pending archive confirmation. */
  const [archiveTarget, setArchiveTarget] = useState<PartyDocument | null>(null)

  const documents = useMemo(() => documentsQuery.data ?? [], [documentsQuery.data])
  const activeCount = useMemo(() => documents.filter((d) => d.status === 'active').length, [documents])
  const archivedCount = useMemo(() => documents.filter((d) => d.status === 'archived').length, [documents])

  const refresh = () => invalidatePartyDocuments(queryClient, partyId)
  const toMessage = (err: unknown, fallback: string) =>
    err instanceof ApiError ? err.message : err instanceof Error ? err.message : fallback

  // ── Upload (Add Document) — the ONE upload adapter behind the button. ──
  const handleAdd = async () => {
    if (busyAction != null) return
    const picked = await pickDocumentFile()
    if (picked == null) return
    setBusyAction('upload')
    setActionError(null)
    try {
      await uploadPartyDocument(partyId, picked.part)
      await refresh()
    } catch (err) {
      setActionError(toMessage(err, 'The document could not be uploaded.'))
    } finally {
      setBusyAction(null)
    }
  }

  // ── Replace (active documents only; exists ONLY on this surface). ────────
  const handleReplace = async (doc: PartyDocument) => {
    if (busyAction != null) return
    const picked = await pickDocumentFile()
    if (picked == null) return
    setBusyAction('replace')
    setActionError(null)
    try {
      await replacePartyDocument(partyId, doc.id, picked.part)
      await refresh()
    } catch (err) {
      setActionError(toMessage(err, 'The document could not be replaced.'))
    } finally {
      setBusyAction(null)
    }
  }

  // ── Archive (active documents only; nothing is ever deleted). ────────────
  const confirmArchive = () => {
    const target = archiveTarget
    if (!target || busyAction != null) return
    setArchiveTarget(null)
    void (async () => {
      setBusyAction('archive')
      setActionError(null)
      try {
        await archivePartyDocument(partyId, target.id)
        await refresh()
      } catch (err) {
        setActionError(toMessage(err, 'The document could not be archived.'))
      } finally {
        setBusyAction(null)
      }
    })()
  }

  const requestArchive = (doc: PartyDocument) => {
    if (busyAction != null) return
    void confirmDialog({
      title: 'Archive Document',
      message:
        `Archive ${doc.file_name}? The document is kept and stays available for preview and download, ` +
        'but it will no longer be the active document. Nothing is deleted.',
      confirmLabel: 'Archive',
      cancelLabel: 'Cancel',
    }).then((ok) => {
      if (ok) confirmArchive()
    })
  }

  const statusLine = documentsQuery.isLoading
    ? 'Loading documents…'
    : documentsQuery.isError
      ? 'Documents unavailable.'
      : documents.length === 0
        ? 'No documents yet.'
        : `${activeCount} active · ${archivedCount} archived`

  return (
    <View style={styles.section}>
      {/* The management entry point — the counts line + the ONE Add action
          where the platform can pick a file. */}
      <View style={styles.toolbarRow}>
        <Text accessibilityLiveRegion="polite" style={styles.statusLine}>
          {statusLine}
        </Text>
        {DOCUMENT_PICKER_AVAILABLE ? (
          <Button
            title="Add Document"
            variant="outline"
            icon={Plus}
            onPress={() => void handleAdd()}
            disabled={busyAction != null}
          />
        ) : null}
      </View>

      {/* The honest native seam — the document-picker module is a later
          batch; no fake picker (the archive + preview/download semantics
          of the loaded rows stay fully real). */}
      {!DOCUMENT_PICKER_AVAILABLE ? (
        <Text style={styles.seamNote}>
          Adding documents from the device arrives with a later batch — preview and archive of the
          existing ones work here.
        </Text>
      ) : null}

      {documentsQuery.isError ? (
        <View style={styles.errorBlock}>
          <Text style={styles.errorText}>Couldn&apos;t load documents.</Text>
          <Button
            title="Try again"
            variant="outline"
            onPress={() => void documentsQuery.refetch()}
          />
        </View>
      ) : null}

      {/* The in-flight action feedback line (plain action feedback text —
          the buttons' own disabled state already signal the busy action). */}
      {busyAction != null ? (
        <Text style={styles.busyLine}>
          {busyAction === 'upload'
            ? 'Uploading document…'
            : busyAction === 'replace'
              ? 'Replacing document…'
              : 'Archiving document…'}
        </Text>
      ) : null}

      {/* The reserved action-error line. */}
      {actionError != null ? (
        <Text accessibilityRole="alert" style={styles.actionError}>
          {actionError}
        </Text>
      ) : null}

      {documentsQuery.isLoading ? (
        <LoadingIndicator center label="Loading documents…" />
      ) : !documentsQuery.isError && documents.length === 0 ? (
        <View style={styles.emptyWrap}>
          <EmptyState
            icon={FileText}
            title="No documents added yet."
            description="Add an identity or declaration document for this party."
            action={
              DOCUMENT_PICKER_AVAILABLE ? (
                <Button
                  title="Add Document"
                  variant="outline"
                  icon={Plus}
                  onPress={() => void handleAdd()}
                  disabled={busyAction != null}
                />
              ) : undefined
            }
          />
        </View>
      ) : (
        <View style={styles.docList}>
          {documents.map((doc) => (
            <View
              key={doc.id}
              style={[styles.docCard, doc.status === 'archived' && styles.docCardArchived]}
            >
              <View style={styles.docMetaRow}>
                <TypeIcon mime={doc.mime_type} />
                <View style={styles.docTextBlock}>
                  <Text numberOfLines={1} style={styles.docName}>
                    {doc.file_name}
                  </Text>
                  <Text numberOfLines={1} style={styles.docSpec}>
                    {typeLabel(doc.mime_type)} · {fmtSize(doc.file_size)} · {fmtDate(doc.created_at)}
                  </Text>
                </View>
                <StatusBadge tone={doc.status === 'active' ? 'ok' : 'neutral'}>
                  {doc.status === 'active' ? 'Active' : 'Archived'}
                </StatusBadge>
              </View>

              {/* The two next-batch dispositions of the encrypted byte
                  streams — clearly-labeled rows (the native in-app
                  preview/download is a later batch; never fake buttons). */}
              <View style={styles.docNextBatchRow}>
                <NextBatchAction label="Preview document" />
                <NextBatchAction label="Download document" />
              </View>

              {/* The real disposition actions (active rows only — the same
                  eligibility as the web tab). */}
              {doc.status === 'active' ? (
                <View style={styles.docActionRow}>
                  {DOCUMENT_PICKER_AVAILABLE ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Replace ${doc.file_name}`}
                      accessibilityHint="The uploaded file becomes the active document; the current one archives"
                      disabled={busyAction != null}
                      onPress={() => void handleReplace(doc)}
                      style={({ pressed }) => [styles.docAction, pressed && styles.docActionPressed]}
                    >
                      <RefreshCw size={14} color={TEXT_PRIMARY} />
                      <Text style={styles.docActionLabel}>Replace</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Archive ${doc.file_name}`}
                    accessibilityHint="The document stays available for preview and download; nothing is deleted"
                    disabled={busyAction != null}
                    onPress={() => requestArchive(doc)}
                    style={({ pressed }) => [styles.docAction, pressed && styles.docActionPressed]}
                  >
                    <Archive size={14} color={TEXT_PRIMARY} />
                    <Text style={styles.docActionLabel}>Archive</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          ))}
        </View>
      )}
    </View>
  )
}

/** One clearly-labeled next-batch action — a real indication of future
 *  functionality, never a fake button: no press behavior, the muted
 *  "Next batch" badge beside the honest label. */
function NextBatchAction({ label }: { label: string }) {
  return (
    <View
      style={styles.nextBatchItem}
      accessibilityLabel={`${label} — arrives in the next implementation batch`}
    >
      <Text numberOfLines={1} style={styles.nextBatchLabel}>
        {label}
      </Text>
      <StatusBadge tone="neutral">Next batch</StatusBadge>
    </View>
  )
}

const styles = StyleSheet.create({
  section: {
    gap: SPACE.md,
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  statusLine: {
    flexShrink: 1,
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  seamNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  errorBlock: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE.md,
  },
  errorText: {
    flexShrink: 1,
    fontSize: FONT.body,
    color: DANGER,
  },
  busyLine: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
  actionError: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  emptyWrap: {
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    paddingVertical: SPACE.xl,
  },
  docList: {
    gap: SPACE.md,
  },
  docCard: {
    backgroundColor: SURFACE_CARD,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    padding: SPACE.md,
    gap: SPACE.sm,
  },
  docCardArchived: {
    opacity: 0.65,
  },
  docMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
  },
  docTextBlock: {
    flexShrink: 1,
    gap: 2,
  },
  docName: {
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  docSpec: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    fontVariant: ['tabular-nums'],
  },
  docNextBatchRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACE.md,
  },
  nextBatchItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    opacity: 0.6,
  },
  nextBatchLabel: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  docActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACE.md,
  },
  docAction: {
    minHeight: TOUCH_TARGET_MIN,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.sm,
    backgroundColor: SURFACE_BACKGROUND,
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACE.md,
  },
  docActionPressed: {
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.04),
  },
  docActionLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
  },
})
