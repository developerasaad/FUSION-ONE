// Copyright (c) 2026 developerasaad
// All rights reserved.

import React, { useState } from 'react'
import { useNavigate } from 'react-router'
import { invalidateFinancialYears } from '@/features/invalidate'
import { apiFetch, apiUpload } from '@/platform/api/client'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/Card'
import { useToast } from '@/components/ui/Toast'
import { softNormalizePhone } from '@/features/validation/fields'
import { useFieldErrors, focusFirstInvalid } from '@/features/validation/use-field-errors'
import { Store, Building, CalendarDays, X, CheckCircle2 } from 'lucide-react'

/**
 * /setup-store — the owner-only store setup wizard.
 *
 * Store-level onboarding, executed as ONE transactional Go API operation
 * (POST /api/store/setup): store row, business details, Cash + first bank
 * account, payment modes, first financial year, active-year pointer and
 * onboarding_complete all commit together — or nothing does (no half-created
 * store, no orphan accounts). The logo upload (POST /api/store/assets)
 * happens before the setup call; its URL is part of the atomic payload. A
 * second store is impossible: the server refuses when a store exists
 * (409) — the hard guarantee.
 */
export default function SetupStorePage() {
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const navigate = useNavigate()
  const { error, success } = useToast()
  const [isLoading, setIsLoading] = useState(false)

  // Step 1: Business Profile
  const [storeName, setStoreName] = useState('')
  const [address, setAddress] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [website, setWebsite] = useState('')
  const [gstin, setGstin] = useState('')
  const [logoFile, setLogoFile] = useState<File | null>(null)

  // Step 2: First Bank Account & Cash
  const [bankName, setBankName] = useState('')
  const [paymentModeInput, setPaymentModeInput] = useState('')
  const [paymentModes, setPaymentModes] = useState<string[]>(['UPI', 'Card', 'Bank Transfer'])

  // Step 3: Financial Year
  const [fyStart, setFyStart] = useState('')
  const [fyEnd, setFyEnd] = useState('')

  const handleAddMode = () => {
    if (paymentModeInput.trim() && !paymentModes.includes(paymentModeInput.trim())) {
      setPaymentModes([...paymentModes, paymentModeInput.trim()])
      setPaymentModeInput('')
    }
  }

  const removeMode = (mode: string) => {
    setPaymentModes(paymentModes.filter((m) => m !== mode))
  }

  // Inline field errors — the app-wide interaction model (untouched →
  // quiet, blurred → validate, Next → validate all + focus first invalid).
  const fieldErrors = useFieldErrors()

  const validateStep1 = () => {
    fieldErrors.beginSubmit()
    const invalid = !storeName.trim() || !phone.trim()
    if (invalid) { focusFirstInvalid(); return false }
    return true
  }

  const validateStep2 = () => {
    fieldErrors.beginSubmit()
    if (!bankName.trim()) { focusFirstInvalid(); return false }
    return true
  }

  const validateStep3 = () => {
    fieldErrors.beginSubmit()
    if (!fyStart || !fyEnd || new Date(fyStart) >= new Date(fyEnd)) { focusFirstInvalid(); return false }
    return true
  }

  const nextStep = () => {
    if (step === 1 && validateStep1()) {
      // Canonicalize the store phone before it is stored (the value feeds
      // the setup call; the server normalizes too).
      setPhone(softNormalizePhone(phone))
      fieldErrors.reset()
      setStep(2)
    }
    if (step === 2 && validateStep2()) { fieldErrors.reset(); setStep(3) }
  }

  const prevStep = () => {
    if (step > 1) setStep((step - 1) as 1 | 2 | 3)
  }

  const handleFinish = async () => {
    if (!validateStep3()) return

    setIsLoading(true)
    try {
      // Logo upload first (store asset — outside the setup transaction).
      // The backend returns the immutable object KEY (the canonical storage
      // identity) plus the resolved public URL; the setup payload persists
      // the KEY and the server derives the URL from it. Failure is
      // non-critical — the wizard continues without a logo.
      let logoKey: string | null = null
      if (logoFile) {
        try {
          const asset = await apiUpload<{ key: string; url: string }>('/api/store/assets', logoFile, {
            fields: { kind: 'logo' },
          })
          logoKey = asset.key
        } catch (err) {
          console.error('Logo upload failed', err)
          // Non-critical — continue without logo.
        }
      }

      // One transactional operation — everything commits or nothing does.
      // The server validates every field and answers a friendly message
      // for each failure (store name/phone/bank/FY dates; a second setup
      // is refused with 409).
      await apiFetch('/api/store/setup', {
        method: 'POST',
        body: {
          name: storeName,
          phone,
          address,
          email,
          website,
          gstin,
          logo_key: logoKey ?? '',
          bank_name: bankName,
          payment_modes: paymentModes,
          fy_start: fyStart,
          fy_end: fyEnd,
        },
      })

      success('Setup Complete!', 'Welcome to Fusion One.')

      // The store row and the FY list changed: invalidate the shared store
      // query (the owner-setup gate re-reads it before /home renders) and
      // every financial surface a first year can affect — through the
      // central invalidation helper (covers ['store','current'] and
      // ['financial-years'] plus the financial surfaces).
      await invalidateFinancialYears()

      // One-time setup completion replaces the wizard entry — the finished
      // wizard must never remain in history behind the app (its guard only
      // bounces a Back attempt). Same rule as the profile-setup page.
      navigate('/home', { replace: true })
    } catch (err) {
      console.error(err)
      error('Setup Failed', err instanceof Error ? err.message : 'Please review your details and try again.')
    } finally {
      setIsLoading(false)
    }
  }

  const StepIndicator = () => (
    <div className="flex items-center justify-center mb-8 gap-3">
      {[1, 2, 3].map((num) => (
        <React.Fragment key={num}>
          <div
            className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-sm transition-colors ${
              step === num
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30'
                : step > num
                  ? 'bg-indigo-100 text-indigo-700'
                  : 'bg-slate-100 text-slate-400'
            }`}
          >
            {step > num ? <CheckCircle2 className="w-5 h-5" /> : num}
          </div>
          {num < 3 && (
            <div
              className={`w-12 h-1 rounded-full ${step > num ? 'bg-indigo-200' : 'bg-slate-100'}`}
            />
          )}
        </React.Fragment>
      ))}
    </div>
  )

  return (
    <div className="min-h-dvh bg-slate-50 flex items-center justify-center p-4">
      <Card className="w-full max-w-2xl bg-white shadow-xl shadow-slate-200/50 border-slate-200 p-2 sm:p-4">
        <CardHeader className="text-center">
          <CardTitle className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">
            Business Setup
          </CardTitle>
          <CardDescription>Let&apos;s configure Fusion One for your store.</CardDescription>
        </CardHeader>

        <CardContent>
          <StepIndicator />

          <div className="min-h-[300px]">
            {step === 1 && (
              <div className="space-y-6">
                <div className="flex items-center gap-2 mb-6 text-indigo-600 border-b border-indigo-50 pb-4">
                  <Store className="w-5 h-5" />
                  <h3 className="font-semibold text-lg">Business Profile</h3>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1 md:col-span-2">
                    <label className="text-sm font-medium text-slate-700">Store Name *</label>
                    <Input
                      placeholder="Fusion Store"
                      value={storeName}
                      onBlur={() => fieldErrors.touch('storeName')}
                      onChange={(e) => setStoreName(e.target.value)}
                      error={!!fieldErrors.show('storeName', storeName.trim() ? null : 'Store name is required.')}
                    />
                    {fieldErrors.show('storeName', storeName.trim() ? null : 'Store name is required.') && (
                      <p role="alert" className="text-xs font-medium text-rose-600">Store name is required.</p>
                    )}
                  </div>
                  <div className="space-y-1 md:col-span-2">
                    <label className="text-sm font-medium text-slate-700">Address</label>
                    <Input
                      placeholder="123 Main St"
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-sm font-medium text-slate-700">Phone *</label>
                    <Input
                      placeholder="98765 43210"
                      value={phone}
                      onBlur={() => fieldErrors.touch('phone')}
                      onChange={(e) => setPhone(e.target.value)}
                      error={!!fieldErrors.show('phone', phone.trim() ? null : 'Phone number is required.')}
                    />
                    {fieldErrors.show('phone', phone.trim() ? null : 'Phone number is required.') && (
                      <p role="alert" className="text-xs font-medium text-rose-600">Phone number is required.</p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <label className="text-sm font-medium text-slate-700">Email</label>
                    <Input
                      type="email"
                      placeholder="contact@store.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-sm font-medium text-slate-700">Website</label>
                    <Input
                      placeholder="www.store.com"
                      value={website}
                      onChange={(e) => setWebsite(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-sm font-medium text-slate-700">GSTIN</label>
                    <Input
                      placeholder="Optional Tax ID"
                      value={gstin}
                      onChange={(e) => setGstin(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1 md:col-span-2">
                    <label className="text-sm font-medium text-slate-700">Store Logo</label>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => setLogoFile(e.target.files?.[0] || null)}
                      className="block w-full text-sm text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100"
                    />
                  </div>
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="space-y-6">
                <div className="flex items-center gap-2 mb-6 text-indigo-600 border-b border-indigo-50 pb-4">
                  <Building className="w-5 h-5" />
                  <h3 className="font-semibold text-lg">Bank Setup</h3>
                </div>

                <p className="text-sm text-slate-600 bg-slate-50 p-3 rounded-md border border-slate-200">
                  A <strong>Cash</strong> account will be created automatically with no payment
                  modes. Below, define your primary bank account and its incoming/outgoing payment
                  modes.
                </p>

                <div className="space-y-4">
                  <div className="space-y-1">
                    <label className="text-sm font-medium text-slate-700">
                      First Bank Account Name *
                    </label>
                    <Input
                      placeholder="e.g. HDFC Current Account"
                      value={bankName}
                      onBlur={() => fieldErrors.touch('bankName')}
                      onChange={(e) => setBankName(e.target.value)}
                      error={!!fieldErrors.show('bankName', bankName.trim() ? null : 'Account name is required.')}
                    />
                    {fieldErrors.show('bankName', bankName.trim() ? null : 'Account name is required.') && (
                      <p role="alert" className="text-xs font-medium text-rose-600">Account name is required.</p>
                    )}
                  </div>

                  <div className="space-y-2 pt-2">
                    <label className="text-sm font-medium text-slate-700">
                      Supported Payment Modes
                    </label>
                    <div className="flex gap-2">
                      <Input
                        placeholder="e.g. UPI, Card"
                        value={paymentModeInput}
                        onChange={(e) => setPaymentModeInput(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddMode())}
                      />
                      <Button variant="secondary" onClick={handleAddMode} type="button">
                        Add
                      </Button>
                    </div>

                    <div className="flex flex-wrap gap-2 mt-4">
                      {paymentModes.map((mode) => (
                        <div
                          key={mode}
                          className="inline-flex items-center gap-1.5 bg-indigo-50 text-indigo-700 px-3 py-1.5 rounded-full text-sm font-medium border border-indigo-100"
                        >
                          {mode}
                          <button
                            onClick={() => removeMode(mode)}
                            className="hover:text-indigo-900 transition-colors"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                      {paymentModes.length === 0 && (
                        <span className="text-sm text-slate-400 italic">No modes added</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-6">
                <div className="flex items-center gap-2 mb-6 text-indigo-600 border-b border-indigo-50 pb-4">
                  <CalendarDays className="w-5 h-5" />
                  <h3 className="font-semibold text-lg">Financial Year</h3>
                </div>

                <p className="text-sm text-slate-600 bg-slate-50 p-3 rounded-md border border-slate-200">
                  Set up your first financial year. All transactions and stock will be recorded
                  under this ledger period. You can create the next year when this one ends.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-sm font-medium text-slate-700">Start Date *</label>
                    <Input type="date" value={fyStart} onBlur={() => fieldErrors.touch('fyStart')} onChange={(e) => setFyStart(e.target.value)} error={!!fieldErrors.show('fyStart', fyStart ? null : 'Start date is required.')} />
                    {fieldErrors.show('fyStart', fyStart ? null : 'Start date is required.') && (
                      <p role="alert" className="text-xs font-medium text-rose-600">Start date is required.</p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <label className="text-sm font-medium text-slate-700">End Date *</label>
                    <Input type="date" value={fyEnd} onBlur={() => fieldErrors.touch('fyEnd')} onChange={(e) => setFyEnd(e.target.value)} error={!!fieldErrors.show('fyEnd', fyEnd && new Date(fyStart) < new Date(fyEnd) ? null : 'End date must be after the start date.')} />
                    {fieldErrors.show('fyEnd', fyEnd && new Date(fyStart) < new Date(fyEnd) ? null : 'End date must be after the start date.') && (
                      <p role="alert" className="text-xs font-medium text-rose-600">End date must be after the start date.</p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="flex justify-between items-center mt-8 pt-4 border-t border-slate-100">
            <Button variant="ghost" onClick={prevStep} disabled={step === 1 || isLoading}>
              Back
            </Button>

            {step < 3 ? (
              <Button onClick={nextStep} className="min-w-[100px]">
                Next
              </Button>
            ) : (
              <Button onClick={handleFinish} isLoading={isLoading} className="min-w-[120px]">
                Finish Setup
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
