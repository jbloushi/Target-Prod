const { prisma } = require('../config/database');

async function recordDisabledEvent({ shipment, eventType, recipientRole, recipientPhone, existingLogId }) {
    const data = { status: 'SKIPPED', errorMessage: 'EVENT_RULE_DISABLED' };

    if (existingLogId) {
        const claimed = await prisma.shipmentNotificationLog.updateMany({
            where: {
                id: existingLogId,
                shipmentId: shipment.id,
                status: { in: ['QUEUED', 'queued', 'PENDING', 'pending'] }
            },
            data
        });
        if (claimed.count > 0) return existingLogId;
    }

    const log = await prisma.shipmentNotificationLog.create({
        data: {
            shipmentId: shipment.id,
            trackingNumber: shipment.trackingNumber,
            eventType,
            recipientRole,
            recipientPhone: recipientPhone ? `****${String(recipientPhone).replace(/\D/g, '').slice(-4)}` : null,
            provider: 'POLICY',
            ...data
        }
    });
    return log.id;
}

module.exports = { recordDisabledEvent };
