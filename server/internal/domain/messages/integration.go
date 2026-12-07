// Copyright (c) 2026 developerasaad
// All rights reserved.

// Integration configuration + health: the environment is the ONLY
// configuration authority; message_integration is observed operational
// telemetry (never config, never a credential fallback). Ported from
// core/integration-state.ts + meta/integration.ts.
package messages

import (
	"context"
	"time"

	"fusionone.com/server/internal/domain/alerts"
	"fusionone.com/server/internal/integrations/meta"
)

// Capabilities is the frozen per-process capability truth (derived from
// the Meta configuration snapshot; the exact missing variable NAMES are
// reported, never values).
type Capabilities struct {
	Send                 bool
	Webhook              bool
	Configured           bool
	MissingConfiguration []string
}

// capabilityStatus derives the capability snapshot from the shared Meta
// config plus the ONE WhatsApp phone-number identity.
func capabilityStatus(cfg meta.Config, phoneNumberID string) Capabilities {
	var missing []string
	if cfg.AccessToken == "" {
		missing = append(missing, "META_ACCESS_TOKEN")
	}
	if phoneNumberID == "" {
		missing = append(missing, "WHATSAPP_PHONE_NUMBER_ID")
	}
	if cfg.GraphVersion == "" {
		missing = append(missing, "WHATSAPP_GRAPH_VERSION")
	}
	if cfg.WabaID == "" {
		missing = append(missing, "WHATSAPP_WABA_ID")
	}
	if cfg.AppID == "" {
		missing = append(missing, "META_APP_ID")
	}
	if cfg.AppSecret == "" {
		missing = append(missing, "META_APP_SECRET")
	}
	if cfg.VerifyToken == "" {
		missing = append(missing, "WHATSAPP_VERIFY_TOKEN")
	}
	caps := Capabilities{
		Send:                 cfg.SendConfigured() && phoneNumberID != "",
		Webhook:              cfg.WebhookConfigured(),
		MissingConfiguration: missing,
	}
	caps.Configured = caps.Send && caps.Webhook
	return caps
}

// Capabilities returns the frozen capability snapshot for this service.
func (s *Service) Capabilities() Capabilities {
	return capabilityStatus(s.client.Config(), s.sender.PhoneNumberID())
}

// environmentIntegrationIds returns the non-secret integration ids for
// DISPLAY: the environment values only. Telemetry rows never feed this.
func (s *Service) environmentIntegrationIDs() (wabaID, phoneNumberID string) {
	return s.client.Config().WabaID, s.sender.PhoneNumberID()
}

// ensureIntegrationSingleton idempotently guarantees the telemetry row
// EXISTS (boot + retry-safe; never a credential).
func (s *Service) ensureIntegrationSingleton(ctx context.Context) error {
	_, err := s.pool.Exec(ctx,
		`INSERT INTO public.message_integration (singleton) VALUES (1) ON CONFLICT (singleton) DO NOTHING`)
	if err != nil {
		return dbStep("message_integration.ensure", err, "Failed to ensure the integration singleton.")
	}
	return nil
}

// IntegrationTelemetry is the read model for overview + health sync.
type IntegrationTelemetry struct {
	WabaID               *string
	PhoneNumberID        *string
	DisplayPhone         *string
	IsOnBizApp           *bool
	PlatformType         *string
	AccountStatus        *string
	LastWebhookAt        *time.Time
	LastSuccessfulSendAt *time.Time
	LastHealthCheckAt    *time.Time
}

// readTelemetry reads the singleton (a missing row reads as all-null).
func (s *Service) readTelemetry(ctx context.Context) (*IntegrationTelemetry, error) {
	var t IntegrationTelemetry
	err := s.pool.QueryRow(ctx, `
                SELECT waba_id, phone_number_id, display_phone, is_on_biz_app, platform_type, account_status,
                       last_webhook_at, last_successful_send_at, last_health_check_at
                FROM public.message_integration WHERE singleton = 1`).
		Scan(&t.WabaID, &t.PhoneNumberID, &t.DisplayPhone, &t.IsOnBizApp, &t.PlatformType, &t.AccountStatus,
			&t.LastWebhookAt, &t.LastSuccessfulSendAt, &t.LastHealthCheckAt)
	if err != nil {
		if isNoRows(err) {
			return nil, nil
		}
		return nil, dbStep("message_integration.select", err, "The integration telemetry could not be read.")
	}
	return &t, nil
}

func isNoRows(err error) bool {
	return err != nil && err.Error() == "no rows in result set"
}

// persistHealthFacts upsert-safely refreshes the Meta-LEARNED facts (never
// secrets, never ids used as configuration). Creates the singleton row if
// it is missing.
func (s *Service) persistHealthFacts(ctx context.Context, facts struct {
	DisplayPhoneNumber string
	IsOnBizApp         *bool
	PlatformType       *string
}) error {
	_, err := s.pool.Exec(ctx, `
                INSERT INTO public.message_integration (singleton, display_phone, is_on_biz_app, platform_type, last_health_check_at, updated_at)
                VALUES (1, $1, $2, $3, now(), now())
                ON CONFLICT (singleton) DO UPDATE
                  SET display_phone = EXCLUDED.display_phone,
                      is_on_biz_app = EXCLUDED.is_on_biz_app,
                      platform_type = EXCLUDED.platform_type,
                      last_health_check_at = now(),
                      updated_at = now()`,
		facts.DisplayPhoneNumber, facts.IsOnBizApp, facts.PlatformType)
	if err != nil {
		return dbStep("message_integration.health_facts", err, "Failed to persist the integration health facts.")
	}
	return nil
}

// HealthSyncResult is the health sync outcome.
type HealthSyncResult struct {
	NotConfigured bool                  `json:"notConfigured"`
	Health        *IntegrationTelemetry `json:"health,omitempty"`
}

// syncIntegrationHealth is the owner-triggered READ-ONLY health check:
// verify the ENVIRONMENT-CONFIGURED phone number against Meta and persist
// the observed facts. It NEVER obtains or rotates credentials, NEVER
// launches onboarding, NEVER mutates WABA ownership.
func (s *Service) syncIntegrationHealth(ctx context.Context) (HealthSyncResult, error) {
	if !s.sender.IsConfigured() {
		return HealthSyncResult{NotConfigured: true}, nil
	}
	phoneNumberID := s.sender.PhoneNumberID()
	details := s.sender.GetPhoneNumberDetails(ctx)
	if !details.OK {
		if details.Kind == meta.FailureMetaRejection && details.Classified != nil {
			return HealthSyncResult{}, metaRequestFailedError("Meta phone-number health check failed: " + meta.FormatClassifiedError(*details.Classified))
		}
		return HealthSyncResult{}, metaRequestFailedError("The Meta phone-number health check could not be completed.")
	}

	display := details.Data.DisplayPhoneNumber
	var isOnBiz *bool
	if details.Data.IsOnBizApp != nil {
		v := *details.Data.IsOnBizApp
		isOnBiz = &v
	}
	var platform *string
	if details.Data.PlatformType != nil {
		p := *details.Data.PlatformType
		platform = &p
	}
	if err := s.persistHealthFacts(ctx, struct {
		DisplayPhoneNumber string
		IsOnBizApp         *bool
		PlatformType       *string
	}{display, isOnBiz, platform}); err != nil {
		return HealthSyncResult{}, err
	}

	fresh, err := s.readTelemetry(ctx)
	if err != nil {
		return HealthSyncResult{}, err
	}
	waba, phone := s.environmentIntegrationIDs()
	if fresh == nil {
		fresh = &IntegrationTelemetry{}
	}
	fresh.WabaID = &waba
	fresh.PhoneNumberID = &phone

	s.log.Info("Integration health synced from Meta",
		"phoneNumberId", phoneNumberID, "displayPhone", display, "isOnBizApp", details.Data.IsOnBizApp)

	// Alerts (0067): a successful provider health check is the
	// integration-incident recovery signal — resolve the outage and
	// enqueue the recovery email (best effort; the sync itself stands).
	if alertErr := alerts.ResolveIntegrationIncident(ctx, s.pool.Pool,
		"whatsapp", "health check verified the provider"); alertErr != nil {
		s.log.Error("integration incident resolution failed", "cause", alertErr.Error())
	}
	return HealthSyncResult{NotConfigured: false, Health: fresh}, nil
}

// touchLastWebhookAt records the last webhook observation time.
func (s *Service) touchLastWebhookAt(ctx context.Context) error {
	_, err := s.pool.Exec(ctx,
		`UPDATE public.message_integration SET last_webhook_at = now(), updated_at = now() WHERE singleton = 1`)
	if err != nil {
		return dbStep("message_integration.touch_webhook", err, "Failed to record the webhook observation time.")
	}
	return nil
}

// refreshAccountStatus refreshes safe integration metadata from an
// account_update/coexistence event (≤100 chars).
func (s *Service) refreshAccountStatus(ctx context.Context, accountStatus string) error {
	_, err := s.pool.Exec(ctx,
		`UPDATE public.message_integration SET account_status = COALESCE($2, account_status), updated_at = now() WHERE singleton = 1`,
		boundedText(accountStatus, 100))
	if err != nil {
		return dbStep("message_integration.account_status", err, "Failed to refresh the integration telemetry.")
	}
	return nil
}

// CapabilitiesFromMetaConfig derives the capability snapshot from a Meta
// configuration and the ONE WhatsApp phone-number identity (used by
// main.go for startup logging).
func CapabilitiesFromMetaConfig(cfg meta.Config, phoneNumberID string) Capabilities {
	return capabilityStatus(cfg, phoneNumberID)
}
