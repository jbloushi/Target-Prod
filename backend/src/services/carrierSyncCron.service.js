const logger = require('../utils/logger');
const { prisma } = require('../config/database');
const { syncCarrierTrackingHistory, buildTrackingSyncDocuments, resolveCarrierTrackingNumber, autoSyncAllExceptions } = require('../controllers/shipment.helpers');
const { markTrackingSynced } = require('./queue/trackingCache');
const chatwootNotificationService = require('./chatwootNotificationService');

class CarrierSyncCronService {
    constructor() {
        this.cronTimer = null;
        this.isRunning = false;
        this.isSyncing = false;
        // Default interval: 15 minutes
        this.intervalMs = parseInt(process.env.CARRIER_CRON_SYNC_INTERVAL_MS, 10) || 15 * 60 * 1000;
        this.batchSize = parseInt(process.env.CARRIER_CRON_SYNC_BATCH_SIZE, 10) || 35;
        this.concurrency = 2; // Polite scraper concurrency to protect server IP
    }

    /**
     * Starts the periodic carrier tracking sync cron
     */
    start() {
        if (this.isRunning) return;
        if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') {
            logger.info(`[CarrierSyncCron] Skipping start on secondary PM2 instance ${process.env.NODE_APP_INSTANCE}`);
            return;
        }
        this.isRunning = true;
        logger.info(`[CarrierSyncCron] Started periodic carrier sync (interval: ${this.intervalMs / 1000}s)`);

        // Trigger initial run in background to heal stale records and sync active shipments on startup
        setImmediate(() => {
            this.runSyncBatch().catch(err => {
                logger.error(`[CarrierSyncCron] Error in initial startup batch: ${err.message}`);
            });
        });

        this.cronTimer = setInterval(() => {
            this.runSyncBatch().catch(err => {
                logger.error(`[CarrierSyncCron] Error in scheduled batch: ${err.message}`);
            });
        }, this.intervalMs);

        if (this.cronTimer && typeof this.cronTimer.unref === 'function') {
            this.cronTimer.unref();
        }
    }

    /**
     * Stops the periodic cron
     */
    stop() {
        this.isRunning = false;
        if (this.cronTimer) {
            clearInterval(this.cronTimer);
            this.cronTimer = null;
        }
        logger.info('[CarrierSyncCron] Stopped periodic carrier sync');
    }

    /**
     * Executes a tracking sync across active, non-terminal shipments
     * @param {Object} [options]
     * @param {number} [options.limit]
     * @param {string} [options.carrier]
     * @returns {Promise<{ scanned: number, synced: number, updated: number, errors: number, results: Array }>}
     */
    async runSyncBatch(options = {}) {
        if (this.isSyncing) {
            logger.info('[CarrierSyncCron] Sync already in progress, skipping concurrent trigger');
            return { scanned: 0, synced: 0, updated: 0, errors: 0, skipped: true };
        }

        this.isSyncing = true;
        const limit = options.limit || this.batchSize;
        const carrierFilter = options.carrier ? String(options.carrier).toUpperCase() : undefined;

        const summary = {
            scanned: 0,
            synced: 0,
            updated: 0,
            errors: 0,
            results: []
        };

        try {
            if (!prisma || typeof prisma.shipment?.findMany !== 'function') {
                logger.warn('[CarrierSyncCron] Prisma client not available');
                return summary;
            }

            // 1. Auto-sync and heal exception consignments whose carrier movement has resumed or flagged holds
            try {
                const syncedExceptionCount = await autoSyncAllExceptions(prisma);
                if (syncedExceptionCount > 0) {
                    summary.healed = syncedExceptionCount;
                    logger.info(`[CarrierSyncCron] Auto-synced ${syncedExceptionCount} shipments for exception state`);
                }
            } catch (healErr) {
                logger.warn(`[CarrierSyncCron] Error during exception auto-sync pass: ${healErr.message}`);
            }

            const activeStatuses = [
                'created', 'pending', 'updated', 'booked', 'ready_for_pickup',
                'picked_up', 'in_transit', 'out_for_delivery', 'received_at_hub',
                'verified', 'exception', 'failed'
            ];

            const whereClause = {
                status: { in: activeStatuses }
            };

            // Only apply maxDays cutoff if explicitly provided (by default, non-terminal shipments are checked indefinitely)
            if (options.maxDays) {
                const maxAgeDays = parseInt(options.maxDays, 10);
                if (!Number.isNaN(maxAgeDays) && maxAgeDays > 0) {
                    whereClause.createdAt = { gte: new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000) };
                }
            }

            const andConditions = [];

            if (carrierFilter) {
                andConditions.push({
                    OR: [
                        { carrier: carrierFilter },
                        { carrierCode: carrierFilter }
                    ]
                });
            }

            // Tiered Polling Frequency:
            // 1. Urgent (out_for_delivery): checked every 1 hour
            // 2. Fresh (created <= 3 hours ago): checked after 30 minutes
            // 3. Tier 1 (<= 14 days old): checked every 2 hours
            // 4. Tier 2 (15 to 45 days old): checked every 18 hours
            // 5. Tier 3 (> 45 days old): checked every 15 days indefinitely (no cutoff)
            const applyTiers = !options.force && !options.ignoreTiers;
            if (applyTiers) {
                const now = Date.now();
                const oneHourAgo = new Date(now - 1 * 60 * 60 * 1000);
                const thirtyMinutesAgo = new Date(now - 30 * 60 * 1000);
                const twoHoursAgo = new Date(now - 2 * 60 * 60 * 1000);
                const eighteenHoursAgo = new Date(now - 18 * 60 * 60 * 1000);
                const fourteenDaysAgo = new Date(now - 14 * 24 * 60 * 60 * 1000);
                const fortyFiveDaysAgo = new Date(now - 45 * 24 * 60 * 60 * 1000);
                const fifteenDaysAgo = new Date(now - 15 * 24 * 60 * 60 * 1000);
                const threeHoursAgo = new Date(now - 3 * 60 * 60 * 1000);

                andConditions.push({
                    OR: [
                        {
                            status: 'out_for_delivery',
                            updatedAt: { lte: oneHourAgo }
                        },
                        {
                            createdAt: { gte: threeHoursAgo },
                            updatedAt: { lte: thirtyMinutesAgo }
                        },
                        {
                            createdAt: { gte: fourteenDaysAgo },
                            updatedAt: { lte: twoHoursAgo }
                        },
                        {
                            createdAt: { gte: fortyFiveDaysAgo, lt: fourteenDaysAgo },
                            updatedAt: { lte: eighteenHoursAgo }
                        },
                        {
                            createdAt: { lt: fortyFiveDaysAgo },
                            updatedAt: { lte: fifteenDaysAgo }
                        }
                    ]
                });
            }

            if (andConditions.length > 0) {
                whereClause.AND = andConditions;
            }

            const rawCandidates = await prisma.shipment.findMany({
                where: whereClause,
                orderBy: { updatedAt: 'asc' },
                take: limit
            });
            const candidates = Array.isArray(rawCandidates) ? rawCandidates : [];

            summary.scanned = candidates.length;
            if (candidates.length === 0) {
                logger.debug('[CarrierSyncCron] No active shipments due for sync');
                return summary;
            }

            logger.info(`[CarrierSyncCron] Processing batch of ${candidates.length} active shipments`);

            // Concurrency-limited processing
            const chunks = [];
            for (let i = 0; i < candidates.length; i += this.concurrency) {
                chunks.push(candidates.slice(i, i + this.concurrency));
            }

            for (let i = 0; i < chunks.length; i++) {
                const chunk = chunks[i];
                const chunkPromises = chunk.map(async (shipment) => {
                    const carrierTracking = resolveCarrierTrackingNumber(shipment);
                    const carrierCode = String(shipment.carrierCode || shipment.carrier || '').toUpperCase();

                    if (!carrierTracking || carrierCode === 'MANUAL' || carrierCode === 'INTERNAL') {
                        // Touch updatedAt so internal/manual shipments rotate to back of queue
                        await prisma.shipment.update({
                            where: { id: shipment.id },
                            data: { updatedAt: new Date() }
                        }).catch(() => {});
                        return {
                            trackingNumber: shipment.trackingNumber,
                            status: shipment.status,
                            updated: false,
                            note: 'Skipped - Internal/Manual'
                        };
                    }

                    try {
                        const updates = await syncCarrierTrackingHistory(shipment);
                        summary.synced++;

                        const statusChanged = Boolean(updates?.status && updates.status !== shipment.status);
                        const currentHistory = Array.isArray(shipment.history) ? shipment.history : [];
                        const hasNewHistory = Array.isArray(updates?.history);
                        const historyChanged = Boolean(hasNewHistory && (
                            updates.history.length !== currentHistory.length ||
                            (updates.history.length > 0 && JSON.stringify(updates.history[updates.history.length - 1]) !== JSON.stringify(currentHistory[currentHistory.length - 1]))
                        ));
                        const etaChanged = Boolean(updates?.estimatedDelivery && (
                            !shipment.estimatedDelivery || 
                            new Date(shipment.estimatedDelivery).getTime() !== new Date(updates.estimatedDelivery).getTime()
                        ));
                        const currentSnapshot = shipment.pricingSnapshot && typeof shipment.pricingSnapshot === 'object' ? shipment.pricingSnapshot : {};
                        const weightChanged = Boolean(updates?.actualWeight && updates.actualWeight !== currentSnapshot.carrierWeight);
                        const piecesChanged = Boolean(updates?.totalPieces && updates.totalPieces !== currentSnapshot.carrierPieces);

                        const hasGenuineChanges = statusChanged || historyChanged || etaChanged || weightChanged || piecesChanged;

                        if (updates && hasGenuineChanges) {
                            const dataToUpdate = {
                                history: updates.history || shipment.history,
                                status: updates.status || shipment.status,
                                documents: typeof buildTrackingSyncDocuments === 'function'
                                    ? buildTrackingSyncDocuments(shipment, updates)
                                    : (shipment.documents || {})
                            };
                            if (updates.estimatedDelivery) {
                                dataToUpdate.estimatedDelivery = updates.estimatedDelivery;
                            }
                            if (updates.actualWeight || updates.totalPieces) {
                                dataToUpdate.pricingSnapshot = {
                                    ...(shipment.pricingSnapshot || {}),
                                    carrierWeight: updates.actualWeight || shipment.pricingSnapshot?.carrierWeight,
                                    carrierPieces: updates.totalPieces || shipment.pricingSnapshot?.carrierPieces
                                };
                            }
                            const updatedShipment = await prisma.shipment.update({
                                where: { id: shipment.id },
                                data: dataToUpdate
                            });

                            markTrackingSynced(shipment.trackingNumber);
                            summary.updated++;

                            // If status promoted, trigger notification & outbound customer webhook
                            if (updates.status !== shipment.status) {
                                const eventType = chatwootNotificationService.mapStatusToNotificationEvent(updates.status);
                                if (eventType) {
                                    chatwootNotificationService.triggerShipmentNotification(eventType, updatedShipment);
                                }
                                if (updatedShipment.organizationId) {
                                    const WebhookDispatcher = require('./WebhookDispatcher');
                                    WebhookDispatcher.dispatch('shipment.status_updated', updatedShipment.organizationId, {
                                        trackingNumber: updatedShipment.trackingNumber,
                                        status: updates.status,
                                        previousStatus: shipment.status,
                                        carrier: updatedShipment.carrierCode,
                                        updatedAt: new Date().toISOString()
                                    });
                                }
                            }

                            return {
                                trackingNumber: shipment.trackingNumber,
                                previousStatus: shipment.status,
                                newStatus: updates.status,
                                updated: true
                            };
                        }

                        // Touch updatedAt so unchanged shipments rotate to back of queue
                        await prisma.shipment.update({
                            where: { id: shipment.id },
                            data: { updatedAt: new Date() }
                        }).catch(() => {});

                        markTrackingSynced(shipment.trackingNumber);
                        return {
                            trackingNumber: shipment.trackingNumber,
                            status: shipment.status,
                            updated: false
                        };
                    } catch (err) {
                        summary.errors++;
                        logger.warn(`[CarrierSyncCron] Failed sync for ${shipment.trackingNumber}: ${err.message}`);
                        // Touch updatedAt so failing shipments rotate to the back of the queue instead of starving other shipments
                        await prisma.shipment.update({
                            where: { id: shipment.id },
                            data: { updatedAt: new Date() }
                        }).catch(() => {});
                        return {
                            trackingNumber: shipment.trackingNumber,
                            error: err.message,
                            updated: false
                        };
                    }
                });

                const chunkResults = await Promise.all(chunkPromises);
                summary.results.push(...chunkResults);

                // Add polite delay between chunks to avoid rate limiting and bot detection
                if (i < chunks.length - 1) {
                    await new Promise(resolve => setTimeout(resolve, 800 + Math.random() * 600));
                }
            }

            logger.info(`[CarrierSyncCron] Batch finished: scanned=${summary.scanned}, synced=${summary.synced}, updated=${summary.updated}, errors=${summary.errors}`);
            return summary;
        } finally {
            this.isSyncing = false;
        }
    }
}

/**
 * Resolves the tracking polling tier and frequency for a shipment
 * @param {Object} shipment
 * @param {Date} [now]
 * @returns {{ tier: string, label: string, intervalHours: number, intervalDays?: number, nextCheckDue: Date, isDue: boolean }}
 */
function getShipmentPollingTier(shipment, now = new Date()) {
    const status = String(shipment?.status || '').toLowerCase();
    const createdTime = shipment?.createdAt ? new Date(shipment.createdAt).getTime() : now.getTime();
    const updatedTime = shipment?.updatedAt ? new Date(shipment.updatedAt).getTime() : createdTime;
    const ageDays = (now.getTime() - createdTime) / (1000 * 60 * 60 * 24);

    let tier = 'Tier 1';
    let label = 'Tier 1 (2h)';
    let intervalHours = 2;
    let intervalDays = null;

    if (status === 'out_for_delivery') {
        tier = 'Urgent';
        label = 'Urgent (1h)';
        intervalHours = 1;
    } else if (ageDays <= 14) {
        tier = 'Tier 1';
        label = 'Tier 1 (2h)';
        intervalHours = 2;
    } else if (ageDays <= 45) {
        tier = 'Tier 2';
        label = 'Tier 2 (18h)';
        intervalHours = 18;
    } else {
        tier = 'Tier 3';
        label = 'Tier 3 (15d)';
        intervalHours = 360;
        intervalDays = 15;
    }

    const intervalMs = intervalHours * 60 * 60 * 1000;
    const nextCheckDue = new Date(updatedTime + intervalMs);
    const isDue = now.getTime() >= nextCheckDue.getTime();

    return {
        tier,
        label,
        intervalHours,
        intervalDays,
        nextCheckDue,
        isDue
    };
}

const carrierSyncCronService = new CarrierSyncCronService();
carrierSyncCronService.getShipmentPollingTier = getShipmentPollingTier;
carrierSyncCronService.CarrierSyncCronService = CarrierSyncCronService;

module.exports = carrierSyncCronService;

