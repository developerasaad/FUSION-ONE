// Copyright (c) 2026 developerasaab
// All rights reserved.

/**
 * /proformas/[id]/convert — the Proforma → Sale conversion editor (a hidden
 * pushed route of the application group; full-bleed surface — the
 * shell-visibility contract in components/shell.ts). Conversion is ONE
 * atomic operation of the sales create endpoint in proforma mode (never a
 * parallel sale creation); the composition lives in
 * features/proformas/ConvertProformaScreen; this route stays the thin shell
 * binding.
 */
import { ConvertProformaScreen } from '@/features/proformas/ConvertProformaScreen'

export default function ConvertProformaRoute() {
  return <ConvertProformaScreen />
}
