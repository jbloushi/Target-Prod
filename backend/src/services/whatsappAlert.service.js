const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const { redactOtpPayload, sanitizeErrorMessage } = require('../utils/whatsappRedaction.util');

const DEFAULT_OVERDUE_QUEUE_MINUTES = 15;
const DEFAULT_MISSING_RECEIPT_MINUTES = 60;
const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

const QUEUED_STATUSES = ['QUEUED', 'queued', 'PENDING', 'pending'];
const ACCEPTED_STATUSES = ['ACCEPTED', 'accepted', 'SUBMITTED', 'submitted', 'SUBMIT', 'submit', 'SENT', 'sent'];

let sweepTimer = null;
let isSweeping = false;

function createHttpError(message, statusCode = 400) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.status = statusCode;
    return err;
}

async function upsertDedupedAlert({
    alertType,
    severity,
    notificationLogId = null,
    shipmentId = null,
    trackingNumber = null,
    dedupeKey,
    summary,
    details = null,
    now = new Date()
}) {
    const cleanSummary = sanitizeErrorMessage(summary || alertType).slice(0, 500);
    const cleanDetails = details ? redactOtpPayload(details) : null;

    if (dedupeKey && typeof prisma.whatsAppOperationalAlert.upsert === 'function') {
        return prisma.whatsAppOperationalAlert.upsert({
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
                detailsJson: cleanDetails,
                firstSeenAt: now,
                lastSeenAt: now,
                occurrenceCount: 1
            },
            update: {
                lastSeenAt: now,
                occurrenceCount: { increment: 1 }
            }
        });
    }

    if (typeof prisma.whatsAppOperationalAlert.create === 'function') {
        return prisma.whatsAppOperationalAlert.create({
            data: {
                alertType,
                severity,
                status: 'OPEN',
                notificationLogId,
                shipmentId,
                trackingNumber,
                dedupeKey: dedupeKey || null,
                summary: cleanSummary,
                detailsJson: cleanDetails,
                firstSeenAt: now,
                lastSeenAt: now,
                occurrenceCount: 1
            }
        });
    }

    return null;
}

/**
 * List WhatsApp operational alerts with optional status, alertType, severity, and pagination.
 *
 * @param {Object} params
 * @returns {Promise<{ alerts: Array, total: number, limit: number, offset: number }>}
 */
async function listAlerts({ status, alertType, severity, limit = 50, offset = 0 } = {}) {
    const where = {};

    if (status && String(status).trim().toUpperCase() !== 'ALL') {
        where.status = String(status).trim().toUpperCase();
    }
    if (alertType && String(alertType).trim().toUpperCase() !== 'ALL') {
        where.alertType = String(alertType).trim().toUpperCase();
    }
    if (severity && String(severity).trim().toUpperCase() !== 'ALL') {
        where.severity = String(severity).trim().toUpperCase();
    }

    const safeLimit = Math.min(200, Math.max(1, Number.isFinite(Number(limit)) ? Number(limit) : 50));
    const safeOffset = Math.max(0, Number.isFinite(Number(offset)) ? Number(offset) : 0);

    const [total, alerts] = await Promise.all([
        prisma.whatsAppOperationalAlert.count({ where }),
        prisma.whatsAppOperationalAlert.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            take: safeLimit,
            skip: safeOffset
        })
    ]);

    return {
        alerts,
        total,
        limit: safeLimit,
        offset: safeOffset
    };
}

/**
 * Acknowledge an OPEN operational alert.
 *
 * @param {{ alertId: string, actorId?: string, actorName?: string, note?: string }} params
 * @returns {Promise<Object>}
 */
async function acknowledgeAlert({ alertId, actorId, actorName, note } = {}) {
    if (!alertId) {
        throw createHttpError('alertId is required', 400);
    }

    const existing = await prisma.whatsAppOperationalAlert.findUnique({
        where: { id: alertId }
    });

    if (!existing) {
        throw createHttpError('Operational alert not found', 404);
    }

    if (existing.status === 'RESOLVED') {
        throw createHttpError('Resolved alert cannot be acknowledged', 400);
    }

    const cleanNote = note ? sanitizeErrorMessage(String(note).trim()) : null;
    const existingDetails = existing.detailsJson && typeof existing.detailsJson === 'object' && !Array.isArray(existing.detailsJson)
        ? existing.detailsJson
        : {};
    const nextDetails = cleanNote
        ? { ...existingDetails, acknowledgementNote: cleanNote }
        : existing.detailsJson;

    return prisma.whatsAppOperationalAlert.update({
        where: { id: alertId },
        data: {
            status: 'ACKNOWLEDGED',
            acknowledgedById: actorId || null,
            acknowledgedByName: actorName || null,
            acknowledgedAt: new Date(),
            ...(cleanNote ? { detailsJson: nextDetails } : {})
        }
    });
}

/**
 * Resolve an operational alert with an optional resolution note.
 *
 * @param {{ alertId: string, actorId?: string, actorName?: string, resolutionNote?: string }} params
 * @returns {Promise<Object>}
 */
async function resolveAlert({ alertId, actorId, actorName, resolutionNote } = {}) {
    if (!alertId) {
        throw createHttpError('alertId is required', 400);
    }

    const existing = await prisma.whatsAppOperationalAlert.findUnique({
        where: { id: alertId }
    });

    if (!existing) {
        throw createHttpError('Operational alert not found', 404);
    }

    const cleanResolution = resolutionNote ? sanitizeErrorMessage(String(resolutionNote).trim()) : null;

    return prisma.whatsAppOperationalAlert.update({
        where: { id: alertId },
        data: {
            status: 'RESOLVED',
            resolvedById: actorId || null,
            resolvedByName: actorName || null,
            resolvedAt: new Date(),
            resolutionReason: cleanResolution
        }
    });
}

/**
 * Sweep ShipmentNotificationLog for overdue queued messages and missing delivery receipts
 * using thresholds configured on WhatsAppConfig.
 *
 * @param {{ now?: Date|string }} [options]
 * @returns {Promise<{ overdueQueueCount: number, missingReceiptCount: number, thresholds: Object }>}
 */
async function runOperationalAlertSweep({ now = new Date() } = {}) {
    const nowDate = now instanceof Date ? now : new Date(now);
    const effectiveNow = Number.isNaN(nowDate.getTime()) ? new Date() : nowDate;

    let cfg = null;
    if (prisma?.whatsAppConfig && typeof prisma.whatsAppConfig.findFirst === 'function') {
        cfg = await prisma.whatsAppConfig.findFirst({
            orderBy: { updatedAt: 'desc' }
        });
    }

    const overdueQueueThresholdMinutes = Math.max(
        1,
        Number(cfg?.overdueQueueThresholdMinutes) || DEFAULT_OVERDUE_QUEUE_MINUTES
    );
    const missingReceiptThresholdMinutes = Math.max(
        1,
        Number(cfg?.missingReceiptThresholdMinutes) || DEFAULT_MISSING_RECEIPT_MINUTES
    );

    const overdueQueueCutoff = new Date(effectiveNow.getTime() - overdueQueueThresholdMinutes * 60 * 1000);
    const missingReceiptCutoff = new Date(effectiveNow.getTime() - missingReceiptThresholdMinutes * 60 * 1000);

    const [overdueQueuedLogs, missingReceiptLogs] = await Promise.all([
        prisma.shipmentNotificationLog.findMany({
            where: {
                status: { in: QUEUED_STATUSES },
                OR: [
                    { queuedDueAt: { lte: overdueQueueCutoff } },
                    { queuedDueAt: null, createdAt: { lte: overdueQueueCutoff } }
                ]
            },
            take: 200,
            orderBy: { createdAt: 'asc' }
        }),
        prisma.shipmentNotificationLog.findMany({
            where: {
                status: { in: ACCEPTED_STATUSES },
                receiptState: { in: ['UNKNOWN', 'PENDING_RECEIPT', 'ACCEPTED'] },
                deliveredAt: null,
                readAt: null,
                OR: [
                    { acceptedAt: { lte: missingReceiptCutoff } },
                    { acceptedAt: null, sentAt: { lte: missingReceiptCutoff } }
                ]
            },
            take: 200,
            orderBy: { createdAt: 'asc' }
        })
    ]);

    let overdueQueueCount = 0;
    for (const row of overdueQueuedLogs) {
        const refTime = row.queuedDueAt || row.createdAt;
        const overdueMinutes = refTime
            ? Math.max(overdueQueueThresholdMinutes, Math.floor((effectiveNow.getTime() - new Date(refTime).getTime()) / 60000))
            : overdueQueueThresholdMinutes;

        await upsertDedupedAlert({
            alertType: 'OVERDUE_QUEUE',
            severity: 'HIGH',
            notificationLogId: row.id,
            shipmentId: row.shipmentId || null,
            trackingNumber: row.trackingNumber || null,
            dedupeKey: `OVERDUE_QUEUE:${row.id}`,
            summary: `Queued WhatsApp notification ${row.trackingNumber || row.id} overdue by ${overdueMinutes}m (threshold ${overdueQueueThresholdMinutes}m)`,
            details: {
                eventType: row.eventType,
                provider: row.provider,
                status: row.status,
                queuedDueAt: row.queuedDueAt || null,
                createdAt: row.createdAt || null,
                overdueMinutes,
                thresholdMinutes: overdueQueueThresholdMinutes
            },
            now: effectiveNow
        });
        overdueQueueCount += 1;
    }

    let missingReceiptCount = 0;
    for (const row of missingReceiptLogs) {
        const acceptedTime = row.acceptedAt || row.sentAt;
        const elapsedMinutes = acceptedTime
            ? Math.max(missingReceiptThresholdMinutes, Math.floor((effectiveNow.getTime() - new Date(acceptedTime).getTime()) / 60000))
            : missingReceiptThresholdMinutes;

        await upsertDedupedAlert({
            alertType: 'MISSING_RECEIPT',
            severity: 'MEDIUM',
            notificationLogId: row.id,
            shipmentId: row.shipmentId || null,
            trackingNumber: row.trackingNumber || null,
            dedupeKey: `MISSING_RECEIPT:${row.id}`,
            summary: `Accepted WhatsApp notification ${row.trackingNumber || row.id} missing delivery receipt after ${elapsedMinutes}m (threshold ${missingReceiptThresholdMinutes}m)`,
            details: {
                eventType: row.eventType,
                provider: row.provider,
                status: row.status,
                receiptState: row.receiptState,
                providerMessageId: row.providerMessageId || null,
                chatwootMessageId: row.chatwootMessageId || null,
                acceptedAt: row.acceptedAt || null,
                sentAt: row.sentAt || null,
                elapsedMinutes,
                thresholdMinutes: missingReceiptThresholdMinutes
            },
            now: effectiveNow
        });
        missingReceiptCount += 1;
    }

    return {
        overdueQueueCount,
        missingReceiptCount,
        thresholds: {
            overdueQueueThresholdMinutes,
            missingReceiptThresholdMinutes
        }
    };
}

function start(intervalMs = Number(process.env.WHATSAPP_ALERT_SWEEP_INTERVAL_MS) || DEFAULT_SWEEP_INTERVAL_MS) {
    if (sweepTimer) return;
    const safeInterval = Math.max(30000, Number(intervalMs) || DEFAULT_SWEEP_INTERVAL_MS);

    sweepTimer = setInterval(async () => {
        if (isSweeping) return;
        isSweeping = true;
        try {
            await runOperationalAlertSweep();
        } catch (err) {
            logger.error(`[WhatsAppAlertSweep] Error: ${err.message}`);
        } finally {
            isSweeping = false;
        }
    }, safeInterval);

    if (sweepTimer && typeof sweepTimer.unref === 'function') {
        sweepTimer.unref();
    }
    logger.info('[WhatsAppAlertSweep] Background operational alert sweep started');
}

function stop() {
    if (sweepTimer) {
        clearInterval(sweepTimer);
        sweepTimer = null;
        logger.info('[WhatsAppAlertSweep] Background operational alert sweep stopped');
    }
}

module.exports = {
    listAlerts,
    acknowledgeAlert,
    resolveAlert,
    runOperationalAlertSweep,
    start,
    stop
};
