// Copyright (c) 2026 developerasaad
// All rights reserved.

package messages

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/database"
)

// testR2Config assembles the R2 configuration from server/.env (the same
// environment the dev server reads).
func testR2Config(t *testing.T) objectstorage.R2Config {
	t.Helper()
	return objectstorage.R2Config{
		AccountID:       serverEnvValue(t, "R2_ACCOUNT_ID"),
		AccessKeyID:     serverEnvValue(t, "R2_ACCESS_KEY_ID"),
		SecretAccessKey: serverEnvValue(t, "R2_SECRET_ACCESS_KEY"),
		PrivateBucket:   serverEnvValue(t, "R2_PRIVATE_BUCKET"),
		PublicBucket:    serverEnvValue(t, "R2_PUBLIC_BUCKET"),
		PublicBaseURL:   serverEnvValue(t, "R2_PUBLIC_BASE_URL"),
	}
}

// testStorage builds the R2 object-storage client when configured (the
// same wiring the dev server uses).
func testStorage(t *testing.T) objectstorage.Storage {
	t.Helper()
	cfg := testR2Config(t)
	if !cfg.Configured() {
		return nil
	}
	if cfg.PrivateBucket == "" {
		cfg.PrivateBucket = objectstorage.DefaultPrivateBucket
	}
	return objectstorage.NewR2Client(cfg)
}

// paymentQRTestBucket is the private bucket the QR tests write into
// (mirrors the dev server wiring: private bucket + payment-qr/ prefix).
func paymentQRTestBucket(t *testing.T) string {
	t.Helper()
	bucket := serverEnvValue(t, "R2_PRIVATE_BUCKET")
	if bucket == "" {
		bucket = objectstorage.DefaultPrivateBucket
	}
	return bucket
}

// qrFullKey prefixes a bare business key with the payment-qr namespace.
func qrFullKey(path string) string { return "payment-qr/" + path }

// paymentQRTestLocation mirrors the dev server wiring: the private bucket
// with the payment-qr/ key prefix (the location owns the namespace).
func paymentQRTestLocation(t *testing.T) objectstorage.Location {
	return objectstorage.Location{Bucket: paymentQRTestBucket(t), Prefix: "payment-qr/"}
}

// configurePaymentDetails installs the payment-details configuration with a
// REAL QR object in the private payment-qr bucket (upload → save), returning
// the storage paths for cleanup.
func configurePaymentDetails(t *testing.T, svc *Service, storage objectstorage.Storage, upiID string) (path string) {
	t.Helper()
	ctx := context.Background()
	path = fmt.Sprintf("qr/test-%d.png", time.Now().UnixNano())
	qrPNG := []byte{
		0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, // PNG magic bytes
		0, 0, 0, 13, 'I', 'H', 'D', 'R',
	}
	if err := storage.Put(ctx, paymentQRTestBucket(t), qrFullKey(path), qrPNG, "image/png"); err != nil {
		t.Fatalf("qr upload: %v", err)
	}
	t.Cleanup(func() { _ = storage.Delete(context.Background(), paymentQRTestBucket(t), qrFullKey(path)) })
	view, err := svc.updatePaymentDetails(ctx, PaymentDetailsPatch{
		Enabled:       boolPtr(true),
		UpiID:         strPtrP(upiID),
		QrStoragePath: strPtrP(path),
	})
	if err != nil {
		t.Fatalf("payment details save: %v", err)
	}
	t.Cleanup(func() {
		_, _ = storageOrServicePool(svc).Exec(context.Background(), `DELETE FROM public.message_settings`)
	})
	if !view.Enabled || view.UpiID == nil || *view.UpiID != upiID || !view.QrConfigured {
		t.Fatalf("payment details not enabled: %+v", view)
	}
	if view.QrPreviewURL == nil || !strings.Contains(*view.QrPreviewURL, "payment-qr") {
		t.Fatalf("preview URL missing or wrong namespace: %+v", view.QrPreviewURL)
	}
	return path
}

func boolPtr(b bool) *bool     { return &b }
func strPtrP(s string) *string { return &s }

// ─── Golden path executor → simulator → wamid → awaiting (payable variant) ──

func TestGoldenPathExecutorPayableVariant(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	storage := testStorage(t)
	if storage == nil {
		t.Skip("R2 storage credentials required for the payable golden path")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, storage)

	// Payment details configured + sale active with due>0 → payable variant.
	configurePaymentDetails(t, svc, storage, "fusiongadget@upi")
	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, err := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID})
	if err != nil || !result.Created {
		t.Fatalf("insert: %v", err)
	}
	claimed, claimErr := svc.claimExactJob(context.Background(), result.Job.ID)
	if claimErr != nil || claimed == nil {
		t.Fatalf("claim: %v", claimErr)
	}
	outcome := svc.RunClaimedJob(claimed, LaneStandard, -1)
	if outcome.Outcome != OutcomeSubmitted {
		t.Fatalf("expected submitted, got %+v (status %s)", outcome, outcome.Status)
	}
	if outcome.Status != StatusAwaitingDelivery && outcome.Status != "awaiting_delivery" {
		t.Fatalf("expected awaiting_delivery status, got %q", outcome.Status)
	}

	// The template send carried the payable variant + quick-reply + media.
	last := sim.lastMessage()
	body := last.Body
	tpl, _ := body["template"].(map[string]any)
	if name, _ := tpl["name"].(string); name != "fusionone_sale_invoice_payable_v1" {
		t.Fatalf("payable variant must be chosen, got %q", name)
	}
	components, _ := tpl["components"].([]any)
	if len(components) != 3 {
		t.Fatalf("payable send must include the quick-reply button component, got %d components", len(components))
	}
	media, _ := sim.captured()
	if media != 1 {
		t.Fatalf("one media upload expected before the send, got %d", media)
	}
	if len(sim.mediaUploads) != 1 || sim.mediaUploads[0].Product != "whatsapp" || sim.mediaUploads[0].MimeType != "application/pdf" || sim.mediaUploads[0].Bytes == 0 {
		t.Fatalf("media upload must follow the official multipart contract (file/type/messaging_product), got %+v", sim.mediaUploads)
	}

	// Job coupling: awaiting_delivery + wamid persisted on the delivery.
	job, _ := svc.getMessageJob(context.Background(), result.Job.ID)
	if job.Status != StatusAwaitingDelivery {
		t.Fatalf("job must be awaiting_delivery, got %s", job.Status)
	}
	deliveries, _ := svc.listDeliveriesForJob(context.Background(), result.Job.ID)
	if len(deliveries) != 1 || deliveries[0].Wamid == nil || *deliveries[0].Wamid == "" {
		t.Fatalf("wamid must be persisted, got %+v", deliveries)
	}
	if deliveries[0].Status != DeliveryAccepted {
		t.Fatalf("delivery must be accepted after wamid, got %s", deliveries[0].Status)
	}

	// The delivered callback heals/completes the job (the monotonic reducer).
	_, err = svc.advanceDelivery(context.Background(), deliveries[0].ID, DeliveryDelivered, "", *deliveries[0].Wamid, nil)
	if err != nil {
		t.Fatalf("delivered advance: %v", err)
	}
	job, _ = svc.getMessageJob(context.Background(), result.Job.ID)
	if job.Status != StatusSucceeded {
		t.Fatalf("delivered must complete the job, got %s", job.Status)
	}
}

func TestGoldenPathExecutorFullyPaidNonPayable(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	storage := testStorage(t)
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, storage)

	// Fully-paid sale → non-payable, NO button.
	fixture := insertSaleFixture(t, admin, 0, "active")
	result, _ := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID})
	claimed, claimErr := svc.claimExactJob(context.Background(), result.Job.ID)
	if claimErr != nil || claimed == nil {
		t.Fatalf("claim: %v", claimErr)
	}
	outcome := svc.RunClaimedJob(claimed, LaneStandard, -1)
	if outcome.Outcome != OutcomeSubmitted {
		t.Fatalf("expected submitted, got %+v", outcome)
	}
	last := sim.lastMessage()
	tpl, _ := last.Body["template"].(map[string]any)
	if name, _ := tpl["name"].(string); name != "fusionone_sale_invoice_v1" {
		t.Fatalf("fully-paid must use the non-payable variant, got %q", name)
	}
	components, _ := tpl["components"].([]any)
	if len(components) != 2 {
		t.Fatalf("non-payable send must NOT include the button component, got %d", len(components))
	}
}

func TestGoldenPathExecutorUnconfiguredPaymentDetailsNonPayable(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, nil) // no storage → payment details unconfigured

	fixture := insertSaleFixture(t, admin, 7500, "active")
	result, _ := svc.insertJob(context.Background(), map[string]any{
		"job_type": "invoice_send", "trigger_source": "manual", "sale_id": fixture.saleID})
	claimed, claimErr := svc.claimExactJob(context.Background(), result.Job.ID)
	if claimErr != nil || claimed == nil {
		t.Fatalf("claim: %v", claimErr)
	}
	outcome := svc.RunClaimedJob(claimed, LaneStandard, -1)
	if outcome.Outcome != OutcomeSubmitted {
		t.Fatalf("expected submitted, got %+v", outcome)
	}
	last := sim.lastMessage()
	tpl, _ := last.Body["template"].(map[string]any)
	if name, _ := tpl["name"].(string); name != "fusionone_sale_invoice_v1" {
		t.Fatalf("unconfigured payment details must fall back to non-payable, got %q", name)
	}
	components, _ := tpl["components"].([]any)
	if len(components) != 2 {
		t.Fatalf("unconfigured payment details must not show a dead Pay now button, got %d components", len(components))
	}
}

func seedInboundEvent(t *testing.T, pool *database.Pool, sender, eventType, textOrPayload string) {
	t.Helper()
	seedInboundEventOnPool(t, pool, sender, eventType, textOrPayload)
}

func seedInboundEventOnPool(t *testing.T, pool *database.Pool, sender, eventType, payload string) {
	t.Helper()
	ctx := context.Background()
	dedupe := fmt.Sprintf("seed:%s:%s:%d", sender, eventType, time.Now().UnixNano())
	normalized := fmt.Sprintf(`{"paymentAlias":"qr","timestamp":%q, "bodyLength":2}`, "2026-10-31T00:00:00Z")
	if eventType == EventInboundButton {
		normalized = fmt.Sprintf(`{"buttonText":"Pay now","buttonPayload":%q,"timestamp":"2026-10-31T00:00:00Z"}`, PayNowActionPayload)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.message_webhook_events (dedupe_key, event_type, sender_wa_id, normalized_payload, status)
		VALUES ($1, $2, $3, $4, 'processed')`, dedupe, eventType, sender, normalized); err != nil {
		t.Fatalf("seed inbound event: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.message_webhook_events WHERE dedupe_key = $1`, dedupe)
	})
}

// ─── Payment details: request path + execution + Pay Now round trip ─────────

func TestPaymentDetailsRequestPathAndDedupe(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	storage := testStorage(t)
	if storage == nil {
		t.Skip("R2 storage credentials required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, storage)
	recipient := uniquePhone()

	// Unconfigured → not_configured (no durable work).
	outcome, err := svc.requestPaymentDetails(context.Background(), PaymentDetailsRequestInput{
		RecipientPhone: recipient, Source: "pay_now"})
	if err != nil {
		t.Fatalf("request: %v", err)
	}
	if outcome.Kind != "not_configured" {
		t.Fatalf("expected not_configured, got %s", outcome.Kind)
	}

	// Configure; manual send outside the window → window_closed.
	configurePaymentDetails(t, svc, storage, "fusiongadget@upi")
	outcome, err = svc.requestPaymentDetails(context.Background(), PaymentDetailsRequestInput{
		RecipientPhone: recipient, Source: "manual"})
	if err != nil {
		t.Fatalf("manual request: %v", err)
	}
	if outcome.Kind != "window_closed" {
		t.Fatalf("manual outside the window must be window_closed, got %s", outcome.Kind)
	}

	// Inbound opens the window: seed a durable inbound event for the recipient.
	seedInboundEvent(t, pool, recipient, EventInboundButton, "pay-now-seed-"+recipient)
	outcome, err = svc.requestPaymentDetails(context.Background(), PaymentDetailsRequestInput{
		RecipientPhone: recipient, Source: "manual"})
	if err != nil {
		t.Fatalf("manual in-window request: %v", err)
	}
	if outcome.Kind != "created" {
		t.Fatalf("expected created, got %s (%+v)", outcome.Kind, outcome)
	}
	firstJob := outcome.JobID

	// Customer-initiated within 24h → suppressed by the duplicate rule.
	outcome, err = svc.requestPaymentDetails(context.Background(), PaymentDetailsRequestInput{
		RecipientPhone: recipient, Source: "pay_now"})
	if err != nil {
		t.Fatalf("pay_now request: %v", err)
	}
	if outcome.Kind != "suppressed" || outcome.JobID != firstJob {
		t.Fatalf("expected suppressed on the ACTIVE job, got %+v", outcome)
	}

	// Distinct recipients do not interfere.
	other := uniquePhone()
	seedInboundEvent(t, pool, other, EventInboundText, "qr")
	outcome, err = svc.requestPaymentDetails(context.Background(), PaymentDetailsRequestInput{
		RecipientPhone: other, Source: "inbound_alias"})
	if err != nil || outcome.Kind != "created" {
		t.Fatalf("distinct recipient must create, got %+v err=%v", outcome, err)
	}

	// Invalid recipient → invalid_recipient.
	outcome, _ = svc.requestPaymentDetails(context.Background(), PaymentDetailsRequestInput{
		RecipientPhone: "12345", Source: "pay_now"})
	if outcome.Kind != "invalid_recipient" {
		t.Fatalf("expected invalid_recipient, got %s", outcome.Kind)
	}

	// Isolation: this test's durable jobs must not leak into later suites'
	// runtimes (the shared due queue would claim them under the changed
	// settings state).
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.message_jobs WHERE job_type='payment_details' AND recipient_wa_id IN ($1, $2)`, recipient, other)
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.message_deliveries WHERE job_id IN (SELECT id FROM public.message_jobs WHERE job_type='payment_details' AND recipient_wa_id IN ($1, $2))`, recipient, other)
	})
}

// ─── Payment details execution composition + ONE image-by-link send ─────────

func TestPaymentDetailsExecutionImageByLink(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	storage := testStorage(t)
	if storage == nil {
		t.Skip("R2 storage credentials required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, storage)

	// A party with outstanding dues; the recipient = that party's phone.
	fixture := insertSaleFixture(t, admin, 4250, "active")
	recipient := fixture.phone
	configurePaymentDetails(t, svc, storage, "fusiongadget@upi")
	seedInboundEventOnPool(t, pool, recipient, EventInboundText, "qr")

	outcome, err := svc.requestPaymentDetails(context.Background(), PaymentDetailsRequestInput{
		RecipientPhone: recipient, Source: "inbound_alias"})
	if err != nil || outcome.Kind != "created" {
		t.Fatalf("request: %+v err=%v", outcome, err)
	}
	claimedJob := &MessageJobRow{ID: outcome.JobID, JobType: JobTypePaymentDetails, RecipientWaID: &recipient, TriggerSource: TriggerSystem}
	if _, err := pool.Exec(context.Background(), `UPDATE public.message_jobs SET run_at = now() WHERE id = $1`, outcome.JobID); err != nil {
		t.Fatalf("pull due: %v", err)
	}
	claimedJob, claimErr := svc.claimExactJob(context.Background(), outcome.JobID)
	if claimErr != nil || claimedJob == nil {
		t.Fatalf("claim: %v", claimErr)
	}
	run := svc.RunClaimedJob(claimedJob, LaneStandard, -1)
	if run.Outcome != OutcomeSubmitted {
		t.Fatalf("expected submitted, got %+v", run)
	}
	last := sim.lastMessage()
	if last.Body["type"] != "image" {
		t.Fatalf("payment details must be ONE free-form image message, got %+v", last.Body["type"])
	}
	image, _ := last.Body["image"].(map[string]any)
	if link, _ := image["link"].(string); !strings.Contains(link, "payment-qr") {
		t.Fatalf("image link must be the transient signed QR URL, got %q", link)
	}
	if caption, _ := image["caption"].(string); !strings.Contains(caption, "Pay by UPI — scan QR or use:\nfusiongadget@upi") {
		t.Fatalf("caption must carry the UPI header, got %q", caption)
	}
	if !strings.Contains(captionOf(image), "SAL-T") || !strings.Contains(captionOf(image), "Total · ₹") {
		t.Fatalf("caption must carry the outstanding rows and total, got %q", captionOf(image))
	}
	if last.Body["biz_opaque_callback_data"] == nil {
		t.Fatal("free-form send must carry the local correlation id as biz_opaque")
	}
	// The attempt row exists with the correlation persisted.
	deliveries, _ := svc.listDeliveriesForJob(context.Background(), outcome.JobID)
	if len(deliveries) != 1 {
		t.Fatalf("one attempt expected, got %d", len(deliveries))
	}
	if deliveries[0].LogicalTemplateKey != nil {
		t.Fatalf("payment details attempts carry no template fields, got %+v", deliveries[0].LogicalTemplateKey)
	}
}

func captionOf(image map[string]any) string {
	c, _ := image["caption"].(string)
	return c
}

// ─── Pay Now complete round trip (webhook → requestPaymentDetails → job) ────

func TestPayNowWebhookRoundTrip(t *testing.T) {
	pool := connectPool(t)
	admin := fixtureAdmin(t)
	if admin == nil {
		t.Skip("admin credential required")
	}
	storage := testStorage(t)
	if storage == nil {
		t.Skip("R2 storage credentials required")
	}
	sim := newMetaSimulator(t)
	svc := testService(t, pool, sim, storage)
	configurePaymentDetails(t, svc, storage, "fusiongadget@upi")

	recipient := uniquePhone()
	body := fmt.Sprintf(`{"object":"whatsapp_business_account","entry":[{"changes":[{"value":{
	  "metadata":{"display_phone_number":"+91 99999 00001","phone_number_id":"phone-1"},
	  "messages":[{"id":"msg-pay-%d","from":%q,"timestamp":"1792393780","type":"button",
	   "button":{"text":"Pay now","payload":"payment_details"},"context":{"id":"wamid-origin-1"}}]}}]}]}`,
		time.Now().UnixNano(), recipient)
	events := NormalizeWebhookBody([]byte(body))
	if len(events) != 1 || events[0].EventType != EventInboundButton {
		t.Fatalf("expected one inbound button event, got %+v", events)
	}
	inserted, err := svc.PersistWebhookEvents(context.Background(), events)
	if err != nil || inserted.Inserted != 1 {
		t.Fatalf("persist: %+v err=%v", inserted, err)
	}
	// The processor processes the committed event: Pay Now → requestPaymentDetails.
	processed := processOneEvent(svc, &inboxEventRow{
		ID: inserted.InsertedIDs[0], EventType: EventInboundButton, Wamid: "", Sender: recipient,
		Payload: events[0].Payload, Status: "processing", Attempts: 0,
	})
	if processed != nil {
		t.Fatalf("pay now processing must succeed, got %v", processed)
	}
	// A durable payment_details job exists for the recipient.
	var jobID, trigger, status string
	err = pool.QueryRow(context.Background(), `
		SELECT id::text, trigger_source, status FROM public.message_jobs
		WHERE job_type='payment_details' AND recipient_wa_id=$1 ORDER BY created_at DESC LIMIT 1`, recipient).
		Scan(&jobID, &trigger, &status)
	if err != nil {
		t.Fatalf("pay now must create a durable job: %v", err)
	}
	if trigger != TriggerSystem {
		t.Fatalf("customer-initiated pay now must use the system trigger, got %s", trigger)
	}
	if status != StatusPending {
		t.Fatalf("job must be pending, got %s", status)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.message_jobs WHERE id = $1`, jobID)
		_, _ = pool.Exec(context.Background(), `DELETE FROM public.message_webhook_events WHERE id = $1`, inserted.InsertedIDs[0])
	})
}

// storageOrServicePool exposes the service pool for test cleanup.
func storageOrServicePool(svc *Service) *database.Pool { return svc.pool }
