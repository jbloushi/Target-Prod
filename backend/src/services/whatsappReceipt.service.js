const crypto = require('crypto');
const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const {
    maskPhone,
    redactOtpPayload,
    sanitizeErrorMessage
} = require('../utils/whatsappRedaction.util');

function sanitizeReceiptPayload(rawPayload) {
    if (rawPayload === undefined || rawPayload === null) return null;
    const redacted = redactOtpPayload(rawPayload);
    if (redacted && typeof redacted === 'object' && !Array.isArray(redacted)) {
        const out = { ...redacted };
        for (const key of ['recipient_id', 'wa_id', 'from', 'to', 'phone', 'recipientPhone']) {
            if (typeof out[key] === 'string' && out[key].trim()) {
                out[key] = maskPhone(out[key]) || '****';
            }
        }
        return out;
    }
    return redacted;
}

const RECEIPT_STATES = Object.freeze({
    UNKNOWN: 'UNKNOWN',
    PENDING_RECEIPT: 'PENDING_RECEIPT',
    ACCEPTED: 'ACCEPTED',
    DELIVERED: 'DELIVERED',
    READ: 'READ',
    FAILED: 'FAILED'
});

const STATE_RANK = Object.freeze({
    UNKNOWN: 0,
    PENDING_RECEIPT: 1,
    ACCEPTED: 2,
    DELIVERED: 3,
    READ: 4
});

const LEGACY_STATUS_BY_STATE = Object.freeze({
    PENDING_RECEIPT: 'QUEUED',
    ACCEPTED: 'SENT',
    DELIVERED: 'DELIVERED',
    READ: 'READ',
    FAILED: 'FAILED'
});

/**
 * Normalize provider-specific receipt status into the canonical receipt state machine.
 *
 * @param {string|number|null|undefined} rawStatus
 * @param {string|null|undefined} errorMessage
 * @returns {string}
 */
function normalizeReceiptState(rawStatus, errorMessage = null) {
    if (rawStatus === 4 || rawStatus === 5 || rawStatus === '4' || rawStatus === '5') {
        return RECEIPT_STATES.READ;
    }
    if (rawStatus === 3 || rawStatus === '3') {
        return RECEIPT_STATES.DELIVERED;
    }
    if (rawStatus === 2 || rawStatus === '2') {
        return RECEIPT_STATES.ACCEPTED;
    }
    if (rawStatus === 1 || rawStatus === '1') {
        return RECEIPT_STATES.PENDING_RECEIPT;
    }

    const upper = String(rawStatus || '').trim().toUpperCase();
    if (!upper) {
        return errorMessage ? RECEIPT_STATES.FAILED : RECEIPT_STATES.UNKNOWN;
    }

    if (upper === 'READ' || upper === 'PLAYED' || upper.includes('READ')) {
        return RECEIPT_STATES.READ;
    }
    if (upper === 'DELIVERED' || upper === 'DELIVERY_ACK' || upper.includes('DELIVER')) {
        return RECEIPT_STATES.DELIVERED;
    }
    if (upper === 'FAILED' || upper === 'ERROR' || upper === 'UNDELIVERED' || upper === 'REJECTED' || upper.includes('FAIL') || upper.includes('ERROR')) {
        return RECEIPT_STATES.FAILED;
    }
    if (upper === 'ACCEPTED' || upper === 'SENT' || upper === 'SUBMITTED' || upper === 'SERVER_ACK' || upper.includes('SENT') || upper.includes('SUBMIT') || upper.includes('ACCEPT')) {
        return RECEIPT_STATES.ACCEPTED;
    }
    if (upper === 'PENDING' || upper === 'PENDING_RECEIPT' || upper === 'QUEUED' || upper.includes('PEND') || upper.includes('QUEUE')) {
        return RECEIPT_STATES.PENDING_RECEIPT;
    }

    return errorMessage ? RECEIPT_STATES.FAILED : RECEIPT_STATES.UNKNOWN;
}

/**
 * Derive a log's current effective receiptState without ever inventing sentAt from createdAt
 * or fabricating receipt evidence when historical evidence is missing.
 *
 * @param {object} log
 * @returns {string}
 */
function deriveEffectiveReceiptState(log) {
    if (!log || typeof log !== 'object') return RECEIPT_STATES.UNKNOWN;

    const explicit = normalizeReceiptState(log.receiptState);
    if (explicit !== RECEIPT_STATES.UNKNOWN) {
        return explicit;
    }

    const responseJson = log.responseJson && typeof log.responseJson === 'object' ? log.responseJson : {};
    const upperStatus = String(log.status || '').trim().toUpperCase();

    if (log.readAt || responseJson.readAt || upperStatus === 'READ') {
        return RECEIPT_STATES.READ;
    }
    if (log.deliveredAt || responseJson.deliveredAt || upperStatus === 'DELIVERED') {
        return RECEIPT_STATES.DELIVERED;
    }
    if (log.failedAt || responseJson.failedAt || upperStatus === 'FAILED') {
        return RECEIPT_STATES.FAILED;
    }
    if (log.acceptedAt) {
        return RECEIPT_STATES.ACCEPTED;
    }

    // Missing historical evidence (e.g. legacy "SENT"/"submitted" without acceptedAt/receipts) stays UNKNOWN.
    return RECEIPT_STATES.UNKNOWN;
}

/**
 * Evaluate whether transitioning from currentState to nextState is allowed by the
 * monotonic receipt state machine.
 *
 * @param {string} currentState
 * @param {string} nextState
 * @param {{ currentErrorMessage?: string|null, nextErrorMessage?: string|null }} [options]
 * @returns {{ allowed: boolean, reason: string|null }}
 */
function canTransitionReceiptState(currentState, nextState, { currentErrorMessage = null, nextErrorMessage = null } = {}) {
    if (!nextState || nextState === RECEIPT_STATES.UNKNOWN) {
        return { allowed: false, reason: 'UNMAPPED_STATUS' };
    }

    if (currentState === RECEIPT_STATES.READ) {
        return { allowed: false, reason: nextState === RECEIPT_STATES.READ ? 'DUPLICATE_READ' : 'DOWNGRADE_FROM_READ' };
    }

    if (currentState === RECEIPT_STATES.DELIVERED) {
        if (nextState === RECEIPT_STATES.READ) {
            return { allowed: true, reason: null };
        }
        return {
            allowed: false,
            reason: nextState === RECEIPT_STATES.DELIVERED ? 'DUPLICATE_DELIVERED' : 'DOWNGRADE_FROM_DELIVERED'
        };
    }

    if (currentState === RECEIPT_STATES.FAILED) {
        if (nextState === RECEIPT_STATES.FAILED && !currentErrorMessage && Boolean(nextErrorMessage)) {
            return { allowed: true, reason: null };
        }
        return { allowed: false, reason: 'TERMINAL_FAILED_STATE' };
    }

    if (nextState === RECEIPT_STATES.FAILED) {
        return { allowed: true, reason: null };
    }

    const currentRank = STATE_RANK[currentState] ?? 0;
    const nextRank = STATE_RANK[nextState] ?? 0;
    if (nextRank <= currentRank) {
        return {
            allowed: false,
            reason: nextRank === currentRank ? 'DUPLICATE_STATE' : 'OUT_OF_ORDER_STATE'
        };
    }

    return { allowed: true, reason: null };
}

/**
 * Build deterministic SHA-256 idempotency hash for a receipt callback.
 *
 * @param {{ provider?: string, messageId?: string, rawStatus?: string, eventTimestamp?: Date|string|null }} params
 * @returns {string}
 */
function buildReceiptIdempotencyHash({ provider, messageId, rawStatus, eventTimestamp }) {
    let tsPart = '';
    if (eventTimestamp instanceof Date && !Number.isNaN(eventTimestamp.getTime())) {
        tsPart = eventTimestamp.toISOString();
    } else if (typeof eventTimestamp === 'string' && eventTimestamp.trim()) {
        const parsed = new Date(eventTimestamp);
        tsPart = Number.isNaN(parsed.getTime()) ? eventTimestamp.trim() : parsed.toISOString();
    }

    const canonical = [
        String(provider || 'UNKNOWN').trim().toUpperCase(),
        String(messageId || '').trim(),
        String(rawStatus || '').trim().toUpperCase(),
        tsPart
    ].join('|');

    return crypto.createHash('sha256').update(canonical).digest('hex');
}

function parseEventTimestamp(value) {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? new Date() : value;
    }
    if (value === undefined || value === null || value === '') {
        return new Date();
    }
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
        const ms = String(value).trim().length <= 10 ? numeric * 1000 : numeric;
        const d = new Date(ms);
        return Number.isNaN(d.getTime()) ? new Date() : d;
    }
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? new Date() : d;
}

async function findMatchingLogs({ providerMessageId, chatwootMessageId, logId }) {
    const orClauses = [];
    if (logId) {
        orClauses.push({ id: String(logId) });
    }
    if (providerMessageId) {
        const pId = String(providerMessageId);
        orClauses.push({ providerMessageId: pId });
        orClauses.push({ chatwootSourceId: pId });
        orClauses.push({ chatwootMessageId: pId });
    }
    if (chatwootMessageId) {
        const cwId = String(chatwootMessageId);
        if (!providerMessageId || cwId !== String(providerMessageId)) {
            orClauses.push({ chatwootMessageId: cwId });
        }
    }

    if (orClauses.length === 0) {
        return [];
    }

    const where = orClauses.length === 1 ? orClauses[0] : { OR: orClauses };
    const logs = await prisma.shipmentNotificationLog.findMany({ where });
    return Array.isArray(logs) ? logs : [];
}

/**
 * Record an immutable WhatsAppReceiptEvent row (idempotent by idempotencyHash).
 * Returns `{ duplicate: true, event }` if already recorded.
 * Rethrows unexpected DB errors so webhooks fail with 500 for provider retry.
 */
async function recordReceiptEvent(data) {
    if (!prisma.whatsAppReceiptEvent || typeof prisma.whatsAppReceiptEvent.create !== 'function') {
        return { duplicate: false, event: null };
    }

    if (typeof prisma.whatsAppReceiptEvent.findUnique === 'function') {
        const existing = await prisma.whatsAppReceiptEvent.findUnique({
            where: { idempotencyHash: data.idempotencyHash }
        });
        if (existing) {
            return { duplicate: true, event: existing };
        }
    }

    try {
        const created = await prisma.whatsAppReceiptEvent.create({ data });
        return { duplicate: false, event: created };
    } catch (err) {
        if (err && err.code === 'P2002') {
            return { duplicate: true, event: null };
        }
        throw err;
    }
}

/**
 * Process a single normalized receipt event through the monotonic state machine,
 * recording an idempotent WhatsAppReceiptEvent and updating matching ShipmentNotificationLog rows.
 *
 * Throws on DB persistence errors so webhook controllers return HTTP 500 for provider retry.
 *
 * @param {object} input
 * @returns {Promise<{
 *   duplicate: boolean,
 *   applied: boolean,
 *   ignoredReason: string|null,
 *   normalizedState: string,
 *   matchedCount: number,
 *   updatedCount: number,
 *   updatedLogs: Array<object>,
 *   idempotencyHash: string
 * }>}
 */
async function processReceiptEvent(input = {}) {
    const provider = String(input.provider || 'META').trim().toUpperCase();
    const providerMessageId = input.providerMessageId ? String(input.providerMessageId).trim() : null;
    const chatwootMessageId = input.chatwootMessageId ? String(input.chatwootMessageId).trim() : null;
    const logId = input.logId ? String(input.logId).trim() : null;
    const primaryMessageId = providerMessageId || chatwootMessageId || logId || '';
    const rawStatus = String(input.rawStatus || '').trim();
    const sanitizedError = input.errorMessage ? sanitizeErrorMessage(String(input.errorMessage)).slice(0, 1000) : null;
    const errorCode = input.errorCode ? String(input.errorCode).slice(0, 128) : null;
    const eventTimestamp = parseEventTimestamp(input.eventTimestamp);
    const eventTimestampIso = eventTimestamp.toISOString();
    const sourceWebhook = String(input.sourceWebhook || provider).slice(0, 64);
    const normalizedState = normalizeReceiptState(rawStatus, sanitizedError);
    const payloadRedacted = sanitizeReceiptPayload(input.rawPayload);

    const idempotencyHash = buildReceiptIdempotencyHash({
        provider,
        messageId: primaryMessageId,
        rawStatus: rawStatus || normalizedState,
        eventTimestamp: input.eventTimestamp ? eventTimestampIso : ''
    });

    // Check idempotency before mutating any ShipmentNotificationLog
    if (prisma.whatsAppReceiptEvent && typeof prisma.whatsAppReceiptEvent.findUnique === 'function') {
        const existingReceipt = await prisma.whatsAppReceiptEvent.findUnique({
            where: { idempotencyHash }
        });
        if (existingReceipt) {
            return {
                duplicate: true,
                applied: false,
                ignoredReason: 'DUPLICATE_RECEIPT',
                normalizedState,
                matchedCount: 0,
                updatedCount: 0,
                updatedLogs: [],
                idempotencyHash
            };
        }
    }

    const logs = await findMatchingLogs({ providerMessageId, chatwootMessageId, logId });

    if (logs.length === 0) {
        const recorded = await recordReceiptEvent({
            notificationLogId: null,
            provider,
            providerMessageId,
            chatwootMessageId,
            confirmedSenderId: input.confirmedSenderId ? String(input.confirmedSenderId).slice(0, 191) : null,
            confirmedInboxId: input.confirmedInboxId ? String(input.confirmedInboxId).slice(0, 64) : null,
            rawStatus: (rawStatus || normalizedState).slice(0, 64),
            normalizedState,
            eventTimestamp,
            idempotencyHash,
            applied: false,
            ignoredReason: 'LOG_NOT_FOUND',
            errorCode,
            errorMessage: sanitizedError,
            sourceWebhook,
            payloadRedacted
        });

        return {
            duplicate: recorded.duplicate,
            applied: false,
            ignoredReason: recorded.duplicate ? 'DUPLICATE_RECEIPT' : 'LOG_NOT_FOUND',
            normalizedState,
            matchedCount: 0,
            updatedCount: 0,
            updatedLogs: [],
            idempotencyHash
        };
    }

    let updatedCount = 0;
    let firstIgnoredReason = null;
    const updatedLogs = [];

    for (const log of logs) {
        const currentState = deriveEffectiveReceiptState(log);
        const transition = canTransitionReceiptState(currentState, normalizedState, {
            currentErrorMessage: log.errorMessage,
            nextErrorMessage: sanitizedError
        });

        if (!transition.allowed) {
            if (!firstIgnoredReason) firstIgnoredReason = transition.reason;
            continue;
        }

        const existingResp = log.responseJson && typeof log.responseJson === 'object' && !Array.isArray(log.responseJson)
            ? log.responseJson
            : {};

        const nextResponseJson = { ...existingResp };
        if (input.responseJsonPatch && typeof input.responseJsonPatch === 'object') {
            Object.assign(nextResponseJson, input.responseJsonPatch);
        }
        if (sourceWebhook === 'CHATWOOT') {
            nextResponseJson.chatwootStatusUpdatedAt = eventTimestampIso;
        } else {
            nextResponseJson.receiptReceivedAt = new Date().toISOString();
            if (payloadRedacted) {
                nextResponseJson.webhookReceipt = payloadRedacted;
            }
        }

        if (providerMessageId && sourceWebhook === 'CHATWOOT') {
            nextResponseJson.source_id = providerMessageId;
            nextResponseJson.wamid = existingResp.wamid || providerMessageId;
        }

        if (sanitizedError && sourceWebhook === 'CHATWOOT') {
            const existingAttrs = existingResp.content_attributes && typeof existingResp.content_attributes === 'object'
                ? existingResp.content_attributes
                : {};
            nextResponseJson.content_attributes = { ...existingAttrs, external_error: sanitizedError };
        }

        const existingDeliveredAt = log.deliveredAt || existingResp.deliveredAt || null;
        const existingReadAt = log.readAt || existingResp.readAt || null;
        const existingFailedAt = log.failedAt || existingResp.failedAt || null;
        const existingAcceptedAt = log.acceptedAt || null;

        let nextDeliveredAt = existingDeliveredAt;
        let nextReadAt = existingReadAt;
        let nextFailedAt = existingFailedAt;
        let nextAcceptedAt = existingAcceptedAt;

        if (normalizedState === RECEIPT_STATES.ACCEPTED) {
            nextAcceptedAt = existingAcceptedAt || eventTimestamp;
        } else if (normalizedState === RECEIPT_STATES.DELIVERED) {
            nextResponseJson.deliveredAt = existingResp.deliveredAt || eventTimestampIso;
            nextDeliveredAt = existingDeliveredAt ? new Date(existingDeliveredAt) : eventTimestamp;
        } else if (normalizedState === RECEIPT_STATES.READ) {
            nextResponseJson.readAt = existingResp.readAt || eventTimestampIso;
            nextResponseJson.deliveredAt = existingResp.deliveredAt || eventTimestampIso;
            nextReadAt = existingReadAt ? new Date(existingReadAt) : eventTimestamp;
            nextDeliveredAt = existingDeliveredAt ? new Date(existingDeliveredAt) : nextReadAt;
        } else if (normalizedState === RECEIPT_STATES.FAILED) {
            nextResponseJson.failedAt = existingResp.failedAt || eventTimestampIso;
            nextFailedAt = existingFailedAt ? new Date(existingFailedAt) : eventTimestamp;
        }

        const nextLegacyStatus = LEGACY_STATUS_BY_STATE[normalizedState] || log.status;
        const supportsExtendedColumns =
            Boolean(prisma.whatsAppReceiptEvent) ||
            Object.prototype.hasOwnProperty.call(log, 'receiptState');

        const updateData = {
            status: nextLegacyStatus,
            responseJson: nextResponseJson
        };

        if (normalizedState === RECEIPT_STATES.FAILED && sanitizedError) {
            updateData.errorMessage = sanitizedError;
        } else if (sourceWebhook !== 'CHATWOOT' && sanitizedError && !log.errorMessage) {
            updateData.errorMessage = sanitizedError;
        }

        if (supportsExtendedColumns) {
            updateData.receiptState = normalizedState;
            if (nextAcceptedAt) updateData.acceptedAt = nextAcceptedAt instanceof Date ? nextAcceptedAt : new Date(nextAcceptedAt);
            if (nextDeliveredAt) updateData.deliveredAt = nextDeliveredAt instanceof Date ? nextDeliveredAt : new Date(nextDeliveredAt);
            if (nextReadAt) updateData.readAt = nextReadAt instanceof Date ? nextReadAt : new Date(nextReadAt);
            if (nextFailedAt) updateData.failedAt = nextFailedAt instanceof Date ? nextFailedAt : new Date(nextFailedAt);
            if (providerMessageId && !log.providerMessageId) {
                updateData.providerMessageId = providerMessageId;
            }
            if (chatwootMessageId && !log.chatwootMessageId) {
                updateData.chatwootMessageId = chatwootMessageId;
            }
        }

        const updated = await prisma.shipmentNotificationLog.update({
            where: { id: log.id },
            data: updateData
        });

        updatedCount += 1;
        updatedLogs.push({
            id: log.id,
            trackingNumber: log.trackingNumber,
            status: nextLegacyStatus,
            receiptState: normalizedState,
            timestamp: eventTimestampIso,
            updated
        });
    }

    const applied = updatedCount > 0;
    const ignoredReason = applied ? null : (firstIgnoredReason || 'NO_TRANSITION');

    const recorded = await recordReceiptEvent({
        notificationLogId: logs[0]?.id || null,
        provider,
        providerMessageId,
        chatwootMessageId,
        confirmedSenderId: input.confirmedSenderId ? String(input.confirmedSenderId).slice(0, 191) : null,
        confirmedInboxId: input.confirmedInboxId ? String(input.confirmedInboxId).slice(0, 64) : null,
        rawStatus: (rawStatus || normalizedState).slice(0, 64),
        normalizedState,
        eventTimestamp,
        idempotencyHash,
        applied,
        ignoredReason,
        errorCode,
        errorMessage: sanitizedError,
        sourceWebhook,
        payloadRedacted
    });

    if (recorded.duplicate) {
        logger.debug?.(`[WhatsAppReceipt] Duplicate receipt suppressed: ${idempotencyHash}`);
    }

    return {
        duplicate: recorded.duplicate,
        applied,
        ignoredReason,
        normalizedState,
        matchedCount: logs.length,
        updatedCount,
        updatedLogs,
        idempotencyHash
    };
}

module.exports = {
    RECEIPT_STATES,
    STATE_RANK,
    normalizeReceiptState,
    deriveEffectiveReceiptState,
    canTransitionReceiptState,
    buildReceiptIdempotencyHash,
    processReceiptEvent
};
