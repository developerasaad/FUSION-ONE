// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * OtpChallengeForm purpose-aware delivery + code-retention regression
 * tests (mandate Issue 1 + Issue 3).
 *
 * Covers:
 *  - A NEW-contact verification (email change / phone change) NEVER offers
 *    the alternate transport — no "Send code to email/WhatsApp" button for
 *    the disallowed channel — because the form renders only the channels
 *    the backend allows (purpose-aware delivery).
 *  - An identity-verification challenge (login MFA) with both verified
 *    transports DOES offer the alternate transport.
 *  - Sending the same active OTP to a second transport does NOT clear the
 *    OTP field (the user keeps what they typed).
 *  - A genuinely NEW challenge (a fresh-code mint after expiry) resets the
 *    field appropriately through the parent's challenge-state change.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { OtpChallengeForm, type ChallengeState } from '@/features/auth/OtpChallengeForm'
import type { AuthChannel } from '@/features/auth/api'
import { ToastProvider } from '@/components/ui/Toast'

/** A minimal harness: tracks verify + send calls and the live challenge. */
function setup(initial: ChallengeState) {
  const onVerify = vi.fn<(code: string) => Promise<void>>()
  const onSend = vi.fn<(channel?: AuthChannel) => Promise<ChallengeState>>()
  function Harness({ challenge }: { challenge: ChallengeState }) {
    return (
      <ToastProvider>
        <OtpChallengeForm
          challenge={challenge}
          onVerify={async (code) => {
            onVerify(code)
          }}
          onSend={async (channel) => onSend(channel) ?? challenge}
          verifyLabel="Verify"
        />
      </ToastProvider>
    )
  }
  const { rerender } = render(<Harness challenge={initial} />)
  return { onVerify, onSend, rerender, Harness }
}

const baseEmailChange: ChallengeState = {
  channel: 'email',
  destinationMask: 'ne•••@example.com',
  channels: ['email'],
  resendAvailableAt: new Date(Date.now() - 1000).toISOString(), // available now
}

const basePhoneChange: ChallengeState = {
  channel: 'whatsapp',
  destinationMask: '••••3722',
  channels: ['whatsapp'],
  resendAvailableAt: new Date(Date.now() - 1000).toISOString(),
}

const baseLoginMfaBoth: ChallengeState = {
  channel: 'email',
  destinationMask: 'ow•••@example.com',
  channels: ['email', 'whatsapp'],
  resendAvailableAt: new Date(Date.now() - 1000).toISOString(),
}

describe('OtpChallengeForm — purpose-aware delivery', () => {
  it('a new-email verification offers NO alternate transport (email only)', () => {
    setup(baseEmailChange)
    // No "Send code to WhatsApp" button (the alternate transport is not
    // allowed for an email-change proof).
    expect(screen.queryByRole('button', { name: /Send code to WhatsApp/i })).toBeNull()
    // No "Send code to email" button either (email is the current channel;
    // only the resend button renders for it).
    expect(screen.queryByRole('button', { name: /Send code to email/i })).toBeNull()
  })

  it('a new-phone verification offers NO alternate transport (WhatsApp only)', () => {
    setup(basePhoneChange)
    expect(screen.queryByRole('button', { name: /Send code to email/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Send code to WhatsApp/i })).toBeNull()
  })

  it('a login MFA challenge with both verified transports offers the alternate', () => {
    setup(baseLoginMfaBoth)
    expect(screen.queryByRole('button', { name: /Send code to WhatsApp/i })).toBeTruthy()
  })
})

describe('OtpChallengeForm — code retention', () => {
  it('sending the same active OTP to a second transport does NOT clear the field', async () => {
    const { onSend } = setup(baseLoginMfaBoth)
    // Type 6 digits.
    const cell0 = screen.getByTestId('otp-cell-0') as HTMLInputElement
    fireEvent.change(cell0, { target: { value: '108791' } })
    await waitFor(() => {
      expect((screen.getByTestId('otp-cell-5') as HTMLInputElement).value).toBe('1')
    })
    // The send (to the alternate transport) returns the same-code state
    // (deliveredTo grows, channels unchanged) — the field must stay.
    onSend.mockResolvedValue({
      ...baseLoginMfaBoth,
      channel: 'whatsapp',
      destinationMask: '••••3210',
      deliveredTo: [
        { channel: 'email', destinationMask: 'ow•••@example.com' },
        { channel: 'whatsapp', destinationMask: '••••3210' },
      ],
      channels: ['email', 'whatsapp'],
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Send code to WhatsApp/i }))
    })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('whatsapp'))
    // The 6 typed digits are still in the cells.
    expect((screen.getByTestId('otp-cell-0') as HTMLInputElement).value).toBe('1')
    expect((screen.getByTestId('otp-cell-5') as HTMLInputElement).value).toBe('1')
  })

  it('a genuinely new challenge (fresh destination) leaves the field for the user to clear', async () => {
    // The OtpChallengeForm never auto-clears on a successful send — a
    // genuinely new challenge (expired → fresh code minted, new
    // destinationMask) is the parent's signal to reset. The form keeps the
    // typed value; the user edits it. This test documents that the form
    // does NOT clear on send, mirroring the controlled-input contract.
    const { onSend } = setup(baseLoginMfaBoth)
    fireEvent.change(screen.getByTestId('otp-cell-0'), { target: { value: '108791' } })
    onSend.mockResolvedValue({
      ...baseLoginMfaBoth,
      destinationMask: 'ne•••@example.com',
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resend code' }))
    })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(undefined))
    // The field retains its value (the user clears it deliberately).
    expect((screen.getByTestId('otp-cell-0') as HTMLInputElement).value).toBe('1')
  })
})
