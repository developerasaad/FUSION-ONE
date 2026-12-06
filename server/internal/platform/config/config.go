// Package config loads and validates the FUSION ONE server configuration.
//
// Configuration is loaded once at boot and is immutable afterwards. Values
// come from the process environment, with a server/.env file providing
// defaults for local development (process environment always wins). Invalid
// or missing configuration fails startup with every issue listed.
package config

import (
	"bufio"
	cryptorand "crypto/rand"
	"encoding/base64"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"fusionone.com/server/internal/integrations/brevo"
	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/origin"
)

// Environment names for AppEnv.
const (
	EnvDevelopment = "development"
	EnvProduction  = "production"
)

// Config is the immutable server configuration.
type Config struct {
	// AppEnv selects development/production behavior (logging format,
	// cookie settings). Never gates security-relevant behavior beyond the
	// documented cookie topology.
	AppEnv string

	// HTTPHost and HTTPPort define the HTTP bind address.
	HTTPHost string
	HTTPPort int

	// LogLevel is the structured log level: debug|info|warn|error.
	LogLevel string

	// DatabaseURL is the PostgreSQL connection string used by the
	// runtime (SUPABASE_DB_URL). It must point at the least-privileged
	// application role (fusion_app), never the migration/owner
	// credential. ONE DSN feeds both the application pgx pool and the
	// dedicated LISTEN connection.
	DatabaseURL string

	// AllowedOrigins are the exact trusted frontend origins
	// (FUSIONONE_ALLOWED_ORIGINS, comma-separated). This ONE authority
	// drives BOTH the credentialled CORS responses and the
	// unsafe-request Origin/CSRF validation. Exact scheme+host+port
	// identity only — no wildcards, no subdomains, no substrings.
	AllowedOrigins []string

	// AppOrigin is the canonical frontend origin referenced by
	// informational emails (FUSIONONE_APP_ORIGIN) — static routes such as
	// /account-setup only; no email ever carries a secret. Optional: it
	// defaults to the first allowed origin. When set explicitly it MUST
	// be one of the allowed origins. (Email links are link-generation
	// metadata, not a second trust list — trust comes from
	// AllowedOrigins.)
	AppOrigin string

	// CookieSameSite selects the session cookie's SameSite attribute
	// (FUSIONONE_COOKIE_SAMESITE): "lax" (default — correct for
	// same-site topologies like localhost:3000→localhost:3001 and
	// sibling production domains) or "none" (genuinely cross-site
	// frontend/backend pairs; forces the Secure attribute).
	CookieSameSite string

	// Brevo is the HTTPS transactional-email transport for ALL
	// application email (security/OTP codes through the template path;
	// users-domain notifications through the text path). Unconfigured
	// Brevo selects the development outbox in development and fails
	// closed at startup in production.
	Brevo brevo.Config

	// BrevoSecurityTemplateID is the operator-created Brevo template for
	// security/OTP mail (one reusable template; the purpose rides as a
	// parameter).
	BrevoSecurityTemplateID int64

	// OTP carries the authentication OTP configuration (mandatory OTP
	// MFA with pre-auth transactions).
	OTP OTPConfig

	// R2 is the Cloudflare R2 object-storage configuration — the ONE
	// object storage (public assets bucket + private bucket). Required
	// in production (fail closed at startup); unconfigured in development
	// leaves the storage-dependent endpoints fail-closed. Never sent to
	// the browser.
	R2 objectstorage.R2Config

	// DocumentsMasterKey is the base64 of exactly 32 bytes used for the
	// party-document AES-256-GCM envelope encryption. Unconfigured is a
	// fail-closed DOCUMENTS_NOT_CONFIGURED.
	DocumentsMasterKey string

	// MaxDocumentFileBytes bounds one uploaded party document (default
	// 10 MiB), enforced server-side while the upload streams.
	MaxDocumentFileBytes int64

	// Messaging is the Meta Cloud API + messaging runtime configuration.
	// Unset WHATSAPP_*/META_* credentials are by design: the outbound
	// worker then stays disabled (ZERO outbound claims) while webhook
	// processing and recovery remain active; the exact missing variable
	// NAMES are reported, never values.
	Messaging MessagingConfig
}

// OTPConfig is the authentication OTP configuration.
type OTPConfig struct {
	// OTPHMACKey is the backend-only keyed-MAC secret for OTP storage
	// (AUTH_OTP_HMAC_KEY, base64 of at least 32 bytes). Required in
	// production; in development an unset key derives an ephemeral random
	// key (in-flight challenges do not survive a restart — acceptable
	// only outside production).
	OTPHMACKey []byte

	// OTPEphemeralKey reports whether OTPHMACKey was derived ephemerally
	// (development convenience only; never in production).
	OTPEphemeralKey bool

	// DevOTPCapture enables the development-only OTP capture endpoint
	// (FUSIONONE_DEV_OTP_CAPTURE). Defaults to enabled in development and
	// disabled in production; an explicit true in production FAILS CLOSED
	// at boot.
	DevOTPCapture bool
}

// MessagingConfig carries the messaging runtime configuration. Tuning
// values keep the reference bounds: invalid values fail startup.
type MessagingConfig struct {
	// META_*/WHATSAPP_* credentials (the environment is the ONLY
	// configuration authority; the telemetry row is never a fallback).
	// ONE shared access token authorizes the ONE WhatsApp phone number
	// used by ALL sends (authentication and business alike).
	MetaAccessToken       string
	WhatsAppPhoneNumberID string // the ONE WhatsApp phone-number node id
	WhatsAppWabaID        string
	WhatsAppGraphVersion  string
	WhatsAppVerifyToken   string
	MetaAppID             string
	MetaAppSecret         string

	// Tuning values with the reference defaults.
	MessagePollIntervalMs      int   // min 5000, default 15000
	MessageJobLeaseMs          int   // min 30000, default 300000
	MessageStandardConcurrency int   // 1..16, default 2
	WebhookEventLeaseMs        int   // min 5000, default 120000
	WebhookEventConcurrency    int   // 1..16, default 4
	StaleAwaitingDeliveryMs    int   // min 600000, default 86400000
	MetaRequestTimeoutMs       int   // min 1000, default 30000
	WebhookMaxBodyBytes        int64 // min 1024, default 1048576
}

// IsProduction reports whether the server runs in production mode.
func (c *Config) IsProduction() bool { return c.AppEnv == EnvProduction }

// Load reads the configuration. The optional envFile (server/.env) supplies
// development defaults; the process environment takes precedence.
func Load(envFile string) (*Config, error) {
	fileValues := loadEnvFile(envFile)

	get := func(key string) string {
		if v, ok := os.LookupEnv(key); ok {
			return v
		}
		return fileValues[key]
	}

	cfg := &Config{
		AppEnv:         strings.TrimSpace(get("FUSIONONE_APP_ENV")),
		HTTPHost:       strings.TrimSpace(get("FUSIONONE_HTTP_HOST")),
		HTTPPort:       0,
		LogLevel:       strings.TrimSpace(get("FUSIONONE_LOG_LEVEL")),
		DatabaseURL:    strings.TrimSpace(get("SUPABASE_DB_URL")),
		CookieSameSite: strings.ToLower(strings.TrimSpace(get("FUSIONONE_COOKIE_SAMESITE"))),
	}

	var issues []string

	switch cfg.AppEnv {
	case "":
		cfg.AppEnv = EnvDevelopment
	case EnvDevelopment, EnvProduction:
	default:
		issues = append(issues, fmt.Sprintf("FUSIONONE_APP_ENV must be %q or %q, got %q", EnvDevelopment, EnvProduction, cfg.AppEnv))
	}

	if cfg.HTTPHost == "" {
		cfg.HTTPHost = "0.0.0.0"
	}

	portRaw := strings.TrimSpace(get("FUSIONONE_HTTP_PORT"))
	if portRaw == "" {
		cfg.HTTPPort = 3001
	} else {
		port, err := strconv.Atoi(portRaw)
		if err != nil || port < 1 || port > 65535 {
			issues = append(issues, fmt.Sprintf("FUSIONONE_HTTP_PORT must be an integer between 1 and 65535, got %q", portRaw))
		} else {
			cfg.HTTPPort = port
		}
	}

	switch cfg.LogLevel {
	case "":
		cfg.LogLevel = "info"
	case "debug", "info", "warn", "error":
	default:
		issues = append(issues, fmt.Sprintf("FUSIONONE_LOG_LEVEL must be one of debug, info, warn, error, got %q", cfg.LogLevel))
	}

	if cfg.DatabaseURL == "" {
		issues = append(issues, "SUPABASE_DB_URL is required (least-privileged runtime role connection string)")
	} else if u, err := url.Parse(cfg.DatabaseURL); err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") || u.Host == "" {
		issues = append(issues, "SUPABASE_DB_URL must be a valid postgresql:// connection string")
	}

	// ── Trusted frontend origins (the ONE CORS + CSRF authority) ──────────
	rawOrigins := strings.TrimSpace(get("FUSIONONE_ALLOWED_ORIGINS"))
	for _, entry := range strings.Split(rawOrigins, ",") {
		origin := strings.TrimSpace(entry)
		if origin != "" {
			cfg.AllowedOrigins = append(cfg.AllowedOrigins, origin)
		}
	}
	for _, entry := range cfg.AllowedOrigins {
		if _, err := origin.NormalizeOrigin(entry); err != nil {
			issues = append(issues, fmt.Sprintf("FUSIONONE_ALLOWED_ORIGINS entry invalid: %v", err))
		}
	}
	if cfg.IsProduction() && len(cfg.AllowedOrigins) == 0 {
		issues = append(issues, "FUSIONONE_ALLOWED_ORIGINS is required in production (trusted frontend origins for CORS and CSRF validation)")
	}

	// The canonical frontend origin referenced by informational emails
	// defaults to the first trusted origin; an explicit value must itself
	// be trusted.
	cfg.AppOrigin = strings.TrimRight(strings.TrimSpace(get("FUSIONONE_APP_ORIGIN")), "/")
	if cfg.AppOrigin != "" {
		if _, err := origin.NormalizeOrigin(cfg.AppOrigin); err != nil {
			issues = append(issues, fmt.Sprintf("FUSIONONE_APP_ORIGIN must be an origin like https://app.example.com, got %q", cfg.AppOrigin))
		}
	} else if len(cfg.AllowedOrigins) > 0 {
		cfg.AppOrigin = cfg.AllowedOrigins[0]
	}
	if cfg.AppOrigin != "" && len(cfg.AllowedOrigins) > 0 {
		trusted := false
		for _, entry := range cfg.AllowedOrigins {
			if normalized, err := origin.NormalizeOrigin(entry); err == nil && normalized == strings.TrimRight(cfg.AppOrigin, "/") {
				trusted = true
				break
			}
		}
		if !trusted {
			issues = append(issues, fmt.Sprintf("FUSIONONE_APP_ORIGIN %q must be one of the FUSIONONE_ALLOWED_ORIGINS entries", cfg.AppOrigin))
		}
	}

	switch cfg.CookieSameSite {
	case "":
		cfg.CookieSameSite = "lax"
	case "lax", "none":
	default:
		issues = append(issues, fmt.Sprintf("FUSIONONE_COOKIE_SAMESITE must be \"lax\" or \"none\", got %q", cfg.CookieSameSite))
	}

	// ── Brevo HTTPS email (all application email) ──────────────────────────────
	cfg.Brevo = brevo.Config{
		APIKey:      strings.TrimSpace(get("BREVO_API_KEY")),
		SenderEmail: strings.TrimSpace(get("BREVO_SENDER_EMAIL")),
		SenderName:  strings.TrimSpace(get("BREVO_SENDER_NAME")),
		Endpoint:    strings.TrimRight(strings.TrimSpace(get("BREVO_ENDPOINT")), "/"),
	}
	brevoTemplateRaw := strings.TrimSpace(get("BREVO_SECURITY_TEMPLATE_ID"))
	if cfg.Brevo.APIKey != "" || cfg.Brevo.SenderEmail != "" || brevoTemplateRaw != "" {
		// Any Brevo piece set → the full triple must be present.
		if !cfg.Brevo.Configured() || brevoTemplateRaw == "" {
			issues = append(issues, "Brevo security email needs BREVO_API_KEY + BREVO_SENDER_EMAIL + BREVO_SECURITY_TEMPLATE_ID together")
		} else {
			id, idErr := strconv.ParseInt(brevoTemplateRaw, 10, 64)
			if idErr != nil || id <= 0 {
				issues = append(issues, fmt.Sprintf("BREVO_SECURITY_TEMPLATE_ID must be a positive integer, got %q", brevoTemplateRaw))
			} else {
				cfg.BrevoSecurityTemplateID = id
			}
		}
	}

	// Brevo is the only production email transport: email verification is
	// mandatory for application readiness, so an unconfigured Brevo fails
	// closed at startup.
	if cfg.IsProduction() && !cfg.Brevo.Configured() {
		issues = append(issues, "BREVO_API_KEY and BREVO_SENDER_EMAIL are required in production (Brevo HTTPS is the only email transport)")
	}

	// ── Authentication OTP (mandatory OTP MFA) ─────────────────────────────────
	// The OTP keyed-MAC secret. Production MUST set it; development may
	// derive an ephemeral key (warned).
	otpKeyRaw := strings.TrimSpace(get("AUTH_OTP_HMAC_KEY"))
	if otpKeyRaw != "" {
		key, keyErr := base64.StdEncoding.DecodeString(otpKeyRaw)
		if keyErr != nil || len(key) < 32 {
			issues = append(issues, "AUTH_OTP_HMAC_KEY must be the base64 of at least 32 bytes")
		} else {
			cfg.OTP.OTPHMACKey = key
		}
	} else if cfg.IsProduction() {
		issues = append(issues, "AUTH_OTP_HMAC_KEY is required in production (the OTP keyed-MAC secret, base64 of at least 32 bytes)")
	} else {
		// Development convenience only: an ephemeral random key.
		cfg.OTP.OTPHMACKey = make([]byte, 32)
		if _, randErr := cryptorand.Read(cfg.OTP.OTPHMACKey); randErr != nil {
			issues = append(issues, "deriving the ephemeral AUTH_OTP_HMAC_KEY failed")
		} else {
			cfg.OTP.OTPEphemeralKey = true
		}
	}

	// The development OTP capture endpoint: enabled by default in
	// development, disabled by default in production, and an explicit
	// opt-in in production FAILS CLOSED.
	switch strings.ToLower(strings.TrimSpace(get("FUSIONONE_DEV_OTP_CAPTURE"))) {
	case "":
		cfg.OTP.DevOTPCapture = !cfg.IsProduction()
	case "true", "1", "yes", "on":
		cfg.OTP.DevOTPCapture = true
	case "false", "0", "no", "off":
		cfg.OTP.DevOTPCapture = false
	default:
		issues = append(issues, "FUSIONONE_DEV_OTP_CAPTURE must be a boolean")
	}
	if cfg.OTP.DevOTPCapture && cfg.IsProduction() {
		issues = append(issues, "FUSIONONE_DEV_OTP_CAPTURE cannot be enabled in production (fail closed)")
	}

	// ── Object storage: Cloudflare R2 (the one object storage) ────────────────
	cfg.R2 = objectstorage.R2Config{
		AccountID:       strings.TrimSpace(get("R2_ACCOUNT_ID")),
		AccessKeyID:     strings.TrimSpace(get("R2_ACCESS_KEY_ID")),
		SecretAccessKey: strings.TrimSpace(get("R2_SECRET_ACCESS_KEY")),
		PublicBucket:    strings.TrimSpace(get("R2_PUBLIC_BUCKET")),
		PrivateBucket:   strings.TrimSpace(get("R2_PRIVATE_BUCKET")),
		PublicBaseURL:   strings.TrimRight(strings.TrimSpace(get("R2_PUBLIC_BASE_URL")), "/"),
		Endpoint:        strings.TrimRight(strings.TrimSpace(get("R2_ENDPOINT")), "/"),
	}
	if cfg.R2.PublicBucket == "" {
		cfg.R2.PublicBucket = objectstorage.DefaultPublicBucket
	}
	if cfg.R2.PrivateBucket == "" {
		cfg.R2.PrivateBucket = objectstorage.DefaultPrivateBucket
	}
	if cfg.R2.AccountID == "" && cfg.R2.Endpoint != "" && cfg.R2.AccessKeyID != "" {
		// An explicit endpoint can substitute for the account id (the
		// endpoint derives the host); keep the pair rule simple below.
		cfg.R2.AccountID = "endpoint-override"
	}
	r2KeysPresent := cfg.R2.AccessKeyID != "" || cfg.R2.SecretAccessKey != ""
	if r2KeysPresent && !cfg.R2.Configured() {
		issues = append(issues, "R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY must be set together (and R2_ACCOUNT_ID or R2_ENDPOINT must identify the account)")
	}
	if cfg.R2.Configured() {
		if cfg.R2.Endpoint == "" && !isPlainAccountID(cfg.R2.AccountID) {
			issues = append(issues, fmt.Sprintf("R2_ACCOUNT_ID must be the bare account id (hex), got %q", cfg.R2.AccountID))
		}
		if cfg.R2.Endpoint != "" {
			if u, err := url.Parse(cfg.R2.Endpoint); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
				issues = append(issues, fmt.Sprintf("R2_ENDPOINT must be an origin like https://<account>.r2.cloudflarestorage.com, got %q", cfg.R2.Endpoint))
			}
		}
		if cfg.R2.PublicBaseURL == "" {
			issues = append(issues, "R2_PUBLIC_BASE_URL is required when R2 is configured (the public asset base URL, e.g. https://asset-fusionone.fusiongadgets.in)")
		} else if u, err := url.Parse(cfg.R2.PublicBaseURL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			issues = append(issues, fmt.Sprintf("R2_PUBLIC_BASE_URL must be an origin like https://assets.example.com, got %q", cfg.R2.PublicBaseURL))
		}
	}
	// Party-document storage needs object storage AND the encryption
	// master key; a half-configured combination fails closed at boot
	// rather than at first use.
	cfg.DocumentsMasterKey = strings.TrimSpace(get("DOCUMENTS_MASTER_KEY"))
	storageConfigured := cfg.R2.Configured()
	encryptionConfigured := cfg.DocumentsMasterKey != ""
	if storageConfigured != encryptionConfigured {
		issues = append(issues, "party documents need both object storage (R2) and DOCUMENTS_MASTER_KEY (currently only one side is set)")
	}
	if encryptionConfigured {
		if key, err := base64.StdEncoding.DecodeString(cfg.DocumentsMasterKey); err != nil || len(key) != 32 {
			issues = append(issues, "DOCUMENTS_MASTER_KEY must be the base64 of exactly 32 bytes")
		}
	}
	// R2 is required in production: a misconfigured deployment fails
	// closed at startup rather than silently degrading.
	if cfg.IsProduction() && !storageConfigured {
		issues = append(issues, "object storage is required in production (R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY + R2_ACCOUNT_ID or R2_ENDPOINT)")
	}

	maxDocRaw := strings.TrimSpace(get("MAX_DOCUMENT_FILE_BYTES"))
	cfg.MaxDocumentFileBytes = 10 << 20
	if maxDocRaw != "" {
		n, err := strconv.ParseInt(maxDocRaw, 10, 64)
		if err != nil || n < 1024 || n > (100<<20) {
			issues = append(issues, fmt.Sprintf("MAX_DOCUMENT_FILE_BYTES must be an integer between 1024 and 104857600, got %q", maxDocRaw))
		} else {
			cfg.MaxDocumentFileBytes = n
		}
	}

	// ── Messaging runtime (Meta Cloud API + tuning) ──────────────────────────
	// Credentials are optional by design: an unconfigured SEND capability
	// keeps the outbound worker disabled (fail-closed, never a silent
	// fallback). Tuning values validate with the reference bounds.
	msg := &cfg.Messaging
	msg.MetaAccessToken = strings.TrimSpace(get("META_ACCESS_TOKEN"))
	msg.WhatsAppPhoneNumberID = strings.TrimSpace(get("WHATSAPP_PHONE_NUMBER_ID"))
	msg.WhatsAppWabaID = strings.TrimSpace(get("WHATSAPP_WABA_ID"))
	msg.WhatsAppGraphVersion = strings.TrimSpace(get("WHATSAPP_GRAPH_VERSION"))
	msg.WhatsAppVerifyToken = strings.TrimSpace(get("WHATSAPP_VERIFY_TOKEN"))
	msg.MetaAppID = strings.TrimSpace(get("META_APP_ID"))
	msg.MetaAppSecret = strings.TrimSpace(get("META_APP_SECRET"))

	intVar := func(name string, def, min, max int) (int, bool) {
		raw := strings.TrimSpace(get(name))
		if raw == "" {
			return def, true
		}
		n, err := strconv.Atoi(raw)
		if err != nil || n < min || n > max {
			issues = append(issues, fmt.Sprintf("%s must be an integer between %d and %d, got %q", name, min, max, raw))
			return def, false
		}
		return n, true
	}
	if v, ok := intVar("MESSAGE_POLL_INTERVAL_MS", 15000, 5000, 3600000); ok {
		msg.MessagePollIntervalMs = v
	}
	if v, ok := intVar("MESSAGE_JOB_LEASE_MS", 300000, 30000, 86400000); ok {
		msg.MessageJobLeaseMs = v
	}
	if v, ok := intVar("MESSAGE_STANDARD_CONCURRENCY", 2, 1, 16); ok {
		msg.MessageStandardConcurrency = v
	}
	if v, ok := intVar("WEBHOOK_EVENT_LEASE_MS", 120000, 5000, 86400000); ok {
		msg.WebhookEventLeaseMs = v
	}
	if v, ok := intVar("WEBHOOK_EVENT_CONCURRENCY", 4, 1, 16); ok {
		msg.WebhookEventConcurrency = v
	}
	if v, ok := intVar("STALE_AWAITING_DELIVERY_MS", 86400000, 600000, 30*86400000); ok {
		msg.StaleAwaitingDeliveryMs = v
	}
	if v, ok := intVar("META_REQUEST_TIMEOUT_MS", 30000, 1000, 300000); ok {
		msg.MetaRequestTimeoutMs = v
	}
	webhookMaxRaw := strings.TrimSpace(get("WEBHOOK_MAX_BODY_BYTES"))
	msg.WebhookMaxBodyBytes = 1048576
	if webhookMaxRaw != "" {
		n, err := strconv.ParseInt(webhookMaxRaw, 10, 64)
		if err != nil || n < 1024 || n > (100<<20) {
			issues = append(issues, fmt.Sprintf("WEBHOOK_MAX_BODY_BYTES must be an integer between 1024 and 104857600, got %q", webhookMaxRaw))
		} else {
			msg.WebhookMaxBodyBytes = n
		}
	}

	if len(issues) > 0 {
		return nil, fmt.Errorf("invalid server configuration:\n  - %s", strings.Join(issues, "\n  - "))
	}
	return cfg, nil
}

// loadEnvFile parses a KEY=VALUE file. Malformed lines are ignored; the
// file is optional (an absent file is not an error).
func loadEnvFile(path string) map[string]string {
	return ReadEnvFile(path)
}

// isPlainAccountID reports whether the value looks like a bare Cloudflare
// account id (32 hex characters) — the form the R2 endpoint host requires.
func isPlainAccountID(value string) bool {
	if len(value) != 32 {
		return false
	}
	for _, c := range value {
		if !strings.ContainsRune("0123456789abcdef", c) {
			return false
		}
	}
	return true
}

// ReadEnvFile parses a KEY=VALUE file into a map. Malformed lines are
// ignored; an absent file yields an empty map. Exported for tooling and
// tests that need the same environment source.
func ReadEnvFile(path string) map[string]string {
	values := make(map[string]string)
	f, err := os.Open(filepath.Clean(path))
	if err != nil {
		return values
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		eq := strings.Index(line, "=")
		if eq <= 0 {
			continue
		}
		key := strings.TrimSpace(line[:eq])
		value := strings.TrimSpace(line[eq+1:])
		value = strings.Trim(value, `"'`)
		if key != "" {
			values[key] = value
		}
	}
	return values
}
