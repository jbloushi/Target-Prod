/**
 * Fleet Operations & Dispatcher Service
 * Handles delivery run generation, zone clustering, driver stop execution, POD capture, and COD vault reconciliation.
 */
const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const chatwootNotificationService = require('./chatwootNotificationService');
const WebhookDispatcher = require('./WebhookDispatcher');
const { postJournalEntry, postDriverCodCollectionEntry } = require('./generalLedger.service');
const financeLedgerService = require('./financeLedger.service');
const driverVaultService = require('./driverVault.service');
const { compactHistory } = require('../controllers/shipment.helpers');

const DRIVER_COD_CEILING_KWD = 500;
const DRIVER_COD_MAX_AGE_HOURS = 24;

function makeFleetError(message, statusCode = 400, code = 'FLEET_VALIDATION_ERROR') {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
}

function normalizeCodPaymentMethod(paymentMethod = 'CASH') {
    const raw = String(paymentMethod || 'CASH').trim().toUpperCase();
    if (raw === 'CASH') return 'CASH';
    if (raw === 'KNET' || raw === 'KNET/POS' || raw === 'POS') return 'KNET';
    if (raw === 'WAMD') return 'WAMD';
    if (raw === 'LINK' || raw === 'ONLINE' || raw === 'PAY_LINK' || raw === 'QR') return 'LINK';
    return raw;
}

function runInTransaction(fn) {
    if (typeof prisma.$transaction === 'function') {
        return prisma.$transaction(fn);
    }
    return fn(prisma);
}

function dispatchStatusUpdatedWebhook(updatedShipment, previousStatus, extra = {}) {
    if (!updatedShipment?.organizationId) return;
    if (previousStatus && updatedShipment.status === previousStatus) return;
    Promise.resolve(WebhookDispatcher.dispatch('shipment.status_updated', updatedShipment.organizationId, {
        trackingNumber: updatedShipment.trackingNumber,
        status: updatedShipment.status,
        previousStatus: previousStatus || null,
        carrier: updatedShipment.carrierCode,
        updatedAt: new Date().toISOString(),
        ...extra
    })).catch((err) => {
        logger.warn(`[FleetService] Failed to dispatch shipment.status_updated webhook for ${updatedShipment.trackingNumber}: ${err.message}`);
    });
}

// Standard Kuwait Governorate Zone Map
const KUWAIT_GOVERNORATES = {
    CAPITAL: ['kuwait city', 'sharq', 'dasman', 'mirgab', 'jibla', 'salhiya', 'bneid al-gar', 'bneid al gar', 'kaifan', 'mansouriya', 'abdullah al-salem', 'nuzha', 'faiha', 'shamiya', 'rawda', 'adailiya', 'khaldiya', 'qadsiya', 'yarmouk', 'shuwaikh', 'rai', 'sulaibikhat', 'doha', 'nahda', 'qairawan'],
    HAWALLI: ['hawalli', 'salmiya', 'rumaithiya', 'jabriya', 'bayan', 'mishref', 'shaab', 'salwa', 'bidaa', 'west mishref', 'mubarak al-abdullah', 'hitteen', 'zahra', 'siddiq', 'salam', 'shuhada'],
    FARWANIYA: ['farwaniya', 'khaitan', 'omariya', 'rabia', 'andalus', 'riggae', 'rehab', 'jleeb al-shuyoukh', 'jleeb', 'dajeej', 'abdullah al-mubarak', 'ardiya', 'firdous', 'sabah al-nasser'],
    AHMADI: ['ahmadi', 'fahaheel', 'mangaf', 'mahboula', 'abu halifa', 'sabahiya', 'reqqa', 'hadiya', 'egaila', 'dhahar', 'fintas', 'wafra', 'khiran', 'sabah al-ahmad', 'bnaider', 'zour'],
    JAHRA: ['jahra', 'saad al-abdullah', 'naeem', 'qasr', 'oyoun', 'naseem', 'taima', 'waha', 'sulaibiya', 'amghara', 'mutlaa', 'abdali'],
    MUBARAK_AL_KABEER: ['mubarak al-kabeer', 'mubarak al kabeer', 'qurain', 'qusoor', 'adan', 'sabah al-salem', 'messila', 'abu fatira', 'abu al-hasaniya', 'funitees', 'funaitees', 'subhan']
};

/**
 * Detect Kuwait Governorate from address text or metadata
 */
function detectKuwaitZone(destination = {}) {
    if (!destination) return 'OTHER';
    const combined = `${destination.governorate || ''} ${destination.city || ''} ${destination.formattedAddress || ''} ${destination.street || ''} ${destination.area || ''}`.toLowerCase();

    for (const [gov, areas] of Object.entries(KUWAIT_GOVERNORATES)) {
        if (combined.includes(gov.toLowerCase().replace(/_/g, ' '))) return gov;
        for (const area of areas) {
            if (combined.includes(area)) return gov;
        }
    }
    return 'OTHER';
}

/**
 * Generate unique Run Number (e.g. RUN-20261001-001)
 */
async function generateRunNumber() {
    const today = new Date();
    const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '');
    const prefix = `RUN-${dateStr}-`;
    
    const count = await prisma.deliveryRun.count({
        where: {
            runNumber: {
                startsWith: prefix
            }
        }
    });
    const nextSeq = String(count + 1).padStart(3, '0');
    return `${prefix}${nextSeq}`;
}

function isKuwaitParty(party = {}) {
    if (!party || typeof party !== 'object') return false;
    const code = String(party.countryCode || '').trim().toUpperCase();
    const name = String(party.country || '').trim().toLowerCase();
    if (code) return code === 'KW';
    if (name) return name === 'kw' || name === 'kuwait' || name === 'الكويت';
    return false;
}

function isLocalFleetDelivery(shipment) {
    if (!shipment) return false;
    const carrier = String(shipment.carrierCode || '').trim().toUpperCase();
    const isExternalCarrier = carrier && !['INTERNAL', 'MANUAL'].includes(carrier);
    if (isExternalCarrier) return false;
    return isKuwaitParty(shipment.destination);
}

/**
 * Get unassigned shipments ready for dispatch clustered by Zone
 * Restricted to local Kuwait non-carrier deliveries only.
 */
async function getDispatchableShipments() {
    const rawShipments = await prisma.shipment.findMany({
        where: {
            status: { in: ['approved', 'in_warehouse', 'pickup_completed', 'out_for_delivery'] },
            deliveryRunId: null
        },
        orderBy: { createdAt: 'desc' },
        include: {
            user: { select: { id: true, name: true, phone: true } },
            organization: { select: { id: true, name: true } }
        }
    });

    const shipments = rawShipments.filter(isLocalFleetDelivery);

    const clustered = {};
    for (const s of shipments) {
        const zone = detectKuwaitZone(s.destination);
        if (!clustered[zone]) clustered[zone] = [];
        clustered[zone].push({
            ...s,
            detectedZone: zone
        });
    }

    return {
        totalPending: shipments.length,
        clusters: clustered
    };
}

/**
 * Check driver's current unremitted COD holding (500 KWD / 24h ceiling)
 */
async function getDriverCodHoldingStatus(driverId, excludeShipmentIds = [], txClient = prisma) {
    if (!driverId || typeof txClient.shipment?.findMany !== 'function') {
        return {
            activeCodTotal: 0,
            overdueCount: 0,
            overdueShipments: [],
            ceilingKwd: DRIVER_COD_CEILING_KWD,
            maxAgeHours: DRIVER_COD_MAX_AGE_HOURS
        };
    }

    const shipments = await txClient.shipment.findMany({
        where: {
            assignedDriverId: driverId,
            codAmount: { gt: 0 },
            status: { in: ['out_for_delivery', 'delivered'] },
            OR: [
                { codStatus: null },
                { codStatus: { notIn: ['REMITTED', 'SETTLED'] } }
            ]
        },
        select: {
            id: true,
            trackingNumber: true,
            status: true,
            codAmount: true,
            codStatus: true,
            deliveredAt: true,
            updatedAt: true
        }
    });

    const excludeSet = new Set(excludeShipmentIds || []);
    const cutoff = new Date(Date.now() - DRIVER_COD_MAX_AGE_HOURS * 60 * 60 * 1000);

    let activeCodTotal = 0;
    const overdueShipments = [];

    for (const s of shipments || []) {
        if (excludeSet.has(s.id)) continue;
        const amt = Number(s.codAmount || 0);
        if (amt <= 0) continue;
        activeCodTotal += amt;

        if (s.status === 'delivered') {
            const refDate = s.deliveredAt || s.updatedAt;
            if (refDate && new Date(refDate) < cutoff) {
                overdueShipments.push({
                    id: s.id,
                    trackingNumber: s.trackingNumber,
                    codAmount: amt,
                    deliveredAt: s.deliveredAt || s.updatedAt
                });
            }
        }
    }

    return {
        activeCodTotal: Number(activeCodTotal.toFixed(3)),
        overdueCount: overdueShipments.length,
        overdueShipments,
        ceilingKwd: DRIVER_COD_CEILING_KWD,
        maxAgeHours: DRIVER_COD_MAX_AGE_HOURS
    };
}

/**
 * Create a new Delivery Run with assigned shipments
 */
async function createDeliveryRun({ driverId, vehicleId, zone, shipmentIds = [], notes, overrideReason, callerRole, createdById }) {
    if (!shipmentIds || shipmentIds.length === 0) {
        throw makeFleetError('At least one shipment must be selected for a delivery run', 400);
    }

    const runNumber = await generateRunNumber();

    // Verify shipments exist and are unassigned
    const shipments = await prisma.shipment.findMany({
        where: { id: { in: shipmentIds } }
    });

    if (shipments.length !== shipmentIds.length) {
        throw makeFleetError('One or more selected shipments could not be found', 404);
    }

    let totalCodExpected = 0;
    for (const s of shipments) {
        if (s.codAmount) {
            totalCodExpected += Number(s.codAmount);
        }
    }

    let codCeilingOverride = null;
    if (driverId && totalCodExpected > 0) {
        const holding = await getDriverCodHoldingStatus(driverId, shipmentIds);
        const projectedTotalCod = Number((holding.activeCodTotal + totalCodExpected).toFixed(3));
        const exceedsAmount = projectedTotalCod > DRIVER_COD_CEILING_KWD;
        const exceedsAge = holding.overdueCount > 0;

        if (exceedsAmount || exceedsAge) {
            const canOverride = Boolean(overrideReason && String(overrideReason).trim()) && ['admin', 'accounting'].includes(callerRole);
            if (!canOverride) {
                throw makeFleetError(
                    `Driver COD dispatch ceiling exceeded (${projectedTotalCod.toFixed(3)} KWD / ${DRIVER_COD_CEILING_KWD} KWD limit, ${holding.overdueCount} overdue >${DRIVER_COD_MAX_AGE_HOURS}h). Admin or accounting overrideReason is required.`,
                    400,
                    'DRIVER_COD_LIMIT_EXCEEDED'
                );
            }
            codCeilingOverride = {
                reason: String(overrideReason).trim(),
                by: createdById || null,
                role: callerRole,
                projectedTotalCod,
                overdueCount: holding.overdueCount,
                overriddenAt: new Date().toISOString()
            };
        }
    }

    const run = await prisma.deliveryRun.create({
        data: {
            runNumber,
            driverId: driverId || null,
            vehicleId: vehicleId || null,
            zone: zone || 'ALL',
            status: driverId ? 'ASSIGNED' : 'DRAFT',
            totalStops: shipments.length,
            totalCodExpected,
            notes: notes || null,
            metadata: codCeilingOverride ? { codCeilingOverride } : undefined,
            createdById: createdById || null
        }
    });

    // Update shipments to link with this run
    let seq = 1;
    for (const s of shipments) {
        const history = Array.isArray(s.history) ? s.history : [];
        const newHistory = compactHistory([
            ...history,
            {
                location: s.currentLocation || 'Target Kuwait Hub',
                status: 'out_for_delivery',
                description: `Assigned to Delivery Run ${runNumber}`,
                source: 'fleet_dispatch',
                timestamp: new Date()
            }
        ]);

        const updatedShipment = await prisma.shipment.update({
            where: { id: s.id },
            data: {
                deliveryRunId: run.id,
                stopSequence: seq++,
                assignedDriverId: driverId || s.assignedDriverId,
                status: 'out_for_delivery',
                history: newHistory
            }
        });

        dispatchStatusUpdatedWebhook(updatedShipment, s.status, {
            deliveryRunNumber: runNumber
        });

        // Trigger WhatsApp Out For Delivery notification to recipient
        try {
            chatwootNotificationService.triggerShipmentNotification('out_for_delivery', {
                ...s,
                status: 'out_for_delivery'
            });
        } catch (notifErr) {
            logger.warn(`Failed sending out_for_delivery WhatsApp for ${s.trackingNumber}:`, notifErr.message);
        }
    }

    return getDeliveryRunById(run.id);
}

/**
 * Get delivery runs with filters
 */
async function getDeliveryRuns({ status, driverId, zone, limit = 50, page = 1 }) {
    const where = {};
    if (status && status !== 'ALL') where.status = status;
    if (driverId) where.driverId = driverId;
    if (zone && zone !== 'ALL') where.zone = zone;

    const skip = (page - 1) * limit;

    const [total, runs] = await Promise.all([
        prisma.deliveryRun.count({ where }),
        prisma.deliveryRun.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            skip,
            take: limit,
            include: {
                driver: { select: { id: true, name: true, phone: true, email: true } },
                vehicle: { select: { id: true, plateNumber: true, make: true, model: true } },
                _count: { select: { shipments: true } }
            }
        })
    ]);

    return {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        runs
    };
}

/**
 * Get full run details by ID including sequenced shipments
 */
async function getDeliveryRunById(id) {
    const run = await prisma.deliveryRun.findUnique({
        where: { id },
        include: {
            driver: { select: { id: true, name: true, phone: true, email: true } },
            vehicle: { select: { id: true, plateNumber: true, make: true, model: true } },
            shipments: {
                orderBy: { stopSequence: 'asc' },
                include: {
                    user: { select: { id: true, name: true, phone: true } },
                    organization: { select: { id: true, name: true } }
                }
            }
        }
    });

    if (!run) throw new Error('Delivery run not found');
    return run;
}

/**
 * Get active delivery run for a specific driver
 */
async function getDriverActiveRun(driverId) {
    const run = await prisma.deliveryRun.findFirst({
        where: {
            driverId,
            status: { in: ['ASSIGNED', 'IN_TRANSIT'] }
        },
        orderBy: { createdAt: 'desc' },
        include: {
            vehicle: { select: { id: true, plateNumber: true, make: true, model: true } },
            shipments: {
                orderBy: { stopSequence: 'asc' },
                include: {
                    user: { select: { id: true, name: true, phone: true } },
                    organization: { select: { id: true, name: true } }
                }
            }
        }
    });

    return run;
}

/**
 * Driver completes a delivery stop with digital POD & COD collection
 */
async function completeDeliveryStop({
    shipmentId,
    trackingNumber,
    driverId,
    callerRole,
    recipientName,
    signatureUrl,
    photoUrl,
    location,
    collectedCodAmount,
    paymentMethod = 'CASH',
    paymentReference = null,
    receiptPhotoUrl = null,
    overrideReason = null,
    notes
}) {
    const method = normalizeCodPaymentMethod(paymentMethod);
    const isCash = method === 'CASH';

    const txResult = await runInTransaction(async (tx) => {
        const shipment = await tx.shipment.findFirst({
            where: shipmentId ? { id: shipmentId } : { trackingNumber }
        });

        if (!shipment) throw makeFleetError('Shipment not found', 404);

        // Idempotency guard: prevent double COD addition if already delivered
        if (shipment.status === 'delivered') {
            return { shipment, updatedShipment: shipment, alreadyDelivered: true };
        }

        // Fetch run upfront if needed for driver ownership or counter updates
        let run = null;
        if (shipment.deliveryRunId) {
            run = await tx.deliveryRun.findUnique({
                where: { id: shipment.deliveryRunId },
                include: { shipments: true }
            });
        }

        // Enforce driver ownership when caller is driver
        if (callerRole === 'driver') {
            const ownerDriverId = shipment.assignedDriverId || run?.driverId || null;
            if (!ownerDriverId || ownerDriverId !== driverId) {
                throw makeFleetError('You are not assigned to this shipment', 403, 'FORBIDDEN_DRIVER_SHIPMENT');
            }
        }

        // Lock collectedCodAmount against shipment.codAmount
        const expectedCod = shipment.codAmount ? Number(shipment.codAmount) : 0;
        const codAmt = (collectedCodAmount !== undefined && collectedCodAmount !== null && collectedCodAmount !== '')
            ? Number(collectedCodAmount)
            : expectedCod;

        if (expectedCod > 0) {
            if (!Number.isFinite(codAmt) || codAmt < 0) {
                throw makeFleetError('Invalid collectedCodAmount', 400);
            }
            if (codAmt < expectedCod) {
                const isOpsOrAccounting = callerRole && ['admin', 'accounting', 'manager', 'staff'].includes(callerRole);
                const hasOverride = Boolean(overrideReason && String(overrideReason).trim());
                if (!isOpsOrAccounting || !hasOverride) {
                    throw makeFleetError(
                        `Collected COD amount (${codAmt.toFixed(3)}) cannot be less than expected COD amount (${expectedCod.toFixed(3)}) without an ops/accounting overrideReason`,
                        400,
                        'COD_UNDER_COLLECTION_BLOCKED'
                    );
                }
            }
        }

        const history = Array.isArray(shipment.history) ? shipment.history : [];
        const newHistoryEntry = {
            location: location || shipment.destination?.city || 'Customer Doorstep',
            status: 'delivered',
            description: `Delivered to ${recipientName || 'Recipient'}. POD Signature & Photo recorded. ${codAmt > 0 ? `COD Collected: ${codAmt} KWD via ${method}` : ''}`,
            source: 'driver_pod',
            timestamp: new Date()
        };

        const existingDocs = shipment.documents && typeof shipment.documents === 'object' ? shipment.documents : {};
        const updatedDocs = codAmt > 0
            ? {
                ...existingDocs,
                codCollection: {
                    amount: codAmt,
                    expectedAmount: expectedCod,
                    method,
                    paymentReference: paymentReference || null,
                    receiptPhotoUrl: receiptPhotoUrl || null,
                    overrideReason: overrideReason ? String(overrideReason).trim() : null,
                    collectedAt: new Date().toISOString(),
                    collectedById: driverId || null
                }
            }
            : existingDocs;

        // Route CASH -> COLLECTED (held in driver bag -> 1020) vs KNET/WAMD/LINK -> REMITTED (skips 1020 cash bag liability)
        const nextCodStatus = codAmt > 0
            ? (isCash ? 'COLLECTED' : 'REMITTED')
            : shipment.codStatus;

        const updatedShipment = await tx.shipment.update({
            where: { id: shipment.id },
            data: {
                status: 'delivered',
                deliveredAt: new Date(),
                podRecipientName: recipientName || null,
                podSignatureUrl: signatureUrl || null,
                podPhotoUrl: photoUrl || null,
                podLocation: location || null,
                podTimestamp: new Date(),
                codStatus: nextCodStatus,
                documents: updatedDocs,
                history: compactHistory([...history, newHistoryEntry])
            }
        });

        // Auto-post driver COD collection GL entry:
        // CASH -> Dr 1020 Cash in Transit / Cr 2100 Merchant Escrow
        // KNET/WAMD/LINK -> Dr 1010 POS/Online Clearing / Cr 2100 Merchant Escrow (skip 1020)
        if (codAmt > 0) {
            try {
                await postDriverCodCollectionEntry({
                    shipmentId: updatedShipment.id,
                    trackingNumber: updatedShipment.trackingNumber,
                    organizationId: updatedShipment.organizationId,
                    codAmount: codAmt,
                    currency: updatedShipment.currency || 'KWD',
                    driverId: driverId || updatedShipment.assignedDriverId,
                    createdById: driverId,
                    paymentMethod: method
                }, tx);
                logger.info(`GL COD collection (${method}) entry posted for shipment ${updatedShipment.trackingNumber} amount ${codAmt}`);
            } catch (glErr) {
                logger.warn(`GL COD collection entry skipped for ${updatedShipment.trackingNumber}:`, glErr.message);
            }

            // For physical CASH collection, record DELIVERY_COD_CASH in per-driver vault sub-ledger
            // (KNET/WAMD/LINK never inflate physical cash custody)
            if (isCash && typeof tx.driverVaultEntry?.create === 'function') {
                const effectiveDriverId = driverId || updatedShipment.assignedDriverId;
                if (effectiveDriverId) {
                    await driverVaultService.recordVaultEntry({
                        driverId: effectiveDriverId,
                        entryType: 'DEBIT',
                        sourceType: 'DELIVERY_COD_CASH',
                        amount: codAmt,
                        currency: updatedShipment.codCurrency || updatedShipment.currency || 'KWD',
                        shipmentId: updatedShipment.id,
                        deliveryRunId: updatedShipment.deliveryRunId || null,
                        notes: `COD cash collected at delivery for ${updatedShipment.trackingNumber}`,
                        createdById: effectiveDriverId
                    }, tx);
                }
            }

            // For non-cash POS/Online collection, credit merchant escrow sub-ledger immediately since it bypasses driver cash bag remittance
            if (!isCash && updatedShipment.organizationId) {
                await financeLedgerService.createLedgerEntry(
                    updatedShipment.organizationId,
                    {
                        sourceRepo: 'Shipment',
                        sourceId: updatedShipment.id,
                        amount: codAmt,
                        currency: updatedShipment.codCurrency || updatedShipment.currency || 'KWD',
                        entryType: 'CREDIT',
                        category: 'COD_COLLECTED_ESCROW',
                        description: `COD collected via ${method} for shipment ${updatedShipment.trackingNumber}`,
                        reference: updatedShipment.trackingNumber,
                        createdBy: driverId,
                        metadata: {
                            paymentMethod: method,
                            paymentReference: paymentReference || null,
                            driverId: driverId || updatedShipment.assignedDriverId,
                            trackingNumber: updatedShipment.trackingNumber
                        }
                    },
                    tx
                );
            }
        }

        // Update the Delivery Run counters (only CASH adds to physical cash bag totalCodCollected)
        if (run) {
            const completedCount = (run.shipments || []).filter(s => s.id === shipment.id || s.status === 'delivered').length;
            const failedCount = (run.shipments || []).filter(s => s.id !== shipment.id && s.status === 'exception').length;
            const newCollected = Number(run.totalCodCollected || 0) + (isCash ? codAmt : 0);

            const isAllFinished = (completedCount + failedCount) >= run.totalStops;

            await tx.deliveryRun.update({
                where: { id: run.id },
                data: {
                    status: isAllFinished ? 'COMPLETED' : 'IN_TRANSIT',
                    startedAt: run.startedAt || new Date(),
                    completedAt: isAllFinished ? new Date() : null,
                    completedStops: completedCount,
                    failedStops: failedCount,
                    totalCodCollected: newCollected
                }
            });
        }

        return { shipment, updatedShipment, alreadyDelivered: false };
    });

    if (txResult.alreadyDelivered) {
        return txResult.updatedShipment;
    }

    const { shipment, updatedShipment } = txResult;

    // Trigger WhatsApp Delivered notification with Proof of Delivery confirmation
    try {
        chatwootNotificationService.triggerShipmentNotification('delivered', updatedShipment);
    } catch (err) {
        logger.warn(`Failed sending delivered WhatsApp for ${shipment.trackingNumber}:`, err.message);
    }

    dispatchStatusUpdatedWebhook(updatedShipment, shipment.status, {
        deliveredAt: updatedShipment.deliveredAt ? updatedShipment.deliveredAt.toISOString() : new Date().toISOString(),
        recipientName: recipientName || null
    });

    return updatedShipment;
}

/**
 * Driver marks a stop as failed / exception
 */
async function recordDeliveryException({
    shipmentId,
    trackingNumber,
    driverId,
    failureReason,
    failureNotes,
    rescheduleDate
}) {
    const shipment = await prisma.shipment.findFirst({
        where: shipmentId ? { id: shipmentId } : { trackingNumber }
    });

    if (!shipment) throw new Error('Shipment not found');

    const history = Array.isArray(shipment.history) ? shipment.history : [];
    const reasonText = failureReason ? failureReason.replace(/_/g, ' ') : 'Delivery Attempt Failed';

    const newHistoryEntry = {
        location: shipment.destination?.city || 'Recipient Location',
        status: 'exception',
        description: `Delivery Failed: ${reasonText}. ${failureNotes ? `Notes: ${failureNotes}` : ''} ${rescheduleDate ? `(Rescheduled for ${rescheduleDate})` : ''}`,
        source: 'driver_exception',
        timestamp: new Date()
    };

    const updatedShipment = await prisma.shipment.update({
        where: { id: shipment.id },
        data: {
            status: 'exception',
            failureReason: failureReason || 'FAILED_ATTEMPT',
            failureNotes: failureNotes || null,
            estimatedDelivery: rescheduleDate ? new Date(rescheduleDate) : shipment.estimatedDelivery,
            history: compactHistory([...history, newHistoryEntry])
        }
    });

    if (shipment.deliveryRunId) {
        const run = await prisma.deliveryRun.findUnique({
            where: { id: shipment.deliveryRunId },
            include: { shipments: true }
        });

        if (run) {
            const completedCount = run.shipments.filter(s => s.status === 'delivered').length;
            const failedCount = run.shipments.filter(s => s.id === shipment.id || s.status === 'exception').length;
            const isAllFinished = (completedCount + failedCount) >= run.totalStops;

            await prisma.deliveryRun.update({
                where: { id: run.id },
                data: {
                    status: isAllFinished ? 'COMPLETED' : 'IN_TRANSIT',
                    completedStops: completedCount,
                    failedStops: failedCount,
                    completedAt: isAllFinished ? new Date() : null
                }
            });
        }
    }

    dispatchStatusUpdatedWebhook(updatedShipment, shipment.status, {
        failureReason: updatedShipment.failureReason || null,
        failureNotes: updatedShipment.failureNotes || null
    });

    return updatedShipment;
}

/**
 * Cashier reconciles Driver COD money bag into the Main Cash Vault (General Ledger)
 * Unified transactional settlement: marks delivered COD shipments REMITTED,
 * credits merchant escrow (COD_COLLECTED_ESCROW), posts GL 1030/1020 once (with countedAmount variance).
 */
async function settleDeliveryRunCod(runIdOrObj, maybeCashierUser) {
    const isObj = typeof runIdOrObj === 'object' && runIdOrObj !== null;
    const runId = isObj ? runIdOrObj.runId : runIdOrObj;
    const cashierUser = isObj ? (runIdOrObj.cashierUser || maybeCashierUser) : maybeCashierUser;
    const countedAmount = isObj ? runIdOrObj.countedAmount : undefined;
    const resolutionType = isObj ? runIdOrObj.resolutionType : undefined;
    const notes = isObj ? runIdOrObj.notes : undefined;

    const useUnifiedVault =
        typeof prisma.codHandoverBatch?.create === 'function' &&
        typeof prisma.driverVaultEntry?.create === 'function';

    if (useUnifiedVault) {
        const run = await prisma.deliveryRun.findUnique({
            where: { id: runId },
            include: { driver: true, shipments: true }
        });
        if (!run) throw makeFleetError('Delivery run not found', 404);
        if (run.codSettled) throw makeFleetError('This delivery run COD has already been settled', 400);

        const expectedCashAmt = Number(run.totalCodCollected || 0);
        let countedAmt = expectedCashAmt;
        if (countedAmount !== undefined && countedAmount !== null && countedAmount !== '') {
            countedAmt = Number(countedAmount);
            if (!Number.isFinite(countedAmt) || countedAmt < 0) {
                throw makeFleetError('Invalid countedAmount', 400);
            }
        }
        const variance = Number((countedAmt - expectedCashAmt).toFixed(3));
        const cashCodShipments = (run.shipments || []).filter(
            (s) => s.status === 'delivered' && Number(s.codAmount || 0) > 0 && s.codStatus !== 'REMITTED' && s.codStatus !== 'SETTLED'
        );

        let batch = null;
        let verification = null;
        if (run.driverId && (expectedCashAmt > 0 || countedAmt > 0 || cashCodShipments.length > 0)) {
            batch = await driverVaultService.requestHandoverBatch({
                driverId: run.driverId,
                declaredCashAmount: countedAmt,
                shipmentIds: cashCodShipments.map((s) => s.id),
                deliveryRunId: run.id,
                notes: notes || `Delivery run settlement (${run.runNumber})`,
                requestedById: cashierUser?.id || run.driverId
            });

            const resolvedType = resolutionType || (variance < 0 ? 'DRIVER_RECEIVABLE_1160' : 'EXACT');
            verification = await driverVaultService.verifyHandoverBatch({
                batchId: batch.id,
                driverId: run.driverId,
                verifiedCashAmount: countedAmt,
                resolutionType: resolvedType,
                notes: notes || `Delivery run settlement (${run.runNumber})`,
                verifiedById: cashierUser?.id || null
            });
        }

        return await runInTransaction(async (tx) => {
            for (const s of cashCodShipments) {
                const sCod = Number(s.codAmount || 0);
                if (s.organizationId && s.organizationId !== run.driver?.organizationId && sCod > 0) {
                    await financeLedgerService.createLedgerEntry(
                        s.organizationId,
                        {
                            sourceRepo: 'Shipment',
                            sourceId: s.id,
                            amount: sCod,
                            currency: s.codCurrency || s.currency || 'KWD',
                            entryType: 'CREDIT',
                            category: 'COD_COLLECTED_ESCROW',
                            description: `COD collected & remitted at hub for shipment ${s.trackingNumber} (Run ${run.runNumber})`,
                            reference: s.trackingNumber,
                            createdBy: cashierUser?.id,
                            metadata: {
                                runId: run.id,
                                runNumber: run.runNumber,
                                driverId: run.driverId,
                                trackingNumber: s.trackingNumber,
                                handoverBatchId: batch?.id || null
                            }
                        },
                        tx
                    );
                }
            }

            const existingMetadata = run.metadata && typeof run.metadata === 'object' ? run.metadata : {};
            const updatedRun = await tx.deliveryRun.update({
                where: { id: runId },
                data: {
                    codSettled: true,
                    codSettledAt: new Date(),
                    metadata: {
                        ...existingMetadata,
                        codSettlement: {
                            expectedAmount: expectedCashAmt,
                            countedAmount: countedAmt,
                            variance,
                            remittedShipmentCount: cashCodShipments.length,
                            handoverBatchId: batch?.id || null,
                            journalEntryId: verification?.journalEntry?.id || null,
                            settledById: cashierUser?.id || null,
                            settledAt: new Date().toISOString(),
                            notes: notes || null
                        }
                    }
                }
            });

            return updatedRun;
        });
    }

    return await runInTransaction(async (tx) => {
        const run = await tx.deliveryRun.findUnique({
            where: { id: runId },
            include: {
                driver: true,
                shipments: true
            }
        });

        if (!run) throw makeFleetError('Delivery run not found', 404);
        if (run.codSettled) throw makeFleetError('This delivery run COD has already been settled', 400);

        const expectedCashAmt = Number(run.totalCodCollected || 0);
        let countedAmt = expectedCashAmt;
        if (countedAmount !== undefined && countedAmount !== null && countedAmount !== '') {
            countedAmt = Number(countedAmount);
            if (!Number.isFinite(countedAmt) || countedAmt < 0) {
                throw makeFleetError('Invalid countedAmount', 400);
            }
        }
        const variance = Number((countedAmt - expectedCashAmt).toFixed(3));

        const cashCodShipments = (run.shipments || []).filter(
            (s) => s.status === 'delivered' && Number(s.codAmount || 0) > 0 && s.codStatus !== 'REMITTED' && s.codStatus !== 'SETTLED'
        );

        if (cashCodShipments.length > 0 && typeof tx.shipment?.updateMany === 'function') {
            await tx.shipment.updateMany({
                where: { id: { in: cashCodShipments.map((s) => s.id) } },
                data: { codStatus: 'REMITTED' }
            });
        }

        // Credit merchant escrow for each remitted COD shipment (idempotent by sourceRepo/sourceId/category)
        for (const s of cashCodShipments) {
            const sCod = Number(s.codAmount || 0);
            if (s.organizationId && s.organizationId !== run.driver?.organizationId && sCod > 0) {
                await financeLedgerService.createLedgerEntry(
                    s.organizationId,
                    {
                        sourceRepo: 'Shipment',
                        sourceId: s.id,
                        amount: sCod,
                        currency: s.codCurrency || s.currency || 'KWD',
                        entryType: 'CREDIT',
                        category: 'COD_COLLECTED_ESCROW',
                        description: `COD collected & remitted at hub for shipment ${s.trackingNumber} (Run ${run.runNumber})`,
                        reference: s.trackingNumber,
                        createdBy: cashierUser?.id,
                        metadata: {
                            runId: run.id,
                            runNumber: run.runNumber,
                            driverId: run.driverId,
                            trackingNumber: s.trackingNumber
                        }
                    },
                    tx
                );
            }
        }

        const existingMetadata = run.metadata && typeof run.metadata === 'object' ? run.metadata : {};
        const updatedRun = await tx.deliveryRun.update({
            where: { id: runId },
            data: {
                codSettled: true,
                codSettledAt: new Date(),
                metadata: {
                    ...existingMetadata,
                    codSettlement: {
                        expectedAmount: expectedCashAmt,
                        countedAmount: countedAmt,
                        variance,
                        remittedShipmentCount: cashCodShipments.length,
                        settledById: cashierUser?.id || null,
                        settledAt: new Date().toISOString(),
                        notes: notes || null
                    }
                }
            }
        });

        // Post automated journal entry from Driver Cash in Transit (1020) to Hub Vault Safe (1030) once (idempotent via sourceType/sourceId)
        if (expectedCashAmt > 0 || countedAmt > 0) {
            const glLines = [];
            if (countedAmt > 0) {
                glLines.push({
                    accountCode: '1030', // Hub Vault Safe
                    debit: countedAmt,
                    credit: 0,
                    memo: `Cash received from Driver ${run.driver?.name || ''} - Run ${run.runNumber}`
                });
            }
            if (expectedCashAmt > 0) {
                glLines.push({
                    accountCode: '1020', // Cash in Transit - Driver COD
                    debit: 0,
                    credit: expectedCashAmt,
                    memo: `Clearing driver in-transit COD - Run ${run.runNumber}`
                });
            }
            if (variance < 0) {
                glLines.push({
                    accountCode: '6050', // Cash Over & Short Variance (shortage)
                    debit: Math.abs(variance),
                    credit: 0,
                    memo: `Cash shortage variance on Run ${run.runNumber} (Expected ${expectedCashAmt.toFixed(3)}, Counted ${countedAmt.toFixed(3)})`
                });
            } else if (variance > 0) {
                glLines.push({
                    accountCode: '6050', // Cash Over & Short Variance (overage)
                    debit: 0,
                    credit: variance,
                    memo: `Cash overage variance on Run ${run.runNumber} (Expected ${expectedCashAmt.toFixed(3)}, Counted ${countedAmt.toFixed(3)})`
                });
            }

            await postJournalEntry({
                entryNumber: `REMIT-${run.runNumber}`,
                date: new Date(),
                reference: run.runNumber,
                sourceType: 'COD_REMITTANCE',
                sourceId: `run:${run.id}`,
                memo: `Driver COD Remittance: ${run.driver?.name || 'Driver'} for Run ${run.runNumber}`,
                notes: notes || `Driver COD Remittance for Run ${run.runNumber}`,
                createdById: cashierUser?.id,
                approvedById: cashierUser?.id,
                lines: glLines
            }, tx);
            logger.info(`COD remittance journal posted for run ${run.runNumber} expected=${expectedCashAmt} counted=${countedAmt} variance=${variance}`);
        }

        return updatedRun;
    });
}

/**
 * Driver Van Custody Summary: shipments with status in ['picked_up', 'exception'] assigned to driver, not yet checked into warehouse
 */
async function getDriverVanCustodySummary({ driverId = null } = {}) {
    const where = {
        status: { in: ['picked_up', 'exception'] },
        ...(driverId ? { assignedDriverId: driverId } : { assignedDriverId: { not: null } })
    };

    const shipments = await prisma.shipment.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        select: {
            id: true,
            trackingNumber: true,
            status: true,
            assignedDriverId: true,
            assignedDriver: { select: { id: true, name: true, phone: true } },
            organizationId: true,
            organization: { select: { id: true, name: true } },
            codAmount: true,
            codCurrency: true,
            codStatus: true,
            failureReason: true,
            failureNotes: true,
            deliveryRunId: true,
            updatedAt: true,
            createdAt: true
        }
    });

    const driverMap = new Map();
    let pickedUpCount = 0;
    let exceptionCount = 0;

    for (const s of shipments) {
        if (s.status === 'picked_up') pickedUpCount++;
        if (s.status === 'exception') exceptionCount++;

        const dId = s.assignedDriverId || 'unassigned';
        if (!driverMap.has(dId)) {
            driverMap.set(dId, {
                driverId: dId,
                driverName: s.assignedDriver?.name || 'Unknown Driver',
                driverPhone: s.assignedDriver?.phone || null,
                totalCount: 0,
                pickedUpCount: 0,
                exceptionCount: 0,
                shipments: []
            });
        }
        const group = driverMap.get(dId);
        group.totalCount++;
        if (s.status === 'picked_up') group.pickedUpCount++;
        if (s.status === 'exception') group.exceptionCount++;
        group.shipments.push(s);
    }

    return {
        totalCount: shipments.length,
        pickedUpCount,
        exceptionCount,
        byDriver: Array.from(driverMap.values()),
        shipments
    };
}

/**
 * Vehicles Management
 */
async function getVehicles() {
    return prisma.vehicle.findMany({
        where: { active: true },
        include: {
            driver: { select: { id: true, name: true, phone: true } },
            _count: { select: { runs: true } }
        },
        orderBy: { createdAt: 'desc' }
    });
}

async function createVehicle(data) {
    return prisma.vehicle.create({
        data: {
            plateNumber: data.plateNumber,
            make: data.make || null,
            model: data.model || null,
            year: data.year ? parseInt(data.year) : null,
            driverId: data.driverId || null,
            capacityParcels: data.capacityParcels ? parseInt(data.capacityParcels) : 50,
            capacityWeightKg: data.capacityWeightKg ? parseFloat(data.capacityWeightKg) : 500.0,
            registrationExpiry: data.registrationExpiry ? new Date(data.registrationExpiry) : null,
            insuranceExpiry: data.insuranceExpiry ? new Date(data.insuranceExpiry) : null,
            odometerKm: data.odometerKm ? parseInt(data.odometerKm) : 0,
            notes: data.notes || null
        }
    });
}

async function updateVehicle(id, data) {
    const updateData = { ...data };
    if (updateData.year) updateData.year = parseInt(updateData.year);
    if (updateData.capacityParcels) updateData.capacityParcels = parseInt(updateData.capacityParcels);
    if (updateData.capacityWeightKg) updateData.capacityWeightKg = parseFloat(updateData.capacityWeightKg);
    if (updateData.odometerKm) updateData.odometerKm = parseInt(updateData.odometerKm);
    if (updateData.registrationExpiry) updateData.registrationExpiry = new Date(updateData.registrationExpiry);
    if (updateData.insuranceExpiry) updateData.insuranceExpiry = new Date(updateData.insuranceExpiry);

    return prisma.vehicle.update({
        where: { id },
        data: updateData
    });
}

module.exports = {
    detectKuwaitZone,
    getDriverCodHoldingStatus,
    getDriverVanCustodySummary,
    getDispatchableShipments,
    createDeliveryRun,
    getDeliveryRuns,
    getDeliveryRunById,
    getDriverActiveRun,
    completeDeliveryStop,
    recordDeliveryException,
    settleDeliveryRunCod,
    getVehicles,
    createVehicle,
    updateVehicle
};
