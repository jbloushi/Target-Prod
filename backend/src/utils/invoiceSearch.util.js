/**
 * Shared Prisma query builders & extractors for Shipment invoice / Phenix # search.
 *
 * Covers:
 * - AR Billing Invoices: `invoiceLines[].invoice.invoiceNumber` (including `INV-PH-*`)
 * - Phenix ERP Identifiers: `documents.phenixBillId`, `documents.phenixReceiptNo`, `phenixSourceKey`
 * - Commercial / Customs Invoices: `documents.invoiceNumber`, `documents.commercialInvoiceNumber`,
 *   `documents.customsInvoiceNumber`, `documents.customsInvoice.invoiceNumber`, `documents.customsInvoice.invoiceNum`
 *
 * Rate-suppression (`includeArInvoice = false`) MUST be enforced for `gov_client` / rate-suppressed
 * callers so AR billing `Invoice.invoiceNumber` (`INV-*`) is never matched or leaked.
 */

const COMMERCIAL_DOCUMENT_PATHS = [
    '$.invoiceNumber',
    '$.commercialInvoiceNumber',
    '$.customsInvoiceNumber',
    '$.customsInvoice.invoiceNumber',
    '$.customsInvoice.invoiceNum'
];

const PHENIX_DOCUMENT_PATHS = [
    '$.phenixBillId',
    '$.phenixReceiptNo'
];

/**
 * Build Prisma `OR` conditions for partial (`contains` / `string_contains`) invoice search on `Shipment`.
 * @param {string} query
 * @param {{ includeArInvoice?: boolean }} [options]
 * @returns {Array<object>}
 */
function buildShipmentInvoiceSearchConditions(query, { includeArInvoice = true } = {}) {
    const q = String(query || '').trim();
    if (!q) return [];

    const conditions = [];

    if (includeArInvoice) {
        conditions.push({
            invoiceLines: {
                some: {
                    invoice: {
                        invoiceNumber: { contains: q }
                    }
                }
            }
        });
    }

    conditions.push({ phenixSourceKey: { contains: q } });

    for (const path of [...PHENIX_DOCUMENT_PATHS, ...COMMERCIAL_DOCUMENT_PATHS]) {
        conditions.push({
            documents: {
                path,
                string_contains: q
            }
        });
    }

    // If an AR-authorized caller searches by `INV-PH-<receiptOrBill>`, also match the underlying Phenix IDs
    if (includeArInvoice && /^INV-PH-/i.test(q)) {
        const phenixSuffix = q.replace(/^INV-PH-/i, '').trim();
        if (phenixSuffix) {
            conditions.push({ phenixSourceKey: { contains: phenixSuffix } });
            for (const path of PHENIX_DOCUMENT_PATHS) {
                conditions.push({
                    documents: {
                        path,
                        string_contains: phenixSuffix
                    }
                });
            }
        }
    }

    return conditions;
}

/**
 * Build Prisma `OR` conditions for exact (`equals`) invoice lookup on `Shipment`.
 * @param {string} query
 * @param {{ includeArInvoice?: boolean }} [options]
 * @returns {Array<object>}
 */
function buildExactShipmentInvoiceConditions(query, { includeArInvoice = true } = {}) {
    const q = String(query || '').trim();
    if (!q) return [];

    const conditions = [];

    if (includeArInvoice) {
        conditions.push({
            invoiceLines: {
                some: {
                    invoice: {
                        invoiceNumber: q
                    }
                }
            }
        });
    }

    conditions.push({ phenixSourceKey: q });

    for (const path of [...PHENIX_DOCUMENT_PATHS, ...COMMERCIAL_DOCUMENT_PATHS]) {
        conditions.push({
            documents: {
                path,
                equals: q
            }
        });
    }

    if (includeArInvoice && /^INV-PH-/i.test(q)) {
        const phenixSuffix = q.replace(/^INV-PH-/i, '').trim();
        if (phenixSuffix) {
            conditions.push({ phenixSourceKey: phenixSuffix });
            for (const path of PHENIX_DOCUMENT_PATHS) {
                conditions.push({
                    documents: {
                        path,
                        equals: phenixSuffix
                    }
                });
            }
        }
    }

    return conditions;
}

/**
 * Extract the primary displayable invoice / Phenix number from a Shipment record.
 * @param {object} shipment
 * @param {{ includeArInvoice?: boolean }} [options]
 * @returns {string|null}
 */
function extractShipmentInvoiceNumber(shipment, { includeArInvoice = true } = {}) {
    if (!shipment || typeof shipment !== 'object') return null;

    if (includeArInvoice && Array.isArray(shipment.invoiceLines)) {
        for (const line of shipment.invoiceLines) {
            const invNo = line?.invoice?.invoiceNumber;
            if (typeof invNo === 'string' && invNo.trim()) {
                return invNo.trim();
            }
        }
    }

    const docs = shipment.documents;
    if (docs && typeof docs === 'object' && !Array.isArray(docs)) {
        const candidates = [
            docs.invoiceNumber,
            docs.commercialInvoiceNumber,
            docs.customsInvoiceNumber,
            docs.customsInvoice?.invoiceNumber,
            docs.customsInvoice?.invoiceNum,
            docs.phenixReceiptNo,
            docs.phenixBillId
        ];
        for (const candidate of candidates) {
            if (candidate !== null && candidate !== undefined && String(candidate).trim()) {
                return String(candidate).trim();
            }
        }
    }

    return null;
}

module.exports = {
    buildShipmentInvoiceSearchConditions,
    buildExactShipmentInvoiceConditions,
    extractShipmentInvoiceNumber
};
