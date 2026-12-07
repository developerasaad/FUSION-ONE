// Copyright (c) 2026 developerasaad
// All rights reserved.

// Integration coverage for the trade-in register (the Exchange page's
// FY-scoped cross-sale view) — a real sale created through the service
// with a trade-in, read back through ListTradeIns with the embed shape the
// cutover frontend renders.
package sales

import (
	"context"
	"fusionone.com/server/internal/domain/financialyear"
	"testing"

	"fusionone.com/server/internal/domain/inventory"
)

func TestTradeInsRegister(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t) // nil in environments without the admin credential — cleanup degrades (fixtures accumulate)
	ctx := context.Background()
	service := NewService(pool, financialyear.NewResolver(pool))
	inventoryService := inventory.NewService(pool, financialyear.NewResolver(pool))
	ownerID := userIDByEmail(t, pool, ownerEmail)
	openFY := yearIDByStatus(t, pool, "open")
	closedFY := yearIDByStatus(t, pool, "closed")
	snap := snapshotFY(t, pool, openFY)

	device := createStockDevice(t, inventoryService, ownerID)
	t.Cleanup(func() { cleanupDevices(t, admin, device.ID) })

	input := saleBase(t, pool, device.ID)
	input.Items[0].SoldPrice = f64(12000)
	input.Paid = f64(2000)
	input.TradeIns = []TradeInInput{{
		Brand: "GoSales", Model: "TradeIn", Imei: nextImei(),
		RamRom: "8/128", Color: "Black", CreditValue: f64(2500), Mrp: f64(4000),
	}}
	result, err := service.Create(ctx, ownerID, input)
	if err != nil {
		t.Fatalf("create sale with trade-in: %v", err)
	}
	t.Cleanup(func() { cleanupSale(t, admin, result.SaleID, snap) })

	// The register for the open year contains the trade-in with its
	// originating sale and the received device's identity.
	openPage, err := service.ListTradeInsPage(ctx, openFY, 1000, "")
	if err != nil {
		t.Fatalf("list trade-ins: %v", err)
	}
	rows := openPage.Items
	if openPage.FY.ID != openFY {
		t.Fatalf("trade-in register must echo its FY context: %+v", openPage.FY)
	}
	var found *TradeInRegisterRow
	for i := range rows {
		if rows[i].SaleID == result.SaleID {
			found = &rows[i]
			break
		}
	}
	if found == nil {
		t.Fatalf("trade-in for sale %s missing from the register (%d rows)", result.SaleID, len(rows))
	}
	if found.CreditValue != 2500 || found.Mrp == nil || *found.Mrp != 4000 {
		t.Fatalf("trade-in values: %+v", found)
	}
	if found.Sale == nil || found.Sale.BillNumber != result.BillNumber || found.Sale.FinancialYearID != openFY {
		t.Fatalf("sale embed: %+v", found.Sale)
	}
	if found.InventoryItem == nil || found.InventoryItem.Brand == nil || *found.InventoryItem.Brand != "GoSales" ||
		found.InventoryItem.Model == nil || *found.InventoryItem.Model != "TradeIn" ||
		found.InventoryItem.Status == nil || *found.InventoryItem.Status != "in_stock" {
		t.Fatalf("device embed: %+v", found.InventoryItem)
	}
	if found.InventoryItemID == "" || found.InventoryItem.ID != found.InventoryItemID {
		t.Fatalf("device linkage: %+v", found)
	}

	// FY scoping: the closed year's register excludes the new trade-in.
	closedPage, err := service.ListTradeInsPage(ctx, closedFY, 1000, "")
	if err != nil {
		t.Fatalf("list closed-year trade-ins: %v", err)
	}
	closedRows := closedPage.Items
	for _, row := range closedRows {
		if row.SaleID == result.SaleID {
			t.Fatal("trade-in leaked into the closed year's register")
		}
	}
}
