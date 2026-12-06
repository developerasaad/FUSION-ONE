# M2-a — Frontend Feature / Data-Access Inventory (Frozen Discovery)

> Generated 2026-10-30 by read-only subagent over `/reference/frontend/**`.
> Behavioral oracle for the Go reimplementation. Source of truth for parity.
> Snapshot basis: HEAD `7aad2d18dfb47990f5f70adc3e907b73de5bc75f`.

Stack: Vite 7 + React 19 + @supabase/supabase-js 2.112 (browser, @supabase/ssr cookie session) + TanStack Query 5 + react-router 7 + Tailwind CSS 4. Package: `fusion-one` v4.0.0. Runtime deps: exceljs (client Excel), pdfkit (client PDF), pdfjs-dist (in-app PDF rendering), fflate (tests only), lucide-react, @fontsource/roboto.

Build topology (vite.config.ts): dev server port 3000; backend proxied same-origin at `/backend` → `http://localhost:3001` (rewrite strips `/backend`); Vite plugin `fusionone-ensure-backend` self-heals a stopped backend on :3001. `VITE_FUSIONONE_BACKEND_BASE` is the backend base (`/backend` in sandbox). Manual chunks: vendor-react, vendor-supabase, vendor-query; pdfkit + exceljs + pdfjs dynamically imported (out of initial bundle).

## 1. Route Inventory

Router: `src/components/router.tsx` (createBrowserRouter). Provider stack: ToastProvider → QueryProvider → SessionProvider.

| Route | Component | Purpose | Guard / access state |
|---|---|---|---|
| `/` | Navigate → /home | redirect | — |
| `/login` | pages/auth/LoginPage.tsx | password sign-in; blocked unconfirmed → /verify-email via router state | RedirectIfAuthed (profile-incomplete → /profile-setup carrying ?redirect=) |
| `/forgot-password` | pages/auth/ForgotPasswordPage.tsx | resetPasswordForEmail → email lands on /set-password | public |
| `/set-password` | pages/auth/SetPasswordPage.tsx | invitation acceptance + recovery (?token_hash&type=invite|recovery), isolated in-memory SetupFlowClient, verifyOtp + updateUser({password}), strips query immediately | deliberately OUTSIDE RequireAppAccess; never an app session |
| `/verify-email` | pages/auth/VerifyEmailPage.tsx | EMAIL_UNVERIFIED gate: resend (auth.resend), check again (refreshAccess), sign out | RequireEmailUnverified |
| `/no-access` | pages/auth/NoAccessPage.tsx | terminal: verified but no authorized app user | RequireNoAccess |
| `/blocked` | pages/auth/BlockedPage.tsx | terminal: owner-blocked account | RequireBlocked |
| `/profile-setup` | pages/auth/ProfileSetupPage.tsx | display_name self-completion | RequireProfileSetup |
| `/onboarding` | Navigate → /setup-store | legacy URL | permanent redirect |
| `/setup-store` | pages/auth/SetupStorePage.tsx | owner-only 3-step store wizard → complete_store_setup RPC | RequireOwnerSetup (OWNER_SETUP_REQUIRED + profileComplete) |
| `/home` | pages/dashboard/DashboardPage.tsx | dashboard KPIs + recent activity | RequireAppAccess + AppShell |
| `/analytics` | pages/analytics/AnalyticsOverviewPage.tsx | Overview tab | AnalyticsLayout |
| `/analytics/sales` | AnalyticsSalesPage.tsx | Sales analytics tab | " |
| `/analytics/money` | AnalyticsMoneyPage.tsx | Money analytics tab | " |
| `/analytics/inventory` | AnalyticsInventoryPage.tsx | Inventory analytics tab | " |
| `/analytics/purchase` | AnalyticsPurchasePage.tsx | Purchase analytics tab | " |
| `/analytics/reports` | Navigate → /analytics | legacy | permanent redirect (no Reports tab) |
| `/sales` | pages/sales/SalesPage.tsx | sales invoice list (row action menu) | RequireAppAccess |
| `/sales/new` | pages/sales/NewSalePage.tsx | sale editor (stock picker, trade-ins, payment) | " |
| `/sales/:id` | pages/sales/SaleDetailPage.tsx | invoice document view (PDF viewer + sidebar: pay, payments, reminders, cancel, delete, convert-origin) | " |
| `/sales/:id/edit` | pages/sales/EditSalePage.tsx | edit prices/date/discount (update_sale RPC) | " |
| `/purchases` | pages/purchases/PurchasesPage.tsx | purchase bill list | " |
| `/purchases/new` | pages/purchases/NewPurchasePage.tsx | purchase editor (new-device lines + existing-device linkage; ?device= preselection) | " |
| `/purchases/:id` | pages/purchases/PurchaseDetailPage.tsx | bill document view + pay/payments | " |
| `/proformas` | pages/proformas/ProformasPage.tsx | quotation list | " |
| `/proformas/new` | pages/proformas/NewProformaPage.tsx | quotation editor | " |
| `/proformas/:id` | pages/proformas/ProformaDetailPage.tsx | quotation document view + convert/void | " |
| `/proformas/:id/edit` | pages/proformas/EditProformaPage.tsx | edit active quotation | " |
| `/payments` | pages/payments/PaymentsPage.tsx | payments In/Out list (?tab=in|out), per-row Send Receipt | " |
| `/messages` | pages/messages/MessagingPage.tsx | Messaging area (Overview/Automation/Templates/Payment details/History; ?tab=) | " |
| `/delivery` | Navigate → /messages | legacy URL | permanent redirect |
| `/parties` | pages/parties/PartiesPage.tsx | party directory + ledger totals | " |
| `/parties/:id` | pages/parties/PartyDetailPage.tsx | party profile + sales/purchases/documents tabs (?tab=) | " |
| `/accounts` | pages/accounts/AccountsPage.tsx | bank accounts, balances, add funds/transfer, per-account history, account/mode CRUD | " |
| `/exchange` | pages/exchange/ExchangePage.tsx | trade-in register (trade_ins ⋈ inventory) | " |
| `/inventory` | pages/inventory/InventoryPage.tsx | device registry list + add/edit device modal + "Add to Purchase" | " |
| `/financial-year` | pages/financial-year/FinancialYearPage.tsx | FY lifecycle, readiness review, close, open-year transition | " (owner-gated actions) |
| `/settings` | pages/settings/SettingsPage.tsx | Business profile only (owner-editable; logo/signature upload) | " (owner gate in page) |
| `/profile` | pages/profile/ProfilePage.tsx | account center (name edit) + owner's user management | " (team section owner-only) |
| `*` | components/NotFound.tsx | 404 | — |

Guard mechanics (src/components/guards.tsx): single access-state machine in SessionProvider; guards only map state → destination. safeReturnTo() whitelist-blocks external/`//`/auth-page return URLs. Post-auth profile-completion gate (profileComplete = non-blank display_name) precedes everything, including the store wizard.

AppShell layout modes (src/components/AppShell.tsx): invoice document views (/sales/:id, /purchases/:id, /proformas/:id, excluding /new) and list routes (/sales, /purchases, /proformas, /payments, /parties, /parties/:id, /accounts, /exchange, /inventory) get full-bleed non-scrolling <main> (page owns its scroll container); other pages use the shell's scrolling <main> with in-memory scroll restoration on Back (POP).

## 2. Data-Access Classification per Feature

The SINGLE browser Supabase client: src/platform/supabase/client.ts (createBrowserClient, publishable key, cookie storage, detectSessionInUrl: false). No admin/secret client in the browser.

### (a) Direct Supabase table reads/writes (supabase.from(...), RLS-enforced)

| Table | R/W | Where |
|---|---|---|
| users | R: self row user_type/status/display_name (SessionProvider); W: display_name self-update | components/providers/SessionProvider.tsx, features/profile/display-name.ts |
| store (singleton) | R everywhere (SessionProvider setup gate, FY provider, sidebar, invoice/detail fetchers); W: owner settings save | features/settings/api.ts, pages/settings/SettingsPage.tsx, features/{sales,purchases,proformas}/api.ts, components/providers/* |
| financial_years | R: FY list | components/providers/FinancialYearProvider.tsx, components/proformas/ConvertProformaDialog.tsx |
| sales | R: lists/detail/ledger/outstanding/analytics/notices; sale→proforma origin, proforma→converted-sale | features/sales/api.ts, features/parties/api.ts, features/analytics/{fold,outstanding}.ts, features/notices/data.ts, pages/proformas/ProformaDetailPage.tsx, pages/sales/SaleDetailPage.tsx |
| sale_items | R | features/sales/api.ts |
| trade_ins | R | features/sales/api.ts (detail), pages/exchange/ExchangePage.tsx |
| purchases | R | features/purchases/api.ts, features/parties/api.ts, features/analytics/*, features/notices/data.ts |
| purchase_items | R | features/purchases/api.ts |
| proforma_invoices | R | features/proformas/api.ts, features/analytics/fold.ts, features/notices/data.ts, pages/sales/SaleDetailPage.tsx |
| proforma_invoice_items, proforma_trade_ins | R | features/proformas/api.ts |
| payments_in / payments_out | R | features/payments/api.ts, pages/payments/PaymentsPage.tsx, features/analytics/fold.ts |
| account_transactions | R | features/accounts/api.ts, features/analytics/fold.ts |
| bank_accounts | R + W (insert/update name) | features/accounts/api.ts, pages/accounts/AccountsPage.tsx |
| payment_modes | R + W (insert/delete) | features/accounts/api.ts, pages/accounts/AccountsPage.tsx |
| inventory_items | R + W (manual insert, edit update) | features/inventory/api.ts, pages/inventory/InventoryPage.tsx |
| parties | R + W (insert/update in PartyFormModal) | features/parties/api.ts, components/parties/PartyFormModal.tsx |
| message_jobs | R only (durable status strips, history, notices) | features/messaging/queries.ts, features/messages/jobs.ts, features/notices/data.ts |
| message_deliveries | R only (job detail) | features/messaging/queries.ts |
| message_settings | R only (five auto-send switches) | features/messaging/queries.ts (useMessageSettings) |
| reminder_settings | R only (per-sale config) | features/messaging/queries.ts, features/messages/jobs.ts |
| financial_year_closings, closing_account_balances, closing_receivables, closing_payables, closing_inventory_items | R only (frozen snapshots) | features/analytics/closing.ts |

### (b) supabase.rpc(...) calls — complete list

| RPC | File | Purpose |
|---|---|---|
| create_sale (normal or proforma_id conversion mode) | features/sales/mutations.ts | atomic sale + items + trade-ins + payment (+ auto-send job arming) |
| update_sale | features/sales/mutations.ts | atomic edit (prices/date/discount) |
| cancel_sale | features/sales/mutations.ts | cancel + reversal (returns resold trade-ins) |
| delete_sale | features/sales/mutations.ts | delete (paid=0, all trade-ins in stock) |
| receive_payment | features/sales/mutations.ts | payment in against sale |
| create_trade_in_purchase_bill | features/sales/mutations.ts | recovery bill for resold trade-in |
| create_purchase (Type A existing-device / Type B new-device) | features/purchases/mutations.ts | atomic purchase + inventory + payment |
| pay_purchase | features/purchases/mutations.ts | payment out |
| list_purchase_eligible_items | features/purchases/api.ts | global eligible existing devices (fy NULL) |
| create_proforma / update_proforma / void_proforma | features/proformas/mutations.ts | quotation lifecycle |
| add_funds / transfer_funds | features/accounts/mutations.ts | account money movements |
| search_inventory | features/inventory/search.ts | ranked inventory search (p_query, p_financial_year_id, p_status, p_limit, p_offset, p_exclude_ids) |
| search_parties | features/parties/api.ts | ranked party search (combobox + directory) |
| create_financial_year / open_financial_year / close_financial_year / get_closing_readiness | features/financial-year/mutations.ts | FY lifecycle |
| complete_store_setup | pages/auth/SetupStorePage.tsx | atomic store onboarding |

### (c) Backend HTTP endpoints (fetch + Authorization: Bearer <supabase access token>; base = /backend proxy)

Client modules: src/platform/messaging/http.ts, src/features/users/api.ts, src/features/party-documents/api.ts.

Messaging (GETs bounded by 8s AbortSignal.timeout):
- GET /api/message/overview (integration + job + template health)
- PUT /api/message/settings (owner; five auto-send switches)
- POST /api/message/jobs/:jobId/retry (owner, confirm:true) · POST /api/message/jobs/:jobId/cancel (pending only)
- POST /api/message/send/sale/:saleId · /purchase/:purchaseId · /proforma/:proformaId
- POST /api/message/send/payment-in/:paymentId/receipt · /payment-out/:paymentId/receipt
- POST /api/message/send/sale/:saleId/statement · /purchase/:purchaseId/statement
- PUT /api/message/reminder/:saleId · POST /api/message/reminder/:saleId/send-now
- GET /api/message/templates · POST /api/message/templates/sync (owner) · POST /api/message/templates/provision (owner)
- GET /api/message/payment-details (owner) · PUT /api/message/payment-details (owner) · POST /api/message/payment-details/send (owner)
- POST /api/message/integration/whatsapp/sync (owner health re-check)

User management (owner-only, /api/users): GET /api/users; POST /api/users/invite; POST /api/users/:id/resend-invite; POST /api/users/:id/block; /unblock; /reset-password; POST /api/users/:id/role; DELETE /api/users/:id.

Party documents (/api/parties/:partyId/documents...): GET list; POST multipart upload; POST .../:documentId/replace (multipart); POST .../:documentId/archive; GET .../:documentId/preview and /download (decrypted stream; filename from Content-Disposition RFC 5987).

### (d) Supabase Storage direct (browser)

- Bucket store_assets (public URLs): logo + signature uploads in SetupStorePage + SettingsPage ({userId}_logo_{ts}.{ext}, getPublicUrl).
- Bucket payment-qr (private, owner-only policies): QR upload/remove in components/messaging/PaymentDetailsSection.tsx — versioned path qr-<uuid>.png|jpg, best-effort remove cleanup if the subsequent PUT payment-details fails. PNG/JPEG ≤ 2 MB client guard.

### (e) Supabase Realtime channels

Exactly ONE channel: messaging-live (src/features/messaging/live.ts, useMessagingLive() mounted once in AppShell) — see §4.

## 3. Auth Flow

SessionProvider (src/components/providers/SessionProvider.tsx) — authoritative model:
- Session read once via getSession() then kept current with onAuthStateChange. amr password rule: mainSessionAuthMethod() decodes session.user.amr[0].method (fallback: base64-decode the JWT payload); any session not established with method password is NOT an application session — one-time legacy hygiene path signs it out locally (scope:'local').
- Access states: LOADING → UNAUTHENTICATED → EMAIL_UNVERIFIED → NO_ACCESS → BLOCKED → OWNER_SETUP_REQUIRED → READY — resolved from (1) session email confirmation, (2) self-read of public.users (user_type must be owner|user else fail-closed NO_ACCESS; status !== 'active' → BLOCKED), (3) for owners, store.onboarding_complete (else OWNER_SETUP_REQUIRED).
- Profile completion is a derived post-auth gate (not a state): display_name present and non-blank. Precedes app, store wizard, and login.
- Identity change (sign-in/out) clears the whole user-scoped cache: clearQueryCache() (features/invalidate.ts) + clearInvoicePdfCache() (IndexedDB + memory PDFs).
- signOut() = Supabase default global scope (one operator per browser), then navigate /login. refreshAccess() = refreshSession() + invalidate ['app-user'] and ['store','current'].

Login (LoginPage): signInWithPassword; on "email not confirmed" navigates /verify-email with {state:{email}}; otherwise navigates to safeReturnTo(?redirect) ?? '/home'. No public signup anywhere — accounts exist only via owner invitation.

/set-password (SetPasswordPage + src/platform/supabase/setup-client.ts): isolated SetupFlowClient (separate createClient, persistSession:false, in-memory, detectSessionInUrl:false, unique storage key, autoRefresh on). One-shot URL processing: capture token_hash+type (exactly invite|recovery), strip query+hash via history.replaceState, verifyOtp({token_hash,type}), then auth.updateUser({password}). Failure mapping: otp_expired/expired/already → EXPIRED_LINK; 400/validation → INVALID_LINK; else SESSION_ERROR. On success or abandonment: terminate() → /login.

/verify-email: resend via auth.resend({type:'signup'}); "check again" via refreshAccess(); renders without a session when email carried from a blocked login.

Store setup (SetupStorePage): 3 steps (business profile + logo upload to store_assets; bank + payment modes; first FY) → one atomic complete_store_setup RPC; invalidateFinancialYears() after.

Profile setup / name edit: single mechanism updateOwnDisplayName() (features/profile/display-name.ts) — update({display_name}) on own row through narrow RLS; validation trim/1–80 chars mirrors DB; error mapping never surfaces raw Postgres errors.

User management (owner, ProfilePage + features/users/api.ts): list (derived state active|blocked|invitation_pending), invite by email (native Supabase invite → /set-password), resend invite, block/unblock, reset password, change role (owner⇄user), remove user. All via backend endpoints; frontend owner gate is UX only.

Owner-vs-user UX checks (every site): MessagingPage Payment details tab hidden for non-owners (stale ?tab=payments → Overview); AutomationSection / PaymentDetailsSection read-only notices; TemplatesSection/OverviewSection owner-only Sync/Provision/Sync-status buttons; HistorySection owner-only Retry/Cancel; SettingsPage owner-only save + uploads; FinancialYearPage owner-gated "Open year"; Sidebar role label; SendPaymentDetailsButton renders null for non-owners; usePaymentDetails enabled: isOwner.

## 4. Realtime

One channel, app-scope in AppShell (src/features/messaging/live.ts):
- Channel messaging-live, postgres_changes, event * on:
  - public.message_jobs → toast on automatic-trigger failed/ambiguous jobs (job-type labels: Invoice message / Payment reminder / Payment receipt / Payment statement / Payment details) + invalidateMessageJobCaches (overview, jobs list, jobs-ref strips, notices, specific job).
  - public.message_deliveries → invalidate the parent job's caches.
  - public.message_templates → invalidate ['messaging','templates'] + ['messaging','overview'].
  - public.message_integration → invalidate ['messaging','overview'] (telemetry refresh).
- On CHANNEL_ERROR/TIMED_OUT the channel is removed (later mount resubscribes). Non-blocking by construction.
- Pinned by src/test/appPresence.test.tsx: exactly one realtime channel per client, never dropped/duplicated on navigation.

No other realtime usage (sales/purchases/inventory refresh via semantic query invalidation after mutations).

## 5. Invoice / Document Viewer

In-app PDF document view for /sales/:id, /purchases/:id, /proformas/:id:
- PDF bytes are 100% client-side today: features/invoice/download.ts buildInvoicePdf() = loadInvoiceData (shared TanStack cache; RLS browser reads via features/{sales,purchases,proformas}/api.ts fetchers) → builders.ts (buildSaleInvoiceData / buildPurchaseInvoiceData / buildProformaInvoiceData → canonical InvoiceData) → content-fingerprint cache (features/invoice/pdf-cache.ts: key = rendererVersion 1 : type : id : cyrb128 digest of canonical-JSON InvoiceData; module Map + IndexedDB fusionone-invoice-pdfs/pdfs, max 50, cleared on sign-out) → on miss, render with browser PDFKit (features/invoice/renderers/pdfkit.ts, "Prestige" template: A4 595.28×841.89, gold bar, brand colors, embedded logo/signature fetched as PNG/JPEG bytes, amount-in-words Lakh/Crore, trade-in green block, SVG header icons; pdfkit.standalone.js dynamically imported).
- Viewer (components/invoice/InvoicePdfViewer.tsx): pdf.js (pdfjs-dist v6, dynamic import + worker URL import, idle prewarm) renders pages to canvases; progressive rendering via IntersectionObserver (first 2 pages eager), zoom (0.2–4×, step 1.25), fit-width with ResizeObserver, page indicator, regenerate button; loading = clean reserved A4 sheet; inline error + retry.
- Hook features/invoice/useInvoicePdf.ts: regenerates on detail-query dataUpdatedAt revision; keeps current document visible during background refresh; manual refresh() forces cache bypass.
- Layout: components/invoice/InvoiceViewLayout.tsx (stationary PageHeader + banners + two-column workspace; PDF column is the single vertical scroller) + InvoiceViewSkeleton, InvoiceViewError.
- Action sidebar (components/invoice/InvoiceSidebar.tsx): invoice info; Export = Save PDF / Share / Print (one artifact behind all); WhatsApp section = InvoiceWhatsAppShare; module sections (Payment, Invoice, Quotation actions per page). deriveInvoiceStatus (components/invoice/invoiceStatus.tsx): cancelled/converted/void/paid/partial/unpaid/active.
- Save PDF: downloadInvoicePdf → <a download> with invoicePdfFilename(billNumber) = {bill_number}.pdf.
- Native share: features/invoice/share.ts — Web Share API navigator.share({files:[File]}) gated by isNativeFileShareSupported() + canShare; payload ONLY the PDF file; AbortError resolves silently.
- Print: features/invoice/print.ts — hidden iframe + blob URL, viewer-readiness handshake, focus + print(), afterprint cleanup.
- Quick actions: features/invoice/useInvoiceQuickActions.ts (savePdf / shareViaWhatsApp / share / print) — WhatsApp share is a separate durable backend intent, never the native share.
- WhatsApp attachment (components/invoice/InvoiceWhatsAppShare.tsx): button posts the Message System send endpoint (202 durable intent); durable status line from useMessageJobsForRef (message_jobs RLS read, live-refreshed by Realtime): queued/sending/awaiting delivery/delivered/failed/ambiguous labels with error codes.
- Payments dialog (components/payments/PaymentsDialog.tsx): per-invoice payment history (payments_in/out), per-payment Send Receipt (sendPaymentInReceipt / sendPaymentOutReceipt), footer Send Payment Statement. Aggregate paid/due always from the authoritative invoice row, never recomputed.
- Payment recording (components/payments/PaymentDialog.tsx): one dialog for lists + detail; sales → receive_payment, purchases → pay_purchase; date window = max(bill date, open-year start) … min(open-year end, today); invalidation via invalidateSales/invalidatePurchases + invalidateAccountMoney.
- Reminder dialog (components/invoice/ReminderDialog.tsx): per-sale reminder config — reads reminder_settings + useMessageJobsForRef('sale', id); Save → PUT /api/message/reminder/:saleId; Send Now → POST .../send-now; explicit states for fully paid / cancelled / limit reached / next scheduled.
- Party documents viewer (components/party-documents/DocumentPreviewDialog.tsx + PartyDocumentsTab.tsx): backend-decrypted blob; images inline; PDFs with the same lazily loaded pdf.js module; separate Download action.

## 6. Reports / Exports

No separate Reports page — reports are Export actions inside each Analytics tab, one shared dialog (components/analytics/ExportDialog.tsx).
- Catalogue (features/reports/catalogue.ts): six report ids: business-summary (Overview), sales-register (Sales), money-register (Money), inventory-snapshot + inventory-acquisitions (Inventory, scope choice in-dialog), purchase-register (Purchase). dateKind: period for all except inventory-snapshot (as-of).
- Excel generation is 100% client-side with ExcelJS (dynamically imported in features/reports/excel/workbook.ts). No backend involvement. No CSV or PDF report exports.
- Data assembly (features/reports/data.ts buildReportDatasets): folds the same analytics fold + validated export period into normalized datasets (worksheets of table blocks + summary blocks with ColumnDefs); reuses authoritative metric functions; UTC-midnight excelDate() for timezone-exact serials.
- Sheet names: Summary (Business Summary); Sales Register + Sale Items; Money Register (+ Period Totals block); Inventory Register (snapshot); Inventory Acquisitions; Purchase Register + Purchase Items.
- Export period model (features/reports/exportPeriod.ts): presets This Month / Last Month / Financial Year / Custom Period, FY-clamped inclusive; opens on the workspace's current period.
- Renderer/theme (features/reports/excel/renderer.ts, theme.ts): masthead = store name (row 1), store contact (row 2), report title (row 3), Period/As-of · FY · Generated (row 4); Calibri; slate palette + indigo accent FF4F46E5; money format "₹"#,##0.00;[Red]-"₹"#,##0.00; date dd mmm yyyy; hidden gridlines; single normal view (no frozen panes/AutoFilter/charts); fit-to-width print setup with repeated header rows and page-number footer; totals row with accent rule; internal movements (transfers/opening balances) listed but excluded from totals; explicit empty states.
- Filenames (features/reports/export.ts): {StoreSlug}_{ReportSlug}_{FY2026-2027|AsOfDate}.xlsx; blob <a download>.
- Workbook metadata: creator/lastModifiedBy = configured store (fallback "FUSION ONE Reports").

## 7. Messaging UI (/messages)

Tabs: Overview, Automation, Templates, Payment details (owner-only), History. NO Integration tab (stale ?tab=integration → Overview — pinned in src/test/messagingTabs.test.tsx). /delivery redirects here.

| Tab | Component | Shows | Data source |
|---|---|---|---|
| Overview | OverviewSection.tsx | WhatsApp Business integration card (Ready/Configuration incomplete + precise missing env-var NAMES), fact rows (phone, WABA id, phone-number id, on-Business-app, platform, account status, last Meta check / webhook / successful send), Message activity counts (pending/processing/awaiting delivery/failed/ambiguous/sent today), Template readiness counts + status-dot strip | ONE read: GET /api/message/overview; owner "Sync status" → POST /api/message/integration/whatsapp/sync |
| Automation | AutomationSection.tsx | Five automatic-sending switches (Sales Invoice, Purchase Bill, Quotation/Proforma, Payment Receipt In/Out — receipts only for subsequent payments; statements manual-only; reminders per invoice). Owner-editable, optimistic toggles with rollback | READ: direct RLS read of message_settings singleton (useMessageSettings); WRITE: PUT /api/message/settings |
| Templates | TemplatesSection.tsx | The ten WhatsApp templates (logicalKey, Meta name/version/category, status badge, language, document-header/pay-button flags, last synced, last error, expandable wording preview with {{variable}} pills); owner Sync statuses + Provision missing (confirm modal) | GET /api/message/templates; POST /api/message/templates/sync; POST /api/message/templates/provision |
| Payment details | PaymentDetailsSection.tsx (owner) | Enabled toggle, UPI ID field (validated /^[\w.\-]{2,64}@[a-zA-Z]{2,32}$/), QR preview (short-lived signed URL from backend) + Replace QR upload; enable gated on complete config | GET/PUT /api/message/payment-details; QR upload browser-side to private payment-qr bucket (versioned path; orphan cleanup on failed save) |
| History | HistorySection.tsx | Status-filter chips (All/pending/processing/awaiting_delivery/succeeded/failed/ambiguous/cancelled), keyset-paginated job list (50/page, created_at DESC), details modal with dual state (Job: X / WhatsApp: Y), delivery attempts (wamid, error codes, submitted/delivered/read), owner Retry (confirm; ambiguous carries duplicate-send warning) + Cancel (pending only) | List: direct RLS message_jobs infinite query; detail: message_jobs + message_deliveries; actions: POST /api/message/jobs/:id/retry / cancel |

Template management: registry-driven, fixed wording from the code manifest — no template editing in the UI. Reminder settings: per-invoice via ReminderDialog. Payment-details preview: owner sees current QR via qrPreviewUrl (short-lived signed URL); "Send payment details" per party = SendPaymentDetailsButton on Party Detail (owner-only; backend owns 24h suppression + service window). Status vocabulary/badges/time formatting: components/messaging/status.tsx (formatWhen "Today, 2:42 PM" / "4 Oct 2025, 2:42 PM"; formatAge 2m/4h/3d).

Legacy mirror modules features/messages/jobs.ts + settings.ts exist (older read layer) — the live query layer is features/messaging/queries.ts.

## 8. State Management

TanStack Query (components/providers/QueryProvider.tsx): one QueryClient, defaults staleTime 5min, gcTime 30min, retry 1, refetchOnReconnect false, refetchOnWindowFocus false. Client registered to a module handle (features/invalidate.ts) so the invoice PDF pipeline and semantic invalidators share the SAME cache.

Semantic invalidation (features/invalidate.ts): invalidateStore, clearQueryCache (sign-out), invalidateFinancialYears (full financial surface), invalidateBanking, invalidateParties, invalidateInventory, invalidateSales, invalidatePurchases, invalidateProformas, invalidateAccountMoney, invalidatePartyDocuments; messaging has invalidateMessageJobCaches.

FY-aware cache keys: ['sales-page', fyId], ['purchases-page', fyId], ['proformas-page', fyId], ['payments-page', fyId], ['accounts-page', fyId], ['exchange-page', fyId], ['parties-ledger', fyId], ['inventory-page', fyFilter|'all'], ['purchase-eligible', fyId]; search keys ['inventory-search', scope, status, query], ['parties','options',q]; detail keys ['sale-detail', id] etc.; ['analytics','fold',fyId]; cross-FY ['outstanding']; ['closing','snapshot',fyId]; ['notices','data']; ['messaging', …] with 15s staleTime.

Client-side business calculations (complete list):
- features/analytics/metrics.ts — THE authoritative layer (pure functions): num coercion, dateInRange, monthsInRange, daysBetween, isVirtualAcquisition (PUR-TRD- prefix OR all items trade-in sourced), salesMetrics (total/invoice count/avg/paid/outstanding/highest/trade-in credit/discount/cancelled count over active sales by business date), monthlyTrend, paymentStateBreakdown (paid/partial/unpaid), salesProductBreakdown/topProducts/brandSalesBreakdown, salesMonthlyBreakdown, topCustomers, purchasesMetrics (+ virtualBillCount), purchaseTrend (adaptive monthly/daily), ledger semantics (isInternalLedgerMovement, ledgerTransactionType, receiptNumber RCP-{IN|OUT}-{YYYYMMDD}-{id8}), moneyMetrics, receivablesTotal/payablesTotal, receivablesAgeing (0–30/31–60/61–90/90+ buckets by bill business date), outstandingCustomers, inventoryValuation (cost = Σ purchase_price, selling = Σ base_selling_price, potential margin, in-stock only), inventoryAge (from row's own created_at), inventoryAgeing (90+ regular / 60+ trade-in flags), brandDistribution, stockComposition, tradeInMetrics, computePartyLedgers/computePartyDues, paymentMethodBreakdown (mode name → bank Cash → Other), overviewKpis.
- features/analytics/fold.ts — the FY-scoped dataset (10 parallel Supabase reads: sales+items+trade-ins, purchases+items, payments in/out, account transactions, GLOBAL inventory_items, proformas, bank accounts, payment modes, parties) with PostgREST embed normalization.
- features/analytics/outstanding.ts — cross-FY current outstanding (active, due>0, all years) + totals fold.
- features/analytics/closing.ts — frozen closing-record readers.
- features/analytics/workspace.tsx — as-at positions resolution (open year → live cross-FY outstanding + global valuation; closed year → frozen closing record).
- features/dashboard/api.ts — dashboard metrics derived from the fold (today/this-month sales & purchases excluding virtual bills, stock valuation KPIs, receivables/payables per open/closed year, Recent Activity merge of sales/purchases/paymentsIn/paymentsOut capped 5).
- features/notices/detectors.ts — notice fold over cross-FY dataset (thresholds in types.ts: overdue 30d/critical 90d, old inventory 90d, trade-in aging 60d, stale proforma 30d).
- features/invoice/builders.ts + view-model.ts — invoice derivations (per-item discount = base − sold; subtotal = Σ base; discount = item + additional; amount-in-words Lakh/Crore; formatCurrency "… Rs.").
- features/accounts/api.ts — computeBalances (credit−debit fold), getTransactionLabel/Color, clampToFinancialYear, formatINR.
- pages/parties/* — per-party period totals (selected-FY rows) vs cross-FY outstanding dues folds.
- components/invoice/invoiceStatus.tsx deriveInvoiceStatus — display status semantics.
- features/messages/jobs.ts + ReminderDialog — summarizeReminderState (configured/enabled/fullyPaid/cancelled/limitReached/nextRunAt/pending/failed).
- components/payments/PaymentDialog.tsx — open-year payment date-window math.
- features/analytics/period.ts + features/reports/exportPeriod.ts — FY-clamped period resolution/labels/URL codec.
- Sale/purchase/proforma editors keep live client-side math for UX only (server recomputes all totals in RPCs — documented in features/sales/mutations.ts).
- Money formatting canon: formatMoney (features/validation/fields.ts, en-IN 2dp), money() "… Rs." and moneyCompact k/L/Cr (components/analytics/format.ts), formatPhoneDisplay "+91 98765 43210".

## 9. Navigation / Layout

- App shell (components/AppShell.tsx): FinancialYearProvider → h-screen column: Header + (Sidebar + main). Document/list routes swap to full-bleed non-scrolling main. In-memory scroll restoration (useMainScrollRestoration, 60-path cap); lists restore their own viewport (useViewportScrollRestore + scroll-memory.ts).
- Header (components/Header.tsx): FUSION ONE branding (/Logo_Rounded.png); Read Only badge when selected FY isn't open; Messages link (in header, not sidebar); Notifications bell (notices dropdown, severity-styled rows, critical-count badge); FY picker (open/closed selectable, upcoming listed-but-disabled; "FY 2026–2027" labels); amber "This financial year has ended" banner for an open year past its end date.
- Sidebar (components/Sidebar.tsx): icon rail < md, labeled 144px ≥ md. Items: Dashboard /home, Analytics, Sales, Purchases, Inventory, Parties, Payments, Exchange, Accounts, Proforma, Financial Year, Settings. (/home not /dashboard — platform-proxy redirect-loop constraint. Messages in header.) Bottom profile dropdown: store logo/initial, store name, role label, Profile link, Sign Out. Store data via shared useStore.
- Styling: Tailwind CSS 4 (@import "tailwindcss" + @theme font token, src/index.css); Roboto 300/400/500/700 via @fontsource/roboto; slate/indigo palette; global hidden scrollbars; 120ms dialog fades / 100ms menu fades; single animate-pulse per skeleton region; full prefers-reduced-motion handling. Design tokens minimal (one font-sans token); utility classes + cn (clsx+tailwind-merge).
- Toast/error UX (components/ui/Toast.tsx): portal bottom-right, success/error/warning/info, auto-dismiss 5s, dismiss button. Mutations toast success with human messages; P0001 RPC business errors pass through verbatim, others collapse to friendly text (mapPurchaseSaveError, mapUpdateError); inline field errors use useFieldErrors (untouched → quiet, blurred → validate, submit → validate all + focus first invalid). Skeletons render geometry immediately; shimmer after grace period (useSkeletonDelay).
- Back navigation (components/useAppBack.ts): history-back with fallback for direct entries; editors replace history on successful save.
- UI kit (components/ui/*): Button, Input, PasswordInput, MoneyInput, ImeiInput, RamRomInput, Select, Combobox, Textarea, Modal, Card, Skeleton, Toast, SegmentedTabs, ActionMenu, DataTable/ListHeaderSkeleton/TableSearchInput/RowActions/CellLines, Amount, ViewButton, EditIconButton, form Field, anchored-overlay, use-debounced-value.
- List architecture (components/list-page/*): ListPage fixed-page layout; use-list-pagination.ts — the ONE scroll-to-load contract (request locking, retry, exhaustion; staticPagination for full-dataset lists); early-prefetch sentinel (IntersectionObserver, ~1.5 viewport look-ahead, 480px floor); ListStatusTail; ListViewport.

## 10. Frontend Tests (src/test/*, Vitest + jsdom + Testing Library; + src/features/validation/fields.test.ts)

| File | Pins |
|---|---|
| analyticsMetrics.test.ts | Every metric function: virtual-acquisition exclusion, cancellation correctness, business-date attribution, ageing buckets, valuation, rankings, party folds |
| analyticsPages.test.tsx | Five tabs exactly (no Reports), shared period state, KPI/table rendering per tab, Purchase tab semantics, loading/empty/error, notices feed, shared export dialog |
| analyticsPeriod.test.ts | Period clamping, empty windows, labels, URL codec round-trips |
| appPresence.test.tsx | ONE realtime channel per app client; navigation never drops it; app renders without waiting for it |
| business.test.ts | Invoice builder derivations, view-model formatting (Rs., Lakh/Crore words), inventory form validation, account balance fold, FY date clamp |
| exchangeNoDocument.test.tsx | Exchange page has no document column (documents belong to parties only) |
| financialYearCloseConfirm.test.tsx | 3-state lifecycle list, no "set default", readiness review gating, closing-record viewer (read-only, synthesized flag), owner-gated Open year + error toast |
| inventoryToPurchase.test.tsx | Mixed existing/new purchase payload, preselected device flow, eligibility rejection, duplicate-IMEI flag, picker, "Add to Purchase" gating (open year + eligible) |
| invoiceQuickActions.test.tsx | Each quick action invokes exactly one implementation (PDF download / durable WhatsApp send / native share / print) |
| invoiceShare.test.ts | Share capability gates, single-artifact share, AbortError dismissal, genuine failure propagation |
| invoiceSidebar.test.tsx | Export section order, Share wiring, WhatsApp as separate action |
| listPagination.test.tsx | The consolidated pagination contract, sentinel arming, scroll memory |
| listStatusTail.test.tsx | Status-tail states + DataTable fill behavior |
| messagingTabs.test.tsx | Final five tabs (no Integration), owner vs user tab visibility, overview facts, sync-status owner gating |
| notices.test.ts | Every detector lifecycle, thresholds canon, deterministic identity/dedup/ordering |
| partyDocumentsTab.test.tsx | Document list/counters, in-app image + pdf.js preview, separate download, archive confirmation, archived vs active actions, list-height chain |
| partyFormModal.test.tsx | Optional initial document on Add Party (upload after create; failure surfaces, party remains), no document section on Edit, duplicate-phone inline errors |
| paymentDetailsSection.test.tsx | Settings render, enable gate, UPI save shape, versioned QR upload + orphan cleanup, type/size rejection |
| paymentDialog.test.tsx | No-modes inline guidance, mode requirement, today-clamped open-year window, closed-FY bill payable through open year, cash account hides mode field |
| paymentsDialog.test.tsx | Authoritative aggregates, per-payment receipt send, statement send, double-click guards |
| purchaseSaveError.test.ts | P0001 passthrough, network mapping, generic collapse |
| ramRomInput.test.tsx | Accept-or-reject input contract (never rewrite) |
| reportsData.test.ts | Catalogue shape, Business Summary metrics, Sales/Money/Inventory dataset columns, exclusions, ordering |
| reportsExcel.test.ts | Workbook masthead/metadata, sheet orders, column orders, timezone-exact date serials, totals reconciliation, internal-movement exclusion, print setup, reloadable xlsx (fflate unzip verification) |
| salesPageMenu.test.tsx | Row action menu order + clarified share labels; conditional visibility for cancelled invoices |
| tradeInDialogsNoDocument.test.tsx | No document fields in trade-in dialogs (New Sale + conversion) |

## 11. Everything Else Materially Product-Visible

- Notices system (derived attention feed, no persistence): features/notices/{types,data,detectors,useNotices}.ts + header NotificationsMenu. Ten notice types (overdue receivable/payable, receivables/payables summaries, old inventory 90d, aging trade-in 60d, zero stock, FY ended, old proforma 30d, failed message job); deterministic ids → dedup on refresh; sorted severity → category → id; deep links to entity.
- Settings screen: business profile only (name/address/phone/email/website/GSTIN + logo & signature uploads to store_assets, public URLs). Owner-only editing.
- Store profile feeds invoice PDFs (logo/signature embedded), report mastheads/filenames, sidebar.
- Financial-year UI: header FY picker (open/closed selectable, upcoming visible-not-selectable), Read-Only badge, FY-ended banner; /financial-year page (create upcoming, open transition, readiness review with blocking/warning/info findings, closing-record viewer, synthesized flag). Working-year selection in-memory per session.
- Search UI: ONE canonical ranked server search per domain — search_inventory RPC (debounced 250ms, placeholderData keeps prior results, client-side excludeIds) used by every stock picker (sale editor, proforma editor, conversion dialog, inventory page via StockSearchField); search_parties RPC for party combobox (page size 20, infinite) and parties directory search (limit 50). List pages otherwise filter client-side over FY-scoped full datasets.
- Pagination conventions: infinite scroll-to-load with early prefetch sentinel (party invoices 10, party options 20, message jobs 50); static full-dataset lists (sales/purchases/proformas/payments/exchange/inventory/parties/accounts) with staticPagination; PaymentsPage/PartyDetail/Messaging tabs carry ?tab=; Analytics period carries ?period=&from=&to=.
- Currency/date formatting: en-IN everywhere; money = toLocaleString('en-IN', 2dp) with " Rs." suffix in business UI, ₹ in Excel; compact Indian scale k/L/Cr; dates "12 Mar 2026" (formatDateLabel), FY label "FY 2026–2027"; formatPhoneDisplay "+91 98765 43210"; IMEI progress "13 / 15 digits".
- Validation canon (features/validation/fields.ts): IMEI exactly 15 digits (no Luhn) + input-time digit filter; RAM/ROM N/M with accept-or-reject typing; Indian phone canonicalization to +91XXXXXXXXXX; strict parseMoney; GSTIN pattern; email optional-validator; normalizeSearchText mirrors SQL private.search_norm; trade-in device validators. use-field-errors.ts implements the app-wide inline-error interaction model.
- Party documents (the ONE document surface — FY-independent, on Party Detail → Documents tab): backend-owned private storage via /api/parties/:id/documents* (upload w/ optional initial document on party create in PartyFormModal, replace, archive, in-app preview (image or pdf.js), download with original filename). Trade-ins have NO documents (pinned by tests).
- Exchange page: trade-in register (trade_ins ⋈ inventory_items ⋈ sales, FY-filtered via sales!inner), no document logic.
- Inventory page: global device registry (optional acquisition-FY filter), add/edit device (direct inventory_items insert/update in the open year, source purchase), duplicate-IMEI guard, "Add to Purchase" row action → /purchases/new?device=… (eligible devices only, open year only), ExistingDevicePickerModal in New Purchase.
- Proforma conversion: ConvertProformaDialog — fulfillment mapping for legacy free-text lines, actual trade-ins received, payment; single atomic create_sale with proforma_id. Detail shows converted sale link; sale detail shows originating quotation.
- Dev-only perf tracing: platform/perf.ts (window.__invoicePerf; no-ops in production).
- Public assets: public/_redirects, public/_headers (SPA hosting), Logo_Rounded.png, favicon. index.html mounts #root.

## Key Implementation Takeaways

1. Two data planes today: Supabase browser client (RLS) for ALL business data + transactional RPCs for every money/numbering write; the Bun backend only owns messaging, user management, and party-document storage — always Bearer-JWT per request, never secrets in the browser.
2. One-calculation rule: all KPIs/ageing/valuation/reports/notifications derive from features/analytics/metrics.ts over the single fold — the Go implementation must preserve this or drift will break the extensive test suite.
3. One artifact rule: invoice PDF (client PDFKit + fingerprint cache) behind viewer/download/print/native-share; WhatsApp delivery is a separate backend-owned durable pipeline. Final state: Go generates the authoritative PDF; frontend viewer consumes it.
4. One realtime channel (messaging-live) whose only job is invalidation + automatic-failure toasts. Final state: Go WebSocket emitting semantic events.
5. Access-state machine + profile gate is the entire routing security model; pages never re-check auth conditions.
