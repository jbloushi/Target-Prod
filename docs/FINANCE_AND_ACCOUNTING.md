# Finance & Accounting System Guide

Read this guide before tracing or changing finance, accounting, AR/AP/GL flows, pricing, markups, rate cards, rate costs, carrier reconciliation, or role-based financial visibility. It maps the production-matched application code, defines who may view or mutate financial and wholesale cost data across all nine roles, and documents the invariants that future changes must preserve or deliberately revise.

## Core Financial & Visibility Invariants

- **Single source of truth for RBAC**: Role-to-capability mappings live in `backend/src/middleware/rbac.policy.js` and must stay strictly mirrored in `frontend/src/utils/capabilities.jsx`.
- **Wholesale cost isolation (`VIEW_COST_DATA`)**: Only `admin` and `accounting` hold `VIEW_COST_DATA`. Carrier wholesale costs (`Shipment.costPrice`, `rateCardCost`, `carrierQuotedCost`, `carrierBilledCost`, `costStatus`, `markupAmount`, and `pricingSnapshot.{carrierRate,rateCardCost,carrierQuotedCost,carrierBilledCost,markupBasis,pricingBase,markup,baseRate}`) are stripped via `redactShipmentCostData` for all roles lacking `VIEW_COST_DATA`. Cost-bearing APIs (`/reports/profitability`, `/ap/bills`, `/reconciliation/carrier-invoice`, `/ap/reconcile`) strictly enforce `authorize('VIEW_COST_DATA')`, and manual `costPrice` edits require `VIEW_COST_DATA`.
- **Three-layer cost & variance separation**: `Shipment` and `pricingSnapshot` (v3) keep `sellingPrice` (`price`) strictly separate from wholesale cost layers:
  - `rateCardCost` (expected tariff cost from `RateCard.sections[].costCells`),
  - `carrierQuotedCost` (live carrier API wholesale quote at booking),
  - `carrierBilledCost` (actual carrier invoice amount from AP Bill / Reconciliation),
  - `costStatus` (`UNESTIMATED` | `ESTIMATED_TARIFF` | `QUOTED` | `RECONCILED`).
  All services resolve effective cost, signed margin (never clamped to `0`), and 3-way variances (`quoteVariance`, `billingVariance`, `tariffVariance`) through `backend/src/services/shipmentCost.service.js`.
- **Rate-card-first & direct carrier rate fallback**: When a published `SELLING_PRICE` rate card is assigned and covers the carrier/destination, it is used directly as the final customer selling price (0% extra markup), and weights above the card's last row continue extrapolating in the card's own weight step (e.g. `0.5 kg`) using `overMaxPerKg` or the slope of the last two rows. When `BASE_COST` / `RATE_CARD_COST` cards are used, `rateCardMarkup` is applied over `rateCardCost`. When no rate card is assigned or available for the corridor, quotes return the raw live carrier API rate directly with 0% markup (`source: 'direct_carrier_rate'`) without substituting system `FALLBACK_*` rate cards.
- **Rate suppression (`gov_client` and government/rate-suppressed orgs)**: `isUserRateSuppressed(user, org)` returns `true` for `gov_client` and for non-platform users whose organization has `type === 'GOVERNMENT'` or `suppressRates`/`hideRates === true`. Platform roles (`admin`, `accounting`, `manager`, `staff`) are never rate-suppressed. Suppressed users receive `403` on all `/api/finance/*` routes and have all shipment prices, cost layers, balances, receipts, credit limits, and markups stripped via `redactShipmentRates`, `redactOrganizationFinancials`, and `redactUserFinancials`.
- **Client vs. Platform Quote Isolation & Human Labels**:
  - Client roles (`client`, `org_manager`, `org_agent`) see **only** a single final shipping price (`totalPrice` / `Client Price`), with no Base Freight / Fuel / Add-on breakdown (`LiveQuoteSidebarV2.jsx` gates breakdown behind `canViewRateBreakdown`), and quote APIs (`shipment-booking.controller.js`, `ShipmentDraftService.js`, `api.controller.js`) strip internal `(${rateCardName})` suffixes and `pricingPolicySource` for callers without `VIEW_COST_DATA`.
  - V2 UI surfaces (`frontend/src/utils/financeLabels.js`) map all raw system enums (`SELLING_PRICE`, `RATE_CARD_COST`, `CARRIER_RATE`, `FIXED_FEE`, `UNESTIMATED`, `ESTIMATED_TARIFF`, `QUOTED`, `ACCRUED_ERP`, `RECONCILED`, `PUBLISHED`/`DRAFT`/`ARCHIVED`, carrier codes) to plain-language EN/AR labels.
- **V2-only frontend enhancement policy**: Only V2 finance and admin screens (`frontend/src/pages/v2/FinanceV2Page.jsx`, `AdminRateCardsV2Page.jsx`, `AdminRateCardEditorV2Page.jsx`, `AdminOrganizationsV2Page.jsx`, `AdminUsersV2Page.jsx`, `SettingsV2Page.jsx`) receive enhancements; V1 screens are frozen.
- **No direct balance mutations**: `Organization.balance` and `Organization.unappliedBalance` are stripped on `PATCH /api/organizations/:id` (`organization.controller.js`) and must only change through transactional ledger/payment/allocation services.

## System Map

| Concern | Main implementation | Responsibility |
| --- | --- | --- |
| RBAC policy & redaction helpers | `backend/src/middleware/rbac.policy.js`, `frontend/src/utils/capabilities.jsx` | Defines `CAPABILITIES`, `ROLE_CAPABILITIES`, `PLATFORM_ROLES`, `ORG_ROLES`, `isUserRateSuppressed`, `redactShipmentRates`, `redactShipmentCostData`, `redactOrganizationFinancials`, `redactUserFinancials`. |
| Route authorization middleware | `backend/src/middleware/authorize.middleware.js` | Enforces `authorize`, `authorizeAny`, `canAccessOrganization`, `canAccessShipment`, and `scopeShipmentWhere`. |
| Canonical shipment cost & variance resolver | `backend/src/services/shipmentCost.service.js` | Single source of truth for `resolveShipmentFinancials`, `computeSignedMarkup`, `legacyCostFallback`, `effectiveCost`, `accruedCost`, `quoteVariance`, `billingVariance`, `tariffVariance`, and `costStatus`. |
| Finance HTTP routes & suppression gate | `backend/src/routes/finance.routes.js` | Mounts AR, payments, allocations, COD, reconciliation, FX, statements, GL, AP, treasury, and periods; blocks rate-suppressed accounts at router level; enforces `VIEW_COST_DATA` on profitability, AP bills, and carrier reconciliation. |
| Finance HTTP controller | `backend/src/controllers/finance.controller.js` | Org-scope assertions (`assertFinanceOrgAccess`), cost redaction on `getShipmentAccounting`, financial audit logging (`SystemAuditLog`), delegation to AR/AP/GL/reconciliation/treasury services. |
| AR ledger, payments & 3-way profitability | `backend/src/services/financeLedger.service.js`, `backend/src/services/financeInvoice.service.js` | `OrganizationLedger`, `Invoice`/`InvoiceLine` (`listBillableShipments`, `createConsolidatedInvoice`, `payInvoice`, `syncInvoiceBalances`, `voidInvoice`, banning unbacked Mark Paid), `Payment`/`PaymentAllocation` (manual + FIFO + reversal + `settleMerchantCod` automatic AR `cod_offset` allocation), `CARRIER_PAYABLE`, 3-way variance `getProfitabilityReport`. |
| Per-Driver COD & Cash Custody Vault | `backend/src/services/driverVault.service.js`, `backend/src/services/fleet.service.js` | `DriverVaultEntry` (append-only `1020` sub-ledger), `CodHandoverBatch` (sealed bag handover & cashier verification), 500 KWD dispatch ceiling, `knetSlipTotal`/`knetSlipCount` tracking, `1160` driver shortage tracking & repayment (`repayDriverShortage`). |
| General Ledger (double-entry) | `backend/src/services/generalLedger.service.js` | Chart of Accounts (`Account` including `1100` AR, `1020` Driver COD Custody, `1030` Hub Vault Safe, `1160` Driver Shortages, `2015` Accrued Carrier AP, `2100` Merchant COD Escrow, `5090` Carrier Cost Variance, `6050` Cash Variance), balanced `JournalEntry`/`JournalEntryLine` (with `driverId`), reversals, Trial Balance, Balance Sheet, Income Statement, 4-way `getControlAccountReconciliation`, Accounting Periods. |
| Accounts Payable & Reconciliation | `backend/src/services/accountsPayable.service.js`, `backend/src/services/carrierReconciliation.service.js` | `Vendor`, `Bill`/`BillLine` (clearing `2015` -> `2010` + `5090` variance), `BillPayment` (unique `BILL_PAYMENT` GL dedup), carrier CSV invoice reconciliation, non-destructive `carrierBilledCost` updates with signed margin. |
| Pricing & Rate Cards | `backend/src/services/pricing.service.js`, `backend/src/services/RateCardService.js`, `backend/src/services/rateCardSchema.js`, `backend/src/services/ShipmentBookingService.js` | Resolves `SELLING_PRICE` / `BASE_COST` / `RATE_CARD_COST` cards, `costCells` (`rateCardCost`), `FIXED_FEE`, live carrier quotes (`CARRIER_RATE` returns 0% `direct_carrier_rate`), `rateCardMarkup` over `BASE_COST` / `RATE_CARD_COST`, unified `quoteShipment`, and HMAC-signed `pricingSnapshot` v3 (backward-compatible with v1/v2). |
| Rate Card HTTP APIs | `backend/src/routes/rateCard.routes.js`, `backend/src/controllers/rateCard.controller.js`, `backend/src/routes/settings.routes.js` | V2 DB-backed rate card CRUD, publish/archive, assignments, revisions (`/api/rate-cards`), plus legacy Excel/settings endpoints (`/api/settings/rate-cards`). |
| Shipment financial masking & manual edits | `backend/src/controllers/shipment-crud.controller.js`, `backend/src/controllers/shipment-booking.controller.js` | Applies `redactShipmentRates` (for suppressed accounts) or `redactShipmentCostData` (for non-`VIEW_COST_DATA` roles), gates manual `costPrice` edits behind `VIEW_COST_DATA`, gates quote cost fields behind `VIEW_COST_DATA`. |
| Org & User markup / credit limit APIs | `backend/src/routes/organization.routes.js`, `backend/src/controllers/organization.controller.js`, `backend/src/routes/user.routes.js`, `backend/src/controllers/user.controller.js` | Manages org/user markup settings (`rateCardMarkup`; `CARRIER_RATE` applies 0% `direct_carrier_rate`), `optionalServiceMarkup`, `creditLimit`, and `rateCardId` assignments; enforces `admin`-only org cascade deletion and redacts suppressed profiles. |
| Finance, Vault & RateCard V2 UI | `frontend/src/pages/v2/FinanceV2Page.jsx`, `frontend/src/components/v2/finance/FinanceCodVaultTabV2.jsx`, `DriverRunV2Page.jsx`, `DriverPickupV2Page.jsx`, `AdminRateCardsV2Page.jsx`, `AdminRateCardEditorV2Page.jsx`, `SettingsV2Page.jsx`, `ShipmentSidebarV2.jsx`, `LiveQuoteSidebarV2.jsx` | Role-hardened V2 Finance Cockpit (AR, Consolidated Invoicing & Partial Payments, Ledger, Per-Driver COD Vault & Handover Verification, 4-way GL Control Reconciliation, 3-way Profitability/COGS, AP/Bills, Carrier Reconciliation, GL/Statements), live driver vault banners, RateCard `Selling \| Tariff Cost \| Split Margin` editor, dual-markup org/user controls, and `accounting` access to Fallback Pricing. |

## Complete Role Visibility Matrix

### 1. Financial & Pricing Capabilities by Role

Source: `backend/src/middleware/rbac.policy.js` (mirrored in `frontend/src/utils/capabilities.jsx`).

| Capability | `admin` | `accounting` | `manager` | `staff` | `driver` | `org_manager` | `org_agent` | `client` | `gov_client` |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Role Scope | Platform | Platform | Platform | Platform | Assignment | Own Org | Own Org | Own/Solo | Own Org (Suppressed) |
| `VIEW_FINANCE` | Yes | Yes | Yes | No | No | No | No | No | No |
| `VIEW_INVOICES` | Yes | Yes | Yes | No | No | Yes | Yes | Yes | No |
| `MANAGE_PAYMENTS` | Yes | Yes | No | No | No | No | No | No | No |
| `REVERSE_PAYMENTS` | Yes | Yes | No | No | No | No | No | No | No |
| `VIEW_COST_DATA` | Yes | Yes | No | No | No | No | No | No | No |
| `MANAGE_PRICING` | Yes | Yes | Yes | Yes | No | No | No | No | No |
| `MANAGE_RATE_CARDS` | Yes | Yes | No | No | No | No | No | No | No |
| `DELETE_RATE_CARDS` | Yes | No | No | No | No | No | No | No | No |
| `MANAGE_ORGS` | Yes | Yes | Yes | Yes | No | No | No | No | No |
| `MANAGE_USERS` | Yes | Yes | Yes | Yes | No | No | No | No | No |
| `MANAGE_ORG_USERS` | No | No | No | No | No | Yes | No | No | No |
| `MANAGE_SYSTEM_SETTINGS` | Yes | No | No | No | No | No | No | No | No |
| `DRIVER_OPS` | No | No | No | No | Yes | No | No | No | No |

### 2. Domain Access Matrix (View / Create-Edit / Delete-Reverse)

Legend: **All** = across all organizations; **Own Org** = scoped to `req.user.organizationId` via `assertFinanceOrgAccess` / `scopeShipmentWhere`; **Own** = user's own records; **None** = blocked (`403`) or redacted; **Suppressed** = hard-blocked (`403`) on `/api/finance/*` and redacted to `null` elsewhere.

| Financial Domain | `admin` | `accounting` | `manager` | `staff` | `driver` | `org_manager` | `org_agent` | `client` | `gov_client` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **AR: Org Overview, Balance & Ledger** (`/balance`, `/ledger`, `/organizations/:orgId/overview`, `/statement`) | View All | View All | View All | `/balance` own org only; Ledger/Overview: None | `/balance` own org only; Ledger/Overview: None | `/balance` & `/statement` Own Org; Ledger: None | `/balance` & `/statement` Own Org; Ledger: None | `/balance` & `/statement` Own Org; Ledger: None | Suppressed (`403`) |
| **AR: Invoices** (`/organizations/:orgId/billable-shipments`, `/organizations/:orgId/invoices`, `/invoices/:id`, `/invoices/:id/payments`, `/invoices/:id/void`, `/status`, `/send-whatsapp`) | View / Create / Pay / Void / Edit Status / Send All (unbacked `paid`/`partially_paid` status blocked) | View / Create / Pay / Void / Edit Status / Send All (unbacked `paid`/`partially_paid` status blocked) | View All (Read-only; can send WhatsApp via `VIEW_INVOICES`) | None | None | View & Send Own Org (Read-only) | View & Send Own Org (Read-only) | View & Send Own Org (Read-only) | Suppressed (`403`) |
| **Payments, Allocations & Reversals** (`/payments`, `/allocations`, `/allocations/fifo`, `/allocations/:id/reverse`) | View / Post / Allocate / Reverse All | View / Post / Allocate / Reverse All | View Payments All (No Post/Allocate/Reverse) | None | None | None | None | None | Suppressed (`403`) |
| **AP: Vendors, Carrier Bills & Reconciliation** (`/ap/*`, `/reconciliation/*`) | View / Create / Pay / Reconcile / Adjust All | View / Create / Pay / Reconcile / Adjust All | Vendors list only (`VIEW_FINANCE`); `/ap/bills`, `/ap/reconcile`, `/reconciliation/*` blocked (`VIEW_COST_DATA`) | None | None | None | None | None | Suppressed (`403`) |
| **GL, Statements, Treasury, Periods & FX** (`/gl/*`, `/gl/control-reconciliation`, `/reports/trial-balance\|balance-sheet\|income-statement`, `/treasury/*`, `/periods/*`, `/rates`) | View / Create / Reverse / Close-Reopen / Update FX / 4-Way Control Reconciliation (`VIEW_COST_DATA`) | View / Create / Reverse / Close-Reopen / Update FX / 4-Way Control Reconciliation (`VIEW_COST_DATA`) | API Read-only (`VIEW_FINANCE`); `/gl/control-reconciliation` blocked (`VIEW_COST_DATA`); GL tab hidden in Finance V2 UI (`canViewCostData`); No Post/Reverse/Close/FX Edit | None | None | None | None | None | Suppressed (`403`) |
| **Carrier Cost, Wholesale `costPrice`, 3-Way Variance & Margin** (`VIEW_COST_DATA`, `FinanceV2Page` COGS tab, `/reports/profitability`) | Full View, 3-Way Variance & Audit (`VIEW_COST_DATA`) | Full View, 3-Way Variance & Audit (`VIEW_COST_DATA`) | Blocked on `/reports/profitability` (`403`) & masked via `redactShipmentCostData` on Shipments/Quotes/Accounting | Blocked (`403`) & masked via `redactShipmentCostData` | Blocked (`403`) & masked via `redactShipmentCostData` | Blocked (`403`) & masked via `redactShipmentCostData` | Blocked (`403`) & masked via `redactShipmentCostData` | Blocked (`403`) & masked via `redactShipmentCostData` | Suppressed (all costs & prices `null`) |
| **Rate Cards, `rateCardCost` (`costCells`) & Fallback Pricing** (`/api/rate-cards/*`, `/api/settings/rate-cards/*`, `/settings-v2?tab=fallback`) | View / Create / Edit / Publish / Archive / Assign / Restore / **Delete** + Fallback Pricing | View / Create / Edit / Publish / Archive / Assign / Restore (**No Delete**) + Fallback Pricing (`/settings-v2?tab=fallback`) | `/api/rate-cards`: None; `/api/settings/rate-cards`: Legacy read-only via `VIEW_FINANCE` (see Remaining Legacy Note) | None | None | None | None | None | None |
| **Org Dual Markup, Credit Limit & Org Deletion** (`/api/organizations/*`) | View / Create / Edit Dual Markup & Credit / Assign Rate Card / **Delete Org & Cascade Financials** | View / Create / Edit Dual Markup & Credit / Assign Rate Card (No Delete) | View / Create / Edit Dual Markup & Credit (No Rate Card Assign; No Delete) | View / Create / Edit Dual Markup & Credit (No Rate Card Assign; No Delete) | View Own Org only (Read-only) | View Own Org only (Read-only) | View Own Org only (Read-only) | View Own Org only (Read-only) | View Own Org with Financials Redacted (`balance`, `creditLimit`, `unappliedBalance`, `markup` = `null`) |
| **User Dual Markup & Credit Limit** (`/api/users/*`) | View / Edit Dual Markup & Credit / Assign Rate Card / Delete User | View / Edit Dual Markup & Credit / Assign Rate Card (No Delete) | View / Edit Dual Markup & Credit (No Rate Card Assign; No Delete) | View / Edit Dual Markup & Credit (No Rate Card Assign; No Delete) | Self profile only (Read-only) | Manage Own Org users; `markup`/`creditLimit` stripped by controller | Self profile only (Read-only) | Self profile only (Read-only) | Self profile with `redactUserFinancials` (`markup`, `creditLimit`, `agentPolicy` pricing stripped) |
| **Shipment Prices, Manual Cost Edits & Receipts** (`/api/shipments/*`, `GET /api/finance/shipments/:id/accounting`) | View & Edit All (`price`, `costPrice`, `markupAmount`) | View & Edit All (`price`, `costPrice`, `markupAmount`) | View Selling Price All; manual `price` on internal/OTE only; `costPrice` edit & all cost layers blocked/masked | View Selling Price All; manual `price` on internal/OTE only; `costPrice` edit & all cost layers blocked/masked | View Own Assigned Selling Price; Cost masked via `redactShipmentCostData` | View Own Org Selling Price & Target Receipt; Cost masked via `redactShipmentCostData` | View Own Selling Price & Target Receipt; Cost masked via `redactShipmentCostData` | View Own Selling Price & Target Receipt; Cost masked via `redactShipmentCostData` | **Suppressed**: all rates, cost layers, balances, COD, and receipts redacted (`redactShipmentRates`); AWB & Commercial Customs Invoice preserved |
| **Driver COD Vault & Remittance** (`/api/finance/cod/vaults*`, `/api/finance/cod/handover-batches*`, `/api/finance/cod/*`, `POST /api/fleet/runs/:id/settle-cod`) | View All Vaults & Ledgers / Create & Verify Handover Batch / Repay Shortage / Remit / Settle Run COD (`MANAGE_PAYMENTS`) / Settle Merchant | View All Vaults & Ledgers / Create & Verify Handover Batch / Repay Shortage / Remit / Settle Run COD (`MANAGE_PAYMENTS`) / Settle Merchant | View Driver COD Vaults & Summary only (Cannot verify batch, repay shortage, or settle run COD) | None | View Own Vault & Ledger (`DRIVER_OPS`) & Create Handover Batch (`PENDING_CASHIER`) | None | None | None | Suppressed (`403`) |

### 3. Frontend V2 Gating (`frontend/src/pages/v2/FinanceV2Page.jsx` & V2 Settings)

- **Page entry guard**: Requires `VIEW_FINANCE` or `VIEW_INVOICES`. Roles without either (`staff`, `driver`, `gov_client`) see an access-restricted state and trigger zero financial API calls.
- **Platform Finance scope (`canViewFinance`: `admin`, `accounting`, `manager`)**: Shows organization selector, AR overview, **Invoices & Statements** (`invoices`), **Double-Entry Ledger** (`ledger`), and **Driver COD Vault** (`cod`).
- **Client scope (`isClientRole`: `org_manager`, `org_agent`, `client`)**: Locked to the user's own organization (or solo shipment ledger if `organizationId === null`). Shows `invoices` and `ledger` only.
- **Payment & AR/COD mutations (`canManagePayments`: `admin`, `accounting`)**: Gates Quick Payment recording, Invoice creation/status updates, Manual/FIFO payment allocation, Allocation reversal (`canReversePayments`), and COD remittance/confirmation/merchant settlement.
- **Cost, AP, Reconciliation & GL tabs (`canViewCostData`: `admin`, `accounting` only)**:
  - **Carrier COGS & 3-Way Margin Audit (`cogs`)**: Paginated profitability report wired to `period`, `costStatus`, and debounced `searchQuery`, showing `sellingPrice`, `rateCardCost`, `carrierQuotedCost`, `carrierBilledCost`, `quoteVariance`, `billingVariance`, `tariffVariance`, signed `grossMargin`, resolved `invoiceNumber`, and `costStatus` badges.
  - **Server-Side Finance V2 Search (`search` query param)**: `FinanceV2Page.jsx` debounces `searchQuery` (300ms) and forwards `search` to `GET /api/finance/organizations/:orgId/invoices` (`Invoice.invoiceNumber` incl. `INV-PH-*`, `notes`, `organization.name`, `lines.trackingNumber`, `lines.shipment.phenixSourceKey` & `documents.*`), `GET /api/finance/ledger` (`reference`, `description`, `category`, `organization.name`, `metadata.invoiceNumber`, linked `Invoice.invoiceNumber` & `Shipment` invoice/Phenix fields), `GET /api/finance/reports/profitability` (tracking/AWB, `Invoice.invoiceNumber`, `phenixSourceKey`, `documents.*`, org/user), `GET /api/finance/organizations/:orgId/billable-shipments` (AWB, `phenixSourceKey`, `documents.*`), `GET /api/finance/ap/bills` (`billNumber`, `vendor.name`, `notes`, `lines.trackingNumber`), and `GET /api/finance/gl/journal-entries` (`entryNumber`, `reference`, `notes`). All endpoints preserve `assertFinanceOrgAccess` and `VIEW_COST_DATA` isolation.
  - **Accounts Payable (`ap`)**: Vendors, carrier bills (`createBill`, `payBill`), and bill reconciliation.
  - **Carrier Reconciliation (`reconciliation`)**: Carrier invoice CSV reconciliation & adjustment posting.
  - **General Ledger & Statements (`gl`)**: Chart of Accounts, Journal Entries (create + reverse), Trial Balance, Balance Sheet, Income Statement.
  - **Shipment & Quote Sidebars (`ShipmentSidebarV2.jsx`, `LiveQuoteSidebarV2.jsx`)**: 3-way cost/margin breakdown cards strictly gated by `canViewCostData`.
- **Fallback Pricing (`SettingsV2Page.jsx`)**: Accessible to both `admin` (`MANAGE_SYSTEM_SETTINGS`) and `accounting` (`MANAGE_RATE_CARDS` / `VIEW_COST_DATA`) via `/settings-v2?tab=fallback`.

### 4. Hardened RBAC Controls & Remaining Legacy Note

All five Phase-1 RBAC & cost-masking gaps have been **closed**:
- `GET /api/finance/reports/profitability`, `POST /api/finance/reconciliation/carrier-invoice`, `GET /api/finance/ap/bills`, and `POST /api/finance/ap/reconcile` now enforce `authorize('VIEW_COST_DATA')` (`finance.routes.js:64, 76, 108, 111`).
- `GET /api/finance/shipments/:shipmentId/accounting` (`finance.controller.js`) and shipment CRUD/quote endpoints (`shipment-crud.controller.js`, `shipment-booking.controller.js`) now apply `redactShipmentCostData` for callers lacking `VIEW_COST_DATA`, stripping `costPrice`, `rateCardCost`, `carrierQuotedCost`, `carrierBilledCost`, `costStatus`, `markupAmount`, and internal `pricingSnapshot` cost/markup fields.
- Manual `costPrice` edits in `shipment-crud.controller.js` are restricted to callers holding `VIEW_COST_DATA` (`admin`, `accounting`).
- `redactShipmentRates` (`rbac.policy.js:290-358`) redacts all new cost-layer columns and `pricingSnapshot` v3 fields for `gov_client` and rate-suppressed organizations.

**Remaining legacy note**: `GET /api/settings/rate-cards/:id` (`settings.routes.js:42`) still accepts `VIEW_FINANCE` for legacy compatibility. Do not expose `costCells` through legacy `/api/settings/rate-cards` endpoints to roles lacking `VIEW_COST_DATA`; all V2 rate-card editing uses `/api/rate-cards/*` (`authorize('MANAGE_RATE_CARDS')`).

## Finance Data Flow Map & Audit Checklist

> **Design Reference**: See [`.scratch/finance-ratecost-rethink/spec.md`](../.scratch/finance-ratecost-rethink/spec.md) and [`.scratch/rate-card-editor/issues/09-rate-card-cost-vs-carrier-markup.md`](../.scratch/rate-card-editor/issues/09-rate-card-cost-vs-carrier-markup.md) for the full specification of the 3-layer cost model, dual markups, and GL accrual/variance architecture.

### End-to-End Financial & GL Data Flow

```mermaid
flowchart LR
    RC["RateCard (sections / cells / costCells) + Dual Markups (rateCardMarkup / carrierMarkup)"] --> PR["pricing.service.js (quoteShipment + HMAC pricingSnapshot v3)"]
    CA["Live Carrier API Quote (carrierQuotedCost)"] --> PR
    PR --> SB["Shipment Booking (price, rateCardCost, carrierQuotedCost, costStatus, signed markupAmount)"]
    SB --> AR["AR: OrganizationLedger (CHARGE) + GL 1100 AR / 4010-4020 Revenue"]
    SB --> AP0["Carrier Accrual: CARRIER_PAYABLE + GL 5010-5020 COGS / 2015 Accrued Carrier AP"]
    AR --> PAY["Payment + PaymentAllocation (Manual / FIFO / Reversal)"]
    AP0 --> REC["Carrier Invoice Reconciliation & AP Bill (carrierBilledCost, costStatus=RECONCILED)"]
    REC --> GLVAR["GL Clear: DR 2015 Accrued AP + DR/CR 5090 Carrier Cost Variance / CR 2010 Carrier AP"]
    GLVAR --> BP["BillPayment (sourceType=BILL_PAYMENT): DR 2010 Carrier AP / CR 1010-1020 Cash/Bank"]
    PAY --> GL["General Ledger (Trial Balance, P&L, Balance Sheet) & 3-Way Profitability Report"]
    BP --> GL
    SB --> MASK["RBAC Masking (redactShipmentCostData / redactShipmentRates)"]
    GL --> UI["FinanceV2Page.jsx (AR, Ledger, COD, 3-Way COGS, AP, Reconciliation, GL)"]
```

### Chart of Accounts & Cost-Layer Posting Rules

| Lifecycle Step | GL Debit | GL Credit | `Shipment` / Cost-Layer Update |
| --- | --- | --- | --- |
| **Shipment Booking (AR)** | `1100` Accounts Receivable (Trade Debtors) | `4010` International Shipping Revenue / `4020` Domestic Shipping Revenue | Persists `price` (`sellingPrice`), `pricingSnapshot` v3 |
| **Shipment Booking (Cost Accrual)** | `5010` DHL/Carrier COGS / `5020` OTE/LogesTechs COGS | `2015` Accrued Carrier AP | Persists `rateCardCost` (including Master Carrier Wholesale Cost fallback via `RateCardService.resolveMasterCost` when customer billing uses `SELLING_PRICE` or `FIXED_FEE`, plus optional-service carrier cost), `carrierQuotedCost`, `costStatus` (`QUOTED` / `ESTIMATED_TARIFF` / `ACCRUED_ERP` / `UNESTIMATED`), signed `markupAmount` (never conflating `SELLING_PRICE` into cost) |
| **Phenix ERP Import (`phenixSync.service.js`)** | `5010` / `5020` Carrier COGS | `2015` Accrued Carrier AP | Records `costPrice` + `rateCardCost` from `bill_detailCustomField_11`, sets `costStatus = 'ACCRUED_ERP'` so AP clearing always clears `2015` |
| **AP Carrier Bill Created (`createBill`)** | `2015` Accrued Carrier AP (ledger-truth net balance on `2015`, or `2010` pre-cutover) + `5090` Carrier Cost Variance (if unfavorable) | `2010` Carrier Accounts Payable (billed amount) + `5090` Carrier Cost Variance (if favorable) | Sets `carrierBilledCost`, `costStatus = 'RECONCILED'`, recalculates signed `markupAmount` without destroying `rateCardCost` or `carrierQuotedCost` |
| **AP Bill Paid (`payBill`)** | `2010` Carrier Accounts Payable | `1010` / `1020` Cash / Bank | Idempotency key `sourceType: 'BILL_PAYMENT', sourceId: billPayment.id` |
| **Carrier Reconciliation Adjustment** | Variance adjustment via `5090` / `2010` | Corresponding AP / accrual offset | Updates `carrierBilledCost` & signed `markupAmount`; preserves `rateCardCost` and `carrierQuotedCost` for `quoteVariance`, `billingVariance`, `tariffVariance` |
| **First-Mile Pickup Cash (`driverPickupScan`)** | `1020` Cash in Transit - Driver COD (`driverId`) | `1100` Accounts Receivable (Trade Debtors) | `postPickupCashCustodyEntry` + `DriverVaultEntry` (`DEBIT`, `PICKUP_FREIGHT_CASH`), `FREIGHT_COLLECTED_AT_PICKUP` audit log |
| **Driver COD Delivery (`completeDeliveryStop`)** | `1020` Cash in Transit - Driver COD (`driverId`, if `CASH`) or `1010` Operating / POS-Online Clearing (if `KNET`/`WAMD`/`LINK`) | `2100` Merchant COD Escrow Payable | `CASH`: `codStatus = 'COLLECTED'`, `DriverVaultEntry` (`DEBIT`, `DELIVERY_COD_CASH`), increments `DeliveryRun.totalCodCollected`; `KNET`/`WAMD`/`LINK`: skips `1020` physical cash custody (no `DriverVaultEntry`), sets `codStatus = 'REMITTED'`, and credits `COD_COLLECTED_ESCROW` |
| **Handover Batch Cashier Verification (`verifyHandoverBatch`)** | `1030` Hub Vault Safe (`verifiedCashAmount`) + `1160` Driver Cash Shortages & Advances (`driverId`, `DRIVER_RECEIVABLE_1160` default) or `6050` Cash Over & Short Variance (`EXPENSE_WRITEOFF_6050`) | `1020` Cash in Transit - Driver COD (`driverId`) + `6050` (if overage) | Transactional (`prisma.$transaction`), updates `CodHandoverBatch` (`VERIFIED` / `VERIFIED_WITH_VARIANCE`), appends `DriverVaultEntry` (`HANDOVER_VERIFIED`, `SHORTAGE_TRANSFERRED`, or `OVERAGE_ADJUSTMENT`), marks linked shipments `codStatus = 'REMITTED'` |
| **Driver Shortage Repayment (`repayDriverShortage`)** | `1030` Hub Vault Safe (`CASH`) or `1010` Operating Bank (`BANK`/`TRANSFER`/`KNET`/`WAMD`/`PAYROLL`) | `1160` Driver Cash Shortages & Advances (`driverId`) | Reduces driver's open `1160` receivable balance; idempotent GL entry (`SHORTAGE_REPAYMENT`) |
| **Delivery Run COD Settlement (`settleDeliveryRunCod`)** | `1030` Hub Vault Safe Cash (`countedAmount`) + `6050` Cash Over & Short Variance (if shortage) | `1020` Cash in Transit - Driver COD (`totalCodCollected`) + `6050` (if overage) | Transactional (`prisma.$transaction`), idempotent (`sourceType: 'COD_REMITTANCE', sourceId: 'run:<id>'`), marks delivered cash shipments `codStatus = 'REMITTED'`, and credits merchant `COD_COLLECTED_ESCROW` |
| **Merchant COD Settlement (`settleMerchantCod`)** | `2100` Merchant COD Escrow Payable (`grossCodAmount`) | `1100` Accounts Receivable (`freightDeductions`), `4040` COD Handling Fee (`handlingFee`), `1010` Operating Bank (`netPayout`) | Marks `shipmentIds` `codStatus = 'SETTLED'`; when `freightDeductions > 0`, creates an internal `cod_offset` `Payment` and allocates against batch COD shipments first then oldest open shipments |

### Per-Driver COD & Cash Custody Vault

- **Data Model (`backend/prisma/schema.prisma`, `backend/src/services/driverVault.service.js`)**:
  - `DriverVaultEntry`: Append-only sub-ledger for each driver's physical cash custody (`1020`), tracking `entryType` (`DEBIT` | `CREDIT`), `sourceType` (`DELIVERY_COD_CASH`, `PICKUP_FREIGHT_CASH`, `HANDOVER_VERIFIED`, `SHORTAGE_TRANSFERRED`, `OVERAGE_ADJUSTMENT`, `VOID_REVERSAL`), `amount`, `runningBalance`, `shipmentId`, `deliveryRunId`, `handoverBatchId`, and `journalEntryId`.
  - `CodHandoverBatch`: Persisted sealed-bag handover record (`PENDING_CASHIER` -> `VERIFIED` | `VERIFIED_WITH_VARIANCE` | `CANCELLED`), storing `expectedCashAmount`, `declaredCashAmount`, `verifiedCashAmount`, `varianceAmount`, `knetSlipTotal`, `knetSlipCount`, `resolutionType` (`EXACT` | `PARTIAL_FLOAT_RETAINED` | `DRIVER_RECEIVABLE_1160` | `EXPENSE_WRITEOFF_6050`), and `shipmentIds`.
  - `JournalEntryLine.driverId`: Attribution column on GL lines so `1020` and `1160` balances can be sliced per driver in the GL.
- **Cash vs. Digital Separation**: Physical `CASH` (both first-mile pickup freight and delivery COD) enters `1020` and `DriverVaultEntry`, counting toward the **500.000 KWD** driver dispatch ceiling (`DriverRunV2Page.jsx` / `DriverPickupV2Page.jsx`). `KNET`/`WAMD`/`LINK` collections route directly to `1010` Operating / POS-Online Clearing and are tracked separately via `knetSlipTotal` / `knetSlipCount` without inflating physical cash custody.
- **Shortage Accountability**: Cashier count discrepancies default to `DRIVER_RECEIVABLE_1160` (debiting `1160 Driver Cash Shortages & Advances` with `driverId` and clearing `1020`) unless finance explicitly selects `EXPENSE_WRITEOFF_6050` (expensing to `6050 Cash Over & Short Variance`) or `PARTIAL_FLOAT_RETAINED` (leaving unhanded float in `1020`). Drivers repay `1160` balances via `POST /api/finance/cod/vaults/:driverId/repay-shortage`.

### Consolidated Multi-Shipment Invoicing & Partial Payments

- **Service (`backend/src/services/financeInvoice.service.js`)**:
  - `listBillableShipments`: Lists unbilled, non-voided, non-cancelled shipments for an organization (`GET /api/finance/organizations/:orgId/billable-shipments`).
  - `createConsolidatedInvoice`: Creates an `Invoice` + `InvoiceLine` rows from an explicit `shipmentIds[]` selection (or `createInvoiceFromPeriod` for date-range billing) inside a transaction, preventing duplicate active invoicing of the same shipment.
  - `payInvoice`: Records invoice payments (`POST /api/finance/invoices/:invoiceId/payments`) using either a new `Payment` (+ GL `DR 1010 / CR 1100` + `OrganizationLedger` `CREDIT`) or existing `useUnappliedCredit`, creating `PaymentAllocation` rows (FIFO across invoice lines or explicit `lineAllocations`) and updating `Shipment.paid` / `totalPaid` / `remainingBalance`.
  - `syncInvoiceBalances`: Recomputes `Invoice.amountPaid`, `Invoice.remainingBalance`, `InvoiceLine.paid` / `totalPaid`, and transitions status between `issued`/`sent`/`partially_paid`/`paid` whenever payments are allocated or reversed (`allocatePayment`, `reverseAllocation`, `payInvoice`).
  - `voidInvoice`: Voids an unpaid invoice (`POST /api/finance/invoices/:invoiceId/void`) and frees its `InvoiceLine` shipments to be re-invoiced; rejects voiding invoices with active allocations.
  - **Ban on Unbacked Mark Paid**: `updateInvoiceStatus` (`PATCH /api/finance/invoices/:invoiceId/status`) rejects `paid` and `partially_paid` with `400 PAYMENT_REQUIRED` — invoices can only reach `partially_paid` or `paid` through real `PaymentAllocation` records.
  - **Automatic COD Freight Offset (`settleMerchantCod`)**: When `freightDeductions > 0`, `financeLedgerService.settleMerchantCod` creates an internal `Payment` (`method: 'cod_offset'`) and allocates it against the batch's COD shipments first, then the merchant's oldest open AR shipments, triggering `syncInvoiceBalances`.

### 4-Way Control Account Reconciliation

- **Endpoint**: `GET /api/finance/gl/control-reconciliation` (`authorize('VIEW_COST_DATA')`, optional `?asOfDate=...`).
- **Service (`generalLedgerService.getControlAccountReconciliation`)**: Compares GL posted balances against operational sub-ledgers across four control accounts (balanced within `0.005` KWD tolerance):
  1. `1100` **Accounts Receivable (Trade Debtors)** vs `SUM(Organization.balance - Organization.unappliedBalance)` (active orgs).
  2. `1020` **Cash in Transit - Driver COD** vs `SUM(DriverVaultEntry DEBIT - CREDIT)`.
  3. `2100` **Merchant COD Escrow Payable** vs `SUM(Shipment.codAmount)` for delivered unsettled COD shipments (`codStatus` in `COLLECTED`, `PENDING_REMITTANCE`, `REMITTED`).
  4. `2015` **Accrued Carrier AP (Unbilled)** vs `SUM(rateCardCost ?? carrierQuotedCost ?? costPrice)` for shipments with `costStatus` in `ESTIMATED_TARIFF`, `QUOTED`, `ACCRUED_ERP`.

### Finance Audit Checklist (Run Before Any Finance/Pricing Change)

1. **Capability & Role Check**: Verify routes in `finance.routes.js`, `rateCard.routes.js`, `settings.routes.js`, `organization.routes.js`, and `user.routes.js` use the narrowest capability (`VIEW_COST_DATA` for wholesale cost/AP bills/reconciliation/profitability, `MANAGE_RATE_CARDS` / `DELETE_RATE_CARDS` for rate cards, `MANAGE_PAYMENTS` / `REVERSE_PAYMENTS` for mutations/reversals). Confirm `rbac.policy.js` and `frontend/src/utils/capabilities.jsx` remain identical.
2. **Cost & Rate-Suppression Masking**: Verify any new financial or cost field on `Shipment`, `pricingSnapshot`, `Organization`, `User`, or `RateCard` is added to:
   - `redactShipmentCostData` (`rbac.policy.js`) for roles without `VIEW_COST_DATA`, and
   - `redactShipmentRates` / `redactOrganizationFinancials` / `redactUserFinancials` (`rbac.policy.js`) for `gov_client` and rate-suppressed organizations.
3. **Pricing Snapshot & HMAC Compatibility**: Before changing fields inside `pricingSnapshot`, verify `pricing.service.js` (`validateSnapshot` / `rateHash`) preserves v1, v2, and v3 HMAC branches so existing drafts and historical booked shipments remain readable.
4. **Canonical Cost Resolution**: Always resolve `effectiveCost`, `accruedCost`, signed `markupAmount`/`grossMargin`, and 3-way variances via `shipmentCost.service.js:resolveShipmentFinancials` — never ad-hoc fallbacks or `Math.max(0, ...)` margin clamping.
5. **Ledger & GL Double-Entry Integrity**: Confirm every journal entry balances (`sum(debit) === sum(credit)`), uses a unique idempotent `sourceType`/`sourceId` pair (e.g., `BILL_PAYMENT` vs `CARRIER_BILL`), routes accruals through `2015` and variances through `5090`, respects closed `AccountingPeriod` locks, and writes a `SystemAuditLog` entry.
6. **Frontend V2 Parity**: Confirm `FinanceV2Page.jsx` (and V2 RateCard/Org/User/Settings pages) gate both UI controls **and** API fetches on `hasCapability(userRole, CAPABILITIES.*)` so unauthorized roles do not trigger `403` bursts or render stale cost widgets.

## Living-Doc Maintenance Contract

`docs/FINANCE_AND_ACCOUNTING.md` is a **permanent living document** enforced by `AGENTS.md`. Any agent or engineer making a change in the following areas **must** update this file in the same change set:

- Adding, removing, or renaming a role or capability in `backend/src/middleware/rbac.policy.js` or `frontend/src/utils/capabilities.jsx`.
- Adding or changing authorization middleware on `finance.routes.js`, `rateCard.routes.js`, `settings.routes.js`, `organization.routes.js`, or `user.routes.js`.
- Adding, renaming, or changing redaction rules for financial/cost fields on `Shipment`, `pricingSnapshot`, `RateCard`, `Organization`, or `User`.
- Changing COA account mappings (`1010`, `1020`, `1030`, `1100`, `1160`, `2010`, `2015`, `2100`, `4010`, `4020`, `4040`, `5010`, `5020`, `5090`, `6050`), AR/AP/GL posting flows, carrier reconciliation, driver COD vault / handover verification, consolidated invoicing, 4-way control reconciliation, or `FinanceV2Page.jsx` capability gating.

### Safe Investigation Workflow for Agents

1. Read this guide and any active spec under `.scratch/finance-ratecost-rethink/` or `.scratch/rate-card-editor/` before tracing code.
2. Check both backend authorization (`rbac.policy.js` + route middleware + controller assertions) and frontend gating (`capabilities.jsx` + `FinanceV2Page.jsx`); never assume UI hiding equals API enforcement.
3. Verify `gov_client` / rate-suppressed org behavior whenever touching shipments, organizations, users, or finance endpoints.
4. Update relevant backend/frontend tests and this guide in the same commit/PR when behavior changes.
