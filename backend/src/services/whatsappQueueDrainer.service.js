const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const whatsAppConfigService = require('./whatsAppConfig.service');

const SHIPMENT_LIFECYCLE_EVENTS = new Set([
    'shipment_created',
    'new_shipment_created',
    'shipment_created_backfill',
    'pickup_scheduled',
    'received_at_hub',
    'verified_and_dispatched',
    'on_hold_customs_issue',
    'documents_needed',
    'delivery_attempt',
    'out_for_delivery',
    'delivered',
    'rto_in_transit',
    'returned'
]);

class WhatsAppQueueDrainerService {
    constructor() {
        this.timer = null;
        this.isDraining = false;
        this.drainIntervalMs = 60000; // Check every 60 seconds
    }

    start() {
        if (this.timer) return;
        logger.info('[WhatsAppQueueDrainer] Background queue drainer started');
        // Initial run after 5s
        setTimeout(() => this.drainQueue().catch(() => {}), 5000);
        this.timer = setInterval(() => {
            this.drainQueue().catch(err => {
                logger.error(`[WhatsAppQueueDrainer] Drain error: ${err.message}`);
            });
        }, this.drainIntervalMs);
        if (this.timer && typeof this.timer.unref === 'function') {
            this.timer.unref();
        }
    }

    stop() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
            logger.info('[WhatsAppQueueDrainer] Background queue drainer stopped');
        }
    }

    async drainQueue(options = { maxBatch: 50 }) {
        if (this.isDraining) return;
        this.isDraining = true;
        const leaseOwner = options.ownerId || `drainer:${process.pid}:${Date.now()}`;
        let whatsappDispatch = null;
        let queueLease = null;
        let queueLeaseAcquired = false;

        try {
            try {
                whatsappDispatch = require('./whatsappDispatch.service');
            } catch (_) {
                whatsappDispatch = null;
            }

            let whatsappPolicyEngine = null;
            try {
                whatsappPolicyEngine = require('./whatsappPolicyEngine.service');
            } catch (_) {
                whatsappPolicyEngine = null;
            }

            if (whatsappDispatch && typeof whatsappDispatch.acquireQueueLease === 'function') {
                queueLease = await whatsappDispatch.acquireQueueLease({
                    lockKey: options.lockKey || 'whatsapp_queue_drainer',
                    ownerId: leaseOwner,
                    ttlMs: options.leaseTtlMs || 120000
                });
                if (queueLease === false || (queueLease && queueLease.acquired === false)) {
                    logger.debug('[WhatsAppQueueDrainer] Queue lease held by another worker. Deferring drain.');
                    return;
                }
                queueLeaseAcquired = true;
            }

            // 1. Clean up any queued receiver lifecycle records — automatic WhatsApp lifecycle is strictly shipper-only, but OTP/pinning requests must NEVER be suppressed
            await prisma.shipmentNotificationLog.updateMany({
                where: {
                    status: { in: ['QUEUED', 'queued', 'pending', 'PENDING'] },
                    recipientRole: { notIn: ['sender', 'shipper', 'merchant'] },
                    eventType: { notIn: ['location_otp', 'auth_otp', 'location_request', 'payment_link_ready'] },
                    templateName: { not: 'otptargetlogin' }
                },
                data: {
                    status: 'SKIPPED',
                    errorMessage: 'AUTOMATED_CONSIGNEE_SUPPRESSED'
                }
            });

            // 2. Check if currently quiet hours
            const isQuiet = await whatsAppConfigService.isQuietHours().catch(() => false);
            if (isQuiet) {
                logger.debug('[WhatsAppQueueDrainer] Currently in quiet hours. Deferring shipper queue drain.');
                return;
            }

            // 3. Find queued sender notifications
            const queued = await prisma.shipmentNotificationLog.findMany({
                where: {
                    status: { in: ['QUEUED', 'queued', 'pending', 'PENDING'] },
                    recipientRole: { in: ['sender', 'shipper', 'merchant'] }
                },
                take: options.maxBatch || 50,
                orderBy: { createdAt: 'asc' }
            });

            if (queued.length === 0) return;

            logger.info(`[WhatsAppQueueDrainer] Draining ${queued.length} queued shipper notifications via Chatwoot...`);
            const whatsappIntegration = require('./whatsappIntegration.service');
            const chatwootNotificationService = require('./chatwootNotificationService');

            for (const log of queued) {
                let rowLeaseClaimed = false;
                if (whatsappDispatch && typeof whatsappDispatch.claimNotificationRowLease === 'function') {
                    const rowLease = await whatsappDispatch.claimNotificationRowLease({
                        logId: log.id,
                        ownerId: leaseOwner,
                        ttlMs: options.rowLeaseTtlMs || 60000
                    });
                    if (rowLease === false || (rowLease && (rowLease.claimed === false || rowLease.acquired === false))) {
                        continue;
                    }
                    rowLeaseClaimed = true;
                }

                try {
                    const shipment = await prisma.shipment.findFirst({
                        where: {
                            OR: [
                                ...(log.shipmentId ? [{ id: log.shipmentId }] : []),
                                ...(log.trackingNumber ? [{ trackingNumber: log.trackingNumber }] : [])
                            ]
                        },
                        include: { user: true, organization: true }
                    });

                    if (!shipment) {
                        await prisma.shipmentNotificationLog.update({
                            where: { id: log.id },
                            data: { status: 'SKIPPED', errorMessage: 'SHIPMENT_NOT_FOUND' }
                        });
                        continue;
                    }

                    // Re-evaluate live effective policy before dispatching any queued row
                    const isPolicyMocked = Boolean(
                        whatsappPolicyEngine &&
                        typeof whatsappPolicyEngine.evaluatePolicy === 'function' &&
                        (whatsappPolicyEngine.evaluatePolicy._isMockFunction || whatsappPolicyEngine.evaluatePolicy.mock)
                    );
                    const canRunRealPolicy = Boolean(
                        whatsappPolicyEngine &&
                        typeof whatsappPolicyEngine.evaluatePolicy === 'function' &&
                        typeof whatsAppConfigService.getConfig === 'function' &&
                        typeof whatsAppConfigService.normalizeRecipientRole === 'function'
                    );

                    let policyDecision = null;
                    if (isPolicyMocked || canRunRealPolicy) {
                        policyDecision = await whatsappPolicyEngine.evaluatePolicy({
                            shipment,
                            shipmentId: shipment.id,
                            trackingNumber: shipment.trackingNumber,
                            eventType: log.eventType,
                            recipientRole: log.recipientRole || 'sender',
                            recipientPhone: log.recipientPhone || null,
                            recipientName: log.recipientName || null,
                            templateName: SHIPMENT_LIFECYCLE_EVENTS.has(log.eventType)
                                ? 'shipment_confirmation_2'
                                : (log.templateName || null),
                            existingLogId: log.id,
                            trigger: 'QUEUE_DRAINER',
                            force: false
                        });

                        if (policyDecision && policyDecision.outcome === 'DEFER_QUIET_HOURS') {
                            await prisma.shipmentNotificationLog.update({
                                where: { id: log.id },
                                data: {
                                    status: 'QUEUED',
                                    queuedDueAt: policyDecision.queuedDueAt || null,
                                    errorMessage: policyDecision.reasonCode || 'QUIET_HOURS_SUPPRESSED'
                                }
                            });
                            continue;
                        }

                        if (policyDecision && policyDecision.outcome === 'DEFER_LOOKUP_ERROR') {
                            // Keep QUEUED and do not send; never set sentAt
                            continue;
                        }

                        if (policyDecision && (!policyDecision.allowed || policyDecision.outcome !== 'ALLOW')) {
                            await prisma.shipmentNotificationLog.update({
                                where: { id: log.id },
                                data: {
                                    status: 'SKIPPED',
                                    errorMessage: policyDecision.reasonCode || 'EVENT_RULE_DISABLED'
                                }
                            });
                            continue;
                        }
                    }

                    const effectiveNotificationKey = policyDecision?.notificationKey || log.notificationKey || null;
                    if (effectiveNotificationKey && whatsappDispatch && typeof whatsappDispatch.hasDuplicateAcceptedSend === 'function') {
                        const dupResult = await whatsappDispatch.hasDuplicateAcceptedSend({
                            notificationKey: effectiveNotificationKey,
                            dedupeKey: policyDecision?.dedupeKey || log.dedupeKey || null,
                            shipmentId: shipment.id,
                            trackingNumber: shipment.trackingNumber,
                            eventType: log.eventType,
                            recipientRole: log.recipientRole || 'sender',
                            excludeLogId: log.id
                        });
                        if (dupResult === true || (dupResult && dupResult.duplicate === true)) {
                            await prisma.shipmentNotificationLog.update({
                                where: { id: log.id },
                                data: { status: 'SKIPPED', errorMessage: 'CONFIRMATION_ALREADY_SUBMITTED' }
                            });
                            continue;
                        }
                    }

                    if (SHIPMENT_LIFECYCLE_EVENTS.has(log.eventType)) {
                        if (chatwootNotificationService.getNotificationTargets(log.eventType, shipment, 'sender').length === 0) {
                            await prisma.shipmentNotificationLog.update({
                                where: { id: log.id },
                                data: { status: 'SKIPPED', errorMessage: 'SENDER_PHONE_NOT_FOUND' }
                            });
                            continue;
                        }
                        const alreadySubmitted = await prisma.shipmentNotificationLog.findFirst({
                            where: {
                                OR: [
                                    { shipmentId: shipment.id },
                                    { trackingNumber: shipment.trackingNumber }
                                ],
                                eventType: log.eventType,
                                recipientRole: { in: ['sender', 'shipper', 'merchant'] },
                                status: { in: ['submitted', 'SUBMITTED', 'SENT', 'sent', 'DELIVERED', 'delivered', 'READ', 'read'] },
                                id: { not: log.id }
                            }
                        });
                        if (alreadySubmitted) {
                            await prisma.shipmentNotificationLog.update({
                                where: { id: log.id },
                                data: { status: 'SKIPPED', errorMessage: 'CONFIRMATION_ALREADY_SUBMITTED' }
                            });
                            continue;
                        }
                        await chatwootNotificationService.sendShipmentNotification(log.eventType, shipment, {
                            recipientRole: 'sender',
                            templateName: 'shipment_confirmation_2',
                            disableProviderFallback: true,
                            existingLogId: log.id,
                            force: true
                        });
                    } else {
                        await whatsappIntegration.sendNotification({
                            shipment,
                            recipientRole: 'sender',
                            recipientPhone: log.recipientPhone,
                            recipientName: log.recipientName,
                            eventType: log.eventType,
                            templateName: log.templateName,
                            force: true, // Bypass quiet hours check since we verified not quiet hours
                            existingLogId: log.id,
                            provider: 'chatwoot'
                        });
                    }

                    // Throttle 250ms between sends to protect API rate limits
                    await new Promise(r => setTimeout(r, 250));
                } catch (err) {
                    logger.warn(`[WhatsAppQueueDrainer] Failed to drain log ${log.id} (${log.trackingNumber}): ${err.message}`);
                    await prisma.shipmentNotificationLog.update({
                        where: { id: log.id },
                        data: {
                            status: 'FAILED',
                            errorMessage: err.message
                        }
                    }).catch(() => null);
                } finally {
                    if (rowLeaseClaimed && whatsappDispatch && typeof whatsappDispatch.releaseNotificationRowLease === 'function') {
                        await whatsappDispatch.releaseNotificationRowLease({
                            logId: log.id,
                            ownerId: leaseOwner
                        }).catch(() => {});
                    }
                }
            }
        } finally {
            if (queueLeaseAcquired && whatsappDispatch && typeof whatsappDispatch.releaseQueueLease === 'function') {
                await whatsappDispatch.releaseQueueLease({
                    lockKey: options.lockKey || 'whatsapp_queue_drainer',
                    ownerId: leaseOwner,
                    lease: queueLease
                }).catch(() => {});
            }
            this.isDraining = false;
        }
    }
}

module.exports = new WhatsAppQueueDrainerService();
