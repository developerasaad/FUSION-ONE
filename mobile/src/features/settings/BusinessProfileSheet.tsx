// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * BusinessProfileSheet — the full business/store profile edit form of the
 * mobile application (the mobile counterpart of the web target's
 * BusinessProfileEditDialog, presented as a bottom sheet): the same
 * validation (the core field validators + normalizers), the same store-
 * asset upload (logo + signature → POST /api/store/assets multipart with
 * the asset kind → the immutable R2 key the patch persists), the same
 * PUT /api/store save and the same shared-store-query cache repair.
 *
 * The image pickers ride the platform pick-file adapter: working pickers on
 * the Expo web verification target; the honest next-batch note on native
 * (DOCUMENT_PICKER_AVAILABLE === false there — no new dependency may join
 * this batch, so no fake pickers render).
 */
import { useEffect, useState } from 'react'
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'

import { apiFetch, apiUpload } from '@/platform/api/client'
import { useSession } from '@/platform/session'
import { alertDialog } from '@/platform/confirm'
import { useStore } from '@/features/store/use-store'
import { invalidateStore } from '@/features/invalidate'
import { Button, Field, ModalSheet, Skeleton } from '@/ui'
import { BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, TEXT_DISABLED, TEXT_PRIMARY, TEXT_SECONDARY } from '@/theme/tokens'
import {
  STORE_ASSETS_PATH,
  STORE_CURRENT_KEY,
  STORE_PATH,
  normalizeGstin,
  softNormalizePhone,
  validateEmail,
  validateGstin,
  type Store,
  type StoreAssetKind,
  type StoreAssetUploadResponse,
  type StoreResponse,
  type StoreUpdateBody,
} from '@fusion-one/core'
import { DOCUMENT_PICKER_AVAILABLE, pickDocumentFile, type PickedDocument } from '@/features/party-documents/pick-file'

export interface BusinessProfileSheetProps {
  visible: boolean
  onClose: () => void
}

interface DraftState {
  name: string
  address: string
  phone: string
  email: string
  website: string
  gstin: string
}

function draftFromStore(store: Store | null | undefined): DraftState {
  return {
    name: store?.name ?? '',
    address: store?.address ?? '',
    phone: store?.phone ?? '',
    email: store?.email ?? '',
    website: store?.website ?? '',
    gstin: store?.gstin ?? '',
  }
}

export function BusinessProfileSheet({ visible, onClose }: BusinessProfileSheetProps) {
  const { isOwner } = useSession()
  const queryClient = useQueryClient()
  const { store, isLoading } = useStore()

  const [draft, setDraft] = useState<DraftState>(() => draftFromStore(store))
  const [touched, setTouched] = useState<{ email: boolean; gstin: boolean }>({
    email: false,
    gstin: false,
  })
  const [logoPick, setLogoPick] = useState<PickedDocument | null>(null)
  const [signaturePick, setSignaturePick] = useState<PickedDocument | null>(null)
  const [saving, setSaving] = useState(false)
  const [pickError, setPickError] = useState<string | null>(null)

  // Fill the form when the store row arrives AFTER mount (the genuine first
  // load; the seeded state already handled the cached case).
  useEffect(() => {
    setDraft(draftFromStore(store))
  }, [store])

  const set = (key: keyof DraftState) => (text: string) =>
    setDraft((prev) => ({ ...prev, [key]: text }))

  const pickAsset = async (kind: StoreAssetKind) => {
    setPickError(null)
    const picked = await pickDocumentFile('image/*')
    if (picked == null) return
    if (kind === 'logo') setLogoPick(picked)
    else setSignaturePick(picked)
  }

  const save = async () => {
    if (saving || !isOwner) return
    const next = {
      name: draft.name.trim(),
      address: draft.address.trim(),
      phone: softNormalizePhone(draft.phone),
      email: draft.email.trim(),
      website: draft.website.trim(),
      gstin: normalizeGstin(draft.gstin),
    }
    const gstinError = validateGstin(next.gstin)
    const emailError = validateEmail(next.email)
    if (gstinError != null || emailError != null) {
      setTouched({ email: true, gstin: true })
      return
    }
    setSaving(true)
    try {
      // Store-asset uploads first (POST /api/store/assets, multipart with
      // the asset kind). The backend returns the immutable object KEY plus
      // the resolved public URL — the patch persists the KEY. An upload
      // failure is fatal for the save.
      let logoKey: string | null = null
      let signatureKey: string | null = null
      if (logoPick != null) {
        const asset = await apiUpload<StoreAssetUploadResponse>(STORE_ASSETS_PATH, logoPick.part, {
          fields: { kind: 'logo' },
        })
        logoKey = asset.key
      }
      if (signaturePick != null) {
        const asset = await apiUpload<StoreAssetUploadResponse>(
          STORE_ASSETS_PATH,
          signaturePick.part,
          { fields: { kind: 'signature' } },
        )
        signatureKey = asset.key
      }

      const updateBody: StoreUpdateBody = {
        name: next.name,
        address: next.address || null,
        phone: next.phone,
        email: next.email || null,
        website: next.website || null,
        gstin: next.gstin || null,
        ...(logoKey != null ? { logo_key: logoKey } : {}),
        ...(signatureKey != null ? { signature_key: signatureKey } : {}),
      }
      const { store: savedStore } = await apiFetch<StoreResponse>(STORE_PATH, {
        method: 'PUT',
        body: updateBody,
      })

      // Cache repair: the shared store query settles immediately + the
      // semantic map runs for every other consumer.
      queryClient.setQueryData(STORE_CURRENT_KEY, savedStore)
      await invalidateStore(queryClient)
      setLogoPick(null)
      setSignaturePick(null)
      alertDialog({ title: 'Saved', message: 'Business profile updated' })
      onClose()
    } catch (cause) {
      alertDialog({
        title: 'Error',
        message: cause instanceof Error ? cause.message : 'Could not save the business profile.',
      })
    } finally {
      setSaving(false)
    }
  }

  const logoPreviewUri = logoPick != null ? assetPreviewUri(logoPick) : store?.logo_url ?? null
  const signaturePreviewUri =
    signaturePick != null ? assetPreviewUri(signaturePick) : store?.signature_url ?? null

  const canSave =
    isOwner && !isLoading && draft.name.trim().length > 0 && draft.phone.trim().length > 0

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        Edit business profile
      </Text>
      <Text style={styles.subtitle}>Used on all bills and PDFs.</Text>
      {!isOwner ? (
        <View style={styles.notice}>
          <Text style={styles.noticeText}>
            Read-only — only the owner can change store details.
          </Text>
        </View>
      ) : null}

      <ScrollView contentContainerStyle={styles.content} style={styles.scroll}>
        {/* Branding assets (logo + signature) via the platform picker. */}
        <View style={styles.assetRow}>
          <AssetPicker
            label="Logo"
            previewUri={logoPreviewUri}
            pending={isLoading}
            enabled={isOwner && DOCUMENT_PICKER_AVAILABLE}
            onPick={() => void pickAsset('logo')}
            onClear={() => setLogoPick(null)}
            pickedName={logoPick?.name ?? null}
            error={pickError}
          />
          <AssetPicker
            label="Signature"
            previewUri={signaturePreviewUri}
            pending={isLoading}
            enabled={isOwner && DOCUMENT_PICKER_AVAILABLE}
            onPick={() => void pickAsset('signature')}
            onClear={() => setSignaturePick(null)}
            pickedName={signaturePick?.name ?? null}
            error={null}
          />
        </View>

        <Field
          label="Store name"
          required
          value={draft.name}
          onChangeText={set('name')}
          editable={isOwner && !saving}
          hint={null}
        />
        <Field
          label="Phone"
          required
          value={draft.phone}
          onChangeText={set('phone')}
          keyboardType="phone-pad"
          editable={isOwner && !saving}
          hint="Indian mobile or landline"
        />
        <Field
          label="Email"
          value={draft.email}
          onChangeText={set('email')}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          editable={isOwner && !saving}
          error={
            touched.email && !saving
              ? validateEmail(draft.email.trim())
              : null
          }
          onBlur={() => setTouched((prev) => ({ ...prev, email: true }))}
        />
        <Field
          label="Address"
          value={draft.address}
          onChangeText={set('address')}
          editable={isOwner && !saving}
          hint="Street, city, state, zip…"
        />
        <Field
          label="GSTIN"
          value={draft.gstin}
          onChangeText={set('gstin')}
          autoCapitalize="characters"
          autoCorrect={false}
          editable={isOwner && !saving}
          error={
            touched.gstin && !saving
              ? validateGstin(normalizeGstin(draft.gstin))
              : null
          }
          onBlur={() => setTouched((prev) => ({ ...prev, gstin: true }))}
          hint="Optional"
        />
        <Field
          label="Website"
          value={draft.website}
          onChangeText={set('website')}
          autoCapitalize="none"
          autoCorrect={false}
          editable={isOwner && !saving}
          hint="www.example.com"
        />
      </ScrollView>

      <View style={styles.actions}>
        <Button title="Cancel" variant="outline" onPress={onClose} disabled={saving} />
        {isOwner ? (
          <Button title="Save changes" onPress={() => void save()} disabled={!canSave || saving} loading={saving} />
        ) : null}
      </View>
    </ModalSheet>
  )
}

/** The preview URI of a freshly picked asset (the browser object URL on
 *  the Expo web target; native has no picker this batch). */
function assetPreviewUri(picked: PickedDocument): string | null {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const file = picked.part as File | Blob
    if (file instanceof Blob) return URL.createObjectURL(file)
  }
  return null
}

/** One branding-asset picker tile (logo / signature). */
function AssetPicker({
  label,
  previewUri,
  pending,
  enabled,
  onPick,
  onClear,
  pickedName,
  error,
}: {
  label: string
  previewUri: string | null
  pending: boolean
  enabled: boolean
  onPick: () => void
  onClear: () => void
  pickedName: string | null
  error: string | null
}) {
  return (
    <View style={styles.assetBlock}>
      <View style={styles.assetTile}>
        {pending ? (
          <Skeleton width="100%" height={88} style={styles.assetSkeleton} />
        ) : previewUri != null ? (
          <Image source={{ uri: previewUri }} style={styles.assetImage} resizeMode="contain" />
        ) : (
          <Text style={styles.assetEmpty}>{label}</Text>
        )}
      </View>
      {pickedName != null ? (
        <PressableLabel label="Clear" onPress={onClear} />
      ) : enabled ? (
        <PressableLabel label={`Choose ${label.toLowerCase()}`} onPress={onPick} />
      ) : (
        <Text style={styles.assetNote}>
          {label} upload opens with the native picker batch.
        </Text>
      )}
      {error != null ? <Text style={styles.assetError}>{error}</Text> : null}
    </View>
  )
}

function PressableLabel({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Text accessibilityRole="button" onPress={onPress} style={styles.assetAction}>
      {label}
    </Text>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  subtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  notice: {
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_BACKGROUND,
    padding: SPACE.md,
  },
  noticeText: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  scroll: {
    maxHeight: 420,
  },
  content: {
    gap: SPACE.sm,
    paddingBottom: SPACE.sm,
  },
  assetRow: {
    flexDirection: 'row',
    gap: SPACE.md,
  },
  assetBlock: {
    flexBasis: '47%',
    flexGrow: 1,
    gap: SPACE.xs,
    alignItems: 'center',
  },
  assetTile: {
    width: '100%',
    height: 96,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: BORDER,
    borderRadius: RADIUS.md,
    backgroundColor: SURFACE_BACKGROUND,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  assetSkeleton: {
    borderRadius: RADIUS.md,
  },
  assetImage: {
    width: '100%',
    height: '100%',
  },
  assetEmpty: {
    fontSize: 10,
    fontWeight: '700',
    color: TEXT_DISABLED,
    textTransform: 'uppercase',
  },
  assetAction: {
    fontSize: FONT.caption,
    fontWeight: '600',
    color: TEXT_PRIMARY,
    paddingVertical: SPACE.xs,
  },
  assetNote: {
    fontSize: 10,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
  assetError: {
    fontSize: 10,
    color: TEXT_DISABLED,
    textAlign: 'center',
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: SPACE.sm,
    paddingBottom: SPACE.xs,
  },
})
