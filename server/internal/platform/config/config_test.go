// Copyright (c) 2026 developerasaad
// All rights reserved.

package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeEnvFile(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), ".env")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestLoadDefaultsAndEnvFile(t *testing.T) {
	envFile := writeEnvFile(t, `
# development defaults
FUSIONONE_APP_ENV=development
FUSIONONE_LOG_LEVEL=debug
SUPABASE_DB_URL=postgresql://fusion_app.test:secret@localhost:5432/postgres
`)
	cfg, err := Load(envFile)
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if cfg.AppEnv != EnvDevelopment {
		t.Errorf("AppEnv = %q, want development", cfg.AppEnv)
	}
	if cfg.HTTPPort != 3001 {
		t.Errorf("HTTPPort = %d, want default 3001", cfg.HTTPPort)
	}
	if cfg.HTTPHost != "0.0.0.0" {
		t.Errorf("HTTPHost = %q, want 0.0.0.0", cfg.HTTPHost)
	}
	if cfg.LogLevel != "debug" {
		t.Errorf("LogLevel = %q, want debug", cfg.LogLevel)
	}
	if cfg.DatabaseURL == "" {
		t.Error("DatabaseURL should be loaded from the env file")
	}
	if cfg.IsProduction() {
		t.Error("development env must not report production")
	}
}

func TestLoadProcessEnvOverridesFile(t *testing.T) {
	envFile := writeEnvFile(t, "FUSIONONE_HTTP_PORT=4000\nSUPABASE_DB_URL=postgresql://a:b@localhost:5432/postgres\n")
	t.Setenv("FUSIONONE_HTTP_PORT", "5000")

	cfg, err := Load(envFile)
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if cfg.HTTPPort != 5000 {
		t.Errorf("HTTPPort = %d, want 5000 from process env", cfg.HTTPPort)
	}
}

func TestLoadCollectsAllIssues(t *testing.T) {
	t.Setenv("FUSIONONE_APP_ENV", "staging")
	t.Setenv("FUSIONONE_HTTP_PORT", "not-a-port")
	t.Setenv("FUSIONONE_LOG_LEVEL", "verbose")
	t.Setenv("SUPABASE_DB_URL", "http://not-a-database")

	_, err := Load(filepath.Join(t.TempDir(), "missing.env"))
	if err == nil {
		t.Fatal("expected an error for invalid configuration")
	}
	for _, want := range []string{"FUSIONONE_APP_ENV", "FUSIONONE_HTTP_PORT", "FUSIONONE_LOG_LEVEL", "SUPABASE_DB_URL"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error should mention %s; got: %v", want, err)
		}
	}
}

func TestLoadRequiresDatabaseURL(t *testing.T) {
	_, err := Load(filepath.Join(t.TempDir(), "missing.env"))
	if err == nil || !strings.Contains(err.Error(), "SUPABASE_DB_URL") {
		t.Fatalf("expected missing DB URL issue, got: %v", err)
	}
}

func TestLoadParsesAllowedOrigins(t *testing.T) {
	envFile := writeEnvFile(t, `
SUPABASE_DB_URL=postgresql://a:b@localhost:5432/postgres
FUSIONONE_ALLOWED_ORIGINS=http://localhost:3000, https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai
`)
	cfg, err := Load(envFile)
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if len(cfg.AllowedOrigins) != 2 {
		t.Fatalf("AllowedOrigins = %v, want 2 entries", cfg.AllowedOrigins)
	}
	if cfg.AppOrigin != "http://localhost:3000" {
		t.Errorf("AppOrigin = %q, want the first allowed origin as the email-link default", cfg.AppOrigin)
	}
	if cfg.CookieSameSite != "lax" {
		t.Errorf("CookieSameSite = %q, want lax default", cfg.CookieSameSite)
	}
}

func TestLoadRejectsInvalidAllowedOrigins(t *testing.T) {
	envFile := writeEnvFile(t, `
SUPABASE_DB_URL=postgresql://a:b@localhost:5432/postgres
FUSIONONE_ALLOWED_ORIGINS=http://localhost:3000,https://app.example.com/path
`)
	_, err := Load(envFile)
	if err == nil || !strings.Contains(err.Error(), "FUSIONONE_ALLOWED_ORIGINS") {
		t.Fatalf("expected an allowed-origins issue, got: %v", err)
	}
}

func TestLoadRejectsWildcardOrigin(t *testing.T) {
	envFile := writeEnvFile(t, `
SUPABASE_DB_URL=postgresql://a:b@localhost:5432/postgres
FUSIONONE_ALLOWED_ORIGINS=*
`)
	_, err := Load(envFile)
	if err == nil || !strings.Contains(err.Error(), "FUSIONONE_ALLOWED_ORIGINS") {
		t.Fatalf("expected a wildcard-origins issue, got: %v", err)
	}
}

func TestLoadAppOriginMustBeTrusted(t *testing.T) {
	envFile := writeEnvFile(t, `
SUPABASE_DB_URL=postgresql://a:b@localhost:5432/postgres
FUSIONONE_ALLOWED_ORIGINS=http://localhost:3000
FUSIONONE_APP_ORIGIN=https://elsewhere.example
`)
	_, err := Load(envFile)
	if err == nil || !strings.Contains(err.Error(), "FUSIONONE_APP_ORIGIN") {
		t.Fatalf("expected an AppOrigin consistency issue, got: %v", err)
	}
}

func TestLoadProductionRequiresAllowedOrigins(t *testing.T) {
	envFile := writeEnvFile(t, `
FUSIONONE_APP_ENV=production
SUPABASE_DB_URL=postgresql://a:b@localhost:5432/postgres
DOCUMENTS_MASTER_KEY=RlVTSU9OT05FX1RFU1RfS0VZX1BMQUNFSE9MREVSISE=
`)
	_, err := Load(envFile)
	if err == nil || !strings.Contains(err.Error(), "FUSIONONE_ALLOWED_ORIGINS") {
		t.Fatalf("expected a production allowed-origins issue, got: %v", err)
	}
}

func TestLoadOldDatabaseVariableNamesAreGone(t *testing.T) {
	// The pre-consolidation variable names must have NO effect: setting
	// them must not satisfy the DB requirement (the runtime variable is
	// SUPABASE_DB_URL only).
	envFile := writeEnvFile(t, `
FUSIONONE_DB_URL=postgresql://old:name@localhost:5432/postgres
MESSAGE_DB_URL=postgresql://old:name@localhost:5432/postgres
`)
	_, err := Load(envFile)
	if err == nil || !strings.Contains(err.Error(), "SUPABASE_DB_URL is required") {
		t.Fatalf("old DB variable names must not satisfy the runtime DSN requirement, got: %v", err)
	}
}

func TestLoadCookieSameSiteValidation(t *testing.T) {
	envFile := writeEnvFile(t, `
SUPABASE_DB_URL=postgresql://a:b@localhost:5432/postgres
FUSIONONE_COOKIE_SAMESITE=none
`)
	cfg, err := Load(envFile)
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if cfg.CookieSameSite != "none" {
		t.Errorf("CookieSameSite = %q, want none", cfg.CookieSameSite)
	}

	envFile = writeEnvFile(t, `
SUPABASE_DB_URL=postgresql://a:b@localhost:5432/postgres
FUSIONONE_COOKIE_SAMESITE=banana
`)
	_, err = Load(envFile)
	if err == nil || !strings.Contains(err.Error(), "FUSIONONE_COOKIE_SAMESITE") {
		t.Fatalf("expected a SameSite issue, got: %v", err)
	}
}
