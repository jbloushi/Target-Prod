const crypto = require('crypto');
const { getSystemSettings } = require('../services/systemSettings.service');
const { prisma } = require('../config/database');
const whatsappReceiptService = require('../services/whatsappReceipt.service');
const supportEvents = require('../services/supportEvents');
const logger = require('../utils/logger');
const {
    redactOtpPayload,
    sanitizeErrorMessage
} = require('../utils/whatsappRedaction.util');

function timingSafeEqualString(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string' || !left || !right) {
        return false;
    }
    const leftBuf = Buffer.from(left, 'utf8');
    const rightBuf = Buffer.from(right, 'utf8');
    if (leftBuf.length !== rightBuf.length) {
        return false;
    }
    return crypto.timingSafeEqual(leftBuf, rightBuf);
}

function verifyMetaHubSignature(req, metaAppSecret) {
    if (!metaAppSecret || typeof metaAppSecret !== 'string') {
        return false;
    }

    const header = String(req.headers?.['x-hub-signature-256'] || '').trim();
    if (!header) {
        return false;
    }

    const match = /^sha256=([a-fA-F0-9]{64})$/.exec(header);
    if (!match) {
        return false;
    }

    const rawBody = req.rawBody;
    if (rawBody === undefined || rawBody === null || (typeof rawBody === 'string' && rawBody.length === 0) || (Buffer.isBuffer(rawBody) && rawBody.length === 0)) {
        return false;
    }

    const rawBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
    const expectedHex = crypto
        .createHmac('sha256', metaAppSecret)
        .update(rawBuffer)
        .digest('hex');

    const providedBuf = Buffer.from(match[1].toLowerCase(), 'hex');
    const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');

    if (providedBuf.length !== expectedBuf.length) {
        return false;
    }
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

async function getWhatsAppConfigRowSafe() {
    try {
        if (prisma?.whatsAppConfig && typeof prisma.whatsAppConfig.findFirst === 'function') {
            return await prisma.whatsAppConfig.findFirst();
        }
    } catch (_) {
        // Ignore if table/mock unavailable; fall back to systemSettings/env
    }
    return null;
}

async function resolveMetaAppSecrets() {
    const settings = getSystemSettings()?.whatsapp || {};
    const dbConfig = await getWhatsAppConfigRowSafe();
    return Array.from(new Set([
        dbConfig?.metaAppSecret,
        settings.metaAppSecret,
        process.env.WHATSAPP_META_APP_SECRET
    ].filter(v => typeof v === 'string' && v.trim().length > 0)));
}

async function resolveMicroserviceSecrets() {
    const settings = getSystemSettings()?.whatsapp || {};
    const dbConfig = await getWhatsAppConfigRowSafe();
    return Array.from(new Set([
        dbConfig?.webhookSecret,
        dbConfig?.apiKey,
        settings.webhookSecret,
        process.env.WHATSAPP_WEBHOOK_SECRET,
        settings.evolutionApiKey,
        process.env.WHATSAPP_EVOLUTION_API_KEY,
        settings.apiKey,
        process.env.ADMIN_TOKEN
    ].filter(v => typeof v === 'string' && v.trim().length > 0)));
}

function extractProvidedMicroserviceSecret(req) {
    const headers = req.headers || {};
    const directHeader =
        headers['x-whatsapp-webhook-secret'] ||
        headers['x-webhook-secret'] ||
        headers['apikey'] ||
        headers['x-api-key'];

    if (directHeader) {
        return String(directHeader).trim();
    }

    const authHeader = String(headers['authorization'] || '').trim();
    if (/^Bearer\s+/i.test(authHeader)) {
        return authHeader.replace(/^Bearer\s+/i, '').trim();
    }
    return '';
}

/**
 * GET /api/integrations/whatsapp/webhook
 * Verification endpoint for Meta Webhook setup
 */
async function verifyWebhook(req, res) {
    try {
        const mode = req.query['hub.mode'];
        const token = req.query['hub.verify_token'];
        const challenge = req.query['hub.challenge'];

        const settings = getSystemSettings()?.whatsapp || {};
        const validTokens = [settings.webhookVerifyToken, process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN].filter(Boolean);

        if (mode === 'subscribe' && token && validTokens.includes(token)) {
            logger.info('[Meta Webhook Verified] Successfully responded to Meta hub challenge');
            return res.status(200).send(challenge);
        }

        logger.warn(`[Meta Webhook Verification Failed] Request rejected (configured token: ${validTokens.length > 0 ? 'yes' : 'no'})`);
        return res.status(403).json({ error: 'Verification token mismatch' });
    } catch (err) {
        logger.error(`[Webhook Verification Error] ${sanitizeErrorMessage(err)}`);
        return res.status(500).json({ error: 'Internal webhook error' });
    }
}

/**
 * POST /api/whatsapp/webhook (and aliases)
 * Incoming delivery receipts, status updates, and message logs from Meta, Evolution, or microservice
 */
async function handleWebhookEvent(req, res) {
    try {
        const body = req.body || {};
        const isMetaPayload =
            body.object === 'whatsapp_business_account' ||
            body.object === 'whatsapp_account' ||
            Boolean(req.headers?.['x-hub-signature-256']);

        // 1. Authenticate BEFORE any DB mutation or forwarding
        if (isMetaPayload) {
            const metaSecrets = await resolveMetaAppSecrets();
            const isValidMeta = metaSecrets.some(secret => verifyMetaHubSignature(req, secret));
            if (!isValidMeta) {
                logger.warn('[WhatsApp Webhook] Rejected unauthenticated Meta webhook (missing/invalid X-Hub-Signature-256 or rawBody)');
                return res.status(401).json({ ok: false, error: 'Invalid or missing Meta webhook signature' });
            }
        } else {
            const serviceSecrets = await resolveMicroserviceSecrets();
            const providedSecret = extractProvidedMicroserviceSecret(req);
            const isValidSecret = serviceSecrets.length > 0 && providedSecret &&
                serviceSecrets.some(secret => timingSafeEqualString(providedSecret, secret));

            if (!isValidSecret) {
                logger.warn('[WhatsApp Webhook] Rejected unauthenticated microservice/Evolution webhook');
                return res.status(401).json({ ok: false, error: 'Invalid or missing webhook secret' });
            }
        }

        const statusUpdates = [];

        // 2A. Official Meta WhatsApp Cloud API format
        if (body.object === 'whatsapp_business_account' || body.object === 'whatsapp_account') {
            const entries = body.entry || [];
            for (const entry of entries) {
                const changes = entry.changes || [];
                for (const change of changes) {
                    const value = change.value || {};
                    const metadata = value.metadata || {};
                    const statuses = value.statuses || [];
                    for (const statusObj of statuses) {
                        statusUpdates.push({
                            provider: 'META',
                            sourceWebhook: 'META',
                            providerMessageId: statusObj.id,
                            confirmedSenderId: metadata.phone_number_id || null,
                            rawStatus: statusObj.status,
                            eventTimestamp: statusObj.timestamp ? new Date(Number(statusObj.timestamp) * 1000) : new Date(),
                            errorCode: statusObj.errors?.[0]?.code ? String(statusObj.errors[0].code) : null,
                            errorMessage: statusObj.errors?.[0] ? (statusObj.errors[0].title || statusObj.errors[0].message) : null,
                            raw: statusObj
                        });
                    }
                }
            }
        }
        // 2B. Evolution API / Baileys microservice format (messages.update, message.ack)
        else if (body.event === 'messages.update' || body.event === 'message.ack' || body.event === 'messages.ack') {
            const items = Array.isArray(body.data) ? body.data : [body.data || body];
            for (const item of items) {
                const messageId = item.key?.id || item.id || item.messageId;
                const rawStatus = item.status ?? item.ack ?? '';
                if (messageId && (rawStatus !== '' && rawStatus !== null && rawStatus !== undefined)) {
                    statusUpdates.push({
                        provider: 'EVOLUTION',
                        sourceWebhook: 'EVOLUTION',
                        providerMessageId: String(messageId),
                        confirmedSenderId: body.instance || item.instance || null,
                        rawStatus: String(rawStatus),
                        eventTimestamp: item.timestamp ? new Date(item.timestamp) : new Date(),
                        errorMessage: item.error || null,
                        raw: item
                    });
                }
            }
        }
        // 2C. Direct JSON microservice receipt callback format ({ messageId, status })
        else if (body.messageId || body.wamid || body.id) {
            const messageId = body.messageId || body.wamid || body.id;
            const rawStatus = body.status || body.event;
            if (messageId && rawStatus) {
                statusUpdates.push({
                    provider: String(body.provider || 'SHIPMENT_WHATSAPP').toUpperCase(),
                    sourceWebhook: 'MICROSERVICE',
                    providerMessageId: String(messageId),
                    rawStatus: String(rawStatus),
                    eventTimestamp: body.timestamp || new Date(),
                    errorCode: body.errorCode || null,
                    errorMessage: body.error || body.errorMessage || null,
                    raw: body
                });
            }
        }

        // 3. Persist through monotonic receipt state machine (throws on DB error -> 500 for retry)
        for (const update of statusUpdates) {
            const result = await whatsappReceiptService.processReceiptEvent({
                provider: update.provider,
                providerMessageId: update.providerMessageId,
                confirmedSenderId: update.confirmedSenderId,
                rawStatus: update.rawStatus,
                eventTimestamp: update.eventTimestamp,
                errorCode: update.errorCode,
                errorMessage: update.errorMessage,
                sourceWebhook: update.sourceWebhook,
                rawPayload: update.raw
            });

            if (result.applied && Array.isArray(result.updatedLogs)) {
                for (const updatedLog of result.updatedLogs) {
                    supportEvents.broadcastUnreadUpdate?.({
                        logId: updatedLog.id,
                        trackingNumber: updatedLog.trackingNumber,
                        status: updatedLog.status,
                        receiptState: updatedLog.receiptState,
                        timestamp: updatedLog.timestamp
                    });

                    logger.info(
                        `[WhatsApp Status Webhook] Updated log ${updatedLog.id} (#${updatedLog.trackingNumber || 'N/A'}) -> ${updatedLog.receiptState}`
                    );
                }
            }
        }

        // 4. Forward redacted event to downstream systems only after successful verification & persistence
        const isForwarded = req.headers?.['x-forwarded-from'];
        const settings = getSystemSettings()?.whatsapp || {};
        const serviceUrl = String(settings.serviceUrl || 'https://msg.target-kw.com').replace(/\/+$/, '');

        if (body.object === 'whatsapp_business_account' || body.object === 'whatsapp_account') {
            const axios = require('axios');
            const displayPhones = new Set();
            for (const entry of (body.entry || [])) {
                for (const change of (entry.changes || [])) {
                    const dp = change?.value?.metadata?.display_phone_number;
                    const cleanDp = String(dp || '').replace(/\D/g, '');
                    if (cleanDp) displayPhones.add(cleanDp);
                }
            }
            if (isForwarded !== 'chatwoot') {
                const cwBaseUrl = String(process.env.CHATWOOT_BASE_URL || 'https://inbox.mawthook.io').replace(/\/+$/, '');
                const rawSignature = req.headers?.['x-hub-signature-256'] || '';
                const phonesToForward = displayPhones.size > 0 ? Array.from(displayPhones) : ['96596749435'];
                const redactedBody = redactOtpPayload(body);
                for (const cleanPhone of phonesToForward) {
                    if (isForwarded === 'cloudflare-whatsapp-router' && cleanPhone === '96569656563') continue;
                    const cwWebhookUrl = `${cwBaseUrl}/webhooks/whatsapp/+${cleanPhone}`;
                    axios.post(cwWebhookUrl, redactedBody, {
                        headers: {
                            'Content-Type': 'application/json',
                            ...(rawSignature ? { 'X-Hub-Signature-256': rawSignature } : {}),
                            'X-Forwarded-From': 'target-prod'
                        },
                        timeout: 5000
                    }).catch(err => logger.debug?.(`[WhatsApp Webhook Forward to Chatwoot failed] ${sanitizeErrorMessage(err)}`));
                }
            }
        }

        if (!isForwarded && serviceUrl) {
            const axios = require('axios');
            if (body.object === 'whatsapp_business_account' || body.object === 'whatsapp_account') {
                axios.post(`${serviceUrl}/api/webhook`, redactOtpPayload(body), {
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Forwarded-From': 'target-prod'
                    },
                    timeout: 5000
                }).catch(err => logger.debug?.(`[WhatsApp Webhook Forward to Microservice failed] ${sanitizeErrorMessage(err)}`));
            }

            for (const upd of statusUpdates) {
                const normalized = whatsappReceiptService.normalizeReceiptState(upd.rawStatus, upd.errorMessage);
                const syncStatus =
                    normalized === 'READ' ? 'read'
                        : normalized === 'DELIVERED' ? 'delivered'
                            : normalized === 'FAILED' ? 'failed'
                                : 'sent';
                axios.post(`${serviceUrl}/api/webhook/sync-receipt`, {
                    wamid: upd.providerMessageId,
                    status: syncStatus,
                    timestamp: upd.eventTimestamp ? new Date(upd.eventTimestamp).getTime() : Date.now(),
                    error: upd.errorMessage ? sanitizeErrorMessage(upd.errorMessage) : null
                }, {
                    headers: { 'Content-Type': 'application/json', 'X-Forwarded-From': 'target-prod' },
                    timeout: 4000
                }).catch(() => {});
            }
        }

        return res.status(200).json({ ok: true, status: 'EVENT_RECEIVED', processed: statusUpdates.length });
    } catch (err) {
        logger.error(`[WhatsApp Webhook Error] ${sanitizeErrorMessage(err)}`);
        return res.status(500).json({ ok: false, error: 'Failed to process webhook receipt' });
    }
}

module.exports = {
    verifyWebhook,
    handleWebhookEvent,
    verifyMetaHubSignature
};
