// Copyright (c) 2026 developerasaad
// All rights reserved.

// The trade-in register — the Exchange page's cross-sale view: every
// trade-in received in a financial year with its originating sale and the
// device's current identity/status. The reference browser read the
// trade_ins table directly with an inner join on sales and an embedded
// inventory_items row; this endpoint reproduces that row shape exactly.
package sales

import (
	"context"

	"fusionone.com/server/internal/domain/financialyear"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/keyset"
)

// TradeInRegisterRow is one register entry (the PostgREST embed shape the
// frontend renders: relation keys named like the tables).
type TradeInRegisterRow struct {
	ID              string            `json:"id"`
	SaleID          string            `json:"sale_id"`
	InventoryItemID string            `json:"inventory_item_id"`
	CreditValue     float64           `json:"credit_value"`
	Mrp             *float64          `json:"mrp"`
	Sale            *TradeInSaleEmbed `json:"sales"`
	InventoryItem   *TradeInItemEmbed `json:"inventory_items"`
}

// TradeInSaleEmbed is the originating sale (the !inner join target).
type TradeInSaleEmbed struct {
	ID              string `json:"id"`
	BillNumber      string `json:"bill_number"`
	FinancialYearID string `json:"financial_year_id"`
}

// TradeInItemEmbed is the device's identity and current status.
type TradeInItemEmbed struct {
	ID     string  `json:"id"`
	Status *string `json:"status"`
	Brand  *string `json:"brand"`
	Model  *string `json:"model"`
	Imei   *string `json:"imei"`
	RamRom *string `json:"ram_rom"`
	Color  *string `json:"color"`
}

// TradeInsPage is the bounded, server-paginated trade-in register.
type TradeInsPage struct {
	Items []TradeInRegisterRow    `json:"items"`
	Page  keyset.PageInfo         `json:"page"`
	FY    financialyear.FYContext `json:"fy"`
}

// ListTradeInsPage returns one bounded page of the trade-in register for
// the effective financial year, newest first (trade_ins.id DESC — the
// reference ordering). explicitFY is optional user intent: absent → the
// open year; a closed-year id → the explicit historical context.
func (s *Service) ListTradeInsPage(ctx context.Context, explicitFY string, limit int, cursor string) (*TradeInsPage, error) {
	eff, err := s.fy.ResolveEffective(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	limit = keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)
	parts, ok := keyset.Decode(cursor, 1)
	if !ok {
		return nil, requestInvalid("The trade-in cursor is invalid.")
	}
	args := []any{eff.FinancialYear.ID, limit + 1}
	keysetPred := ""
	if parts != nil {
		args = append(args, parts[0])
		keysetPred = ` AND t.id < $3::uuid`
	}

	rows, err := s.pool.Query(ctx, `
                SELECT t.id, t.sale_id, t.inventory_item_id, t.credit_value, t.mrp,
                       s.id, s.bill_number, s.financial_year_id,
                       i.id, i.status, i.brand, i.model, i.imei, i.ram_rom, i.color
                  FROM public.trade_ins t
                  JOIN public.sales s ON s.id = t.sale_id
                  LEFT JOIN public.inventory_items i ON i.id = t.inventory_item_id
                 WHERE s.financial_year_id = $1`+keysetPred+`
                 ORDER BY t.id DESC
                 LIMIT $2`, args...)
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	defer rows.Close()

	out := []TradeInRegisterRow{}
	fetched := 0
	for rows.Next() {
		var row TradeInRegisterRow
		row.Sale = &TradeInSaleEmbed{}
		row.InventoryItem = &TradeInItemEmbed{}
		if err := rows.Scan(
			&row.ID, &row.SaleID, &row.InventoryItemID, &row.CreditValue, &row.Mrp,
			&row.Sale.ID, &row.Sale.BillNumber, &row.Sale.FinancialYearID,
			&row.InventoryItem.ID, &row.InventoryItem.Status, &row.InventoryItem.Brand,
			&row.InventoryItem.Model, &row.InventoryItem.Imei, &row.InventoryItem.RamRom,
			&row.InventoryItem.Color,
		); err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
		fetched++
		if len(out) < limit {
			out = append(out, row)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	page := keyset.PageInfo{}
	if fetched > limit && len(out) > 0 {
		page = keyset.Finalize(fetched, limit, out[len(out)-1].ID)
	}
	return &TradeInsPage{Items: out, Page: page, FY: eff.Context()}, nil
}
