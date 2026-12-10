const { prisma } = require('../config/database');
const {
    maskPhone,
    redactOtpPayload,
    sanitizeErrorMessage
} = require('../utils/whatsappRedaction.util');

function createHttpError(message, statusCode = 400, code = null) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.status = statusCode;
    if (code) err.code = code;
    return err;
}

function formatMaskedNotificationSummary(log) {
    if (!log) return null;
    return {
        id: log.id,
        shipmentId: log.shipmentId || null,
        trackingNumber: log.trackingNumber || null,
        messageCategory: log.messageCategory || null,
        eventType: log.eventType || null,
        recipientRole: log.recipientRole || null,
        recipientName: log.recipientName || null,
        recipientPhoneMasked: maskPhone(log.recipientPhone),
        provider: log.provider || null,
        templateName: log.templateName || null,
        status: log.status || null,
        createdAt: log.createdAt || null
    };
}

function formatFallbackApproval(record) {
    if (!record) return null;
    return {
        id: record.id,
        notificationLogId: record.notificationLogId,
        status: record.status,
        previousAttemptId: record.previousAttemptId || null,
        previousAttemptEvidence: record.previousAttemptEvidence
            ? redactOtpPayload(record.previousAttemptEvidence)
            : null,
        requestedProvider: record.requestedProvider,
        requestedSenderId: record.requestedSenderId || null,
        requestedSenderPhoneMasked: maskPhone(record.requestedSenderPhone),
        requestedInboxId: record.requestedInboxId || null,
        chosenProvider: record.chosenProvider || null,
        chosenSenderId: record.chosenSenderId || null,
        chosenSenderPhoneMasked: maskPhone(record.chosenSenderPhone),
        chosenInboxId: record.chosenInboxId || null,
        requestReason: record.requestReason || null,
        decisionReason: record.decisionReason || null,
        requestedById: record.requestedById || null,
        requestedByName: record.requestedByName || null,
        approvedById: record.approvedById || null,
        approvedByName: record.approvedByName || null,
        decidedAt: record.decidedAt || null,
        executedAt: record.executedAt || null,
        expiresAt: record.expiresAt || null,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        notificationSummary: formatMaskedNotificationSummary(record.notificationLog)
    };
}

/**
 * Create an explicit `PENDING` operator fallback approval task instead of
 * performing silent automatic provider failover.
 */
async function createPendingFallback({
    notificationLogId,
    previousAttemptId = null,
    previousAttemptEvidence = null,
    requestedProvider,
    requestedSenderId = null,
    requestedSenderPhone = null,
    requestedInboxId = null,
    requestReason = null,
    requestedById = null,
    requestedByName = null,
    expiresAt = null
} = {}) {
    if (!notificationLogId) {
        throw createHttpError('notificationLogId is required to create a fallback approval task.', 400, 'MISSING_NOTIFICATION_LOG_ID');
    }
    if (!requestedProvider || !String(requestedProvider).trim()) {
        throw createHttpError('requestedProvider is required to create a fallback approval task.', 400, 'MISSING_REQUESTED_PROVIDER');
    }

    const cleanEvidence = previousAttemptEvidence !== null && previousAttemptEvidence !== undefined
        ? redactOtpPayload(previousAttemptEvidence)
        : null;
    const cleanReason = requestReason ? sanitizeErrorMessage(requestReason) : null;

    const created = await prisma.whatsAppFallbackApproval.create({
        data: {
            notificationLogId,
            status: 'PENDING',
            previousAttemptId: previousAttemptId || null,
            previousAttemptEvidence: cleanEvidence,
            requestedProvider: String(requestedProvider).trim().toUpperCase(),
            requestedSenderId: requestedSenderId ? String(requestedSenderId).trim() : null,
            requestedSenderPhone: requestedSenderPhone ? maskPhone(requestedSenderPhone) : null,
            requestedInboxId: requestedInboxId ? String(requestedInboxId).trim() : null,
            requestReason: cleanReason,
            requestedById: requestedById ? String(requestedById) : null,
            requestedByName: requestedByName ? String(requestedByName) : null,
            expiresAt: expiresAt || null
        }
    });

    return formatFallbackApproval(created);
}

/**
 * List fallback approval tasks with redacted previous attempt evidence and
 * masked notification summaries.
 */
async function listFallbackApprovals({ status = null, limit = 50, offset = 0 } = {}) {
    const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 200);
    const safeOffset = Math.max(0, Number(offset) || 0);
    const where = status ? { status: String(status).trim().toUpperCase() } : {};

    const [rows, total] = await Promise.all([
        prisma.whatsAppFallbackApproval.findMany({
            where,
            take: safeLimit,
            skip: safeOffset,
            orderBy: { createdAt: 'desc' },
            include: {
                notificationLog: {
                    select: {
                        id: true,
                        shipmentId: true,
                        trackingNumber: true,
                        messageCategory: true,
                        eventType: true,
                        recipientRole: true,
                        recipientName: true,
                        recipientPhone: true,
                        provider: true,
                        templateName: true,
                        status: true,
                        createdAt: true
                    }
                }
            }
        }),
        typeof prisma.whatsAppFallbackApproval.count === 'function'
            ? prisma.whatsAppFallbackApproval.count({ where })
            : Promise.resolve(null)
    ]);

    const items = (rows || []).map(formatFallbackApproval);
    return {
        items,
        total: total !== null ? total : items.length,
        limit: safeLimit,
        offset: safeOffset
    };
}

/**
 * Approve a `PENDING` fallback task with explicit operator reason, chosen provider,
 * and chosen sender ID.
 */
async function approveFallback({
    approvalId,
    actorId = null,
    actorName = null,
    chosenProvider,
    chosenSenderId,
    chosenSenderPhone = null,
    chosenInboxId = null,
    decisionReason
} = {}) {
    if (!approvalId) {
        throw createHttpError('approvalId is required.', 400, 'MISSING_APPROVAL_ID');
    }

    const cleanReason = String(decisionReason || '').trim();
    if (!cleanReason) {
        throw createHttpError('decisionReason is required to approve a fallback.', 400, 'DECISION_REASON_REQUIRED');
    }

    const cleanProvider = String(chosenProvider || '').trim().toUpperCase();
    if (!cleanProvider) {
        throw createHttpError('chosenProvider is required to approve a fallback.', 400, 'CHOSEN_PROVIDER_REQUIRED');
    }

    const cleanSenderId = String(chosenSenderId || '').trim();
    if (!cleanSenderId) {
        throw createHttpError('chosenSenderId is required to approve a fallback.', 400, 'CHOSEN_SENDER_REQUIRED');
    }

    const existing = await prisma.whatsAppFallbackApproval.findUnique({
        where: { id: approvalId }
    });
    if (!existing) {
        throw createHttpError('Fallback approval task not found.', 404, 'FALLBACK_APPROVAL_NOT_FOUND');
    }
    if (existing.status !== 'PENDING') {
        throw createHttpError(
            `Fallback approval task is '${existing.status}' and cannot be approved.`,
            409,
            'INVALID_APPROVAL_STATE'
        );
    }

    const updated = await prisma.whatsAppFallbackApproval.update({
        where: { id: approvalId },
        data: {
            status: 'APPROVED',
            chosenProvider: cleanProvider,
            chosenSenderId: cleanSenderId,
            chosenSenderPhone: chosenSenderPhone ? maskPhone(chosenSenderPhone) : null,
            chosenInboxId: chosenInboxId ? String(chosenInboxId).trim() : null,
            decisionReason: sanitizeErrorMessage(cleanReason),
            approvedById: actorId ? String(actorId) : null,
            approvedByName: actorName ? String(actorName) : null,
            decidedAt: new Date()
        }
    });

    return formatFallbackApproval(updated);
}

/**
 * Reject a `PENDING` fallback task with an explicit operator reason.
 */
async function rejectFallback({
    approvalId,
    actorId = null,
    actorName = null,
    decisionReason
} = {}) {
    if (!approvalId) {
        throw createHttpError('approvalId is required.', 400, 'MISSING_APPROVAL_ID');
    }

    const cleanReason = String(decisionReason || '').trim();
    if (!cleanReason) {
        throw createHttpError('decisionReason is required to reject a fallback.', 400, 'DECISION_REASON_REQUIRED');
    }

    const existing = await prisma.whatsAppFallbackApproval.findUnique({
        where: { id: approvalId }
    });
    if (!existing) {
        throw createHttpError('Fallback approval task not found.', 404, 'FALLBACK_APPROVAL_NOT_FOUND');
    }
    if (existing.status !== 'PENDING') {
        throw createHttpError(
            `Fallback approval task is '${existing.status}' and cannot be rejected.`,
            409,
            'INVALID_APPROVAL_STATE'
        );
    }

    const updated = await prisma.whatsAppFallbackApproval.update({
        where: { id: approvalId },
        data: {
            status: 'REJECTED',
            decisionReason: sanitizeErrorMessage(cleanReason),
            approvedById: actorId ? String(actorId) : null,
            approvedByName: actorName ? String(actorName) : null,
            decidedAt: new Date()
        }
    });

    return formatFallbackApproval(updated);
}

/**
 * Mark an `APPROVED` fallback task as `EXECUTED` after the operator-approved
 * dispatch attempt is created/executed.
 */
async function markFallbackExecuted({ approvalId, attemptId = null } = {}) {
    if (!approvalId) {
        throw createHttpError('approvalId is required.', 400, 'MISSING_APPROVAL_ID');
    }

    const existing = await prisma.whatsAppFallbackApproval.findUnique({
        where: { id: approvalId }
    });
    if (!existing) {
        throw createHttpError('Fallback approval task not found.', 404, 'FALLBACK_APPROVAL_NOT_FOUND');
    }
    if (existing.status !== 'APPROVED') {
        throw createHttpError(
            `Fallback approval task is '${existing.status}' and must be APPROVED before marking EXECUTED.`,
            409,
            'INVALID_APPROVAL_STATE'
        );
    }

    const updated = await prisma.whatsAppFallbackApproval.update({
        where: { id: approvalId },
        data: {
            status: 'EXECUTED',
            executedAt: new Date()
        }
    });

    if (attemptId && prisma?.whatsAppDispatchAttempt?.update) {
        await prisma.whatsAppDispatchAttempt.update({
            where: { id: attemptId },
            data: { fallbackApprovalId: approvalId }
        }).catch(() => null);
    }

    return formatFallbackApproval(updated);
}

module.exports = {
    createPendingFallback,
    listFallbackApprovals,
    approveFallback,
    rejectFallback,
    markFallbackExecuted
};
