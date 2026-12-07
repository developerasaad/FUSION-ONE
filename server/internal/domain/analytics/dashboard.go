// Copyright (c) 2026 developerasaad
// All rights reserved.

// The dashboard contract (REARCH-3): the dashboard is a real-time read —
// purpose-built SQL computes every figure from current authoritative
// rows at request time (today/this-month FILTER sums, the global
// in-stock valuation, the as-at outstanding position, and a
// recent-activity preview bounded IN PostgreSQL). Nothing is persisted;
// the retired whole-fold derivation (DeriveDashboard) exists only as the
// temporary parity oracle until its deletion.
package analytics

import (
	"fusionone.com/server/internal/domain/financialyear"
)

// DashboardMetrics is the dashboard KPI contract.
type DashboardMetrics struct {
	InStockCount           int     `json:"inStockCount"`
	TotalStockValue        float64 `json:"totalStockValue"`
	TotalStockSellingValue float64 `json:"totalStockSellingValue"`
	StockPotentialMargin   float64 `json:"stockPotentialMargin"`
	TodaySales             float64 `json:"todaySales"`
	ThisMonthSales         float64 `json:"thisMonthSales"`
	TodayPurchases         float64 `json:"todayPurchases"`
	ThisMonthPurchases     float64 `json:"thisMonthPurchases"`
	TotalDuesToReceive     float64 `json:"totalDuesToReceive"`
	TotalPayables          float64 `json:"totalPayables"`
}

// DashboardActivity is one entry of the dashboard's Recent Activity preview.
type DashboardActivity struct {
	Kind       string  `json:"kind"` // sale | purchase | payment_in | payment_out
	BillNumber *string `json:"billNumber"`
	PartyName  *string `json:"partyName"`
	Amount     float64 `json:"amount"`
	Date       string  `json:"date"`
}

// DashboardData is the dashboard response contract.
type DashboardData struct {
	FY             financialyear.FYContext `json:"fy"`
	Metrics        DashboardMetrics        `json:"metrics"`
	RecentActivity []DashboardActivity     `json:"recentActivity"`
}

// RecentActivityLimit is how many events the preview shows.
const RecentActivityLimit = 5
