// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Canonical invoice type contract — the three invoice kinds the Go documents
 * endpoint renders (`GET /api/documents/{sale|purchase|proforma}/{id}`) and
 * the Message System can send by reference.
 */

export type InvoiceType = 'sale' | 'purchase' | 'proforma';

export type SendableInvoiceType = InvoiceType;

/**
 * The invoice types that can be sent on WhatsApp by reference (the Message
 * System's send endpoints cover sale / purchase / proforma invoices).
 */
export const isSendableInvoice = (type: InvoiceType): type is SendableInvoiceType =>
  type === 'sale' || type === 'purchase' || type === 'proforma';
