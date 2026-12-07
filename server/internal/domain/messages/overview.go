// Copyright (c) 2026 developerasaad
// All rights reserved.

// The Messaging overview read model — ONE database round trip: the
// jobs RPC scan and the integration telemetry facts in a single
// statement. A PURE read — the telemetry singleton is ensured at boot,
// never on read (audit §18 item 2). Ported from core/overview.ts
// (camelCase keys preserved for the frontend's Overview card). The
// template-registry counters are GONE (Phase 6, mandate §37): Meta is
// the template authority; the operator tool inspects it directly.
package messages

import (
	"context"
	"encoding/json"
	"time"
)

// OverviewJobs is the jobs block.
type OverviewJobs struct {
	Pending                 int `json:"pending"`
	Processing              int `json:"processing"`
	AwaitingDelivery        int `json:"awaitingDelivery"`
	Succeeded               int `json:"succeeded"`
	Failed                  int `json:"failed"`
	Ambiguous               int `json:"ambiguous"`
	OldestPendingAgeSeconds int `json:"oldestPendingAgeSeconds"`
	SentToday               int `json:"sentToday"`
}

// OverviewMeta is the meta block (environment-derived configuration +
// observed telemetry).
type OverviewMeta struct {
	Configured           bool     `json:"configured"`
	MissingConfiguration []string `json:"missingConfiguration"`
	Capabilities         struct {
		Send    bool `json:"send"`
		Webhook bool `json:"webhook"`
	} `json:"capabilities"`
	WabaID               *string    `json:"wabaId"`
	PhoneNumberID        *string    `json:"phoneNumberId"`
	DisplayPhone         *string    `json:"displayPhone"`
	IsOnBizApp           *bool      `json:"isOnBizApp"`
	PlatformType         *string    `json:"platformType"`
	AccountStatus        *string    `json:"accountStatus"`
	LastWebhookAt        *time.Time `json:"lastWebhookAt"`
	LastSuccessfulSendAt *time.Time `json:"lastSuccessfulSendAt"`
	LastHealthCheckAt    *time.Time `json:"lastHealthCheckAt"`
}

// Overview is the full read model.
type Overview struct {
	Meta OverviewMeta `json:"meta"`
	Jobs OverviewJobs `json:"jobs"`
}

// messagesOverview composes the overview in ONE round trip: the jobs RPC
// scan and the integration telemetry row (a missing singleton reads as
// all-null, exactly like readTelemetry).
func (s *Service) messagesOverview(ctx context.Context) (Overview, error) {
	var out Overview

	// 1. Jobs + integration telemetry (one statement).
	var raw json.RawMessage
	var integration IntegrationTelemetry
	err := s.pool.QueryRow(ctx, `
                SELECT public.messages_overview(),
                        i.display_phone, i.is_on_biz_app, i.platform_type, i.account_status,
                        i.last_webhook_at, i.last_successful_send_at, i.last_health_check_at
                FROM (SELECT 1) AS one
                LEFT JOIN public.message_integration i ON i.singleton = 1`).
		Scan(&raw,
			&integration.DisplayPhone, &integration.IsOnBizApp, &integration.PlatformType,
			&integration.AccountStatus, &integration.LastWebhookAt,
			&integration.LastSuccessfulSendAt, &integration.LastHealthCheckAt)
	if err != nil {
		return out, dbStep("messages_overview", err, "The messaging overview could not be read.")
	}
	var jobsRaw struct {
		Pending                 *int `json:"pending"`
		Processing              *int `json:"processing"`
		AwaitingDelivery        *int `json:"awaitingDelivery"`
		Succeeded               *int `json:"succeeded"`
		Failed                  *int `json:"failed"`
		Ambiguous               *int `json:"ambiguous"`
		OldestPendingAgeSeconds *int `json:"oldestPendingAgeSeconds"`
		SentToday               *int `json:"sentToday"`
	}
	if err := json.Unmarshal(raw, &jobsRaw); err != nil {
		return out, dbStep("messages_overview.parse", err, "The messaging overview could not be read.")
	}
	out.Jobs = OverviewJobs{
		Pending:                 derefInt(jobsRaw.Pending),
		Processing:              derefInt(jobsRaw.Processing),
		AwaitingDelivery:        derefInt(jobsRaw.AwaitingDelivery),
		Succeeded:               derefInt(jobsRaw.Succeeded),
		Failed:                  derefInt(jobsRaw.Failed),
		Ambiguous:               derefInt(jobsRaw.Ambiguous),
		OldestPendingAgeSeconds: derefInt(jobsRaw.OldestPendingAgeSeconds),
		SentToday:               derefInt(jobsRaw.SentToday),
	}

	// 2. Capability truth (environment only) + ids.
	caps := s.Capabilities()
	waba, phone := s.environmentIntegrationIDs()

	out.Meta = OverviewMeta{
		Configured:           caps.Configured,
		MissingConfiguration: caps.MissingConfiguration,
		WabaID:               &waba,
		PhoneNumberID:        &phone,
		DisplayPhone:         integration.DisplayPhone,
		IsOnBizApp:           integration.IsOnBizApp,
		PlatformType:         integration.PlatformType,
		AccountStatus:        integration.AccountStatus,
		LastWebhookAt:        integration.LastWebhookAt,
		LastSuccessfulSendAt: integration.LastSuccessfulSendAt,
		LastHealthCheckAt:    integration.LastHealthCheckAt,
	}
	out.Meta.Capabilities.Send = caps.Send
	out.Meta.Capabilities.Webhook = caps.Webhook

	return out, nil
}

func derefInt(v *int) int {
	if v == nil {
		return 0
	}
	return *v
}
