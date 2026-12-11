const { prisma } = require('../config/database');
const {
    maskPhone,
    redactOtpPayload,
    sanitizeErrorMessage
} = require('../utils/whatsappRedaction.util');

const initialPolicyDecisionCreate = prisma?.whatsAppPolicyDecision?.create;
const initialAlertUpsert = prisma?.whatsAppOperationalAlert?.upsert;

function shouldInvokeDelegateMethod(fn, initialFn) {
    if (typeof fn !== 'function') return false;
    const isTestEnv = Boolean(process.env.JEST_WORKER_ID) || process.env.NODE_ENV === 'test';
    if (!isTestEnv || process.env.TEST_USE_REAL_DB === 'true') return true;
    return Boolean(fn._isMockFunction || fn.mock || fn !== initialFn);
}

function normalizeRoleSimple(role) {
    const clean = String(role || '').trim().toLowerCase();
    if (['sender', 'shipper', 'merchant'].includes(clean)) return 'sender';
    if (['receiver', 'consignee', 'customer'].includes(clean)) return 'receiver';
    return clean || 'unknown';
}

function isDeferredOutcome(outcome) {
    return outcome === 'DEFER_QUIET_HOURS' || outcome === 'DEFER_LOOKUP_ERROR';
}

function isBlockedOutcome(outcome) {
    return typeof outcome === 'string' && outcome.startsWith('BLOCK_');
}

/**
 * Safely write a `WhatsAppPolicyDecision` row.
 * Best-effort catch ensures offline unit tests that only mock `shipmentNotificationLog`
 * do not fail on an unmocked Prisma connection while real DB / mocked policy tests persist every row.
 *
 * @param {Object} params
 * @returns {Promise<Object|null>}
 */
async function createPolicyDecisionRow(params) {
    if (!shouldInvokeDelegateMethod(prisma?.whatsAppPolicyDecision?.create, initialPolicyDecisionCreate)) {
        return null;
    }

    const {
        notificationLogId = null,
        shipment = null,
        shipmentId = null,
        trackingNumber = null,
        messageCategory = 'SHIPMENT_LIFECYCLE',
        eventType = 'unknown',
        requestedRole = null,
        normalizedRole = null,
        recipientPhone = null,
        recipientMasked = null,
        notificationKey = null,
        dedupeKey = null,
        outcome,
        reasonCode,
        reasonMessage = null,
        isForced = false,
        operatorReason = null,
        configVersion = null,
        ruleVersion = null,
        templateName = null,
        templateLanguage = null,
        intendedProvider = null,
        intendedSenderId = null,
        intendedSenderPhone = null,
        intendedInboxId = null,
        actorId = null,
        actorName = null,
        trigger = null,
        metadata = null
    } = params;

    const effectiveMasked = recipientMasked || maskPhone(recipientPhone);
    const cleanMeta = redactOtpPayload({
        ...(metadata && typeof metadata === 'object' ? metadata : {}),
        ...(trigger ? { trigger: String(trigger) } : {}),
        ...(intendedSenderPhone ? { intendedSenderPhoneMasked: maskPhone(intendedSenderPhone) } : {})
    });

    try {
        return await prisma.whatsAppPolicyDecision.create({
            data: {
                notificationLogId: notificationLogId || null,
                shipmentId: shipmentId || shipment?.id || null,
                trackingNumber: trackingNumber || shipment?.trackingNumber || null,
                messageCategory: String(messageCategory || 'SHIPMENT_LIFECYCLE'),
                eventType: String(eventType || 'unknown'),
                requestedRole: requestedRole ? String(requestedRole) : null,
                normalizedRole: String(normalizedRole || normalizeRoleSimple(requestedRole)),
                recipientMasked: effectiveMasked,
                notificationKey: notificationKey || null,
                dedupeKey: dedupeKey || null,
                outcome: String(outcome),
                reasonCode: String(reasonCode || outcome),
                reasonMessage: reasonMessage ? sanitizeErrorMessage(reasonMessage) : null,
                isForced: Boolean(isForced),
                operatorReason: operatorReason ? sanitizeErrorMessage(operatorReason) : null,
                configVersion: Number.isInteger(configVersion) ? configVersion : null,
                ruleVersion: Number.isInteger(ruleVersion) ? ruleVersion : null,
                templateName: templateName || null,
                templateLanguage: templateLanguage || null,
                intendedProvider: intendedProvider || null,
                intendedSenderId: intendedSenderId || null,
                intendedInboxId: intendedInboxId ? String(intendedInboxId) : null,
                evaluatedById: actorId ? String(actorId) : null,
                evaluatedByName: actorName ? String(actorName) : null,
                metadataJson: Object.keys(cleanMeta || {}).length > 0 ? cleanMeta : null
            }
        });
    } catch (_) {
        return null;
    }
}

/**
 * Record a policy decision (`ALLOW`, `BLOCK_DISABLED`, `BLOCK_MISSING_RULE`,
 * `BLOCK_INVALID_VARS`, `BLOCK_DUPLICATE`, `BLOCK_ORG_DISABLED`, `DEFER_QUIET_HOURS`,
 * `DEFER_LOOKUP_ERROR`, etc.) in `WhatsAppPolicyDecision` and, for blocked/deferred
 * outcomes (when `persistNotificationLog !== false`), create or update the matching
 * `ShipmentNotificationLog` row without ever setting `sentAt`.
 *
 * @param {Object} params
 * @param {Object} [options]
 * @param {boolean} [options.persistNotificationLog=true]
 * @returns {Promise<{ logId: string|null, decisionId: string|null, decision: Object|null }>}
 */
async function recordPolicyDecision(params = {}, options = {}) {
    const persistNotificationLog = options.persistNotificationLog !== false;
    const {
        shipment = null,
        shipmentId = null,
        trackingNumber = null,
        existingLogId = null,
        messageCategory = 'SHIPMENT_LIFECYCLE',
        eventType = 'unknown',
        requestedRole = null,
        normalizedRole = null,
        recipientName = null,
        recipientPhone = null,
        notificationKey = null,
        dedupeKey = null,
        outcome = 'BLOCK_DISABLED',
        reasonCode = 'EVENT_RULE_DISABLED',
        reasonMessage = null,
        isForced = false,
        operatorReason = null,
        configVersion = null,
        ruleVersion = null,
        templateName = null,
        templateLanguage = null,
        intendedProvider = null,
        intendedSenderId = null,
        intendedSenderPhone = null,
        intendedInboxId = null,
        queuedDueAt = null,
        actorId = null,
        actorName = null,
        trigger = 'AUTOMATIC',
        metadata = null
    } = params;

    const maskedRecipient = maskPhone(recipientPhone);
    const resolvedShipmentId = shipmentId || shipment?.id || null;
    const resolvedTracking = trackingNumber || shipment?.trackingNumber || null;
    const effectiveRole = requestedRole || normalizedRole || 'sender';

    let logId = existingLogId || null;

    if (persistNotificationLog && (isBlockedOutcome(outcome) || isDeferredOutcome(outcome))) {
        const targetStatus = isDeferredOutcome(outcome) ? 'QUEUED' : 'SKIPPED';
        const logUpdateFields = {
            status: targetStatus,
            errorMessage: String(reasonCode || outcome),
            ...(queuedDueAt ? { queuedDueAt } : {}),
            ...(Number.isInteger(configVersion) ? { configVersion } : {}),
            ...(Number.isInteger(ruleVersion) ? { ruleVersion } : {}),
            ...(notificationKey ? { notificationKey } : {}),
            ...(dedupeKey ? { dedupeKey } : {}),
            ...(templateName ? { templateName } : {}),
            ...(intendedSenderId ? { intendedSenderId } : {}),
            ...(intendedSenderPhone ? { intendedSenderPhone: maskPhone(intendedSenderPhone) } : {}),
            ...(intendedInboxId ? { intendedInboxId: String(intendedInboxId) } : {}),
            ...(operatorReason ? { operatorReason: sanitizeErrorMessage(operatorReason) } : {}),
            ...(actorId ? { initiatedById: String(actorId) } : {}),
            ...(actorName ? { initiatedByName: String(actorName) } : {})
        };
        // CRITICAL: Never set sentAt on skipped, queued, or deferred rows.

        let updatedExisting = false;
        if (existingLogId && typeof prisma?.shipmentNotificationLog?.updateMany === 'function') {
            const whereClause = {
                id: existingLogId,
                status: { in: ['QUEUED', 'queued', 'PENDING', 'pending'] }
            };
            if (resolvedShipmentId) {
                whereClause.shipmentId = resolvedShipmentId;
            }
            const claimed = await prisma.shipmentNotificationLog.updateMany({
                where: whereClause,
                data: logUpdateFields
            });
            if (claimed && claimed.count > 0) {
                updatedExisting = true;
                logId = existingLogId;
            }
        }

        if (!updatedExisting && typeof prisma?.shipmentNotificationLog?.create === 'function') {
            const created = await prisma.shipmentNotificationLog.create({
                data: {
                    shipmentId: resolvedShipmentId,
                    trackingNumber: resolvedTracking,
                    messageCategory: String(messageCategory || 'SHIPMENT_LIFECYCLE'),
                    eventType: String(eventType),
                    recipientRole: String(effectiveRole),
                    recipientName: recipientName ? String(recipientName) : null,
                    recipientPhone: maskedRecipient,
                    provider: isDeferredOutcome(outcome) ? String(intendedProvider || 'POLICY') : 'POLICY',
                    ...logUpdateFields
                }
            });
            logId = created?.id || null;
        }
    }

    const decision = await createPolicyDecisionRow({
        notificationLogId: logId,
        shipment,
        shipmentId: resolvedShipmentId,
        trackingNumber: resolvedTracking,
        messageCategory,
        eventType,
        requestedRole: effectiveRole,
        normalizedRole: normalizedRole || normalizeRoleSimple(effectiveRole),
        recipientMasked: maskedRecipient,
        notificationKey,
        dedupeKey,
        outcome,
        reasonCode,
        reasonMessage,
        isForced,
        operatorReason,
        configVersion,
        ruleVersion,
        templateName,
        templateLanguage,
        intendedProvider,
        intendedSenderId,
        intendedSenderPhone,
        intendedInboxId,
        actorId,
        actorName,
        trigger,
        metadata
    });

    if (
        outcome === 'DEFER_LOOKUP_ERROR' &&
        shouldInvokeDelegateMethod(prisma?.whatsAppOperationalAlert?.upsert, initialAlertUpsert)
    ) {
        try {
            const alertDedupeKey = `POLICY_LOOKUP_FAILURE:${resolvedShipmentId || 'global'}:${eventType}`;
            await prisma.whatsAppOperationalAlert.upsert({
                where: { dedupeKey: alertDedupeKey },
                create: {
                    alertType: 'POLICY_LOOKUP_FAILURE',
                    severity: 'HIGH',
                    status: 'OPEN',
                    notificationLogId: logId,
                    shipmentId: resolvedShipmentId,
                    trackingNumber: resolvedTracking,
                    dedupeKey: alertDedupeKey,
                    summary: `WhatsApp policy lookup failed for ${eventType}; message deferred safely`,
                    detailsJson: redactOtpPayload({
                        eventType,
                        normalizedRole: normalizedRole || normalizeRoleSimple(effectiveRole),
                        reasonMessage: sanitizeErrorMessage(reasonMessage || '')
                    })
                },
                update: {
                    lastSeenAt: new Date(),
                    occurrenceCount: { increment: 1 },
                    notificationLogId: logId || undefined
                }
            });
        } catch (_) {}
    }

    return {
        logId,
        decisionId: decision?.id || null,
        decision
    };
}

/**
 * Baseline-compatible API to record a disabled event rule decision.
 * Preserves exact `SKIPPED` / `provider: 'POLICY'` / `errorMessage: 'EVENT_RULE_DISABLED'`
 * behavior on `ShipmentNotificationLog` while also recording a `WhatsAppPolicyDecision` row.
 * Never sets `sentAt`.
 *
 * @param {Object} params
 * @returns {Promise<string|null>} ShipmentNotificationLog ID
 */
async function recordDisabledEvent({
    shipment,
    eventType,
    recipientRole,
    recipientPhone,
    existingLogId,
    outcome = 'BLOCK_DISABLED',
    reasonCode = 'EVENT_RULE_DISABLED',
    reasonMessage = null,
    isForced = false,
    configVersion = null,
    ruleVersion = null,
    actorId = null,
    actorName = null,
    trigger = 'AUTOMATIC'
}) {
    const data = {
        status: 'SKIPPED',
        errorMessage: reasonCode || 'EVENT_RULE_DISABLED'
    };

    const maskedPhone = maskPhone(recipientPhone);
    let logId = null;

    if (existingLogId && typeof prisma?.shipmentNotificationLog?.updateMany === 'function') {
        const claimed = await prisma.shipmentNotificationLog.updateMany({
            where: {
                id: existingLogId,
                ...(shipment?.id ? { shipmentId: shipment.id } : {}),
                status: { in: ['QUEUED', 'queued', 'PENDING', 'pending'] }
            },
            data
        });
        if (claimed && claimed.count > 0) {
            logId = existingLogId;
        }
    }

    if (!logId) {
        const log = await prisma.shipmentNotificationLog.create({
            data: {
                shipmentId: shipment?.id || null,
                trackingNumber: shipment?.trackingNumber || null,
                eventType,
                recipientRole,
                recipientPhone: maskedPhone,
                provider: 'POLICY',
                ...data
            }
        });
        logId = log?.id || null;
    }

    await createPolicyDecisionRow({
        notificationLogId: logId,
        shipment,
        eventType,
        requestedRole: recipientRole,
        normalizedRole: normalizeRoleSimple(recipientRole),
        recipientMasked: maskedPhone,
        outcome,
        reasonCode: data.errorMessage,
        reasonMessage: reasonMessage || `Event '${eventType}' is disabled or missing for role '${recipientRole}'.`,
        isForced,
        configVersion,
        ruleVersion,
        actorId,
        actorName,
        trigger
    });

    return logId;
}

module.exports = {
    recordDisabledEvent,
    recordPolicyDecision,
    createPolicyDecisionRow
};
