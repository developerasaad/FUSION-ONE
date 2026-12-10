// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * /exchange — the trade-in register (a hidden pushed route of the
 * application group, reached from More → Exchange — full-bleed surface with
 * the shell's list content insets; the shell-visibility contract in
 * components/shell.ts). The composition lives in
 * features/exchange/ExchangeRegisterScreen; this route stays the thin shell
 * binding.
 */
import { ExchangeRegisterScreen } from '@/features/exchange/ExchangeRegisterScreen'

export default function ExchangeScreen() {
  return <ExchangeRegisterScreen />
}
