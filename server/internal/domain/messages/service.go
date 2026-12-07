// Copyright (c) 2026 developerasaad
// All rights reserved.

// The messaging domain service: the ONE surface every consumer (the HTTP
// layer, the runtime components, the tests) goes through. It carries the
// direct-PostgreSQL pool, the document pipeline, the Meta client, and the
// object-storage boundary — mirroring the reference runtime's wiring
// (pool + dedicated listeners + injected executors), with explicit
// lifecycle in runtime.go.
package messages

import (
	"log/slog"
	"time"

	"fusionone.com/server/internal/domain/documents"
	"fusionone.com/server/internal/integrations/meta"
	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/database"
)

// RuntimeTuning carries the messaging runtime's tuning values (the
// reference MESSAGE_* / WEBHOOK_* bounds; the platform config layer
// validates them and main.go converts).
type RuntimeTuning struct {
	PollInterval            time.Duration // recovery/due-discovery cadence (min 5s)
	JobLease                time.Duration // job claim lease (min 30s)
	StandardConcurrency     int           // outbound lane concurrency (1..16)
	WebhookEventLease       time.Duration // webhook event claim lease (min 5s)
	WebhookEventConcurrency int           // webhook event processing concurrency (1..16)
	StaleAwaitingDelivery   time.Duration // awaiting_delivery → ambiguous age (min 10m)
	WebhookMaxBodyBytes     int64         // webhook POST body cap
}

// DefaultTuning mirrors the reference defaults (used when a zero value
// slips through; the config layer is the authority in production).
func DefaultTuning() RuntimeTuning {
	return RuntimeTuning{
		PollInterval:            15 * time.Second,
		JobLease:                300 * time.Second,
		StandardConcurrency:     2,
		WebhookEventLease:       120 * time.Second,
		WebhookEventConcurrency: 4,
		StaleAwaitingDelivery:   24 * time.Hour,
		WebhookMaxBodyBytes:     1 << 20,
	}
}

// Service implements the messaging domain.
type Service struct {
	pool      *database.Pool
	documents *documents.Service
	client    *meta.Client // the shared Meta cloud client (webhook/integration transport)
	sender    *meta.Sender // the ONE WhatsApp sender identity (the executor's only transport)
	storage   objectstorage.Storage
	qr        objectstorage.Location
	tuning    RuntimeTuning
	log       *slog.Logger
}

// NewService creates the messaging service. The meta client carries the
// capability truth (its Config is the environment snapshot); the storage
// client may be nil (payment-details QR resolution then reports
// unavailability — never a silent fallback).
func NewService(pool *database.Pool, documentsService *documents.Service, client *meta.Client, sender *meta.Sender, storage objectstorage.Storage, qr objectstorage.Location, tuning RuntimeTuning, log *slog.Logger) *Service {
	if tuning.StandardConcurrency < 1 {
		tuning.StandardConcurrency = 1
	}
	if tuning.WebhookEventConcurrency < 1 {
		tuning.WebhookEventConcurrency = 1
	}
	if log == nil {
		log = slog.Default()
	}
	if qr.Bucket == "" {
		// Fail closed loudly for a wiring bug rather than silently
		// addressing the wrong bucket.
		panic("messages.NewService: the payment-QR storage location is required")
	}
	if sender == nil {
		// Fail closed loudly: the executor must never fall back to an
		// unbound sender.
		panic("messages.NewService: the WhatsApp sender is required")
	}
	return &Service{
		pool:      pool,
		documents: documentsService,
		client:    client,
		sender:    sender,
		storage:   storage,
		qr:        qr,
		tuning:    tuning,
		log:       log,
	}
}

// Logger exposes the service logger (runtime components reuse it).
func (s *Service) Logger() *slog.Logger { return s.log }
