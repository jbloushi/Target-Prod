const os = require('os');
const { randomUUID } = require('crypto');
const { prisma } = require('../config/database');
const {
    maskPhone,
    redactOtpPayload,
    sanitizeErrorMessage
} = require('../utils/whatsappRedaction.util');

const ACCEPTED_SEND_STATUSES = [
    'ACCEPTED',
    'accepted',
    'SUBMITTED',
    'submitted',
    'SENT',
    'sent',
    'DELIVERED',
    'delivered',
    'READ',
    'read'
];

function generateOwnerId(prefix = 'worker') {
    return `${prefix}:${os.hostname()}:${process.pid}:${randomUUID()}`;
}

function normalizePhoneDigits(phone) {
    if (!phone) return '';
    return String(phone).replace(/\D/g, '');
}

function phonesConflict(intendedPhone, confirmedPhone) {
    if (!intendedPhone || !confirmedPhone) return false;
    const a = String(intendedPhone).trim();
    const b = String(confirmedPhone).trim();
    if (!a || !b) return false;
    const aDigits = normalizePhoneDigits(a);
    const bDigits = normalizePhoneDigits(b);
    if (!aDigits || !bDigits) return false;
    if (a.includes('*') || b.includes('*')) {
        return aDigits.slice(-4) !== bDigits.slice(-4);
    }
    return aDigits !== bDigits;
}

function detectSenderMismatch(intended = {}, confirmed = {}) {
    const reasons = [];

    if (intended.inboxId && confirmed.inboxId) {
        if (String(intended.inboxId).trim() !== String(confirmed.inboxId).trim()) {
            reasons.push(`inboxId mismatch (intended=${intended.inboxId}, confirmed=${confirmed.inboxId})`);
        }
    }

    if (intended.senderId && confirmed.senderId) {
        if (String(intended.senderId).trim() !== String(confirmed.senderId).trim()) {
            reasons.push(`senderId mismatch (intended=${intended.senderId}, confirmed=${confirmed.senderId})`);
        }
    }

    if (phonesConflict(intended.senderPhone, confirmed.senderPhone)) {
        reasons.push(
            `senderPhone mismatch (intended=${maskPhone(intended.senderPhone)}, confirmed=${maskPhone(confirmed.senderPhone)})`
        );
    }

    return {
        mismatch: reasons.length > 0,
        reasons
    };
}

async function raiseOperationalAlert({
    alertType,
    severity = 'HIGH',
    notificationLogId = null,
    shipmentId = null,
    trackingNumber = null,
    dedupeKey,
    summary,
    details = null
}) {
    if (!prisma?.whatsAppOperationalAlert) return null;

    const cleanDetails = details ? redactOtpPayload(details) : null;
    const cleanSummary = sanitizeErrorMessage(summary || alertType).slice(0, 500);

    try {
        if (dedupeKey && typeof prisma.whatsAppOperationalAlert.upsert === 'function') {
            return await prisma.whatsAppOperationalAlert.upsert({
                where: { dedupeKey },
                create: {
                    alertType,
                    severity,
                    status: 'OPEN',
                    notificationLogId,
                    shipmentId,
                    trackingNumber,
                    dedupeKey,
                    summary: cleanSummary,
                    detailsJson: cleanDetails
                },
                update: {
                    lastSeenAt: new Date(),
                    occurrenceCount: { increment: 1 },
                    severity,
                    status: 'OPEN',
                    summary: cleanSummary,
                    ...(cleanDetails ? { detailsJson: cleanDetails } : {})
                }
            });
        }

        if (typeof prisma.whatsAppOperationalAlert.create === 'function') {
            return await prisma.whatsAppOperationalAlert.create({
                data: {
                    alertType,
                    severity,
                    status: 'OPEN',
                    notificationLogId,
                    shipmentId,
                    trackingNumber,
                    dedupeKey: dedupeKey || null,
                    summary: cleanSummary,
                    detailsJson: cleanDetails
                }
            });
        }
    } catch (_) {
        return null;
    }

    return null;
}

/**
 * Acquire an atomic distributed queue lease in `WhatsAppQueueLease`.
 * Safely reclaims expired leases using `create` + conditional `updateMany`
 * so concurrent workers cannot both hold the same lease.
 */
async function acquireQueueLease({ lockKey, ownerId, ttlMs = 60000, metadata = null } = {}) {
    if (!lockKey) {
        throw new Error('lockKey is required to acquire a WhatsApp queue lease');
    }

    const effectiveOwner = ownerId || generateOwnerId('queue');
    if (!prisma?.whatsAppQueueLease) {
        return { acquired: true, lockKey, ownerId: effectiveOwner, unavailable: true };
    }

    const now = new Date();
    const lockedUntil = new Date(now.getTime() + Math.max(1000, Number(ttlMs) || 60000));
    const cleanMeta = metadata ? redactOtpPayload(metadata) : undefined;

    try {
        await prisma.whatsAppQueueLease.create({
            data: {
                lockKey,
                ownerId: effectiveOwner,
                lockedUntil,
                ...(cleanMeta !== undefined ? { metadata: cleanMeta } : {})
            }
        });
        return { acquired: true, lockKey, ownerId: effectiveOwner, lockedUntil };
    } catch (_) {
        const renewed = await prisma.whatsAppQueueLease.updateMany({
            where: {
                lockKey,
                OR: [
                    { lockedUntil: { lt: now } },
                    { ownerId: effectiveOwner }
                ]
            },
            data: {
                ownerId: effectiveOwner,
                lockedUntil,
                ...(cleanMeta !== undefined ? { metadata: cleanMeta } : {})
            }
        });

        const acquired = (renewed?.count || 0) === 1;
        return {
            acquired,
            lockKey,
            ownerId: effectiveOwner,
            lockedUntil: acquired ? lockedUntil : null
        };
    }
}

/**
 * Release a queue lease held by `ownerId`.
 */
async function releaseQueueLease({ lockKey, ownerId } = {}) {
    if (!lockKey || !ownerId || !prisma?.whatsAppQueueLease?.deleteMany) {
        return { released: false, count: 0 };
    }

    const result = await prisma.whatsAppQueueLease.deleteMany({
        where: { lockKey, ownerId }
    });
    const count = result?.count || 0;
    return { released: count > 0, count };
}

/**
 * Atomically claim a row-level lease on `ShipmentNotificationLog`
 * (`leaseOwner`, `leaseExpiresAt`) so concurrent drainers/manual dispatchers
 * cannot process the same notification row simultaneously.
 */
async function claimNotificationRowLease({ logId, ownerId, ttlMs = 60000 } = {}) {
    if (!logId) {
        throw new Error('logId is required to claim a notification row lease');
    }

    const effectiveOwner = ownerId || generateOwnerId('row');
    if (!prisma?.shipmentNotificationLog?.updateMany) {
        return { claimed: true, acquired: true, logId, ownerId: effectiveOwner, unavailable: true };
    }

    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + Math.max(1000, Number(ttlMs) || 60000));

    const result = await prisma.shipmentNotificationLog.updateMany({
        where: {
            id: logId,
            OR: [
                { leaseOwner: null },
                { leaseExpiresAt: null },
                { leaseExpiresAt: { lt: now } },
                { leaseOwner: effectiveOwner }
            ]
        },
        data: {
            leaseOwner: effectiveOwner,
            leaseExpiresAt
        }
    });

    const claimed = (result?.count || 0) > 0;
    return {
        claimed,
        acquired: claimed,
        logId,
        ownerId: effectiveOwner,
        leaseExpiresAt: claimed ? leaseExpiresAt : null
    };
}

/**
 * Release a row-level lease on `ShipmentNotificationLog` if held by `ownerId`.
 */
async function releaseNotificationRowLease({ logId, ownerId } = {}) {
    if (!logId || !ownerId || !prisma?.shipmentNotificationLog?.updateMany) {
        return { released: false, count: 0 };
    }

    const result = await prisma.shipmentNotificationLog.updateMany({
        where: { id: logId, leaseOwner: ownerId },
        data: { leaseOwner: null, leaseExpiresAt: null }
    });
    const count = result?.count || 0;
    return { released: count > 0, count };
}

/**
 * Check if an accepted, submitted, sent, delivered, or read submission
 * already exists for the given `notificationKey` (or `dedupeKey`).
 */
async function hasDuplicateAcceptedSend({ notificationKey, dedupeKey = null, excludeLogId = null } = {}) {
    if (!prisma?.shipmentNotificationLog?.findFirst) {
        return { duplicate: false, existingLog: null };
    }

    if (!notificationKey && !dedupeKey) {
        return { duplicate: false, existingLog: null };
    }

    const where = {
        status: { in: ACCEPTED_SEND_STATUSES },
        ...(notificationKey ? { notificationKey } : { dedupeKey }),
        ...(excludeLogId ? { id: { not: excludeLogId } } : {})
    };

    const existing = await prisma.shipmentNotificationLog.findFirst({
        where,
        orderBy: { createdAt: 'desc' }
    });

    return {
        duplicate: Boolean(existing),
        existingLog: existing || null
    };
}

/**
 * Create an immutable `WhatsAppDispatchAttempt` with the next `attemptNumber` (`1, 2, ...`).
 */
async function beginDispatchAttempt({
    notificationLogId,
    provider,
    intendedSender = null,
    templateName = null,
    language = null,
    recipientPhone = null,
    requestJson = null,
    fallbackApprovalId = null
} = {}) {
    if (!notificationLogId) {
        throw new Error('notificationLogId is required to begin a dispatch attempt');
    }

    if (!prisma?.whatsAppDispatchAttempt?.create) {
        return null;
    }

    let nextAttemptNumber = 1;
    if (typeof prisma.whatsAppDispatchAttempt.findFirst === 'function') {
        const lastAttempt = await prisma.whatsAppDispatchAttempt.findFirst({
            where: { notificationLogId },
            orderBy: { attemptNumber: 'desc' },
            select: { attemptNumber: true }
        });
        if (lastAttempt && Number.isInteger(lastAttempt.attemptNumber)) {
            nextAttemptNumber = lastAttempt.attemptNumber + 1;
        }
    }

    const intendedSenderId = intendedSender?.senderId || intendedSender?.id || null;
    const intendedSenderPhoneRaw = intendedSender?.senderPhone || intendedSender?.phone || null;
    const intendedInboxId = intendedSender?.inboxId ? String(intendedSender.inboxId) : null;

    const data = {
        notificationLogId,
        attemptNumber: nextAttemptNumber,
        provider: String(provider || 'CHATWOOT').toUpperCase(),
        templateName: templateName || null,
        templateLanguage: language || null,
        recipientMasked: recipientPhone ? maskPhone(recipientPhone) : null,
        intendedSenderId: intendedSenderId ? String(intendedSenderId) : null,
        intendedSenderPhone: intendedSenderPhoneRaw ? maskPhone(intendedSenderPhoneRaw) : null,
        intendedInboxId,
        fallbackApprovalId: fallbackApprovalId || null,
        requestRedactedJson: requestJson ? redactOtpPayload(requestJson) : null,
        status: 'DISPATCHING',
        startedAt: new Date()
    };

    try {
        return await prisma.whatsAppDispatchAttempt.create({ data });
    } catch (err) {
        if (err?.code === 'P2002' && typeof prisma.whatsAppDispatchAttempt.findFirst === 'function') {
            const latest = await prisma.whatsAppDispatchAttempt.findFirst({
                where: { notificationLogId },
                orderBy: { attemptNumber: 'desc' },
                select: { attemptNumber: true }
            });
            data.attemptNumber = (latest?.attemptNumber || nextAttemptNumber) + 1;
            return await prisma.whatsAppDispatchAttempt.create({ data });
        }
        throw err;
    }
}

/**
 * Complete a dispatch attempt and update `ShipmentNotificationLog`:
 * - Redacts secrets/OTPs before persisting `responseJson`/`errorMessage`.
 * - Sets `sentAt` and `acceptedAt` ONLY when provider accepted (`ACCEPTED` or `SUBMITTED`).
 * - Keeps `chatwootMessageId`, `providerMessageId`, `intended*`, and `confirmed*` separate.
 * - Compares intended vs confirmed sender/inbox; flags `senderMismatch` + creates `UNEXPECTED_SENDER` alert.
 * - Checks for duplicate accepted sends on `notificationKey`; creates `SUSPECTED_DUPLICATE` alert.
 */
async function completeDispatchAttempt({
    attemptId = null,
    notificationLogId,
    status,
    confirmedSender = null,
    providerMessageId = null,
    chatwootMessageId = null,
    chatwootSourceId = null,
    chatwootConversationId = null,
    httpStatus = null,
    errorCode = null,
    responseJson = null,
    errorMessage = null
} = {}) {
    const normalizedStatus = String(status || 'FAILED').trim().toUpperCase();
    const isAccepted = normalizedStatus === 'ACCEPTED' || normalizedStatus === 'SUBMITTED';
    const isFailed = normalizedStatus === 'FAILED';
    const now = new Date();

    const redactedResponse = responseJson !== undefined && responseJson !== null
        ? redactOtpPayload(responseJson)
        : null;
    const sanitizedError = errorMessage ? sanitizeErrorMessage(errorMessage) : null;

    const confirmedSenderId = confirmedSender?.senderId || confirmedSender?.id || null;
    const confirmedSenderPhoneRaw = confirmedSender?.senderPhone || confirmedSender?.phone || null;
    const confirmedSenderPhone = confirmedSenderPhoneRaw ? maskPhone(confirmedSenderPhoneRaw) : null;
    const confirmedInboxId = confirmedSender?.inboxId ? String(confirmedSender.inboxId) : null;

    let existingAttempt = null;
    if (attemptId && prisma?.whatsAppDispatchAttempt?.findUnique) {
        existingAttempt = await prisma.whatsAppDispatchAttempt.findUnique({
            where: { id: attemptId }
        }).catch(() => null);
    }

    let existingLog = null;
    if (notificationLogId && prisma?.shipmentNotificationLog?.findUnique) {
        existingLog = await prisma.shipmentNotificationLog.findUnique({
            where: { id: notificationLogId }
        }).catch(() => null);
    }

    const intended = {
        senderId: existingAttempt?.intendedSenderId || existingLog?.intendedSenderId || null,
        senderPhone: existingAttempt?.intendedSenderPhone || existingLog?.intendedSenderPhone || null,
        inboxId: existingAttempt?.intendedInboxId || existingLog?.intendedInboxId || null
    };

    const confirmed = {
        senderId: confirmedSenderId ? String(confirmedSenderId) : null,
        senderPhone: confirmedSenderPhone,
        inboxId: confirmedInboxId
    };

    const mismatchCheck = detectSenderMismatch(intended, confirmed);

    let updatedAttempt = null;
    if (attemptId && prisma?.whatsAppDispatchAttempt?.update) {
        updatedAttempt = await prisma.whatsAppDispatchAttempt.update({
            where: { id: attemptId },
            data: {
                status: normalizedStatus,
                confirmedSenderId: confirmed.senderId,
                confirmedSenderPhone: confirmed.senderPhone,
                confirmedInboxId: confirmed.inboxId,
                senderMismatch: mismatchCheck.mismatch,
                providerMessageId: providerMessageId ? String(providerMessageId) : null,
                chatwootMessageId: chatwootMessageId ? String(chatwootMessageId) : null,
                chatwootConversationId: chatwootConversationId ? String(chatwootConversationId) : null,
                httpStatus: Number.isInteger(httpStatus) ? httpStatus : null,
                errorCode: errorCode ? String(errorCode) : null,
                errorMessage: sanitizedError,
                responseRedactedJson: redactedResponse,
                completedAt: now
            }
        });
    }

    let updatedLog = null;
    if (notificationLogId && prisma?.shipmentNotificationLog?.update) {
        const logData = {
            status: normalizedStatus,
            ...(confirmed.senderId ? { confirmedSenderId: confirmed.senderId } : {}),
            ...(confirmed.senderPhone ? { confirmedSenderPhone: confirmed.senderPhone } : {}),
            ...(confirmed.inboxId ? { confirmedInboxId: confirmed.inboxId } : {}),
            ...(mismatchCheck.mismatch ? { senderMismatch: true } : {}),
            ...(providerMessageId ? { providerMessageId: String(providerMessageId) } : {}),
            ...(chatwootMessageId ? { chatwootMessageId: String(chatwootMessageId) } : {}),
            ...(chatwootSourceId ? { chatwootSourceId: String(chatwootSourceId) } : {}),
            ...(chatwootConversationId ? { chatwootConversationId: String(chatwootConversationId) } : {}),
            ...(redactedResponse !== null ? { responseJson: redactedResponse } : {}),
            ...(sanitizedError !== null ? { errorMessage: sanitizedError } : {}),
            ...(isAccepted ? { sentAt: now, acceptedAt: now, receiptState: 'ACCEPTED' } : {}),
            ...(isFailed ? { failedAt: now } : {})
        };

        updatedLog = await prisma.shipmentNotificationLog.update({
            where: { id: notificationLogId },
            data: logData
        });
    }

    const alerts = [];
    const effectiveLog = updatedLog || existingLog;

    if (mismatchCheck.mismatch) {
        const alert = await raiseOperationalAlert({
            alertType: 'UNEXPECTED_SENDER',
            severity: 'CRITICAL',
            notificationLogId: notificationLogId || effectiveLog?.id || null,
            shipmentId: effectiveLog?.shipmentId || null,
            trackingNumber: effectiveLog?.trackingNumber || null,
            dedupeKey: `UNEXPECTED_SENDER:${notificationLogId || attemptId || 'unknown'}:${attemptId || 'log'}`,
            summary: `WhatsApp sender mismatch detected: ${mismatchCheck.reasons.join('; ')}`,
            details: {
                attemptId,
                intended,
                confirmed,
                reasons: mismatchCheck.reasons
            }
        });
        if (alert) alerts.push(alert);
    }

    if (isAccepted && effectiveLog?.notificationKey) {
        const dup = await hasDuplicateAcceptedSend({
            notificationKey: effectiveLog.notificationKey,
            excludeLogId: effectiveLog.id
        });
        if (dup.duplicate) {
            const alert = await raiseOperationalAlert({
                alertType: 'SUSPECTED_DUPLICATE',
                severity: 'CRITICAL',
                notificationLogId: effectiveLog.id,
                shipmentId: effectiveLog.shipmentId || null,
                trackingNumber: effectiveLog.trackingNumber || null,
                dedupeKey: `SUSPECTED_DUPLICATE:${effectiveLog.notificationKey}:${effectiveLog.id}`,
                summary: `Suspected duplicate accepted WhatsApp send for key ${effectiveLog.notificationKey}`,
                details: {
                    notificationKey: effectiveLog.notificationKey,
                    attemptId,
                    duplicateOfLogId: dup.existingLog?.id || null
                }
            });
            if (alert) alerts.push(alert);
        }
    }

    return {
        attempt: updatedAttempt,
        log: updatedLog,
        senderMismatch: mismatchCheck.mismatch,
        alerts
    };
}

/**
 * Reconcile an ambiguous timeout or interrupted submission BEFORE any retry.
 * - `providerLookupFn` confirms accepted -> `RECONCILED_ACCEPTED`, updates log to accepted (prevents retry).
 * - `providerLookupFn` confirms definitely not sent -> `RECONCILED_NOT_SENT` (safe to retry).
 * - Otherwise (no lookup or inconclusive) -> `UNRESOLVED_REVIEW`, marks `needsOperatorReview = true`,
 *   sets `reviewReason`, and raises an `OPEN` `AMBIGUOUS_TIMEOUT` alert (`HIGH`).
 */
async function reconcileAmbiguousTimeout({
    notificationLogId = null,
    attemptId = null,
    provider = null,
    providerLookupFn = null,
    errorMessage = null
} = {}) {
    const now = new Date();
    let existingAttempt = null;
    if (attemptId && prisma?.whatsAppDispatchAttempt?.findUnique) {
        existingAttempt = await prisma.whatsAppDispatchAttempt.findUnique({
            where: { id: attemptId }
        }).catch(() => null);
    }

    let existingLog = null;
    const effectiveLogId = notificationLogId || existingAttempt?.notificationLogId || null;
    if (effectiveLogId && prisma?.shipmentNotificationLog?.findUnique) {
        existingLog = await prisma.shipmentNotificationLog.findUnique({
            where: { id: effectiveLogId }
        }).catch(() => null);
    }

    let lookupResult = null;
    let lookupError = null;
    if (typeof providerLookupFn === 'function') {
        try {
            lookupResult = await providerLookupFn({
                notificationLogId: effectiveLogId,
                attemptId,
                provider: provider || existingAttempt?.provider || existingLog?.provider || null,
                attempt: existingAttempt,
                log: existingLog
            });
        } catch (err) {
            lookupError = sanitizeErrorMessage(err);
        }
    }

    const lookupStatus = String(lookupResult?.status || '').trim().toUpperCase();
    const confirmedAccepted = Boolean(
        lookupResult && (
            lookupResult.accepted === true ||
            lookupResult.sent === true ||
            lookupStatus === 'ACCEPTED' ||
            lookupStatus === 'SUBMITTED' ||
            lookupStatus === 'SENT' ||
            lookupStatus === 'DELIVERED' ||
            lookupStatus === 'READ'
        )
    );
    const confirmedNotSent = Boolean(
        !confirmedAccepted &&
        lookupResult && (
            lookupResult.notSent === true ||
            lookupResult.definitelyNotSent === true ||
            lookupStatus === 'NOT_SENT'
        )
    );

    if (confirmedAccepted) {
        const evidence = redactOtpPayload(lookupResult);
        let updatedAttempt = null;
        if (attemptId && prisma?.whatsAppDispatchAttempt?.update) {
            updatedAttempt = await prisma.whatsAppDispatchAttempt.update({
                where: { id: attemptId },
                data: {
                    status: 'RECONCILED_ACCEPTED',
                    reconciledAt: now,
                    completedAt: now,
                    reconciliationEvidence: evidence,
                    ...(lookupResult.providerMessageId ? { providerMessageId: String(lookupResult.providerMessageId) } : {}),
                    ...(lookupResult.chatwootMessageId ? { chatwootMessageId: String(lookupResult.chatwootMessageId) } : {})
                }
            });
        }

        let updatedLog = null;
        if (effectiveLogId && prisma?.shipmentNotificationLog?.update) {
            updatedLog = await prisma.shipmentNotificationLog.update({
                where: { id: effectiveLogId },
                data: {
                    status: 'ACCEPTED',
                    acceptedAt: now,
                    sentAt: now,
                    receiptState: 'ACCEPTED',
                    needsOperatorReview: false,
                    reviewReason: null,
                    ...(lookupResult.providerMessageId ? { providerMessageId: String(lookupResult.providerMessageId) } : {}),
                    ...(lookupResult.chatwootMessageId ? { chatwootMessageId: String(lookupResult.chatwootMessageId) } : {})
                }
            });
        }

        return {
            status: 'RECONCILED_ACCEPTED',
            accepted: true,
            canRetry: false,
            needsOperatorReview: false,
            attempt: updatedAttempt,
            log: updatedLog
        };
    }

    if (confirmedNotSent) {
        const evidence = redactOtpPayload(lookupResult);
        let updatedAttempt = null;
        if (attemptId && prisma?.whatsAppDispatchAttempt?.update) {
            updatedAttempt = await prisma.whatsAppDispatchAttempt.update({
                where: { id: attemptId },
                data: {
                    status: 'RECONCILED_NOT_SENT',
                    reconciledAt: now,
                    completedAt: now,
                    reconciliationEvidence: evidence
                }
            });
        }

        return {
            status: 'RECONCILED_NOT_SENT',
            accepted: false,
            canRetry: true,
            needsOperatorReview: false,
            attempt: updatedAttempt,
            log: existingLog
        };
    }

    // Inconclusive or no lookup function -> UNRESOLVED_REVIEW + alert (never retry blindly)
    const reviewReason = sanitizeErrorMessage(
        lookupError
        || lookupResult?.reason
        || errorMessage
        || 'Ambiguous timeout or interrupted dispatch; provider state could not be confirmed.'
    );
    const evidence = redactOtpPayload(
        lookupResult || {
            inconclusive: true,
            lookupProvided: typeof providerLookupFn === 'function',
            ...(lookupError ? { lookupError } : {}),
            ...(errorMessage ? { errorMessage: sanitizeErrorMessage(errorMessage) } : {})
        }
    );

    let updatedAttempt = null;
    if (attemptId && prisma?.whatsAppDispatchAttempt?.update) {
        updatedAttempt = await prisma.whatsAppDispatchAttempt.update({
            where: { id: attemptId },
            data: {
                status: 'UNRESOLVED_REVIEW',
                reconciledAt: now,
                completedAt: now,
                reconciliationEvidence: evidence,
                errorMessage: reviewReason
            }
        });
    }

    let updatedLog = null;
    if (effectiveLogId && prisma?.shipmentNotificationLog?.update) {
        updatedLog = await prisma.shipmentNotificationLog.update({
            where: { id: effectiveLogId },
            data: {
                needsOperatorReview: true,
                reviewReason,
                errorMessage: reviewReason
            }
        });
    }

    const alert = await raiseOperationalAlert({
        alertType: 'AMBIGUOUS_TIMEOUT',
        severity: 'HIGH',
        notificationLogId: effectiveLogId,
        shipmentId: existingLog?.shipmentId || null,
        trackingNumber: existingLog?.trackingNumber || null,
        dedupeKey: `AMBIGUOUS_TIMEOUT:${attemptId || effectiveLogId || randomUUID()}`,
        summary: `Ambiguous WhatsApp dispatch timeout requires operator review: ${reviewReason}`,
        details: {
            attemptId,
            provider: provider || existingAttempt?.provider || existingLog?.provider || null,
            evidence
        }
    });

    return {
        status: 'UNRESOLVED_REVIEW',
        accepted: false,
        canRetry: false,
        needsOperatorReview: true,
        reviewReason,
        attempt: updatedAttempt,
        log: updatedLog,
        alert
    };
}

module.exports = {
    acquireQueueLease,
    releaseQueueLease,
    claimNotificationRowLease,
    releaseNotificationRowLease,
    beginDispatchAttempt,
    completeDispatchAttempt,
    reconcileAmbiguousTimeout,
    hasDuplicateAcceptedSend
};
