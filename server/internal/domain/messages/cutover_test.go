// Copyright (c) 2026 developerasaad
// All rights reserved.

// Integration coverage for the frontend-cutover read surface: the settings
// GET, the message-jobs register/detail reads, the reminder-config GET,
// and the QR image upload — the endpoints the browser history views and
// the payment-details panel consume.
package messages

import (
	"context"
	"strings"
	"testing"
	"time"

	"fusionone.com/server/internal/integrations/objectstorage"
	apperrors "fusionone.com/server/internal/platform/errors"
)

func TestHistorySettingsRead(t *testing.T) {
	pool := connectPool(t)
	svc := unconfiguredService(t, pool)
	ctx := context.Background()

	// Missing row → all-false defaults (the reference browser read the
	// singleton directly and defaulted the same way).
	settings, err := svc.ReadMessageSettings(ctx)
	if err != nil {
		t.Fatalf("read settings: %v", err)
	}
	if settings.AutoSendSale || settings.AutoSendPurchase || settings.AutoSendProforma ||
		settings.AutoSendReceiptIn || settings.AutoSendReceiptOut {
		t.Fatalf("expected default settings, got %+v", settings)
	}

	// Upsert one switch → the read reflects it.
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.message_settings`)
	})
	if _, err := svc.UpdateMessageSettings(ctx, SettingsPatch{AutoSendSale: boolPtr(true)}); err != nil {
		t.Fatalf("update settings: %v", err)
	}
	settings, err = svc.ReadMessageSettings(ctx)
	if err != nil || !settings.AutoSendSale {
		t.Fatalf("settings after update: %+v err=%v", settings, err)
	}
}

func TestHistoryJobsRegister(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	ctx := context.Background()

	fixtureA := insertSaleFixture(t, admin, 1000, "active")
	fixtureB := insertSaleFixture(t, admin, 2000, "active")
	jobA, err := svc.insertJob(ctx, map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixtureA.saleID})
	if err != nil || !jobA.Created {
		t.Fatalf("insert jobA: %v", err)
	}
	jobB, err := svc.insertJob(ctx, map[string]any{
		"job_type": "invoice_send", "trigger_source": "automatic", "sale_id": fixtureB.saleID})
	if err != nil || !jobB.Created {
		t.Fatalf("insert jobB: %v", err)
	}

	// Register: newest first, full semantic rows.
	jobs, err := svc.ListMessageJobs(ctx, JobsFilter{})
	if err != nil {
		t.Fatalf("list jobs: %v", err)
	}
	if len(jobs) < 2 || jobs[0].ID != jobB.Job.ID || jobs[1].ID != jobA.Job.ID {
		t.Fatalf("register order/content: %d rows, first=%v", len(jobs), jobs[0].ID)
	}
	row := jobs[1]
	if row.JobType != "invoice_send" || row.TriggerSource != "manual" ||
		row.SaleID == nil || *row.SaleID != fixtureA.saleID ||
		row.Status != StatusPending || row.MaxAttempts == 0 || row.Attempts != 0 {
		t.Fatalf("job row contract: %+v", row)
	}

	// Status filter.
	jobs, err = svc.ListMessageJobs(ctx, JobsFilter{Statuses: []string{StatusSucceeded}})
	if err != nil {
		t.Fatalf("list filtered: %v", err)
	}
	if len(jobs) != 0 {
		t.Fatalf("status filter must exclude pending rows, got %d", len(jobs))
	}
	jobs, err = svc.ListMessageJobs(ctx, JobsFilter{Statuses: []string{StatusPending}})
	if err != nil || len(jobs) < 2 {
		t.Fatalf("pending filter: %d err=%v", len(jobs), err)
	}

	// Keyset pagination: strictly before jobB's created_at excludes jobB.
	jobs, err = svc.ListMessageJobs(ctx, JobsFilter{Before: &jobB.Job.CreatedAt})
	if err != nil {
		t.Fatalf("keyset list: %v", err)
	}
	for _, j := range jobs {
		if j.ID == jobB.Job.ID {
			t.Fatal("keyset pagination must exclude the boundary row")
		}
		if j.ID == jobA.Job.ID {
			return // found the older row — done
		}
	}
	t.Fatal("keyset pagination lost the older row")

	// Reference filter scopes to one document.
	jobs, err = svc.ListMessageJobs(ctx, JobsFilter{RefColumn: "sale_id", RefValue: fixtureA.saleID, Limit: 10})
	if err != nil {
		t.Fatalf("ref filter: %v", err)
	}
	if len(jobs) != 1 || jobs[0].ID != jobA.Job.ID {
		t.Fatalf("ref filter result: %+v", jobs)
	}

	// Invalid filters are rejected.
	if _, err := svc.ListMessageJobs(ctx, JobsFilter{Statuses: []string{"bogus"}}); apperrors.Is(err, "API_REQUEST_INVALID") == false {
		t.Fatalf("invalid status must be rejected, got %v", err)
	}
	if _, err := svc.ListMessageJobs(ctx, JobsFilter{RefColumn: "evil_column", RefValue: "x"}); apperrors.Is(err, "API_REQUEST_INVALID") == false {
		t.Fatalf("invalid ref column must be rejected, got %v", err)
	}
}

func TestHistoryJobDetail(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	ctx := context.Background()

	fixture := insertSaleFixture(t, admin, 1500, "active")
	job, err := svc.insertJob(ctx, map[string]any{
		"job_type": "reminder", "trigger_source": "automatic", "sale_id": fixture.saleID})
	if err != nil || !job.Created {
		t.Fatalf("insert: %v", err)
	}

	// One delivery attempt row for the timeline.
	if _, err := admin.Exec(ctx, `
		INSERT INTO public.message_deliveries (job_id, attempt_number, local_correlation_id, recipient, status)
		VALUES ($1, 1, 'corr-test-1', $2, 'sent')`, job.Job.ID, fixture.phone); err != nil {
		t.Fatalf("delivery insert: %v", err)
	}

	view, deliveries, err := svc.ReadMessageJob(ctx, job.Job.ID)
	if err != nil {
		t.Fatalf("read job: %v", err)
	}
	if view.ID != job.Job.ID || view.JobType != "reminder" || view.TriggerSource != "automatic" {
		t.Fatalf("job view: %+v", view)
	}
	if len(deliveries) != 1 || deliveries[0].AttemptNumber != 1 || deliveries[0].Status != "sent" ||
		deliveries[0].Recipient != fixture.phone || deliveries[0].Wamid != nil {
		t.Fatalf("delivery view: %+v", deliveries)
	}

	// Missing job → 404 envelope code.
	if _, _, err := svc.ReadMessageJob(ctx, "00000000-0000-4000-8000-000000000000"); apperrors.Is(err, "API_NOT_FOUND") == false {
		t.Fatalf("missing job must 404, got %v", err)
	}
}

func TestHistoryReminderConfigRead(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	svc := unconfiguredService(t, pool)
	ctx := context.Background()

	fixture := insertSaleFixture(t, admin, 3000, "active")

	// Absent → nil (the dialog renders the unconfigured state).
	config, err := svc.ReadReminderConfig(ctx, fixture.saleID)
	if err != nil || config != nil {
		t.Fatalf("absent config: %+v err=%v", config, err)
	}

	// After the standard upsert → the row shape the frontend renders.
	result, err := svc.upsertReminderConfig(ctx, fixture.saleID, true, 7, 5)
	if err != nil {
		t.Fatalf("upsert reminder: %v", err)
	}
	config, err = svc.ReadReminderConfig(ctx, fixture.saleID)
	if err != nil || config == nil {
		t.Fatalf("read reminder: %+v err=%v", config, err)
	}
	if !config.Enabled || config.FrequencyDays != 7 || config.MaxReminders != 5 ||
		config.RemindersSent != 0 || config.SaleID != fixture.saleID {
		t.Fatalf("reminder contract: %+v", config)
	}
	if result.Config.SaleID != fixture.saleID {
		t.Fatalf("upsert result: %+v", result)
	}
}

func TestPaymentQrUpload(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	storage := testStorage(t)
	if storage == nil {
		t.Skip("SUPABASE storage credentials required")
	}
	svc := testService(t, pool, newMetaSimulator(t), storage)
	ctx := context.Background()

	// Start from a configured baseline so the replacement path is exercised.
	previousPath := configurePaymentDetails(t, svc, storage, "fusiongadget@upi")

	qrPNG := []byte{
		0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
		0, 0, 0, 13, 'I', 'H', 'D', 'R', 0, 0, 0, 20, 'I', 'D', 'A', 'T',
	}

	// Validation gates.
	if _, err := svc.uploadPaymentQr(ctx, qrPNG, "image/gif"); apperrors.Is(err, "PAYMENT_DETAILS_INVALID") == false {
		t.Fatalf("gif must be rejected, got %v", err)
	}
	if _, err := svc.uploadPaymentQr(ctx, nil, "image/png"); apperrors.Is(err, "PAYMENT_DETAILS_INVALID") == false {
		t.Fatalf("empty file must be rejected, got %v", err)
	}
	if _, err := svc.uploadPaymentQr(ctx, make([]byte, qrUploadMaxBytes+1), "image/png"); apperrors.Is(err, "PAYMENT_DETAILS_INVALID") == false {
		t.Fatalf("oversize must be rejected, got %v", err)
	}

	// Successful upload: the view reports the new asset; the settings row
	// carries the fresh versioned path (never the previous one).
	view, err := svc.uploadPaymentQr(ctx, qrPNG, "image/png")
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	if !view.QrConfigured || view.QrPreviewURL == nil {
		t.Fatalf("view after upload: %+v", view)
	}
	var stored string
	if err := pool.QueryRow(ctx,
		`SELECT payment_qr_storage_path FROM public.message_settings WHERE singleton = 1`).Scan(&stored); err != nil {
		t.Fatalf("settings row: %v", err)
	}
	if stored == previousPath || !strings.HasPrefix(stored, "qr-") || !strings.HasSuffix(stored, ".png") {
		t.Fatalf("stored path must be a fresh qr-*.png key, got %q", stored)
	}
	t.Cleanup(func() {
		_ = storage.Delete(context.Background(), "payment-qr", stored)
	})

	// The superseded object is cleaned up by the update path (best-effort
	// delete); verify it is gone.
	if data, err := storageDownloadForTest(storage, previousPath); err == nil && len(data) > 0 {
		t.Fatal("the superseded QR object must be removed after replacement")
	}
}

func storageDownloadForTest(storage objectstorage.Storage, key string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return storage.Get(ctx, "payment-qr", key)
}
