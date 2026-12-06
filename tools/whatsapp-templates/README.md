# FUSION ONE WhatsApp Template Operator Tool (mandate §40)

A small, operator-only Bun/TypeScript CLI for the FUSION ONE WhatsApp message
templates. **Meta is the authority** for whether a template exists and whether
it is approved — this tool only *inspects* Meta's state and, when explicitly
asked, *provisions missing templates*. It reads the canonical template
manifest and talks to the Meta Graph API directly. Nothing else.

This is **not backend runtime**. The application (Go server + React app) never
consults this tool, and this tool never consults the application.

## What it does

- Loads the canonical manifest
  (`server/internal/domain/messages/templates.json`, read **by path only** —
  no server code is imported) and validates it.
- Reads the required Meta environment variables (optionally from an env file).
- Lists current templates directly from Meta via the **exact** configured
  Graph API version.
- Matches each manifest entry by **exact template name + exact language**
  (case-sensitive) and prints a status table:
  `APPROVED` / `PENDING` / `REJECTED` / `MISSING` /
  `OTHER-STATUS:<raw Meta status>` (e.g. `PAUSED`, `DISABLED`, `ARCHIVED`,
  `PENDING_DELETION`, `IN_APPEAL`, `LIMIT_EXCEEDED`, `DELETED`).
- Creates missing templates **only when explicitly asked**, then re-reads
  Meta to report the actual result. Duplicate-create races (someone else
  created the template between our list and our create) are tolerated by
  re-reading Meta and reporting the real status.

## Commands

Run from `tools/whatsapp-templates/`:

```bash
bun run index.ts                 # CHECK (default): status table for every manifest entry
bun run index.ts --dry-run       # check is read-only; --dry-run is a no-op here

bun run index.ts --create-missing            # create ONLY entries whose exact name+language
                                            # is absent from Meta (existing ones untouched)
bun run index.ts --create-missing --dry-run  # print the exact create payloads, send nothing

bun run index.ts --create sale_invoice       # create exactly this logical key;
                                            # errors if it already exists (never replaces)

bun run index.ts --manifest <path>           # override the manifest path
bun run index.ts --env-file <path>           # override the env file path
bun run index.ts --help                      # usage
```

`--dry-run` still requires credentials: determining *what is missing* needs a
(readonly) listing from Meta.

## Environment variables

| Variable | Purpose |
|---|---|
| `META_ACCESS_TOKEN` | Meta system-user access token (secret — never printed) |
| `WHATSAPP_WABA_ID` | WhatsApp Business Account id |
| `WHATSAPP_GRAPH_VERSION` | Graph API version (e.g. `v21.0`) — used **exactly** as configured, never substituted or silently upgraded |

`META_APP_ID` is **not** needed (this tool performs no sample-media upload —
see the caveat below).

Sources, in precedence order:

1. Real environment variables (always win).
2. `--env-file <path>` (a simple `KEY=VALUE` file; comments and blank lines
   ignored; an explicitly given file must exist).
3. Default env file `<repo>/server/.env` — loaded **only if it exists**.

Missing variables are reported **by name only**; values are never printed. If
required variables are absent the tool exits `1` before contacting Meta.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success (check completed; all requested creates done) |
| `1` | Error — missing env, invalid manifest, Meta API failure, `--create` on an existing template, unknown logical key |
| `2` | Usage error (bad/unknown arguments) |

## What this tool NEVER does

- Never touches PostgreSQL or any FUSION ONE database table.
- Never calls FUSION ONE application/runtime HTTP APIs.
- Never runs on server startup or automatically in deployment — an operator
  must invoke it by hand.
- Never deletes templates (deletion is a manual operator decision in Meta
  Business Manager; note Meta freezes names of deleted **approved** templates
  for 30 days).
- Never replaces, edits, or blindly recreates existing templates —
  `--create-missing` only creates what is absent; `--create <key>` refuses
  when the template already exists.
- Never substitutes or upgrades the Graph API version — the configured string
  is used verbatim.
- The application runtime never consults this tool (and this tool never
  writes the manifest or any application state).

## Creation payload & the sample-media caveat

Creation-time components differ from send-time components. For each manifest
entry the tool sends:

```jsonc
{
  "name": "fusionone_sale_invoice_v1",
  "language": "en_US",
  "category": "UTILITY",
  "parameter_format": "POSITIONAL",
  "components": [
    { "type": "HEADER", "format": "DOCUMENT" },          // no example (see caveat)
    { "type": "BODY", "text": "…{{1}}…{{2}}…",
      "example": { "body_text": [["Rahul Sharma", "SAL-1048"]] } },  // array of arrays
    { "type": "FOOTER", "text": "FUSION GADGETS" },
    { "type": "BUTTONS", "buttons": [{ "type": "QUICK_REPLY", "text": "Pay now" }] }  // payable entries only
  ]
}
```

**Sample-media caveat:** a `DOCUMENT` header example requires a sample media
handle obtained through the Graph Resumable Upload API on the *app id*
(`POST /{APP_ID}/uploads?file_name=…&file_length=…&file_type=application/pdf`,
then upload the PDF binary at offset 0 → `{ "h": "<handle>" }`, used as
`example.header_handle`). To keep this one-time tool simple and free of a PDF
renderer, it creates templates **without** the header example. If Meta rejects
the create for a missing header sample (its enforcement varies), attach a
sample PDF manually in Meta Business Manager (Account Tools → Message
Templates → the template → add sample media) — everything else in the created
template matches the manifest. `--dry-run` shows the exact payload before
anything is sent.

Quick-reply buttons are created with their label text only (`Pay now`), per
the documented creation contract; button *payloads* are a send-time/runtime
concern, not something this tool provisions.

## Layout

| File | Role |
|---|---|
| `index.ts` | CLI entry: arg parsing, env loading, check/create orchestration, output |
| `manifest.ts` | Manifest loading + validation (pure) |
| `match.ts` | Exact name+language matching + status classification (pure) |
| `meta.ts` | Meta Graph API wrappers + create-payload builder (pure builder, thin fetch wrappers) |
| `env.ts` | Env-file parsing + required-variable resolution (pure; never prints values) |
| `index.test.ts` | Unit tests for the pure parts (`bun test`; no network) |

No external dependencies — Bun's built-in `fetch` and the Node standard
library only.
