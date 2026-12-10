// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * PartyFormSheet — the ONE create/edit party form of the mobile application
 * (the native counterpart of the web target's PartyFormModal, expressed as
 * the UI kit's ModalSheet): the web modal's exact field set and validation —
 *   Name    required;
 *   Phone   required, validated through the core's validatePhoneIN and
 *           settled into the canonical +91XXXXXXXXXX form on blur (the DB
 *           trigger canonicalizes too — belt and braces);
 *   Address optional (null when empty);
 * plus the server-side duplicate-phone invariant (the friendly
 * PARTY_PHONE_ALREADY_IN_USE error) surfaced inline next to the phone
 * field, cleared when the number is edited.
 *
 * The web modal's optional initial-document shortcut (Add Party) is wired
 * through the party-documents upload adapter where the platform can pick a
 * file (the Expo web target's browser input); on native the honest
 * next-batch note renders instead — never a fake picker. A failed upload is
 * SURFACED clearly (never silent, never a silent success) — but the party
 * itself is already created and MUST remain usable: the caller still
 * receives it, and the notice names where the document can be added later.
 *
 * The fields reset DURING RENDER whenever the sheet's target changes (the
 * web modal's render-phase reset contract — the first PAINTED frame always
 * shows the correct values).
 */
import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { FileText, X } from 'lucide-react-native'

import type { Party, PartyInput, PartySaveResponse } from '@fusion-one/core'
import { PARTIES_PATH, normalizePhoneIN, partyDetailPath, toParty, validatePhoneIN } from '@fusion-one/core'
import { ApiError, apiFetch } from '@/platform/api/client'
import { alertDialog } from '@/platform/confirm'
import { BORDER, DANGER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, SURFACE_CARD, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY, TOUCH_TARGET_MIN } from '@/theme/tokens'
import { Button } from '@/ui/Button'
import { Field } from '@/ui/Field'
import { ModalSheet } from '@/ui/ModalSheet'
import { invalidateParties, invalidatePartyDocuments } from '@/features/invalidate'
import { DOCUMENT_PICKER_AVAILABLE, pickDocumentFile, type PickedDocument } from '@/features/party-documents/pick-file'
import { uploadPartyDocument } from '@/features/party-documents/api'

export interface PartyFormSheetProps {
  visible: boolean
  onClose: () => void
  /** Receives the saved party (created or edited) on success. */
  onSuccess: (party: Party) => void
  /** The party being edited (null = create). */
  initialData?: Party | null
}

/** The messaging-identity invariant: a duplicate canonical party phone is
 *  rejected by the Go API with the friendly PARTY_PHONE_ALREADY_IN_USE
 *  error (the server surfaces the DB's canonical-phone uniqueness rule). */
function isPartyPhoneAlreadyInUse(err: unknown): boolean {
  if (err instanceof ApiError) {
    return (
      err.code === 'PARTY_PHONE_ALREADY_IN_USE' ||
      err.message.includes('already assigned to another party')
    )
  }
  return false
}

const PARTY_PHONE_IN_USE_MESSAGE = 'This phone number is already assigned to another party.'

export function PartyFormSheet({ visible, onClose, onSuccess, initialData }: PartyFormSheetProps) {
  const queryClient = useQueryClient()

  const [name, setName] = useState('')
  const [number, setNumber] = useState('')
  const [address, setAddress] = useState('')
  /** Optional initial document for a NEW party (uploaded through the
   *  existing party-document backend once the party exists). */
  const [documentFile, setDocumentFile] = useState<PickedDocument | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  /** The generic save-failure line (the reserved slot under the form). */
  const [saveError, setSaveError] = useState<string | null>(null)
  /** Server-side duplicate-phone error (DB invariant) — shown inline next to
   *  the phone field, cleared when the number is edited. */
  const [serverNumberError, setServerNumberError] = useState<string | null>(null)
  const [attempted, setAttempted] = useState(false)
  const [touched, setTouched] = useState<Set<'name' | 'number'>>(new Set())

  // Reset the fields DURING RENDER whenever the sheet's target changes
  // (open/close, or a different party) — the first PAINTED frame always
  // shows the correct values (the web modal's render-phase reset).
  const formTarget = visible ? (initialData ? `edit:${initialData.id}` : 'new') : 'closed'
  const [appliedTarget, setAppliedTarget] = useState(formTarget)
  if (formTarget !== appliedTarget) {
    setAppliedTarget(formTarget)
    setServerNumberError(null)
    setAttempted(false)
    setTouched(new Set())
    if (visible && initialData) {
      setName(initialData.name)
      setNumber(initialData.number ?? '')
      setAddress(initialData.address || '')
    } else {
      setName('')
      setNumber('')
      setAddress('')
    }
    setDocumentFile(null)
  }

  // ── Validation (per field; the DB trigger canonicalizes + enforces too) ──
  const nameError = name.trim() ? null : 'Name is required.'
  const numberError = validatePhoneIN(number)
  // The server-side duplicate-phone error takes precedence for display (the
  // DB invariant is authoritative); it clears as the number changes.
  const show = (field: 'name' | 'number', error: string | null) =>
    touched.has(field) || attempted ? error : null
  const displayedNumberError = serverNumberError ?? show('number', numberError)

  const touch = (field: 'name' | 'number') => () =>
    setTouched((prev) => new Set(prev).add(field))

  // Completion boundary for the phone: on blur a recognizable Indian mobile
  // form settles into its canonical +91XXXXXXXXXX form (typing is never
  // rewritten mid-keystroke).
  const handleNumberBlur = () => {
    touch('number')()
    const trimmed = number.trim()
    const canonical = trimmed ? normalizePhoneIN(trimmed) : null
    if (canonical) setNumber(canonical)
    else if (trimmed !== number) setNumber(trimmed)
  }

  const handleNumberChange = (value: string) => {
    setServerNumberError(null)
    setNumber(value)
  }

  const pickDocument = async () => {
    const picked = await pickDocumentFile()
    if (picked != null) setDocumentFile(picked)
  }

  const handleSave = async () => {
    // Validate the complete form: show every error inline — no toast.
    setAttempted(true)
    setSaveError(null)
    if (nameError || numberError) return

    const trimmedName = name.trim()
    const trimmedAddress = address.trim()
    // Persist the canonical +91XXXXXXXXXX form (the DB trigger
    // canonicalizes too — belt and braces).
    const canonicalNumber = normalizePhoneIN(number.trim()) ?? number.trim()
    // The trimmed address string travels ALWAYS — an empty string is the
    // explicit clear (the server's per-field semantics: '' → NULL on
    // update, NULL on create; null/absent would mean "unchanged" and a
    // blank field could never remove a stored address).
    const body: PartyInput = { name: trimmedName, number: canonicalNumber, address: trimmedAddress }

    // Duplicate-submission protection: the submitting state locks the save.
    if (isSubmitting) return
    setIsSubmitting(true)
    try {
      let saved: Party
      if (initialData) {
        const { party } = await apiFetch<PartySaveResponse>(partyDetailPath(initialData.id), {
          method: 'PUT',
          body,
        })
        saved = toParty(party)
      } else {
        const { party } = await apiFetch<PartySaveResponse>(PARTIES_PATH, {
          method: 'POST',
          body,
        })

        // Optional initial document: uploaded through the EXISTING
        // party-document backend once the party exists. A failed upload is
        // SURFACED clearly (never silent, never a silent success) — but the
        // party itself is already created and MUST remain usable: the caller
        // still receives it, and the document can be added later from the
        // party's Documents section.
        if (documentFile != null) {
          try {
            await uploadPartyDocument(party.id, documentFile.part)
            void invalidatePartyDocuments(queryClient, party.id)
          } catch (docErr) {
            const reason = docErr instanceof Error ? docErr.message : 'The document could not be uploaded.'
            alertDialog({
              title: 'Document Not Saved',
              message: `${reason} The party was created — add the document later from the party's Documents section.`,
            })
            await invalidateParties(queryClient)
            onSuccess(toParty(party))
            onClose()
            return
          }
        }
        saved = toParty(party)
      }

      await invalidateParties(queryClient)
      onSuccess(saved)
      onClose()
    } catch (err: unknown) {
      if (isPartyPhoneAlreadyInUse(err)) {
        // The server invariant rejected the phone — surface it clearly next
        // to the phone field (no raw backend error reaches the user).
        setServerNumberError(PARTY_PHONE_IN_USE_MESSAGE)
        return
      }
      setSaveError(err instanceof ApiError ? err.message : 'Failed to save the party.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <ModalSheet visible={visible} onClose={() => !isSubmitting && onClose()}>
      <Text accessibilityRole="header" style={styles.title}>
        {initialData ? 'Edit Party' : 'Add Party'}
      </Text>

      <View style={styles.body}>
        <Field
          label="Name"
          required
          placeholder="e.g. Acme Corp"
          value={name}
          onBlur={touch('name')}
          onChangeText={setName}
          error={show('name', nameError)}
        />
        <Field
          label="Phone Number"
          required
          hint="Indian mobile number"
          placeholder="98765 43210"
          value={number}
          onBlur={handleNumberBlur}
          onChangeText={handleNumberChange}
          error={displayedNumberError}
          keyboardType="phone-pad"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Field
          label="Address"
          placeholder="e.g. 123 Business Rd"
          value={address}
          onChangeText={setAddress}
        />

        {/* Optional initial document — the ONE creation-time document
            shortcut (Add Party). Administration lives on the party's
            Documents section. */}
        {!initialData ? (
          DOCUMENT_PICKER_AVAILABLE ? (
            <View>
              <Text style={styles.docLabel}>Document</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={documentFile != null ? `Selected document ${documentFile.name}, remove` : 'Select document'}
                accessibilityHint="JPG, PNG, WebP or PDF — optional"
                onPress={() => (documentFile != null ? setDocumentFile(null) : void pickDocument())}
                style={({ pressed }) => [styles.docRow, pressed && styles.docRowPressed]}
              >
                <FileText size={16} color={documentFile != null ? TEXT_PRIMARY : TEXT_DISABLED} />
                {documentFile != null ? (
                  <>
                    <Text numberOfLines={1} style={styles.docName}>
                      {documentFile.name}
                    </Text>
                    <X size={16} color={TEXT_DISABLED} />
                  </>
                ) : (
                  <Text style={styles.docPlaceholder}>Select Document</Text>
                )}
              </Pressable>
              <View style={styles.docHintRow}>
                <Text style={styles.docHint}>JPG, PNG, WebP or PDF · Optional</Text>
              </View>
            </View>
          ) : (
            // The honest native seam — the document-picker module is a
            // later batch; no fake picker.
            <Text style={styles.seamNote}>
              Adding a document from the device arrives with a later batch — the party can be
              saved without one.
            </Text>
          )
        ) : null}

        {/* The reserved save-error line — never a layout shift. */}
        <View style={styles.errorRow}>
          {saveError != null ? (
            <Text accessibilityRole="alert" style={styles.saveError}>
              {saveError}
            </Text>
          ) : null}
        </View>

        <View style={styles.actions}>
          <Button title="Cancel" variant="outline" onPress={onClose} disabled={isSubmitting} fullWidth />
          <Button title="Save Party" onPress={() => void handleSave()} loading={isSubmitting} fullWidth />
        </View>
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
  body: {
    gap: SPACE.xs,
  },
  docLabel: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_SECONDARY,
    marginBottom: SPACE.xs,
  },
  docRow: {
    minHeight: TOUCH_TARGET_MIN,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACE.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_CARD,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.md,
  },
  docRowPressed: {
    backgroundColor: SURFACE_BACKGROUND,
  },
  docName: {
    flex: 1,
    fontSize: FONT.body,
    color: TEXT_PRIMARY,
  },
  docPlaceholder: {
    flex: 1,
    fontSize: FONT.body,
    color: TEXT_SECONDARY,
  },
  docHintRow: {
    minHeight: FONT.caption + SPACE.sm,
    justifyContent: 'center',
  },
  docHint: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  seamNote: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
  },
  errorRow: {
    minHeight: FONT.caption + SPACE.sm,
    justifyContent: 'center',
  },
  saveError: {
    fontSize: FONT.caption,
    color: DANGER,
    textAlign: 'center',
  },
  actions: {
    flexDirection: 'row',
    gap: SPACE.md,
    paddingTop: SPACE.xs,
  },
})
