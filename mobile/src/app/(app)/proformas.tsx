// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * /proformas — the commercial quotation register (a hidden pushed route of
 * the application group, reached from More → Proforma — full-bleed surface
 * with the shell's list content insets; the shell-visibility contract in
 * components/shell.ts). The composition lives in
 * features/proformas/ProformasRegisterScreen; this route stays the thin
 * shell binding.
 */
import { ProformasRegisterScreen } from '@/features/proformas/ProformasRegisterScreen'

export default function ProformasScreen() {
  return <ProformasRegisterScreen />
}
