// Copyright (c) 2026 developerasaad
// All rights reserved.

// Compose-and-prepare outputs for the messaging runtime (M13): the same
// compositions the HTTP document endpoints render, returned alongside the
// built data so the messaging composers can derive body parameters,
// recipients, and revalidation fingerprints from the SAME single load.
// Ported from the reference composers' consumption of the document
// pipeline (loaders → builders → prepare). The loaders are shared with the
// HTTP render paths (load*Composition — the consolidated snapshots) and the
// rendered artifact comes from the SAME bounded PDF cache + single-flight
// renderer (pdfs.render), so both report the same stage timings, issue the
// same canonical version, serve the identical cached artifact, and can
// never drift apart.
package documents

import (
	"context"
	"time"
)

// ComposeSaleInvoice composes and renders a sale invoice, returning both
// the built data and the prepared document.
func (s *Service) ComposeSaleInvoice(ctx context.Context, saleID string) (InvoiceData, PreparedDocument, error) {
	t := newStageTimings("sale_invoice", saleID)
	ctx = withStageTimings(ctx, t)
	var composeErr error
	defer func() { t.finish(s.log, composeErr) }()

	sale, items, tradeIns, store, version, err := s.loadSaleComposition(ctx, t, saleID)
	if err != nil {
		composeErr = err
		return InvoiceData{}, PreparedDocument{}, err
	}
	modelStart := time.Now()
	data := buildSaleInvoiceData(sale, items, tradeIns, store)
	t.addModel(time.Since(modelStart))
	doc, _, err := s.pdfs.render(ctx,
		pdfCacheKey{kind: "sale_invoice", id: saleID, version: version},
		func(ctx context.Context) (PreparedDocument, error) {
			brand := loadBranding(ctx, data.Store, s.assets)
			d, rerr := prepareInvoiceDocument(ctx, &data, brand)
			if rerr != nil {
				return PreparedDocument{}, rerr
			}
			d.Version = version
			d.BrandingDegraded = brand.degraded
			return d, nil
		})
	if err != nil {
		composeErr = err
		return InvoiceData{}, PreparedDocument{}, err
	}
	t.setPDFBytes(len(doc.PDF))
	return data, doc, nil
}

// ComposePurchaseInvoice composes and renders a purchase bill.
func (s *Service) ComposePurchaseInvoice(ctx context.Context, purchaseID string) (InvoiceData, PreparedDocument, error) {
	t := newStageTimings("purchase_bill", purchaseID)
	ctx = withStageTimings(ctx, t)
	var composeErr error
	defer func() { t.finish(s.log, composeErr) }()

	purchase, items, store, version, err := s.loadPurchaseComposition(ctx, t, purchaseID)
	if err != nil {
		composeErr = err
		return InvoiceData{}, PreparedDocument{}, err
	}
	modelStart := time.Now()
	data := buildPurchaseInvoiceData(purchase, items, store)
	t.addModel(time.Since(modelStart))
	doc, _, err := s.pdfs.render(ctx,
		pdfCacheKey{kind: "purchase_bill", id: purchaseID, version: version},
		func(ctx context.Context) (PreparedDocument, error) {
			brand := loadBranding(ctx, data.Store, s.assets)
			d, rerr := prepareInvoiceDocument(ctx, &data, brand)
			if rerr != nil {
				return PreparedDocument{}, rerr
			}
			d.Version = version
			d.BrandingDegraded = brand.degraded
			return d, nil
		})
	if err != nil {
		composeErr = err
		return InvoiceData{}, PreparedDocument{}, err
	}
	t.setPDFBytes(len(doc.PDF))
	return data, doc, nil
}

// ComposeProformaInvoice composes and renders a proforma quotation.
func (s *Service) ComposeProformaInvoice(ctx context.Context, proformaID string) (InvoiceData, PreparedDocument, error) {
	t := newStageTimings("proforma_quotation", proformaID)
	ctx = withStageTimings(ctx, t)
	var composeErr error
	defer func() { t.finish(s.log, composeErr) }()

	proforma, items, tradeIns, store, version, err := s.loadProformaComposition(ctx, t, proformaID)
	if err != nil {
		composeErr = err
		return InvoiceData{}, PreparedDocument{}, err
	}
	modelStart := time.Now()
	data := buildProformaInvoiceData(proforma, items, tradeIns, store)
	t.addModel(time.Since(modelStart))
	doc, _, err := s.pdfs.render(ctx,
		pdfCacheKey{kind: "proforma_quotation", id: proformaID, version: version},
		func(ctx context.Context) (PreparedDocument, error) {
			brand := loadBranding(ctx, data.Store, s.assets)
			d, rerr := prepareInvoiceDocument(ctx, &data, brand)
			if rerr != nil {
				return PreparedDocument{}, rerr
			}
			d.Version = version
			d.BrandingDegraded = brand.degraded
			return d, nil
		})
	if err != nil {
		composeErr = err
		return InvoiceData{}, PreparedDocument{}, err
	}
	t.setPDFBytes(len(doc.PDF))
	return data, doc, nil
}

// ComposePaymentReceipt composes and renders a payment receipt.
func (s *Service) ComposePaymentReceipt(ctx context.Context, paymentID string, direction PaymentDirection) (ReceiptData, PreparedDocument, error) {
	kind := "payment_receipt_in"
	if direction == PaymentOut {
		kind = "payment_receipt_out"
	}
	t := newStageTimings(kind, paymentID)
	ctx = withStageTimings(ctx, t)
	var composeErr error
	defer func() { t.finish(s.log, composeErr) }()

	payment, invoice, store, version, err := s.loadReceiptComposition(ctx, t, paymentID, direction)
	if err != nil {
		composeErr = err
		return ReceiptData{}, PreparedDocument{}, err
	}
	modelStart := time.Now()
	data := buildPaymentReceiptData(direction, payment, invoice, store)
	t.addModel(time.Since(modelStart))
	doc, _, err := s.pdfs.render(ctx,
		pdfCacheKey{kind: kind, id: paymentID, version: version},
		func(ctx context.Context) (PreparedDocument, error) {
			brand := loadBranding(ctx, data.Store, s.assets)
			d, rerr := prepareReceiptDocument(ctx, &data, brand)
			if rerr != nil {
				return PreparedDocument{}, rerr
			}
			d.Version = version
			d.BrandingDegraded = brand.degraded
			return d, nil
		})
	if err != nil {
		composeErr = err
		return ReceiptData{}, PreparedDocument{}, err
	}
	t.setPDFBytes(len(doc.PDF))
	return data, doc, nil
}

// ComposePaymentStatement composes and renders a payment statement.
func (s *Service) ComposePaymentStatement(ctx context.Context, invoiceID string, direction PaymentDirection) (StatementData, PreparedDocument, error) {
	kind := "payment_statement_in"
	if direction == PaymentOut {
		kind = "payment_statement_out"
	}
	t := newStageTimings(kind, invoiceID)
	ctx = withStageTimings(ctx, t)
	var composeErr error
	defer func() { t.finish(s.log, composeErr) }()

	invoice, payments, store, today, version, err := s.loadStatementComposition(ctx, t, invoiceID, direction)
	if err != nil {
		composeErr = err
		return StatementData{}, PreparedDocument{}, err
	}
	modelStart := time.Now()
	data := buildPaymentStatementData(direction, invoice, payments, store, today)
	t.addModel(time.Since(modelStart))
	doc, _, err := s.pdfs.render(ctx,
		pdfCacheKey{kind: kind, id: invoiceID, version: version},
		func(ctx context.Context) (PreparedDocument, error) {
			brand := loadBranding(ctx, data.Store, s.assets)
			d, rerr := prepareStatementDocument(ctx, &data, brand)
			if rerr != nil {
				return PreparedDocument{}, rerr
			}
			d.Version = version
			d.BrandingDegraded = brand.degraded
			return d, nil
		})
	if err != nil {
		composeErr = err
		return StatementData{}, PreparedDocument{}, err
	}
	t.setPDFBytes(len(doc.PDF))
	return data, doc, nil
}
