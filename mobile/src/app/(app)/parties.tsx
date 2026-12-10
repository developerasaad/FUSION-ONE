// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /parties — the GLOBAL party directory register (a hidden pushed route of
 * the application group, reached from More → Parties — full-bleed surface
 * with the shell's list content insets; the shell-visibility contract in
 * components/shell.ts). The composition lives in
 * features/parties/PartiesRegisterScreen; this route stays the thin shell
 * binding.
 */
import { PartiesRegisterScreen } from '@/features/parties/PartiesRegisterScreen'

export default function PartiesScreen() {
  return <PartiesRegisterScreen />
}
