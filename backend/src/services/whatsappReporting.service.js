const { prisma } = require('../config/database');
const whatsAppConfigService = require('./whatsAppConfig.service');
const {
    maskPhone,
    redactOtpPayload,
    sanitizeErrorMessage,
    escapeCsvCell
} = require('../utils/whatsappRedaction.util');

const KUWAIT_OFFSET = '+03:00';
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const QUEUED_STATUSES = ['QUEUED', 'queued', 'PENDING', 'pending'];
const SUBMITTED_STATUSES = ['SENT', 'sent', 'SUBMITTED', 'submitted', 'SUBMIT', 'submit', 'ACCEPTED', 'accepted'];
const DELIVERED_STATUSES = ['DELIVERED', 'delivered'];
const READ_STATUSES = ['READ', 'read'];
const FAILED_STATUSES = ['FAILED', 'failed'];
const SKIPPED_STATUSES = ['SKIPPED', 'skipped'];

/**
 * Parse a YYYY-MM-DD date string (or Date/ISO string) into a UTC Date bound
 * anchored to Asia/Kuwait (UTC+3) when YYYY-MM-DD is provided.
 *
 * @param {string|Date|null|undefined} value
 * @param {boolean} endOfDay
 * @returns {Date|undefined}
 */
function parseKuwaitDateBound(value, endOfDay = false) {
    if (value === null || value === undefined || value === '') return undefined;

    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? undefined : new Date(value.getTime());
    }

    const raw = String(value).trim();
    if (!raw) return undefined;

    if (DATE_ONLY_REGEX.test(raw)) {
        const timePart = endOfDay ? '23:59:59.999' : '00:00:00.000';
        const parsed = new Date(`${raw}T${timePart}${KUWAIT_OFFSET}`);
        return Number.isNaN(parsed.getTime()) ? undefined : parsed;
    }

    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

/**
 * Convert inclusive YYYY-MM-DD dates in Asia/Kuwait (UTC+3) into UTC Date bounds
 * (`00:00:00.000+03:00` to `23:59:59.999+03:00`) for Prisma `createdAt` filtering.
 *
 * @param {{ fromDate?: string|Date, toDate?: string|Date }} params
 * @returns {{ gte?: Date, lte?: Date }|undefined}
 */
function buildKuwaitDateRangeFilter({ fromDate, toDate } = {}) {
    const gte = parseKuwaitDateBound(fromDate, false);
    const lte = parseKuwaitDateBound(toDate, true);

    if (!gte && !lte) return undefined;

    const range = {};
    if (gte) range.gte = gte;
    if (lte) range.lte = lte;
    return range;
}

function getRoleFilterValues(role) {
    if (!role || String(role).trim().toUpperCase() === 'ALL') return null;
    const normalized = whatsAppConfigService.normalizeRecipientRole(role);
    if (normalized === 'sender') return ['sender', 'shipper', 'merchant'];
    if (normalized === 'receiver') return ['receiver', 'customer', 'consignee'];
    return normalized ? [normalized] : null;
}

function getProviderFilterClause(provider) {
    if (!provider || String(provider).trim().toUpperCase() === 'ALL') return null;
    const p = String(provider).trim().toUpperCase();
    if (p === 'SHIPMENT_WHATSAPP' || p === 'TARGET_MSG') {
        return { in: ['SHIPMENT_WHATSAPP', 'TARGET_MSG'] };
    }
    if (p === 'CHATWOOT') {
        return { in: ['chatwoot', 'CHATWOOT'] };
    }
    if (p === 'META') {
        return { in: ['META', 'meta'] };
    }
    if (p === 'EVOLUTION') {
        return { in: ['EVOLUTION', 'evolution'] };
    }
    if (p === 'MOCK') {
        return { in: ['MOCK', 'mock'] };
    }
    if (p === 'POLICY') {
        return { in: ['POLICY', 'policy'] };
    }
    return String(provider).trim();
}

function getStatusFilterClause(status) {
    if (!status || String(status).trim().toUpperCase() === 'ALL') return null;
    const s = String(status).trim().toUpperCase();
    if (s === 'SENT' || s === 'SUBMITTED' || s === 'ACCEPTED') {
        return { status: { in: SUBMITTED_STATUSES } };
    }
    if (s === 'DELIVERED') {
        return { status: { in: DELIVERED_STATUSES } };
    }
    if (s === 'READ') {
        return { status: { in: READ_STATUSES } };
    }
    if (s === 'FAILED') {
        return { status: { in: FAILED_STATUSES } };
    }
    if (s === 'SKIPPED') {
        return { status: { in: SKIPPED_STATUSES } };
    }
    if (s === 'QUEUED' || s === 'PENDING') {
        return { status: { in: QUEUED_STATUSES } };
    }
    if (s === 'UNRESOLVED') {
        return { needsOperatorReview: true };
    }
    return { status: String(status).trim() };
}

/**
 * Build a unified Prisma `where` clause for WhatsApp notification logs, reports, and CSV exports.
 *
 * @param {Object} filters
 * @returns {Object}
 */
function buildNotificationSearchWhere(filters = {}) {
    const andClauses = [];

    const {
        shipment,
        bill,
        recipientSuffix,
        providerMessageId,
        chatwootMessageId,
        eventType,
        recipientRole,
        role,
        messageCategory,
        sender,
        provider,
        status,
        receiptState,
        needsOperatorReview,
        templateName,
        fromDate,
        toDate,
        dateRange,
        search
    } = filters || {};

    if (shipment && String(shipment).trim()) {
        const s = String(shipment).trim();
        andClauses.push({
            OR: [
                { shipmentId: s },
                { trackingNumber: { contains: s } }
            ]
        });
    }

    if (bill && String(bill).trim()) {
        const b = String(bill).trim();
        andClauses.push({
            OR: [
                { trackingNumber: { contains: b } },
                { notificationKey: { contains: b } },
                { dedupeKey: { contains: b } }
            ]
        });
    }

    if (recipientSuffix && String(recipientSuffix).trim()) {
        const digits = String(recipientSuffix).replace(/\D/g, '').slice(-4);
        if (digits) {
            andClauses.push({
                recipientPhone: { endsWith: digits }
            });
        }
    }

    if (providerMessageId && String(providerMessageId).trim()) {
        andClauses.push({
            providerMessageId: { contains: String(providerMessageId).trim() }
        });
    }

    if (chatwootMessageId && String(chatwootMessageId).trim()) {
        andClauses.push({
            chatwootMessageId: { contains: String(chatwootMessageId).trim() }
        });
    }

    if (eventType && String(eventType).trim().toUpperCase() !== 'ALL') {
        andClauses.push({ eventType: String(eventType).trim() });
    }

    const roleValues = getRoleFilterValues(recipientRole || role);
    if (roleValues) {
        andClauses.push({ recipientRole: { in: roleValues } });
    }

    if (messageCategory && String(messageCategory).trim().toUpperCase() !== 'ALL') {
        andClauses.push({ messageCategory: String(messageCategory).trim().toUpperCase() });
    }

    if (sender && String(sender).trim()) {
        const s = String(sender).trim();
        andClauses.push({
            OR: [
                { intendedSenderId: { contains: s } },
                { confirmedSenderId: { contains: s } },
                { intendedSenderPhone: { contains: s } },
                { confirmedSenderPhone: { contains: s } },
                { intendedInboxId: { contains: s } },
                { confirmedInboxId: { contains: s } },
                { chatwootInboxId: { contains: s } }
            ]
        });
    }

    const providerClause = getProviderFilterClause(provider);
    if (providerClause) {
        andClauses.push({ provider: providerClause });
    }

    const statusClause = getStatusFilterClause(status);
    if (statusClause) {
        andClauses.push(statusClause);
    }

    if (receiptState && String(receiptState).trim().toUpperCase() !== 'ALL') {
        andClauses.push({ receiptState: String(receiptState).trim().toUpperCase() });
    }

    if (needsOperatorReview !== undefined && needsOperatorReview !== null && needsOperatorReview !== '' && needsOperatorReview !== 'ALL') {
        if (needsOperatorReview === true || String(needsOperatorReview).toLowerCase() === 'true') {
            andClauses.push({ needsOperatorReview: true });
        } else if (needsOperatorReview === false || String(needsOperatorReview).toLowerCase() === 'false') {
            andClauses.push({ needsOperatorReview: false });
        }
    }

    if (templateName && String(templateName).trim().toUpperCase() !== 'ALL') {
        andClauses.push({ templateName: String(templateName).trim() });
    }

    const kuwaitDateFilter = buildKuwaitDateRangeFilter({ fromDate, toDate });
    if (kuwaitDateFilter) {
        andClauses.push({ createdAt: kuwaitDateFilter });
    } else if (dateRange && String(dateRange).trim().toUpperCase() !== 'ALL') {
        const dr = String(dateRange).trim().toUpperCase();
        const now = Date.now();
        if (dr === 'TODAY') {
            const kuwaitToday = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Kuwait',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).format(new Date());
            const todayRange = buildKuwaitDateRangeFilter({ fromDate: kuwaitToday, toDate: kuwaitToday });
            if (todayRange) andClauses.push({ createdAt: todayRange });
        } else if (dr === '24H') {
            andClauses.push({ createdAt: { gte: new Date(now - 24 * 60 * 60 * 1000) } });
        } else if (dr === '7D') {
            andClauses.push({ createdAt: { gte: new Date(now - 7 * 24 * 60 * 60 * 1000) } });
        } else if (dr === '30D') {
            andClauses.push({ createdAt: { gte: new Date(now - 30 * 24 * 60 * 60 * 1000) } });
        }
    }

    if (search && String(search).trim()) {
        const q = String(search).trim();
        andClauses.push({
            OR: [
                { trackingNumber: { contains: q } },
                { shipmentId: { contains: q } },
                { recipientName: { contains: q } },
                { recipientPhone: { contains: q } },
                { providerMessageId: { contains: q } },
                { chatwootMessageId: { contains: q } },
                { templateName: { contains: q } },
                { notificationKey: { contains: q } }
            ]
        });
    }

    if (andClauses.length === 0) return {};
    if (andClauses.length === 1) return andClauses[0];
    return { AND: andClauses };
}

function combineWhere(baseWhere, extraWhere) {
    if (!baseWhere || Object.keys(baseWhere).length === 0) return extraWhere;
    return { AND: [baseWhere, extraWhere] };
}

/**
 * Compute summary KPIs for the filtered WhatsApp notification logs.
 * `read` implies `delivered` and is never double-counted in `deliveryRate`.
 *
 * @param {Object} filters
 * @returns {Promise<Object>}
 */
async function getReportSummary(filters = {}) {
    const baseWhere = buildNotificationSearchWhere(filters);

    const acceptedWhere = combineWhere(baseWhere, {
        OR: [
            { receiptState: { in: ['ACCEPTED', 'DELIVERED', 'READ'] } },
            { status: { in: [...SUBMITTED_STATUSES, ...DELIVERED_STATUSES, ...READ_STATUSES] } }
        ]
    });

    const deliveredOrReadWhere = combineWhere(baseWhere, {
        OR: [
            { receiptState: { in: ['DELIVERED', 'READ'] } },
            { status: { in: [...DELIVERED_STATUSES, ...READ_STATUSES] } }
        ]
    });

    const readWhere = combineWhere(baseWhere, {
        OR: [
            { receiptState: 'READ' },
            { status: { in: READ_STATUSES } }
        ]
    });

    const failedWhere = combineWhere(baseWhere, {
        OR: [
            { receiptState: 'FAILED' },
            { status: { in: FAILED_STATUSES } }
        ]
    });

    const [
        total,
        queued,
        accepted,
        confirmedDelivered,
        read,
        failed,
        skipped,
        unresolved
    ] = await Promise.all([
        prisma.shipmentNotificationLog.count({ where: baseWhere }),
        prisma.shipmentNotificationLog.count({ where: combineWhere(baseWhere, { status: { in: QUEUED_STATUSES } }) }),
        prisma.shipmentNotificationLog.count({ where: acceptedWhere }),
        prisma.shipmentNotificationLog.count({ where: deliveredOrReadWhere }),
        prisma.shipmentNotificationLog.count({ where: readWhere }),
        prisma.shipmentNotificationLog.count({ where: failedWhere }),
        prisma.shipmentNotificationLog.count({ where: combineWhere(baseWhere, { status: { in: SKIPPED_STATUSES } }) }),
        prisma.shipmentNotificationLog.count({ where: combineWhere(baseWhere, { needsOperatorReview: true }) })
    ]);

    const pendingReceiptCount = Math.max(0, accepted - confirmedDelivered);
    const deliveryRate = accepted > 0
        ? Math.round((confirmedDelivered / accepted) * 10000) / 100
        : 0;

    return {
        queued,
        submitted: accepted,
        accepted,
        delivered: confirmedDelivered,
        read,
        failed,
        skipped,
        unresolved,
        total,
        pendingReceiptCount,
        deliveryRate
    };
}

function extractRedactedPreview(log) {
    if (!log || !log.payloadJson) return null;
    const redacted = redactOtpPayload(log.payloadJson);
    if (typeof redacted === 'string') return redacted;
    if (typeof redacted !== 'object') return null;

    if (typeof redacted.content === 'string' && redacted.content) return redacted.content;
    if (typeof redacted.message === 'string' && redacted.message) return redacted.message;
    if (typeof redacted.text === 'string' && redacted.text) return redacted.text;
    if (typeof redacted.preview === 'string' && redacted.preview) return redacted.preview;
    if (redacted.template_params?.body) {
        return JSON.stringify(redacted.template_params.body);
    }
    if (redacted.variables) {
        return JSON.stringify(redacted.variables);
    }
    return null;
}

/**
 * Mask and sanitize a ShipmentNotificationLog row for list/summary views.
 * Never exposes unmasked phone numbers, OTPs, credentials, or derived sentAt.
 *
 * @param {Object} log
 * @returns {Object|null}
 */
function maskLogRecord(log) {
    if (!log) return null;

    const maskedPhone = maskPhone(log.recipientPhone);

    return {
        id: log.id,
        shipmentId: log.shipmentId || null,
        trackingNumber: log.trackingNumber || null,
        messageCategory: log.messageCategory || 'SHIPMENT_LIFECYCLE',
        eventType: log.eventType,
        recipientRole: log.recipientRole,
        recipientName: log.recipientName || null,
        recipientPhone: maskedPhone,
        recipientPhoneMasked: maskedPhone,
        notificationKey: log.notificationKey || null,
        dedupeKey: log.dedupeKey || null,
        configVersion: log.configVersion ?? null,
        ruleVersion: log.ruleVersion ?? null,
        provider: log.provider,
        isFallback: Boolean(log.isFallback),
        fallbackReason: log.fallbackReason ? sanitizeErrorMessage(log.fallbackReason) : null,
        intendedSenderId: log.intendedSenderId || null,
        intendedSenderPhone: maskPhone(log.intendedSenderPhone),
        intendedInboxId: log.intendedInboxId || null,
        confirmedSenderId: log.confirmedSenderId || null,
        confirmedSenderPhone: maskPhone(log.confirmedSenderPhone),
        confirmedInboxId: log.confirmedInboxId || null,
        senderMismatch: Boolean(log.senderMismatch),
        chatwootAccountId: log.chatwootAccountId || null,
        chatwootInboxId: log.chatwootInboxId || null,
        chatwootContactId: log.chatwootContactId || null,
        chatwootConversationId: log.chatwootConversationId || null,
        chatwootMessageId: log.chatwootMessageId || null,
        chatwootSourceId: log.chatwootSourceId || null,
        providerMessageId: log.providerMessageId || null,
        templateName: log.templateName || null,
        status: log.status,
        receiptState: log.receiptState || 'UNKNOWN',
        errorMessage: log.errorMessage ? sanitizeErrorMessage(log.errorMessage) : null,
        sentAt: log.sentAt || null,
        acceptedAt: log.acceptedAt || null,
        deliveredAt: log.deliveredAt || null,
        readAt: log.readAt || null,
        failedAt: log.failedAt || null,
        operatorReason: log.operatorReason ? sanitizeErrorMessage(log.operatorReason) : null,
        initiatedById: log.initiatedById || null,
        initiatedByName: log.initiatedByName || null,
        isEstimatedPreview: Boolean(log.isEstimatedPreview),
        preview: extractRedactedPreview(log),
        queuedDueAt: log.queuedDueAt || null,
        needsOperatorReview: Boolean(log.needsOperatorReview),
        reviewReason: log.reviewReason ? sanitizeErrorMessage(log.reviewReason) : null,
        createdAt: log.createdAt || null,
        updatedAt: log.updatedAt || null,
        ...(log.shipment ? {
            shipment: {
                id: log.shipment.id,
                trackingNumber: log.shipment.trackingNumber,
                carrierCode: log.shipment.carrierCode || null,
                status: log.shipment.status || null,
                createdAt: log.shipment.createdAt || null
            }
        } : {})
    };
}

/**
 * Format a full ShipmentNotificationLog detail view with redacted payloads and child audit records.
 *
 * @param {Object} log
 * @returns {Object|null}
 */
function formatLogDetail(log) {
    if (!log) return null;

    const base = maskLogRecord(log);
    return {
        ...base,
        payloadJson: log.payloadJson !== undefined && log.payloadJson !== null
            ? redactOtpPayload(log.payloadJson)
            : null,
        responseJson: log.responseJson !== undefined && log.responseJson !== null
            ? redactOtpPayload(log.responseJson)
            : null,
        ...(Array.isArray(log.dispatchAttempts) ? {
            dispatchAttempts: log.dispatchAttempts.map(a => ({
                ...a,
                intendedSenderPhone: maskPhone(a.intendedSenderPhone),
                confirmedSenderPhone: maskPhone(a.confirmedSenderPhone),
                errorMessage: a.errorMessage ? sanitizeErrorMessage(a.errorMessage) : null,
                reconciliationEvidence: a.reconciliationEvidence
                    ? redactOtpPayload(a.reconciliationEvidence)
                    : null
            }))
        } : {}),
        ...(Array.isArray(log.receiptEvents) ? {
            receiptEvents: log.receiptEvents.map(e => ({
                ...e,
                payloadRedacted: e.payloadRedacted ? redactOtpPayload(e.payloadRedacted) : null
            }))
        } : {}),
        ...(Array.isArray(log.policyDecisions) ? {
            policyDecisions: log.policyDecisions.map(d => ({
                ...d,
                metadataJson: d.metadataJson ? redactOtpPayload(d.metadataJson) : null
            }))
        } : {}),
        ...(Array.isArray(log.operationalAlerts) ? {
            operationalAlerts: log.operationalAlerts.map(al => ({
                ...al,
                summary: al.summary ? sanitizeErrorMessage(al.summary) : null,
                detailsJson: al.detailsJson ? redactOtpPayload(al.detailsJson) : null
            }))
        } : {})
    };
}

const CSV_COLUMNS = [
    'id',
    'createdAt',
    'sentAt',
    'trackingNumber',
    'shipmentId',
    'messageCategory',
    'eventType',
    'recipientRole',
    'recipientPhone',
    'provider',
    'status',
    'receiptState',
    'templateName',
    'providerMessageId',
    'chatwootMessageId',
    'intendedSenderId',
    'confirmedSenderId',
    'intendedInboxId',
    'confirmedInboxId',
    'senderMismatch',
    'acceptedAt',
    'deliveredAt',
    'readAt',
    'failedAt',
    'needsOperatorReview',
    'isEstimatedPreview',
    'errorMessage',
    'preview'
];

/**
 * Export masked, OTP/secret-redacted, formula-escaped CSV for filtered notification logs
 * and record an immutable WhatsAppAuditAccessLog (`EXPORT_CSV`) row.
 *
 * @param {Object} filters
 * @param {{ actorId?: string, actorName?: string, actorRole?: string, reason?: string, ipAddress?: string, userAgent?: string }} auditContext
 * @returns {Promise<{ csv: string, rowCount: number, auditLogId: string|null }>}
 */
async function exportMaskedCsv(filters = {}, auditContext = {}) {
    const where = buildNotificationSearchWhere(filters);
    const maxRows = filters.limit ? Math.min(10000, Math.max(1, Number(filters.limit))) : 5000;

    const logs = await prisma.shipmentNotificationLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: maxRows
    });

    const headerLine = CSV_COLUMNS.map(col => escapeCsvCell(col)).join(',');
    const dataLines = logs.map((raw) => {
        const masked = maskLogRecord(raw);
        return CSV_COLUMNS.map(col => escapeCsvCell(masked[col])).join(',');
    });

    const csv = [headerLine, ...dataLines].join('\n');

    let auditLog = null;
    if (prisma?.whatsAppAuditAccessLog && typeof prisma.whatsAppAuditAccessLog.create === 'function') {
        auditLog = await prisma.whatsAppAuditAccessLog.create({
            data: {
                action: 'EXPORT_CSV',
                actorId: String(auditContext.actorId || 'system'),
                actorName: auditContext.actorName || null,
                actorRole: auditContext.actorRole || null,
                reason: auditContext.reason || null,
                filterSnapshot: redactOtpPayload(filters || {}),
                rowCount: logs.length,
                ipAddress: auditContext.ipAddress || null,
                userAgent: auditContext.userAgent || null
            }
        });
    }

    return {
        csv,
        rowCount: logs.length,
        auditLogId: auditLog?.id || null
    };
}

module.exports = {
    parseKuwaitDateBound,
    buildKuwaitDateRangeFilter,
    buildNotificationSearchWhere,
    getReportSummary,
    maskLogRecord,
    formatLogDetail,
    exportMaskedCsv
};
