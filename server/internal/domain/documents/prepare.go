// Copyright (c) 2026 developerasaad
// All rights reserved.

// Document preparation — the unified document asset contract: every document
// kind prepares through the same pipeline (data → renderer → validated PDF +
// filename). Ported from documents/prepare.ts.
package documents

import (
	"context"

	"fusionone.com/server/internal/platform/pdf"
)

// prepareInvoiceDocument renders an invoice → PDF + filename. The
// branding images are resolved by the caller (cache-aware) and passed in.
func prepareInvoiceDocument(ctx context.Context, data *InvoiceData, brand branding) (PreparedDocument, error) {
	buf, err := generatePdf(ctx, func(d *pdf.Document) error {
		return buildInvoice(ctx, d, data, brand)
	})
	if err != nil {
		return PreparedDocument{}, renderFailed(err)
	}
	return PreparedDocument{PDF: buf, FileName: data.BillNumber + ".pdf", MimeType: "application/pdf"}, nil
}

// prepareReceiptDocument renders a payment receipt → PDF + filename.
func prepareReceiptDocument(ctx context.Context, data *ReceiptData, brand branding) (PreparedDocument, error) {
	buf, err := generatePdf(ctx, func(d *pdf.Document) error {
		return buildReceipt(ctx, d, data, brand)
	})
	if err != nil {
		return PreparedDocument{}, renderFailed(err)
	}
	return PreparedDocument{PDF: buf, FileName: data.ReceiptNumber + ".pdf", MimeType: "application/pdf"}, nil
}

// prepareStatementDocument renders a payment statement → PDF + filename.
func prepareStatementDocument(ctx context.Context, data *StatementData, brand branding) (PreparedDocument, error) {
	buf, err := generatePdf(ctx, func(d *pdf.Document) error {
		return buildStatement(ctx, d, data, brand)
	})
	if err != nil {
		return PreparedDocument{}, renderFailed(err)
	}
	return PreparedDocument{PDF: buf, FileName: data.StatementNumber + ".pdf", MimeType: "application/pdf"}, nil
}
