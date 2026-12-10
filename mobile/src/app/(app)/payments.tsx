// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * /payments — the money register (a hidden pushed route of the application
 * group, reached from More → Payments — full-bleed surface with the shell's
 * list content insets; the shell-visibility contract in components/shell.ts).
 * The composition lives in features/payments/PaymentsRegisterScreen; this
 * route stays the thin shell binding.
 */
import { PaymentsRegisterScreen } from '@/features/payments/PaymentsRegisterScreen'

export default function PaymentsScreen() {
  return <PaymentsRegisterScreen />
}
