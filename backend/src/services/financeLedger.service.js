const { prisma } = require('../config/database');
const { Decimal } = require('decimal.js');
const logger = require('../utils/logger');
const currencyRateService = require('./currencyRate.service');

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

/**
 * Executes an interactive Prisma transaction with automatic retry and exponential backoff
 * for transient MySQL lock wait timeouts, deadlocks (ER_LOCK_DEADLOCK 1213), and P2034 conflicts.
 */
const executeTransactionWithRetry = async (executeFn, maxRetries = 3, options = { maxWait: 5000, timeout: 15000 }) => {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            return await prisma.$transaction(executeFn, options);
        } catch (err) {
            const isDeadlockOrLockTimeout =
                err.code === 'P2034' ||
                err.code === 'P2028' ||
                (err.message && (
                    err.message.includes('deadlock') ||
                    err.message.includes('ER_LOCK_DEADLOCK') ||
                    err.message.includes('1213') ||
                    err.message.includes('Lock wait timeout exceeded') ||
                    err.message.includes('1205')
                ));
            if (isDeadlockOrLockTimeout && attempt < maxRetries) {
                const delay = Math.floor(Math.random() * 100 * Math.pow(2, attempt)) + 50;
                logger.warn(`[financeLedger] Transaction conflict/deadlock (attempt ${attempt}/${maxRetries}), retrying in ${delay}ms: ${err.message}`);
                await new Promise(resolve => setTimeout(resolve, delay));
                continue;
            }
            throw err;
        }
    }
};

const BASE_CURRENCY = 'KWD';
const AGING_BUCKETS = ['0-30', '31-60', '61-90', '90+'];

const normalizeAmount = (value) => {
    if (value instanceof Decimal) return value;
    return new Decimal(value || 0);
};

const normalizeCurrencyCode = (currency, fallback = BASE_CURRENCY) => {
    const value = String(currency || fallback || BASE_CURRENCY).trim().toUpperCase().slice(0, 3);
    return value || BASE_CURRENCY;
};

const toApiAmount = (decimalValue) => {
    return Number(normalizeAmount(decimalValue).toFixed(3));
};

const makeClientError = (message, statusCode = 400, code = 'FINANCE_VALIDATION_ERROR') => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
};

const getShipmentCurrency = (shipment) => normalizeCurrencyCode(
    shipment?.pricingSnapshot?.billingCurrency || shipment?.pricingSnapshot?.currency || shipment?.currency
);

const getShipmentChargeAmount = (shipment) => {
    if (!shipment) return new Decimal(0);
    const snap = typeof shipment.pricingSnapshot === 'string'
        ? (() => { try { return JSON.parse(shipment.pricingSnapshot); } catch { return null; } })()
        : shipment.pricingSnapshot;
    if (snap?.totalPrice !== undefined && snap?.totalPrice !== null && !isNaN(Number(snap.totalPrice)) && Number(snap.totalPrice) > 0) {
        return normalizeAmount(snap.totalPrice);
    }
    if (shipment.price !== undefined && shipment.price !== null && !isNaN(Number(shipment.price)) && Number(shipment.price) > 0) {
        return normalizeAmount(shipment.price);
    }
    if (shipment.codAmount !== undefined && shipment.codAmount !== null && Number(shipment.codAmount) > 0) {
        return normalizeAmount(shipment.codAmount);
    }
    if (shipment.remainingBalance !== undefined && shipment.remainingBalance !== null && Number(shipment.remainingBalance) > 0) {
        return normalizeAmount(shipment.remainingBalance);
    }
    return new Decimal(0);
};

const getOrganizationCurrency = async (organizationId, txClient = prisma) => {
    if (!organizationId || organizationId === 'all') return BASE_CURRENCY;
    const org = await txClient.organization.findUnique({
        where: { id: organizationId },
        select: { currency: true }
    });
    return normalizeCurrencyCode(org?.currency);
};

const emptyBuckets = () => AGING_BUCKETS.reduce((acc, bucket) => ({ ...acc, [bucket]: 0 }), {});

const signedAmount = (entryType, amount) => normalizeAmount(amount).times(entryType === 'DEBIT' ? 1 : -1);

const getOrganizationBalance = async (organizationId, currency = null, dateRange = null) => {
    if (organizationId === 'all') {
        const balanceCurrency = normalizeCurrencyCode(currency || BASE_CURRENCY);
        const where = { currency: balanceCurrency, category: { not: 'CARRIER_PAYABLE' } };
        if (dateRange) where.createdAt = dateRange;

        const totals = await prisma.organizationLedger.groupBy({
            by: ['entryType'],
            where,
            _sum: { amount: true }
        });
        const debitTotal = totals.find(row => row.entryType === 'DEBIT')?._sum.amount || 0;
        const creditTotal = totals.find(row => row.entryType === 'CREDIT')?._sum.amount || 0;
        const ledgerBalance = normalizeAmount(debitTotal).minus(creditTotal);

        if (!dateRange && (totals.length === 0 || ledgerBalance.isZero())) {
            const orgsSum = await prisma.organization.aggregate({
                _sum: { balance: true }
            });
            if (orgsSum._sum?.balance && !normalizeAmount(orgsSum._sum.balance).isZero()) {
                return toApiAmount(orgsSum._sum.balance);
            }
        }
        return toApiAmount(ledgerBalance);
    }
    if (!organizationId && organizationId !== null) return 0;
    const balanceCurrency = normalizeCurrencyCode(currency || await getOrganizationCurrency(organizationId));

    const where = {
        organizationId: organizationId || null,
        currency: balanceCurrency,
        category: { not: 'CARRIER_PAYABLE' }
    };
    if (dateRange) where.createdAt = dateRange;

    const totals = await prisma.organizationLedger.groupBy({
        by: ['entryType'],
        where,
        _sum: { amount: true }
    });

    const debitTotal = totals.find(row => row.entryType === 'DEBIT')?._sum.amount || 0;
    const creditTotal = totals.find(row => row.entryType === 'CREDIT')?._sum.amount || 0;
    const ledgerBalance = normalizeAmount(debitTotal).minus(creditTotal);

    if (!dateRange && organizationId && totals.length === 0) {
        const org = await prisma.organization.findUnique({
            where: { id: organizationId },
            select: { balance: true }
        });
        if (org && Number(org.balance || 0) !== 0) {
            return toApiAmount(org.balance);
        }
    }

    return toApiAmount(ledgerBalance);
};

const getOrganizationBalancesByCurrency = async (organizationId, dateRange = null) => {
    const where = organizationId === 'all'
        ? { category: { not: 'CARRIER_PAYABLE' } }
        : { organizationId: organizationId || null, category: { not: 'CARRIER_PAYABLE' } };
    if (dateRange) where.createdAt = dateRange;

    const totals = await prisma.organizationLedger.groupBy({
        by: ['currency', 'entryType'],
        where,
        _sum: { amount: true }
    });

    const result = totals.reduce((acc, row) => {
        const currency = normalizeCurrencyCode(row.currency);
        const current = normalizeAmount(acc[currency] || 0);
        const delta = signedAmount(row.entryType, row._sum.amount || 0);
        acc[currency] = toApiAmount(current.plus(delta));
        return acc;
    }, {});

    if (!dateRange && (Object.keys(result).length === 0 || Object.values(result).every(v => v === 0))) {
        if (organizationId === 'all') {
            const orgs = await prisma.organization.groupBy({
                by: ['currency'],
                _sum: { balance: true }
            });
            orgs.forEach(o => {
                const curr = normalizeCurrencyCode(o.currency);
                result[curr] = toApiAmount(o._sum.balance || 0);
            });
        }
    }
    return result;
};

const createLedgerEntry = async (organizationId, entry, externalTx = null) => {
    const amount = normalizeAmount(entry.amount);
    const ledgerCurrency = normalizeCurrencyCode(
        entry.currency || entry.metadata?.currency || entry.metadata?.billingCurrency || entry.metadata?.declaredCurrency
    );
    const isCarrierPayable = entry.category === 'CARRIER_PAYABLE';
    const transactionAmount = isCarrierPayable
        ? normalizeAmount(amount).times(entry.entryType === 'DEBIT' ? -1 : 1)
        : signedAmount(entry.entryType, amount);

    const execute = async (tx) => {
        let hasCarrierLock = false;
        try {
            // Acquire exclusive row-level lock on parent Organization to serialize concurrent running balance updates (DB-03)
            if (organizationId && typeof tx.$queryRawUnsafe === 'function') {
                try {
                    await tx.$queryRawUnsafe('SELECT id FROM Organization WHERE id = ? FOR UPDATE', organizationId);
                } catch (_) {
                    // Fallback safely if running against a mock client or SQLite/in-memory test stub
                }
            }

            // Advisory locking for platform-level entries (organizationId: null / CARRIER_PAYABLE) (F1)
            if ((!organizationId || isCarrierPayable) && typeof tx.$queryRawUnsafe === 'function') {
                try {
                    await tx.$queryRawUnsafe("SELECT GET_LOCK('carrier_payable_ledger_lock', 10)");
                    hasCarrierLock = true;
                } catch (_) {
                    // Gracefully handled in mock environments
                }
            }

            // Idempotency check: check if record with (sourceRepo, sourceId, category) already exists (F2)
            if (entry.sourceRepo && entry.sourceId && entry.category) {
                const existing = await tx.organizationLedger.findFirst({
                    where: {
                        sourceRepo: entry.sourceRepo,
                        sourceId: entry.sourceId,
                        category: entry.category
                    }
                });
                if (existing && (existing.id || existing.sourceId === entry.sourceId || existing.category === entry.category)) {
                    logger.info(`[financeLedger] Idempotency: entry for ${entry.sourceRepo}:${entry.sourceId} (${entry.category}) already exists. Returning existing.`);
                    return existing;
                }
            }

            const lastEntry = await tx.organizationLedger.findFirst({
                where: {
                    organizationId: organizationId || null,
                    currency: ledgerCurrency,
                    category: isCarrierPayable ? 'CARRIER_PAYABLE' : { not: 'CARRIER_PAYABLE' }
                },
                orderBy: { createdAt: 'desc' }
            });
            const balanceAfter = normalizeAmount(lastEntry?.balanceAfter || 0).plus(transactionAmount);

            if (organizationId && !isCarrierPayable) {
                const org = await tx.organization.findUnique({
                    where: { id: organizationId },
                    select: { currency: true }
                });
                if (normalizeCurrencyCode(org?.currency) === ledgerCurrency) {
                    await tx.organization.update({
                        where: { id: organizationId },
                        data: {
                            balance: {
                                increment: toApiAmount(transactionAmount)
                            }
                        }
                    });
                }
            }

            return await tx.organizationLedger.create({
                data: {
                    organizationId: organizationId || null,
                    amount: toApiAmount(amount),
                    currency: ledgerCurrency,
                    entryType: entry.entryType,
                    category: entry.category,
                    description: entry.description,
                    reference: entry.reference,
                    sourceRepo: entry.sourceRepo,
                    sourceId: entry.sourceId,
                    parentEntryId: entry.parentEntryId,
                    balanceAfter: toApiAmount(balanceAfter),
                    createdBy: entry.createdBy,
                    createdAt: entry.createdAt ? new Date(entry.createdAt) : undefined,
                    metadata: {
                        ...(entry.metadata || {}),
                        currency: ledgerCurrency
                    }
                }
            });
        } finally {
            if (hasCarrierLock && typeof tx.$queryRawUnsafe === 'function') {
                try {
                    await tx.$queryRawUnsafe("SELECT RELEASE_LOCK('carrier_payable_ledger_lock')");
                } catch (_) {
                    // Gracefully handled in mock environments
                }
            }
        }
    };

    return externalTx ? execute(externalTx) : executeTransactionWithRetry(execute);
};

const getAccountCredit = async (organizationId, currency = null) => {
    return getUnappliedCash(organizationId, currency);
};

const getAllocationTotal = async ({ organizationId, shipmentId, paymentId, currency }, txClient = prisma) => {
    const where = { status: 'ACTIVE' };
    if (organizationId !== undefined) where.organizationId = organizationId;
    if (shipmentId) where.shipmentId = shipmentId;
    if (paymentId) where.paymentId = paymentId;
    if (currency) where.currency = normalizeCurrencyCode(currency);

    const summary = await txClient.paymentAllocation.aggregate({
        where,
        _sum: { amount: true }
    });

    return normalizeAmount(summary._sum.amount || 0);
};

const getUnappliedCashByCurrency = async (organizationId, dateRange = null) => {
    const where = organizationId === 'all' ? {} : { organizationId: organizationId || null };
    const paymentsWhere = { ...where };
    const allocationsWhere = { ...where, status: 'ACTIVE' };
    if (dateRange) {
        paymentsWhere.createdAt = dateRange;
        allocationsWhere.createdAt = dateRange;
    }

    const payments = await prisma.payment.findMany({
        where: paymentsWhere,
        select: { id: true, amount: true, currency: true }
    });
    const allocations = await prisma.paymentAllocation.groupBy({
        by: ['paymentId'],
        where: allocationsWhere,
        _sum: { amount: true }
    });

    const allocationMap = allocations.reduce((acc, item) => {
        acc[item.paymentId] = normalizeAmount(item._sum.amount);
        return acc;
    }, {});

    return payments.reduce((acc, payment) => {
        const currency = normalizeCurrencyCode(payment.currency);
        const unapplied = normalizeAmount(payment.amount).minus(allocationMap[payment.id] || 0);
        acc[currency] = toApiAmount(normalizeAmount(acc[currency] || 0).plus(unapplied));
        return acc;
    }, {});
};

const getUnappliedCash = async (organizationId, currency = null, dateRange = null) => {
    const balances = await getUnappliedCashByCurrency(organizationId, dateRange);
    const targetCurrency = normalizeCurrencyCode(currency || await getOrganizationCurrency(organizationId));
    return toApiAmount(balances[targetCurrency] || 0);
};

const getShipmentAccounting = async (shipmentId, txClient = prisma) => {
    const shipment = await txClient.shipment.findUnique({
        where: { id: shipmentId },
        select: {
            id: true,
            trackingNumber: true,
            organizationId: true,
            status: true,
            price: true,
            pricingSnapshot: true,
            currency: true,
            paid: true,
            totalPaid: true,
            remainingBalance: true,
            createdAt: true
        }
    });
    if (!shipment) return null;

    const currency = getShipmentCurrency(shipment);
    const totalCharge = getShipmentChargeAmount(shipment);
    const allocated = await getAllocationTotal({ shipmentId, currency }, txClient);
    const remaining = totalCharge.minus(allocated);
    const daysOutstanding = Math.floor((Date.now() - new Date(shipment.createdAt).getTime()) / (1000 * 60 * 60 * 24));

    let status = 'unpaid';
    if (allocated.gt(0) && remaining.gt(0)) status = 'partial';
    if (remaining.lte(0.001) && totalCharge.gt(0)) status = 'paid';
    if (remaining.gt(0) && daysOutstanding > 30) status = 'overdue';

    return {
        shipment,
        currency,
        totalCharge: toApiAmount(totalCharge),
        totalPaid: toApiAmount(allocated),
        remainingBalance: toApiAmount(remaining),
        status,
        daysOutstanding
    };
};

const getAgingReport = async (organizationId, currency = null, dateRange = null) => {
    const requestedCurrency = currency ? normalizeCurrencyCode(currency) : null;
    const bucketsByCurrency = {};
    const totalsByCurrency = {};
    let unpaidShipmentsCount = 0;

    const baseWhere = organizationId === 'all' ? {} : { organizationId: organizationId || null };
    if (dateRange) baseWhere.createdAt = dateRange;

    const unpaidWhere = {
        ...baseWhere,
        paid: false
    };

    const [unpaidShipments, totalShipmentsCount] = await Promise.all([
        prisma.shipment.findMany({
            where: unpaidWhere,
            select: {
                id: true,
                price: true,
                remainingBalance: true,
                codAmount: true,
                pricingSnapshot: true,
                currency: true,
                createdAt: true,
                allocations: {
                    where: { status: 'ACTIVE' },
                    select: { amount: true, currency: true }
                }
            }
        }),
        prisma.shipment.count({ where: baseWhere })
    ]);

    const now = new Date();
    for (const shipment of unpaidShipments) {
        const shipmentCurrency = getShipmentCurrency(shipment);
        if (requestedCurrency && organizationId !== 'all' && shipmentCurrency !== requestedCurrency) continue;

        const totalCharge = getShipmentChargeAmount(shipment);
        const totalAllocated = shipment.allocations
            .filter(allocation => normalizeCurrencyCode(allocation.currency, shipmentCurrency) === shipmentCurrency)
            .reduce((sum, allocation) => sum.plus(normalizeAmount(allocation.amount)), new Decimal(0));
        const remaining = totalCharge.minus(totalAllocated);

        if (remaining.lte(0.001)) continue;

        unpaidShipmentsCount++;

        if (!bucketsByCurrency[shipmentCurrency]) bucketsByCurrency[shipmentCurrency] = emptyBuckets();
        totalsByCurrency[shipmentCurrency] = toApiAmount(normalizeAmount(totalsByCurrency[shipmentCurrency] || 0).plus(remaining));

        const daysOld = Math.floor((now - new Date(shipment.createdAt)) / (1000 * 60 * 60 * 24));
        const bucket = daysOld <= 30 ? '0-30' : daysOld <= 60 ? '31-60' : daysOld <= 90 ? '61-90' : '90+';
        bucketsByCurrency[shipmentCurrency][bucket] = toApiAmount(normalizeAmount(bucketsByCurrency[shipmentCurrency][bucket]).plus(remaining));
    }

    const defaultCurrency = requestedCurrency || (organizationId === 'all' ? BASE_CURRENCY : normalizeCurrencyCode(await getOrganizationCurrency(organizationId)));
    
    // In 'all' mode, calculate total consolidated unpaid across currencies
    let consolidatedUnpaid = normalizeAmount(totalsByCurrency[defaultCurrency] || 0);
    if (organizationId === 'all') {
        const rates = await currencyRateService.getRates().then(r => r.rates).catch(() => ({}));
        for (const [curr, amt] of Object.entries(totalsByCurrency)) {
            if (curr !== defaultCurrency && Number(amt) > 0) {
                const rateToKwd = rates[curr] || 1;
                consolidatedUnpaid = consolidatedUnpaid.plus(normalizeAmount(amt).times(rateToKwd));
            }
        }
    }

    return {
        totalUnpaid: toApiAmount(consolidatedUnpaid),
        unpaidShipmentsCount,
        totalShipmentsCount,
        buckets: bucketsByCurrency[defaultCurrency] || emptyBuckets(),
        totalUnpaidByCurrency: totalsByCurrency,
        agingBucketsByCurrency: bucketsByCurrency
    };
};

const getOrganizationOverview = async (organizationId, creditLimit = 0, currency = BASE_CURRENCY, options = {}) => {
    const dateRange = options?.dateRange || null;
    const baseCurrency = normalizeCurrencyCode(
        organizationId === 'all' ? (currency || BASE_CURRENCY) : (currency || await getOrganizationCurrency(organizationId))
    );
    const [balance, balancesByCurrency, unappliedCashByCurrency, aging] = await Promise.all([
        getOrganizationBalance(organizationId, baseCurrency, dateRange),
        getOrganizationBalancesByCurrency(organizationId, dateRange),
        getUnappliedCashByCurrency(organizationId, dateRange),
        getAgingReport(organizationId, baseCurrency, dateRange)
    ]);
    const unappliedCash = toApiAmount(
        unappliedCashByCurrency?.[baseCurrency] !== undefined
            ? unappliedCashByCurrency[baseCurrency]
            : Object.values(unappliedCashByCurrency || {}).reduce((sum, v) => sum + normalizeAmount(v), 0)
    );

    const limit = normalizeAmount(creditLimit);
    const bal = normalizeAmount(balance);

    // Compute live operational counts
    let totalOrganizationsCount = 0;
    let totalInvoicesCount = 0;
    let totalInvoicesAmount = 0;
    let unappliedPaymentsCount = 0;

    try {
        const invWhere = organizationId === 'all' ? {} : { organizationId: organizationId || null };
        const payWhere = {
            ...(organizationId === 'all' ? {} : { organizationId: organizationId || null }),
            status: { not: 'APPLIED' }
        };
        if (dateRange) {
            invWhere.createdAt = dateRange;
            payWhere.createdAt = dateRange;
        }

        const [orgsCount, invAggregate, payCount] = await Promise.all([
            prisma.organization.count(),
            prisma.invoice.aggregate({
                where: invWhere,
                _count: { id: true },
                _sum: { total: true }
            }),
            prisma.payment.count({ where: payWhere })
        ]);

        totalOrganizationsCount = orgsCount;
        totalInvoicesCount = invAggregate._count.id || 0;
        totalInvoicesAmount = toApiAmount(invAggregate._sum.total || 0);
        unappliedPaymentsCount = payCount;
    } catch (cntErr) {
        logger.warn(`Failed to query overview counts: ${cntErr.message}`);
    }

    // Compute actual shipping volume & spending distribution by carrier
    let spendingDistribution = [];
    try {
        const shipmentsWhere = {
            status: { notIn: ['draft', 'cancelled'] }
        };
        if (organizationId && organizationId !== 'none' && organizationId !== 'all') {
            shipmentsWhere.organizationId = organizationId;
        } else if (organizationId === 'none') {
            shipmentsWhere.organizationId = null;
        }
        if (dateRange) {
            shipmentsWhere.createdAt = dateRange;
        }

        const orgShipments = await prisma.shipment.findMany({
            where: shipmentsWhere,
            select: {
                carrierCode: true,
                price: true,
                pricingSnapshot: true
            },
            take: 1000
        });

        if (orgShipments.length > 0) {
            const carrierLabels = {
                'ARAMEX': 'Aramex Express',
                'SMSA': 'SMSA Express',
                'DHL': 'DHL Express',
                'DGR': 'DHL Express (DGR)',
                'FEDEX': 'FedEx International',
                'INTERNAL': 'Target Local Fleet',
                'MANUAL': 'Direct Courier'
            };
            const colors = ['#0050d4', '#0284c7', '#7c3aed', '#059669', '#f59e0b', '#9ca3af'];
            const carrierStats = {};
            let totalSpend = new Decimal(0);

            orgShipments.forEach(s => {
                const carrier = (s.carrierCode || 'OTHER').toUpperCase();
                const amt = normalizeAmount(s.pricingSnapshot?.totalPrice ?? s.price ?? s.pricingSnapshot?.customerRate ?? 0);
                if (!carrierStats[carrier]) {
                    carrierStats[carrier] = { amount: new Decimal(0), count: 0 };
                }
                carrierStats[carrier].amount = carrierStats[carrier].amount.plus(amt);
                carrierStats[carrier].count += 1;
                totalSpend = totalSpend.plus(amt);
            });

            const useSpend = totalSpend.gt(0);
            const entries = Object.entries(carrierStats).sort((a, b) => {
                return useSpend
                    ? (b[1].amount.minus(a[1].amount)).toNumber()
                    : (b[1].count - a[1].count);
            });
            const totalBase = useSpend ? totalSpend : new Decimal(orgShipments.length);

            spendingDistribution = entries.map(([carrier, stat], idx) => {
                const val = useSpend ? stat.amount : new Decimal(stat.count);
                const pct = Math.round(val.dividedBy(totalBase).times(100).toNumber());
                return {
                    name: carrierLabels[carrier] || carrier,
                    amount: Math.round(stat.amount.toNumber()),
                    count: stat.count,
                    percent: pct,
                    color: colors[idx % colors.length]
                };
            });
        }
    } catch (distErr) {
        logger.warn(`Failed to aggregate spending distribution: ${distErr.message}`);
    }

    return {
        currency: baseCurrency,
        balance,
        balancesByCurrency: { ...balancesByCurrency, [baseCurrency]: balancesByCurrency[baseCurrency] ?? balance },
        creditLimit: toApiAmount(limit),
        availableCredit: toApiAmount(limit.minus(Decimal.max(0, bal)).plus(normalizeAmount(unappliedCash))),
        unappliedCash,
        unappliedCashByCurrency: { ...unappliedCashByCurrency, [baseCurrency]: unappliedCashByCurrency[baseCurrency] ?? unappliedCash },
        totalUnpaid: aging.totalUnpaid,
        totalUnpaidByCurrency: aging.totalUnpaidByCurrency,
        unpaidShipmentsCount: aging.unpaidShipmentsCount,
        totalShipmentsCount: aging.totalShipmentsCount,
        totalOrganizationsCount,
        totalInvoicesCount,
        totalInvoicesAmount,
        unappliedPaymentsCount,
        agingBuckets: aging.buckets,
        agingBucketsByCurrency: aging.agingBucketsByCurrency,
        spendingDistribution
    };
};

const getRevenueSnapshot = async ({ startDate, endDate, orgId }) => {
    const where = { sourceRepo: 'Shipment' };
    if (orgId) where.organizationId = orgId;
    if (startDate || endDate) {
        where.createdAt = {};
        if (startDate) where.createdAt.gte = new Date(startDate);
        if (endDate) where.createdAt.lte = new Date(endDate);
    }

    const ledgerEntries = await prisma.organizationLedger.findMany({
        where,
        select: {
            organizationId: true,
            entryType: true,
            amount: true,
            currency: true,
            createdAt: true
        }
    });

    const snapshotMap = {};
    ledgerEntries.forEach(entry => {
        const date = new Date(entry.createdAt);
        const currency = normalizeCurrencyCode(entry.currency);
        const key = `${date.getFullYear()}-${date.getMonth() + 1}-${entry.organizationId || 'solo'}-${currency}`;

        if (!snapshotMap[key]) {
            snapshotMap[key] = {
                _id: { year: date.getFullYear(), month: date.getMonth() + 1, organization: entry.organizationId, currency },
                totalRevenue: new Decimal(0),
                shipmentCount: 0
            };
        }

        const amount = normalizeAmount(entry.amount);
        if (entry.entryType === 'DEBIT') {
            snapshotMap[key].totalRevenue = snapshotMap[key].totalRevenue.plus(amount);
            snapshotMap[key].shipmentCount++;
        } else {
            snapshotMap[key].totalRevenue = snapshotMap[key].totalRevenue.minus(amount);
        }
    });

    return Object.values(snapshotMap).map(s => ({
        ...s,
        totalRevenue: toApiAmount(s.totalRevenue)
    })).sort((a, b) => (b._id.year - a._id.year) || (b._id.month - a._id.month));
};

const updatePaymentStatus = async (paymentId, txClient = prisma) => {
    const payment = await txClient.payment.findUnique({
        where: { id: paymentId },
        select: { id: true, amount: true, currency: true }
    });
    if (!payment) return null;

    const allocated = await getAllocationTotal({ paymentId, currency: payment.currency }, txClient);
    const remaining = normalizeAmount(payment.amount).minus(allocated);

    let status = 'UNAPPLIED';
    if (remaining.lte(0.001)) status = 'APPLIED';
    else if (allocated.gt(0)) status = 'PARTIALLY_APPLIED';

    return await txClient.payment.update({
        where: { id: paymentId },
        data: { status }
    });
};

const syncInvoicesForShipment = async (shipmentId, txClient = prisma) => {
    if (!shipmentId || typeof txClient.invoiceLine?.findMany !== 'function') return;
    const activeLines = await txClient.invoiceLine.findMany({
        where: {
            shipmentId,
            isActive: true,
            invoice: { status: { not: 'void' } }
        },
        select: { invoiceId: true }
    });
    if (!activeLines || activeLines.length === 0) return;

    const financeInvoiceService = require('./financeInvoice.service');
    const uniqueInvoiceIds = [...new Set(activeLines.map(l => l.invoiceId).filter(Boolean))];
    for (const invoiceId of uniqueInvoiceIds) {
        await financeInvoiceService.syncInvoiceBalances(invoiceId, txClient);
    }
};

const updateShipmentPaidStatus = async (shipmentId, txClient = prisma) => {
    const accounting = await getShipmentAccounting(shipmentId, txClient);
    if (!accounting) return;

    return await txClient.shipment.update({
        where: { id: shipmentId },
        data: {
            paid: accounting.remainingBalance <= 0.001,
            totalPaid: accounting.totalPaid,
            remainingBalance: accounting.remainingBalance
        }
    });
};

const assertAllocationCurrencies = async ({ tx, organizationId, paymentId, shipmentId, allocAmount }) => {
    // Acquire row-level locks on Payment and Shipment in MySQL
    if (typeof tx.$queryRawUnsafe === 'function') {
        try {
            await tx.$queryRawUnsafe('SELECT id FROM `Payment` WHERE id = ? FOR UPDATE', paymentId);
            await tx.$queryRawUnsafe('SELECT id FROM `Shipment` WHERE id = ? FOR UPDATE', shipmentId);
        } catch (rawErr) {
            // In unit test environments where mocks may not support raw queries, log debug and proceed
            logger.debug(`[financeLedger] Pessimistic lock query: ${rawErr.message}`);
        }
    }

    const [payment, shipment] = await Promise.all([
        tx.payment.findUnique({
            where: { id: paymentId },
            select: { id: true, organizationId: true, amount: true, currency: true, reference: true }
        }),
        tx.shipment.findUnique({
            where: { id: shipmentId },
            select: { id: true, organizationId: true, trackingNumber: true, currency: true, price: true, pricingSnapshot: true, createdAt: true }
        })
    ]);

    if (!payment) throw makeClientError('Payment not found', 404);
    if (!shipment) throw makeClientError('Shipment not found', 404);
    if (payment.organizationId && organizationId && payment.organizationId !== organizationId) {
        throw makeClientError('Payment and shipment must belong to the same organization', 403);
    }
    if (shipment.organizationId && organizationId && shipment.organizationId !== organizationId) {
        throw makeClientError('Payment and shipment must belong to the same organization', 403);
    }
    if (payment.organizationId && shipment.organizationId && payment.organizationId !== shipment.organizationId) {
        throw makeClientError('Payment and shipment must belong to the same organization', 403);
    }

    const paymentCurrency = normalizeCurrencyCode(payment.currency);
    const shipmentCurrency = getShipmentCurrency(shipment);
    if (paymentCurrency !== shipmentCurrency) {
        throw makeClientError(
            `Currency mismatch: ${paymentCurrency} payment cannot be allocated to ${shipmentCurrency} shipment. Post or select a ${shipmentCurrency} payment instead.`,
            400,
            'CURRENCY_MISMATCH'
        );
    }

    const paymentAllocated = await getAllocationTotal({ paymentId, currency: paymentCurrency }, tx);
    const paymentRemaining = normalizeAmount(payment.amount).minus(paymentAllocated);
    if (allocAmount.gt(paymentRemaining.plus(0.001))) {
        throw makeClientError(`Insufficient unapplied ${paymentCurrency} balance on this payment`, 400, 'INSUFFICIENT_PAYMENT_BALANCE');
    }

    const shipmentAccounting = await getShipmentAccounting(shipmentId, tx);
    if (!shipmentAccounting || allocAmount.gt(normalizeAmount(shipmentAccounting.remainingBalance).plus(0.001))) {
        throw makeClientError(`Allocation exceeds the remaining ${shipmentCurrency} shipment balance`, 400, 'ALLOCATION_EXCEEDS_SHIPMENT_BALANCE');
    }

    return { payment, shipment, currency: paymentCurrency };
};

const adjustUnappliedOrganizationBalance = async ({ tx, organizationId, currency, amount, direction }) => {
    if (!organizationId) return;
    const org = await tx.organization.findUnique({
        where: { id: organizationId },
        select: { currency: true }
    });
    if (normalizeCurrencyCode(org?.currency) !== normalizeCurrencyCode(currency)) return;

    await tx.organization.update({
        where: { id: organizationId },
        data: {
            unappliedBalance: {
                [direction]: toApiAmount(amount)
            }
        }
    });
};

const allocatePayment = async ({ organizationId, paymentId, shipmentId, amount, createdBy, isFifo = false, invoiceId = null, adjustUnapplied = true }, externalTx = null) => {
    const allocAmount = normalizeAmount(amount);

    const execute = async (tx) => {
        const { payment, shipment, currency } = await assertAllocationCurrencies({
            tx,
            organizationId,
            paymentId,
            shipmentId,
            allocAmount
        });

        let resolvedInvoiceId = invoiceId;
        if (!resolvedInvoiceId && typeof tx.invoiceLine?.findFirst === 'function') {
            const activeLine = await tx.invoiceLine.findFirst({
                where: {
                    shipmentId,
                    isActive: true,
                    invoice: { status: { not: 'void' } }
                },
                select: { invoiceId: true }
            });
            if (activeLine?.invoiceId) resolvedInvoiceId = activeLine.invoiceId;
        }

        const allocation = await tx.paymentAllocation.create({
            data: {
                organizationId: organizationId || null,
                paymentId,
                shipmentId,
                ...(resolvedInvoiceId ? { invoiceId: resolvedInvoiceId } : {}),
                amount: toApiAmount(allocAmount),
                currency,
                createdBy,
                isFifo,
                status: 'ACTIVE'
            }
        });

        const user = createdBy
            ? await tx.user.findUnique({ where: { id: createdBy }, select: { name: true } })
            : null;

        await createLedgerEntry(
            organizationId || null,
            {
                sourceRepo: 'PaymentAllocation',
                sourceId: `${paymentId}:${shipmentId}`,
                amount: 0,
                currency,
                entryType: 'CREDIT',
                category: 'ALLOCATION',
                description: `${isFifo ? '[FIFO] ' : ''}Allocation: ${payment.reference || 'Payment'} applied to ${shipment.trackingNumber || 'Shipment'} by ${user?.name || 'System'}`,
                createdBy,
                metadata: { currency, shipmentId }
            },
            tx
        );

        if (adjustUnapplied) {
            await adjustUnappliedOrganizationBalance({
                tx,
                organizationId,
                currency,
                amount: allocAmount,
                direction: 'decrement'
            });
        }

        return allocation;
    };

    const runPostAction = async (allocation, txClient) => {
        await updatePaymentStatus(paymentId, txClient);
        await updateShipmentPaidStatus(shipmentId, txClient);
        await syncInvoicesForShipment(shipmentId, txClient);
        return allocation;
    };

    if (externalTx) {
        const allocation = await execute(externalTx);
        return await runPostAction(allocation, externalTx);
    }

    const allocation = await executeTransactionWithRetry(execute);
    return await runPostAction(allocation, prisma);
};

const reverseAllocation = async ({ allocationId, reversedBy, reason }, externalTx = null) => {
    let originalAllocation = null;

    const execute = async (tx) => {
        const allocation = await tx.paymentAllocation.findUnique({ where: { id: allocationId } });
        if (!allocation) return null;
        originalAllocation = allocation;

        const updatedAlloc = await tx.paymentAllocation.update({
            where: { id: allocationId },
            data: {
                status: 'REVERSED',
                reversedAt: new Date(),
                reversalReason: reason || 'Reversal requested',
                reversedBy
            }
        });

        await adjustUnappliedOrganizationBalance({
            tx,
            organizationId: allocation.organizationId,
            currency: allocation.currency,
            amount: normalizeAmount(allocation.amount),
            direction: 'increment'
        });

        return updatedAlloc;
    };

    const txClient = externalTx || prisma;
    const updated = externalTx ? await execute(externalTx) : await executeTransactionWithRetry(execute);
    if (updated && originalAllocation) {
        await updatePaymentStatus(originalAllocation.paymentId, txClient);
        await updateShipmentPaidStatus(originalAllocation.shipmentId, txClient);
        await syncInvoicesForShipment(originalAllocation.shipmentId, txClient);
    }
    return updated;
};

const reverseLedgerEntry = async (entryId, reversedBy, reason) => {
    const originalEntry = await prisma.organizationLedger.findUnique({ where: { id: entryId } });
    if (!originalEntry) throw makeClientError('Original ledger entry not found', 404);

    const amount = normalizeAmount(originalEntry.amount);
    const entryType = originalEntry.entryType === 'DEBIT' ? 'CREDIT' : 'DEBIT';
    const currency = normalizeCurrencyCode(originalEntry.currency || originalEntry.metadata?.currency);
    const description = `REVERSAL: ${originalEntry.description} (Reason: ${reason || 'Manual reversal'})`;

    const reversalEntry = await createLedgerEntry(originalEntry.organizationId, {
        sourceRepo: 'Reversal',
        sourceId: originalEntry.sourceId,
        parentEntryId: originalEntry.id,
        amount: toApiAmount(amount),
        currency,
        entryType,
        category: 'REVERSAL',
        description,
        reference: originalEntry.reference,
        createdBy: reversedBy,
        metadata: { currency }
    });

    if (originalEntry.category === 'PAYMENT' && originalEntry.organizationId) {
        const unappliedMultiplier = entryType === 'DEBIT' ? -1 : 1;
        await adjustUnappliedOrganizationBalance({
            tx: prisma,
            organizationId: originalEntry.organizationId,
            currency,
            amount: amount.times(unappliedMultiplier),
            direction: 'increment'
        });
    }

    return reversalEntry;
};

const allocatePaymentsFifo = async ({ organizationId, createdBy }, externalTx = null) => {
    const execute = async (tx) => {
        // Row lock parent Organization if specified
        if (organizationId && typeof tx.$queryRawUnsafe === 'function') {
            try {
                await tx.$queryRawUnsafe('SELECT id FROM Organization WHERE id = ? FOR UPDATE', organizationId);
            } catch (_) {}
        }

        const payments = await tx.payment.findMany({
            where: {
                organizationId: organizationId || null,
                status: { in: ['UNAPPLIED', 'PARTIALLY_APPLIED'] }
            },
            orderBy: { postedAt: 'asc' }
        });

        const shipments = await tx.shipment.findMany({
            where: {
                organizationId: organizationId || null,
                paid: false,
                status: { not: 'draft' }
            },
            orderBy: { createdAt: 'asc' }
        });

        // Row locks on Payment and Shipment records to prevent concurrent races (F5)
        if (typeof tx.$queryRawUnsafe === 'function') {
            for (const p of payments) {
                try {
                    await tx.$queryRawUnsafe('SELECT id FROM `Payment` WHERE id = ? FOR UPDATE', p.id);
                } catch (_) {}
            }
            for (const s of shipments) {
                try {
                    await tx.$queryRawUnsafe('SELECT id FROM `Shipment` WHERE id = ? FOR UPDATE', s.id);
                } catch (_) {}
            }
        }

        const results = [];
        for (const payment of payments) {
            const paymentCurrency = normalizeCurrencyCode(payment.currency);
            const allocatedAmount = await getAllocationTotal({ paymentId: payment.id, currency: paymentCurrency }, tx);
            let remainingInPayment = normalizeAmount(payment.amount).minus(allocatedAmount);

            if (remainingInPayment.lte(0.001)) continue;

            for (const shipment of shipments) {
                if (remainingInPayment.lte(0.001)) break;
                if (getShipmentCurrency(shipment) !== paymentCurrency) continue;

                const shipmentAccounting = await getShipmentAccounting(shipment.id, tx);
                if (!shipmentAccounting || shipmentAccounting.remainingBalance <= 0.001) continue;

                const amountToApply = Decimal.min(remainingInPayment, new Decimal(shipmentAccounting.remainingBalance));

                const allocation = await allocatePayment({
                    organizationId,
                    paymentId: payment.id,
                    shipmentId: shipment.id,
                    amount: amountToApply,
                    createdBy,
                    isFifo: true
                }, tx);

                results.push(allocation);
                remainingInPayment = remainingInPayment.minus(amountToApply);
            }
        }

        return results;
    };

    return externalTx ? execute(externalTx) : executeTransactionWithRetry(execute);
};

/**
 * Records a Carrier Accounts Payable (liability & COGS) entry in the financial ledger.
 */
const recordCarrierPayable = async ({ organizationId, shipmentId, carrierCode, costPrice, currency, trackingNumber, createdBy }, externalTx = null) => {
    const cost = normalizeAmount(costPrice);
    if (cost.lte(0)) return null;

    const client = externalTx || prisma;
    if (typeof client.organizationLedger?.findFirst === 'function') {
        const existing = await client.organizationLedger.findFirst({
            where: {
                sourceRepo: 'Shipment',
                sourceId: shipmentId,
                category: 'CARRIER_PAYABLE'
            }
        });
        if (existing && (existing.id || existing.sourceId === shipmentId || existing.category === 'CARRIER_PAYABLE')) {
            logger.info(`[financeLedger] Idempotency: CARRIER_PAYABLE entry for Shipment:${shipmentId} already exists. Returning existing.`);
            return existing;
        }
    }

    const payableCurrency = normalizeCurrencyCode(currency);
    return await createLedgerEntry(
        organizationId || null,
        {
            sourceRepo: 'Shipment',
            sourceId: shipmentId,
            amount: toApiAmount(cost),
            currency: payableCurrency,
            entryType: 'CREDIT',
            category: 'CARRIER_PAYABLE',
            description: `Carrier wholesale liability (${carrierCode}) for ${trackingNumber}`,
            reference: trackingNumber,
            createdBy,
            metadata: {
                carrierCode,
                costPrice: toApiAmount(cost),
                currency: payableCurrency,
                accountType: 'LIABILITY_AP'
            }
        },
        externalTx
    );
};

const resolvePeriodDateRange = (period) => {
    if (!period || period === 'all') return null;
    const now = new Date();
    switch (period) {
        case 'today': {
            const gte = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
            const lte = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
            return { gte, lte };
        }
        case '7days': {
            const gte = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
            return { gte };
        }
        case '30days': {
            const gte = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
            return { gte };
        }
        case 'this_month': {
            const gte = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
            return { gte };
        }
        case 'this_year': {
            const gte = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
            return { gte };
        }
        default:
            return null;
    }
};

/**
 * Generates an itemized shipment profitability report with 3-way carrier cost layers and variance.
 */
const getProfitabilityReport = async ({
    organizationId,
    startDate,
    endDate,
    period,
    search,
    carrierCode,
    costStatus,
    page = 1,
    limit = 50
}) => {
    const where = {
        status: { not: 'draft' }
    };

    if (organizationId && organizationId !== 'none') {
        where.organizationId = organizationId;
    }
    if (carrierCode) {
        where.carrierCode = carrierCode;
    }
    if (costStatus && costStatus !== 'all') {
        where.costStatus = costStatus;
    }
    if (startDate || endDate) {
        where.createdAt = {};
        if (startDate) where.createdAt.gte = new Date(startDate);
        if (endDate) where.createdAt.lte = new Date(endDate);
    } else if (period) {
        const range = resolvePeriodDateRange(period);
        if (range) {
            where.createdAt = range;
        }
    }
    if (search && String(search).trim()) {
        const q = String(search).trim();
        where.OR = [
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
            { documents: { path: '$.customsInvoice.invoiceNum', string_contains: q } },
            {
                invoiceLines: {
                    some: {
                        isActive: true,
                        invoice: { invoiceNumber: { contains: q } }
                    }
                }
            },
            { organization: { name: { contains: q } } },
            { user: { name: { contains: q } } }
        ];
    }

    const parsedPage = Math.max(parseInt(page, 10) || 1, 1);
    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const skip = (parsedPage - 1) * parsedLimit;

    const [shipments, totalCount] = await Promise.all([
        prisma.shipment.findMany({
            where,
            select: {
                id: true,
                trackingNumber: true,
                carrierCode: true,
                serviceCode: true,
                status: true,
                price: true,
                costPrice: true,
                rateCardCost: true,
                carrierQuotedCost: true,
                carrierBilledCost: true,
                costStatus: true,
                markupAmount: true,
                currency: true,
                pricingSnapshot: true,
                phenixSourceKey: true,
                documents: true,
                invoiceLines: {
                    where: {
                        isActive: true,
                        invoice: { status: { not: 'void' } }
                    },
                    select: {
                        invoice: { select: { invoiceNumber: true } }
                    },
                    take: 1
                },
                paid: true,
                totalPaid: true,
                remainingBalance: true,
                organization: {
                    select: { id: true, name: true }
                },
                user: {
                    select: { id: true, name: true, email: true }
                },
                createdAt: true
            },
            orderBy: { createdAt: 'desc' },
            skip,
            take: parsedLimit
        }),
        prisma.shipment.count({ where })
    ]);

    let totalRevenue = new Decimal(0);
    let totalCost = new Decimal(0);
    let totalProfit = new Decimal(0);
    let netCostVariance = new Decimal(0);
    let unestimatedCount = 0;
    let reconciledCount = 0;

    const rows = shipments.map(s => {
        const rev = normalizeAmount(s.pricingSnapshot?.totalPrice ?? s.price ?? 0);
        const snap = s.pricingSnapshot || {};
        const pricingMode = snap.pricingMode || null;
        const markupBasis = snap.markupBasis || pricingMode || null;
        const rateCardId = snap.rateCardId || null;

        const rateCardCost = s.rateCardCost != null
            ? toApiAmount(s.rateCardCost)
            : (snap.rateCardCost != null ? toApiAmount(snap.rateCardCost) : null);
        const carrierQuotedCost = s.carrierQuotedCost != null
            ? toApiAmount(s.carrierQuotedCost)
            : (snap.carrierQuotedCost != null ? toApiAmount(snap.carrierQuotedCost) : null);
        const carrierBilledCost = s.carrierBilledCost != null
            ? toApiAmount(s.carrierBilledCost)
            : null;

        const isLegacySellingPriceConflated = pricingMode === 'SELLING_PRICE'
            && rateCardCost == null
            && carrierQuotedCost == null
            && carrierBilledCost == null
            && s.costPrice != null
            && toApiAmount(s.costPrice) === toApiAmount(rev);

        const legacyCost = (s.costStatus === 'UNESTIMATED' || isLegacySellingPriceConflated)
            ? null
            : (s.costPrice != null
                ? toApiAmount(s.costPrice)
                : (snap.carrierRate != null && pricingMode !== 'SELLING_PRICE' ? toApiAmount(snap.carrierRate) : null));

        const effectiveCostVal = carrierBilledCost ?? carrierQuotedCost ?? rateCardCost ?? legacyCost;
        const effectiveCostDec = effectiveCostVal != null ? normalizeAmount(effectiveCostVal) : null;

        const derivedCostStatus = s.costStatus || (
            carrierBilledCost != null
                ? 'RECONCILED'
                : (carrierQuotedCost != null
                    ? 'QUOTED'
                    : (rateCardCost != null
                        ? 'ESTIMATED_TARIFF'
                        : (effectiveCostVal != null ? 'QUOTED' : 'UNESTIMATED')))
        );

        if (derivedCostStatus === 'UNESTIMATED') unestimatedCount++;
        if (derivedCostStatus === 'RECONCILED') reconciledCount++;

        const quoteVariance = (carrierQuotedCost != null && rateCardCost != null)
            ? Number((carrierQuotedCost - rateCardCost).toFixed(3))
            : null;
        const accruedRef = carrierQuotedCost ?? rateCardCost;
        const billingVariance = (carrierBilledCost != null && accruedRef != null)
            ? Number((carrierBilledCost - accruedRef).toFixed(3))
            : null;
        const tariffVariance = (carrierBilledCost != null && rateCardCost != null)
            ? Number((carrierBilledCost - rateCardCost).toFixed(3))
            : null;

        const grossMarginDec = effectiveCostDec != null ? rev.minus(effectiveCostDec) : null;
        const marginPct = (grossMarginDec != null && rev.gt(0))
            ? Number(grossMarginDec.dividedBy(rev).times(100).toFixed(1))
            : null;

        totalRevenue = totalRevenue.plus(rev);
        if (effectiveCostDec != null) {
            totalCost = totalCost.plus(effectiveCostDec);
        }
        if (grossMarginDec != null) {
            totalProfit = totalProfit.plus(grossMarginDec);
        }
        const rowVariance = billingVariance ?? quoteVariance ?? 0;
        netCostVariance = netCostVariance.plus(rowVariance);

        const sellingPrice = toApiAmount(rev);
        const effectiveCost = effectiveCostDec != null ? toApiAmount(effectiveCostDec) : null;
        const grossMargin = grossMarginDec != null ? toApiAmount(grossMarginDec) : null;
        const activeInvoiceNumber = s.invoiceLines?.[0]?.invoice?.invoiceNumber || null;
        const docs = s.documents && typeof s.documents === 'object' ? s.documents : {};
        const docInvoiceNumber = docs.invoiceNumber
            || docs.phenixReceiptNo
            || docs.phenixBillId
            || docs.customsInvoice?.invoiceNumber
            || docs.customsInvoice?.invoiceNum
            || docs.commercialInvoiceNumber
            || docs.customsInvoiceNumber
            || null;

        return {
            id: s.id,
            trackingNumber: s.trackingNumber,
            invoiceNumber: activeInvoiceNumber || docInvoiceNumber || null,
            carrierCode: s.carrierCode,
            serviceCode: s.serviceCode,
            status: s.status,
            customerName: s.organization?.name || s.user?.name || 'Individual',
            createdAt: s.createdAt,
            currency: normalizeCurrencyCode(s.currency || snap.currency),
            pricingMode,
            markupBasis,
            rateCardId,
            costStatus: derivedCostStatus,
            sellingPrice,
            rateCardCost,
            carrierQuotedCost,
            carrierBilledCost,
            effectiveCost,
            quoteVariance,
            billingVariance,
            tariffVariance,
            grossMargin,
            marginPct,
            // Legacy aliases preserved for backward compatibility
            revenue: sellingPrice,
            cost: effectiveCost ?? 0,
            profit: grossMargin ?? sellingPrice,
            marginPercent: marginPct ?? (rev.gt(0) && effectiveCost == null ? 100 : 0),
            paid: s.paid,
            totalPaid: toApiAmount(s.totalPaid || 0),
            remainingBalance: toApiAmount(s.remainingBalance ?? rev)
        };
    });

    const overallMargin = totalRevenue.gt(0)
        ? totalProfit.dividedBy(totalRevenue).times(100)
        : new Decimal(0);

    return {
        items: rows,
        summary: {
            totalShipments: totalCount,
            totalRevenue: toApiAmount(totalRevenue),
            totalCost: toApiAmount(totalCost),
            totalEffectiveCost: toApiAmount(totalCost),
            totalProfit: toApiAmount(totalProfit),
            totalGrossMargin: toApiAmount(totalProfit),
            overallMarginPercent: Number(overallMargin.toFixed(1)),
            unestimatedCount,
            reconciledCount,
            netCostVariance: toApiAmount(netCostVariance)
        },
        pagination: {
            total: totalCount,
            page: parsedPage,
            limit: parsedLimit,
            pages: Math.ceil(totalCount / parsedLimit)
        }
    };
};

/**
 * Retrieves COD Cash-Clearing balance & collected shipments for drivers.
 */
const getDriverCashClearing = async ({ driverId, organizationId } = {}) => {
    const driverVaultService = require('./driverVault.service');
    return driverVaultService.getDriverVaultSummary({ driverId, organizationId });
};

/**
 * Posts a driver COD cash remittance to the hub vault via driverVaultService (GL 1020 -> 1030).
 */
const remitDriverCodCash = async ({ driverId, amount, currency, shipmentIds = [], receivedBy, verifiedBy, batchId, notes }) => {
    const driverVaultService = require('./driverVault.service');
    const actorId = receivedBy || verifiedBy || null;
    if (batchId) {
        return driverVaultService.verifyHandoverBatch({
            batchId,
            driverId,
            verifiedCashAmount: amount,
            resolutionType: 'EXACT',
            notes,
            verifiedById: actorId
        });
    }
    const batch = await driverVaultService.requestHandoverBatch({
        driverId,
        declaredCashAmount: amount,
        shipmentIds,
        notes,
        requestedById: actorId
    });
    return driverVaultService.verifyHandoverBatch({
        batchId: batch.id,
        driverId,
        verifiedCashAmount: amount,
        resolutionType: 'EXACT',
        notes,
        verifiedById: actorId
    });
};

/**
 * Step 1 of Two-Step COD Remittance: Delegates to driverVaultService.requestHandoverBatch.
 */
const requestDriverCodRemittance = async ({ driverId, amount, currency, shipmentIds = [], requestedBy, bagReference, notes, deliveryRunId = null, knetSlipTotal = 0, knetSlipCount = 0 }) => {
    if (typeof prisma.codHandoverBatch?.create === 'function') {
        const driverVaultService = require('./driverVault.service');
        const batch = await driverVaultService.requestHandoverBatch({
            driverId,
            declaredCashAmount: amount,
            shipmentIds,
            deliveryRunId,
            bagReference,
            notes,
            requestedById: requestedBy,
            knetSlipTotal,
            knetSlipCount
        });
        return {
            ...batch,
            success: true,
            status: batch.status || 'PENDING_CASHIER',
            amount: Number(batch.declaredCashAmount ?? amount),
            bagReference: batch.batchNumber
        };
    }

    const remitAmount = normalizeAmount(amount);
    const remitCurrency = normalizeCurrencyCode(currency);

    const driver = await prisma.user.findUnique({
        where: { id: driverId },
        select: { id: true, name: true, organizationId: true }
    });
    if (!driver) throw makeClientError('Driver not found', 404);

    return await prisma.$transaction(async (tx) => {
        if (shipmentIds.length > 0) {
            await tx.shipment.updateMany({
                where: {
                    id: { in: shipmentIds },
                    assignedDriverId: driverId
                },
                data: {
                    codStatus: 'PENDING_REMITTANCE'
                }
            });
        }

        const requestId = `COD-REQ-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

        return {
            success: true,
            status: 'PENDING_VERIFICATION',
            requestId,
            driverId,
            driverName: driver.name,
            amount: toApiAmount(remitAmount),
            currency: remitCurrency,
            shipmentIds,
            bagReference: bagReference || `BAG-${Date.now().toString().slice(-6)}`,
            notes: notes || 'Cash handover submitted awaiting cashier verification',
            requestedBy,
            requestedAt: new Date().toISOString()
        };
    });
};

/**
 * Step 2 of Two-Step COD Remittance: Delegates to driverVaultService.verifyHandoverBatch.
 */
const confirmDriverCodRemittance = async ({ batchId = null, driverId, amount, currency, shipmentIds = [], verifiedBy, bagReference, notes, verifiedAmount, resolutionType = null }) => {
    if (typeof prisma.codHandoverBatch?.findUnique === 'function') {
        const driverVaultService = require('./driverVault.service');
        let targetBatchId = batchId;
        if (!targetBatchId) {
            const pendingBatch = await prisma.codHandoverBatch.findFirst({
                where: {
                    driverId,
                    status: 'PENDING_CASHIER',
                    ...(bagReference ? { batchNumber: bagReference } : {})
                },
                orderBy: { requestedAt: 'desc' },
                select: { id: true }
            });
            if (pendingBatch) {
                targetBatchId = pendingBatch.id;
            } else {
                const created = await driverVaultService.requestHandoverBatch({
                    driverId,
                    declaredCashAmount: verifiedAmount !== undefined ? verifiedAmount : amount,
                    shipmentIds,
                    bagReference,
                    notes,
                    requestedById: verifiedBy
                });
                targetBatchId = created.id;
            }
        }
        const result = await driverVaultService.verifyHandoverBatch({
            batchId: targetBatchId,
            driverId,
            verifiedCashAmount: verifiedAmount !== undefined ? verifiedAmount : amount,
            resolutionType,
            notes,
            verifiedById: verifiedBy
        });
        return {
            ...result,
            success: true,
            status: result.batch?.status || 'VERIFIED',
            verifiedAmount: Number(result.batch?.verifiedCashAmount ?? (verifiedAmount !== undefined ? verifiedAmount : amount))
        };
    }

    const finalAmount = verifiedAmount !== undefined ? normalizeAmount(verifiedAmount) : normalizeAmount(amount);
    const remitCurrency = normalizeCurrencyCode(currency);

    const driver = await prisma.user.findUnique({
        where: { id: driverId },
        select: { id: true, name: true, organizationId: true }
    });
    if (!driver) throw makeClientError('Driver not found', 404);

    return await prisma.$transaction(async (tx) => {
        let remittedShipments = [];
        if (shipmentIds.length > 0) {
            if (typeof tx.shipment?.findMany === 'function') {
                remittedShipments = await tx.shipment.findMany({
                    where: {
                        id: { in: shipmentIds },
                        assignedDriverId: driverId
                    },
                    select: {
                        id: true,
                        trackingNumber: true,
                        organizationId: true,
                        codAmount: true,
                        codCurrency: true
                    }
                });
            }

            await tx.shipment.updateMany({
                where: {
                    id: { in: shipmentIds },
                    assignedDriverId: driverId
                },
                data: {
                    codStatus: 'REMITTED'
                }
            });
        }

        const remitRef = `REMIT-${driver.id.slice(0, 6).toUpperCase()}-${Date.now()}`;

        const ledgerEntry = await createLedgerEntry(
            driver.organizationId || null,
            {
                amount: toApiAmount(finalAmount),
                currency: remitCurrency,
                entryType: 'CREDIT',
                category: 'COD_REMITTANCE',
                description: `COD Cash Remittance Verified from Driver ${driver.name}: ${toApiAmount(finalAmount)} ${remitCurrency} (Bag: ${bagReference || 'N/A'})`,
                reference: remitRef,
                createdBy: verifiedBy,
                metadata: {
                    driverId,
                    driverName: driver.name,
                    shipmentIds,
                    bagReference,
                    verifiedBy,
                    status: 'CONFIRMED',
                    notes: notes || 'Hub cash verified and reconciled by cashier'
                }
            },
            tx
        );

        for (const s of remittedShipments) {
            const sCod = normalizeAmount(s.codAmount || 0);
            if (s.organizationId && s.organizationId !== driver.organizationId && sCod.gt(0)) {
                await createLedgerEntry(
                    s.organizationId,
                    {
                        sourceRepo: 'Shipment',
                        sourceId: s.id,
                        amount: toApiAmount(sCod),
                        currency: normalizeCurrencyCode(s.codCurrency || remitCurrency),
                        entryType: 'CREDIT',
                        category: 'COD_COLLECTED_ESCROW',
                        description: `COD collected & verified at hub for shipment ${s.trackingNumber} (Bag: ${bagReference || 'N/A'})`,
                        reference: s.trackingNumber,
                        createdBy: verifiedBy,
                        metadata: {
                            remittanceReference: remitRef,
                            bagReference,
                            driverId,
                            trackingNumber: s.trackingNumber
                        }
                    },
                    tx
                );
            }
        }

        try {
            const generalLedgerService = require('./generalLedger.service');
            await generalLedgerService.postDriverCodRemittanceEntry({
                driverId,
                driverName: driver.name,
                amount: finalAmount,
                currency: remitCurrency,
                bagReference,
                shipmentIds,
                verifiedById: verifiedBy
            }, tx);
        } catch (glError) {
            logger.warn(`[financeLedger] GL driver COD remittance warning: ${glError.message}`);
        }

        return {
            success: true,
            status: 'CONFIRMED',
            ledgerEntry,
            driverId,
            driverName: driver.name,
            verifiedAmount: toApiAmount(finalAmount),
            currency: remitCurrency,
            shipmentIds
        };
    });
};

/**
 * Calculates net available credit for any customer organization (prepaid or postpaid).
 * Formula:
 * - Postpaid: creditLimit - netAR (where netAR = Math.max(0, balance - unappliedBalance))
 * - Prepaid: Math.max(0, unappliedBalance - Math.max(0, balance))
 */
const getAvailableCredit = async (organizationId, txClient = prisma) => {
    if (!organizationId) return 0;
    const org = await txClient.organization.findUnique({
        where: { id: organizationId },
        select: { creditLimit: true, balance: true, unappliedBalance: true, currency: true }
    });
    if (!org) return 0;

    const creditLimit = (org.creditLimit !== null && org.creditLimit !== undefined) ? Number(org.creditLimit) : 0;
    const balance = Number(org.balance || 0);
    const unappliedBalance = Number(org.unappliedBalance || 0);
    const isPrepaid = creditLimit === 0;
    const netAR = Math.max(0, balance - unappliedBalance);
    const availableCredit = isPrepaid
        ? Math.max(0, unappliedBalance - Math.max(0, balance))
        : Math.max(0, creditLimit - netAR);

    return Number(availableCredit.toFixed(org.currency === 'KWD' ? 3 : 2));
};

/**
 * Step 3 of COD Fiduciary Lifecycle: Merchant COD Settlement Payout (F15)
 * Releases merchant COD escrow, netting gross COD against unpaid freight AR and handling fees,
 * wire paying the net amount to the merchant.
 * Sub-Ledger: Debit Merchant Org Ledger ('COD_SETTLEMENT_PAYOUT')
 * Double-Entry GL: Dr 2100 (Merchant Escrow), Cr 1100 (Freight AR), Cr 4040 (Handling Fee), Cr 1010 (Bank Payout)
 */
const settleMerchantCod = async ({
    organizationId,
    shipmentIds = [],
    grossCodAmount,
    freightDeductions = 0,
    handlingFee = 0,
    netPayout,
    bankAccountGlCode = '1010',
    reference,
    currency = BASE_CURRENCY,
    settledById
}, externalTx = null) => {
    const gross = normalizeAmount(grossCodAmount);
    if (gross.lte(0)) {
        throw makeClientError('grossCodAmount must be a positive number', 400);
    }
    const freight = normalizeAmount(freightDeductions || 0);
    const fee = normalizeAmount(handlingFee || 0);
    const calculatedNet = gross.minus(freight).minus(fee);
    if (netPayout !== undefined) {
        const passedPayout = normalizeAmount(netPayout);
        if (!passedPayout.equals(calculatedNet)) {
            throw makeClientError(`Net payout (${passedPayout.toFixed(3)}) does not match Gross (${gross.toFixed(3)}) - Deductions (${freight.plus(fee).toFixed(3)} = ${calculatedNet.toFixed(3)})`, 400);
        }
    }
    const payout = netPayout !== undefined ? normalizeAmount(netPayout) : calculatedNet;

    if (payout.lt(0)) {
        throw makeClientError('Net payout cannot be negative', 400);
    }

    let org = null;
    if (typeof prisma.organization?.findUnique === 'function') {
        org = await prisma.organization.findUnique({
            where: { id: organizationId },
            select: { id: true, name: true, currency: true }
        });
    }

    const settlementCurrency = normalizeCurrencyCode(currency || org?.currency || BASE_CURRENCY);
    const settlementRef = reference || `SETTL-${organizationId.slice(0, 6).toUpperCase()}-${Date.now()}`;

    const execute = async (tx) => {
        // Update shipments codStatus to SETTLED if shipmentIds provided
        if (Array.isArray(shipmentIds) && shipmentIds.length > 0 && typeof tx.shipment?.updateMany === 'function') {
            await tx.shipment.updateMany({
                where: {
                    id: { in: shipmentIds },
                    organizationId
                },
                data: {
                    codStatus: 'SETTLED'
                }
            });
        }

        // Sub-ledger debit entry on merchant ledger (category: 'COD_SETTLEMENT_PAYOUT')
        const ledgerEntry = await createLedgerEntry(
            organizationId,
            {
                amount: toApiAmount(gross),
                currency: settlementCurrency,
                entryType: 'DEBIT',
                category: 'COD_SETTLEMENT_PAYOUT',
                description: `Merchant COD settlement payout: Gross ${toApiAmount(gross)}, Freight ${toApiAmount(freight)}, Fee ${toApiAmount(fee)}, Net ${toApiAmount(payout)} ${settlementCurrency} (Ref: ${settlementRef})`,
                reference: settlementRef,
                createdBy: settledById,
                sourceRepo: 'CodSettlement',
                sourceId: settlementRef || `SETTL-${organizationId}-${Date.now()}`,
                metadata: {
                    organizationId,
                    shipmentIds,
                    grossCodAmount: toApiAmount(gross),
                    freightDeductions: toApiAmount(freight),
                    handlingFee: toApiAmount(fee),
                    netPayout: toApiAmount(payout),
                    bankAccountGlCode,
                    reference: settlementRef,
                    settledById
                }
            },
            tx
        );

        // When freightDeductions > 0, create an internal Payment (method: 'cod_offset') and allocate
        // against the merchant's open freight shipments (batch COD shipments first, then oldest open)
        let codOffsetPayment = null;
        const freightAllocations = [];
        if (freight.gt(0) && typeof tx.payment?.create === 'function') {
            codOffsetPayment = await tx.payment.create({
                data: {
                    organizationId,
                    amount: toApiAmount(freight),
                    currency: settlementCurrency,
                    status: 'UNAPPLIED',
                    method: 'cod_offset',
                    reference: settlementRef,
                    notes: `COD freight offset from settlement ${settlementRef}`,
                    createdById: settledById || null
                }
            });

            const batchOpenShipments = (Array.isArray(shipmentIds) && shipmentIds.length > 0 && typeof tx.shipment?.findMany === 'function')
                ? await tx.shipment.findMany({
                    where: {
                        id: { in: shipmentIds },
                        organizationId,
                        paid: false,
                        status: { notIn: ['draft', 'cancelled'] }
                    },
                    select: { id: true, currency: true, createdAt: true },
                    orderBy: { createdAt: 'asc' }
                })
                : [];

            const olderOpenShipments = typeof tx.shipment?.findMany === 'function'
                ? await tx.shipment.findMany({
                    where: {
                        organizationId,
                        paid: false,
                        status: { notIn: ['draft', 'cancelled'] },
                        ...(Array.isArray(shipmentIds) && shipmentIds.length > 0 ? { id: { notIn: shipmentIds } } : {})
                    },
                    select: { id: true, currency: true, createdAt: true },
                    orderBy: { createdAt: 'asc' }
                })
                : [];

            const candidateShipments = [...batchOpenShipments, ...olderOpenShipments];
            let remainingFreight = freight;

            for (const s of candidateShipments) {
                if (remainingFreight.lte(0.001)) break;
                const accounting = await getShipmentAccounting(s.id, tx);
                if (!accounting || accounting.currency !== settlementCurrency) continue;
                const remBal = normalizeAmount(accounting.remainingBalance);
                if (remBal.lte(0.001)) continue;

                const allocDec = Decimal.min(remainingFreight, remBal);
                const alloc = await allocatePayment(
                    {
                        organizationId,
                        paymentId: codOffsetPayment.id,
                        shipmentId: s.id,
                        amount: toApiAmount(allocDec),
                        createdBy: settledById,
                        isFifo: true,
                        adjustUnapplied: false
                    },
                    tx
                );
                freightAllocations.push(alloc);
                remainingFreight = remainingFreight.minus(allocDec);
            }
        }

        // Call generalLedgerService.postMerchantSettlementEntry atomically (errors roll back transaction)
        const generalLedgerService = require('./generalLedger.service');
        const journalEntry = await generalLedgerService.postMerchantSettlementEntry({
            organizationId,
            grossCodAmount: toApiAmount(gross),
            freightDeductions: toApiAmount(freight),
            handlingFee: toApiAmount(fee),
            netPayout: toApiAmount(payout),
            currency: settlementCurrency,
            bankAccountGlCode,
            reference: settlementRef,
            createdById: settledById
        }, tx);

        return {
            success: true,
            status: 'SETTLED',
            ledgerEntry,
            journalEntry,
            codOffsetPayment,
            freightAllocations,
            organizationId,
            grossCodAmount: toApiAmount(gross),
            freightDeductions: toApiAmount(freight),
            handlingFee: toApiAmount(fee),
            netPayout: toApiAmount(payout),
            currency: settlementCurrency,
            reference: settlementRef,
            shipmentIds
        };
    };

    return externalTx ? await execute(externalTx) : await prisma.$transaction(execute);
};

/**
 * Lists OrganizationLedger entries with optional dateRange and server-side search
 * across reference, description, organization name, linked Invoice.invoiceNumber, and Shipment invoice/Phenix fields.
 */
const getLedger = async ({ organizationId, dateRange, search, page = 1, limit = 20 } = {}) => {
    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 1000);
    const parsedPage = Math.max(parseInt(page, 10) || 1, 1);
    const skip = (parsedPage - 1) * parsedLimit;

    const where = organizationId !== undefined ? { organizationId } : {};
    if (dateRange) {
        where.createdAt = dateRange;
    }

    const q = String(search || '').trim();
    if (q) {
        const orgScope = organizationId !== undefined ? { organizationId } : {};
        const [matchedInvoices, matchedShipments] = await Promise.all([
            prisma.invoice.findMany({
                where: {
                    ...orgScope,
                    invoiceNumber: { contains: q }
                },
                select: {
                    id: true,
                    lines: {
                        where: { isActive: true },
                        select: { ledgerEntryId: true, shipmentId: true }
                    }
                },
                take: 50
            }),
            prisma.shipment.findMany({
                where: {
                    ...orgScope,
                    OR: [
                        { trackingNumber: { contains: q } },
                        { phenixSourceKey: { contains: q } },
                        { documents: { path: '$.invoiceNumber', string_contains: q } },
                        { documents: { path: '$.phenixBillId', string_contains: q } },
                        { documents: { path: '$.phenixReceiptNo', string_contains: q } },
                        { documents: { path: '$.commercialInvoiceNumber', string_contains: q } },
                        { documents: { path: '$.customsInvoiceNumber', string_contains: q } },
                        { documents: { path: '$.customsInvoice.invoiceNumber', string_contains: q } },
                        { documents: { path: '$.customsInvoice.invoiceNum', string_contains: q } }
                    ]
                },
                select: { id: true },
                take: 50
            })
        ]);

        const matchedLedgerIds = [];
        const matchedSourceIds = [];
        for (const inv of matchedInvoices || []) {
            if (inv.id) matchedSourceIds.push(inv.id);
            for (const line of inv.lines || []) {
                if (line.ledgerEntryId) matchedLedgerIds.push(line.ledgerEntryId);
                if (line.shipmentId) matchedSourceIds.push(line.shipmentId);
            }
        }
        for (const shp of matchedShipments || []) {
            if (shp.id) matchedSourceIds.push(shp.id);
        }

        const orClauses = [
            { reference: { contains: q } },
            { description: { contains: q } },
            { category: { contains: q } },
            { organization: { name: { contains: q } } },
            { metadata: { path: '$.invoiceNumber', string_contains: q } }
        ];
        if (matchedLedgerIds.length > 0) {
            orClauses.push({ id: { in: Array.from(new Set(matchedLedgerIds)) } });
        }
        if (matchedSourceIds.length > 0) {
            orClauses.push({ sourceId: { in: Array.from(new Set(matchedSourceIds)) } });
        }
        where.OR = orClauses;
    }

    const organization = (organizationId && organizationId !== null)
        ? await prisma.organization.findUnique({ where: { id: organizationId }, select: { currency: true } })
        : null;
    const fallbackCurrency = normalizeCurrencyCode(organization?.currency);

    const [transactions, total] = await Promise.all([
        prisma.organizationLedger.findMany({
            where,
            include: {
                organization: {
                    select: { id: true, name: true, currency: true }
                }
            },
            orderBy: { createdAt: 'desc' },
            skip,
            take: parsedLimit
        }),
        prisma.organizationLedger.count({ where })
    ]);

    const data = transactions.map(entry => ({
        ...entry,
        currency: normalizeCurrencyCode(entry.currency || entry.metadata?.currency || fallbackCurrency)
    }));

    return {
        data,
        pagination: {
            total,
            page: parsedPage,
            limit: parsedLimit,
            pages: Math.ceil(total / parsedLimit)
        }
    };
};

module.exports = {
    normalizeAmount,
    normalizeCurrencyCode,
    getShipmentChargeAmount,
    getOrganizationBalance,
    getOrganizationBalancesByCurrency,
    createLedgerEntry,
    recordCarrierPayable,
    getLedger,
    getProfitabilityReport,
    getDriverCashClearing,
    remitDriverCodCash,
    requestDriverCodRemittance,
    initiateDriverCodHandover: requestDriverCodRemittance,
    confirmDriverCodRemittance,
    settleMerchantCod,
    getAccountCredit,
    getAvailableCredit,
    getAllocationTotal,
    getUnappliedCash,
    getUnappliedCashByCurrency,
    getShipmentAccounting,
    getAgingReport,
    getOrganizationOverview,
    getRevenueSnapshot,
    updatePaymentStatus,
    updateShipmentPaidStatus,
    allocatePayment,
    allocatePaymentsFifo,
    reverseAllocation,
    reverseLedgerEntry,
    executeTransactionWithRetry
};

