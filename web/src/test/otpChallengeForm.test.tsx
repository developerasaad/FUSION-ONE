// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * OtpChallengeForm single-transport + code-retention regression tests.
 *
 * Covers:
 *  - The form NEVER renders an alternate-transport action — there is no
 *    "Send code to WhatsApp" / "Send code to email" button anywhere; the
 *    resend button ("Resend code") is the ONLY delivery control.
 *  - The masked email destination renders (email-only surface).
 *  - The expiry countdown is driven by the server's challengeExpiresAt.
 *  - Resending the same active OTP does NOT clear the OTP field (the user
 *    keeps what they typed).
 *  - A genuinely NEW challenge (a fresh-code mint after expiry) keeps the
 *    field for the user to clear (controlled-input contract).
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { OtpChallengeForm, type ChallengeState } from '@/features/auth/OtpChallengeForm'
import { ToastProvider } from '@/components/ui/Toast'

/** A minimal harness: tracks verify + send calls and the live challenge. */
function setup(initial: ChallengeState) {
  const onVerify = vi.fn<(code: string) => Promise<void>>()
  const onSend = vi.fn<() => Promise<ChallengeState>>()
  function Harness({ challenge }: { challenge: ChallengeState }) {
    return (
      <ToastProvider>
        <OtpChallengeForm
          challenge={challenge}
          onVerify={async (code) => {
            onVerify(code)
          }}
          onSend={async () => onSend() ?? challenge}
          verifyLabel="Verify"
        />
      </ToastProvider>
    )
  }
  const { rerender } = render(<Harness challenge={initial} />)
  return { onVerify, onSend, rerender, Harness }
}

const baseChallenge: ChallengeState = {
  destinationMask: 'ow•••@example.com',
  challengeExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  resendAvailableAt: new Date(Date.now() - 1000).toISOString(), // available now
}

describe('OtpChallengeForm — single email transport', () => {
  it('renders NO alternate-transport buttons (email is the only transport)', () => {
    setup(baseChallenge)
    // No "Send code to WhatsApp" and no "Send code to email" button — the
    // resend button is the ONLY delivery control.
    expect(screen.queryByRole('button', { name: /Send code to WhatsApp/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Send code to email/i })).toBeNull()
    expect(screen.queryByTestId('same-code-banner')).toBeNull()
    // The one delivery action is the resend button.
    expect(screen.getByRole('button', { name: 'Resend code' })).toBeTruthy()
  })

  it('shows the masked email destination (the email-only delivery surface)', () => {
    setup(baseChallenge)
    const destination = screen.getByTestId('otp-destination')
    expect(destination.textContent).toContain('Email')
    expect(destination.textContent).toContain('ow•••@example.com')
  })

  it('renders the expiry countdown from the server challengeExpiresAt', () => {
    setup({
      ...baseChallenge,
      challengeExpiresAt: new Date(Date.now() + 5 * 60_000 + 44_000).toISOString(),
    })
    // 5m44s remaining → "The code expires in 5:44." (±1s of rounding).
    expect(screen.getByTestId('otp-expiry').textContent).toMatch(/The code expires in 5:4[34]\./)
  })
})

describe('OtpChallengeForm — code retention', () => {
  it('resending the same active OTP does NOT clear the field', async () => {
    const { onSend } = setup(baseChallenge)
    // Type 6 digits.
    const cell0 = screen.getByTestId('otp-cell-0') as HTMLInputElement
    fireEvent.change(cell0, { target: { value: '108791' } })
    await waitFor(() => {
      expect((screen.getByTestId('otp-cell-5') as HTMLInputElement).value).toBe('1')
    })
    // The resend returns the SAME still-active code (destination unchanged)
    // — the field must stay.
    onSend.mockResolvedValue({ ...baseChallenge })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resend code' }))
    })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith())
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
    const { onSend } = setup(baseChallenge)
    fireEvent.change(screen.getByTestId('otp-cell-0'), { target: { value: '108791' } })
    onSend.mockResolvedValue({
      ...baseChallenge,
      destinationMask: 'ne•••@example.com',
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resend code' }))
    })
    await waitFor(() => expect(onSend).toHaveBeenCalledWith())
    // The field retains its value (the user clears it deliberately).
    expect((screen.getByTestId('otp-cell-0') as HTMLInputElement).value).toBe('1')
  })
})
