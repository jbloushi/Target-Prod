# WhatsApp Messaging System Guide

Read this guide before changing WhatsApp shipment messages, recipient selection, templates, provider settings, retries, delivery webhooks, or message logs. It maps the production-upgraded application code and names the behavior that future changes must preserve or deliberately revise.

The current automatic shipment-notification policy is **shipper-only** (`sender`), with **only `shipment_created` -> `sender` enabled by default**. A notification's delivery recipient and the shipment's sender/receiver party data are separate concepts: the shipper may receive a message whose contents identify the receiver and describe the shipment.

All automatic shipper shipment lifecycle events use the approved `shipment_confirmation_2` template (`en_US`). OTP remains a separate authentication message and keeps its existing `otptargetlogin` template path. Login and receiver-location OTPs are generated with Node's cryptographic random generator; OTP values, full recipient numbers, message contents, template variables, credentials, and payment links must not be written to routine logs, previews, audit reveals, or CSV exports. Public location-link tokens belong in URL fragments and must be forwarded to the API in `X-Location-Token`, never in path or query strings. Shipment confirmations resolve receiver details only from explicit destination/receiver fields, using `[receiver name]` and `[receiver telephone]` as explicit missing-value placeholders. If Chatwoot cannot verify that the approved template exists in the configured inbox, dispatch fails visibly without plain-text or silent provider fallback.

The guarded historical resend utility is `backend/scripts/resend-shipment-confirmations.js`. It filters `Shipment.createdAt` by inclusive `Asia/Kuwait` dates, skips shipments with a successful confirmation log or an in-flight confirmation, and defaults to read-only dry-run. Sending requires both the printed candidate count and an exact date-range confirmation token; it disables provider fallback.

From the deployed backend directory, review the candidate set first:

```bash
node scripts/resend-shipment-confirmations.js --from=2026-10-25 --to=2026-10-26
```

After reviewing the count and masked recipients, replace `N` with the exact `Ready to send` count printed by that dry-run:

```bash
node scripts/resend-shipment-confirmations.js --from=2026-10-25 --to=2026-10-26 --send --confirm=RESEND-2026-10-25-2026-10-26 --confirm-count=N
```

## System map

| Concern | Main implementation | Responsibility |
| --- | --- | --- |
| Unified policy gate | `backend/src/services/whatsappPolicyEngine.service.js`, `backend/src/services/whatsappDecisionLog.service.js` | Evaluates global enablement, org enablement, normalized event/role rules, Kuwait quiet hours, OTP bypass, variable contracts, deduplication, and records `WhatsAppPolicyDecision` rows. |
| Dispatch, leases & reconciliation | `backend/src/services/whatsappDispatch.service.js`, `backend/src/services/whatsappFallbackApproval.service.js` | Distributed `WhatsAppQueueLease` & row-level `ShipmentNotificationLog` leases, immutable `WhatsAppDispatchAttempt` rows, `reconcileAmbiguousTimeout` (`UNRESOLVED_REVIEW`), `WhatsAppFallbackApproval` workflow, and strict sender/inbox binding. |
| Shipment-event selection & Chatwoot path | `backend/src/services/chatwootNotificationService.js` | Event mapping, Chatwoot contact/conversation lookup, strict Inbox `2` binding, template verification, status log writes, retry enqueue. |
| Provider routing & template variables | `backend/src/services/whatsappIntegration.service.js` | Routes `CHATWOOT`, `META`, `EVOLUTION`, `SHIPMENT_WHATSAPP`, `MOCK`; normalizes E.164 phone numbers; builds provider payloads; creates notification logs. |
| WhatsApp settings, defaults & catalog | `backend/src/services/whatsAppConfig.service.js`, `backend/src/controllers/settings.controller.js`, `backend/src/routes/settings.routes.js` | Reads/writes `WhatsAppConfig` (with optimistic `version`), `WhatsAppEventRule`, and `WhatsAppConfigRevision`; exposes `APPROVED_TEMPLATES_CATALOG`, `validate-credentials`, and `preview-policy`. |
| Redaction & CSV safety | `backend/src/utils/whatsappRedaction.util.js` | Phone masking (`maskPhone`), secret/OTP redaction (`redactSecrets`, `redactOtpPayload`), error sanitization, and CSV formula escaping (`escapeCsvCell`). |
| Receipt state machine & webhooks | `backend/src/services/whatsappReceipt.service.js`, `backend/src/controllers/whatsappWebhook.controller.js`, `backend/src/controllers/integration.controller.js` | Meta `X-Hub-Signature-256` raw-body HMAC verification, separate microservice secret verification, monotonic `WhatsAppReceiptEvent` state machine, Chatwoot `message_updated` handling. |
| Reporting, exports & operational alerts | `backend/src/services/whatsappReporting.service.js`, `backend/src/services/whatsappAlert.service.js`, `backend/src/controllers/adminWhatsAppLogs.controller.js` | Kuwait-time KPI reporting (`deliveryRate = delivered / accepted`, `pendingReceiptCount`), audited `REVEAL_PHONE`/`REVEAL_PAYLOAD`/`EXPORT_CSV` (`WhatsAppAuditAccessLog`), formula-safe CSV export, operational alert sweeps. |
| Admin Settings UI | `frontend/src/components/whatsapp/settings/WhatsAppSettingsWorkspace.jsx`, `frontend/src/pages/SettingsPage.jsx`, `frontend/src/pages/v2/settings/SettingsWhatsAppTabV2.jsx` | EN/AR/RTL settings workspace with optimistic concurrency (`409 VERSION_CONFLICT`), approved template picker, variable mapping validation, policy preview, and revision history. |
| Operator confirmation UI | `frontend/src/components/whatsapp/operator/WhatsAppConfirmSendModal.jsx`, `ShipmentDetailsPage.jsx`, `ShipmentDetailsV2Page.jsx`, `ManualPaymentLinkModal.jsx`, `FinanceReports.jsx`, `CustomerContextPanel.jsx` | Pre-send `previewPolicy` summary, masked recipient/sender display, required `operatorReason` for resends/quiet-hours exceptions, and queued (`202`) / blocked (`422`/`403`) handling. |
| Admin Logs, Approvals & Alerts UI | `frontend/src/components/whatsapp/logs/WhatsAppLogsDashboard.jsx`, `AdminWhatsAppLogsPage.jsx`, `AdminWhatsAppLogsV2Page.jsx`, `frontend/src/utils/whatsappLogStatus.js` | Kuwait-time filters, KPI header, masked-by-default logs, expandable timeline, audited reveal modal, confirmed resend, fallback approval/rejection, and operational alerts. |
| Persistence | `backend/prisma/schema.prisma` (`20261208120000_whatsapp_production_upgrade`) | `ShipmentNotificationLog`, `WhatsAppConfig`, `WhatsAppEventRule`, `WhatsAppConfigRevision`, `WhatsAppPolicyDecision`, `WhatsAppDispatchAttempt`, `WhatsAppFallbackApproval`, `WhatsAppReceiptEvent`, `WhatsAppQueueLease`, `WhatsAppAuditAccessLog`, `WhatsAppOperationalAlert`. |
| Background workers | `backend/src/services/queue/jobWorker.js`, `backend/src/services/whatsappQueueDrainer.service.js` | Retries `chatwoot_notify` jobs and periodically drains queued logs under `WhatsAppQueueLease` and `whatsappPolicyEngine.evaluatePolicy`. |

## Unified policy engine (`whatsappPolicyEngine.service.js`)

Every WhatsApp send entry point—automatic lifecycle triggers, background queue drainers, durable job retries, manual shipment sends, payment links, location requests, return portal links, billing statements/invoices, support templates, and auth OTPs—is gated through `whatsappPolicyEngine.evaluatePolicy(...)` before any provider request is made.

Key invariants enforced by the policy engine:

1. **No `force: true` bypass of disabled/missing rules**: Passing `force: true` never bypasses `WhatsAppConfig.enabled === false`, a disabled `WhatsAppEventRule`, or a missing `WhatsAppEventRule` (which fails closed as `BLOCK_MISSING_RULE`).
2. **Recipient alias normalization preserving disabled state**: `normalizeRecipientRole` maps `sender`/`shipper`/`merchant` -> `sender` and `receiver`/`consignee`/`customer` -> `receiver`. Explicit disabled rules (whether under legacy or canonical role names) are preserved and never overridden by defaults or UI fallbacks.
3. **Kuwait quiet hours (`22:00`–`08:00` `Asia/Kuwait`)**: Non-OTP messages evaluated during quiet hours are deferred (`DEFER_QUIET_HOURS`) unless the rule/policy allows bypass or an authorized operator supplies an explicit quiet-hours exception with `operatorReason` and confirmation.
4. **OTP immediate bypass**: Authentication OTP events (`auth_otp`, `auth_otp_login`, `receiver_location_otp`, `login_otp`) follow `authOtpPolicy` (`sendImmediately: true`, `bypassQuietHours: true`, `redactInLogsAndPreviews: true`).
5. **Fail-closed lookup errors (`DEFER_LOOKUP_ERROR`)**: If database configuration or rule lookup throws, `evaluatePolicy` catches the error and returns `DEFER_LOOKUP_ERROR` (never throwing an unhandled error or allowing an unapproved send) and raises a `POLICY_LOOKUP_FAILURE` alert.
6. **Decision audit trail**: Every evaluation records an immutable `WhatsAppPolicyDecision` row (`ALLOW`, `BLOCK_DISABLED`, `BLOCK_MISSING_RULE`, `BLOCK_INVALID_VARS`, `BLOCK_DUPLICATE`, `BLOCK_ORG_DISABLED`, `DEFER_QUIET_HOURS`, `DEFER_LOOKUP_ERROR`, `REQUIRE_FALLBACK_APPROVAL`) with `configVersion`, `ruleVersion`, and redacted metadata.

## Initial defaults and configuration (`whatsAppConfig.service.js`)

Database `WhatsAppConfig` is the authoritative configuration store (with `version` optimistic concurrency; stale saves return HTTP `409 VERSION_CONFLICT`). Every update writes an immutable `WhatsAppConfigRevision` snapshot with secrets redacted.

Initial defaults in `whatsAppConfig.service.js`:

- **Automatic `SHIPMENT_LIFECYCLE` rules (`DEFAULT_RULES`)**: **Only `shipment_created` -> `sender` (`shipment_confirmation_2`, `ONCE_PER_SHIPMENT`) starts `enabled: true`**. All other 12 lifecycle events (`pickup_scheduled`, `received_at_hub`, `verified_and_dispatched`, `out_for_delivery`, `delivery_attempt`, `delivered`, `on_hold_customs_issue`, `documents_needed`, `payment_link_ready`, `payment_confirmed`, `rto_in_transit`, `returned`) start `enabled: false`.
- **Staff Action rules (`STAFF_ACTION` / `DEFAULT_STAFF_ACTIONS_POLICY`)**: `manual_payment_request` (`payment_request_v1` -> `sender`), `location_request` (`location_request_v1` -> `receiver`), `return_portal` (`return_portal_v1` -> `receiver`), and `confirmed_resend` (`shipment_confirmation_2` -> `sender`, `requiresReason: true`) start enabled; `customer_engagement` starts disabled.
- **Auth/OTP, Billing & Support policies**:
  - `authOtpPolicy`: `otptargetlogin`, `sendImmediately: true`, `bypassQuietHours: true`, `redactInLogsAndPreviews: true`.
  - `billingPolicy`: `account_statement_v1` / `invoice_notification_v1`, `recipientRole: 'billing_contact'`, Kuwait quiet hours `22:00`–`08:00` (`Asia/Kuwait`).
  - `supportPolicy`: `customer_inquiry_start`, `enforce24hWindow: true`, `allowInternalNotesAnytime: true`, `quietHoursAppliesToTemplates: true`.
- **Retention & Alert Thresholds**: `retentionDays: 365`, `autoDeleteEnabled: false` (explicitly locked/disabled pending retention policy review), `overdueQueueThresholdMinutes: 15`, `missingReceiptThresholdMinutes: 60`.

All `/api/settings/whatsapp*` routes (`GET/PUT /api/settings/whatsapp`, `PUT /api/settings/whatsapp/rules`, `GET /api/settings/whatsapp/revisions`, `GET /api/settings/whatsapp/templates`, `POST /api/settings/whatsapp/validate-credentials`, `POST /api/settings/whatsapp/preview-policy`) require `authController.protect` and `authorize('MANAGE_SYSTEM_SETTINGS')`.

## Queue leases, dispatch attempts, fallback approvals & sender binding

### Atomic queue leases & dispatch reconciliation (`whatsappDispatch.service.js`)

- **Distributed & row-level leases**: `acquireQueueLease` / `releaseQueueLease` use `WhatsAppQueueLease` (`lockKey`, `ownerId`, `lockedUntil`) so concurrent drainers cannot race, while `claimNotificationRowLease` / `releaseNotificationRowLease` atomically claim `ShipmentNotificationLog` rows (`leaseOwner`, `leaseExpiresAt`).
- **Immutable attempt history**: Each provider call creates a `WhatsAppDispatchAttempt` (`beginDispatchAttempt` / `completeDispatchAttempt`) recording `attemptNumber`, `provider`, intended vs. confirmed sender/inbox, `providerMessageId`, `chatwootMessageId`, and `status`.
- **Ambiguous timeout reconciliation**: `reconcileAmbiguousTimeout` handles provider timeouts (`AMBIGUOUS_TIMEOUT`). It queries provider/Chatwoot state before any retry is permitted:
  - If confirmed sent -> transitions to `RECONCILED_ACCEPTED`.
  - If confirmed not sent -> transitions to `RECONCILED_NOT_SENT`.
  - If inconclusive or lookup is unavailable -> transitions to `UNRESOLVED_REVIEW` (`needsOperatorReview: true`) and raises an `AMBIGUOUS_DISPATCH_REVIEW` operational alert instead of blindly retrying.

### Operator fallback approval workflow (`whatsappFallbackApproval.service.js`)

Silent automatic provider failover is disabled. When a primary send fails and fallback is requested/eligible, the system records a `WhatsAppFallbackApproval` (`PENDING` -> `APPROVED` / `REJECTED` / `EXECUTED` / `EXPIRED`) referencing `previousAttemptId` and `previousAttemptEvidence`. An authorized operator (`MANAGE_SYSTEM_SETTINGS` / `MANAGE_FINANCE` / `VIEW_SYSTEM_SETTINGS` per route guard) must explicitly approve or reject via `/api/admin/whatsapp/fallback-approvals/:id/approve` (specifying `chosenProvider`, `chosenSenderId`, `chosenInboxId`, and `decisionReason`) or `/reject` before execution.

### Strict Inbox `2` vs Inbox `1` sender identity binding

On `inbox.mawthook.io`, Account `1` hosts two WhatsApp channels:
- **Inbox `1`** (`+96569656563`): Experienced Meta `131031: Business Account locked`.
- **Inbox `2`** (`+96596749435`): Active production sender channel.

`chatwootNotificationService.js` (`getChatwootConfig`) binds strictly to `expectedSenderInboxId` / `chatwootInboxId` / `CHATWOOT_INBOX_ID` and **never silently falls back to locked Inbox `1`**. `whatsappDispatch.service.js` compares intended vs. confirmed sender ID, phone, and inbox ID (`detectSenderMismatch`); any mismatch sets `senderMismatch: true` and raises an `UNEXPECTED_SENDER` operational alert.

## Webhooks, authentication & monotonic receipt state machine

### Separate webhook authentication (`whatsappWebhook.controller.js`, `integration.controller.js`)

- **Meta Cloud API (`POST /api/whatsapp/webhook` and aliases)**: Requires valid `X-Hub-Signature-256` HMAC-SHA256 computed over `req.rawBody` using the configured Meta App Secret. Missing `rawBody`, missing signature, or invalid signature fails closed with HTTP `401`/`403`.
- **Remote microservice (`msg.target-kw.com`)**: Verified separately via `resolveMicroserviceSecrets()` with no hardcoded secret fallback.
- **Chatwoot events (`integration.controller.js`)**: Handled on `/api/integrations/chatwoot/webhook` with Chatwoot webhook signature verification, separate from Meta/microservice status callbacks.

### Monotonic `WhatsAppReceiptEvent` state machine (`whatsappReceipt.service.js`)

Receipt callbacks are persisted idempotently in `WhatsAppReceiptEvent` (`idempotencyHash @unique`) and applied monotonically:

- **Rank order**: `UNKNOWN` (`0`) < `PENDING_RECEIPT` (`1`) < `ACCEPTED` (`2`) < `DELIVERED` (`3`) < `READ` (`4`).
- **Downgrade protection**: Lower-ranked callbacks never overwrite higher-ranked states (e.g. `ACCEPTED`/`SENT` cannot downgrade `DELIVERED` or `READ`), and `FAILED` does not overwrite `DELIVERED` or `READ`.
- **Honest timestamps & previews**: `sentAt` is **never** derived from `createdAt`. `QUEUED`, `SKIPPED`, `DEFERRED`, and `BLOCKED` logs keep `sentAt: null`. Historical rows without exact rendered message snapshots are marked `isEstimatedPreview: true` and labeled `Estimated` in the UI.

## Logs, audited reveal, CSV export, Kuwait reporting & alerts

- **Masked-by-default logs & no `wa.me` links**: `ShipmentNotificationLog` UI tables, cards, and detail panels display masked phone numbers and redacted payloads (`whatsappRedaction.util.js`), with `wa.me` links removed.
- **Audited Reveal & Export (`WhatsAppAuditAccessLog`)**: `POST /api/admin/whatsapp/logs/:id/reveal` (`REVEAL_PHONE` / `REVEAL_PAYLOAD`) and `GET /api/admin/whatsapp/logs/export` (`EXPORT_CSV`) require elevated permissions (`PLATFORM_ADMIN_FINANCE_CAPS`; `org_manager` / `MANAGE_ORG_USERS` is excluded) and record an immutable `WhatsAppAuditAccessLog` entry with actor, reason, and row count. OTP payloads are blocked from reveal and redacted from exports.
- **Formula-safe CSV export**: `escapeCsvCell` in `whatsappRedaction.util.js` neutralizes cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r`.
- **Kuwait-time reporting (`whatsappReporting.service.js`)**: Date filters align to `Asia/Kuwait` (`UTC+03:00`) day boundaries. `GET /api/admin/whatsapp/reports/summary` computes `deliveryRate = delivered / accepted` (with `read` implying `delivered` and never double-counted) alongside `pendingReceiptCount` so accepted-but-unconfirmed messages are never misreported as delivered.
- **Operational alerts (`whatsappAlert.service.js`)**: Sweeps and surfaces `UNEXPECTED_SENDER`, `SUSPECTED_DUPLICATE`, `OVERDUE_QUEUE` (> `overdueQueueThresholdMinutes`, default 15m), `MISSING_RECEIPT` (> `missingReceiptThresholdMinutes`, default 60m), `AMBIGUOUS_DISPATCH_REVIEW`, and `POLICY_LOOKUP_FAILURE` via `/api/admin/whatsapp/alerts*`.

## Rollout & rollback procedure

### Production rollout

1. **Apply additive database migration**:
   - Unset any conflicting shell `DATABASE_URL` if needed so `backend/.env` MySQL is targeted, then run:
     ```bash
     cd backend
     node ./node_modules/prisma/build/index.js migrate deploy
     ```
   - This applies `20261208120000_whatsapp_production_upgrade` additively—preserving all existing `ShipmentNotificationLog` rows and IDs while adding the new policy, attempt, approval, receipt, lease, audit-access, and alert tables.
2. **Verify provider callback authentication compatibility before enabling strict receipt auth**:
   - Confirm `WHATSAPP_META_APP_SECRET` (or `systemSettings.whatsapp.metaAppSecret`) is configured and matches the Meta App Dashboard secret for `X-Hub-Signature-256` verification over `req.rawBody`.
   - Confirm remote microservice callback secrets (`resolveMicroserviceSecrets()`) and Chatwoot webhook secret (`CHATWOOT_WEBHOOK_SECRET`) are configured in production before routing live webhook traffic.
   - Verify in `WhatsAppConfig` that `expectedSenderInboxId` / `chatwootInboxId` is explicitly bound to Inbox `2` (`+96596749435`) and not locked Inbox `1` (`+96569656563`).
3. **Validate with naturally occurring events**:
   - **Do not send unauthorized live customer test messages.**
   - Observe naturally occurring `shipment_created` -> `sender` events, OTP sends, and operator-initiated actions in `/admin/whatsapp-logs` (or `/admin/whatsapp-logs-v2`), confirming `WhatsAppPolicyDecision`, `WhatsAppDispatchAttempt`, `WhatsAppReceiptEvent` transitions, and zero `UNEXPECTED_SENDER` / `POLICY_LOOKUP_FAILURE` alerts.

### Application rollback (preserving all audit records)

If a production regression requires rolling back the application deployment:

1. **Roll back application code only** (redeploy the previous backend/frontend release artifact or container image).
2. **NEVER drop or truncate the additive audit/operational tables**:
   - Preserve `ShipmentNotificationLog`
   - Preserve `WhatsAppConfigRevision`
   - Preserve `WhatsAppPolicyDecision`
   - Preserve `WhatsAppDispatchAttempt`
   - Preserve `WhatsAppFallbackApproval`
   - Preserve `WhatsAppReceiptEvent`
   - Preserve `WhatsAppAuditAccessLog`
   - Preserve `WhatsAppOperationalAlert`
   - Preserve `WhatsAppQueueLease`
3. Because `20261208120000_whatsapp_production_upgrade` is additive, keeping these tables intact preserves the full forensic audit trail of policy decisions, dispatch attempts, operator reveals, and receipt events across any application rollback.

## Primary code tests

Backend Jest suites (run from `backend/` via `node ./node_modules/jest/bin/jest.js`):
- `whatsappPolicyEngine.test.js`
- `whatsappSettingsApi.test.js`
- `whatsappDispatchReconciliation.test.js`
- `whatsappFallbackApproval.test.js`
- `whatsappWebhookReceipts.test.js`
- `whatsappLogsReportingAlerts.test.js`
- `whatsappQueueDrainer.test.js`
- `chatwootOutboundDispatch.test.js`
- `chatwootDeliveryStatusWebhook.test.js`
- `adminWhatsappManualSend.test.js`
- `adminWhatsAppLogStatus.test.js`
- `whatsappTemplateCatalogParity.test.js`
- `whatsappRouter.test.js`
- `whatsappPaymentQuietBypass.test.js`

Frontend Vitest suites (run from `frontend/` via `npx vitest run`):
- `src/utils/whatsappLogStatus.test.js`
- `src/pages/SettingsPage.test.jsx`
- `src/pages/AdminWhatsAppLogsPage.test.jsx`
- `src/components/shipments/ManualPaymentLinkModal.test.jsx`
