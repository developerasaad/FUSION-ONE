// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * BusinessProfileEditDialog — the full business/store profile edit form,
 * presented as a focused dialog (the Settings page renders a summary card
 * and opens this for editing).
 *
 * This is the existing Settings ProfilePanel form, relocated unchanged in
 * behavior: the same validation, the same store-asset upload (logo +
 * signature → immutable R2 keys), the same PATCH /api/store save, the same
 * shared-store-query cache update + invalidation. Only the wrapping
 * presentation changed (form-inside-a-dialog instead of a permanent page
 * section).
 */
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { apiFetch, apiUpload } from '@/platform/api/client'
import { useSession } from '@/components/providers/SessionProvider'
import { useStore } from '@/features/settings/api'
import { useToast } from '@/components/ui/Toast'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { invalidateStore } from '@/features/invalidate'
import {
  STORE_ASSETS_PATH,
  STORE_PATH,
  normalizeGstin,
  softNormalizePhone,
  validateEmail,
  validateGstin,
  type StoreAssetUploadResponse,
  type StoreResponse,
  type StoreUpdateBody,
} from '@fusion-one/core'
import { useFieldErrors, focusFirstInvalid } from '@/features/validation/use-field-errors'
import { Field } from '@/components/ui/form'
import { Upload, Save, Lock } from 'lucide-react'
import { cn } from '@/components/ui/utils'
import { Skeleton, useSkeletonDelay } from '@/components/ui/Skeleton'

export interface BusinessProfileEditDialogProps {
  isOpen: boolean
  onClose: () => void
}

export function BusinessProfileEditDialog({ isOpen, onClose }: BusinessProfileEditDialogProps) {
  const { user, isOwner } = useSession()
  const { success, error } = useToast()
  const queryClient = useQueryClient()
  const fieldErrors = useFieldErrors<'email' | 'gstin'>()
  // Shared cached store query — seeded from cached data so the first
  // painted frame already holds the real values (no empty-form flash).
  const storeQuery = useStore()
  const profilePending = storeQuery.isLoading
  const shimmering = useSkeletonDelay(profilePending)

  const [isSaving, setIsSaving] = useState(false)
  const [storeData, setStoreData] = useState<any>(() => storeQuery.data ?? null)
  const [formData, setFormData] = useState(() => {
    const data = storeQuery.data as Record<string, any> | null
    return {
      name: data?.name || '',
      address: data?.address || '',
      phone: data?.phone || '',
      email: data?.email || '',
      website: data?.website || '',
      gstin: data?.gstin || '',
    }
  })
  const [logoFile, setLogoFile] = useState<File | null>(null)
  const [currentLogoUrl, setCurrentLogoUrl] = useState<string | null>(() => (storeQuery.data as Record<string, any> | null)?.logo_url ?? null)
  const [logoObjectUrl, setLogoObjectUrl] = useState<string | null>(null)
  const [signatureFile, setSignatureFile] = useState<File | null>(null)
  const [currentSignatureUrl, setCurrentSignatureUrl] = useState<string | null>(() => (storeQuery.data as Record<string, any> | null)?.signature_url ?? null)
  const [signatureObjectUrl, setSignatureObjectUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!logoFile) { setLogoObjectUrl(null); return }
    const url = URL.createObjectURL(logoFile); setLogoObjectUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [logoFile])

  useEffect(() => {
    if (!signatureFile) { setSignatureObjectUrl(null); return }
    const url = URL.createObjectURL(signatureFile); setSignatureObjectUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [signatureFile])

  // Fill the form when the store row arrives AFTER mount (genuine first
  // load — the cached case was already handled by the initializers above).
  useEffect(() => {
    const data = storeQuery.data as Record<string, any> | null
    if (!data) return
    setStoreData(data)
    setFormData({ name: data.name || '', address: data.address || '', phone: data.phone || '', email: data.email || '', website: data.website || '', gstin: data.gstin || '' })
    setCurrentLogoUrl(data.logo_url || null)
    setCurrentSignatureUrl(data.signature_url || null)
  }, [storeQuery.data])

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setFormData(prev => ({ ...prev, [e.target.name]: e.target.value }))
  }

  const handleSave = async () => {
    if (!user || !storeData || !isOwner) return
    const next = {
      name: formData.name.trim(),
      address: formData.address.trim(),
      phone: softNormalizePhone(formData.phone),
      email: formData.email.trim(),
      website: formData.website.trim(),
      gstin: normalizeGstin(formData.gstin),
    }
    const gstinError = validateGstin(next.gstin)
    const emailError = validateEmail(next.email)
    fieldErrors.beginSubmit()
    if (gstinError || emailError) { focusFirstInvalid(); return }

    setIsSaving(true)
    try {
      // Store-asset uploads first (POST /api/store/assets, multipart with
      // the asset kind). The backend returns the immutable object KEY plus
      // the resolved public URL — the patch persists the KEY; the browser-
      // facing URL is derived from it by the server on read. An upload
      // failure is fatal for the save.
      let logoKey: string | null = null
      let logoUrl = currentLogoUrl
      if (logoFile) {
        try {
          const asset = await apiUpload<StoreAssetUploadResponse>(STORE_ASSETS_PATH, logoFile, { fields: { kind: 'logo' } })
          logoKey = asset.key
          logoUrl = asset.url
        } catch (err) {
          console.error(err)
          throw new Error('Logo upload failed.')
        }
      }

      let signatureKey: string | null = null
      let signatureUrl = currentSignatureUrl
      if (signatureFile) {
        try {
          const asset = await apiUpload<StoreAssetUploadResponse>(STORE_ASSETS_PATH, signatureFile, { fields: { kind: 'signature' } })
          signatureKey = asset.key
          signatureUrl = asset.url
        } catch (err) {
          console.error(err)
          throw new Error('Signature upload failed.')
        }
      }

      const updateBody: StoreUpdateBody = {
        name: next.name,
        address: next.address || null,
        phone: next.phone,
        email: next.email || null,
        website: next.website || null,
        gstin: next.gstin || null,
        ...(logoKey ? { logo_key: logoKey } : {}),
        ...(signatureKey ? { signature_key: signatureKey } : {}),
      }
      const { store: savedStore } = await apiFetch<StoreResponse>(STORE_PATH, {
        method: 'PUT',
        body: updateBody,
      })

      const nextStoreData = { ...storeData, ...next, logo_url: savedStore.logo_url ?? logoUrl, signature_url: savedStore.signature_url ?? signatureUrl, ...savedStore }
      queryClient.setQueryData(['store', 'current'], nextStoreData)
      await invalidateStore()
      setStoreData(nextStoreData)
      setCurrentLogoUrl(logoUrl); setLogoFile(null)
      setCurrentSignatureUrl(signatureUrl); setSignatureFile(null)
      success('Saved', 'Business profile updated')
      onClose()
    } catch (err: any) { error('Error', err.message) } finally { setIsSaving(false) }
  }

  const logoPreviewUrl = logoObjectUrl ?? currentLogoUrl
  const signaturePreviewUrl = signatureObjectUrl ?? currentSignatureUrl

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Edit business profile"
      className="max-w-2xl"
      bodyClassName="flex flex-col overflow-hidden"
      footer={
        <>
          <Button variant="outline" size="sm" className="text-xs" onClick={onClose} disabled={isSaving}>
            Cancel
          </Button>
          {isOwner && (
            <Button size="sm" onClick={handleSave} isLoading={isSaving} disabled={profilePending || !formData.name.trim() || !formData.phone.trim()} className="gap-1.5 text-xs bg-indigo-600 hover:bg-indigo-700">
              <Save className="h-3.5 w-3.5" /> Save changes
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4 px-1 py-1">
        {!isOwner && (
          <div className="flex items-center gap-2 rounded-lg bg-slate-50 border border-slate-200 px-4 py-2.5 text-[11px] text-slate-500">
            <Lock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            Read-only — only the owner can change store details.
          </div>
        )}

        <div className={cn('space-y-4', shimmering && 'skeleton-shimmer')} aria-busy={profilePending || undefined}>
          <div className="flex flex-col sm:flex-row gap-5 items-start">
            <div className="flex gap-4 shrink-0">
              {/* Logo */}
              <div className="space-y-2">
                <div className="relative w-24 h-24 rounded-xl border-2 border-dashed border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center cursor-pointer hover:bg-slate-100 transition-colors">
                  {profilePending ? (
                    <Skeleton className="absolute inset-2 rounded-lg" />
                  ) : logoPreviewUrl
                    ? <img src={logoPreviewUrl} alt="Logo" className="absolute inset-0 w-full h-full object-contain p-2" referrerPolicy="no-referrer" />
                    : <div className="flex flex-col items-center text-slate-400"><Upload className="h-5 w-5 mb-1" /><span className="text-[9px] uppercase font-bold tracking-wider">Logo</span></div>}
                  <input type="file" accept="image/*" onChange={e => setLogoFile(e.target.files?.[0] || null)} disabled={!isOwner || profilePending} className="absolute inset-0 opacity-0 cursor-pointer disabled:cursor-not-allowed" />
                </div>
                {logoFile && <button onClick={() => setLogoFile(null)} className="text-[11px] text-rose-500 font-medium w-full text-center hover:underline">Clear</button>}
              </div>
              {/* Signature */}
              <div className="space-y-2">
                <div className="relative w-24 h-24 rounded-xl border-2 border-dashed border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center cursor-pointer hover:bg-slate-100 transition-colors">
                  {profilePending ? (
                    <Skeleton className="absolute inset-2 rounded-lg" />
                  ) : signaturePreviewUrl
                    ? <img src={signaturePreviewUrl} alt="Signature" className="absolute inset-0 w-full h-full object-contain p-2" referrerPolicy="no-referrer" />
                    : <div className="flex flex-col items-center text-slate-400"><Upload className="h-5 w-5 mb-1" /><span className="text-[9px] uppercase font-bold tracking-wider">Signature</span></div>}
                  <input type="file" accept="image/*" onChange={e => setSignatureFile(e.target.files?.[0] || null)} disabled={!isOwner || profilePending} className="absolute inset-0 opacity-0 cursor-pointer disabled:cursor-not-allowed" />
                </div>
                {signatureFile && <button onClick={() => setSignatureFile(null)} className="text-[11px] text-rose-500 font-medium w-full text-center hover:underline">Clear</button>}
              </div>
            </div>
            <div className="flex-1 w-full space-y-3">
              <Field label="Store Name" required htmlFor="name">
                <Input id="name" name="name" value={formData.name} onChange={handleChange} disabled={!isOwner || profilePending} placeholder="e.g. Mobile World" className="text-xs disabled:bg-slate-50" />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Phone" required htmlFor="phone" hint="Indian mobile or landline">
                  <Input id="phone" name="phone" value={formData.phone} onChange={handleChange} disabled={!isOwner || profilePending} placeholder="98765 43210" className="text-xs disabled:bg-slate-50" />
                </Field>
                <Field label="Email" htmlFor="email" error={fieldErrors.show('email', validateEmail(formData.email.trim()))}>
                  <Input id="email" name="email" type="email" value={formData.email} onBlur={() => fieldErrors.touch('email')} onChange={handleChange} disabled={!isOwner || profilePending} placeholder="hello@example.com" className="text-xs disabled:bg-slate-50" />
                </Field>
              </div>
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor="address" className="text-xs font-medium text-slate-600">Address</label>
            <textarea id="address" name="address" rows={2} value={formData.address} onChange={handleChange} disabled={!isOwner || profilePending} placeholder="Street, city, state, zip…"
              className="w-full border border-slate-200 rounded-lg bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent resize-none disabled:bg-slate-50 disabled:text-slate-500" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="GSTIN" htmlFor="gstin" error={fieldErrors.show('gstin', validateGstin(normalizeGstin(formData.gstin)))}>
              <Input id="gstin" name="gstin" value={formData.gstin} onBlur={() => fieldErrors.touch('gstin')} onChange={handleChange} disabled={!isOwner || profilePending} placeholder="Optional" className="text-xs uppercase disabled:bg-slate-50" />
            </Field>
            <Field label="Website" htmlFor="website">
              <Input id="website" name="website" value={formData.website} onChange={handleChange} disabled={!isOwner || profilePending} placeholder="www.example.com" className="text-xs disabled:bg-slate-50" />
            </Field>
          </div>
        </div>
      </div>
    </Modal>
  )
}
