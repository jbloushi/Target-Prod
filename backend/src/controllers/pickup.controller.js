const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const { isOrgRole } = require('../middleware/rbac.policy');

/**
 * Helper to generate tracking number
 */
const generateTrackingNumber = () => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let result = '';
    for (let i = 0; i < 12; i++) {
        result += chars.charAt(Math.floor(Math.random() * chars.length));
        if ((i + 1) % 4 === 0 && i < 11) result += '-';
    }
    return result;
};

/**
 * Create a new Pickup Request
 */
exports.createRequest = async (req, res) => {
    try {
        const { sender, receiver, parcels, serviceCode, requestedPickupDate, pickupInstructions } = req.body;

        if (!sender || !receiver || !parcels || !requestedPickupDate) {
            return res.status(400).json({ success: false, error: 'Missing required fields' });
        }

        const pickupLocationData = (sender && typeof sender === 'object' && !Array.isArray(sender))
            ? { ...sender, receiver }
            : sender;

        const newRequest = await prisma.pickupRequest.create({
            data: {
                userId: req.user.id,
                organizationId: req.user.organizationId,
                status: 'READY_FOR_PICKUP',
                pickupLocation: pickupLocationData,
                pickupTime: new Date(requestedPickupDate),
                notes: pickupInstructions,
            }
        });

        res.status(201).json({ success: true, data: newRequest });
    } catch (error) {
        logger.error('Create Pickup Request Error:', error);
        res.status(500).json({ success: false, error: 'Failed to create pickup request' });
    }
};

/**
 * Get all requests
 */
exports.getAllRequests = async (req, res) => {
    try {
        let where = {};
        if (isOrgRole(req.user.role)) {
            where.organizationId = req.user.organizationId;
        }

        const requests = await prisma.pickupRequest.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            include: {
                user: { select: { name: true, email: true, phone: true } },
                shipment: { select: { trackingNumber: true, status: true } }
            }
        });

        res.status(200).json({ success: true, data: requests });
    } catch (error) {
        logger.error('Get Pickup Requests Error:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch pickup requests' });
    }
};

/**
 * Get single request
 */
exports.getRequest = async (req, res) => {
    try {
        const request = await prisma.pickupRequest.findUnique({
            where: { id: req.params.id },
            include: {
                user: { select: { name: true, email: true } },
                shipment: true
            }
        });

        if (!request) return res.status(404).json({ success: false, error: 'Request not found' });

        // Access Control
        if (isOrgRole(req.user.role) && request.organizationId !== req.user.organizationId) {
            return res.status(403).json({ success: false, error: 'Permission denied' });
        }

        res.status(200).json({ success: true, data: request });
    } catch (error) {
        logger.error('Get Pickup Request Error:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch request' });
    }
};

/**
 * Update Request
 */
exports.updateRequest = async (req, res) => {
    try {
        const request = await prisma.pickupRequest.findUnique({ where: { id: req.params.id } });
        if (!request) return res.status(404).json({ success: false, error: 'Request not found' });

        if (isOrgRole(req.user.role) && request.organizationId !== req.user.organizationId) {
            return res.status(403).json({ success: false, error: 'Permission denied' });
        }

        if (['APPROVED', 'COMPLETED'].includes(request.status)) {
            return res.status(400).json({ success: false, error: 'Cannot update processed request' });
        }

        const { pickupLocation, pickupTime, notes, status } = req.body || {};
        const updateData = {};

        if (pickupLocation !== undefined) {
            updateData.pickupLocation = pickupLocation;
        }
        if (pickupTime !== undefined) {
            const parsedPickupTime = pickupTime ? new Date(pickupTime) : null;
            if (parsedPickupTime && Number.isNaN(parsedPickupTime.getTime())) {
                return res.status(400).json({ success: false, error: 'Invalid pickupTime' });
            }
            updateData.pickupTime = parsedPickupTime;
        }
        if (notes !== undefined) {
            updateData.notes = notes;
        }
        if (status !== undefined) {
            updateData.status = status;
        }

        if (Object.keys(updateData).length === 0) {
            return res.status(400).json({ success: false, error: 'No valid updatable fields provided' });
        }

        const updatedRequest = await prisma.pickupRequest.update({
            where: { id: req.params.id },
            data: updateData
        });

        res.status(200).json({ success: true, data: updatedRequest });
    } catch (error) {
        logger.error('Update Request Error:', error);
        res.status(500).json({ success: false, error: 'Failed' });
    }
};

/**
 * Internal logic for approving and creating shipment
 */
const processApproval = async (requestId, approverId, options = {}) => {
    return await prisma.$transaction(async (tx) => {
        const request = await tx.pickupRequest.findUnique({
            where: { id: requestId },
            include: { shipment: true }
        });
        if (!request) throw new Error('Request not found');
        if (request.status === 'APPROVED') return { request, shipment: request.shipment || undefined };

        const pickupLoc = (request.pickupLocation && typeof request.pickupLocation === 'object' && !Array.isArray(request.pickupLocation))
            ? request.pickupLocation
            : null;

        let originData = request.pickupLocation;
        if (pickupLoc && ('receiver' in pickupLoc || 'destination' in pickupLoc)) {
            const { receiver: _ignoredReceiver, destination: _ignoredDestination, ...cleanOrigin } = pickupLoc;
            originData = cleanOrigin;
        }

        const resolvedDestination =
            options?.destination ||
            options?.receiver ||
            request.shipment?.destination ||
            pickupLoc?.destination ||
            pickupLoc?.receiver ||
            request.destination ||
            originData;

        let shipment = request.shipment || null;
        if (!shipment) {
            shipment = await tx.shipment.create({
                data: {
                    trackingNumber: generateTrackingNumber(),
                    userId: request.userId,
                    organizationId: request.organizationId,
                    status: 'ready_for_pickup',
                    origin: originData,
                    destination: resolvedDestination,
                    estimatedDelivery: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
                    history: [
                        {
                            location: originData,
                            status: 'ready_for_pickup',
                            description: 'Created from Pickup Request',
                            timestamp: new Date()
                        }
                    ]
                }
            });
        }

        // Update Request
        const updatedRequest = await tx.pickupRequest.update({
            where: { id: requestId },
            data: {
                status: 'APPROVED',
                shipmentId: shipment.id
            }
        });

        return { request: updatedRequest, shipment };
    });
};

exports.processApproval = processApproval;

exports.approveRequest = async (req, res) => {
    try {
        const { destination, receiver } = req.body || {};
        const { request, shipment } = await processApproval(req.params.id, req.user.id, { destination, receiver });
        res.status(200).json({
            success: true,
            data: { request, shipment }
        });
    } catch (error) {
        logger.error('Approve Request Error:', error);
        res.status(500).json({ success: false, error: error.message });
    }
};

/**
 * Reject Request
 */
exports.rejectRequest = async (req, res) => {
    try {
        const { reason } = req.body;
        const request = await prisma.pickupRequest.update({
            where: { id: req.params.id },
            data: { status: 'REJECTED' }
        });

        res.status(200).json({ success: true, data: request });
    } catch (error) {
        logger.error('Reject Request Error:', error);
        res.status(500).json({ success: false, error: 'Failed' });
    }
};

/**
 * Delete Request
 */
exports.deleteRequest = async (req, res) => {
    try {
        const request = await prisma.pickupRequest.findUnique({ where: { id: req.params.id } });
        if (!request) return res.status(404).json({ success: false, error: 'Request not found' });

        if (isOrgRole(req.user.role) && request.organizationId !== req.user.organizationId) {
            return res.status(403).json({ success: false, error: 'Permission denied' });
        }

        await prisma.pickupRequest.delete({ where: { id: req.params.id } });
        res.status(200).json({ success: true, count: 0 });
    } catch (error) {
        logger.error('Delete Request Error:', error);
        res.status(500).json({ success: false, error: 'Failed' });
    }
};
