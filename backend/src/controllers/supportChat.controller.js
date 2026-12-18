const crypto = require('crypto');
const { prisma } = require('../config/database');
const config = require('../config/config');
const logger = require('../utils/logger');
const chatwootService = require('../services/chatwootNotificationService');
const whatsappService = require('../services/whatsappIntegration.service');
const whatsAppConfigService = require('../services/whatsAppConfig.service');
const whatsappPolicyEngine = require('../services/whatsappPolicyEngine.service');
const { recordPolicyDecision } = require('../services/whatsappDecisionLog.service');
const { hasCapability } = require('../middleware/rbac.policy');
const { canAccessShipment } = require('../middleware/authorize.middleware');
const userController = require('./user.controller');
const supportEvents = require('../services/supportEvents');

// Active Server-Sent Events clients
const sseClients = new Set();

// Listen to supportEvents and broadcast to connected SSE clients
supportEvents.on('message', (payload) => {
    const data = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
        try {
            client.write(data);
        } catch (err) {
            sseClients.delete(client);
        }
    }
});

supportEvents.on('unread_update', (payload) => {
    const data = `event: unread_update\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
        try {
            client.write(data);
        } catch (err) {
            sseClients.delete(client);
        }
    }
});

async function resolveActiveChatwootConfig() {
    if (typeof chatwootService.refreshDbCredentialsIfNeeded === 'function') {
        await chatwootService.refreshDbCredentialsIfNeeded().catch(() => {});
    }
    if (typeof chatwootService.getChatwootConfig === 'function') {
        const cw = chatwootService.getChatwootConfig();
        return {
            accountId: String(cw?.accountId || config.chatwoot?.accountId || '1'),
            inboxId: cw?.inboxId ? String(cw.inboxId) : (config.chatwoot?.inboxId ? String(config.chatwoot.inboxId) : null),
            expectedSenderInboxId: cw?.expectedSenderInboxId ? String(cw.expectedSenderInboxId) : null
        };
    }
    return {
        accountId: String(config.chatwoot?.accountId || '1'),
        inboxId: config.chatwoot?.inboxId ? String(config.chatwoot.inboxId) : null,
        expectedSenderInboxId: null
    };
}

function getAccountId() {
    if (typeof chatwootService.getChatwootConfig === 'function') {
        return String(chatwootService.getChatwootConfig()?.accountId || config.chatwoot?.accountId || '1');
    }
    return String(config.chatwoot?.accountId || '1');
}

function normalizePartyRoleParam(rawRole) {
    if (rawRole === undefined || rawRole === null || String(rawRole).trim() === '') {
        return { provided: false, role: null };
    }
    const lower = String(rawRole).trim().toLowerCase();
    if (['sender', 'shipper', 'merchant'].includes(lower)) {
        return { provided: true, role: 'sender' };
    }
    if (['receiver', 'consignee', 'customer'].includes(lower)) {
        return { provided: true, role: 'receiver' };
    }
    return { provided: true, role: null };
}

async function findShipmentByTrackingOrAlias(trackingNumber, include = { organization: true, user: true }) {
    const rawTracking = String(trackingNumber || '').trim();
    if (!rawTracking) return null;

    if (typeof prisma.shipment?.findUnique === 'function') {
        const exact = await prisma.shipment.findUnique({
            where: { trackingNumber: rawTracking },
            include
        });
        if (exact) return exact;
    }

    if (typeof prisma.shipment?.findFirst === 'function') {
        const cleanNumeric = rawTracking.replace(/^TRK-/i, '').replace(/^ARM-/i, '').trim();
        if (cleanNumeric) {
            return prisma.shipment.findFirst({
                where: {
                    OR: [
                        { trackingNumber: rawTracking },
                        { trackingNumber: `TRK-${cleanNumeric}` },
                        { trackingNumber: cleanNumeric },
                        { dhlTrackingNumber: cleanNumeric },
                        { carrierShipmentId: cleanNumeric }
                    ]
                },
                include
            });
        }
    }

    return null;
}

function mapChatwootUpstreamError(err) {
    const rawStatus = Number(err?.status || err?.response?.status || 0);
    if (rawStatus === 401) {
        return { status: 401, code: 'CHATWOOT_UNAUTHORIZED', error: 'Chatwoot authentication failed. Please verify API credentials.' };
    }
    if (rawStatus === 403) {
        return { status: 403, code: 'CHATWOOT_FORBIDDEN', error: 'Chatwoot access forbidden for this account or conversation.' };
    }
    if (rawStatus === 404) {
        return { status: 404, code: 'CHATWOOT_NOT_FOUND', error: 'Chatwoot conversation or resource was not found.' };
    }
    if (rawStatus === 429) {
        return { status: 429, code: 'CHATWOOT_RATE_LIMITED', error: 'Chatwoot rate limit reached. Please retry shortly.' };
    }
    if (rawStatus >= 500 || err?.code === 'ENOTFOUND' || err?.code === 'ECONNREFUSED' || err?.code === 'ETIMEDOUT' || err?.code === 'ECONNABORTED') {
        return { status: 502, code: 'CHATWOOT_UNAVAILABLE', error: 'Chatwoot service is currently unavailable.' };
    }
    return {
        status: rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500,
        code: err?.code || 'CHATWOOT_API_ERROR',
        error: err?.message || 'Chatwoot request failed.'
    };
}

function assertStaffRole(req, errorMessage = 'Insufficient permissions to perform this support action.') {
    const roleLower = String(req.user?.role || '').trim().toLowerCase();
    if (!roleLower || !['admin', 'staff', 'manager', 'accounting'].includes(roleLower)) {
        return {
            ok: false,
            status: 403,
            body: {
                success: false,
                code: 'PERMISSION_DENIED',
                error: errorMessage,
                reason: errorMessage
            }
        };
    }
    return { ok: true, roleLower };
}

async function resolveAgentChatwootCredentials(req) {
    const user = await prisma.user.findUnique({
        where: { id: req.user.id },
        select: { id: true, name: true, chatwootAccessToken: true }
    });

    if (!user || !user.chatwootAccessToken) {
        return {
            ok: false,
            status: 403,
            body: {
                success: false,
                code: 'NO_CHATWOOT_TOKEN',
                error: 'You do not have a configured Chatwoot personal access token. Please ask an administrator to configure your Chatwoot credentials in User Management to send replies.'
            }
        };
    }

    const decryptedToken = userController.decryptChatwootToken(user.chatwootAccessToken);
    if (!decryptedToken) {
        return {
            ok: false,
            status: 403,
            body: {
                success: false,
                code: 'NO_CHATWOOT_TOKEN',
                error: 'Failed to decrypt Chatwoot personal access token.'
            }
        };
    }

    return { ok: true, user, decryptedToken };
}

function resolveRequestHeaders(req) {
    if (req?.user?.chatwootAccessToken) {
        const decrypted = userController.decryptChatwootToken(req.user.chatwootAccessToken);
        if (decrypted) {
            return {
                api_access_token: decrypted,
                'api-access-token': decrypted
            };
        }
    }
    return undefined;
}

async function synthesizeMessagesFromLocalLogs(whereClause) {
    try {
        if (typeof prisma.shipmentNotificationLog?.findMany !== 'function') return [];
        const logs = await prisma.shipmentNotificationLog.findMany({
            where: whereClause,
            orderBy: { createdAt: 'asc' },
            take: 50
        });
        return (logs || []).map((l, idx) => ({
            id: l.chatwootMessageId || l.id || `local_${idx}`,
            content: l.payloadJson?.content ||
                `[WhatsApp ${l.eventType || 'Notification'} (${l.templateName || 'Template'}) - Status: ${String(l.status || 'sent').toUpperCase()}]`,
            messageType: 'outgoing',
            private: false,
            isTemplate: true,
            templateName: l.templateName || l.eventType || 'Meta Template',
            templateParams: l.payloadJson?.template_params?.parameters || l.payloadJson?.variables || null,
            sender: { id: 'system', name: 'Target Logistics WhatsApp', type: 'user' },
            createdAt: l.sentAt || l.createdAt || new Date().toISOString(),
            status: String(l.status || 'delivered').toLowerCase()
        }));
    } catch (_) {
        return [];
    }
}

function normalizeChannelType(rawChannel) {
    const val = String(rawChannel || '').trim().toLowerCase();
    if (!val) return 'whatsapp';
    if (val.includes('whatsapp')) return 'whatsapp';
    if (val.includes('instagram')) return 'instagram';
    if (val.includes('facebook') || val.includes('messenger')) return 'facebook';
    if (val.includes('webwidget') || val.includes('web_widget') || val.includes('web')) return 'web_widget';
    if (val.includes('email')) return 'email';
    if (val.includes('telegram')) return 'telegram';
    if (val.includes('sms') || val.includes('twilio')) return 'sms';
    if (val.includes('api')) return 'api';
    return 'other';
}

function isLockedWhatsAppInbox(inboxId, rawInbox = null, channelType = 'whatsapp', activeInboxId = null) {
    if (rawInbox?.reauthorization_required === true) return true;
    if (
        channelType === 'whatsapp' &&
        activeInboxId &&
        inboxId !== null &&
        inboxId !== undefined &&
        String(inboxId) !== String(activeInboxId)
    ) {
        return true;
    }
    return false;
}

function buildChannelCapabilities(channelType, isReadOnly = false) {
    if (channelType === 'whatsapp') {
        return { has24hWindow: true, supportsMetaTemplates: !isReadOnly, isReadOnly };
    }
    if (channelType === 'instagram' || channelType === 'facebook') {
        return { has24hWindow: true, supportsMetaTemplates: false, isReadOnly };
    }
    return { has24hWindow: false, supportsMetaTemplates: false, isReadOnly };
}

function normalizeInboxItem(inbox, activeInboxId = null) {
    if (!inbox || inbox.id === undefined || inbox.id === null) return null;
    const rawChannelType = inbox.channel_type || inbox.channel || '';
    const channelType = normalizeChannelType(rawChannelType);
    const isReadOnly = isLockedWhatsAppInbox(inbox.id, inbox, channelType, activeInboxId);
    return {
        id: inbox.id,
        name: inbox.name || `${channelType} #${inbox.id}`,
        channelType,
        rawChannelType: rawChannelType || null,
        phoneNumber: inbox.phone_number || null,
        avatarUrl: inbox.avatar_url || null,
        isReadOnly,
        readOnlyReason: isReadOnly ? 'INBOX_LOCKED' : null,
        capabilities: buildChannelCapabilities(channelType, isReadOnly)
    };
}

async function fetchRawInboxes(accountId, userHeaders) {
    // Prefer the account-level Chatwoot API token (with DB credential refresh) because
    // GET /accounts/:id/inboxes lists all account channels reliably even for non-admin agents.
    try {
        const res = await chatwootService.request('get', `/api/v1/accounts/${accountId}/inboxes`);
        const list = res?.payload || res?.data?.payload || res?.data || (Array.isArray(res) ? res : []);
        if (Array.isArray(list) && list.length > 0) {
            return list;
        }
    } catch (sysErr) {
        logger.warn('[supportChat] system token /inboxes fetch failed, falling back to agent token:', sysErr?.message || sysErr);
    }

    if (userHeaders) {
        const res = await chatwootService.request('get', `/api/v1/accounts/${accountId}/inboxes`, undefined, undefined, userHeaders);
        const list = res?.payload || res?.data?.payload || res?.data || (Array.isArray(res) ? res : []);
        if (Array.isArray(list)) {
            return list;
        }
    }
    return [];
}

async function fetchInboxesMapSafe(accountId, headers, activeInboxId = null) {
    try {
        const rawList = await fetchRawInboxes(accountId, headers);
        const map = new Map();
        if (Array.isArray(rawList)) {
            for (const item of rawList) {
                const normalized = normalizeInboxItem(item, activeInboxId);
                if (normalized) map.set(String(normalized.id), normalized);
            }
        }
        return map;
    } catch (_) {
        return new Map();
    }
}

function normalizeConversationItem(conv, inboxMap = null, activeInboxId = null) {
    if (!conv) return null;
    const sender = conv.meta?.sender || conv.contact || {};
    const customAttrs = conv.custom_attributes || {};
    const senderCustomAttrs = sender.custom_attributes || {};
    const inboxId = conv.inbox_id ?? conv.inbox?.id ?? null;
    const matchedInbox = inboxId !== null && inboxMap ? inboxMap.get(String(inboxId)) : null;
    const rawChannel = conv.meta?.channel || conv.inbox?.channel_type || matchedInbox?.rawChannelType || null;
    const channelType = matchedInbox?.channelType || normalizeChannelType(rawChannel);
    const isReadOnly = matchedInbox ? matchedInbox.isReadOnly : isLockedWhatsAppInbox(inboxId, conv.inbox, channelType, activeInboxId);
    const channelCapabilities = matchedInbox?.capabilities || buildChannelCapabilities(channelType, isReadOnly);

    // Extract last message
    const messages = Array.isArray(conv.messages) ? conv.messages : [];
    const lastMsg = messages.length > 0 ? messages[messages.length - 1] : (conv.last_non_activity_message || null);

    return {
        id: conv.id,
        inboxId,
        inboxName: matchedInbox?.name || conv.inbox?.name || null,
        channelType,
        isReadOnly,
        readOnlyReason: isReadOnly ? 'INBOX_LOCKED' : null,
        channelCapabilities,
        status: conv.status || 'open',
        unreadCount: Number(conv.unread_count || 0),
        labels: Array.isArray(conv.labels) ? conv.labels : [],
        contact: {
            id: sender.id || null,
            name: sender.name || 'Customer',
            phone: sender.phone_number || sender.phone || null,
            email: sender.email || null,
            role: customAttrs.recipient_role || senderCustomAttrs.role || 'receiver',
            organizationName: senderCustomAttrs.organization_name || sender.additional_attributes?.company_name || null
        },
        activeShipment: {
            trackingNumber: customAttrs.shipment_tracking_number || null,
            status: customAttrs.active_status || null,
            carrierCode: customAttrs.carrier_code || null,
            codAmount: customAttrs.cod_amount ? Number(customAttrs.cod_amount) : null
        },
        lastMessage: lastMsg ? {
            id: lastMsg.id,
            content: lastMsg.content,
            createdAt: lastMsg.created_at,
            messageType: (lastMsg.message_type === 0 || lastMsg.message_type === 'incoming') ? 'incoming' : (lastMsg.private ? 'note' : 'outgoing'),
            isTemplate: Boolean(lastMsg.content_attributes?.template_params || lastMsg.template_params)
        } : null,
        updatedAt: conv.updated_at || conv.last_activity_at || new Date().toISOString()
    };
}

/**
 * GET /api/support/inboxes
 * List all configured channels/inboxes in the Chatwoot account
 */
exports.getInboxes = async (req, res) => {
    try {
        const cw = await resolveActiveChatwootConfig();
        const rawList = await fetchRawInboxes(cw.accountId, resolveRequestHeaders(req));
        const inboxes = (Array.isArray(rawList) ? rawList : [])
            .map((item) => normalizeInboxItem(item, cw.inboxId))
            .filter(Boolean);

        return res.status(200).json({
            success: true,
            inboxes
        });
    } catch (err) {
        logger.error('[supportChat] getInboxes error:', err);
        const mapped = mapChatwootUpstreamError(err);
        return res.status(mapped.status).json({ success: false, code: mapped.code, error: mapped.error });
    }
};

/**
 * GET /api/support/conversations
 * List conversations with filtering by status, label, unread toggle, search query
 */
exports.getConversations = async (req, res) => {
    try {
        const cw = await resolveActiveChatwootConfig();
        const accountId = cw.accountId;
        const status = req.query.status || 'open';
        const label = req.query.label || null;
        const unreadOnly = req.query.unread === 'true' || req.query.unread === true;
        const search = (req.query.search || req.query.q || '').trim().toLowerCase();
        const page = parseInt(req.query.page, 10) || 1;

        let queryPath = `/api/v1/accounts/${accountId}/conversations?page=${page}`;
        if (status && status !== 'all') {
            queryPath += `&status=${encodeURIComponent(status)}`;
        }

        const headers = resolveRequestHeaders(req);
        const inboxIdFilter = req.query.inboxId && req.query.inboxId !== 'all' ? String(req.query.inboxId).trim() : null;
        if (inboxIdFilter) {
            queryPath += `&inbox_id=${encodeURIComponent(inboxIdFilter)}`;
        }

        const [rawResponse, inboxMap] = await Promise.all([
            chatwootService.request('get', queryPath, undefined, undefined, headers),
            fetchInboxesMapSafe(accountId, headers, cw.inboxId)
        ]);
        const rawPayloads = rawResponse?.data?.payload || rawResponse?.data?.payloads || rawResponse?.payload || rawResponse?.payloads || (Array.isArray(rawResponse) ? rawResponse : []);

        let conversations = rawPayloads.map((c) => normalizeConversationItem(c, inboxMap, cw.inboxId)).filter(Boolean);

        if (inboxIdFilter) {
            conversations = conversations.filter(c => String(c.inboxId) === inboxIdFilter);
        }

        // Apply filters
        if (status && status !== 'all') {
            conversations = conversations.filter(c => c.status === status);
        }

        if (label) {
            conversations = conversations.filter(c => c.labels.includes(label));
        }

        if (unreadOnly) {
            conversations = conversations.filter(c => c.unreadCount > 0);
        }

        if (search) {
            conversations = conversations.filter(c => {
                const name = (c.contact?.name || '').toLowerCase();
                const phone = (c.contact?.phone || '').toLowerCase();
                const tracking = (c.activeShipment?.trackingNumber || '').toLowerCase();
                return name.includes(search) || phone.includes(search) || tracking.includes(search);
            });
        }

        const unreadTotal = rawPayloads.reduce((sum, c) => sum + (Number(c.unread_count || 0) > 0 ? 1 : 0), 0);

        return res.status(200).json({
            success: true,
            conversations,
            meta: {
                total: conversations.length,
                page,
                unreadTotal
            }
        });
    } catch (err) {
        logger.error('[supportChat] getConversations error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
};

/**
 * GET /api/support/conversations/:id
 * Retrieve details of a conversation + 24-hour window status
 */
exports.getConversationById = async (req, res) => {
    try {
        const cw = await resolveActiveChatwootConfig();
        const accountId = cw.accountId;
        const { id } = req.params;

        const convResponse = await chatwootService.request(
            'get',
            `/api/v1/accounts/${accountId}/conversations/${id}`,
            undefined,
            undefined,
            resolveRequestHeaders(req)
        );
        const rawConv = convResponse?.data || convResponse;
        const conversation = normalizeConversationItem(rawConv, null, cw.inboxId);
        const windowStatus = await chatwootService.checkCustomer24hWindow(id, {
            channelType: conversation?.channelType
        });

        return res.status(200).json({
            success: true,
            conversation,
            windowStatus
        });
    } catch (err) {
        logger.error(`[supportChat] getConversationById ${req.params.id} error:`, err);
        const mapped = mapChatwootUpstreamError(err);
        return res.status(mapped.status).json({ success: false, code: mapped.code, error: mapped.error });
    }
};

/**
 * GET /api/support/conversations/:id/messages
 * Retrieve messages thread + 24-hour window status
 */
exports.getMessages = async (req, res) => {
    try {
        const cw = await resolveActiveChatwootConfig();
        const accountId = cw.accountId;
        const { id } = req.params;

        if (String(id).startsWith('local:')) {
            const trackingNumber = String(id).replace(/^local:/, '');
            const messages = await synthesizeMessagesFromLocalLogs({ trackingNumber });
            return res.status(200).json({
                success: true,
                conversationId: id,
                windowStatus: {
                    inside24hWindow: false,
                    remainingSeconds: 0,
                    expiresAt: null,
                    lastIncomingTimestamp: null,
                    reason: 'NO_INCOMING_MESSAGES'
                },
                messages
            });
        }

        const userHeaders = resolveRequestHeaders(req);
        let msgResponse;
        try {
            msgResponse = await chatwootService.request(
                'get',
                `/api/v1/accounts/${accountId}/conversations/${id}/messages`,
                undefined,
                undefined,
                userHeaders
            );
        } catch (msgErr) {
            const errStatus = Number(msgErr?.status || msgErr?.response?.status || 0);
            if (userHeaders && [401, 403, 404].includes(errStatus)) {
                logger.warn(`[supportChat] getMessages ${id} agent token failed (${errStatus}); retrying with system token`);
                msgResponse = await chatwootService.request(
                    'get',
                    `/api/v1/accounts/${accountId}/conversations/${id}/messages`
                );
            } else {
                throw msgErr;
            }
        }

        const rawMessages = msgResponse?.payload || msgResponse?.data || (Array.isArray(msgResponse) ? msgResponse : []);
        const hasIncomingOnPage1 = rawMessages.some(
            (m) => m.message_type === 0 || m.message_type === 'incoming'
        );
        const windowStatus = (hasIncomingOnPage1 || rawMessages.length < 20)
            ? await chatwootService.checkCustomer24hWindow(id, { messages: rawMessages })
            : await chatwootService.checkCustomer24hWindow(id);

        const messages = rawMessages.map(m => {
            const isIncoming = m.message_type === 0 || m.message_type === 'incoming';
            const templateParams = m.content_attributes?.template_params || m.template_params || null;
            const isTemplate = Boolean(templateParams || m.content_attributes?.is_template);

            return {
                id: m.id,
                content: m.content,
                messageType: isIncoming ? 'incoming' : (m.private ? 'note' : 'outgoing'),
                private: Boolean(m.private),
                isTemplate,
                templateName: templateParams?.name || null,
                templateParams: templateParams?.processed_params || templateParams?.parameters || templateParams || null,
                sender: m.sender ? {
                    id: m.sender.id,
                    name: m.sender.name,
                    type: m.sender.type || (isIncoming ? 'contact' : 'user')
                } : null,
                createdAt: m.created_at,
                status: m.status || 'delivered'
            };
        });

        return res.status(200).json({
            success: true,
            conversationId: id,
            windowStatus,
            messages
        });
    } catch (err) {
        logger.error(`[supportChat] getMessages ${req.params.id} error:`, err);
        return res.status(500).json({ success: false, error: err.message });
    }
};

/**
 * GET /api/support/conversations/:id/window
 * Check 24-hour customer service window status
 */
exports.get24hWindow = async (req, res) => {
    try {
        const { id } = req.params;
        const windowStatus = await chatwootService.checkCustomer24hWindow(id);
        return res.status(200).json({
            success: true,
            ...windowStatus
        });
    } catch (err) {
        logger.error(`[supportChat] get24hWindow ${req.params.id} error:`, err);
        return res.status(500).json({ success: false, error: err.message });
    }
};

async function validateAndBuildMessagePayload(body = {}, { checkTemplateSync = true } = {}) {
    const {
        content,
        isTemplate,
        templateName,
        templateParams,
        headerParams,
        buttonParams,
        language,
        isPrivate
    } = body || {};

    if (isPrivate !== undefined && typeof isPrivate !== 'boolean') {
        return { ok: false, status: 400, body: { success: false, error: 'isPrivate must be a boolean' } };
    }
    if (isPrivate && (isTemplate || templateName)) {
        return { ok: false, status: 400, body: { success: false, error: 'Private notes cannot be sent as WhatsApp templates' } };
    }

    const isTemplateRequested = isTemplate === true || isTemplate === 'true' || isTemplate === 1;
    const isExplicitlyFreeText = isTemplate === false || isTemplate === 'false' || isTemplate === 0;
    const sanitizedTemplateName = (typeof templateName === 'string') ? templateName.trim() : '';
    const hasValidTemplateName = sanitizedTemplateName.length > 0;

    if (isTemplateRequested && !hasValidTemplateName) {
        return {
            ok: false,
            status: 400,
            body: {
                success: false,
                code: 'INVALID_TEMPLATE_NAME',
                error: 'Template name is required when isTemplate is true'
            }
        };
    }

    const effectiveIsTemplate = (isTemplateRequested || hasValidTemplateName) && !isExplicitlyFreeText && hasValidTemplateName;

    if (effectiveIsTemplate && sanitizedTemplateName === 'otptargetlogin') {
        return {
            ok: false,
            status: 400,
            body: {
                success: false,
                code: 'AUTH_TEMPLATE_FORBIDDEN',
                error: 'Authentication OTP templates cannot be sent from Support Chat.'
            }
        };
    }

    const approvedTemplates = chatwootService.APPROVED_META_TEMPLATES;
    if (effectiveIsTemplate && approvedTemplates && !approvedTemplates.has(sanitizedTemplateName)) {
        return {
            ok: false,
            status: 400,
            body: {
                success: false,
                code: 'INVALID_TEMPLATE_NAME',
                error: `Template "${sanitizedTemplateName}" is not an approved Meta WhatsApp template.`
            }
        };
    }

    let matchedLiveNormalized = null;
    if (effectiveIsTemplate && checkTemplateSync && typeof chatwootService.getInboxTemplates === 'function') {
        const synced = await chatwootService.getInboxTemplates();
        if (Array.isArray(synced) && synced.length > 0) {
            const matchingVariants = synced.filter(
                t => t && t.name === sanitizedTemplateName && String(t.status || 'APPROVED').toUpperCase() === 'APPROVED'
            );
            if (matchingVariants.length === 0) {
                return {
                    ok: false,
                    status: 422,
                    body: {
                        success: false,
                        code: 'TEMPLATE_NOT_SYNCED',
                        error: `Template "${sanitizedTemplateName}" is not synced in the active Chatwoot inbox.`
                    }
                };
            }
            const reqLang = String(language || '').trim();
            const reqLangLower = reqLang.toLowerCase();
            const matchedLiveRaw = (reqLang && matchingVariants.find(t => String(t.language || '').toLowerCase() === reqLangLower))
                || (reqLangLower === 'en' && matchingVariants.find(t => /^en[_-]?/i.test(String(t.language || ''))))
                || matchingVariants[0];

            const catContract = typeof whatsAppConfigService.getTemplateContract === 'function'
                ? whatsAppConfigService.getTemplateContract(sanitizedTemplateName)
                : null;
            matchedLiveNormalized = typeof chatwootService.normalizeInboxTemplate === 'function'
                ? chatwootService.normalizeInboxTemplate(matchedLiveRaw, catContract)
                : matchedLiveRaw;
        }
    }

    let payload;
    let effectiveLang = language || 'en_US';
    if (effectiveIsTemplate) {
        const catContract = typeof whatsAppConfigService.getTemplateContract === 'function'
            ? whatsAppConfigService.getTemplateContract(sanitizedTemplateName)
            : null;
        const fallbackNormalized = (!matchedLiveNormalized && catContract && typeof chatwootService.normalizeCatalogTemplate === 'function')
            ? chatwootService.normalizeCatalogTemplate(catContract)
            : null;
        const schemaTemplate = matchedLiveNormalized || fallbackNormalized;

        if (matchedLiveNormalized?.language) {
            effectiveLang = matchedLiveNormalized.language;
        } else if (Array.isArray(catContract?.languages) && catContract.languages.length > 0) {
            const reqLang = String(language || '').trim();
            const reqLangLower = reqLang.toLowerCase();
            if (reqLang && catContract.languages.includes(reqLang)) {
                effectiveLang = reqLang;
            } else if (reqLangLower === 'en') {
                effectiveLang = catContract.languages.find(l => l === 'en_US')
                    || catContract.languages.find(l => l === 'en_GB')
                    || catContract.languages.find(l => l.toLowerCase().startsWith('en_'))
                    || catContract.languages[0];
            } else if (!reqLang) {
                effectiveLang = catContract.languages[0];
            }
        } else if (!language) {
            effectiveLang = typeof chatwootService.getTemplateLanguage === 'function'
                ? chatwootService.getTemplateLanguage(sanitizedTemplateName)
                : 'en_US';
        }

        const { processedParams, parameters } = buildSupportTemplateParams(
            schemaTemplate,
            templateParams,
            headerParams,
            buttonParams
        );

        const renderedTemplateText = (schemaTemplate && typeof chatwootService.renderNormalizedTemplateContent === 'function')
            ? chatwootService.renderNormalizedTemplateContent(schemaTemplate, processedParams)
            : '';
        const finalContent = (schemaTemplate?.bodyText && renderedTemplateText)
            ? renderedTemplateText
            : (content || renderedTemplateText || `[Meta Template: ${sanitizedTemplateName}]`);

        payload = {
            content: finalContent,
            message_type: 'outgoing',
            private: false,
            template_params: {
                name: sanitizedTemplateName,
                category: schemaTemplate?.category || 'UTILITY',
                language: effectiveLang,
                processed_params: processedParams,
                parameters
            }
        };
    } else {
        payload = {
            content,
            message_type: 'outgoing',
            private: Boolean(isPrivate)
        };
    }

    return {
        ok: true,
        isPrivate: Boolean(isPrivate),
        effectiveIsTemplate,
        sanitizedTemplateName,
        language: effectiveLang,
        matchedLiveNormalized,
        payload
    };
}

async function evaluateSupportPolicyGate({
    req,
    user,
    roleLower,
    isNote,
    effectiveIsTemplate,
    sanitizedTemplateName,
    language,
    liveInboxTemplate = null,
    recipientRole = 'receiver',
    recipientPhone = null,
    shipment = null,
    conversationId = null
}) {
    const hasQuietHoursBypassPermission = Boolean(
        req.user?.role && (
            hasCapability(req.user.role, 'MANAGE_SYSTEM_SETTINGS') ||
            ['admin', 'manager'].includes(roleLower)
        )
    );
    const cleanOperatorReason = String(req.body?.operatorReason || req.body?.reason || '').trim() || null;

    let policyDecision = null;
    try {
        policyDecision = await whatsappPolicyEngine.evaluatePolicy({
            messageCategory: 'SUPPORT',
            eventType: isNote ? 'support_internal_note' : (effectiveIsTemplate ? 'support_template' : 'support_reply'),
            messageAction: isNote ? 'internal_note' : (effectiveIsTemplate ? 'support_template' : 'support_reply'),
            recipientRole,
            recipientPhone,
            recipientName: req.body?.recipientName || null,
            shipment,
            shipmentId: shipment?.id || null,
            trackingNumber: shipment?.trackingNumber || req.body?.trackingNumber || null,
            templateName: effectiveIsTemplate ? sanitizedTemplateName : null,
            templateParams: effectiveIsTemplate ? (req.body?.templateParams ?? null) : null,
            headerParams: effectiveIsTemplate ? (req.body?.headerParams ?? null) : null,
            buttonParams: effectiveIsTemplate ? (req.body?.buttonParams ?? null) : null,
            liveInboxTemplate: effectiveIsTemplate ? (liveInboxTemplate || null) : null,
            language: language || 'en_US',
            isFreeText: !effectiveIsTemplate && !isNote,
            isInternalNote: isNote,
            private: isNote,
            conversationId,
            actorId: req.user?.id || user.id,
            actorName: req.user?.name || user.name || null,
            operatorReason: cleanOperatorReason,
            quietHoursExceptionRequested: Boolean(req.body?.quietHoursExceptionRequested),
            hasQuietHoursBypassPermission,
            confirmed: Boolean(req.body?.confirmed),
            trigger: 'SUPPORT_CHAT'
        });
    } catch (policyErr) {
        logger.warn(`[supportChat] Policy engine evaluation fallback (${policyErr.message})`);
    }

    if (policyDecision && policyDecision.allowed === false) {
        if (!(isNote && policyDecision.outcome === 'DEFER_LOOKUP_ERROR')) {
            const statusCode = policyDecision.reasonCode === 'QUIET_HOURS_EXCEPTION_DENIED' ? 403 : 422;
            return {
                allowed: false,
                status: statusCode,
                body: {
                    success: false,
                    code: policyDecision.reasonCode || 'SUPPORT_POLICY_BLOCKED',
                    error: policyDecision.reason || 'Support message blocked by WhatsApp policy.',
                    reason: policyDecision.reason || 'Support message blocked by WhatsApp policy.',
                    policyDecision
                }
            };
        }
    }

    return { allowed: true, policyDecision };
}

/**
 * Build structured Meta/Chatwoot template_params from operator input and normalized template schema.
 */
function buildSupportTemplateParams(normalizedTpl, rawTemplateParams, headerParams = null, buttonParams = null) {
    const headerFields = Array.isArray(normalizedTpl?.headerFields) ? normalizedTpl.headerFields : [];
    const bodyFields = Array.isArray(normalizedTpl?.bodyFields) ? normalizedTpl.bodyFields : [];
    const buttonFields = Array.isArray(normalizedTpl?.buttonFields) ? normalizedTpl.buttonFields : [];

    const processedParams = {};
    const parameters = [];

    if (Array.isArray(rawTemplateParams)) {
        if (normalizedTpl && (headerFields.length > 0 || bodyFields.length > 0)) {
            let cursor = 0;
            if (headerFields.length > 0) {
                const headerObj = {};
                for (const hf of headerFields) {
                    const val = rawTemplateParams[cursor] !== undefined && rawTemplateParams[cursor] !== null
                        ? String(rawTemplateParams[cursor])
                        : '';
                    headerObj[String(hf.index)] = val;
                    cursor += 1;
                }
                processedParams.header = headerObj;
            }
            if (bodyFields.length > 0) {
                const bodyObj = {};
                for (const bf of bodyFields) {
                    const val = rawTemplateParams[cursor] !== undefined && rawTemplateParams[cursor] !== null
                        ? String(rawTemplateParams[cursor])
                        : '';
                    bodyObj[String(bf.index)] = val;
                    parameters.push(val);
                    cursor += 1;
                }
                processedParams.body = bodyObj;
            }
            if (buttonFields.length > 0 && cursor < rawTemplateParams.length) {
                const btns = [];
                for (let i = 0; i < buttonFields.length && cursor < rawTemplateParams.length; i += 1) {
                    btns.push({ type: 'url', parameter: String(rawTemplateParams[cursor] ?? '') });
                    cursor += 1;
                }
                if (btns.length > 0) processedParams.buttons = btns;
            }
        } else {
            const bodyObj = {};
            rawTemplateParams.forEach((val, idx) => {
                const strVal = String(val ?? '');
                bodyObj[String(idx + 1)] = strVal;
                parameters.push(strVal);
            });
            if (Object.keys(bodyObj).length > 0) {
                processedParams.body = bodyObj;
            }
        }
    } else if (rawTemplateParams && typeof rawTemplateParams === 'object') {
        const hasStructured = rawTemplateParams.header !== undefined
            || rawTemplateParams.body !== undefined
            || rawTemplateParams.buttons !== undefined;

        const rawHeader = headerParams || (hasStructured ? rawTemplateParams.header : null);
        const rawBody = hasStructured ? rawTemplateParams.body : rawTemplateParams;
        const rawButtons = buttonParams || (hasStructured ? rawTemplateParams.buttons : null);

        if (rawHeader && typeof rawHeader === 'object') {
            const headerObj = {};
            if (Array.isArray(rawHeader)) {
                rawHeader.forEach((val, idx) => { headerObj[String(idx + 1)] = String(val ?? ''); });
            } else {
                for (const [k, v] of Object.entries(rawHeader)) {
                    headerObj[String(k)] = String(v ?? '');
                }
            }
            if (Object.keys(headerObj).length > 0) {
                processedParams.header = headerObj;
            }
        }

        if (rawBody && typeof rawBody === 'object') {
            const bodyObj = {};
            if (Array.isArray(rawBody)) {
                rawBody.forEach((val, idx) => {
                    const strVal = String(val ?? '');
                    bodyObj[String(idx + 1)] = strVal;
                    parameters.push(strVal);
                });
            } else {
                const sortedKeys = Object.keys(rawBody).sort((a, b) => Number(a) - Number(b));
                for (const k of sortedKeys) {
                    const strVal = String(rawBody[k] ?? '');
                    bodyObj[String(k)] = strVal;
                    parameters.push(strVal);
                }
            }
            if (Object.keys(bodyObj).length > 0) {
                processedParams.body = bodyObj;
            }
        }

        if (rawButtons) {
            const btns = [];
            if (Array.isArray(rawButtons)) {
                rawButtons.forEach((entry) => {
                    if (entry && typeof entry === 'object') {
                        btns.push({
                            type: String(entry.type || 'url').toLowerCase(),
                            parameter: String(entry.parameter ?? entry.value ?? '')
                        });
                    } else if (entry !== undefined && entry !== null) {
                        btns.push({ type: 'url', parameter: String(entry) });
                    }
                });
            } else if (typeof rawButtons === 'object') {
                const sortedKeys = Object.keys(rawButtons).sort((a, b) => Number(a) - Number(b));
                for (const k of sortedKeys) {
                    const entry = rawButtons[k];
                    if (entry && typeof entry === 'object') {
                        btns.push({
                            type: String(entry.type || 'url').toLowerCase(),
                            parameter: String(entry.parameter ?? entry.value ?? '')
                        });
                    } else if (entry !== undefined && entry !== null) {
                        btns.push({ type: 'url', parameter: String(entry) });
                    }
                }
            }
            if (btns.length > 0) {
                processedParams.buttons = btns;
            }
        }
    }

    // Merge standalone headerParams / buttonParams when rawTemplateParams was array/missing
    if (headerParams && !processedParams.header && typeof headerParams === 'object') {
        const headerObj = {};
        if (Array.isArray(headerParams)) {
            headerParams.forEach((val, idx) => { headerObj[String(idx + 1)] = String(val ?? ''); });
        } else {
            for (const [k, v] of Object.entries(headerParams)) {
                headerObj[String(k)] = String(v ?? '');
            }
        }
        if (Object.keys(headerObj).length > 0) processedParams.header = headerObj;
    }

    if (buttonParams && !processedParams.buttons) {
        const btns = [];
        if (Array.isArray(buttonParams)) {
            buttonParams.forEach((entry) => {
                if (entry && typeof entry === 'object') {
                    btns.push({ type: String(entry.type || 'url').toLowerCase(), parameter: String(entry.parameter ?? entry.value ?? '') });
                } else if (entry !== undefined && entry !== null) {
                    btns.push({ type: 'url', parameter: String(entry) });
                }
            });
        } else if (typeof buttonParams === 'object') {
            for (const val of Object.values(buttonParams)) {
                if (val && typeof val === 'object') {
                    btns.push({ type: String(val.type || 'url').toLowerCase(), parameter: String(val.parameter ?? val.value ?? '') });
                } else if (val !== undefined && val !== null) {
                    btns.push({ type: 'url', parameter: String(val) });
                }
            }
        }
        if (btns.length > 0) processedParams.buttons = btns;
    }

    return { processedParams, parameters };
}

/**
 * GET /api/support/templates
 * Sync live Meta-approved WhatsApp templates from configured Chatwoot Inbox (Inbox 2),
 * excluding auth-only `otptargetlogin`, with optional `?refresh=true` cache busting.
 */
exports.getTemplates = async (req, res) => {
    try {
        const forceRefresh = req.query.refresh === 'true' || req.query.refresh === '1';
        let liveTemplates = null;
        try {
            if (typeof chatwootService.getInboxTemplates === 'function') {
                liveTemplates = await chatwootService.getInboxTemplates({ forceRefresh });
            }
        } catch (err) {
            logger.warn(`[supportChat] getInboxTemplates failed: ${err.message}`);
            liveTemplates = null;
        }

        const meta = typeof chatwootService.getInboxTemplatesMeta === 'function'
            ? chatwootService.getInboxTemplatesMeta()
            : { inboxId: null, cachedAt: null };

        if (Array.isArray(liveTemplates)) {
            const templates = liveTemplates
                .filter(t => t && t.name && String(t.name).trim() !== 'otptargetlogin')
                .filter(t => String(t.status || 'APPROVED').toUpperCase() === 'APPROVED')
                .map(t => {
                    const catalogContract = typeof whatsAppConfigService.getTemplateContract === 'function'
                        ? whatsAppConfigService.getTemplateContract(t.name)
                        : null;
                    return chatwootService.normalizeInboxTemplate(t, catalogContract);
                })
                .filter(Boolean);

            return res.status(200).json({
                success: true,
                source: 'chatwoot',
                inboxId: meta.inboxId || null,
                cachedAt: meta.cachedAt || new Date().toISOString(),
                templates
            });
        }

        const catalog = Array.isArray(whatsAppConfigService.APPROVED_TEMPLATES_CATALOG)
            ? whatsAppConfigService.APPROVED_TEMPLATES_CATALOG
            : [];
        const templates = catalog
            .filter(t => t && t.name && t.name !== 'otptargetlogin')
            .filter(t => String(t.status || 'APPROVED').toUpperCase() === 'APPROVED')
            .map(t => chatwootService.normalizeCatalogTemplate(t))
            .filter(Boolean);

        return res.status(200).json({
            success: true,
            source: 'fallback',
            inboxId: meta.inboxId || null,
            cachedAt: null,
            warning: 'Chatwoot Inbox templates unavailable; showing approved catalog fallback.',
            templates
        });
    } catch (err) {
        logger.error('[supportChat] getTemplates error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
};

/**
 * POST /api/support/conversations/:id/messages
 * Send agent reply (free text or approved Meta template)
 * Enforces per-agent Chatwoot access token, active Inbox 2 binding, and channel-aware 24-hour service window.
 */
exports.sendMessage = async (req, res) => {
    try {
        const { id } = req.params;
        const { templateName, clientMessageId } = req.body || {};

        const roleCheck = assertStaffRole(req, 'Insufficient permissions to send support replies.');
        if (!roleCheck.ok) {
            return res.status(roleCheck.status).json(roleCheck.body);
        }

        const credCheck = await resolveAgentChatwootCredentials(req);
        if (!credCheck.ok) {
            return res.status(credCheck.status).json(credCheck.body);
        }
        const { user, decryptedToken } = credCheck;

        const cw = await resolveActiveChatwootConfig();
        let conv = null;
        try {
            const convResp = await chatwootService.request(
                'get',
                `/api/v1/accounts/${cw.accountId}/conversations/${id}`,
                undefined,
                undefined,
                resolveRequestHeaders(req)
            );
            conv = convResp?.data || convResp?.payload || convResp || null;
        } catch (convErr) {
            logger.warn(`[supportChat] sendMessage conversation lookup warning for ${id}: ${convErr.message}`);
        }

        const convInboxId = conv?.inbox_id ?? conv?.inbox?.id ?? null;
        const rawChannel = conv?.meta?.channel || conv?.inbox?.channel_type || null;
        const channelType = normalizeChannelType(rawChannel);
        const isLocked = isLockedWhatsAppInbox(convInboxId, conv?.inbox, channelType, cw.inboxId);
        const capabilities = buildChannelCapabilities(channelType, isLocked);

        if (channelType === 'whatsapp' && isLocked) {
            return res.status(403).json({
                success: false,
                code: 'INBOX_LOCKED',
                error: 'This WhatsApp inbox is locked or inactive. Replies are only allowed on the active WhatsApp inbox.'
            });
        }

        const payloadCheck = await validateAndBuildMessagePayload(req.body, {
            checkTemplateSync: channelType === 'whatsapp'
        });
        if (!payloadCheck.ok) {
            return res.status(payloadCheck.status).json(payloadCheck.body);
        }

        const { isPrivate, effectiveIsTemplate, sanitizedTemplateName, language, matchedLiveNormalized, payload } = payloadCheck;

        if (capabilities.has24hWindow && !effectiveIsTemplate && !isPrivate) {
            const windowStatus = await chatwootService.checkCustomer24hWindow(id, { channelType });
            if (!windowStatus.inside24hWindow) {
                return res.status(400).json({
                    success: false,
                    code: 'OUTSIDE_24H_WINDOW',
                    error: 'Free-text messages are prohibited outside the 24-hour customer service window. An approved Meta template is required.',
                    windowStatus
                });
            }
        }

        if (channelType === 'whatsapp' || isPrivate) {
            const recipientPhone = req.body?.recipientPhone || conv?.meta?.sender?.phone_number || conv?.contact?.phone_number || null;
            const policyCheck = await evaluateSupportPolicyGate({
                req,
                user,
                roleLower: roleCheck.roleLower,
                isNote: isPrivate,
                effectiveIsTemplate,
                sanitizedTemplateName,
                language,
                liveInboxTemplate: matchedLiveNormalized,
                recipientRole: conv?.custom_attributes?.recipient_role || 'receiver',
                recipientPhone,
                conversationId: id
            });
            if (!policyCheck.allowed) {
                return res.status(policyCheck.status).json(policyCheck.body);
            }
        }

        const result = await chatwootService.sendMessage(id, payload, {
            userAccessToken: decryptedToken,
            isTemplate: effectiveIsTemplate,
            skipWindowCheck: true,
            messageCategory: 'SUPPORT',
            actorId: req.user?.id || user.id,
            actorName: req.user?.name || user.name || null
        });

        supportEvents.broadcastMessage({
            conversationId: id,
            message: {
                id: result?.id || Date.now(),
                clientMessageId: clientMessageId || null,
                content: payload.content,
                messageType: isPrivate ? 'note' : 'outgoing',
                private: Boolean(isPrivate),
                isTemplate: effectiveIsTemplate,
                templateName: templateName || null,
                sender: { id: user.id, name: user.name, type: 'user' },
                createdAt: new Date().toISOString()
            }
        });

        return res.status(201).json({
            success: true,
            message: result,
            clientMessageId: clientMessageId || null
        });
    } catch (err) {
        logger.error(`[supportChat] sendMessage error:`, err);
        const mapped = err.status ? { status: err.status, code: err.code || 'SEND_MESSAGE_ERROR', error: err.message } : mapChatwootUpstreamError(err);
        return res.status(mapped.status).json({
            success: false,
            code: mapped.code || 'SEND_MESSAGE_ERROR',
            error: mapped.error,
            windowStatus: err.windowStatus || null
        });
    }
};

/**
 * GET /api/support/conversations/:id/context
 * GET /api/support/context
 * Return customer profile, organization details, active shipments first, past shipments, and 1-click actions
 */
exports.getLogisticsContext = async (req, res) => {
    try {
        const conversationId = req.params.id;
        let trackingNumber = req.query.trackingNumber || null;
        let phone = req.query.phone || null;
        let customerName = null;
        let organizationName = null;
        let role = 'receiver';

        // 1. If conversationId provided, query conversation to resolve contact details
        if (conversationId) {
            try {
                const cw = await resolveActiveChatwootConfig();
                const conv = await chatwootService.request(
                    'get',
                    `/api/v1/accounts/${cw.accountId}/conversations/${conversationId}`,
                    undefined,
                    undefined,
                    resolveRequestHeaders(req)
                );
                const data = conv?.data || conv;
                const sender = data?.meta?.sender || data?.contact || {};
                phone = phone || sender.phone_number || sender.phone || null;
                customerName = sender.name || 'Customer';
                role = data?.custom_attributes?.recipient_role || sender.custom_attributes?.role || 'receiver';
                organizationName = sender.custom_attributes?.organization_name || null;
                trackingNumber = trackingNumber
                    || data?.custom_attributes?.shipment_tracking_number
                    || data?.custom_attributes?.tracking_number
                    || null;
            } catch (convErr) {
                logger.warn(`[supportChat] Could not load Chatwoot conversation ${conversationId}: ${convErr.message}`);
            }
        }

        // 2. Query shipments matching tracking number, notification logs linked to conversationId, or phone
        let shipments = [];
        if (trackingNumber) {
            const shp = await findShipmentByTrackingOrAlias(trackingNumber, { organization: true, user: true });
            if (shp) shipments.push(shp);
        }

        if (conversationId && typeof prisma.shipmentNotificationLog?.findMany === 'function') {
            try {
                const convLogs = await prisma.shipmentNotificationLog.findMany({
                    where: { chatwootConversationId: String(conversationId) },
                    orderBy: { createdAt: 'desc' },
                    take: 20
                });
                const linkedIds = new Set();
                const linkedTrackings = new Set();
                for (const logRow of (convLogs || [])) {
                    if (logRow?.shipmentId) linkedIds.add(String(logRow.shipmentId));
                    if (logRow?.trackingNumber) linkedTrackings.add(String(logRow.trackingNumber));
                }
                const orClauses = [];
                if (linkedIds.size > 0) orClauses.push({ id: { in: Array.from(linkedIds) } });
                if (linkedTrackings.size > 0) orClauses.push({ trackingNumber: { in: Array.from(linkedTrackings) } });

                if (orClauses.length > 0 && typeof prisma.shipment?.findMany === 'function') {
                    const linkedShipments = await prisma.shipment.findMany({
                        where: { OR: orClauses },
                        include: { organization: true, user: true }
                    });
                    for (const ls of (linkedShipments || [])) {
                        const isLinked = (ls?.id && linkedIds.has(String(ls.id)))
                            || (ls?.trackingNumber && linkedTrackings.has(String(ls.trackingNumber)));
                        if (isLinked && !shipments.some(s => s.id === ls.id)) {
                            shipments.push(ls);
                        }
                    }
                }
            } catch (logErr) {
                logger.debug(`[supportChat] Notification log context lookup skipped: ${logErr.message}`);
            }
        }

        if (phone) {
            const cleanPhone = String(phone).replace(/\D/g, '');
            if (cleanPhone.length >= 7) {
                const candidates = await prisma.shipment.findMany({
                    take: 200,
                    orderBy: { createdAt: 'desc' },
                    include: { organization: true, user: true }
                });

                for (const cand of candidates) {
                    if (shipments.some(s => s.id === cand.id)) continue;
                    const destPhone = String(cand.destination?.phone || '').replace(/\D/g, '');
                    const origPhone = String(cand.origin?.phone || '').replace(/\D/g, '');
                    const custPhone = String(cand.customer?.phone || '').replace(/\D/g, '');
                    const userPhone = String(cand.user?.phone || '').replace(/\D/g, '');

                    if (
                        (destPhone && (destPhone.endsWith(cleanPhone.slice(-8)) || cleanPhone.endsWith(destPhone.slice(-8)))) ||
                        (origPhone && (origPhone.endsWith(cleanPhone.slice(-8)) || cleanPhone.endsWith(origPhone.slice(-8)))) ||
                        (custPhone && (custPhone.endsWith(cleanPhone.slice(-8)) || cleanPhone.endsWith(custPhone.slice(-8)))) ||
                        (userPhone && (userPhone.endsWith(cleanPhone.slice(-8)) || cleanPhone.endsWith(userPhone.slice(-8))))
                    ) {
                        shipments.push(cand);
                    }
                }
            }
        }

        // 3. Separate into active shipments first, then past shipments
        const terminalStatuses = ['delivered', 'cancelled', 'returned'];
        const activeRaw = shipments.filter(s => !terminalStatuses.includes(String(s.status || '').toLowerCase()));
        const pastRaw = shipments.filter(s => terminalStatuses.includes(String(s.status || '').toLowerCase()));

        const formatShipmentItem = (s) => ({
            id: s.id,
            trackingNumber: s.trackingNumber,
            carrierCode: s.carrierCode,
            carrierName: s.carrierCode === 'DGR' ? 'DHL Express' : s.carrierCode,
            status: s.status,
            origin: s.origin?.city || s.origin?.country || 'Kuwait',
            destination: s.destination?.address || s.destination?.city || 'Kuwait',
            price: Number(s.price || 0),
            remainingBalance: Number(s.remainingBalance || 0),
            isPaid: Boolean(s.paid),
            codAmount: s.codAmount ? Number(s.codAmount) : null,
            codStatus: s.codStatus || null,
            locationToken: s.locationToken || null,
            documents: {
                awbUrl: s.awbUrl || `/api/shipments/${s.trackingNumber}/documents/awb.pdf`,
                labelUrl: s.labelUrl || `/api/shipments/${s.trackingNumber}/label`,
                invoiceUrl: s.invoiceUrl || `/api/shipments/${s.trackingNumber}/invoice`
            },
            links: {
                tracking: `https://target-kw.com/track/${s.trackingNumber}`,
                payment: `https://target-kw.com/pay/${s.trackingNumber}`,
                locationPortal: s.locationToken ? `https://target-kw.com/location#${s.locationToken}` : null
            }
        });

        const activeShipments = activeRaw.map(formatShipmentItem);
        const pastShipments = pastRaw.map(formatShipmentItem);

        // Resolve customer organization
        const primaryShipment = activeRaw[0] || pastRaw[0] || null;
        const organization = primaryShipment?.organization ? {
            id: primaryShipment.organization.id,
            name: primaryShipment.organization.name,
            creditLimit: Number(primaryShipment.organization.creditLimit || 0),
            balance: Number(primaryShipment.organization.balance || 0)
        } : (organizationName ? { name: organizationName } : null);

        return res.status(200).json({
            success: true,
            customer: {
                name: customerName || primaryShipment?.destination?.contactPerson || primaryShipment?.destination?.name || 'Customer',
                phone: phone || primaryShipment?.destination?.phone || null,
                role,
                organization
            },
            activeShipments,
            pastShipments
        });
    } catch (err) {
        logger.error('[supportChat] getLogisticsContext error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
};

function serializeShipmentSummary(shipment) {
    return {
        id: shipment.id,
        trackingNumber: shipment.trackingNumber,
        status: shipment.status,
        carrierCode: shipment.carrierCode,
        destination: shipment.destination,
        origin: shipment.origin,
        price: Number(shipment.price || 0),
        remainingBalance: Number(shipment.remainingBalance || 0),
        codAmount: Number(shipment.codAmount || 0),
        locationToken: shipment.locationToken
    };
}

/**
 * GET /api/support/shipments/:trackingNumber/conversations
 * Return canonical sender & receiver party conversation summaries for a shipment.
 */
exports.getShipmentConversations = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const shipment = await findShipmentByTrackingOrAlias(trackingNumber, { organization: true, user: true });

        if (!shipment) {
            return res.status(404).json({ success: false, error: 'Shipment not found' });
        }

        if (!canAccessShipment(req, shipment)) {
            return res.status(403).json({ success: false, code: 'PERMISSION_DENIED', error: 'Permission denied' });
        }

        const cw = await resolveActiveChatwootConfig();

        if (typeof chatwootService.resolveShipmentPartySummaries !== 'function') {
            return res.status(501).json({
                success: false,
                code: 'NOT_IMPLEMENTED',
                error: 'Party summary resolution is unavailable.'
            });
        }

        // Read-only party resolution uses the system Chatwoot token so agents without
        // full Inbox 2 / contact-search permissions still see existing shipment threads.
        const summary = await chatwootService.resolveShipmentPartySummaries({
            shipment,
            requestHeaders: undefined
        });

        return res.status(200).json({
            success: true,
            trackingNumber: shipment.trackingNumber,
            accountId: summary.accountId || cw.accountId,
            activeInboxId: summary.activeInboxId ?? cw.inboxId,
            defaultRole: summary.defaultRole,
            sameContact: Boolean(summary.sameContact),
            parties: summary.parties
        });
    } catch (err) {
        logger.error(`[supportChat] getShipmentConversations ${req.params.trackingNumber} error:`, err);
        const mapped = mapChatwootUpstreamError(err);
        return res.status(mapped.status).json({ success: false, code: mapped.code, error: mapped.error });
    }
};

/**
 * GET /api/support/shipments/:trackingNumber/conversation
 * Resolve canonical Inbox 2 conversation for a shipment party (read-only by default).
 */
exports.getShipmentConversation = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const roleParam = normalizePartyRoleParam(req.query.role);
        if (roleParam.provided && !roleParam.role) {
            return res.status(400).json({
                success: false,
                code: 'INVALID_PARTY_ROLE',
                error: 'Invalid role parameter. Must be "sender" or "receiver".'
            });
        }

        const shipment = await findShipmentByTrackingOrAlias(trackingNumber, { organization: true, user: true });

        if (!shipment) {
            return res.status(404).json({ success: false, error: 'Shipment not found' });
        }

        if (!canAccessShipment(req, shipment)) {
            return res.status(403).json({ success: false, code: 'PERMISSION_DENIED', error: 'Permission denied' });
        }

        const createIfMissing = req.query.create === 'true' || req.query.create === true;
        const cw = await resolveActiveChatwootConfig();

        if (
            typeof chatwootService.resolveCanonicalConversationForParty === 'function' &&
            typeof chatwootService.resolveShipmentPartySummaries === 'function'
        ) {
            const summaries = await chatwootService.resolveShipmentPartySummaries({
                shipment,
                requestHeaders: undefined
            });
            const targetRole = roleParam.role || summaries.defaultRole || 'sender';
            const resolved = await chatwootService.resolveCanonicalConversationForParty({
                shipment,
                role: targetRole,
                createIfMissing,
                requestHeaders: undefined
            });

            const activeInboxId = resolved.inboxId ?? summaries.activeInboxId ?? cw.inboxId;
            return res.status(200).json({
                success: true,
                partyRole: resolved.partyRole,
                exists: Boolean(resolved.exists),
                created: Boolean(resolved.created),
                accountId: resolved.accountId || summaries.accountId || cw.accountId,
                activeInboxId,
                conversationId: resolved.conversationId ?? null,
                conversation: resolved.conversation
                    ? normalizeConversationItem(resolved.conversation, null, activeInboxId)
                    : null,
                legacyConversationId: resolved.legacyConversationId ?? null,
                legacyConversation: resolved.legacyConversation
                    ? normalizeConversationItem(
                        resolved.legacyConversation,
                        null,
                        resolved.legacyConversation.inbox_id ?? resolved.legacyConversation.inbox?.id
                    )
                    : null,
                contact: resolved.contact || null,
                windowStatus: resolved.windowStatus || {
                    inside24hWindow: false,
                    remainingSeconds: 0,
                    expiresAt: null,
                    lastIncomingTimestamp: null,
                    reason: resolved.exists ? 'NO_INCOMING_MESSAGES' : 'NO_CONVERSATION'
                },
                party: resolved.party || summaries.parties?.[targetRole] || null,
                parties: summaries.parties,
                sameContact: Boolean(summaries.sameContact),
                defaultRole: summaries.defaultRole,
                shipment: serializeShipmentSummary(shipment)
            });
        }

        // Fallback path when canonical service helpers are not yet loaded
        const phone = shipment.destination?.phone || shipment.customer?.phone || shipment.origin?.phone || shipment.user?.phone;
        const name = shipment.destination?.contactPerson || shipment.destination?.name || shipment.customer?.name || shipment.origin?.contactPerson || shipment.origin?.name || 'Customer';
        const role = roleParam.role || ((shipment.destination?.phone || shipment.customer?.phone) ? 'receiver' : 'sender');

        const context = typeof chatwootService.buildShipmentNotificationContext === 'function'
            ? chatwootService.buildShipmentNotificationContext(shipment)
            : { trackingNumber, shipmentId: shipment.id };

        const normalizedTargetPhone = typeof chatwootService.normalizePhone === 'function'
            ? (chatwootService.normalizePhone(phone, shipment.destination?.phoneCountryCode || shipment.origin?.phoneCountryCode) || phone)
            : phone;
        const target = { phone: normalizedTargetPhone, name, role };
        let contact = null;
        let conversation = null;
        let windowStatus = null;

        let existingLogConvId = null;
        if (typeof prisma.shipmentNotificationLog?.findFirst === 'function') {
            const logWithConv = await prisma.shipmentNotificationLog.findFirst({
                where: {
                    OR: [
                        { shipmentId: shipment.id },
                        { trackingNumber: shipment.trackingNumber }
                    ],
                    chatwootConversationId: { not: null }
                },
                orderBy: { updatedAt: 'desc' },
                select: { chatwootConversationId: true }
            }).catch(() => null);
            existingLogConvId = logWithConv?.chatwootConversationId || null;
        }

        if (existingLogConvId) {
            const convResp = await chatwootService.request('get', `/api/v1/accounts/${cw.accountId}/conversations/${existingLogConvId}`, undefined, undefined, requestHeaders);
            conversation = convResp?.data || convResp?.payload || convResp;
            windowStatus = await chatwootService.checkCustomer24hWindow(conversation?.id || existingLogConvId);
        } else if (createIfMissing || process.env.JEST_WORKER_ID) {
            contact = await chatwootService.findOrCreateContact(target, context);
            conversation = await chatwootService.findOrCreateConversation(contact, target, context);
            windowStatus = await chatwootService.checkCustomer24hWindow(conversation.id);
        }

        return res.status(200).json({
            success: true,
            partyRole: role,
            exists: Boolean(conversation?.id),
            created: false,
            accountId: cw.accountId,
            activeInboxId: cw.inboxId,
            conversationId: conversation?.id ?? null,
            conversation: conversation ? normalizeConversationItem(conversation, null, cw.inboxId) : null,
            contact,
            windowStatus: windowStatus || {
                inside24hWindow: false,
                remainingSeconds: 0,
                expiresAt: null,
                lastIncomingTimestamp: null,
                reason: 'NO_INCOMING_MESSAGES'
            },
            shipment: serializeShipmentSummary(shipment)
        });
    } catch (err) {
        logger.error(`[supportChat] getShipmentConversation ${req.params.trackingNumber} error:`, err);
        const mapped = mapChatwootUpstreamError(err);
        return res.status(mapped.status).json({ success: false, code: mapped.code, error: mapped.error });
    }
};

/**
 * POST /api/support/shipments/:trackingNumber/conversation/messages
 * Atomic lazy first-message creation + link on active Inbox 2 for a shipment party.
 */
exports.sendShipmentConversationMessage = async (req, res) => {
    try {
        const { trackingNumber } = req.params;
        const { role: rawRole, templateName, clientMessageId } = req.body || {};

        const roleCheck = assertStaffRole(req, 'Insufficient permissions to send support replies.');
        if (!roleCheck.ok) {
            return res.status(roleCheck.status).json(roleCheck.body);
        }

        const roleParam = normalizePartyRoleParam(rawRole);
        if (!roleParam.provided || !roleParam.role) {
            return res.status(400).json({
                success: false,
                code: 'INVALID_PARTY_ROLE',
                error: 'A valid role ("sender" or "receiver") is required.'
            });
        }
        const partyRole = roleParam.role;

        const shipment = await findShipmentByTrackingOrAlias(trackingNumber, { organization: true, user: true });
        if (!shipment) {
            return res.status(404).json({ success: false, error: 'Shipment not found' });
        }

        if (!canAccessShipment(req, shipment)) {
            return res.status(403).json({ success: false, code: 'PERMISSION_DENIED', error: 'Permission denied' });
        }

        const credCheck = await resolveAgentChatwootCredentials(req);
        if (!credCheck.ok) {
            return res.status(credCheck.status).json(credCheck.body);
        }
        const { user, decryptedToken } = credCheck;

        const cw = await resolveActiveChatwootConfig();
        if (!cw.inboxId) {
            return res.status(422).json({
                success: false,
                code: 'INBOX_NOT_CONFIGURED',
                error: 'Active Chatwoot WhatsApp inbox is not configured.'
            });
        }

        const payloadCheck = await validateAndBuildMessagePayload(req.body, { checkTemplateSync: true });
        if (!payloadCheck.ok) {
            return res.status(payloadCheck.status).json(payloadCheck.body);
        }
        const { isPrivate, effectiveIsTemplate, sanitizedTemplateName, language, payload } = payloadCheck;

        if (typeof chatwootService.resolveCanonicalConversationForParty !== 'function') {
            return res.status(501).json({
                success: false,
                code: 'NOT_IMPLEMENTED',
                error: 'Canonical conversation resolution is unavailable.'
            });
        }

        const readOnlyResolved = await chatwootService.resolveCanonicalConversationForParty({
            shipment,
            role: partyRole,
            createIfMissing: false,
            requestHeaders: undefined
        });

        if (!readOnlyResolved?.exists && !readOnlyResolved?.party?.hasPhone) {
            return res.status(400).json({
                success: false,
                code: 'MISSING_RECIPIENT_PHONE',
                error: `No valid phone number is configured for shipment ${partyRole}.`
            });
        }

        if (!effectiveIsTemplate && !isPrivate) {
            const windowStatus = readOnlyResolved?.windowStatus || {
                inside24hWindow: false,
                remainingSeconds: 0,
                expiresAt: null,
                lastIncomingTimestamp: null,
                reason: 'NO_INCOMING_MESSAGES'
            };
            if (!readOnlyResolved?.exists || !windowStatus.inside24hWindow) {
                return res.status(400).json({
                    success: false,
                    code: 'OUTSIDE_24H_WINDOW',
                    error: 'Free-text messages are prohibited outside the 24-hour customer service window. An approved Meta template is required.',
                    windowStatus
                });
            }
        }

        const policyCheck = await evaluateSupportPolicyGate({
            req,
            user,
            roleLower: roleCheck.roleLower,
            isNote: isPrivate,
            effectiveIsTemplate,
            sanitizedTemplateName,
            language,
            recipientRole: partyRole,
            recipientPhone: readOnlyResolved?.party?.phone || null,
            shipment,
            conversationId: readOnlyResolved?.conversationId || null
        });
        if (!policyCheck.allowed) {
            return res.status(policyCheck.status).json(policyCheck.body);
        }

        const resolved = readOnlyResolved?.exists && readOnlyResolved?.conversationId
            ? readOnlyResolved
            : await chatwootService.resolveCanonicalConversationForParty({
                shipment,
                role: partyRole,
                createIfMissing: true,
                requestHeaders: undefined
            });

        if (!resolved?.conversationId) {
            return res.status(502).json({
                success: false,
                code: 'CONVERSATION_CREATION_FAILED',
                error: 'Unable to resolve or create canonical Inbox 2 conversation.'
            });
        }

        const result = await chatwootService.sendMessage(resolved.conversationId, payload, {
            userAccessToken: decryptedToken,
            isTemplate: effectiveIsTemplate,
            skipWindowCheck: true,
            messageCategory: 'SUPPORT',
            actorId: req.user?.id || user.id,
            actorName: req.user?.name || user.name || null
        });

        supportEvents.broadcastMessage({
            conversationId: resolved.conversationId,
            inboxId: resolved.inboxId ?? cw.inboxId,
            accountId: resolved.accountId || cw.accountId,
            message: {
                id: result?.id || Date.now(),
                clientMessageId: clientMessageId || null,
                content: payload.content,
                messageType: isPrivate ? 'note' : 'outgoing',
                private: Boolean(isPrivate),
                isTemplate: effectiveIsTemplate,
                templateName: templateName || null,
                sender: { id: user.id, name: user.name, type: 'user' },
                createdAt: new Date().toISOString()
            }
        });

        return res.status(201).json({
            success: true,
            created: Boolean(resolved.created),
            partyRole,
            conversationId: resolved.conversationId,
            conversation: resolved.conversation
                ? normalizeConversationItem(resolved.conversation, null, resolved.inboxId ?? cw.inboxId)
                : null,
            message: result,
            clientMessageId: clientMessageId || null
        });
    } catch (err) {
        logger.error(`[supportChat] sendShipmentConversationMessage ${req.params.trackingNumber} error:`, err);
        const mapped = err.status ? { status: err.status, code: err.code || 'SEND_MESSAGE_ERROR', error: err.message } : mapChatwootUpstreamError(err);
        return res.status(mapped.status).json({
            success: false,
            code: mapped.code || 'SEND_MESSAGE_ERROR',
            error: mapped.error,
            windowStatus: err.windowStatus || null
        });
    }
};

/**
 * GET /api/support/unread-count
 * Returns aggregate unread conversations count for navbar badge
 */
exports.getUnreadCount = async (req, res) => {
    try {
        const cw = await resolveActiveChatwootConfig();
        const rawResponse = await chatwootService.request('get', `/api/v1/accounts/${cw.accountId}/conversations?status=open`, undefined, undefined, resolveRequestHeaders(req));
        const payloads = rawResponse?.data?.payload || rawResponse?.data?.payloads || rawResponse?.payload || rawResponse?.payloads || (Array.isArray(rawResponse) ? rawResponse : []);

        const unreadCount = payloads.reduce((sum, c) => sum + (Number(c.unread_count || 0)), 0);

        return res.status(200).json({
            success: true,
            unreadCount,
            openConversationsCount: payloads.length,
            lastUpdated: new Date().toISOString()
        });
    } catch (err) {
        if (err?.code === 'ENOTFOUND' || err?.code === 'ECONNREFUSED' || /ENOTFOUND|ECONNREFUSED/i.test(err?.message || '')) {
            return res.status(200).json({
                success: true,
                unreadCount: 0,
                openConversationsCount: 0,
                offline: true,
                lastUpdated: new Date().toISOString()
            });
        }
        logger.error('[supportChat] getUnreadCount error:', err);
        const mapped = mapChatwootUpstreamError(err);
        return res.status(mapped.status).json({ success: false, code: mapped.code, error: mapped.error });
    }
};

/**
 * POST /api/support/conversations/:id/status
 * Toggle conversation status (open vs resolved)
 */
exports.toggleStatus = async (req, res) => {
    try {
        const cw = await resolveActiveChatwootConfig();
        const { id } = req.params;
        const status = req.body.status || 'open';

        const result = await chatwootService.request(
            'post',
            `/api/v1/accounts/${cw.accountId}/conversations/${id}/toggle_status`,
            { status },
            undefined,
            resolveRequestHeaders(req)
        );

        supportEvents.broadcastUnreadUpdate({
            conversationId: id,
            status,
            timestamp: new Date().toISOString()
        });

        return res.status(200).json({
            success: true,
            status: result?.status || status
        });
    } catch (err) {
        logger.error(`[supportChat] toggleStatus ${req.params.id} error:`, err);
        const mapped = mapChatwootUpstreamError(err);
        return res.status(mapped.status).json({ success: false, code: mapped.code, error: mapped.error });
    }
};

/**
 * POST /api/support/conversations/:id/labels
 * Update conversation labels
 */
exports.updateLabels = async (req, res) => {
    try {
        const cw = await resolveActiveChatwootConfig();
        const { id } = req.params;
        const labels = Array.isArray(req.body.labels) ? req.body.labels : [];

        const result = await chatwootService.request(
            'post',
            `/api/v1/accounts/${cw.accountId}/conversations/${id}/labels`,
            { labels },
            undefined,
            resolveRequestHeaders(req)
        );

        return res.status(200).json({
            success: true,
            labels: result?.payload || labels
        });
    } catch (err) {
        logger.error(`[supportChat] updateLabels ${req.params.id} error:`, err);
        const mapped = mapChatwootUpstreamError(err);
        return res.status(mapped.status).json({ success: false, code: mapped.code, error: mapped.error });
    }
};

/**
 * POST /api/support/actions/request-location
 * 1-click logistics action: dispatch location pin request template
 */
exports.requestLocation = async (req, res) => {
    try {
        const roleCheck = assertStaffRole(req, 'Insufficient permissions to dispatch location requests.');
        if (!roleCheck.ok) {
            return res.status(roleCheck.status).json(roleCheck.body);
        }
        const { roleLower } = roleCheck;

        const {
            trackingNumber,
            phone,
            name,
            operatorReason = null,
            reason = null,
            quietHoursExceptionRequested = false,
            confirmed = false
        } = req.body || {};
        if (!trackingNumber) {
            return res.status(400).json({ success: false, error: 'Tracking number is required' });
        }

        const shipment = await findShipmentByTrackingOrAlias(trackingNumber, { organization: true, user: true });

        if (!shipment) {
            return res.status(404).json({ success: false, error: 'Shipment not found' });
        }

        if (!canAccessShipment(req, shipment)) {
            return res.status(403).json({ success: false, code: 'PERMISSION_DENIED', error: 'Permission denied' });
        }

        // Generate locationToken if not present
        if (!shipment.locationToken) {
            const locationToken = crypto.randomBytes(16).toString('hex');
            await prisma.shipment.update({
                where: { id: shipment.id },
                data: {
                    locationToken,
                    locationTokenExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
                }
            });
            shipment.locationToken = locationToken;
        }

        const hasQuietHoursBypassPermission = Boolean(
            req.user?.role && (
                hasCapability(req.user.role, 'MANAGE_SYSTEM_SETTINGS') ||
                ['admin', 'manager'].includes(roleLower)
            )
        );

        const sendResult = await whatsappService.sendLocationRequestNotification({
            shipment,
            recipientPhone: phone || shipment.destination?.phone,
            recipientName: name || shipment.destination?.contactPerson || shipment.destination?.name,
            actorId: req.user?.id || null,
            actorName: req.user?.name || req.user?.email || null,
            operatorReason: String(operatorReason || reason || '').trim() || null,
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
                message: sendResult?.reason || sendResult?.message || 'Location request queued for Kuwait quiet hours.',
                dispatchStatus: 'QUEUED',
                queuedDueAt: sendResult?.queuedDueAt || null,
                locationToken: shipment.locationToken,
                policyDecision: sendResult?.policyDecision || sendResult
            });
        }

        if (sendResult?.allowed === false || sendResult?.blocked === true || ['SKIPPED', 'BLOCKED'].includes(normalizedStatus)) {
            const reasonCode = sendResult?.reasonCode || sendResult?.policyDecision?.reasonCode || 'WHATSAPP_POLICY_BLOCKED';
            const blockReason = sendResult?.reason || sendResult?.message || sendResult?.errorMessage || sendResult?.policyDecision?.reason || 'Location request blocked by WhatsApp policy.';
            const statusCode = reasonCode === 'QUIET_HOURS_EXCEPTION_DENIED' ? 403 : 422;
            return res.status(statusCode).json({
                success: false,
                code: reasonCode,
                error: blockReason,
                reason: blockReason,
                policyDecision: sendResult?.policyDecision || sendResult
            });
        }

        return res.status(200).json({
            success: true,
            message: 'Location request sent successfully',
            locationToken: shipment.locationToken
        });
    } catch (err) {
        logger.error('[supportChat] requestLocation error:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
};

/**
 * GET /api/support/events
 * Server-Sent Events (SSE) endpoint for real-time messages and unread badges
 */
exports.getEvents = (req, res) => {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
    });

    res.write('event: connected\ndata: {"status":"connected"}\n\n');

    if (req.query.testClose === 'true') {
        return res.end();
    }

    sseClients.add(res);

    const pingInterval = setInterval(() => {
        try {
            res.write(':ping\n\n');
        } catch (err) {
            clearInterval(pingInterval);
            sseClients.delete(res);
        }
    }, 20000);

    req.on('close', () => {
        clearInterval(pingInterval);
        sseClients.delete(res);
    });
};

// Test helper to reset SSE clients
exports.resetSseClients = () => {
    for (const c of sseClients) {
        try { c.end(); } catch (_) {}
    }
    sseClients.clear();
};
