const jobQueue = require('./jobQueue');
const logger = require('../../utils/logger');

let isInitialized = false;

/**
 * Initializes and registers all background queue workers
 */
function initWorkers() {
    if (isInitialized) return jobQueue;
    isInitialized = true;

    // 1. Carrier Dispatch Worker
    jobQueue.registerWorker('carrier_dispatch', async (payload, context) => {
        logger.info(`[jobWorker] Processing carrier_dispatch for ${payload.trackingNumber} (Job ${context.jobId})`);
        const ShipmentBookingService = require('../ShipmentBookingService');
        return await ShipmentBookingService.executeCarrierDispatchJob(payload);
    });

    // 2. Chatwoot WhatsApp Notification Worker
    jobQueue.registerWorker('chatwoot_notify', async (payload, context) => {
        logger.info(`[jobWorker] Processing chatwoot_notify for event ${payload.eventType} (Job ${context.jobId})`);
        const { prisma } = require('../../config/database');
        const chatwootService = require('../chatwootNotificationService');
        const whatsappPolicyEngine = require('../whatsappPolicyEngine.service');

        let whatsappDispatch = null;
        try {
            whatsappDispatch = require('../whatsappDispatch.service');
        } catch (_) {
            whatsappDispatch = null;
        }

        const safeOptions = {
            ...(payload.options && typeof payload.options === 'object' ? payload.options : {})
        };
        // Never pass force: true on retry to bypass policy rules
        delete safeOptions.force;

        let shipment = null;
        if (payload.shipmentId || payload.trackingNumber) {
            shipment = await prisma.shipment.findUnique({
                where: payload.shipmentId ? { id: payload.shipmentId } : { trackingNumber: payload.trackingNumber },
                include: { user: true, organization: true }
            });
        }
        if (!shipment) {
            shipment = payload.shipment || null;
        }
        if (!shipment) {
            logger.warn(`[jobWorker] Shipment not found for queued chatwoot_notify (${payload.shipmentId || payload.trackingNumber})`);
            return { skipped: true, reason: 'shipment_not_found' };
        }

        const existingLogId = safeOptions.existingLogId || payload.notificationLogId || null;
        const prevErrorStr = String(payload.previousError || payload.lastError || payload.error || '');
        const isAmbiguousError = Boolean(
            payload.ambiguousTimeout ||
            safeOptions.ambiguousTimeout ||
            payload.previousAttemptId ||
            safeOptions.previousAttemptId ||
            /ETIMEDOUT|ECONNRESET|ECONNABORTED|ESOCKETTIMEDOUT|TIMEOUT|NETWORK|EAI_AGAIN|ENOTFOUND|502|503|504/i.test(prevErrorStr)
        );

        let ambiguousAttempt = null;
        if (typeof prisma?.whatsAppDispatchAttempt?.findFirst === 'function') {
            try {
                ambiguousAttempt = await prisma.whatsAppDispatchAttempt.findFirst({
                    where: {
                        status: 'AMBIGUOUS_TIMEOUT',
                        ...(existingLogId
                            ? { notificationLogId: existingLogId }
                            : {
                                notificationLog: {
                                    shipmentId: shipment.id,
                                    eventType: payload.eventType
                                }
                            })
                    },
                    orderBy: { createdAt: 'desc' }
                });
            } catch (_) {
                ambiguousAttempt = null;
            }
        }

        if ((isAmbiguousError || ambiguousAttempt) && whatsappDispatch && typeof whatsappDispatch.reconcileAmbiguousTimeout === 'function') {
            const reconcileResult = await whatsappDispatch.reconcileAmbiguousTimeout({
                attemptId: payload.previousAttemptId || safeOptions.previousAttemptId || ambiguousAttempt?.id || null,
                notificationLogId: existingLogId || ambiguousAttempt?.notificationLogId || null,
                shipment,
                eventType: payload.eventType,
                recipientRole: safeOptions.recipientRole || 'sender',
                errorMessage: prevErrorStr || null
            });

            const recStatus = reconcileResult?.status || reconcileResult?.outcome || '';
            if (
                recStatus === 'RECONCILED_ACCEPTED' ||
                recStatus === 'UNRESOLVED_REVIEW' ||
                reconcileResult?.accepted === true ||
                reconcileResult?.needsOperatorReview === true ||
                reconcileResult?.canRetry === false
            ) {
                logger.warn(`[jobWorker] Stopping chatwoot_notify retry after ambiguous timeout reconciliation (${recStatus}) for ${shipment.trackingNumber || shipment.id}`);
                return {
                    skipped: true,
                    reconciled: true,
                    status: recStatus || 'UNRESOLVED_REVIEW',
                    reason: 'AMBIGUOUS_TIMEOUT_RECONCILED_OR_REVIEW'
                };
            }
        }

        const policyDecision = await whatsappPolicyEngine.evaluatePolicy({
            shipment,
            shipmentId: shipment.id || payload.shipmentId || null,
            trackingNumber: shipment.trackingNumber || payload.trackingNumber || null,
            eventType: payload.eventType,
            recipientRole: safeOptions.recipientRole || 'sender',
            templateName: safeOptions.templateName || null,
            existingLogId,
            trigger: 'JOB_QUEUE_RETRY',
            force: false
        });

        if (!policyDecision.allowed || policyDecision.outcome !== 'ALLOW') {
            logger.info(`[jobWorker] chatwoot_notify blocked/deferred by live policy (${policyDecision.outcome}: ${policyDecision.reasonCode}) for ${shipment.trackingNumber || shipment.id}`);
            return {
                skipped: policyDecision.outcome !== 'DEFER_QUIET_HOURS' && policyDecision.outcome !== 'DEFER_LOOKUP_ERROR',
                deferred: policyDecision.outcome === 'DEFER_QUIET_HOURS' || policyDecision.outcome === 'DEFER_LOOKUP_ERROR',
                outcome: policyDecision.outcome,
                reasonCode: policyDecision.reasonCode,
                queuedDueAt: policyDecision.queuedDueAt || null
            };
        }

        return await chatwootService.processQueuedNotification({
            ...payload,
            options: safeOptions
        });
    });

    // 3. Webhook Delivery Worker
    jobQueue.registerWorker('webhook_delivery', async (payload, context) => {
        logger.info(`[jobWorker] Processing webhook_delivery for event ${payload.webhookEventId} (Job ${context.jobId})`);
        const WebhookDispatcher = require('../WebhookDispatcher');
        return await WebhookDispatcher.processQueuedDelivery(payload);
    });

    // 4. Carrier Tracking Sync Worker
    jobQueue.registerWorker('tracking_sync', async (payload, context) => {
        logger.info(`[jobWorker] Processing tracking_sync for ${payload.trackingNumber} (Job ${context.jobId})`);
        const { syncCarrierTrackingHistory, buildTrackingSyncDocuments } = require('../../controllers/shipment.helpers');
        const { prisma } = require('../../config/database');

        const shipment = await prisma.shipment.findUnique({
            where: { trackingNumber: payload.trackingNumber }
        });

        if (!shipment) {
            logger.warn(`[jobWorker] Shipment ${payload.trackingNumber} not found for tracking sync`);
            return;
        }

        const updates = await syncCarrierTrackingHistory(shipment);
        if (updates) {
            await prisma.shipment.update({
                where: { id: shipment.id },
                data: {
                    history: updates.history,
                    status: updates.status,
                    documents: buildTrackingSyncDocuments(shipment, updates)
                }
            });
            logger.info(`[jobWorker] Tracking sync completed for ${payload.trackingNumber}, status: ${updates.status}`);

            // Enqueue real-time status update to Tryton ERP shadow
            try {
                jobQueue.enqueue('tryton_dual_write', {
                    action: 'UPDATE_STATUS',
                    trackingNumber: shipment.trackingNumber,
                    status: updates.status
                }).catch(() => {});
            } catch (_) {}
        }
    });

    // 5. Tryton ERP Shadow Dual-Writing Worker
    jobQueue.registerWorker('tryton_dual_write', async (payload, context) => {
        logger.info(`[jobWorker] Processing tryton_dual_write (${payload.action}) for ${payload.trackingNumber || payload.shipmentId} (Job ${context.jobId})`);
        const trytonClient = require('../tryton/trytonClient');
        const { prisma } = require('../../config/database');

        try {
            if (payload.action === 'CREATE_SHIPMENT') {
                const shipment = payload.shipmentId
                    ? await prisma.shipment.findUnique({ where: { id: payload.shipmentId }, include: { user: true, organization: true } })
                    : (payload.trackingNumber ? await prisma.shipment.findUnique({ where: { trackingNumber: payload.trackingNumber }, include: { user: true, organization: true } }) : null);
                if (shipment) {
                    return await trytonClient.mirrorShipment(shipment);
                }
            } else if (payload.action === 'UPDATE_STATUS') {
                return await trytonClient.updateShipmentStatus(payload.trackingNumber, payload.status);
            } else if (payload.action === 'MIRROR_FINANCIAL_ENTRY') {
                return await trytonClient.mirrorFinancialMove(payload);
            } else if (payload.action === 'WAREHOUSE_SCAN') {
                return await trytonClient.mirrorWarehouseScan(payload.trackingNumber, payload.scanData);
            } else if (payload.action === 'SYNC_PARTY') {
                return await trytonClient.mirrorParty(payload.party);
            }
        } catch (err) {
            logger.error(`[jobWorker] Tryton dual-write failed for ${payload.trackingNumber || payload.shipmentId}: ${err.message}`);
            throw err; // Allow jobQueue retry with backoff
        }
    });

    return jobQueue;
}

module.exports = {
    initWorkers,
    jobQueue
};
