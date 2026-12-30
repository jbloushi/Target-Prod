const crypto = require('crypto');
const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const config = require('../config/config');
const chatwootNotificationService = require('../services/chatwootNotificationService');
const whatsappReceiptService = require('../services/whatsappReceipt.service');
const supportEvents = require('../services/supportEvents');
const { compactHistory, persistTrackingEvents, buildHistoryKey } = require('./shipment.helpers');
const { normalizeStatus, isStatusAhead, isTerminalStatus, isNegativeOrExceptionPhrase } = require('../constants/statusConstants');

// Chatwoot message statuses that map to our log statuses
const CHATWOOT_STATUS_MAP = {
    sent: 'SENT',
    submitted: 'SENT',
    delivered: 'DELIVERED',
    read: 'READ',
    failed: 'FAILED',
};

function parseChatwootTimestamp(value) {
    if (value === undefined || value === null || value === '') return new Date();
    const numeric = Number(value);
    const date = Number.isFinite(numeric)
        ? new Date(String(value).trim().length <= 10 ? numeric * 1000 : numeric)
        : new Date(value);
    return Number.isNaN(date.getTime()) ? new Date() : date;
}

function shouldApplyChatwootStatus(currentStatus, nextStatus, { currentErrorMessage = null, nextExternalError = null } = {}) {
    const current = String(currentStatus || '').trim().toUpperCase();
    if (current === 'READ') return false;
    if (current === 'FAILED') {
        return nextStatus === 'FAILED' && (currentStatus !== 'FAILED' || (!currentErrorMessage && Boolean(nextExternalError)));
    }
    if (current === 'DELIVERED' && ['SENT', 'SUBMITTED'].includes(nextStatus)) return false;
    return true;
}

function verifyChatwootSignature(req, webhookSecret) {
    const rawSignature = String(req.headers['x-chatwoot-signature'] || '').trim();
    if (!rawSignature) return false;

    const cleanSignature = rawSignature.replace(/^sha256=/i, '');
    const sigBuf = Buffer.from(cleanSignature);

    const rawBody = req.rawBody !== undefined && req.rawBody !== null
        ? (Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody))
        : '';
    if (!rawBody) return false;

    const timestamp = String(req.headers['x-chatwoot-timestamp'] ?? '').trim();
    if (timestamp) {
        const expectedV4 = crypto
            .createHmac('sha256', webhookSecret)
            .update(`${timestamp}.${rawBody}`)
            .digest('hex');
        const expV4Buf = Buffer.from(expectedV4);
        if (sigBuf.length === expV4Buf.length && crypto.timingSafeEqual(sigBuf, expV4Buf)) {
            return true;
        }
    }

    const expectedRaw = crypto
        .createHmac('sha256', webhookSecret)
        .update(rawBody)
        .digest('hex');
    const expRawBuf = Buffer.from(expectedRaw);
    return sigBuf.length === expRawBuf.length && crypto.timingSafeEqual(sigBuf, expRawBuf);
}

const safeTimingEqual = (left = '', right = '') => {
    const leftBuffer = Buffer.from(String(left));
    const rightBuffer = Buffer.from(String(right));
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
};

const normalizeLogesTechsTimestamp = (value) => {
    if (!value) return new Date();
    if (typeof value === 'number') return new Date(value);
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && String(value).trim().length >= 10) return new Date(asNumber);
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
};

const buildLogesTechsDescription = (body = {}) => {
    return body.newStatus || body.status || body.enStatus || body.message || 'LogesTechs status update';
};

const resolveLogesTechsCodStatus = (normalizedStatus, body = {}, shipment = {}) => {
    const codAmount = Number(body.cod ?? shipment.codAmount ?? 0);
    if (codAmount <= 0) return shipment.codStatus || null;
    if (normalizedStatus === 'delivered') return 'collected';
    if (['exception', 'cancelled'].includes(normalizedStatus)) return 'failed';
    return shipment.codStatus || 'pending';
};

exports.handleLogesTechsWebhook = async (req, res) => {
    const secret = config.logesTechsWebhookSecret;
    if (!secret) {
        if (process.env.NODE_ENV !== 'test' || process.env.ENFORCE_WEBHOOK_SECRETS === 'true') {
            logger.warn('[logestechs-webhook] Webhook secret not configured on server - failing closed');
            return res.status(401).json({ ok: false, error: 'Webhook secret is not configured' });
        }
    } else {
        const provided = req.headers['x-logestechs-webhook-secret'] || req.headers['x-webhook-secret'] || req.query?.secret || '';
        if (!safeTimingEqual(provided, secret)) {
            logger.warn('[logestechs-webhook] invalid secret - request rejected');
            return res.status(401).json({ ok: false, error: 'Invalid webhook secret' });
        }
    }

    const body = req.body || {};
    const barcode = body.barcode || body.packageBarcode || body.trackingNumber;
    const packageId = body.packageId != null ? String(body.packageId) : null;
    const status = body.newStatus || body.status;

    if (!barcode && !packageId) {
        logger.warn('[logestechs-webhook] missing barcode/packageId');
        return res.status(400).json({ ok: false, error: 'barcode or packageId is required' });
    }

    const lookupTerms = [barcode, packageId].filter(Boolean).map(String);
    const shipment = await prisma.shipment.findFirst({
        where: {
            carrierCode: 'OTE',
            OR: [
                { trackingNumber: { in: lookupTerms } },
                { dhlTrackingNumber: { in: lookupTerms } },
                { carrierShipmentId: { in: lookupTerms } }
            ]
        }
    });

    if (!shipment) {
        logger.warn('[logestechs-webhook] shipment not found', { barcode, packageId, status });
        return res.status(202).json({ ok: true, matched: false });
    }

    const normalizedStatus = normalizeStatus(status || shipment.status);
    const timestamp = normalizeLogesTechsTimestamp(body.time || body.timestamp || body.updatedAt);
    const history = compactHistory([
        ...(Array.isArray(shipment.history) ? shipment.history : []),
        {
            status: normalizedStatus,
            source: 'carrier',
            description: buildLogesTechsDescription(body),
            timestamp,
            location: {
                formattedAddress: body.nextDestination || body.location || body.driverName || 'LogesTechs',
                city: body.nextDestination || body.location || undefined,
                contactPerson: body.driverName || undefined,
                phone: body.driverPhone || undefined
            },
            carrierPayload: {
                packageId: body.packageId || null,
                barcode: barcode || null,
                paymentType: body.paymentType || null
            }
        }
    ]);

    const updateData = {
        history,
        status: normalizedStatus,
        codStatus: resolveLogesTechsCodStatus(normalizedStatus, body, shipment)
    };
    if (body.cod !== undefined && body.cod !== null && shipment.codAmount == null) {
        updateData.codAmount = Number(body.cod);
        updateData.codCurrency = shipment.codCurrency || 'AED';
    }

    await prisma.shipment.update({
        where: { id: shipment.id },
        data: updateData
    });

    logger.info('[logestechs-webhook] shipment status updated', {
        trackingNumber: shipment.trackingNumber,
        status: normalizedStatus,
        barcode,
        packageId
    });

    return res.status(200).json({ ok: true });
};

let cachedLiveChatwootWebhookSecrets = {
    secrets: [],
    expiresAt: 0
};

async function getLiveChatwootWebhookSecrets() {
    if (process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID) return [];
    if (cachedLiveChatwootWebhookSecrets.expiresAt > Date.now() && cachedLiveChatwootWebhookSecrets.secrets.length > 0) {
        return cachedLiveChatwootWebhookSecrets.secrets;
    }
    try {
        if (typeof chatwootNotificationService?.request === 'function') {
            const res = await chatwootNotificationService.request('get', '/api/v1/accounts/1/webhooks');
            const hooks = res?.payload?.webhooks || res?.payload || [];
            const secrets = Array.isArray(hooks)
                ? hooks.map(h => h?.secret).filter(s => typeof s === 'string' && s.trim().length > 0)
                : [];
            cachedLiveChatwootWebhookSecrets = {
                secrets,
                expiresAt: Date.now() + 5 * 60 * 1000
            };
            return secrets;
        }
    } catch (_) {}
    return [];
}

exports.handleChatwootWebhook = async (req, res) => {
    const webhookSecret = config.chatwoot?.webhookSecret;
    const liveSecrets = (!webhookSecret || !verifyChatwootSignature(req, webhookSecret))
        ? await getLiveChatwootWebhookSecrets()
        : [];
    const candidateSecrets = [webhookSecret, ...liveSecrets].filter(Boolean);

    if (candidateSecrets.length === 0) {
        logger.warn('[chatwoot-webhook] Webhook secret not configured on server - failing closed');
        return res.status(401).json({ ok: false, error: 'Webhook secret is not configured' });
    }
    if (!candidateSecrets.some(sec => verifyChatwootSignature(req, sec))) {
        logger.warn('[chatwoot-webhook] invalid signature — request rejected');
        return res.status(401).json({ ok: false, error: 'Invalid webhook signature' });
    }

    const body = req.body || {};
    const event = body.event || body.data?.event;
    const messageIdValue = body.id || body.message?.id || body.data?.id;
    const messageId = messageIdValue ? String(messageIdValue) : null;
    const externalError =
        body.content_attributes?.external_error ||
        body.message?.content_attributes?.external_error ||
        body.external_error ||
        body.errors?.[0]?.message ||
        null;
    const sourceId = body.source_id || body.message?.source_id || null;
    const rawStatus =
        body.content_attributes?.status ||
        body.status ||
        body.message?.content_attributes?.status ||
        body.message?.status ||
        body.data?.status;

    logger.info(`[chatwoot-webhook] received event=${event} status=${rawStatus}`);

    if (typeof chatwootNotificationService.refreshDbCredentialsIfNeeded === 'function') {
        await chatwootNotificationService.refreshDbCredentialsIfNeeded().catch(() => {});
    }
    const cwConfig = typeof chatwootNotificationService.getChatwootConfig === 'function'
        ? chatwootNotificationService.getChatwootConfig()
        : null;
    const accountId = String(body.account?.id ?? body.account_id ?? body.conversation?.account_id ?? '');
    const expectedAccountId = String(cwConfig?.accountId || config.chatwoot?.accountId || '');
    if (expectedAccountId && accountId && accountId !== expectedAccountId) {
        logger.warn('[chatwoot-webhook] account mismatch — webhook event ignored');
        return res.status(200).json({ ok: true, ignored: true });
    }
    if (expectedAccountId && !accountId && body.account !== undefined) {
        logger.warn('[chatwoot-webhook] account mismatch — webhook event ignored');
        return res.status(200).json({ ok: true, ignored: true });
    }

    if (event === 'message_created') {
        const msgObj = body.message || body;
        const conversationId = body.conversation?.id ?? body.conversation_id ?? msgObj.conversation_id ?? null;
        if (!conversationId) {
            logger.warn('[chatwoot-webhook] message_created missing conversation id');
            return res.status(200).json({ ok: true, ignored: true });
        }

        const isActivity = msgObj.message_type === 2 || msgObj.message_type === 'activity';
        const isIncoming = msgObj.message_type === 0 || msgObj.message_type === 'incoming';
        const templateParams = msgObj.content_attributes?.template_params || msgObj.template_params || null;
        const isPrivate = Boolean(msgObj.private);
        const inboxId = body.inbox?.id ?? body.conversation?.inbox_id ?? msgObj.inbox_id ?? null;

        supportEvents.broadcastMessage({
            conversationId,
            inboxId,
            accountId: accountId || expectedAccountId || null,
            message: {
                id: messageId || msgObj.id || Date.now(),
                content: msgObj.content || '',
                messageType: isActivity ? 'activity' : (isIncoming ? 'incoming' : (isPrivate ? 'note' : 'outgoing')),
                private: isPrivate,
                isTemplate: !isActivity && Boolean(templateParams || msgObj.content_attributes?.is_template),
                templateName: templateParams?.name || null,
                templateParams: templateParams?.processed_params || templateParams?.parameters || templateParams || null,
                sender: msgObj.sender ? {
                    id: msgObj.sender.id,
                    name: msgObj.sender.name,
                    type: msgObj.sender.type || (isIncoming ? 'contact' : 'user')
                } : null,
                createdAt: parseChatwootTimestamp(msgObj.created_at || body.created_at).toISOString(),
                status: msgObj.status || 'delivered'
            }
        });

        supportEvents.broadcastUnreadUpdate({
            conversationId,
            event: 'message_created',
            inboxId,
            unreadCount: body.conversation?.unread_count ?? null,
            timestamp: new Date().toISOString()
        });

        return res.status(200).json({ ok: true, broadcasted: true });
    }

    if (event === 'conversation_status_changed' || event === 'conversation_updated') {
        const conversationId = body.id ?? body.conversation?.id ?? body.conversation_id ?? null;
        supportEvents.broadcastUnreadUpdate({
            conversationId,
            event,
            status: body.status || body.conversation?.status || null,
            unreadCount: body.unread_count ?? body.conversation?.unread_count ?? null,
            inboxId: body.inbox_id ?? body.conversation?.inbox_id ?? null,
            timestamp: new Date().toISOString()
        });
        return res.status(200).json({ ok: true, broadcasted: true });
    }

    if (event !== 'message_updated') {
        logger.info(`[chatwoot-webhook] ignored event type: ${event}`);
        return res.status(200).json({ ok: true, ignored: true });
    }

    if (!messageId && !sourceId) {
        logger.warn('[chatwoot-webhook] message_updated missing id field');
        return res.status(200).json({ ok: true, ignored: true });
    }

    const normalizedRawStatus = String(rawStatus || (externalError ? 'failed' : '')).trim().toLowerCase();
    const mappedStatus = CHATWOOT_STATUS_MAP[normalizedRawStatus];
    if (!mappedStatus) {
        logger.info(`[chatwoot-webhook] unmapped status "${rawStatus}" — no update`);
        return res.status(200).json({ ok: true, ignored: true });
    }

    try {
        const timestamp = parseChatwootTimestamp(
            body.updated_at || body.message?.updated_at || body.timestamp || body.created_at || body.message?.created_at
        );

        const result = await whatsappReceiptService.processReceiptEvent({
            provider: 'CHATWOOT',
            sourceWebhook: 'CHATWOOT',
            chatwootMessageId: messageId || (sourceId ? String(sourceId) : null),
            providerMessageId: sourceId ? String(sourceId) : null,
            confirmedInboxId: body.inbox?.id ? String(body.inbox.id) : (body.conversation?.inbox_id ? String(body.conversation.inbox_id) : null),
            rawStatus: normalizedRawStatus,
            eventTimestamp: timestamp,
            errorMessage: externalError,
            rawPayload: body
        });

        const updatedCount = result.updatedCount || 0;
        logger.info(`[chatwoot-webhook] status=${mappedStatus} matched=${updatedCount}`);
        if (result.matchedCount === 0) {
            logger.warn('[chatwoot-webhook] no notification log matched the message update');
        }
        return res.status(200).json({ ok: true, updated: updatedCount });
    } catch (error) {
        logger.error(`[chatwoot-webhook] message status update failed: ${error.message}`);
        return res.status(500).json({ ok: false, error: 'Failed to update message status' });
    }
};

const VALID_EVENTS = [
    'shipment_created',
    'pickup_scheduled',
    'received_at_hub',
    'verified_and_dispatched',
    'payment_link_ready',
    'payment_confirmed',
    'on_hold_customs_issue',
    'documents_needed',
    'delivery_attempt',
    'out_for_delivery',
    'delivered',
    'rto_in_transit',
    'returned'
];

exports.sendChatwootTestMessage = async (req, res) => {
    try {
        const { trackingNumber, eventType = 'shipment_created', recipientRole, force = false } = req.body || {};

        if (!trackingNumber) {
            return res.status(400).json({ success: false, error: 'trackingNumber is required' });
        }
        if (!VALID_EVENTS.includes(eventType)) {
            return res.status(400).json({ success: false, error: `Invalid eventType. Valid: ${VALID_EVENTS.join(', ')}` });
        }
        if (recipientRole && !['sender', 'receiver'].includes(recipientRole)) {
            return res.status(400).json({ success: false, error: 'recipientRole must be sender or receiver' });
        }

        const shipment = await prisma.shipment.findUnique({ where: { trackingNumber } });
        if (!shipment) {
            return res.status(404).json({ success: false, error: 'Shipment not found' });
        }

        let shipmentForSend = shipment;
        if (recipientRole) {
            shipmentForSend = {
                ...shipment,
                origin: recipientRole === 'sender' ? shipment.origin : { ...(shipment.origin || {}), phone: null },
                destination: recipientRole === 'receiver' ? shipment.destination : { ...(shipment.destination || {}), phone: null }
            };
        }

        const result = await chatwootNotificationService.sendShipmentNotification(eventType, shipmentForSend, {
            force: Boolean(force),
            recipientRole: recipientRole || null
        });
        return res.status(200).json({ success: true, data: result });
    } catch (error) {
        logger.error('[chatwoot] test message failed:', error);
        return res.status(500).json({ success: false, error: 'Failed to send Chatwoot test message' });
    }
};

exports.previewChatwootShipmentMessage = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const { eventType = 'shipment_created', recipientRole } = req.query || {};

        if (!trackingNumber) {
            return res.status(400).json({ success: false, error: 'trackingNumber is required' });
        }
        if (!VALID_EVENTS.includes(eventType)) {
            return res.status(400).json({ success: false, error: `Invalid eventType. Valid: ${VALID_EVENTS.join(', ')}` });
        }
        if (recipientRole && !['sender', 'receiver'].includes(recipientRole)) {
            return res.status(400).json({ success: false, error: 'recipientRole must be sender or receiver' });
        }

        const shipment = await prisma.shipment.findUnique({ where: { trackingNumber } });
        if (!shipment) {
            return res.status(404).json({ success: false, error: 'Shipment not found' });
        }

        const previews = await chatwootNotificationService.buildShipmentNotificationPreview(eventType, shipment, recipientRole || null);
        return res.status(200).json({ success: true, data: previews });
    } catch (error) {
        logger.error('[chatwoot] preview message failed:', error);
        return res.status(500).json({ success: false, error: 'Failed to preview Chatwoot message' });
    }
};

const WebhookDispatcher = require('../services/WebhookDispatcher');
const { canAccessOrganization } = require('../middleware/authorize.middleware');

const resolveUserOrgId = async (req) => {
    if (req.user.organizationId) return req.user.organizationId;
    const user = await prisma.user.findUnique({
        where: { id: req.user.id },
        select: { organizationId: true }
    });
    return user?.organizationId || req.query.orgId || req.body.orgId || null;
};

/**
 * List all webhook subscriptions for current user organization
 */
exports.listWebhooks = async (req, res) => {
    try {
        const organizationId = await resolveUserOrgId(req);
        if (!organizationId) {
            return res.status(400).json({ success: false, error: 'No organization linked to user' });
        }
        if (!canAccessOrganization(req, organizationId)) {
            return res.status(403).json({ success: false, error: 'Unauthorized for this organization' });
        }

        const subscriptions = await prisma.webhookSubscription.findMany({
            where: { organizationId },
            include: {
                _count: {
                    select: { deliveryEvents: true }
                }
            },
            orderBy: { createdAt: 'desc' }
        });

        res.status(200).json({ success: true, data: subscriptions });
    } catch (error) {
        logger.error('[integration] listWebhooks error:', error);
        res.status(500).json({ success: false, error: 'Failed to list webhook subscriptions' });
    }
};

/**
 * Create a new webhook subscription
 */
exports.createWebhook = async (req, res) => {
    try {
        const organizationId = await resolveUserOrgId(req);
        if (!organizationId) {
            return res.status(400).json({ success: false, error: 'No organization linked to user' });
        }
        if (!canAccessOrganization(req, organizationId)) {
            return res.status(403).json({ success: false, error: 'Unauthorized for this organization' });
        }

        const { targetUrl, events, secret } = req.body || {};
        if (!targetUrl || !targetUrl.startsWith('http')) {
            return res.status(400).json({ success: false, error: 'A valid http/https targetUrl is required' });
        }

        const eventList = Array.isArray(events) && events.length > 0 ? events : ['*'];
        const signingSecret = secret || crypto.randomBytes(24).toString('hex');

        const subscription = await prisma.webhookSubscription.create({
            data: {
                organizationId,
                targetUrl,
                events: eventList,
                secret: signingSecret,
                isActive: true
            }
        });

        res.status(201).json({ success: true, data: subscription });
    } catch (error) {
        logger.error('[integration] createWebhook error:', error);
        res.status(500).json({ success: false, error: 'Failed to create webhook subscription' });
    }
};

/**
 * Update an existing webhook subscription
 */
exports.updateWebhook = async (req, res) => {
    try {
        const { id } = req.params;
        const sub = await prisma.webhookSubscription.findUnique({ where: { id } });
        if (!sub) {
            return res.status(404).json({ success: false, error: 'Webhook subscription not found' });
        }
        if (!canAccessOrganization(req, sub.organizationId)) {
            return res.status(403).json({ success: false, error: 'Unauthorized' });
        }

        const { targetUrl, events, isActive, secret } = req.body || {};
        const updateData = {};
        if (targetUrl !== undefined) {
            if (!targetUrl || !targetUrl.startsWith('http')) {
                return res.status(400).json({ success: false, error: 'Valid targetUrl required' });
            }
            updateData.targetUrl = targetUrl;
        }
        if (events !== undefined && Array.isArray(events)) {
            updateData.events = events;
        }
        if (isActive !== undefined) {
            updateData.isActive = Boolean(isActive);
        }
        if (secret !== undefined && String(secret).trim().length > 0) {
            updateData.secret = String(secret).trim();
        }

        const updated = await prisma.webhookSubscription.update({
            where: { id },
            data: updateData
        });

        res.status(200).json({ success: true, data: updated });
    } catch (error) {
        logger.error('[integration] updateWebhook error:', error);
        res.status(500).json({ success: false, error: 'Failed to update webhook subscription' });
    }
};

/**
 * Delete a webhook subscription
 */
exports.deleteWebhook = async (req, res) => {
    try {
        const { id } = req.params;
        const sub = await prisma.webhookSubscription.findUnique({ where: { id } });
        if (!sub) {
            return res.status(404).json({ success: false, error: 'Webhook subscription not found' });
        }
        if (!canAccessOrganization(req, sub.organizationId)) {
            return res.status(403).json({ success: false, error: 'Unauthorized' });
        }

        // Delete associated delivery events first
        await prisma.webhookEvent.deleteMany({ where: { subscriptionId: id } });
        await prisma.webhookSubscription.delete({ where: { id } });

        res.status(200).json({ success: true, message: 'Webhook subscription deleted successfully' });
    } catch (error) {
        logger.error('[integration] deleteWebhook error:', error);
        res.status(500).json({ success: false, error: 'Failed to delete webhook subscription' });
    }
};

/**
 * List recent delivery attempt logs for a webhook subscription
 */
exports.getWebhookEvents = async (req, res) => {
    try {
        const { id } = req.params;
        const sub = await prisma.webhookSubscription.findUnique({ where: { id } });
        if (!sub) {
            return res.status(404).json({ success: false, error: 'Webhook subscription not found' });
        }
        if (!canAccessOrganization(req, sub.organizationId)) {
            return res.status(403).json({ success: false, error: 'Unauthorized' });
        }

        const events = await prisma.webhookEvent.findMany({
            where: { subscriptionId: id },
            orderBy: { createdAt: 'desc' },
            take: 50
        });

        res.status(200).json({ success: true, data: events });
    } catch (error) {
        logger.error('[integration] getWebhookEvents error:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch webhook logs' });
    }
};

/**
 * Test a webhook subscription by sending an immediate ping payload
 */
exports.testWebhook = async (req, res) => {
    try {
        const { id } = req.params;
        const sub = await prisma.webhookSubscription.findUnique({ where: { id } });
        if (!sub) {
            return res.status(404).json({ success: false, error: 'Webhook subscription not found' });
        }
        if (!canAccessOrganization(req, sub.organizationId)) {
            return res.status(403).json({ success: false, error: 'Unauthorized' });
        }

        const testPayload = {
            event: 'ping',
            timestamp: new Date().toISOString(),
            organizationId: sub.organizationId,
            message: 'Target-Prod Webhook Test Dispatch',
            sampleData: {
                trackingNumber: 'TRK-TEST-999',
                status: 'delivered',
                originCity: 'Kuwait City',
                destinationCity: 'Hawalli'
            }
        };

        const webhookEvent = await prisma.webhookEvent.create({
            data: {
                subscriptionId: sub.id,
                event: 'ping',
                payload: testPayload,
                status: 'pending',
                attempts: 0
            }
        });

        try {
            await WebhookDispatcher._deliver(sub, webhookEvent, true);
            const deliveredEvent = await prisma.webhookEvent.findUnique({ where: { id: webhookEvent.id } });
            res.status(200).json({
                success: true,
                message: `Test ping delivered successfully to ${sub.targetUrl}`,
                event: deliveredEvent
            });
        } catch (deliveryError) {
            const failedEvent = await prisma.webhookEvent.findUnique({ where: { id: webhookEvent.id } });
            res.status(422).json({
                success: false,
                error: `Webhook delivery failed: ${deliveryError.message}`,
                event: failedEvent
            });
        }
    } catch (error) {
        logger.error('[integration] testWebhook error:', error);
        res.status(500).json({ success: false, error: 'Failed to execute webhook test' });
    }
};

/**
 * Preview shipments available in Phenix ERP without saving to DB
 * GET /api/v1/integrations/phenix/preview
 */
exports.previewPhenixShipments = async (req, res) => {
    try {
        const phenixSyncService = require('../services/phenixSync.service');
        const carrier = req.query.carrier || 'ALL';
        const daysBack = parseInt(req.query.daysBack, 10) || 7;
        const onlyIncomplete = req.query.onlyIncomplete === 'true' || req.query.onlyIncomplete === true;
        const onlyComplete = req.query.onlyComplete === 'true' || req.query.onlyComplete === true;

        const result = await phenixSyncService.previewPhenixShipments({
            carrier,
            daysBack,
            onlyComplete: onlyComplete ? true : false
        });

        if (onlyIncomplete) {
            result.items = result.items.filter(it => !it.isComplete);
            result.matchedCount = result.items.length;
        }

        res.status(200).json({
            success: true,
            data: result
        });
    } catch (error) {
        logger.error('[integration] previewPhenixShipments error:', error);
        res.status(500).json({
            success: false,
            error: error.message || 'Failed to fetch preview from Phenix ERP'
        });
    }
};

/**
 * Normalizes PhenixImportRun status for API polling clients
 */
function normalizePhenixRunStatus(rawStatus) {
    const s = String(rawStatus || '').toUpperCase();
    if (s === 'RUNNING' || s === 'PENDING' || s === 'QUEUED') return 'running';
    if (s === 'SUCCESS' || s === 'COMPLETED' || s === 'PARTIAL') return 'completed';
    if (s === 'FAILED' || s === 'TIMED_OUT' || s === 'ERROR') return 'failed';
    return s.toLowerCase() || 'running';
}

/**
 * Trigger manual pull of shipments from Phenix ERP asynchronously
 * POST /api/integrations/phenix/sync
 * Returns 202 Accepted immediately with runId for polling via GET /api/integrations/phenix/runs/:runId
 */
exports.syncPhenixShipments = async (req, res) => {
    try {
        const phenixSyncService = require('../services/phenixSync.service');
        const phenixImportRunService = require('../services/phenixImportRun.service');
        const { carrier = 'DHL', daysBack = 3, sendWhatsApp = false, onlyComplete = true } = req.body || {};

        const parsedDaysBack = parseInt(daysBack, 10) || 3;
        const userId = req.user?.id || null;
        const organizationId = req.user?.organizationId || null;
        const triggeredBy = req.user?.email || 'manual';

        const now = new Date();
        const fromDate = new Date(now.getTime() - parsedDaysBack * 24 * 60 * 60 * 1000);
        const toDatePart = (d) => ({
            year: d.getUTCFullYear(),
            month: d.getUTCMonth() + 1,
            day: d.getUTCDate()
        });

        const importRun = await phenixImportRunService.createRun({
            from: toDatePart(fromDate),
            to: toDatePart(now),
            carrierFilter: String(carrier || 'ALL').toUpperCase(),
            triggeredBy
        });
        const runId = importRun?.id || null;

        setImmediate(() => {
            phenixSyncService.syncPhenixShipments({
                carrier,
                daysBack: parsedDaysBack,
                sendWhatsApp: Boolean(sendWhatsApp),
                onlyComplete: onlyComplete !== false,
                triggeredBy,
                userId,
                organizationId,
                existingRunId: runId
            }).catch(async (syncErr) => {
                logger.error(`[integration] async syncPhenixShipments failed for run ${runId}:`, syncErr);
                if (runId) {
                    try {
                        await phenixImportRunService.finishRun(runId, {}, 'FAILED', syncErr?.message || 'Phenix sync failed');
                    } catch (finishErr) {
                        logger.warn(`[integration] failed to mark PhenixImportRun ${runId} as FAILED: ${finishErr.message}`);
                    }
                }
            });
        });

        return res.status(202).json({
            success: true,
            async: true,
            runId,
            status: 'running',
            message: 'Phenix sync started'
        });
    } catch (error) {
        logger.error('[integration] syncPhenixShipments error:', error);
        return res.status(500).json({
            success: false,
            error: error.message || 'Failed to synchronize shipments from Phenix ERP'
        });
    }
};

/**
 * Poll status and progress of an async Phenix ERP sync run
 * GET /api/integrations/phenix/runs/:runId
 */
exports.getPhenixSyncRun = async (req, res) => {
    try {
        const { runId } = req.params;
        if (!runId) {
            return res.status(400).json({ success: false, error: 'runId is required' });
        }

        const row = await prisma.phenixImportRun.findUnique({
            where: { id: runId }
        });
        if (!row) {
            return res.status(404).json({ success: false, error: 'Phenix sync run not found' });
        }

        return res.status(200).json({
            success: true,
            run: {
                ...row,
                rawStatus: row.status,
                status: normalizePhenixRunStatus(row.status)
            }
        });
    } catch (error) {
        logger.error('[integration] getPhenixSyncRun error:', error);
        return res.status(500).json({
            success: false,
            error: error.message || 'Failed to load Phenix sync run status'
        });
    }
};

/**
 * Verifies TrackingMore webhook request authenticity.
 * Supports:
 * - HMAC-SHA256 via req.rawBody (or JSON.stringify fallback)
 * - Header trackingmore-signature (official TrackingMore header)
 * - Header x-trackingmore-signature (custom header)
 * - Header x-webhook-secret (direct secret token)
 * - Query parameter ?secret=... (direct secret token)
 * - Constant-time comparison via crypto.timingSafeEqual
 */
function verifyTrackingMoreSignature(req, secret) {
    if (!secret) return true;

    const provided = req.headers['trackingmore-signature'] ||
                     req.headers['x-trackingmore-signature'] ||
                     req.headers['x-webhook-secret'] ||
                     req.query?.secret;

    if (!provided) return false;

    const cleanProvided = String(provided).trim();

    // 1. Direct Secret Token Match
    const secretBuf = Buffer.from(String(secret).trim());
    const providedBuf = Buffer.from(cleanProvided);
    if (providedBuf.length === secretBuf.length && crypto.timingSafeEqual(providedBuf, secretBuf)) {
        return true;
    }

    // 2. HMAC-SHA256 Signature Match
    const rawPayload = req.rawBody
        ? (Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody))
        : JSON.stringify(req.body || {});

    const hmacHex = crypto.createHmac('sha256', secret).update(rawPayload).digest('hex');
    const providedLowerBuf = Buffer.from(cleanProvided.toLowerCase());
    const hmacLowerBuf = Buffer.from(hmacHex.toLowerCase());

    if (providedLowerBuf.length === hmacLowerBuf.length && crypto.timingSafeEqual(providedLowerBuf, hmacLowerBuf)) {
        return true;
    }

    // Check base64 format if provided
    const hmacBase64 = crypto.createHmac('sha256', secret).update(rawPayload).digest('base64');
    const base64Buf = Buffer.from(hmacBase64);
    if (providedBuf.length === base64Buf.length && crypto.timingSafeEqual(providedBuf, base64Buf)) {
        return true;
    }

    return false;
}

/**
 * TrackingMore Universal Webhook Receiver (V4)
 * POST /api/webhooks/trackingmore (alias: /api/integrations/trackingmore/webhook)
 */
exports.handleTrackingMoreWebhook = async (req, res) => {
    try {
        const webhookSecret = process.env.TRACKINGMORE_WEBHOOK_SECRET || config.trackingMoreWebhookSecret;
        if (webhookSecret) {
            if (!verifyTrackingMoreSignature(req, webhookSecret)) {
                logger.warn('[TrackingMore-Webhook] Rejected request: invalid or missing webhook signature');
                return res.status(401).json({ success: false, error: 'Unauthorized webhook request' });
            }
        } else if (process.env.ENFORCE_WEBHOOK_SECRETS === 'true') {
            logger.warn('[TrackingMore-Webhook] Webhook secret not configured on server - failing closed');
            return res.status(401).json({ success: false, error: 'Webhook secret is not configured' });
        }

        const body = req.body || {};
        const event = body.event || 'tracking_update';
        const data = body.data || body.msg || body;
        logger.info(`[TrackingMore-Webhook] Received webhook notification: event=${event}`);

        const items = Array.isArray(data) ? data : [data];

        for (const item of items) {
            if (!item) continue;
            const trackingNum = item.tracking_number || item.number || item.trackingNumber;
            if (!trackingNum) continue;

            const cleanTracking = String(trackingNum).trim();
            const cleanNumeric = cleanTracking.replace(/^TRK-/i, '').replace(/^ARM-/i, '').replace(/^FED-/i, '');

            const shipment = await prisma.shipment.findFirst({
                where: {
                    OR: [
                        { trackingNumber: cleanTracking },
                        { trackingNumber: `TRK-${cleanNumeric}` },
                        { trackingNumber: cleanNumeric },
                        { dhlTrackingNumber: cleanNumeric },
                        { carrierShipmentId: cleanNumeric }
                    ]
                }
            });

            if (!shipment) {
                logger.debug(`[TrackingMore-Webhook] Shipment not found for #${cleanTracking}`);
                continue;
            }

            // Extract origin & destination trackinfo events
            const originEvents = Array.isArray(item.origin_info?.trackinfo) ? item.origin_info.trackinfo : [];
            const destEvents = Array.isArray(item.destination_info?.trackinfo) ? item.destination_info.trackinfo : [];
            const rawEvents = [...originEvents, ...destEvents];

            if (rawEvents.length === 0) continue;

            const parsedEvents = rawEvents.map((evt) => {
                const ts = evt.checkpoint_date || evt.Date || evt.checkpoint_time || new Date().toISOString();
                const loc = evt.location || [evt.city, evt.state, evt.country_iso2 || evt.country_iso].filter(Boolean).join(', ') || 'Carrier Facility';
                const desc = evt.tracking_detail || evt.details || evt.checkpoint_delivery_substatus || evt.checkpoint_delivery_status || evt.checkpoint_status || evt.StatusDescription || 'Carrier Checkpoint';
                const stage = evt.checkpoint_delivery_status || evt.checkpoint_status || evt.status || item.delivery_status;

                let mappedStatus = 'in_transit';
                const stageStr = String(stage || '').toLowerCase().trim();
                const descStr = String(desc || '').toLowerCase().trim();

                // 1. Negative & Exception phrases evaluated BEFORE positive milestones (No false-positive delivered)
                if (
                    isNegativeOrExceptionPhrase(descStr) ||
                    isNegativeOrExceptionPhrase(stageStr) ||
                    stageStr === 'undelivered' ||
                    stageStr === 'exception' ||
                    descStr.includes('undelivered') ||
                    descStr.includes('attempt failed') ||
                    descStr.includes('premises closed')
                ) {
                    mappedStatus = 'exception';
                } else {
                    mappedStatus = normalizeStatus(stage || desc || 'in_transit');
                }

                const eventDate = new Date(ts);
                const validDate = !Number.isNaN(eventDate.getTime()) ? eventDate : new Date();
                const normalizedLocation = typeof loc === 'string' ? loc : (loc?.formattedAddress || loc?.city || 'Carrier Facility');

                // Build unique SHA-256 eventKey matching persistTrackingEvents contract
                const keyPayload = {
                    provider: 'trackingmore',
                    status: mappedStatus,
                    description: desc,
                    timestamp: validDate.toISOString(),
                    location: normalizedLocation
                };
                const eventKey = crypto.createHash('sha256').update(JSON.stringify(keyPayload)).digest('hex');

                return {
                    status: mappedStatus,
                    rawStatus: stage || null,
                    description: desc,
                    source: 'carrier',
                    timestamp: validDate,
                    location: {
                        formattedAddress: normalizedLocation,
                        city: evt.city || undefined
                    },
                    eventKey,
                    rawPayload: evt
                };
            });

            // Query existing eventKeys from ShipmentTrackingEvent
            let existingDbEventKeys = new Set();
            if (prisma.shipmentTrackingEvent && typeof prisma.shipmentTrackingEvent.findMany === 'function') {
                try {
                    const dbEvents = await prisma.shipmentTrackingEvent.findMany({
                        where: { shipmentId: shipment.id },
                        select: { eventKey: true }
                    });
                    existingDbEventKeys = new Set(dbEvents.map(e => e.eventKey));
                } catch (dbErr) {
                    logger.debug(`[TrackingMore-Webhook] Could not query shipmentTrackingEvent: ${dbErr.message}`);
                }
            }

            // Query existing history keys
            const existingHistory = Array.isArray(shipment.history) ? shipment.history : [];
            const existingHistoryKeys = new Set(existingHistory.map(e => buildHistoryKey(e)));

            // Identify truly new events
            const newEvents = parsedEvents.filter(evt => {
                const isKnownInDb = existingDbEventKeys.has(evt.eventKey);
                const isKnownInHistory = existingHistoryKeys.has(buildHistoryKey(evt));
                return !isKnownInDb && !isKnownInHistory;
            });

            // Sort parsed events chronologically
            parsedEvents.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
            const latestEvent = parsedEvents[parsedEvents.length - 1];
            const candidateStatus = latestEvent?.status || shipment.status;

            // Determine status with terminal state protection
            let newStatus = shipment.status;
            if (isTerminalStatus(shipment.status)) {
                // Terminal statuses (delivered, cancelled, returned) cannot be regressed
                newStatus = shipment.status;
            } else if (candidateStatus === 'exception') {
                newStatus = 'exception';
            } else if (candidateStatus === 'delivered') {
                newStatus = 'delivered';
            } else if (shipment.status === 'exception') {
                if (['picked_up', 'received_at_hub', 'verified', 'in_transit', 'out_for_delivery'].includes(candidateStatus)) {
                    newStatus = candidateStatus;
                }
            } else if (isStatusAhead(shipment.status, candidateStatus)) {
                newStatus = candidateStatus;
            }

            // Check if anything actually changed (idempotency barrier)
            const statusChanged = newStatus !== shipment.status;
            const hasNewEvents = newEvents.length > 0;
            const carrierWeight = parseFloat(item.weight_kg || item.weight || 0);
            const carrierPieces = parseInt(item.pieces || 0, 10);
            const weightChanged = (carrierWeight > 0 && carrierWeight !== shipment.pricingSnapshot?.carrierWeight) ||
                                  (carrierPieces > 0 && carrierPieces !== shipment.pricingSnapshot?.carrierPieces);

            if (!hasNewEvents && !statusChanged && !weightChanged) {
                logger.info(`[TrackingMore-Webhook] Idempotent delivery: no new checkpoints or status changes for #${shipment.trackingNumber}`);
                continue;
            }

            // Persist new checkpoints into relational ShipmentTrackingEvent
            if (hasNewEvents) {
                await persistTrackingEvents(shipment, { events: parsedEvents }, parsedEvents, 'trackingmore');
            }

            // Merge with existing history
            const mergedHistory = compactHistory([...existingHistory, ...parsedEvents]);

            const updateData = {
                history: mergedHistory,
                status: newStatus,
                documents: {
                    ...(shipment.documents && typeof shipment.documents === 'object' ? shipment.documents : {}),
                    trackingSync: {
                        lastAttemptAt: new Date().toISOString(),
                        status: 'SUCCESS',
                        provider: 'trackingmore',
                        carrierCode: shipment.carrierCode || 'FEDEX',
                        eventCount: mergedHistory.length,
                        error: null
                    }
                }
            };

            if (carrierWeight > 0 || carrierPieces > 0) {
                updateData.pricingSnapshot = {
                    ...(shipment.pricingSnapshot || {}),
                    carrierWeight: carrierWeight > 0 ? carrierWeight : shipment.pricingSnapshot?.carrierWeight,
                    carrierPieces: carrierPieces > 0 ? carrierPieces : shipment.pricingSnapshot?.carrierPieces
                };
            }

            const updatedShipment = await prisma.shipment.update({
                where: { id: shipment.id },
                data: updateData
            });

            logger.info(`[TrackingMore-Webhook] Successfully synced #${shipment.trackingNumber}: status=${newStatus}, newEvents=${newEvents.length}, totalHistory=${mergedHistory.length}`);

            // Trigger notification ONLY if status changed
            if (statusChanged) {
                const eventType = chatwootNotificationService.mapStatusToNotificationEvent(newStatus);
                if (eventType) {
                    chatwootNotificationService.triggerShipmentNotification(eventType, updatedShipment);
                }
            }
        }

        return res.status(200).json({ code: 200, message: 'success' });
    } catch (err) {
        logger.error(`[TrackingMore-Webhook Error] ${err.message}`);
        return res.status(200).json({ code: 200, message: 'error_logged' });
    }
};


