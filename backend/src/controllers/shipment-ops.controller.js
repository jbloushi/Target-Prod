/**
 * Shipment Ops Controller
 * updateShipmentStatus, generateLabel, pickupShipment, processWarehouseScan
 */
const config = require('../config/config');
const { prisma } = require('../config/database');
const pickupController = require('./pickup.controller');
const logger = require('../utils/logger');
const path = require('path');
const fs = require('fs');
const { SHIPMENT_STATUSES, MANUAL_SHIPMENT_STATUSES } = require('../constants/statusConstants');
const { canUpdateShipmentStatus, isInternalShipment, compactHistory } = require('./shipment.helpers');
const { canAccessShipment } = require('../middleware/authorize.middleware');
const { hasCapability, isUserRateSuppressed } = require('../middleware/rbac.policy');
const { buildExactShipmentInvoiceConditions } = require('../utils/invoiceSearch.util');
const chatwootNotificationService = require('../services/chatwootNotificationService');
const ShipmentLifecycleService = require('../services/ShipmentLifecycleService');
const WebhookDispatcher = require('../services/WebhookDispatcher');
const podStorageService = require('../services/podStorage.service');
const driverVaultService = require('../services/driverVault.service');
const generalLedgerService = require('../services/generalLedger.service');

const normalizePodLocation = (podLocation, coordinates) => {
    if (podLocation && typeof podLocation === 'object' && !Array.isArray(podLocation)) {
        const lat = Number(podLocation.lat ?? podLocation.latitude);
        const lng = Number(podLocation.lng ?? podLocation.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
            return { lat, lng };
        }
    }
    if (Array.isArray(coordinates) && coordinates.length >= 2) {
        const lat = Number(coordinates[0]);
        const lng = Number(coordinates[1]);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
            return { lat, lng };
        }
    }
    if (coordinates && typeof coordinates === 'object' && !Array.isArray(coordinates)) {
        const lat = Number(coordinates.lat ?? coordinates.latitude);
        const lng = Number(coordinates.lng ?? coordinates.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
            return { lat, lng };
        }
    }
    return null;
};

const dispatchStatusUpdatedWebhook = (updatedShipment, previousStatus, extra = {}) => {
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
        logger.warn(`[ShipmentOps] Failed to dispatch shipment.status_updated webhook for ${updatedShipment.trackingNumber}: ${err.message}`);
    });
};

exports.updateShipmentStatus = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const { status, description } = req.body;
        if (!status) return res.status(400).json({ success: false, error: 'Status is required' });
        if (!SHIPMENT_STATUSES.includes(status)) {
            return res.status(400).json({ success: false, error: `Invalid status '${status}'. Valid: ${SHIPMENT_STATUSES.join(', ')}` });
        }

        const shipment = await prisma.shipment.findUnique({ where: { trackingNumber } });
        if (!shipment) return res.status(404).json({ success: false, error: 'Shipment not found' });
        if (!canAccessShipment(req, shipment)) return res.status(403).json({ success: false, error: 'Permission denied' });

        if (isInternalShipment(shipment) && !MANUAL_SHIPMENT_STATUSES.includes(status)) {
            return res.status(400).json({ success: false, error: `Invalid manual shipment status '${status}'. Valid: ${MANUAL_SHIPMENT_STATUSES.join(', ')}` });
        }

        if (!canUpdateShipmentStatus(req.user, shipment, status)) {
            return res.status(403).json({ success: false, error: 'Permission denied to update shipment status' });
        }

        const actorName = req.user?.name || req.user?.email || 'Operations Staff';
        const actorRole = req.user?.role || 'staff';
        const actorId = req.user?.id || null;
        const history = Array.isArray(shipment.history) ? shipment.history : [];
        const newHistoryEntry = {
            location: shipment.currentLocation,
            status,
            description: description ? `${description} (by ${actorName})` : `Status updated to ${status} by ${actorName}`,
            author: actorName,
            authorId: actorId,
            authorRole: actorRole,
            source: 'platform',
            timestamp: new Date()
        };

        const updated = await prisma.shipment.update({
            where: { id: shipment.id },
            data: {
                status,
                history: compactHistory([...history, newHistoryEntry])
            }
        });

        // Record persistent audit log for the status change
        try {
            await prisma.shipmentAuditLog.create({
                data: {
                    shipmentId: shipment.id,
                    trackingNumber: shipment.trackingNumber,
                    actorType: (actorRole || 'ADMIN').toUpperCase(),
                    actorId,
                    actorName,
                    action: 'STATUS_UPDATED',
                    fieldChanges: {
                        oldStatus: shipment.status,
                        newStatus: status,
                        reason: description || null
                    },
                    ipAddress: req.ip || req.headers?.['x-forwarded-for'] || null
                }
            });
        } catch (auditErr) {
            logger.warn(`[AuditLog Warning] Failed to record status change audit log for ${shipment.trackingNumber}: ${auditErr.message}`);
        }

        try {
            const jobQueue = require('../services/queue/jobQueue');
            jobQueue.enqueue('tryton_dual_write', {
                action: 'UPDATE_STATUS',
                trackingNumber: updated.trackingNumber,
                status
            }).catch(() => {});
        } catch (_) {}

        logger.info(`Shipment ${trackingNumber} status updated to ${status}`);
        const eventType = chatwootNotificationService.mapStatusToNotificationEvent(status, description);
        if (eventType) {
            chatwootNotificationService.triggerShipmentNotification(eventType, updated);
        }
        dispatchStatusUpdatedWebhook(updated, shipment.status, {
            description: description || undefined
        });
        res.status(200).json({ success: true, data: updated, message: 'Shipment status updated successfully' });
    } catch (error) {
        logger.error('Error updating shipment status:', error);
        res.status(500).json({ success: false, error: 'Failed to update shipment status', details: process.env.NODE_ENV === 'development' ? error.message : undefined });
    }
};

const escapeHtml = (unsafe) => {
    if (unsafe == null) return '';
    return String(unsafe)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

exports.generateLabel = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const shipment = await prisma.shipment.findUnique({ where: { trackingNumber } });
        if (!shipment) return res.status(404).send('Shipment not found');
        if (!canAccessShipment(req, shipment)) return res.status(403).send('Permission denied');

        const safeTrackingNumber = escapeHtml(trackingNumber);

        // If official carrier PDF document exists, stream or send it directly
        const existingLabel = shipment.labelUrl || shipment.awbUrl;
        if (existingLabel) {
            if (typeof existingLabel === 'string' && existingLabel.startsWith('data:application/pdf;base64,')) {
                const buffer = Buffer.from(existingLabel.split(',')[1], 'base64');
                res.setHeader('Content-Type', 'application/pdf');
                res.setHeader('Content-Disposition', `inline; filename="awb-${safeTrackingNumber}.pdf"`);
                return res.send(buffer);
            }
            if (typeof existingLabel === 'string' && existingLabel.startsWith('/uploads/documents/')) {
                const filename = existingLabel.split('/').pop();
                const filePath = path.resolve(process.cwd(), 'uploads', 'documents', filename);
                if (fs.existsSync(filePath)) {
                    res.setHeader('Content-Type', 'application/pdf');
                    res.setHeader('Content-Disposition', `inline; filename="awb-${safeTrackingNumber}.pdf"`);
                    return res.sendFile(filePath);
                }
            }
            if (/^https?:\/\//i.test(existingLabel)) {
                return res.redirect(existingLabel);
            }
        }

        const origin = shipment.origin && typeof shipment.origin === 'object' ? shipment.origin : {};
        const destination = shipment.destination && typeof shipment.destination === 'object' ? shipment.destination : {};
        const safeOriginContact = escapeHtml(origin.contactPerson || '');
        const safeOriginCompany = origin.company ? `${escapeHtml(origin.company)}<br>` : '';
        const safeOriginAddress = escapeHtml(origin.formattedAddress || 'N/A');
        const safeOriginCity = escapeHtml(origin.city || '');
        const safeOriginCountry = escapeHtml(origin.countryCode || '');
        const safeOriginPhone = escapeHtml(origin.phone || '');

        const safeDestContact = escapeHtml(destination.contactPerson || '');
        const safeDestCompany = destination.company ? `${escapeHtml(destination.company)}<br>` : '';
        const safeDestAddress = escapeHtml(destination.formattedAddress || 'N/A');
        const safeDestCity = escapeHtml(destination.city || '');
        const safeDestCountry = escapeHtml(destination.countryCode || '');
        const safeDestPhone = escapeHtml(destination.phone || '');

        const safeStatus = escapeHtml((shipment.status || '').replace(/_/g, ' ').toUpperCase());
        const safePieces = Array.isArray(shipment.items) ? shipment.items.length : 1;
        const safeWeight = Array.isArray(shipment.items) ? shipment.items.reduce((acc, i) => acc + (Number(i.weight) || 0), 0) : 0;
        const safeDate = escapeHtml(new Date(shipment.createdAt || Date.now()).toLocaleDateString());
        const safeTrackUrl = escapeHtml(config.frontendUrl || 'https://targetlogistics.demo');

        const html = `<!DOCTYPE html><html><head><title>Label - ${safeTrackingNumber}</title>
<style>body{font-family:'Arial',sans-serif;background:#f5f5f5;display:flex;justify-content:center;padding:20px}.label-container{width:400px;height:600px;background:#fff;padding:20px;border:2px solid #000;position:relative}.header{display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #000;padding-bottom:10px;margin-bottom:20px}.logo{font-size:24px;font-weight:bold;color:#d32f2f}.tracking{font-size:14px;font-weight:bold}.barcode{margin:20px 0;text-align:center;border:1px dashed #ccc;padding:10px}.details{margin-bottom:20px}.section-title{font-size:12px;font-weight:bold;color:#666;text-transform:uppercase;margin-bottom:5px}.address-box{border:1px solid #000;padding:10px;margin-bottom:15px}.address-text{font-size:14px;line-height:1.4}.footer{position:absolute;bottom:20px;left:20px;right:20px;text-align:center;font-size:12px;color:#666}.print-btn{position:fixed;bottom:20px;right:20px;padding:10px 20px;background:#000;color:#fff;border:none;cursor:pointer;border-radius:5px}@media print{body{background:#fff;padding:0}.print-btn{display:none}.label-container{border:none;width:100%;height:100%}}</style></head>
<body><div class="label-container">
<div class="header"><div class="logo">TARGET LOGISTICS</div><div class="tracking">TN: ${safeTrackingNumber}</div></div>
<div class="details"><div class="section-title">From (Sender)</div><div class="address-box"><div class="address-text"><strong>${safeOriginContact}</strong><br>${safeOriginCompany}${safeOriginAddress}<br>${safeOriginCity}, ${safeOriginCountry}<br>Ph: ${safeOriginPhone}</div></div>
<div class="section-title">To (Receiver)</div><div class="address-box"><div class="address-text"><strong>${safeDestContact}</strong><br>${safeDestCompany}${safeDestAddress}<br>${safeDestCity}, ${safeDestCountry}<br>Ph: ${safeDestPhone}</div></div></div>
<div class="barcode"><h3>*${safeTrackingNumber}*</h3><p>Scan for Details</p></div>
<div class="details"><div class="section-title">Shipment Details</div><p><strong>Status:</strong> ${safeStatus}</p><p><strong>Pieces:</strong> ${safePieces} | <strong>Weight:</strong> ${safeWeight} kg</p><p><strong>Date:</strong> ${safeDate}</p></div>
<div class="footer">Thank you for shipping with Target Logistics.<br>Track at: ${safeTrackUrl}</div></div>
<button class="print-btn" onclick="window.print()">Print Label</button></body></html>`;

        res.send(html);
    } catch (error) {
        logger.error('Error generating label:', error);
        res.status(500).send('Failed to generate label');
    }
};

exports.generateInvoice = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const shipment = await prisma.shipment.findUnique({ where: { trackingNumber } });
        if (!shipment) return res.status(404).send('Shipment not found');
        if (!canAccessShipment(req, shipment)) return res.status(403).send('Permission denied');

        const safeTrackingNumber = escapeHtml(trackingNumber);
        const existingInvoice = shipment.invoiceUrl;
        if (existingInvoice) {
            if (typeof existingInvoice === 'string' && existingInvoice.startsWith('data:application/pdf;base64,')) {
                const buffer = Buffer.from(existingInvoice.split(',')[1], 'base64');
                res.setHeader('Content-Type', 'application/pdf');
                res.setHeader('Content-Disposition', `inline; filename="invoice-${safeTrackingNumber}.pdf"`);
                return res.send(buffer);
            }
            if (typeof existingInvoice === 'string' && existingInvoice.startsWith('/uploads/documents/')) {
                const filename = existingInvoice.split('/').pop();
                const filePath = path.resolve(process.cwd(), 'uploads', 'documents', filename);
                if (fs.existsSync(filePath)) {
                    res.setHeader('Content-Type', 'application/pdf');
                    res.setHeader('Content-Disposition', `inline; filename="invoice-${safeTrackingNumber}.pdf"`);
                    return res.sendFile(filePath);
                }
            }
            if (/^https?:\/\//i.test(existingInvoice)) {
                return res.redirect(existingInvoice);
            }
        }

        return res.status(404).send('Commercial/Customs invoice has not been generated yet for this shipment.');
    } catch (error) {
        logger.error('Error serving invoice:', error);
        res.status(500).send('Failed to serve invoice');
    }
};

const ALLOWED_PICKUP_PAYMENT_METHODS = ['CASH', 'KNET', 'WAMD', 'LINK', 'POS', 'CARD'];

const processSinglePickupScan = async ({
    trackingNumber,
    req,
    user,
    collectedFreightAmount = 0,
    paymentMethod = 'CASH',
    custodyTimestamp = new Date()
}) => {
    const trimmedTracking = String(trackingNumber || '').trim();
    if (!trimmedTracking) {
        return { ok: false, statusCode: 400, trackingNumber: trimmedTracking, error: 'Tracking number is required' };
    }

    logger.info(`Processing pickup for: [${trimmedTracking}]`);
    // We match by trackingNumber natively.
    let shipment = await prisma.shipment.findUnique({ where: { trackingNumber: trimmedTracking } });
    logger.info(`Lookup by tracking ${trimmedTracking}: ${shipment ? 'Found' : 'Not Found'}`);

    // If not found by tracking number, but matches UUID format, check ID
    if (!shipment && trimmedTracking.match(/^[0-9a-fA-F-]{36}$/)) {
        shipment = await prisma.shipment.findUnique({ where: { id: trimmedTracking } });

        if (!shipment) {
            const pickupRequest = await prisma.pickupRequest.findUnique({ where: { id: trimmedTracking } });
            if (pickupRequest) {
                if (pickupRequest.status === 'READY_FOR_PICKUP' || pickupRequest.status === 'pending') {
                    try {
                        const result = await pickupController.processApproval(pickupRequest.id, req.user.id);
                        shipment = result.shipment;
                    } catch (approvalError) {
                        logger.error('Auto-approval error on scan:', approvalError);
                        return { ok: false, statusCode: 500, trackingNumber: trimmedTracking, error: 'Failed to process pickup request' };
                    }
                } else {
                    return { ok: false, statusCode: 400, trackingNumber: trimmedTracking, error: `Scan failed: This Pickup Request is ${pickupRequest.status}.` };
                }
            }
        }
    }

    // Fallback: exact invoice / Phenix # lookup
    if (!shipment) {
        const invoiceConditions = buildExactShipmentInvoiceConditions(trimmedTracking, {
            includeArInvoice: !isUserRateSuppressed(user)
        });
        if (invoiceConditions.length > 0) {
            shipment = await prisma.shipment.findFirst({ where: { OR: invoiceConditions } });
        }
    }

    if (!shipment) {
        return { ok: false, statusCode: 404, trackingNumber: trimmedTracking, error: 'Shipment not found' };
    }

    if (String(shipment.status || '').toLowerCase() === 'draft') {
        return {
            ok: false,
            statusCode: 400,
            trackingNumber: shipment.trackingNumber,
            error: 'Cannot scan a draft shipment as picked up. Confirm or book the shipment first.'
        };
    }

    const isUnassignedDriverPickup =
        user?.role === 'driver' &&
        !shipment.assignedDriverId &&
        ['ready_for_pickup', 'pending', 'created', 'booked', 'updated'].includes(String(shipment.status || '').toLowerCase());

    if (!isUnassignedDriverPickup && !canAccessShipment(req, shipment)) {
        return { ok: false, statusCode: 403, trackingNumber: shipment.trackingNumber, error: 'Permission denied' };
    }

    if (isUnassignedDriverPickup) {
        await prisma.shipment.update({
            where: { id: shipment.id },
            data: { assignedDriverId: user.id }
        });
        shipment = { ...shipment, assignedDriverId: user.id };
    }

    const result = await ShipmentLifecycleService.recordPickup(shipment, user);
    if (result.alreadyPickedUp) {
        return {
            ok: true,
            statusCode: 200,
            trackingNumber: shipment.trackingNumber,
            alreadyPickedUp: true,
            updated: result.updated,
            nextStatus: result.nextStatus,
            message: 'Shipment already picked up'
        };
    }

    const custodyIso = custodyTimestamp.toISOString();
    const existingDocs = (result.updated?.documents && typeof result.updated.documents === 'object' && !Array.isArray(result.updated.documents))
        ? result.updated.documents
        : ((shipment.documents && typeof shipment.documents === 'object' && !Array.isArray(shipment.documents)) ? shipment.documents : {});

    const custodyRecord = {
        driverId: user.id || null,
        driverName: user.name || user.email || 'Driver',
        custodyAt: custodyIso,
        collectedFreightAmount: collectedFreightAmount > 0 ? collectedFreightAmount : 0,
        paymentMethod: collectedFreightAmount > 0 ? paymentMethod : null
    };

    const custodyUpdateData = {
        documents: {
            ...existingDocs,
            driverCustody: custodyRecord
        }
    };

    if (collectedFreightAmount > 0) {
        const currentTotalPaid = Number(result.updated?.totalPaid ?? shipment.totalPaid ?? 0);
        const newTotalPaid = Number((currentTotalPaid + collectedFreightAmount).toFixed(4));
        const price = Number(result.updated?.price ?? shipment.price ?? 0);
        custodyUpdateData.totalPaid = newTotalPaid;
        if (price > 0) {
            const remaining = Math.max(0, Number((price - newTotalPaid).toFixed(4)));
            custodyUpdateData.remainingBalance = remaining;
            if (remaining === 0) custodyUpdateData.paid = true;
        }
    }

    let finalUpdated = result.updated;
    try {
        finalUpdated = await prisma.shipment.update({
            where: { id: shipment.id },
            data: custodyUpdateData
        });
    } catch (custodyErr) {
        logger.warn(`[ShipmentOps] Custody metadata update skipped for ${shipment.trackingNumber}: ${custodyErr.message}`);
    }

    if (
        collectedFreightAmount > 0 &&
        String(paymentMethod || '').toUpperCase() === 'CASH' &&
        typeof prisma.driverVaultEntry?.create === 'function'
    ) {
        const driverCustodyId = user.id || shipment.assignedDriverId;
        if (driverCustodyId) {
            await prisma.$transaction(async (tx) => {
                const glEntry = await generalLedgerService.postPickupCashCustodyEntry({
                    shipmentId: shipment.id,
                    trackingNumber: shipment.trackingNumber,
                    organizationId: shipment.organizationId,
                    amount: collectedFreightAmount,
                    currency: shipment.currency || 'KWD',
                    driverId: driverCustodyId,
                    createdById: user.id
                }, tx);

                await driverVaultService.recordVaultEntry({
                    driverId: driverCustodyId,
                    entryType: 'DEBIT',
                    sourceType: 'PICKUP_FREIGHT_CASH',
                    amount: collectedFreightAmount,
                    currency: shipment.currency || 'KWD',
                    shipmentId: shipment.id,
                    journalEntryId: glEntry?.id || null,
                    notes: `First-mile pickup cash freight collected for ${shipment.trackingNumber}`,
                    createdById: user.id
                }, tx);
            });
        }
    }

    if (collectedFreightAmount > 0 && prisma.shipmentAuditLog?.create) {
        try {
            await prisma.shipmentAuditLog.create({
                data: {
                    shipmentId: shipment.id,
                    trackingNumber: shipment.trackingNumber,
                    actorType: (user.role || 'DRIVER').toUpperCase(),
                    actorId: user.id || null,
                    actorName: user.name || user.email || 'Driver',
                    action: 'FREIGHT_COLLECTED_AT_PICKUP',
                    fieldChanges: {
                        collectedFreightAmount,
                        paymentMethod,
                        custodyAt: custodyIso
                    },
                    ipAddress: req.ip || req.headers?.['x-forwarded-for'] || null
                }
            });
        } catch (auditErr) {
            logger.warn(`[AuditLog Warning] Failed to record pickup freight collection for ${shipment.trackingNumber}: ${auditErr.message}`);
        }
    }

    dispatchStatusUpdatedWebhook(finalUpdated, shipment.status, {
        driverCustodyAt: custodyIso,
        ...(collectedFreightAmount > 0 ? { collectedFreightAmount, paymentMethod } : {})
    });

    logger.info(`Shipment ${shipment.trackingNumber} picked up by driver ${user.name} -> ${result.nextStatus}`);
    return {
        ok: true,
        statusCode: 200,
        trackingNumber: shipment.trackingNumber,
        alreadyPickedUp: false,
        updated: finalUpdated,
        nextStatus: result.nextStatus,
        driverCustodyAt: custodyIso,
        message: `Shipment picked up successfully (${result.nextStatus})`
    };
};

exports.pickupShipment = async (req, res) => {
    try {
        const { user } = req;
        if (user.role !== 'driver' && user.role !== 'staff' && user.role !== 'admin') {
            return res.status(403).json({ success: false, error: 'Unauthorized' });
        }

        const { trackingNumbers, collectedFreightAmount, paymentMethod } = req.body || {};
        const freightAmt = (collectedFreightAmount !== undefined && collectedFreightAmount !== null && collectedFreightAmount !== '')
            ? Number(collectedFreightAmount)
            : 0;
        if (!Number.isFinite(freightAmt) || freightAmt < 0) {
            return res.status(400).json({ success: false, error: 'Invalid collectedFreightAmount' });
        }

        const normalizedPaymentMethod = String(paymentMethod || 'CASH').trim().toUpperCase();
        if (freightAmt > 0 && !ALLOWED_PICKUP_PAYMENT_METHODS.includes(normalizedPaymentMethod)) {
            return res.status(400).json({
                success: false,
                error: `Invalid paymentMethod '${paymentMethod}'. Allowed: ${ALLOWED_PICKUP_PAYMENT_METHODS.join(', ')}`
            });
        }

        const custodyTimestamp = new Date();

        if (Array.isArray(trackingNumbers) && trackingNumbers.length > 0) {
            const uniqueTrackingNumbers = [...new Set(trackingNumbers.map((t) => String(t || '').trim()).filter(Boolean))];
            if (uniqueTrackingNumbers.length === 0) {
                return res.status(400).json({ success: false, error: 'At least one tracking number is required' });
            }

            const results = [];
            for (const tn of uniqueTrackingNumbers) {
                const itemResult = await processSinglePickupScan({
                    trackingNumber: tn,
                    req,
                    user,
                    collectedFreightAmount: freightAmt,
                    paymentMethod: normalizedPaymentMethod,
                    custodyTimestamp
                });
                results.push(itemResult);
            }

            const processedCount = results.filter((r) => r.ok).length;
            const failedCount = results.length - processedCount;

            return res.status(processedCount > 0 ? 200 : 400).json({
                success: processedCount > 0,
                data: results,
                results,
                processedCount,
                failedCount,
                driverCustodyAt: custodyTimestamp.toISOString(),
                message: `Processed ${processedCount} of ${results.length} pickup scans`
            });
        }

        const trackingNumber = String(req.params.trackingNumber || req.body?.trackingNumber || '').trim();
        const singleResult = await processSinglePickupScan({
            trackingNumber,
            req,
            user,
            collectedFreightAmount: freightAmt,
            paymentMethod: normalizedPaymentMethod,
            custodyTimestamp
        });

        if (!singleResult.ok) {
            return res.status(singleResult.statusCode || 400).json({ success: false, error: singleResult.error });
        }

        return res.status(200).json({
            success: true,
            data: singleResult.updated,
            driverCustodyAt: singleResult.driverCustodyAt,
            message: singleResult.message
        });
    } catch (error) {
        logger.error('Error in pickupShipment:', error);
        res.status(error.statusCode || 500).json({ success: false, error: error.statusCode ? error.message : 'Failed to update shipment status' });
    }
};

exports.driverPickupScan = exports.pickupShipment;

exports.processWarehouseScan = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const { user } = req;
        const { weight, dimensions } = req.body;
        const trimmedRef = String(trackingNumber || '').trim();

        let shipment = await prisma.shipment.findUnique({ where: { trackingNumber: trimmedRef } });
        if (!shipment && trimmedRef) {
            const invoiceConditions = buildExactShipmentInvoiceConditions(trimmedRef, {
                includeArInvoice: !isUserRateSuppressed(user)
            });
            if (invoiceConditions.length > 0) {
                shipment = await prisma.shipment.findFirst({ where: { OR: invoiceConditions } });
            }
        }
        if (!shipment) return res.status(404).json({ success: false, error: 'Shipment not found' });
        if (!canAccessShipment(req, shipment)) return res.status(403).json({ success: false, error: 'Permission denied' });
        if (!['admin', 'staff'].includes(user.role)) return res.status(403).json({ success: false, error: 'Only Staff or Admin can process warehouse scans.' });

        const reviewCommand = {
            weight,
            dimensions,
            action: req.body.action,
            reason: req.body.reason || req.body.notes || 'Operational review completed',
            requestId: req.headers?.['x-request-id'] || null,
            ipAddress: req.ip || req.headers?.['x-forwarded-for'] || null
        };
        const result = req.body.action === 'verify'
            ? await ShipmentLifecycleService.completeReview(shipment, user, reviewCommand)
            : await ShipmentLifecycleService.receiveAtOffice(shipment, user, reviewCommand);

        logger.info(`Shipment ${trackingNumber} processed at warehouse by ${user.name} -> ${result.nextStatus}`);
        
        const eventType = chatwootNotificationService.mapStatusToNotificationEvent(result.nextStatus, result.description);
        if (eventType) {
            chatwootNotificationService.triggerShipmentNotification(eventType, result.updated);
        }
        dispatchStatusUpdatedWebhook(result.updated, shipment.status, {
            description: result.description || undefined
        });

        res.status(200).json({ 
            success: true, 
            data: result.updated, 
            discrepancyDetected: result.discrepancyDetected,
            weightDifference: result.weightDifference,
            message: `Shipment processed at warehouse as ${result.nextStatus}`
        });
    } catch (error) {
        logger.error('Error in processWarehouseScan:', error);
        res.status(error.statusCode || 500).json({ success: false, error: error.statusCode ? error.message : 'Failed to process warehouse scan' });
    }
};

exports.serveDocument = async (req, res) => {
    try {
        const { trackingNumber, filename } = req.params;
        const { user } = req;

        const shipment = await prisma.shipment.findUnique({ where: { trackingNumber } });
        if (!shipment) return res.status(404).json({ success: false, error: 'Shipment not found' });
        if (!canAccessShipment(req, shipment)) return res.status(403).json({ success: false, error: 'Unauthorized to view documents for this shipment' });

        const isStaff = ['admin', 'staff', 'manager', 'accounting'].includes(user.role);
        const isMember = user.organizationId && shipment.organizationId && user.organizationId === shipment.organizationId;

        if (!isStaff && !isMember) {
            return res.status(403).json({ success: false, error: 'Unauthorized to view documents for this shipment' });
        }

        const { isUserRateSuppressed } = require('../middleware/rbac.policy');
        if (isUserRateSuppressed(user) && /receipt/i.test(String(filename || ''))) {
            return res.status(403).json({ success: false, error: 'Shipment rate receipts are disabled for this account' });
        }

        // Prevent path traversal: reject any filename containing directory separators or dots
        if (!filename || /[/\\]/.test(filename) || filename.includes('..')) {
            return res.status(400).json({ success: false, error: 'Invalid filename' });
        }

        const uploadsDir = path.resolve(process.cwd(), 'uploads', 'documents');
        const filePath = path.resolve(uploadsDir, filename);

        // Ensure resolved path is still within the uploads directory
        if (!filePath.startsWith(uploadsDir + path.sep)) {
            return res.status(400).json({ success: false, error: 'Invalid filename' });
        }

        if (!fs.existsSync(filePath)) {
            logger.error(`Document not found: ${filePath}`);
            return res.status(404).json({ success: false, error: 'Document file not found' });
        }

        res.sendFile(filePath);
    } catch (error) {
        logger.error('Error serving document:', error);
        res.status(500).json({ success: false, error: 'Failed to serve document' });
    }
};

exports.uploadShipmentDocument = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const { docType = 'other', base64Data, filename: customName } = req.body || {};

        if (!base64Data) {
            return res.status(400).json({ success: false, error: 'Base64 document content is required' });
        }

        const shipment = await prisma.shipment.findUnique({ where: { trackingNumber } });
        if (!shipment) return res.status(404).json({ success: false, error: 'Shipment not found' });
        if (!canAccessShipment(req, shipment)) return res.status(403).json({ success: false, error: 'Permission denied' });

        const documentStorage = require('../utils/documentStorage');
        const savedUrl = await documentStorage.saveDocument(trackingNumber, docType, base64Data);

        if (!savedUrl) {
            return res.status(500).json({ success: false, error: 'Failed to write document to storage' });
        }

        const existingDocs = Array.isArray(shipment.documents) ? shipment.documents : [];
        const newDoc = {
            id: `doc_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            type: docType,
            format: 'pdf',
            url: savedUrl,
            storageKey: savedUrl,
            filename: customName || `${docType}.pdf`,
            uploadedBy: req.user?.id,
            createdAt: new Date().toISOString()
        };

        const updateData = {
            documents: [...existingDocs, newDoc]
        };

        const normalizedType = String(docType).toLowerCase();
        if (['label', 'awb', 'waybill', 'waybilldoc'].includes(normalizedType)) {
            updateData.labelUrl = savedUrl;
            updateData.awbUrl = savedUrl;
        } else if (['invoice', 'customs_invoice', 'commercial_invoice'].includes(normalizedType)) {
            updateData.invoiceUrl = savedUrl;
        }

        const updated = await prisma.shipment.update({
            where: { id: shipment.id },
            data: updateData
        });

        return res.status(201).json({
            success: true,
            data: {
                document: newDoc,
                labelUrl: updated.labelUrl,
                awbUrl: updated.awbUrl,
                invoiceUrl: updated.invoiceUrl,
                documents: updated.documents
            },
            message: 'Document uploaded and attached successfully'
        });
    } catch (error) {
        logger.error('Error in uploadShipmentDocument:', error);
        return res.status(500).json({ success: false, error: error.message || 'Failed to upload document' });
    }
};

exports.sendPaymentLink = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const {
            recipientRole = 'sender',
            operatorReason = null,
            reason = null,
            quietHoursExceptionRequested = false,
            confirmed = false
        } = req.body || {};

        const roleLower = String(req.user?.role || '').toLowerCase();
        const canSendStaffPaymentLink = !req.user?.role
            || ['admin', 'manager', 'accounting', 'staff'].includes(roleLower)
            || hasCapability(req.user.role, 'MANAGE_PAYMENTS')
            || hasCapability(req.user.role, 'APPROVE_SHIPMENTS');
        if (!canSendStaffPaymentLink) {
            return res.status(403).json({
                success: false,
                code: 'PERMISSION_DENIED',
                error: 'Insufficient permissions to dispatch payment link notifications.',
                reason: 'Insufficient permissions to dispatch payment link notifications.'
            });
        }

        const shipment = await prisma.shipment.findUnique({ where: { trackingNumber } });
        if (!shipment) return res.status(404).json({ success: false, error: 'Shipment not found' });
        if (!canAccessShipment(req, shipment)) return res.status(403).json({ success: false, code: 'PERMISSION_DENIED', error: 'Permission denied' });

        const cleanOperatorReason = String(operatorReason || reason || '').trim() || null;
        const hasQuietHoursBypassPermission = Boolean(
            req.user?.role && (
                hasCapability(req.user.role, 'MANAGE_SYSTEM_SETTINGS') ||
                ['admin', 'manager'].includes(roleLower)
            )
        );

        const phone = recipientRole === 'receiver'
            ? (shipment.destination?.phone || shipment.customerPhone)
            : (shipment.origin?.phone || shipment.customerPhone);
        const name = recipientRole === 'receiver'
            ? (shipment.destination?.contactPerson || shipment.destination?.name || shipment.customerName)
            : (shipment.origin?.contactPerson || shipment.customerName);

        // 1. Generate dynamic Ottu payment session link (or fallback)
        const ottuService = require('../services/ottuPayment.service');
        const ottuSession = await ottuService.createPaymentSession({
            shipment,
            customerPhone: phone,
            customerName: name
        });

        const paymentLink = ottuSession.checkoutUrl;

        // 2. Dispatch via official WhatsApp API using Meta template payment_request_v1
        const whatsappService = require('../services/whatsappIntegration.service');
        const sendResult = await whatsappService.sendPaymentLinkNotification({
            shipment,
            recipientPhone: phone,
            recipientRole,
            recipientName: name,
            paymentLink,
            amount: ottuSession.amount,
            currency: ottuSession.currency,
            actorId: req.user?.id || null,
            actorName: req.user?.name || req.user?.email || null,
            operatorReason: cleanOperatorReason,
            quietHoursExceptionRequested: Boolean(quietHoursExceptionRequested),
            hasQuietHoursBypassPermission,
            confirmed: Boolean(confirmed),
            trigger: 'MANUAL_STAFF'
        });

        const normalizedStatus = String(sendResult?.status || '').toUpperCase();
        if (normalizedStatus === 'QUEUED') {
            return res.status(202).json({
                success: true,
                queued: true,
                message: sendResult?.reason || sendResult?.message || 'Payment link notification queued for Kuwait quiet hours.',
                paymentLink,
                gateway: ottuSession.gateway,
                dispatchStatus: 'QUEUED',
                queuedDueAt: sendResult?.queuedDueAt || null,
                policyDecision: sendResult?.policyDecision || sendResult
            });
        }

        if (sendResult?.allowed === false || sendResult?.blocked === true || ['SKIPPED', 'BLOCKED'].includes(normalizedStatus)) {
            const reasonCode = sendResult?.reasonCode || sendResult?.policyDecision?.reasonCode || 'WHATSAPP_POLICY_BLOCKED';
            const blockReason = sendResult?.reason || sendResult?.message || sendResult?.errorMessage || sendResult?.policyDecision?.reason || 'Payment link notification blocked by WhatsApp policy.';
            const statusCode = reasonCode === 'QUIET_HOURS_EXCEPTION_DENIED' ? 403 : 422;
            return res.status(statusCode).json({
                success: false,
                code: reasonCode,
                error: blockReason,
                reason: blockReason,
                policyDecision: sendResult?.policyDecision || sendResult
            });
        }

        logger.info(`[PaymentLink] Dispatched Ottu payment link for ${trackingNumber} to ${recipientRole} via WhatsApp (Gateway: ${ottuSession.gateway})`);
        res.status(200).json({
            success: true,
            message: 'Payment link dispatched via WhatsApp successfully',
            paymentLink,
            gateway: ottuSession.gateway,
            dispatchStatus: sendResult?.status || 'SENT'
        });
    } catch (error) {
        logger.error('Error sending payment link:', error);
        res.status(500).json({ success: false, error: error.message || 'Failed to send payment link' });
    }
};

/**
 * Generate End-of-Day (EOD) Carrier Dispatch & Handover Manifest
 */
exports.generateCarrierManifest = async (req, res) => {
    try {
        const { carrier, status, shipmentIds, startDate, endDate, hub = 'Kuwait Central Sorting Facility' } = req.body || {};
        
        const whereClause = {};

        // Scope to user's accessible organization if org role
        if (req.user && req.user.role && req.user.role !== 'SUPERADMIN' && req.user.role !== 'ADMIN' && req.user.role !== 'DISPATCHER' && req.user.role !== 'ACCOUNTING') {
            if (req.user.organizationId) {
                whereClause.organizationId = req.user.organizationId;
            }
        }

        if (carrier && carrier !== 'ALL') {
            whereClause.carrierCode = { contains: carrier };
        }

        if (status) {
            whereClause.status = status;
        }

        if (Array.isArray(shipmentIds) && shipmentIds.length > 0) {
            whereClause.OR = [
                { id: { in: shipmentIds } },
                { trackingNumber: { in: shipmentIds } },
                { dhlTrackingNumber: { in: shipmentIds } }
            ];
        }

        if (startDate || endDate) {
            whereClause.createdAt = {};
            if (startDate) whereClause.createdAt.gte = new Date(startDate);
            if (endDate) whereClause.createdAt.lte = new Date(endDate);
        }

        const shipments = await prisma.shipment.findMany({
            where: whereClause,
            include: {
                organization: {
                    select: { id: true, name: true }
                }
            },
            orderBy: { createdAt: 'desc' },
            take: 250
        });

        let totalPieces = 0;
        let totalActualWeight = 0;
        let totalVolumetricWeight = 0;
        let totalDeclaredValue = 0;

        const manifestItems = shipments.map((s, idx) => {
            const parcels = Array.isArray(s.parcels) ? s.parcels : [];
            const pieces = parcels.length > 0 
                ? parcels.reduce((sum, p) => sum + (Number(p.quantity) || 1), 0) 
                : 1;
            const actualWeight = parseFloat(s.actualWeight || 0);
            const volumetricWeight = parseFloat(s.volumetricWeight || 0);
            const declaredValue = parseFloat(s.declaredValue || 0);

            totalPieces += pieces;
            totalActualWeight += actualWeight;
            totalVolumetricWeight += volumetricWeight;
            totalDeclaredValue += declaredValue;

            const origin = s.origin || {};
            const destination = s.destination || {};

            return {
                seq: idx + 1,
                id: s.id,
                trackingNumber: s.trackingNumber,
                carrierTrackingNumber: s.dhlTrackingNumber || s.carrierShipmentId || s.trackingNumber,
                carrier: s.carrierCode || carrier || 'STANDARD',
                serviceType: s.serviceCode || s.shipmentType || 'EXPRESS',
                pieces,
                actualWeight,
                volumetricWeight,
                chargeableWeight: s.chargeableWeight ? parseFloat(s.chargeableWeight) : Math.max(actualWeight, volumetricWeight),
                declaredValue,
                currency: s.currency || 'KWD',
                senderName: origin.company || origin.contactPerson || origin.fullName || 'Shipper',
                senderCity: origin.city || origin.country || 'Kuwait',
                receiverName: destination.company || destination.contactPerson || destination.fullName || 'Consignee',
                receiverCity: destination.city || destination.country || 'Destination',
                destinationCountry: destination.country || destination.countryCode || 'KW',
                status: s.status,
                createdAt: s.createdAt
            };
        });

        const now = new Date();
        const manifestNumber = `MNF-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${Math.floor(1000 + Math.random() * 9000)}`;

        const manifestData = {
            manifestNumber,
            carrier: carrier || 'ALL',
            hub,
            dispatcherName: req.user?.name || 'Dispatcher',
            generatedAt: now.toISOString(),
            summary: {
                totalShipments: shipments.length,
                totalPieces,
                totalActualWeight: Number(totalActualWeight.toFixed(3)),
                totalVolumetricWeight: Number(totalVolumetricWeight.toFixed(3)),
                totalBillableWeight: Number(Math.max(totalActualWeight, totalVolumetricWeight).toFixed(3)),
                totalDeclaredValue: Number(totalDeclaredValue.toFixed(2))
            },
            items: manifestItems
        };

        res.status(200).json({ success: true, data: manifestData });
    } catch (error) {
        logger.error('Error generating carrier manifest:', error);
        res.status(500).json({ success: false, error: 'Failed to generate carrier manifest' });
    }
};

/**
 * Confirm delivery with digital signature & Proof-of-Delivery (POD)
 */
exports.confirmDeliveryWithPod = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const {
            recipientName,
            recipientRelationship = 'Self',
            signatureDataUrl,
            signatureUrl,
            photoUrl,
            podPhotoUrl,
            notes,
            coordinates,
            podLocation,
            deliveryOtp,
            otp,
            codCollected = 0
        } = req.body || {};

        const shipment = await prisma.shipment.findUnique({ where: { trackingNumber } });
        if (!shipment) return res.status(404).json({ success: false, error: 'Shipment not found' });
        if (!canAccessShipment(req, shipment)) return res.status(403).json({ success: false, error: 'Permission denied' });

        const existingDocs = (shipment.documents && typeof shipment.documents === 'object' && !Array.isArray(shipment.documents))
            ? shipment.documents
            : {};

        const expectedOtp = existingDocs.deliveryOtp;
        const providedOtp = deliveryOtp ?? otp;
        let otpVerified = false;
        if (expectedOtp !== undefined && expectedOtp !== null && String(expectedOtp).trim() !== '') {
            const normalizedProvided = String(providedOtp || '').trim();
            if (!/^\d{4}$/.test(normalizedProvided) || normalizedProvided !== String(expectedOtp).trim()) {
                return res.status(400).json({ success: false, error: 'Invalid or missing 4-digit delivery OTP' });
            }
            otpVerified = true;
        } else if (providedOtp !== undefined && providedOtp !== null && String(providedOtp).trim() !== '') {
            if (!/^\d{4}$/.test(String(providedOtp).trim())) {
                return res.status(400).json({ success: false, error: 'Delivery OTP must be a 4-digit code' });
            }
            otpVerified = true;
        }

        const savedSignatureUrl = await podStorageService.savePodMedia(trackingNumber, 'signature', signatureDataUrl || signatureUrl);
        const savedPhotoUrl = await podStorageService.savePodMedia(trackingNumber, 'photo', photoUrl || podPhotoUrl);
        const normalizedLocation = normalizePodLocation(podLocation, coordinates);
        const deliveredAt = new Date();

        const history = Array.isArray(shipment.history) ? shipment.history : [];

        const podData = {
            recipientName: recipientName || shipment.destination?.contactPerson || 'Recipient',
            recipientRelationship,
            signatureUrl: savedSignatureUrl || null,
            signatureDataUrl: savedSignatureUrl || null,
            photoUrl: savedPhotoUrl || null,
            deliveredAt: deliveredAt.toISOString(),
            driverId: req.user?.id || null,
            driverName: req.user?.name || 'Driver',
            notes: notes || 'Delivered to consignee with signature',
            podLocation: normalizedLocation,
            coordinates: coordinates || normalizedLocation || null,
            otpVerified,
            codCollected: parseFloat(codCollected || 0)
        };

        const newHistoryEntry = {
            location: normalizedLocation || shipment.currentLocation || shipment.destination,
            status: 'delivered',
            description: `Delivered to ${podData.recipientName} (${podData.recipientRelationship}) by ${podData.driverName}`,
            source: 'driver_pod',
            timestamp: deliveredAt,
            pod: podData
        };

        const updateData = {
            status: 'delivered',
            deliveredAt,
            podRecipientName: podData.recipientName,
            podSignatureUrl: savedSignatureUrl || null,
            podPhotoUrl: savedPhotoUrl || null,
            podLocation: normalizedLocation,
            podTimestamp: deliveredAt,
            history: compactHistory([...history, newHistoryEntry]),
            documents: {
                ...existingDocs,
                pod: podData
            }
        };

        if (podData.codCollected > 0 && shipment.codAmount) {
            updateData.codStatus = 'COLLECTED';
        }

        const updated = await prisma.shipment.update({
            where: { id: shipment.id },
            data: updateData
        });

        // Auto-post driver COD collection GL entry (Dr 1020 / Cr 2100) if cash collected (F13)
        if (podData.codCollected > 0) {
            try {
                const generalLedgerService = require('../services/generalLedger.service');
                await generalLedgerService.postDriverCodCollectionEntry({
                    shipmentId: updated.id,
                    trackingNumber: updated.trackingNumber,
                    organizationId: updated.organizationId,
                    codAmount: podData.codCollected,
                    currency: updated.currency || 'KWD',
                    driverId: podData.driverId,
                    createdById: req.user?.id
                });
                logger.info(`[POD] GL COD collection posted for shipment ${updated.trackingNumber} amount ${podData.codCollected}`);
            } catch (glErr) {
                logger.warn(`[POD] GL COD collection skipped for ${updated.trackingNumber}:`, glErr.message);
            }
        }

        logger.info(`[POD] Shipment ${trackingNumber} marked as DELIVERED with POD signature by ${req.user?.name || 'Driver'}`);
        chatwootNotificationService.triggerShipmentNotification('delivered', updated);
        dispatchStatusUpdatedWebhook(updated, shipment.status, {
            deliveredAt: podData.deliveredAt,
            recipientName: podData.recipientName,
            podLocation: normalizedLocation
        });

        res.status(200).json({
            success: true,
            data: updated,
            message: 'Proof of Delivery recorded and shipment marked as DELIVERED successfully'
        });
    } catch (error) {
        logger.error('Error recording proof of delivery:', error);
        res.status(500).json({ success: false, error: 'Failed to record proof of delivery' });
    }
};

/**
 * Record a delivery exception with GPS coordinates and mandatory photo/notes for unreachable/wrong address
 */
exports.recordDeliveryException = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const {
            failureReason,
            failureNotes,
            notes,
            photoUrl,
            podPhotoUrl,
            coordinates,
            podLocation,
            rescheduleDate
        } = req.body || {};

        const normalizedReason = String(failureReason || '').trim().toUpperCase();
        if (!normalizedReason) {
            return res.status(400).json({ success: false, error: 'failureReason is required' });
        }

        const effectiveNotes = String(failureNotes || notes || '').trim();
        const rawPhoto = photoUrl || podPhotoUrl || null;

        if (['CUSTOMER_UNREACHABLE', 'WRONG_ADDRESS'].includes(normalizedReason) && (!rawPhoto || !effectiveNotes)) {
            return res.status(400).json({
                success: false,
                error: `Photo evidence and failure notes are required for ${normalizedReason} exceptions`
            });
        }

        const shipment = await prisma.shipment.findUnique({ where: { trackingNumber } });
        if (!shipment) return res.status(404).json({ success: false, error: 'Shipment not found' });
        if (!canAccessShipment(req, shipment)) return res.status(403).json({ success: false, error: 'Permission denied' });

        const savedPhotoUrl = await podStorageService.savePodMedia(trackingNumber, 'exception', rawPhoto);
        const normalizedLocation = normalizePodLocation(podLocation, coordinates);
        const recordedAt = new Date();
        const history = Array.isArray(shipment.history) ? shipment.history : [];
        const existingDocs = (shipment.documents && typeof shipment.documents === 'object' && !Array.isArray(shipment.documents))
            ? shipment.documents
            : {};

        const exceptionRecord = {
            failureReason: normalizedReason,
            failureNotes: effectiveNotes || null,
            photoUrl: savedPhotoUrl || null,
            podLocation: normalizedLocation,
            recordedBy: req.user?.id || null,
            recordedByName: req.user?.name || 'Driver',
            recordedAt: recordedAt.toISOString()
        };

        const reasonLabel = normalizedReason.replace(/_/g, ' ');
        const newHistoryEntry = {
            location: normalizedLocation || shipment.currentLocation || shipment.destination,
            status: 'exception',
            description: `Delivery Failed: ${reasonLabel}.${effectiveNotes ? ` Notes: ${effectiveNotes}` : ''}${rescheduleDate ? ` (Rescheduled for ${rescheduleDate})` : ''}`,
            source: 'driver_exception',
            timestamp: recordedAt,
            failureReason: normalizedReason,
            failureNotes: effectiveNotes || null,
            photoUrl: savedPhotoUrl || null,
            podLocation: normalizedLocation
        };

        const updated = await prisma.shipment.update({
            where: { id: shipment.id },
            data: {
                status: 'exception',
                failureReason: normalizedReason,
                failureNotes: effectiveNotes || null,
                podPhotoUrl: savedPhotoUrl || shipment.podPhotoUrl || null,
                podLocation: normalizedLocation || shipment.podLocation || null,
                podTimestamp: recordedAt,
                estimatedDelivery: rescheduleDate ? new Date(rescheduleDate) : shipment.estimatedDelivery,
                history: compactHistory([...history, newHistoryEntry]),
                documents: {
                    ...existingDocs,
                    lastException: exceptionRecord
                }
            }
        });

        chatwootNotificationService.triggerShipmentNotification('exception', updated);
        dispatchStatusUpdatedWebhook(updated, shipment.status, {
            failureReason: updated.failureReason,
            failureNotes: updated.failureNotes,
            podLocation: normalizedLocation
        });

        return res.status(200).json({
            success: true,
            data: updated,
            message: 'Delivery exception recorded successfully'
        });
    } catch (error) {
        logger.error('Error recording delivery exception:', error);
        return res.status(500).json({ success: false, error: 'Failed to record delivery exception' });
    }
};

/**
 * Manual Admin/Staff trigger to execute carrier tracking synchronization batch
 */
exports.triggerCarrierSync = async (req, res) => {
    try {
        const carrierSyncCronService = require('../services/carrierSyncCron.service');
        const { limit = 20, carrier } = req.body || {};

        const result = await carrierSyncCronService.runSyncBatch({
            limit: Number(limit) || 20,
            carrier
        });

        res.status(200).json({
            success: true,
            data: result,
            message: `Carrier synchronization batch completed: ${result.synced} checked, ${result.updated} updated.`
        });
    } catch (error) {
        logger.error('Error triggering carrier sync:', error);
        res.status(500).json({ success: false, error: 'Failed to trigger carrier sync batch' });
    }
};

