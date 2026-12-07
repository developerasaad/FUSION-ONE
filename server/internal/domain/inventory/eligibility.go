// Copyright (c) 2026 developerasaad
// All rights reserved.

// Purchase eligibility: the database-authoritative eligible-device list
// for the Add-to-Purchase action (the list_purchase_eligible_items port,
// migrations 0020/0022). A device is eligible exactly when no lineage
// member is a trade-in or carries ANY purchase_items row (active or
// cancelled) — i.e. its acquisition is not yet documented on a supplier
// bill. Eligible in stock AND sold; buybacks are new distinct
// acquisitions and enter the list like any other manual device.
package inventory

import (
	"context"
)

// EligibleRow is one eligible device (the RPC's return shape).
type EligibleRow struct {
	ID               string  `json:"id"`
	Brand            string  `json:"brand"`
	Model            string  `json:"model"`
	Imei             string  `json:"imei"`
	RamRom           *string `json:"ram_rom"`
	Color            *string `json:"color"`
	PurchasePrice    float64 `json:"purchase_price"`
	BaseSellingPrice float64 `json:"base_selling_price"`
	Status           string  `json:"status"`
}

// ListPurchaseEligible returns the eligible devices: the global set by
// default (the product always calls it with a NULL scope — canonical
// devices from ANY acquisition year), optionally narrowed to one
// acquisition year. Ordered newest acquisition first.
func (s *Service) ListPurchaseEligible(ctx context.Context, financialYearID string) ([]EligibleRow, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT i.id, i.brand, i.model, i.imei, i.ram_rom, i.color,
		       i.purchase_price, i.base_selling_price, i.status
		  FROM public.inventory_items i
		 WHERE ($1::uuid IS NULL OR i.financial_year_id = $1::uuid)
		   AND i.source = 'purchase'
		   AND NOT (
		     i.source = 'trade_in'
		     OR EXISTS (SELECT 1 FROM public.purchase_items pi WHERE pi.inventory_item_id = i.id)
		   )
		 ORDER BY i.created_at DESC, i.id`,
		uuidOrNull(financialYearID))
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	items := make([]EligibleRow, 0)
	for rows.Next() {
		var r EligibleRow
		if err := rows.Scan(&r.ID, &r.Brand, &r.Model, &r.Imei, &r.RamRom, &r.Color,
			&r.PurchasePrice, &r.BaseSellingPrice, &r.Status); err != nil {
			return nil, internal(err)
		}
		items = append(items, r)
	}
	return items, rows.Err()
}
