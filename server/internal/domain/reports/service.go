// Copyright (c) 2026 developerasaad
// All rights reserved.

// The reports service — the export composition: resolves the effective FY
// and the validated export period, loads ONLY the requested report's data
// through purpose-built queries (aggregate reports reuse the analytics
// query layer; detail reports read the authoritative tables directly
// with the actual requested filters), renders the workbook, and derives
// the store-branded filename. The generic analytics_workspace fold no
// longer participates in any export (REARCH-3).
package reports

import (
	"context"
	"regexp"

	"fusionone.com/server/internal/domain/analytics"
	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

var fyIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
var datePattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

// Service implements the reports domain.
type Service struct {
	pool  *database.Pool
	clock clock.Clock
	fy    *financialyear.Resolver
}

// NewService creates the reports service. The resolver owns effective-FY
// resolution: an absent fy exports the open year (the server-authoritative
// default), an explicit fy is lifecycle-checked.
func NewService(pool *database.Pool, c clock.Clock, fy *financialyear.Resolver) *Service {
	return &Service{pool: pool, clock: c, fy: fy}
}

// ExportedReport is one rendered export: the workbook bytes, the exact
// filename, and the MIME type.
type ExportedReport struct {
	Bytes    []byte
	Filename string
	MimeType string
}

// loadStoreBranding reads the store singleton's report fields.
func (s *Service) loadStoreBranding(ctx context.Context) (StoreBranding, error) {
	var branding StoreBranding
	var name, address, phone *string
	err := s.pool.QueryRow(ctx, `
		SELECT name, address, phone FROM public.store WHERE singleton = 1`).
		Scan(&name, &address, &phone)
	if err != nil {
		if err.Error() == "no rows in result set" {
			return branding, nil
		}
		return branding, err
	}
	branding = StoreBranding{Name: name, Address: address, Phone: phone}
	return branding, nil
}

// resolveExport validates the request, resolves the effective FY, and
// resolves the report's export period (FY-clamped; as-of reports carry
// the FY bounds as the nominal range — their masthead shows the As-of
// line, never a period). Empty windows are rejected.
func (s *Service) resolveExport(ctx context.Context, id ReportID, fyID, presetRaw, from, to, today string) (analytics.FinancialYearLite, analytics.Period, error) {
	info, ok := ReportInfoOf(id)
	if !ok {
		return analytics.FinancialYearLite{}, analytics.Period{}, apperrors.New("REPORT_NOT_FOUND", 404, apperrors.CategoryNotFound,
			"Unknown report id.")
	}
	if fyID != "" && !fyIDPattern.MatchString(fyID) {
		return analytics.FinancialYearLite{}, analytics.Period{}, apperrors.New("FY_INVALID", 400, apperrors.CategoryValidation,
			"fy must be a valid financial year id.")
	}
	if (from != "" && !datePattern.MatchString(from)) || (to != "" && !datePattern.MatchString(to)) {
		return analytics.FinancialYearLite{}, analytics.Period{}, apperrors.New("PERIOD_INVALID", 400, apperrors.CategoryValidation,
			"The custom period bounds must be YYYY-MM-DD.")
	}
	eff, err := s.fy.ResolveEffective(ctx, fyID)
	if err != nil {
		return analytics.FinancialYearLite{}, analytics.Period{}, err
	}
	fy := analytics.FinancialYearLite{
		ID:        eff.FinancialYear.ID,
		StartDate: eff.FinancialYear.StartDate,
		EndDate:   eff.FinancialYear.EndDate,
		Status:    eff.FinancialYear.Status,
	}
	var rangeResolved analytics.DateRange
	if info.DateKind == DateKindAsOf {
		rangeResolved = analytics.DateRange{From: analytics.DateOnly(fy.StartDate), To: analytics.DateOnly(fy.EndDate)}
	} else {
		preset, ok := ParseExportPreset(presetRaw)
		if !ok {
			return analytics.FinancialYearLite{}, analytics.Period{}, apperrors.New("PERIOD_INVALID", 400, apperrors.CategoryValidation,
				"preset must be one of this-month, last-month, financial-year, custom.")
		}
		rangeResolved = ResolveExportPeriod(preset, &fy, analytics.DateRange{From: from, To: to}, today)
	}
	if rangeResolved.From > rangeResolved.To {
		return analytics.FinancialYearLite{}, analytics.Period{}, apperrors.New("PERIOD_EMPTY", 400, apperrors.CategoryValidation,
			"The selected period has no dates inside this financial year.")
	}
	return fy, analytics.Period{Preset: analytics.PresetCustom, DateRange: rangeResolved}, nil
}

// Export resolves one report export. presetRaw/from/to carry the export
// dialog's period selection; an empty window is rejected (the dialog
// disables the export for those).
func (s *Service) Export(ctx context.Context, id ReportID, fyID, presetRaw, from, to string) (ExportedReport, error) {
	today := clock.ISODate(s.clock.BusinessDate())
	ec, err := s.buildDataset(ctx, id, fyID, presetRaw, from, to, today, nowISOString())
	if err != nil {
		return ExportedReport{}, err
	}
	return s.render(id, ec)
}

// ExportForHarness is the deterministic-entry variant the parity harness
// uses (fixed today/generatedAt injectable).
func (s *Service) ExportForHarness(ctx context.Context, id ReportID, fyID, presetRaw, from, to, today, generatedAt string) (ExportedReport, ReportMeta, ReportDataset, error) {
	if today == "" {
		today = clock.ISODate(s.clock.BusinessDate())
	}
	if generatedAt == "" {
		generatedAt = nowISOString()
	}
	ec, err := s.buildDataset(ctx, id, fyID, presetRaw, from, to, today, generatedAt)
	if err != nil {
		return ExportedReport{}, ReportMeta{}, ReportDataset{}, err
	}
	out, err := s.render(id, ec)
	return out, ec.Meta, ec.Dataset, nil
}

// exportContext carries everything the renderer and the filename need.
type exportContext struct {
	Meta     ReportMeta
	Dataset  ReportDataset
	Branding StoreBranding
	FY       analytics.FinancialYearLite
	Range    analytics.DateRange
}

// buildDataset resolves the context, loads ONLY this report's data, and
// assembles its dataset.
func (s *Service) buildDataset(ctx context.Context, id ReportID, fyID, presetRaw, from, to, today, generatedAt string) (*exportContext, error) {
	fy, period, err := s.resolveExport(ctx, id, fyID, presetRaw, from, to, today)
	if err != nil {
		return nil, err
	}
	branding, err := s.loadStoreBranding(ctx)
	if err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	inputs := ReportBuildInputs{
		Store:       branding,
		FY:          &fy,
		Period:      period,
		Today:       today,
		GeneratedAt: generatedAt,
	}
	meta := reportMeta(inputs)

	var dataset ReportDataset
	switch id {
	case BusinessSummary:
		sales, purchases, money, err := analytics.LoadReportAggregates(ctx, s.pool, fy.ID, period.From, period.To)
		if err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
		positions, _, err := analytics.LoadReportPosition(ctx, s.pool, fy.ID)
		if err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
		dataset = buildBusinessSummary(BusinessSummaryData{Sales: sales, Purchases: purchases, Money: money, Positions: positions}, inputs)
	case SalesRegister:
		d, err := LoadSalesRegister(ctx, s.pool, fy.ID, period.From, period.To)
		if err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
		dataset = buildSalesRegister(d, inputs)
	case MoneyRegister:
		d, err := LoadMoneyRegister(ctx, s.pool, fy.ID, period.From, period.To)
		if err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
		dataset = buildMoneyRegister(d, inputs)
	case InventorySnapshot:
		d, err := LoadInventorySnapshot(ctx, s.pool, fy.ID)
		if err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
		dataset = buildInventorySnapshot(d, inputs)
	case InventoryAcquisitions:
		d, err := LoadInventoryAcquisitions(ctx, s.pool, fy.ID, period.From, period.To)
		if err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
		dataset = buildInventoryAcquisitions(d, inputs)
	case PurchaseRegister:
		d, err := LoadPurchaseRegister(ctx, s.pool, fy.ID, period.From, period.To)
		if err != nil {
			return nil, apperrors.InternalError().WithCause(err)
		}
		dataset = buildPurchaseRegister(d, inputs)
	default:
		return nil, apperrors.New("REPORT_NOT_FOUND", 404, apperrors.CategoryNotFound,
			"Unknown report id.")
	}
	return &exportContext{Meta: meta, Dataset: dataset, Branding: branding, FY: fy, Range: period.DateRange}, nil
}

// render renders the workbook and derives the filename.
func (s *Service) render(id ReportID, ec *exportContext) (ExportedReport, error) {
	out := ExportedReport{}
	out.MimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
	info, _ := ReportInfoOf(id)
	bytes, err := RenderWorkbook(ec.Meta, ec.Dataset)
	if err != nil {
		return out, apperrors.New("REPORT_RENDER_FAILED", 500, apperrors.CategoryInternal,
			"The report workbook could not be rendered.").WithCause(err)
	}
	out.Bytes = bytes
	out.Filename = ReportFilename(ec.Branding, info, &ec.FY, ec.Range, ec.Dataset.AsOf)
	return out, nil
}
