// Copyright (c) 2026 developerasaad
// All rights reserved.

import { useRef, useState } from 'react';
import { FileText, X } from 'lucide-react';
import { apiFetch, ApiError } from '@/platform/api/client';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Field } from '@/components/ui/form';
import { useToast } from '@/components/ui/Toast';
import { normalizePhoneIN, validatePhoneIN } from '@/features/validation/fields';
import { useFieldErrors, focusFirstInvalid } from '@/features/validation/use-field-errors';
import { uploadPartyDocument } from '@/features/party-documents/api';
import { invalidatePartyDocuments } from '@/features/invalidate';

import type { Party } from '@/features/types';

export type { Party };

/** The Go API's canonical party row (POST/PUT return it as {party}). */
interface PartyApiRow {
  id: string;
  name: string;
  number: string | null;
  address: string | null;
}

/** Map the API row to the app's Party shape (nulls → undefined optionals). */
function toParty(row: PartyApiRow): Party {
  return { id: row.id, name: row.name, number: row.number ?? undefined, address: row.address ?? undefined };
}

/** The messaging-identity invariant: a duplicate canonical party phone is
 *  rejected by the Go API with the friendly PARTY_PHONE_ALREADY_IN_USE
 *  error (the server surfaces the DB's canonical-phone uniqueness rule —
 *  the same domain condition the old 23505 trigger enforced). */
function isPartyPhoneAlreadyInUse(err: unknown): boolean {
  if (err instanceof ApiError) {
    return (
      err.code === 'PARTY_PHONE_ALREADY_IN_USE' ||
      err.message.includes('already assigned to another party')
    );
  }
  return false;
}

const PARTY_PHONE_IN_USE_MESSAGE = 'This phone number is already assigned to another party.';

interface PartyFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (party: Party) => void;
  initialData?: Party | null;
}

export function PartyFormModal({ isOpen, onClose, onSuccess, initialData }: PartyFormModalProps) {
  const [name, setName] = useState('');
  const [number, setNumber] = useState('');
  const [address, setAddress] = useState('');
  /** Optional initial document for a NEW party (uploaded through the
   *  existing party-document backend once the party exists). */
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  /** Server-side duplicate-phone error (DB invariant) — shown inline next to
   *  the phone field, cleared when the number is edited. */
  const [serverNumberError, setServerNumberError] = useState<string | null>(null);
  const { error, success } = useToast();
  const documentInputRef = useRef<HTMLInputElement>(null);

  // Inline field errors — the app-wide interaction model (untouched →
  // quiet, blurred → validate, Save → validate all + focus first invalid).
  const fieldErrors = useFieldErrors<'name' | 'number'>();

  // Reset the fields DURING RENDER whenever the dialog's target changes
  // (open/close, or a different party). React discards the in-flight render
  // and re-renders with the new state before committing to the DOM, so the
  // first PAINTED frame always shows the correct values — the previous
  // setTimeout(0)-deferred reset painted one frame of stale/empty fields.
  const formTarget = isOpen ? (initialData ? `edit:${initialData.id}` : 'new') : 'closed';
  const [appliedTarget, setAppliedTarget] = useState(formTarget);
  if (formTarget !== appliedTarget) {
    setAppliedTarget(formTarget);
    fieldErrors.reset();
    setServerNumberError(null);
    if (isOpen && initialData) {
      setName(initialData.name);
      setNumber(initialData.number ?? '');
      setAddress(initialData.address || '');
    } else {
      setName('');
      setNumber('');
      setAddress('');
    }
    setDocumentFile(null);
  }

  // ── Validation (per field; the DB trigger canonicalizes + enforces too) ──
  const nameError = name.trim() ? null : 'Name is required.';
  const numberError = validatePhoneIN(number);
  // The server-side duplicate-phone error takes precedence for display (the
  // DB invariant is authoritative); it clears as soon as the number changes.
  const displayedNumberError = serverNumberError ?? fieldErrors.show('number', numberError);

  // Completion boundary for the phone: on blur a recognizable Indian
  // mobile form settles into its canonical +91XXXXXXXXXX form (typing is
  // never rewritten mid-keystroke).
  const handleNumberBlur = () => {
    fieldErrors.touch('number');
    const trimmed = number.trim();
    const canonical = trimmed ? normalizePhoneIN(trimmed) : null;
    if (canonical) setNumber(canonical);
    else if (trimmed !== number) setNumber(trimmed);
  };

  const handleNumberChange = (value: string) => {
    setServerNumberError(null);
    setNumber(value);
  };

  const handleSave = async () => {
    const trimmedName = name.trim();
    const trimmedAddress = address.trim();

    // Validate the complete form: show every error inline, focus the first
    // invalid field — no validation toast.
    fieldErrors.beginSubmit();
    if (nameError || numberError) { focusFirstInvalid(); return; }

    // Persist the canonical +91XXXXXXXXXX form (the DB trigger
    // canonicalizes too — belt and braces).
    const canonicalNumber = normalizePhoneIN(number.trim()) ?? number.trim();

    setIsSubmitting(true);
    try {
      if (initialData) {
        const { party } = await apiFetch<{ party: PartyApiRow }>(`/api/parties/${initialData.id}`, {
          method: 'PUT',
          body: { name: trimmedName, number: canonicalNumber, address: trimmedAddress || null },
        });

        success('Success', 'Party updated successfully.');
        onSuccess(toParty(party));
      } else {
        const { party } = await apiFetch<{ party: PartyApiRow }>('/api/parties', {
          method: 'POST',
          body: { name: trimmedName, number: canonicalNumber, address: trimmedAddress || null },
        });

        // Optional initial document: uploaded through the EXISTING
        // party-document backend once the party exists. A failed upload is
        // SURFACED clearly (never silent, never a silent success) — but the
        // party itself is already created and MUST remain usable: the caller
        // still receives it, and the document can be added later from
        // Party Detail → Documents.
        if (documentFile) {
          try {
            await uploadPartyDocument(party.id, documentFile);
            void invalidatePartyDocuments(party.id);
          } catch (docErr) {
            const reason = docErr instanceof Error ? docErr.message : 'The document could not be uploaded.';
            error(
              'Document Not Saved',
              `${reason} The party was created — add the document later from Party Detail → Documents.`,
            );
            onSuccess(toParty(party));
            onClose();
            return;
          }
        }

        success('Success', 'Party added successfully.');
        onSuccess(toParty(party));
      }
      onClose();
    } catch (err: any) {
      if (isPartyPhoneAlreadyInUse(err)) {
        // The server invariant rejected the phone — surface it clearly next to
        // the phone field (no raw backend error reaches the user).
        setServerNumberError(PARTY_PHONE_IN_USE_MESSAGE);
        return;
      }
      error('Error', err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={initialData ? "Edit Party" : "Add Party"}
      hideClose
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={isSubmitting}>Cancel</Button>
          <Button onClick={handleSave} isLoading={isSubmitting}>Save Party</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Name" required error={fieldErrors.show('name', nameError)}>
          <Input
            placeholder="e.g. Acme Corp"
            value={name}
            onBlur={() => fieldErrors.touch('name')}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Phone Number" required error={displayedNumberError} hint="Indian mobile number">
          <Input
            placeholder="98765 43210"
            value={number}
            onBlur={handleNumberBlur}
            onChange={(e) => handleNumberChange(e.target.value)}
          />
        </Field>
        <Field label="Address">
          <Input
            placeholder="e.g. 123 Business Rd"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </Field>
        {/* Optional initial document — the ONE creation-time document
            shortcut (Add Party). Administration lives on Party Detail. */}
        {!initialData && (
          <Field label="Document" hint="JPG, PNG, WebP or PDF · Optional">
            <button
              type="button"
              onClick={() => documentInputRef.current?.click()}
              className="flex h-10 w-full items-center gap-2 rounded-md border border-dashed border-slate-300 bg-white px-3 py-2 text-sm text-slate-400 hover:border-slate-400 hover:text-slate-500 hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent transition-colors shadow-sm"
            >
              {documentFile ? (
                <>
                  <FileText className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                  <span className="flex-1 min-w-0 truncate text-left text-slate-900">{documentFile.name}</span>
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label="Remove selected document"
                    onClick={(e) => { e.stopPropagation(); setDocumentFile(null); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.stopPropagation();
                        e.preventDefault();
                        setDocumentFile(null);
                      }
                    }}
                    className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-colors shrink-0"
                  >
                    <X className="h-3.5 w-3.5" />
                  </span>
                </>
              ) : (
                <>
                  <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Select Document</span>
                </>
              )}
            </button>
            <input
              ref={documentInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,.pdf"
              className="hidden"
              onChange={(e) => {
                setDocumentFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </Field>
        )}
      </div>
    </Modal>
  );
}
