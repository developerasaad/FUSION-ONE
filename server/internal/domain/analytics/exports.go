// Copyright (c) 2026 developerasaad
// All rights reserved.

// Public read-model entry points for consumers outside the analytics
// package (the reports domain's aggregate reuse — mandate §20: aggregate
// reports reuse the same real-time aggregate query layer Analytics uses).
package analytics

import (
	"context"

	"fusionone.com/server/internal/platform/database"
)

// LoadReportAggregates loads the period aggregates the Business Summary
// report needs: period sales metrics (active invoices), real purchase
// metrics (virtual acquisition bills excluded via the vpg rule), and
// payment flows (payment-date FY attribution).
func LoadReportAggregates(ctx context.Context, pool *database.Pool, fyID, from, to string) (SalesMetrics, PurchasesMetrics, MoneyMetrics, error) {
	var sales SalesMetrics
	var purchases PurchasesMetrics
	var money MoneyMetrics
	s := &Service{pool: pool}
	err := s.runReadBatch(ctx, []*readStmt{
		salesMetricsStmt(fyID, from, to, &sales),
		purchasesMetricsStmt(fyID, from, to, &purchases),
		moneyFlowsStmt(fyID, from, to, &money),
	})
	if err != nil {
		return sales, purchases, money, err
	}
	if sales.InvoiceCount > 0 {
		sales.AverageInvoiceValue = sales.TotalSales / float64(sales.InvoiceCount)
	}
	if purchases.BillCount > 0 {
		purchases.AverageBillValue = purchases.TotalPurchases / float64(purchases.BillCount)
	}
	money.NetMovement = money.MoneyIn - money.MoneyOut
	return sales, purchases, money, nil
}

// LoadReportPosition loads the as-at position for a report export: the
// current cross-FY outstanding + live in-stock valuation for an open
// year; the frozen closing record for a closed year (nil ClosingSnapshot
// when no record exists — positions stay zero, never live values).
func LoadReportPosition(ctx context.Context, pool *database.Pool, fyID string) (Positions, *ClosingSnapshot, error) {
	s := &Service{pool: pool}
	b, err := s.beginSurface(ctx, fyID, "", true)
	if err != nil {
		return Positions{}, nil, err
	}
	if err := s.runReadBatch(ctx, b.stmts); err != nil {
		return Positions{}, nil, err
	}
	if err := s.finishSurface(ctx, b); err != nil {
		return Positions{}, nil, err
	}
	return b.su.Positions, b.su.Closing, nil
}
