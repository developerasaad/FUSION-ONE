// Command fusionone runs the FUSION ONE server: a Go modular monolith
// that is the sole production application backend.
//
// Boot sequence: load configuration, initialize structured logging,
// connect the bounded PostgreSQL pool, verify connectivity, verify schema
// compatibility (read-only; the server never migrates), initialize the
// platform services and domain handlers, then serve HTTP until
// SIGINT/SIGTERM triggers a graceful shutdown.
package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"fusionone.com/server/internal/domain/alerts"
	"fusionone.com/server/internal/domain/analytics"
	"fusionone.com/server/internal/domain/authentication"
	"fusionone.com/server/internal/domain/documents"
	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/domain/inventory"
	"fusionone.com/server/internal/domain/messages"
	"fusionone.com/server/internal/domain/parties"
	"fusionone.com/server/internal/domain/payments"
	"fusionone.com/server/internal/domain/purchases"
	"fusionone.com/server/internal/domain/reports"
	"fusionone.com/server/internal/domain/sales"
	"fusionone.com/server/internal/domain/store"
	"fusionone.com/server/internal/domain/users"

	"fusionone.com/server/internal/integrations/brevo"
	"fusionone.com/server/internal/integrations/email"
	"fusionone.com/server/internal/integrations/meta"
	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/authorization"
	"fusionone.com/server/internal/platform/brandingcache"
	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/httpapi"
	"fusionone.com/server/internal/platform/logging"
	"fusionone.com/server/internal/platform/origin"
	"fusionone.com/server/internal/platform/sse"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "fusionone: startup failed: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load("server/.env")
	if err != nil {
		return err
	}
	logger := logging.New(cfg.AppEnv, cfg.LogLevel)

	bootCtx, cancelBoot := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancelBoot()

	pool, err := database.Connect(bootCtx, cfg.DatabaseURL)
	if err != nil {
		logger.Error("database connection failed", "cause", err.Error())
		return err
	}
	defer pool.Close()
	logger.Info("database pool connected")

	if err := pool.VerifySchema(bootCtx); err != nil {
		logFields := []any{
			"cause", err.Error(),
			"code", errorCode(err),
			"requiredSchema", database.RequiredSchemaVersion,
		}
		if appErr := apperrors.As(err); appErr != nil {
			for key, value := range appErr.Details {
				logFields = append(logFields, "detail."+key, value)
			}
			if appErr.OperatorAction != "" {
				logFields = append(logFields, "operatorAction", appErr.OperatorAction)
			}
		}
		logger.Error("schema compatibility check failed", logFields...)
		return err
	}
	logger.Info("schema compatibility verified", "requiredSchema", database.RequiredSchemaVersion)

	// Email delivery: Brevo HTTPS for ALL application email — the
	// security/OTP template sends and the users-domain notification text
	// sends ride the SAME transport (one client, two senders above it).
	// Unconfigured Brevo selects the development log outbox (never in
	// production — config validation enforces that).
	logf := func(format string, args ...any) { logger.Info(fmt.Sprintf(format, args...)) }
	var notifications email.Sender
	var securityCodes email.SecurityCodeSender
	if cfg.Brevo.Configured() && cfg.BrevoSecurityTemplateID > 0 {
		brevoClient := brevo.NewClient(cfg.Brevo)
		securityCodes = email.NewBrevoSecurityCodes(brevoClient, cfg.BrevoSecurityTemplateID, logger)
		notifications = email.NewBrevoNotifications(brevoClient, logger)
		logger.Info("email: Brevo HTTPS transport active (security codes + user notifications)")
	} else {
		securityCodes = email.NewDevOutboxSecurityCodes(logf)
		notifications = email.NewLogSender(logf)
		logger.Warn("Brevo is not configured — application email goes to the development log outbox")
	}
	// The ONE trusted-origin authority: it drives BOTH the central
	// credentialled CORS middleware (httpapi.Handler wires it as the
	// outermost middleware) and the unsafe-request Origin/CSRF check.
	trustedOrigins, err := origin.NewTrustedOrigins(strings.Join(cfg.AllowedOrigins, ","))
	if err != nil {
		logger.Error("invalid trusted origins", "cause", err.Error())
		return err
	}
	if len(cfg.AllowedOrigins) == 0 {
		logger.Warn("FUSIONONE_ALLOWED_ORIGINS is not set — CORS grants no cross-origin permission and CSRF origin validation is disabled (development only)")
	} else {
		logger.Info("trusted frontend origins configured", "origins", strings.Join(trustedOrigins.Origins(), ", "))
	}

	// Platform services and domains.
	sessions := authorization.NewSessionService(pool.Pool)

	// The OTP delivery boundary: production delivers through the
	// security-email sender (Brevo HTTPS) and the ONE WhatsApp sender;
	// development captures the SAME real codes in memory (the dev-only
	// capture endpoint retrieves them — no bypass exists).
	metaCfg := meta.Config{
		AccessToken:    cfg.Messaging.MetaAccessToken,
		GraphVersion:   cfg.Messaging.WhatsAppGraphVersion,
		WabaID:         cfg.Messaging.WhatsAppWabaID,
		AppID:          cfg.Messaging.MetaAppID,
		AppSecret:      cfg.Messaging.MetaAppSecret,
		VerifyToken:    cfg.Messaging.WhatsAppVerifyToken,
		RequestTimeout: time.Duration(cfg.Messaging.MetaRequestTimeoutMs) * time.Millisecond,
	}
	metaClient := meta.NewClient(metaCfg)
	// The ONE WhatsApp sender identity: authentication OTPs (synchronous)
	// and business messaging (the durable pipeline) share it.
	whatsappSender := meta.NewSender(metaClient, cfg.Messaging.WhatsAppPhoneNumberID)

	var otpCapture *authentication.DevOTPCapture
	var otpDelivery authentication.OTPDelivery
	if cfg.OTP.DevOTPCapture {
		// Development: capture the real codes in memory (retrieval only
		// through the dev endpoint, scoped to the caller's preauth cookie).
		otpCapture = authentication.NewDevOTPCapture()
		otpDelivery = authentication.NewDevCaptureDelivery(logf)
		if cfg.OTP.OTPEphemeralKey {
			logger.Warn("AUTH_OTP_HMAC_KEY unset — an ephemeral key was derived (in-flight challenges do not survive a restart; development only)")
		}
	} else {
		otpDelivery = authentication.NewProductionOTPDelivery(securityCodes, whatsappSender, messages.AuthOTPTemplate)
	}
	authnService := authentication.NewService(pool, sessions, cfg.OTP.OTPHMACKey, otpDelivery, otpCapture, logger)
	usersService := users.NewService(pool, notifications, cfg.AppOrigin)

	// Routes.
	router := httpapi.NewRouter()
	deps := httpapi.Dependencies{Config: cfg, Logger: logger, DB: pool}
	httpapi.Health(router, httpapi.ServerVersion, func(ctx context.Context) error {
		pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		return pool.Ping(pingCtx)
	})
	httpapi.APINotFound(router)

	// Authentication endpoints (public + session-scoped).
	originCheck := httpapi.OriginValidation(trustedOrigins)
	requireSession := func(next http.HandlerFunc) http.HandlerFunc {
		return authorization.RequireSession(sessions)(next)
	}
	optionalSession := func(next http.HandlerFunc) http.HandlerFunc {
		return authorization.OptionalSession(sessions)(next)
	}
	authnHandler := authentication.NewHandler(authnService, authentication.CookieConfigFor(cfg.IsProduction(), cfg.CookieSameSite))
	authnHandler.RegisterRoutes(router, requireSession, optionalSession, originCheck, cfg.OTP.DevOTPCapture)

	// User-management endpoints (permission-gated).
	permissionGate := func(permission string) func(http.HandlerFunc) http.HandlerFunc {
		return func(next http.HandlerFunc) http.HandlerFunc {
			return authorization.RequirePermission(sessions, permission)(next)
		}
	}
	usersHandler := users.NewHandler(usersService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"users.read":        permissionGate("users.read"),
		"users.disable":     permissionGate("users.disable"),
		"users.assign_role": permissionGate("users.assign_role"),
		"users.update":      permissionGate("users.update"),
		"users.create":      permissionGate("users.create"),
		"users.remove":      permissionGate("users.remove"),
	})
	usersHandler.RegisterRoutes(router, originCheck)

	// Object storage: Cloudflare R2 — the one object storage. The
	// per-domain locations are derived ONCE here so no provider concept
	// reaches a business domain. Every private namespace lives in the ONE
	// private bucket as a key prefix; the durable rows store bare
	// business keys and the locations own the prefixes.
	var objectStore objectstorage.Storage
	var brandingLocation, paymentQRLocation, partyDocumentsLocation objectstorage.Location
	if cfg.R2.Configured() {
		r2 := objectstorage.NewR2Client(cfg.R2)
		objectStore = r2
		brandingLocation = objectstorage.Location{Bucket: cfg.R2.PublicBucket, Prefix: ""}
		paymentQRLocation = objectstorage.Location{Bucket: cfg.R2.PrivateBucket, Prefix: "payment-qr/"}
		partyDocumentsLocation = objectstorage.Location{Bucket: cfg.R2.PrivateBucket, Prefix: "party-documents/"}
		logger.Info("object storage: Cloudflare R2 active",
			"publicBucket", cfg.R2.PublicBucket,
			"privateBucket", cfg.R2.PrivateBucket)
	} else {
		logger.Warn("object storage unconfigured — storage-dependent endpoints fail closed (development only; production requires R2 at startup)")
	}

	// Store and financial-year domains (business clock: Asia/Kolkata).
	// The branding asset cache: bounded, singleflight, failure-backoff
	// (shared by the store domain for upload priming/prewarming and the
	// documents renderer for retrieval). Startup prewarm is best-effort
	// and NEVER blocks readiness.
	brandingAssets := brandingcache.NewAssets(objectStore, brandingLocation, brandingcache.Options{})

	businessClock := clock.System{}
	storeService := store.NewService(pool, businessClock, objectStore, brandingLocation, brandingAssets)
	storeHandler := store.NewHandler(storeService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"store.read":  permissionGate("store.read"),
		"store.write": permissionGate("store.write"),
	})
	storeHandler.RegisterRoutes(router, originCheck)

	fyService := financialyear.NewService(pool, businessClock)
	fyHandler := financialyear.NewHandler(fyService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"fy.read":   permissionGate("fy.read"),
		"fy.manage": permissionGate("fy.manage"),
	})
	fyHandler.RegisterRoutes(router, originCheck)

	// The ONE canonical effective-FY resolver: every FY-scoped read resolves
	// its business context through this mechanism (absent fy → the open
	// year; explicit fy → validated, lifecycle-checked). No domain
	// re-implements the rule.
	fyResolver := financialyear.NewResolver(pool)

	// Parties domain + party documents (object storage when configured;
	// the document endpoints fail closed otherwise).
	partiesService := parties.NewService(pool, fyResolver)
	documentsService := parties.NewDocumentsService(pool, objectStore, partyDocumentsLocation, cfg.DocumentsMasterKey, cfg.MaxDocumentFileBytes)
	partiesHandler := parties.NewHandler(partiesService, documentsService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"parties.read":   permissionGate("parties.read"),
		"parties.create": permissionGate("parties.create"),
		"parties.update": permissionGate("parties.update"),
	})
	partiesHandler.RegisterRoutes(router, originCheck)

	// Inventory domain (the device registry: manual entry, ranked search,
	// purchase-eligibility list).
	inventoryService := inventory.NewService(pool, fyResolver)
	inventoryHandler := inventory.NewHandler(inventoryService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"inventory.read":   permissionGate("inventory.read"),
		"inventory.create": permissionGate("inventory.create"),
		"inventory.update": permissionGate("inventory.update"),
	})
	inventoryHandler.RegisterRoutes(router, originCheck)

	// Documents domain (the Prestige PDF renderer: invoices, payment
	// receipts, payment statements — rendered on demand, never stored).
	// Created before the sales/purchases handlers so detail responses can
	// resolve canonical document versions from the same service.
	docService := documents.NewService(pool, logger, brandingAssets)

	// Purchases domain (supplier bills: Type A/B creation, payments,
	// trade-in recovery bills).
	purchaseService := purchases.NewService(pool, fyResolver)
	purchaseHandler := purchases.NewHandler(purchaseService, docService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"purchases.read":   permissionGate("purchases.read"),
		"purchases.create": permissionGate("purchases.create"),
		"purchases.pay":    permissionGate("purchases.pay"),
	})
	purchaseHandler.RegisterRoutes(router, originCheck)

	// Sales + proformas domain (sales invoices with trade-ins and proforma
	// conversions, quotation lifecycle).
	salesService := sales.NewService(pool, fyResolver)
	salesHandler := sales.NewHandler(salesService, docService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"sales.read":       permissionGate("sales.read"),
		"sales.create":     permissionGate("sales.create"),
		"sales.update":     permissionGate("sales.update"),
		"sales.cancel":     permissionGate("sales.cancel"),
		"sales.delete":     permissionGate("sales.delete"),
		"proformas.read":   permissionGate("proformas.read"),
		"proformas.create": permissionGate("proformas.create"),
		"proformas.update": permissionGate("proformas.update"),
		"proformas.void":   permissionGate("proformas.void"),
	})
	salesHandler.RegisterRoutes(router, originCheck)

	// Documents HTTP API (PDF endpoints; the service was created above).
	documentsHandler := documents.NewHandler(docService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"sales.read":     permissionGate("sales.read"),
		"purchases.read": permissionGate("purchases.read"),
		"proformas.read": permissionGate("proformas.read"),
		"payments.read":  permissionGate("payments.read"),
	})
	documentsHandler.RegisterRoutes(router, originCheck)

	// Payments + accounts domain (receive_payment, the money registers,
	// bank accounts/payment modes, funds and transfers, ledger reads).
	paymentService := payments.NewService(pool, fyResolver)
	paymentHandler := payments.NewHandler(paymentService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"payments.read":   permissionGate("payments.read"),
		"payments.create": permissionGate("payments.create"),
		"accounts.read":   permissionGate("accounts.read"),
		"accounts.write":  permissionGate("accounts.write"),
	})
	paymentHandler.RegisterRoutes(router, originCheck)

	// Messaging runtime (the Go port of the reference Message System:
	// durable jobs + dispatcher + executor + webhook + payment details +
	// templates + reminders + recovery). SEND stays unconfigured in this
	// sandbox by design — the runtime reports the exact missing variable
	// NAMES and claims ZERO outbound jobs; webhook processing and recovery
	// stay active; contract tests drive deterministic simulators instead.
	// ONE shared Meta access token and ONE WhatsApp sender identity for
	// ALL sends (authentication OTPs synchronous, business messages
	// durable) — the sender was constructed with the authentication
	// wiring above and is shared.
	if !whatsappSender.IsConfigured() {
		logger.Warn("Meta WhatsApp SEND capability incomplete — outbound messaging and WhatsApp OTP delivery disabled (email OTP remains; fail closed)",
			"missingConfiguration", messages.CapabilitiesFromMetaConfig(metaCfg, cfg.Messaging.WhatsAppPhoneNumberID).MissingConfiguration)
	}
	if !metaCfg.WebhookConfigured() {
		logger.Warn("Meta webhook security unconfigured — the webhook endpoints fail closed (401/403)")
	}
	msgTuning := messages.DefaultTuning()
	msgTuning.PollInterval = time.Duration(cfg.Messaging.MessagePollIntervalMs) * time.Millisecond
	msgTuning.JobLease = time.Duration(cfg.Messaging.MessageJobLeaseMs) * time.Millisecond
	msgTuning.StandardConcurrency = cfg.Messaging.MessageStandardConcurrency
	msgTuning.WebhookEventLease = time.Duration(cfg.Messaging.WebhookEventLeaseMs) * time.Millisecond
	msgTuning.WebhookEventConcurrency = cfg.Messaging.WebhookEventConcurrency
	msgTuning.StaleAwaitingDelivery = time.Duration(cfg.Messaging.StaleAwaitingDeliveryMs) * time.Millisecond
	msgTuning.WebhookMaxBodyBytes = cfg.Messaging.WebhookMaxBodyBytes
	messagingService := messages.NewService(pool, docService, metaClient, whatsappSender, objectStore, paymentQRLocation, msgTuning, logger)
	messagingRuntime := messages.NewRuntime(messagingService, cfg.DatabaseURL)
	// The process-wide SSE registry — one bounded pool of live event
	// streams shared by every SSE route (currently the manual-send job
	// observation endpoint). Closed FIRST on shutdown so streaming
	// handlers return before server.Shutdown waits on them.
	sseRegistry := sse.NewRegistry(sse.DefaultMaxStreams)
	messagingHandler := messages.NewHandler(messagingRuntime, messagingService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"messages.read":   permissionGate("messages.read"),
		"messages.send":   permissionGate("messages.send"),
		"messages.manage": permissionGate("messages.manage"),
	}, sseRegistry)
	messagingHandler.RegisterRoutes(router, originCheck)

	// Analytics cluster (the fold + the metric surfaces, the dashboard)
	// and the Excel report exports. (The operational alert feed lives
	// in the alerts domain below — since migration 0067.)
	analyticsService := analytics.NewService(pool, businessClock, fyResolver)
	analyticsHandler := analytics.NewHandler(analyticsService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"analytics.read": permissionGate("analytics.read"),
	})
	analyticsHandler.RegisterRoutes(router, originCheck)

	reportsService := reports.NewService(pool, businessClock, fyResolver)
	reportsHandler := reports.NewHandler(reportsService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"reports.read": permissionGate("reports.read"),
	})
	reportsHandler.RegisterRoutes(router, originCheck)

	// Alerts (the canonical operational alert system, 0067): the read
	// API and the durable administrator-email outbox worker.
	alertsService := alerts.NewService(pool, businessClock)
	alertsHandler := alerts.NewHandler(alertsService, map[string]func(http.HandlerFunc) http.HandlerFunc{
		"alerts.read": permissionGate("alerts.read"),
	})
	alertsHandler.RegisterRoutes(router, originCheck)
	alertEmailWorker := alerts.NewEmailWorker(pool, notifications, logger, cfg.AppOrigin)

	// Boot the messaging runtime (dispatcher + LISTEN only with SEND;
	// webhook processing + recovery always).
	messagingRuntime.Start(bootCtx)
	// Boot the alert email outbox worker (bounded; recovers its own claims).
	alertEmailWorker.Start()

	// Best-effort branding prewarm (never blocks readiness; bounded by the
	// branding cache's fetch timeout per asset).
	go storeService.PrewarmBranding(context.Background())

	// Authentication retention sweep: expired/terminal transactions and
	// challenges are removed by a simple in-process periodic pass (no
	// scheduler infrastructure; idempotent; best-effort).
	go func() {
		authSweep := time.NewTicker(time.Hour)
		defer authSweep.Stop()
		for range authSweep.C {
			sweepCtx, cancelSweep := context.WithTimeout(context.Background(), 30*time.Second)
			authnService.CleanupAuthTransactions(sweepCtx)
			cancelSweep()
		}
	}()

	server := httpapi.Listen(deps, httpapi.Handler(deps, router))

	shutdown := make(chan error, 1)
	go func() {
		logger.Info("server listening",
			"addr", server.Addr,
			"version", httpapi.ServerVersion,
			"env", cfg.AppEnv,
		)
		if err := server.ListenAndServe(); err != nil && err.Error() != "http: Server closed" {
			shutdown <- err
			return
		}
		shutdown <- nil
	}()

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM)

	select {
	case sig := <-signals:
		logger.Info("shutdown signal received", "signal", sig.String())
	case err := <-shutdown:
		if err != nil {
			logger.Error("server failed", "cause", err.Error())
			return err
		}
		return nil
	}

	// Graceful shutdown order: close the SSE registry first — its
	// streams are long-lived handlers that would otherwise keep
	// server.Shutdown waiting until its timeout. The registry close
	// makes every stream's Done fire, the handlers return, and the
	// shutdown drain completes quickly and cleanly.
	logger.Info("closing SSE streams for shutdown", "active", sseRegistry.Active())
	sseRegistry.Close()

	stopCtx, cancelStop := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelStop()
	if err := server.Shutdown(stopCtx); err != nil {
		logger.Error("graceful shutdown incomplete", "cause", err.Error())
	}
	alertEmailWorker.Stop()
	messagingRuntime.Stop()
	pool.Close()
	logger.Info("server stopped")
	return nil
}

// errorCode extracts the application error code for logging.
func errorCode(err error) string {
	if appErr := apperrors.As(err); appErr != nil {
		return appErr.Code
	}
	return "UNKNOWN"
}
