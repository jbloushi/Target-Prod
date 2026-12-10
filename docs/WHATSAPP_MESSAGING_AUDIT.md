# WhatsApp Messaging Audit

**Initial Review:** 2026-10-26  
**Supplemental Scan:** 2026-11-20  
**Production Upgrade Resolution:** 2026-12-08 (branch `feat/whatsapp-production-upgrade`)  
**Scope:** Production-matched application source, Prisma schema (`20261208120000_whatsapp_production_upgrade`), backend/frontend test suites, repository documentation, plus previously supplied redacted live WhatsApp configuration, event rules, notification logs, and Chatwoot synced approved-template definitions.  
**External / Runtime Boundary:** The remote `msg.target-kw.com` microservice source lives outside this repository; live Meta/Chatwoot production verification of Inbox `2` (`+96596749435`) vs. locked Inbox `1` (`+96569656563`) and production callback secrets (`WHATSAPP_META_APP_SECRET`, microservice webhook secrets) must be confirmed in the deployed runtime environment.

Use [the WhatsApp messaging system guide](WHATSAPP_MESSAGING.md) for current architecture, rollout/rollback procedures, and agent workflow.

---

## Production Upgrade Resolution Summary (2026-12-08)

All **12 previously open audit findings** have been **resolved / hardened** in code and covered by automated backend Jest and frontend Vitest suites:

| # | Finding | Status | Key Implementation References |
| --- | --- | --- | --- |
| 1 | Template party data coupled to delivery recipient | **Resolved / Hardened** | `whatsAppConfig.service.js` (`APPROVED_TEMPLATES_CATALOG`, `forbiddenSourcePrefixes: ['shipper.']`), `whatsappPolicyEngine.service.js`, `chatwootNotificationService.js`, `whatsappIntegration.service.js` |
| 2 | Manual shipment send not role- or shipment-scoped | **Resolved / Hardened** | `whatsapp.routes.js` (`PLATFORM_OPS_CAPS`, `PLATFORM_ADMIN_FINANCE_CAPS`), `adminWhatsAppLogs.controller.js`, `whatsappPolicyEngine.service.js`, `WhatsAppConfirmSendModal.jsx` |
| 3 | Public WhatsApp status webhook accepts unauthenticated mutations | **Resolved / Hardened** | `whatsappWebhook.controller.js` (`X-Hub-Signature-256` over `req.rawBody`, `resolveMicroserviceSecrets()`), `integration.controller.js`, `whatsappReceipt.service.js` |
| 4 | Phone masking inconsistent and breaks resend path | **Resolved / Hardened** | `whatsappRedaction.util.js` (`maskPhone`), `whatsappPolicyEngine.service.js` (`normalizeE164Phone`), `adminWhatsAppLogs.controller.js`, `WhatsAppLogsDashboard.jsx` (no `wa.me` links) |
| 5 | Personal data emitted to logs and raw payload snapshots | **Resolved / Hardened** | `whatsappRedaction.util.js` (`redactSecrets`, `redactOtpPayload`, `escapeCsvCell`), `whatsappReporting.service.js` (`WhatsAppAuditAccessLog` for `REVEAL_PHONE`/`REVEAL_PAYLOAD`/`EXPORT_CSV`), `whatsAppConfig.service.js` (`autoDeleteEnabled: false`) |
| 6 | Automatic recipient policy differs between code and Settings UI | **Resolved / Hardened** | `whatsappPolicyEngine.service.js` (`evaluatePolicy`, `DEFER_LOOKUP_ERROR`, no `force: true` rule bypass), `whatsAppConfig.service.js` (`DEFAULT_RULES`: only `shipment_created` -> `sender` enabled), `WhatsAppSettingsWorkspace.jsx` (removed `DEFAULT_WHATSAPP_RULES` fallback) |
| 7 | Provider configuration has multiple sources and nonuniform precedence | **Resolved / Hardened** | `whatsAppConfig.service.js` (`WhatsAppConfig` `version` optimistic concurrency, `WhatsAppConfigRevision`), `chatwootNotificationService.js` (strict Inbox `2` binding, no silent fallback to Inbox `1`), `settings.controller.js` |
| 8 | "Sent", "submitted", "delivered", and delivery-rate metrics inconsistent | **Resolved / Hardened** | `whatsappReceipt.service.js` (monotonic `WhatsAppReceiptEvent` state machine), `whatsappReporting.service.js` (`deliveryRate = delivered / accepted`, `pendingReceiptCount`, Kuwait boundaries), `whatsappLogStatus.js` (never deriving `sentAt` from `createdAt`, `isEstimatedPreview`) |
| 9 | Retry, manual dispatch, and background queue can race or disagree | **Resolved / Hardened** | `whatsappDispatch.service.js` (`acquireQueueLease`, `claimNotificationRowLease`, `WhatsAppDispatchAttempt`, `reconcileAmbiguousTimeout` -> `UNRESOLVED_REVIEW`), `whatsappFallbackApproval.service.js`, `whatsappQueueDrainer.service.js`, `jobWorker.js` |
| 10 | Existing Chatwoot setup/event documentation is stale | **Resolved / Hardened** | `docs/WHATSAPP_MESSAGING.md`, `docs/WHATSAPP_MESSAGING_AUDIT.md`, `docs/whatsapp-template-catalog.md` |
| 11 | Live Chatwoot logs show delivery events using generic template | **Resolved / Hardened** | `chatwootNotificationService.js` (strict `shipment_confirmation_2` verification, no silent `new_shipment_created` substitution or Support footer), `whatsAppConfig.service.js` (`APPROVED_TEMPLATES_CATALOG`), `TemplatePickerModal.jsx` |
| 12 | Delivery status display and template-provider enforcement | **Resolved / Hardened** | `whatsappReceipt.service.js`, `whatsappFallbackApproval.service.js` (no silent Evolution free-text fallback), `WhatsAppLogsTableAndCards.jsx`, `WhatsAppLogDetailPanel.jsx` |

---

## Remaining External & Runtime Dependencies

The following items cannot be verified from repository source alone and require production runtime verification:

1. **Remote microservice (`msg.target-kw.com`)**: Source code for `msg.target-kw.com` is outside this repository. Its runtime route/parser wiring and callback secret alignment with `resolveMicroserviceSecrets()` in `backend/src/controllers/whatsappWebhook.controller.js` must be verified in production before enforcing strict microservice callback auth.
2. **Live Meta & Chatwoot Inbox `2` verification**: Confirm in `inbox.mawthook.io` and production `WhatsAppConfig` that `expectedSenderInboxId` / `chatwootInboxId` is bound to Inbox `2` (`+96596749435`) rather than locked Inbox `1` (`+96569656563`), and that `WHATSAPP_META_APP_SECRET` matches the Meta App Dashboard secret for `X-Hub-Signature-256` verification.
3. **Naturally occurring live validation**: After `prisma migrate deploy` (`20261208120000_whatsapp_production_upgrade`), validate end-to-end delivery and receipt transitions using naturally occurring events without sending unauthorized live customer test messages.

---

## Historical Context (2026-10-26 & 2026-11-20)

- **2026-10-26 Live Production Evidence**: Revealed `CHATWOOT` primary + `SHIPMENT_WHATSAPP` fallback, `new_shipment_created` substitution with appended Support link, missing receipt timestamps (`submitted` on all 100 sampled rows despite Chatwoot showing 39 `delivered`, 59 `read`, 2 `failed`), and Inbox `1` (`+96569656563`) Meta lock `131031` vs. active Inbox `2` (`+96596749435`).
- **2026-11-20 Supplemental Scan**: Redacted browser API error objects, removed query strings from backend request logs, removed hardcoded Meta verify-token fallbacks, and enforced header-based external API-key auth (`x-api-key` / `Authorization: ApiKey`).

---

## Detailed Finding Register (All 12 Findings Resolved)

### 1. Template party data is coupled to the delivery recipient — **Resolved / Hardened**
- **Original issue (P1):** Receiver-labeled slots (`receiverName`, `receiverPhone`) could be populated from `target.name`/`target.phone` (shipper) or account-level customer fallbacks.
- **Resolution:** `APPROVED_TEMPLATES_CATALOG` in `backend/src/services/whatsAppConfig.service.js` defines explicit `requiredVariables` with `defaultSource` and `forbiddenSourcePrefixes: ['shipper.']` on `shipment_confirmation_2` receiver slots (`receiverName`, `receiverPhone`). `whatsappPolicyEngine.service.js` and `whatsAppConfig.service.js` reject invalid variable mappings (`BLOCK_INVALID_VARS`), and `chatwootNotificationService.js` / `whatsappIntegration.service.js` populate receiver slots strictly from destination/receiver fields or explicit `[receiver name]` / `[receiver telephone]` placeholders.

### 2. Manual shipment send is not role- or shipment-scoped at the route — **Resolved / Hardened**
- **Original issue (P1):** `/api/shipments/:trackingNumber/whatsapp/send` lacked granular policy/confirmation controls and `force: true` bypassed rules.
- **Resolution:** `backend/src/routes/whatsapp.routes.js` enforces capability guards (`PLATFORM_OPS_CAPS`, `PLATFORM_ADMIN_FINANCE_CAPS`, excluding `org_manager` / `MANAGE_ORG_USERS` from admin routes). `adminWhatsAppLogs.controller.js` and `whatsappPolicyEngine.service.js` enforce shipment access, role normalization, and `staffActionsPolicy` (`requiresReason` / `requiresConfirmation`). Frontend operator flows (`WhatsAppConfirmSendModal.jsx`, `ShipmentDetailsPage.jsx`, `ShipmentDetailsV2Page.jsx`, `ManualPaymentLinkModal.jsx`) preview policy before sending.

### 3. Public WhatsApp status webhook accepts unauthenticated status mutations — **Resolved / Hardened**
- **Original issue (P1):** Webhook POST aliases accepted unauthenticated Meta and microservice status payloads.
- **Resolution:** `backend/src/controllers/whatsappWebhook.controller.js` verifies Meta `X-Hub-Signature-256` against `req.rawBody` (failing closed when secret, signature, or `rawBody` is missing) and authenticates remote microservice callbacks separately via `resolveMicroserviceSecrets()` with no hardcoded secret fallback. Chatwoot events remain separated in `backend/src/controllers/integration.controller.js`.

### 4. Phone masking is inconsistent and breaks a resend path — **Resolved / Hardened**
- **Original issue (P1):** Masked phone strings could be passed back as destinations, while some paths stored unmasked phones or exposed `wa.me` links.
- **Resolution:** `backend/src/utils/whatsappRedaction.util.js` (`maskPhone`) and `whatsappPolicyEngine.service.js` (`normalizeE164Phone`) reject masked strings (`*`, `•`) as send destinations; resends resolve current party phones from the shipment record. UI tables/cards (`WhatsAppLogsTableAndCards.jsx`, `ShipmentSidebarV2.jsx`, `FinanceReports.jsx`) display masked-by-default numbers with `wa.me` links removed.

### 5. Personal data is emitted to logs and retained in raw payload snapshots — **Resolved / Hardened**
- **Original issue (P1):** Unredacted payloads, OTPs, and PII appeared in logs, previews, and exports.
- **Resolution:** `whatsappRedaction.util.js` provides `redactSecrets`, `redactOtpPayload`, and `escapeCsvCell`. `whatsappReporting.service.js` masks logs by default, blocks OTP reveals, and records immutable `WhatsAppAuditAccessLog` entries (`REVEAL_PHONE`, `REVEAL_PAYLOAD`, `EXPORT_CSV`). `WhatsAppConfig.autoDeleteEnabled` defaults to `false` (locked pending retention review).

### 6. Automatic recipient policy differs between code and Settings UI defaults — **Resolved / Hardened**
- **Original issue (P1):** Code `DEFAULT_RULES` and `EVENT_TARGETS` were sender-only while `SettingsPage.jsx` / `SettingsWhatsAppTabV2.jsx` rendered enabled receiver `DEFAULT_WHATSAPP_RULES` on load/error/empty states, and `force: true` bypassed checks.
- **Resolution:** `whatsappPolicyEngine.service.js` is the single gate across all send paths; `force: true` never bypasses global disable, disabled/missing rules, or quiet hours; DB lookup failures fail closed as `DEFER_LOOKUP_ERROR`; `normalizeRecipientRole` preserves disabled rules. `whatsAppConfig.service.js` initializes only `shipment_created` -> `sender` as enabled in `SHIPMENT_LIFECYCLE`. `WhatsAppSettingsWorkspace.jsx` removes `DEFAULT_WHATSAPP_RULES` fallbacks and renders explicit loading, empty, and error states.

### 7. Provider configuration has multiple sources and nonuniform precedence — **Resolved / Hardened**
- **Original issue (P2):** DB config, `systemSettings.json`, env vars, and Chatwoot config had nonuniform precedence and silent fallback to Inbox `1`.
- **Resolution:** `whatsAppConfig.service.js` consolidates authoritative config with `version` optimistic concurrency (`409 VERSION_CONFLICT`), `WhatsAppConfigRevision` history, and `validate-credentials` / `preview-policy` diagnostics. `chatwootNotificationService.js` binds strictly to `expectedSenderInboxId` / `chatwootInboxId` (Inbox `2`: `+96596749435`) and never falls back to locked Inbox `1` (`+96569656563`).

### 8. "Sent", "submitted", "delivered", and delivery-rate metrics are not consistent — **Resolved / Hardened**
- **Original issue (P1):** `deliveryRate` fell back to dispatched count when delivered was zero, `sentAt` could be populated on `QUEUED` logs, and microservice `SKIPPED` could be logged as `SENT`.
- **Resolution:** `whatsappReceipt.service.js` enforces the monotonic `WhatsAppReceiptEvent` state machine (`UNKNOWN` < `PENDING_RECEIPT` < `ACCEPTED` < `DELIVERED` < `READ`) with `idempotencyHash` deduplication. `sentAt` is never derived from `createdAt` (`sentAt: null` on `QUEUED`/`SKIPPED`/`DEFERRED`/`BLOCKED`). `whatsappReporting.service.js` computes `deliveryRate = delivered / accepted` alongside `pendingReceiptCount` using `Asia/Kuwait` boundaries, and `whatsappLogStatus.js` marks historical rows without exact snapshots as `isEstimatedPreview` (`Estimated`).

### 9. Retry, manual dispatch, and background queue can race or disagree — **Resolved / Hardened**
- **Original issue (P2):** Concurrent drainers/manual dispatches lacked atomic leases and timeout reconciliation.
- **Resolution:** `whatsappDispatch.service.js` provides `acquireQueueLease` (`WhatsAppQueueLease`), `claimNotificationRowLease` (`ShipmentNotificationLog`), immutable `WhatsAppDispatchAttempt` records, and `reconcileAmbiguousTimeout` (`AMBIGUOUS_TIMEOUT` -> `RECONCILED_ACCEPTED`, `RECONCILED_NOT_SENT`, or `UNRESOLVED_REVIEW` + `AMBIGUOUS_DISPATCH_REVIEW` alert). `whatsappFallbackApproval.service.js` replaces silent failover with explicit operator approval (`WhatsAppFallbackApproval`). `whatsappQueueDrainer.service.js` and `jobWorker.js` route through `whatsappPolicyEngine.evaluatePolicy` and atomic leases.

### 10. Existing Chatwoot setup/event documentation is stale — **Resolved / Hardened**
- **Original issue (P2):** Documentation conflicted with sender-only lifecycle policy and upgraded architecture.
- **Resolution:** `docs/WHATSAPP_MESSAGING.md`, `docs/WHATSAPP_MESSAGING_AUDIT.md`, and `docs/whatsapp-template-catalog.md` are updated to match the `feat/whatsapp-production-upgrade` implementation, including rollout/rollback and template variable contracts.

### 11. Live Chatwoot logs show delivery events using a generic shipment-created template — **Resolved / Hardened**
- **Original issue (P1):** `resolveEffectiveTemplatePayload` silently substituted `new_shipment_created` and appended an unapproved Support footer.
- **Resolution:** `chatwootNotificationService.js` enforces strict `shipment_confirmation_2` inbox template verification and mirrors approved template copy without appending unapproved footers. `whatsAppConfig.service.js` (`APPROVED_TEMPLATES_CATALOG`) and `TemplatePickerModal.jsx` enforce approved templates and semantic variable contracts.

### 12. Delivery status display and template-provider enforcement — **Resolved / Hardened**
- **Original issue (P1):** Raw `SUBMITTED` status misled operators, Evolution free-text fallback could bypass approved templates, and microservice `SKIPPED` could be marked `SENT`.
- **Resolution:** `whatsappReceipt.service.js`, `whatsappFallbackApproval.service.js`, `whatsappLogStatus.js`, `WhatsAppLogsTableAndCards.jsx`, and `WhatsAppLogDetailPanel.jsx` separate provider acceptance from handset receipt, surface `receiptState`, `isEstimatedPreview`, and `UNRESOLVED_REVIEW`, and require explicit operator approval for any fallback.
