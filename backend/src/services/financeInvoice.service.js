const { Decimal } = require('decimal.js');
const { prisma } = require('../config/database');

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

const normalizeAmount = (value) => {
    if (value instanceof Decimal) return value;
    return new Decimal(value || 0);
};

const normalizeCurrencyCode = (currency, fallback = 'KWD') => String(currency || fallback || 'KWD').trim().toUpperCase().slice(0, 3);

const getCurrencyDecimals = (currency) => {
    const code = normalizeCurrencyCode(currency);
    return ['KWD', 'BHD', 'OMR'].includes(code) ? 3 : 2;
};

const toApiAmount = (value, currency = 'KWD') => {
    const dec = getCurrencyDecimals(currency);
    return Number(normalizeAmount(value).toFixed(dec));
};

const makeClientError = (message, statusCode = 400, code = 'INVOICE_ERROR') => {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
};

const invoiceInclude = {
    organization: { select: { id: true, name: true, currency: true } },
    lines: {
        where: { isActive: true },
        orderBy: { shipmentDate: 'asc' }
    },
    createdBy: { select: { id: true, name: true, email: true } }
};

function isMissingInvoiceSchemaError(error) {
    const table = String(error?.meta?.table || '').toLowerCase();
    const message = String(error?.message || '').toLowerCase();
    return error?.code === 'P2021'
        && (
            table.includes('invoice')
            || message.includes('table `invoice` does not exist')
            || message.includes('table `invoiceline` does not exist')
        );
}

function formatDatePart(date = new Date()) {
    const d = new Date(date);
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

function generateInvoiceNumber(periodEnd = new Date()) {
    const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    return `INV-${formatDatePart(periodEnd)}-${rand}`;
}

async function getOrganizationOrThrow(organizationId, db = prisma) {
    if (!organizationId) return null;
    const organization = await db.organization.findUnique({
        where: { id: organizationId },
        select: { id: true, name: true, currency: true }
    });
    if (!organization) {
        throw makeClientError('Organization not found', 404, 'ORG_NOT_FOUND');
    }
    return organization;
}

async function findShipmentChargeEntries({ organizationId, periodStart, periodEnd, currency, shipmentIds }, db = prisma) {
    const where = {
        organizationId: organizationId || null,
        sourceRepo: 'Shipment',
        category: { in: ['SHIPMENT_CHARGE', 'FREIGHT_CHARGE'] },
        entryType: 'DEBIT',
        amount: { gt: 0 }
    };
    if (Array.isArray(shipmentIds) && shipmentIds.length > 0) {
        where.sourceId = { in: shipmentIds };
    } else if (periodStart && periodEnd) {
        where.createdAt = {
            gte: new Date(periodStart),
            lte: new Date(periodEnd)
        };
    }
    if (currency) where.currency = normalizeCurrencyCode(currency);

    return db.organizationLedger.findMany({
        where,
        select: {
            id: true,
            sourceId: true,
            amount: true,
            currency: true,
            createdAt: true,
            reference: true,
            metadata: true
        },
        orderBy: { createdAt: 'asc' }
    });
}

async function getActiveAllocationsByShipment(shipmentIds, db = prisma) {
    const map = new Map();
    if (!shipmentIds.length || typeof db.paymentAllocation?.findMany !== 'function') {
        return map;
    }
    const allocations = await db.paymentAllocation.findMany({
        where: {
            shipmentId: { in: shipmentIds },
            status: 'ACTIVE'
        },
        select: {
            shipmentId: true,
            amount: true
        }
    });
    for (const alloc of allocations || []) {
        const prev = map.get(alloc.shipmentId) || new Decimal(0);
        map.set(alloc.shipmentId, prev.plus(normalizeAmount(alloc.amount)));
    }
    return map;
}

async function captureExchangeRateSnapshot(invoiceCurrency) {
    try {
        const currencyRateService = require('./currencyRate.service');
        const rateData = await currencyRateService.getRates();
        return {
            baseCurrency: 'KWD',
            invoiceCurrency,
            rateToKWD: rateData?.rates?.[invoiceCurrency] || 1.0,
            capturedAt: new Date().toISOString(),
            rates: rateData?.rates || {}
        };
    } catch {
        return {
            baseCurrency: 'KWD',
            invoiceCurrency,
            rateToKWD: 1.0,
            capturedAt: new Date().toISOString()
        };
    }
}

function buildShipmentInvoiceSearchOR(query) {
    const q = String(query || '').trim();
    if (!q) return [];
    return [
        { trackingNumber: { contains: q } },
        { dhlTrackingNumber: { contains: q } },
        { carrierShipmentId: { contains: q } },
        { phenixSourceKey: { contains: q } },
        { documents: { path: '$.invoiceNumber', string_contains: q } },
        { documents: { path: '$.phenixBillId', string_contains: q } },
        { documents: { path: '$.phenixReceiptNo', string_contains: q } },
        { documents: { path: '$.commercialInvoiceNumber', string_contains: q } },
        { documents: { path: '$.customsInvoiceNumber', string_contains: q } },
        { documents: { path: '$.customsInvoice.invoiceNumber', string_contains: q } },
        { documents: { path: '$.customsInvoice.invoiceNum', string_contains: q } }
    ];
}

function resolveShipmentDocInvoiceNumber(shipment) {
    const docs = shipment?.documents && typeof shipment.documents === 'object' ? shipment.documents : {};
    return (
        docs.invoiceNumber
        || docs.phenixReceiptNo
        || docs.phenixBillId
        || docs.customsInvoice?.invoiceNumber
        || docs.customsInvoice?.invoiceNum
        || docs.commercialInvoiceNumber
        || docs.customsInvoiceNumber
        || null
    );
}

/**
 * Lists un-invoiced shipments (no active InvoiceLine on a non-void invoice)
 * with Gross Total, Already Paid (totalPaid), and Net Balance Due (remainingBalance),
 * including partially paid shipments.
 */
async function listBillableShipments({ organizationId, search, limit = 100 } = {}) {
    const take = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
    const where = {
        status: { notIn: ['draft', 'cancelled'] },
        invoiceLines: {
            none: {
                isActive: true,
                invoice: { status: { not: 'void' } }
            }
        }
    };

    if (organizationId && organizationId !== 'all') {
        where.organizationId = organizationId === 'none' ? null : organizationId;
    }
    if (search && String(search).trim()) {
        where.OR = buildShipmentInvoiceSearchOR(search);
    }

    const shipments = await prisma.shipment.findMany({
        where,
        select: {
            id: true,
            trackingNumber: true,
            organizationId: true,
            status: true,
            price: true,
            currency: true,
            paid: true,
            totalPaid: true,
            remainingBalance: true,
            pricingSnapshot: true,
            phenixSourceKey: true,
            documents: true,
            createdAt: true
        },
        orderBy: { createdAt: 'desc' },
        take
    });

    const allocMap = await getActiveAllocationsByShipment(shipments.map(s => s.id));

    return shipments.map((s) => {
        const cur = normalizeCurrencyCode(s.currency || s.pricingSnapshot?.currency);
        const gross = normalizeAmount(s.price ?? s.pricingSnapshot?.totalPrice ?? 0);
        const paidFromAlloc = allocMap.has(s.id) ? allocMap.get(s.id) : normalizeAmount(s.totalPaid || 0);
        const remaining = Decimal.max(0, gross.minus(paidFromAlloc));
        return {
            id: s.id,
            trackingNumber: s.trackingNumber,
            invoiceNumber: resolveShipmentDocInvoiceNumber(s),
            phenixSourceKey: s.phenixSourceKey || null,
            organizationId: s.organizationId,
            status: s.status,
            currency: cur,
            createdAt: s.createdAt,
            grossTotal: toApiAmount(gross, cur),
            price: toApiAmount(gross, cur),
            totalPaid: toApiAmount(paidFromAlloc, cur),
            remainingBalance: toApiAmount(remaining, cur),
            paid: remaining.lte(0.001) && gross.gt(0)
        };
    });
}

/**
 * Recalculates Invoice.amountPaid, Invoice.remainingBalance, and Invoice.status
 * (issued | partially_paid | paid) from active PaymentAllocations on the invoice's shipments.
 */
async function syncInvoiceBalances(invoiceId, tx = prisma) {
    if (!invoiceId) return null;

    const invoice = await tx.invoice.findUnique({
        where: { id: invoiceId },
        include: {
            lines: { orderBy: { shipmentDate: 'asc' } }
        }
    });
    if (!invoice || invoice.status === 'void') return invoice;

    const cur = normalizeCurrencyCode(invoice.currency);
    const activeLines = (invoice.lines || []).filter(l => l.isActive !== false);
    const shipmentIds = activeLines.map(l => l.shipmentId).filter(Boolean);

    const allocMap = await getActiveAllocationsByShipment(shipmentIds, tx);

    let shipmentMap = new Map();
    if (shipmentIds.length > 0 && typeof tx.shipment?.findMany === 'function') {
        const shipments = await tx.shipment.findMany({
            where: { id: { in: shipmentIds } },
            select: { id: true, totalPaid: true, remainingBalance: true, paid: true, price: true }
        });
        shipmentMap = new Map(shipments.map(s => [s.id, s]));
    }

    let totalPaidAcrossLines = new Decimal(0);
    for (const line of activeLines) {
        const lineAmount = normalizeAmount(line.amount);
        let linePaid;
        if (allocMap.has(line.shipmentId)) {
            linePaid = Decimal.min(lineAmount, allocMap.get(line.shipmentId));
        } else if (shipmentMap.has(line.shipmentId)) {
            linePaid = Decimal.min(lineAmount, normalizeAmount(shipmentMap.get(line.shipmentId).totalPaid || 0));
        } else {
            linePaid = normalizeAmount(line.totalPaid || 0);
        }
        const lineRemaining = Decimal.max(0, lineAmount.minus(linePaid));
        const lineIsPaid = lineRemaining.lte(0.001) && lineAmount.gt(0);

        totalPaidAcrossLines = totalPaidAcrossLines.plus(linePaid);

        if (typeof tx.invoiceLine?.update === 'function') {
            await tx.invoiceLine.update({
                where: { id: line.id },
                data: {
                    totalPaid: toApiAmount(linePaid, cur),
                    remainingBalance: toApiAmount(lineRemaining, cur),
                    paid: lineIsPaid
                }
            });
        }
    }

    const invoiceTotal = normalizeAmount(invoice.total);
    const amountPaid = Decimal.min(invoiceTotal, totalPaidAcrossLines);
    const remainingBalance = Decimal.max(0, invoiceTotal.minus(amountPaid));

    let nextStatus = invoice.status;
    let paidAt = invoice.paidAt || null;

    if (remainingBalance.lte(0.001) && invoiceTotal.gt(0)) {
        nextStatus = 'paid';
        paidAt = paidAt || new Date();
    } else if (amountPaid.gt(0.001)) {
        nextStatus = 'partially_paid';
        paidAt = null;
    } else {
        nextStatus = invoice.status === 'draft' ? 'draft' : 'issued';
        paidAt = null;
    }

    return tx.invoice.update({
        where: { id: invoiceId },
        data: {
            amountPaid: toApiAmount(amountPaid, cur),
            remainingBalance: toApiAmount(remainingBalance, cur),
            status: nextStatus,
            paidAt
        },
        include: invoiceInclude
    });
}

/**
 * Creates a consolidated multi-shipment invoice from either cherry-picked shipmentIds[]
 * or a { periodStart, periodEnd } date range.
 * Carries over prior partial allocations and does NOT double-post AR/Revenue to GL.
 */
async function createConsolidatedInvoice({
    organizationId,
    shipmentIds,
    periodStart,
    periodEnd,
    dueDate,
    notes,
    vatRate = 0,
    currency,
    status = 'issued',
    createdBy
}) {
    const parsedVatRate = Number(vatRate !== undefined && vatRate !== null ? vatRate : 0);
    if (Number.isNaN(parsedVatRate) || parsedVatRate < 0 || parsedVatRate > 100) {
        throw makeClientError('Invalid VAT rate: must be a percentage between 0 and 100', 400, 'INVALID_VAT_RATE');
    }

    const organization = await getOrganizationOrThrow(organizationId);
    const invoiceCurrency = normalizeCurrencyCode(currency || organization?.currency);

    const hasExplicitShipments = Array.isArray(shipmentIds) && shipmentIds.length > 0;
    if (!hasExplicitShipments && (!periodStart || !periodEnd)) {
        throw makeClientError('Provide either shipmentIds[] or periodStart and periodEnd', 400, 'MISSING_INVOICE_SCOPE');
    }

    let ledgerEntries = await findShipmentChargeEntries({
        organizationId,
        periodStart,
        periodEnd,
        currency: invoiceCurrency,
        shipmentIds: hasExplicitShipments ? shipmentIds : undefined
    });

    if (!ledgerEntries.length || (hasExplicitShipments && ledgerEntries.length < shipmentIds.length)) {
        const shipmentWhere = hasExplicitShipments
            ? {
                id: { in: shipmentIds },
                ...(organizationId ? { organizationId } : {}),
                status: { notIn: ['draft', 'cancelled'] }
            }
            : {
                organizationId: organizationId || null,
                createdAt: {
                    gte: new Date(periodStart),
                    lte: new Date(periodEnd)
                },
                status: { notIn: ['draft', 'cancelled'] }
            };

        const existingEntryShipmentIds = new Set(ledgerEntries.map(e => e.sourceId));
        const candidateShipments = await prisma.shipment.findMany({
            where: shipmentWhere,
            select: {
                id: true,
                trackingNumber: true,
                price: true,
                currency: true,
                pricingSnapshot: true,
                createdAt: true
            }
        });

        const missingChargeShipments = candidateShipments.filter(s => !existingEntryShipmentIds.has(s.id));
        if (missingChargeShipments.length > 0) {
            const financeLedgerService = require('./financeLedger.service');
            for (const s of missingChargeShipments) {
                const sPrice = s.price || s.pricingSnapshot?.totalPrice || 0;
                if (Number(sPrice) > 0) {
                    await financeLedgerService.createLedgerEntry(organizationId, {
                        amount: Number(sPrice),
                        currency: normalizeCurrencyCode(s.currency || invoiceCurrency),
                        entryType: 'DEBIT',
                        category: 'SHIPMENT_CHARGE',
                        description: `Freight charge for shipment #${s.trackingNumber}`,
                        reference: s.trackingNumber,
                        sourceRepo: 'Shipment',
                        sourceId: s.id,
                        createdBy
                    }).catch(() => null);
                }
            }
            ledgerEntries = await findShipmentChargeEntries({
                organizationId,
                periodStart,
                periodEnd,
                currency: invoiceCurrency,
                shipmentIds: hasExplicitShipments ? shipmentIds : undefined
            });
        }
    }

    if (!ledgerEntries.length) {
        throw makeClientError(`No ${invoiceCurrency} shipment charges found for this selection`, 400, 'NO_CHARGES');
    }

    // Only treat active lines on non-void invoices as already invoiced
    const existingLines = await prisma.invoiceLine.findMany({
        where: {
            ledgerEntryId: { in: ledgerEntries.map(entry => entry.id) },
            isActive: true,
            invoice: { status: { not: 'void' } }
        },
        select: { ledgerEntryId: true, shipmentId: true, trackingNumber: true }
    });
    const invoicedLedgerIds = new Set(existingLines.map(line => line.ledgerEntryId));

    if (hasExplicitShipments && existingLines.length > 0) {
        const dupTracking = existingLines.map(l => l.trackingNumber || l.shipmentId).join(', ');
        throw makeClientError(`Some selected shipments are already on an active invoice: ${dupTracking}`, 400, 'ALREADY_INVOICED');
    }

    const uninvoicedEntries = ledgerEntries.filter(entry => !invoicedLedgerIds.has(entry.id));
    if (!uninvoicedEntries.length) {
        throw makeClientError('No uninvoiced shipment charges found for this period', 400, 'NO_UNINVOICED_CHARGES');
    }

    const targetShipmentIds = uninvoicedEntries.map(entry => entry.sourceId).filter(Boolean);
    const shipments = await prisma.shipment.findMany({
        where: { id: { in: targetShipmentIds } },
        select: {
            id: true,
            trackingNumber: true,
            price: true,
            currency: true,
            paid: true,
            totalPaid: true,
            remainingBalance: true,
            createdAt: true
        }
    });
    const shipmentMap = new Map(shipments.map(shipment => [shipment.id, shipment]));
    const validEntries = uninvoicedEntries.filter(entry => entry.sourceId && shipmentMap.has(entry.sourceId));

    if (!validEntries.length) {
        throw makeClientError('No uninvoiced shipment charges linked to active shipments found', 400, 'NO_VALID_SHIPMENTS');
    }

    const allocMap = await getActiveAllocationsByShipment(validEntries.map(e => e.sourceId));

    const lineItems = validEntries.map(entry => {
        const shipment = shipmentMap.get(entry.sourceId) || {};
        const itemCurrency = normalizeCurrencyCode(entry.currency || shipment.currency || entry.metadata?.currency, invoiceCurrency);
        const amountDec = normalizeAmount(entry.amount);
        const priorPaidDec = allocMap.has(entry.sourceId)
            ? Decimal.min(amountDec, allocMap.get(entry.sourceId))
            : Decimal.min(amountDec, normalizeAmount(shipment.totalPaid || 0));
        const remDec = Decimal.max(0, amountDec.minus(priorPaidDec));

        return {
            shipmentId: entry.sourceId,
            ledgerEntryId: entry.id,
            trackingNumber: shipment.trackingNumber || entry.reference || entry.sourceId,
            shipmentDate: shipment.createdAt || entry.createdAt,
            amount: toApiAmount(amountDec, itemCurrency),
            currency: itemCurrency,
            paid: remDec.lte(0.001) && amountDec.gt(0),
            totalPaid: toApiAmount(priorPaidDec, itemCurrency),
            remainingBalance: toApiAmount(remDec, itemCurrency),
            isActive: true
        };
    });

    const currencies = [...new Set(lineItems.map(item => item.currency))];
    if (currencies.length > 1) {
        throw makeClientError(`Invoice contains mixed currencies (${currencies.join(', ')}). Create one invoice per currency.`, 400, 'MIXED_CURRENCIES');
    }

    const subtotal = lineItems.reduce((sum, item) => sum.plus(item.amount), new Decimal(0));
    const vat = subtotal.times(normalizeAmount(parsedVatRate).div(100));
    const total = subtotal.plus(vat);
    const priorPaidTotal = lineItems.reduce((sum, item) => sum.plus(item.totalPaid), new Decimal(0));
    const amountPaid = Decimal.min(total, priorPaidTotal);
    const remainingBalance = Decimal.max(0, total.minus(amountPaid));

    let initialStatus;
    let paidAt = null;
    if (remainingBalance.lte(0.001) && total.gt(0)) {
        initialStatus = 'paid';
        paidAt = new Date();
    } else if (amountPaid.gt(0.001)) {
        initialStatus = 'partially_paid';
    } else {
        initialStatus = String(status || '').toLowerCase() === 'draft' ? 'draft' : 'issued';
    }

    const dates = lineItems.map(l => new Date(l.shipmentDate).getTime()).filter(t => !Number.isNaN(t));
    const resolvedPeriodStart = periodStart ? new Date(periodStart) : new Date(Math.min(...dates));
    const resolvedPeriodEnd = periodEnd ? new Date(periodEnd) : new Date(Math.max(...dates));

    const exchangeRateSnapshot = await captureExchangeRateSnapshot(invoiceCurrency);
    const finalNotes = notes
        ? `${notes}\n\n[EXCHANGE_RATE_SNAPSHOT: ${JSON.stringify(exchangeRateSnapshot)}]`
        : `[EXCHANGE_RATE_SNAPSHOT: ${JSON.stringify(exchangeRateSnapshot)}]`;

    return prisma.invoice.create({
        data: {
            organizationId: organizationId || null,
            invoiceNumber: generateInvoiceNumber(resolvedPeriodEnd),
            periodStart: resolvedPeriodStart,
            periodEnd: resolvedPeriodEnd,
            subtotal: toApiAmount(subtotal, invoiceCurrency),
            vat: toApiAmount(vat, invoiceCurrency),
            total: toApiAmount(total, invoiceCurrency),
            amountPaid: toApiAmount(amountPaid, invoiceCurrency),
            remainingBalance: toApiAmount(remainingBalance, invoiceCurrency),
            currency: invoiceCurrency,
            status: initialStatus,
            paidAt,
            dueDate: dueDate ? new Date(dueDate) : null,
            notes: finalNotes,
            createdById: createdBy || null,
            lines: { create: lineItems }
        },
        include: invoiceInclude
    });
}

async function createInvoiceFromPeriod(params) {
    return createConsolidatedInvoice(params);
}

/**
 * Pays an issued/partially_paid invoice in a single atomic Prisma $transaction:
 * - Creates a new Payment (+ GL Dr 1010 / Cr 1100 + OrganizationLedger CREDIT) OR uses existing paymentId / unapplied credit.
 * - Distributes payment across open shipments on that invoice (FIFO oldest first by default, or explicit lineAllocations).
 * - Creates PaymentAllocation rows with invoiceId, updates Shipment paid/totalPaid/remainingBalance, and calls syncInvoiceBalances.
 */
async function payInvoice({
    invoiceId,
    paymentId = null,
    amount,
    method = 'bank_transfer',
    reference = null,
    notes = null,
    lineAllocations = null,
    useUnappliedCredit = false,
    createdBy = null
}) {
    if (!invoiceId) throw makeClientError('invoiceId is required', 400);

    const financeLedgerService = require('./financeLedger.service');
    const generalLedgerService = require('./generalLedger.service');

    return prisma.$transaction(async (tx) => {
        const invoice = await tx.invoice.findUnique({
            where: { id: invoiceId },
            include: {
                lines: {
                    where: { isActive: true },
                    orderBy: [{ shipmentDate: 'asc' }, { createdAt: 'asc' }]
                }
            }
        });
        if (!invoice) throw makeClientError('Invoice not found', 404, 'INVOICE_NOT_FOUND');
        if (invoice.status === 'void') throw makeClientError('Cannot pay a voided invoice', 400, 'INVOICE_VOID');
        if (invoice.status === 'paid') throw makeClientError('Invoice is already fully paid', 400, 'INVOICE_ALREADY_PAID');

        const cur = normalizeCurrencyCode(invoice.currency);
        const activeLines = (invoice.lines || []).filter(l => l.isActive !== false);
        if (!activeLines.length) {
            throw makeClientError('Invoice has no active lines to allocate against', 400, 'NO_ACTIVE_LINES');
        }

        const hasExplicitLines = Array.isArray(lineAllocations) && lineAllocations.length > 0;
        let payAmountDec;
        if (hasExplicitLines) {
            const sumExplicit = lineAllocations.reduce((s, item) => s.plus(normalizeAmount(item.amount)), new Decimal(0));
            payAmountDec = amount !== undefined && amount !== null ? normalizeAmount(amount) : sumExplicit;
            if (sumExplicit.lte(0)) throw makeClientError('lineAllocations must have positive amounts', 400);
            if (sumExplicit.gt(payAmountDec.plus(0.001))) {
                throw makeClientError('Sum of lineAllocations exceeds payment amount', 400, 'ALLOCATION_EXCEEDS_PAYMENT');
            }
        } else {
            payAmountDec = normalizeAmount(amount);
        }

        if (payAmountDec.lte(0)) {
            throw makeClientError('Payment amount must be greater than zero', 400, 'INVALID_AMOUNT');
        }

        // Resolve source payment(s)
        const sourcePayments = [];
        if (paymentId) {
            const existingPayment = await tx.payment.findUnique({ where: { id: paymentId } });
            if (!existingPayment) throw makeClientError('Payment not found', 404, 'PAYMENT_NOT_FOUND');
            if (invoice.organizationId && existingPayment.organizationId && existingPayment.organizationId !== invoice.organizationId) {
                throw makeClientError('Payment belongs to a different organization', 403, 'ORG_MISMATCH');
            }
            if (normalizeCurrencyCode(existingPayment.currency) !== cur) {
                throw makeClientError(`Currency mismatch: payment is ${existingPayment.currency}, invoice is ${cur}`, 400, 'CURRENCY_MISMATCH');
            }
            const used = await financeLedgerService.getAllocationTotal({ paymentId, currency: cur }, tx);
            const available = normalizeAmount(existingPayment.amount).minus(used);
            if (payAmountDec.gt(available.plus(0.001))) {
                throw makeClientError('Insufficient unapplied balance on the selected payment', 400, 'INSUFFICIENT_PAYMENT_BALANCE');
            }
            sourcePayments.push({ payment: existingPayment, remaining: available });
        } else if (useUnappliedCredit) {
            if (!invoice.organizationId) {
                throw makeClientError('Unapplied credit requires an organization invoice', 400);
            }
            const openPayments = await tx.payment.findMany({
                where: {
                    organizationId: invoice.organizationId,
                    currency: cur,
                    status: { in: ['UNAPPLIED', 'PARTIALLY_APPLIED'] }
                },
                orderBy: { postedAt: 'asc' }
            });
            let totalAvailable = new Decimal(0);
            for (const p of openPayments) {
                const used = await financeLedgerService.getAllocationTotal({ paymentId: p.id, currency: cur }, tx);
                const avail = normalizeAmount(p.amount).minus(used);
                if (avail.gt(0.001)) {
                    sourcePayments.push({ payment: p, remaining: avail });
                    totalAvailable = totalAvailable.plus(avail);
                }
            }
            if (totalAvailable.plus(0.001).lt(payAmountDec)) {
                throw makeClientError(`Insufficient unapplied ${cur} credit (available: ${toApiAmount(totalAvailable, cur)})`, 400, 'INSUFFICIENT_CREDIT');
            }
        } else {
            // New payment receipt
            const newPayment = await tx.payment.create({
                data: {
                    organizationId: invoice.organizationId || null,
                    amount: toApiAmount(payAmountDec, cur),
                    currency: cur,
                    method: String(method || 'bank_transfer'),
                    reference: reference || `PAY-${invoice.invoiceNumber}`,
                    notes: notes || `Payment for invoice ${invoice.invoiceNumber}`,
                    createdById: createdBy || null
                }
            });

            await financeLedgerService.createLedgerEntry(invoice.organizationId || null, {
                sourceRepo: 'Payment',
                sourceId: newPayment.id,
                amount: toApiAmount(payAmountDec, cur),
                currency: cur,
                entryType: 'CREDIT',
                category: 'PAYMENT',
                description: `Payment posted for invoice ${invoice.invoiceNumber}${reference ? ` (${reference})` : ''}`,
                reference: newPayment.reference,
                createdBy,
                metadata: { currency: cur, invoiceId: invoice.id }
            }, tx);

            await generalLedgerService.postPaymentReceiptEntry({
                paymentId: newPayment.id,
                reference: newPayment.reference,
                organizationId: invoice.organizationId || null,
                amount: toApiAmount(payAmountDec, cur),
                currency: cur,
                createdById: createdBy || null
            }, tx);

            if (invoice.organizationId) {
                const org = await tx.organization.findUnique({
                    where: { id: invoice.organizationId },
                    select: { currency: true }
                });
                if (normalizeCurrencyCode(org?.currency) === cur) {
                    await tx.organization.update({
                        where: { id: invoice.organizationId },
                        data: { unappliedBalance: { increment: toApiAmount(payAmountDec, cur) } }
                    });
                }
            }

            sourcePayments.push({ payment: newPayment, remaining: payAmountDec });
        }

        // Build target distribution list [{ shipmentId, amount }]
        const lineByShipment = new Map(activeLines.map(l => [l.shipmentId, l]));
        const allocMap = await getActiveAllocationsByShipment(activeLines.map(l => l.shipmentId), tx);

        const targets = [];
        if (hasExplicitLines) {
            for (const item of lineAllocations) {
                const line = lineByShipment.get(item.shipmentId);
                if (!line) {
                    throw makeClientError(`Shipment ${item.shipmentId} is not an active line on this invoice`, 400, 'INVALID_SHIPMENT_LINE');
                }
                const allocDec = normalizeAmount(item.amount);
                if (allocDec.lte(0)) continue;
                const alreadyPaid = allocMap.has(line.shipmentId) ? allocMap.get(line.shipmentId) : normalizeAmount(line.totalPaid || 0);
                const lineRem = Decimal.max(0, normalizeAmount(line.amount).minus(alreadyPaid));
                if (allocDec.gt(lineRem.plus(0.001))) {
                    throw makeClientError(`Allocation for ${line.trackingNumber} exceeds its remaining balance`, 400, 'EXCEEDS_LINE_BALANCE');
                }
                targets.push({ line, amount: allocDec });
            }
        } else {
            let remainingToDistribute = payAmountDec;
            for (const line of activeLines) {
                if (remainingToDistribute.lte(0.001)) break;
                const alreadyPaid = allocMap.has(line.shipmentId) ? allocMap.get(line.shipmentId) : normalizeAmount(line.totalPaid || 0);
                const lineRem = Decimal.max(0, normalizeAmount(line.amount).minus(alreadyPaid));
                if (lineRem.lte(0.001)) continue;
                const allocDec = Decimal.min(remainingToDistribute, lineRem);
                targets.push({ line, amount: allocDec });
                remainingToDistribute = remainingToDistribute.minus(allocDec);
            }
        }

        // Apply targets against sourcePayments
        const createdAllocations = [];
        let spIdx = 0;

        for (const target of targets) {
            let need = target.amount;
            while (need.gt(0.001) && spIdx < sourcePayments.length) {
                const sp = sourcePayments[spIdx];
                if (sp.remaining.lte(0.001)) {
                    spIdx++;
                    continue;
                }
                const slice = Decimal.min(need, sp.remaining);
                const sliceApi = toApiAmount(slice, cur);

                const allocation = await tx.paymentAllocation.create({
                    data: {
                        organizationId: invoice.organizationId || null,
                        paymentId: sp.payment.id,
                        shipmentId: target.line.shipmentId,
                        invoiceId: invoice.id,
                        amount: sliceApi,
                        currency: cur,
                        isFifo: !hasExplicitLines,
                        createdBy: createdBy || null,
                        status: 'ACTIVE'
                    }
                });
                createdAllocations.push(allocation);

                await financeLedgerService.createLedgerEntry(invoice.organizationId || null, {
                    sourceRepo: 'PaymentAllocation',
                    sourceId: `${sp.payment.id}:${target.line.shipmentId}`,
                    amount: 0,
                    currency: cur,
                    entryType: 'CREDIT',
                    category: 'ALLOCATION',
                    description: `Invoice ${invoice.invoiceNumber} allocation (${sp.payment.reference || 'Payment'}) -> ${target.line.trackingNumber}`,
                    createdBy,
                    metadata: { currency: cur, shipmentId: target.line.shipmentId, invoiceId: invoice.id }
                }, tx);

                if (invoice.organizationId) {
                    const org = await tx.organization.findUnique({
                        where: { id: invoice.organizationId },
                        select: { currency: true }
                    });
                    if (normalizeCurrencyCode(org?.currency) === cur) {
                        await tx.organization.update({
                            where: { id: invoice.organizationId },
                            data: { unappliedBalance: { decrement: sliceApi } }
                        });
                    }
                }

                sp.remaining = sp.remaining.minus(slice);
                need = need.minus(slice);
            }

            await financeLedgerService.updateShipmentPaidStatus(target.line.shipmentId, tx);
        }

        for (const sp of sourcePayments) {
            await financeLedgerService.updatePaymentStatus(sp.payment.id, tx);
        }

        const updatedInvoice = await syncInvoiceBalances(invoice.id, tx);

        return {
            invoice: updatedInvoice,
            payment: sourcePayments[0]?.payment || null,
            allocations: createdAllocations
        };
    });
}

/**
 * Voids an invoice, freeing its shipments (InvoiceLine.isActive = false)
 * so they can be re-invoiced on a future consolidated invoice.
 */
async function voidInvoice({ invoiceId, reason, voidedBy }) {
    if (!invoiceId) throw makeClientError('invoiceId is required', 400);

    return prisma.$transaction(async (tx) => {
        const invoice = await tx.invoice.findUnique({
            where: { id: invoiceId },
            include: { lines: true }
        });
        if (!invoice) throw makeClientError('Invoice not found', 404, 'INVOICE_NOT_FOUND');
        if (invoice.status === 'void') throw makeClientError('Invoice is already void', 400, 'ALREADY_VOID');

        await tx.invoiceLine.updateMany({
            where: { invoiceId },
            data: { isActive: false }
        });

        return tx.invoice.update({
            where: { id: invoiceId },
            data: {
                status: 'void',
                voidedAt: new Date(),
                voidReason: reason || 'Voided by finance',
                ...(voidedBy ? { notes: `${invoice.notes ? `${invoice.notes}\n` : ''}[VOIDED by ${voidedBy}: ${reason || 'N/A'}]` } : {})
            },
            include: invoiceInclude
        });
    });
}

async function listInvoices({ organizationId, status, search, page = 1, limit = 20 }) {
    const parsedLimit = Math.min(Math.max(parseInt(limit) || 20, 1), 1000);
    const parsedPage = Math.max(parseInt(page) || 1, 1);
    const where = {};
    if (organizationId && organizationId !== 'all') {
        where.organizationId = organizationId === 'none' ? null : organizationId;
    }
    if (status) where.status = status;

    const q = String(search || '').trim();
    if (q) {
        where.OR = [
            { invoiceNumber: { contains: q } },
            { notes: { contains: q } },
            { organization: { name: { contains: q } } },
            {
                lines: {
                    some: {
                        isActive: true,
                        OR: [
                            { trackingNumber: { contains: q } },
                            { shipment: { OR: buildShipmentInvoiceSearchOR(q) } }
                        ]
                    }
                }
            }
        ];
    }

    let data;
    let total;
    try {
        [data, total] = await Promise.all([
            prisma.invoice.findMany({
                where,
                include: invoiceInclude,
                orderBy: { createdAt: 'desc' },
                skip: (parsedPage - 1) * parsedLimit,
                take: parsedLimit
            }),
            prisma.invoice.count({ where })
        ]);
    } catch (error) {
        if (!isMissingInvoiceSchemaError(error)) throw error;
        return {
            data: [],
            pagination: {
                total: 0,
                page: parsedPage,
                limit: parsedLimit,
                pages: 0
            }
        };
    }

    return {
        data,
        pagination: {
            total,
            page: parsedPage,
            limit: parsedLimit,
            pages: Math.ceil(total / parsedLimit)
        }
    };
}

async function updateInvoiceStatus({ invoiceId, status }) {
    const rawStatus = String(status || '').toLowerCase().trim();

    if (rawStatus === 'paid' || rawStatus === 'partially_paid') {
        throw makeClientError(
            'Cannot mark invoice as paid or partially paid directly; a Payment must be recorded and allocated to the invoice.',
            400,
            'PAYMENT_REQUIRED'
        );
    }

    const allowedStatuses = ['draft', 'issued', 'sent', 'overdue', 'disputed', 'void'];
    if (!allowedStatuses.includes(rawStatus)) {
        throw makeClientError('Invalid invoice status', 400, 'INVALID_STATUS');
    }

    const data = { status: rawStatus };
    if (rawStatus === 'sent' || rawStatus === 'issued') data.sentAt = new Date();
    if (rawStatus === 'void') data.voidedAt = new Date();

    return prisma.invoice.update({
        where: { id: invoiceId },
        data,
        include: invoiceInclude
    });
}

module.exports = {
    listBillableShipments,
    createConsolidatedInvoice,
    createInvoiceFromPeriod,
    payInvoice,
    syncInvoiceBalances,
    voidInvoice,
    listInvoices,
    updateInvoiceStatus,
    generateInvoiceNumber,
    toApiAmount,
    getCurrencyDecimals
};
