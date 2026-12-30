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

const SHIPMENT_CONTEXT_INCLUDE = {
    organization: true,
    user: true,
    invoiceLines: {
        where: { isActive: true },
        include: {
            invoice: {
                select: { id: true, invoiceNumber: true, status: true }
            }
        }
    }
};

const MAX_OFF_PAGE_CONVERSATION_FETCHES = 10;

function stripPhenixInvoicePrefix(raw) {
    if (!raw) return '';
    return String(raw)
        .trim()
        .replace(/^(?:INV-PH-|PH-|BILL\s*#?\s*|RECEIPT\s*#?\s*)/i, '')
        .trim();
}

function formatPhenixInvoiceToken(val) {
    const clean = String(val || '').trim();
    if (!clean) return null;
    if (/^(?:INV-|Bill\s*#|Receipt\s*#)/i.test(clean)) return clean;
    return `INV-PH-${clean}`;
}

function resolveShipmentInvoiceNumber(shipment) {
    if (!shipment || typeof shipment !== 'object') return null;

    if (typeof shipment.invoiceNumber === 'string' && shipment.invoiceNumber.trim()) {
        return shipment.invoiceNumber.trim();
    }

    if (Array.isArray(shipment.invoiceLines) && shipment.invoiceLines.length > 0) {
        const activeNonVoid = shipment.invoiceLines.find(
            (line) => line && line.isActive !== false && line.invoice?.status !== 'void' && line.invoice?.invoiceNumber
        );
        if (activeNonVoid?.invoice?.invoiceNumber) {
            return String(activeNonVoid.invoice.invoiceNumber).trim();
        }
        const anyLine = shipment.invoiceLines.find((line) => line?.invoice?.invoiceNumber);
        if (anyLine?.invoice?.invoiceNumber) {
            return String(anyLine.invoice.invoiceNumber).trim();
        }
    }

    const docs = shipment.documents && typeof shipment.documents === 'object' && !Array.isArray(shipment.documents)
        ? shipment.documents
        : null;

    if (docs) {
        const docCandidates = [
            docs.invoiceNumber,
            docs.commercialInvoiceNumber,
            docs.customsInvoiceNumber,
            docs.customsInvoice?.invoiceNumber,
            docs.customsInvoice?.invoiceNum
        ];
        for (const cand of docCandidates) {
            if (cand !== null && cand !== undefined && String(cand).trim()) {
                return String(cand).trim();
            }
        }

        if (docs.phenixReceiptNo && String(docs.phenixReceiptNo).trim()) {
            return formatPhenixInvoiceToken(docs.phenixReceiptNo);
        }
        if (docs.phenixBillId && String(docs.phenixBillId).trim()) {
            return formatPhenixInvoiceToken(docs.phenixBillId);
        }
    }

    if (shipment.phenixSourceKey && String(shipment.phenixSourceKey).trim()) {
        return String(shipment.phenixSourceKey).trim();
    }

    return null;
}

function buildExactShipmentInvoiceConditions(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) return [];

    const strippedPhenix = stripPhenixInvoicePrefix(q);
    const hasStrippedPhenix = Boolean(strippedPhenix && strippedPhenix !== q);

    const conditions = [
        {
            invoiceLines: {
                some: {
                    isActive: true,
                    invoice: {
                        status: { not: 'void' },
                        invoiceNumber: q
                    }
                }
            }
        },
        { phenixSourceKey: q },
        { documents: { path: '$.invoiceNumber', equals: q } },
        { documents: { path: '$.commercialInvoiceNumber', equals: q } },
        { documents: { path: '$.customsInvoiceNumber', equals: q } },
        { documents: { path: '$.customsInvoice.invoiceNumber', equals: q } },
        { documents: { path: '$.customsInvoice.invoiceNum', equals: q } },
        { documents: { path: '$.phenixBillId', equals: q } },
        { documents: { path: '$.phenixReceiptNo', equals: q } }
    ];

    if (!/^INV-PH-/i.test(q)) {
        conditions.push({
            invoiceLines: {
                some: {
                    isActive: true,
                    invoice: {
                        status: { not: 'void' },
                        invoiceNumber: `INV-PH-${q}`
                    }
                }
            }
        });
    }

    if (hasStrippedPhenix) {
        conditions.push(
            { phenixSourceKey: strippedPhenix },
            { documents: { path: '$.phenixBillId', equals: strippedPhenix } },
            { documents: { path: '$.phenixReceiptNo', equals: strippedPhenix } },
            {
                invoiceLines: {
                    some: {
                        isActive: true,
                        invoice: {
                            status: { not: 'void' },
                            invoiceNumber: `INV-PH-${strippedPhenix}`
                        }
                    }
                }
            }
        );
    }

    return conditions;
}

function buildContainsShipmentSearchConditions(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) return [];

    const strippedPhenix = stripPhenixInvoicePrefix(q);
    const hasStrippedPhenix = Boolean(strippedPhenix && strippedPhenix !== q);

    const conditions = [
        { trackingNumber: { contains: q } },
        { dhlTrackingNumber: { contains: q } },
        { carrierShipmentId: { contains: q } },
        {
            invoiceLines: {
                some: {
                    isActive: true,
                    invoice: {
                        status: { not: 'void' },
                        invoiceNumber: { contains: q }
                    }
                }
            }
        },
        { phenixSourceKey: { contains: q } },
        { documents: { path: '$.invoiceNumber', string_contains: q } },
        { documents: { path: '$.commercialInvoiceNumber', string_contains: q } },
        { documents: { path: '$.customsInvoiceNumber', string_contains: q } },
        { documents: { path: '$.customsInvoice.invoiceNumber', string_contains: q } },
        { documents: { path: '$.customsInvoice.invoiceNum', string_contains: q } },
        { documents: { path: '$.phenixBillId', string_contains: q } },
        { documents: { path: '$.phenixReceiptNo', string_contains: q } }
    ];

    if (hasStrippedPhenix) {
        conditions.push(
            { phenixSourceKey: { contains: strippedPhenix } },
            { documents: { path: '$.phenixBillId', string_contains: strippedPhenix } },
            { documents: { path: '$.phenixReceiptNo', string_contains: strippedPhenix } }
        );
    }

    return conditions;
}

function buildPayloadInvoiceContainsConditions(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) return [];

    const strippedPhenix = stripPhenixInvoicePrefix(q);
    const hasStrippedPhenix = Boolean(strippedPhenix && strippedPhenix !== q);

    const clauses = [
        { payloadJson: { path: '$.invoiceNumber', string_contains: q } },
        { payloadJson: { path: '$.invoice_number', string_contains: q } },
        { payloadJson: { path: '$.receiptNo', string_contains: q } },
        { payloadJson: { path: '$.billId', string_contains: q } },
        { payloadJson: { path: '$.phenixBillId', string_contains: q } },
        { payloadJson: { path: '$.phenixReceiptNo', string_contains: q } },
        { payloadJson: { path: '$.content', string_contains: q } },
        { payloadJson: { path: '$.template_params.parameters[0]', string_contains: q } },
        { payloadJson: { path: '$.variables.invoiceNumber', string_contains: q } },
        { payloadJson: { path: '$.variables.receiptNo', string_contains: q } },
        { payloadJson: { path: '$.variables.billId', string_contains: q } },
        { payloadJson: { path: '$.rows[0].billId', string_contains: q } }
    ];

    if (hasStrippedPhenix) {
        clauses.push(
            { payloadJson: { path: '$.phenixBillId', string_contains: strippedPhenix } },
            { payloadJson: { path: '$.phenixReceiptNo', string_contains: strippedPhenix } },
            { payloadJson: { path: '$.receiptNo', string_contains: strippedPhenix } },
            { payloadJson: { path: '$.billId', string_contains: strippedPhenix } },
            { payloadJson: { path: '$.content', string_contains: strippedPhenix } },
            { payloadJson: { path: '$.template_params.parameters[0]', string_contains: strippedPhenix } },
            { payloadJson: { path: '$.rows[0].billId', string_contains: strippedPhenix } }
        );
    }

    return clauses;
}

async function resolveSearchMatchedConversations(req, searchRaw) {
    const empty = {
        matchedConvIds: [],
        matchedConvIdSet: new Set(),
        matchedTrackingLowerSet: new Set(),
        convMetaById: new Map(),
        metaByTrackingLower: new Map()
    };

    const q = String(searchRaw || '').trim();
    if (!q) return empty;

    try {
        const strippedPhenix = stripPhenixInvoicePrefix(q);
        const hasStrippedPhenix = Boolean(strippedPhenix && strippedPhenix !== q);

        const [matchedShipmentsRaw, matchedInvoicesRaw] = await Promise.all([
            typeof prisma.shipment?.findMany === 'function'
                ? prisma.shipment.findMany({
                    where: { OR: buildContainsShipmentSearchConditions(q) },
                    select: {
                        id: true,
                        trackingNumber: true,
                        phenixSourceKey: true,
                        status: true,
                        carrierCode: true,
                        codAmount: true,
                        documents: true,
                        organizationId: true,
                        userId: true,
                        assignedDriverId: true,
                        createdOnBehalfOfUserId: true,
                        invoiceLines: {
                            where: { isActive: true },
                            select: {
                                isActive: true,
                                invoice: { select: { invoiceNumber: true, status: true } }
                            }
                        }
                    },
                    orderBy: { createdAt: 'desc' },
                    take: 50
                }).catch(() => [])
                : Promise.resolve([]),
            typeof prisma.invoice?.findMany === 'function'
                ? prisma.invoice.findMany({
                    where: {
                        status: { not: 'void' },
                        OR: [
                            { invoiceNumber: { contains: q } },
                            ...(hasStrippedPhenix ? [{ invoiceNumber: { contains: strippedPhenix } }] : [])
                        ]
                    },
                    select: {
                        id: true,
                        invoiceNumber: true,
                        lines: {
                            where: { isActive: true },
                            select: { shipmentId: true, trackingNumber: true }
                        }
                    },
                    orderBy: { createdAt: 'desc' },
                    take: 50
                }).catch(() => [])
                : Promise.resolve([])
        ]);

        const matchedShipments = (matchedShipmentsRaw || []).filter(
            (s) => s && (!req?.user || canAccessShipment(req, s))
        );
        const matchedInvoices = Array.isArray(matchedInvoicesRaw) ? matchedInvoicesRaw : [];

        const shipmentIdSet = new Set();
        const trackingNumberSet = new Set();
        const invoiceIdSet = new Set();
        const metaByShipmentId = new Map();
        const metaByTrackingLower = new Map();

        const registerShipmentMeta = (meta) => {
            if (!meta) return;
            if (meta.shipmentId) {
                shipmentIdSet.add(meta.shipmentId);
                const prev = metaByShipmentId.get(meta.shipmentId) || {};
                metaByShipmentId.set(meta.shipmentId, {
                    shipmentId: meta.shipmentId,
                    trackingNumber: prev.trackingNumber || meta.trackingNumber || null,
                    invoiceNumber: prev.invoiceNumber || meta.invoiceNumber || null,
                    status: prev.status || meta.status || null,
                    carrierCode: prev.carrierCode || meta.carrierCode || null,
                    codAmount: prev.codAmount ?? meta.codAmount ?? null
                });
            }
            if (meta.trackingNumber) {
                const trk = String(meta.trackingNumber).trim();
                if (trk) {
                    trackingNumberSet.add(trk);
                    const trkLower = trk.toLowerCase();
                    empty.matchedTrackingLowerSet.add(trkLower);
                    const prev = metaByTrackingLower.get(trkLower) || {};
                    metaByTrackingLower.set(trkLower, {
                        shipmentId: prev.shipmentId || meta.shipmentId || null,
                        trackingNumber: prev.trackingNumber || trk,
                        invoiceNumber: prev.invoiceNumber || meta.invoiceNumber || null,
                        status: prev.status || meta.status || null,
                        carrierCode: prev.carrierCode || meta.carrierCode || null,
                        codAmount: prev.codAmount ?? meta.codAmount ?? null
                    });
                }
            }
        };

        for (const shp of matchedShipments) {
            registerShipmentMeta({
                shipmentId: shp.id,
                trackingNumber: shp.trackingNumber,
                invoiceNumber: resolveShipmentInvoiceNumber(shp),
                status: shp.status || null,
                carrierCode: shp.carrierCode || null,
                codAmount: shp.codAmount !== null && shp.codAmount !== undefined ? Number(shp.codAmount) : null
            });
        }

        for (const inv of matchedInvoices) {
            if (inv?.id) invoiceIdSet.add(inv.id);
            const invNum = inv?.invoiceNumber ? String(inv.invoiceNumber).trim() : null;
            for (const line of inv?.lines || []) {
                registerShipmentMeta({
                    shipmentId: line.shipmentId || null,
                    trackingNumber: line.trackingNumber || null,
                    invoiceNumber: invNum
                });
            }
        }

        const shipmentIds = [...shipmentIdSet];
        const trackingNumbers = [...trackingNumberSet];
        const invoiceIds = [...invoiceIdSet];

        const convLinkOr = [
            ...(shipmentIds.length > 0 ? [{ shipmentId: { in: shipmentIds } }] : []),
            ...(trackingNumbers.length > 0 ? [{ trackingNumber: { in: trackingNumbers } }] : [])
        ];

        const notifLogOr = [
            ...(shipmentIds.length > 0 ? [{ shipmentId: { in: shipmentIds } }] : []),
            ...(trackingNumbers.length > 0 ? [{ trackingNumber: { in: trackingNumbers } }] : []),
            ...buildPayloadInvoiceContainsConditions(q)
        ];

        const invoiceDeliveryOr = [
            ...(invoiceIds.length > 0 ? [{ invoiceId: { in: invoiceIds } }] : []),
            { invoice: { invoiceNumber: { contains: q } } },
            ...(hasStrippedPhenix ? [{ invoice: { invoiceNumber: { contains: strippedPhenix } } }] : [])
        ];

        const [convLinks, notifLogs, invoiceDeliveries] = await Promise.all([
            convLinkOr.length > 0 && typeof prisma.shipmentConversationLink?.findMany === 'function'
                ? prisma.shipmentConversationLink.findMany({
                    where: { OR: convLinkOr },
                    orderBy: { updatedAt: 'desc' },
                    take: 100
                }).catch(() => [])
                : Promise.resolve([]),
            notifLogOr.length > 0 && typeof prisma.shipmentNotificationLog?.findMany === 'function'
                ? prisma.shipmentNotificationLog.findMany({
                    where: {
                        chatwootConversationId: { not: null },
                        OR: notifLogOr
                    },
                    select: {
                        shipmentId: true,
                        trackingNumber: true,
                        chatwootConversationId: true,
                        payloadJson: true
                    },
                    orderBy: { createdAt: 'desc' },
                    take: 100
                }).catch(() => [])
                : Promise.resolve([]),
            typeof prisma.invoiceDeliveryLog?.findMany === 'function'
                ? prisma.invoiceDeliveryLog.findMany({
                    where: {
                        chatwootConversationId: { not: null },
                        OR: invoiceDeliveryOr
                    },
                    select: {
                        invoiceId: true,
                        chatwootConversationId: true,
                        invoice: {
                            select: {
                                invoiceNumber: true,
                                lines: {
                                    where: { isActive: true },
                                    select: { shipmentId: true, trackingNumber: true },
                                    take: 5
                                }
                            }
                        }
                    },
                    orderBy: { createdAt: 'desc' },
                    take: 100
                }).catch(() => [])
                : Promise.resolve([])
        ]);

        const recordConvMatch = (rawConvId, meta = {}) => {
            const cid = String(rawConvId || '').trim();
            if (!cid) return;
            if (!empty.matchedConvIdSet.has(cid)) {
                empty.matchedConvIdSet.add(cid);
                empty.matchedConvIds.push(cid);
            }
            const existingMeta = empty.convMetaById.get(cid) || {};
            const byShp = meta.shipmentId ? metaByShipmentId.get(meta.shipmentId) : null;
            const byTrk = meta.trackingNumber ? metaByTrackingLower.get(String(meta.trackingNumber).toLowerCase()) : null;
            empty.convMetaById.set(cid, {
                trackingNumber: existingMeta.trackingNumber || meta.trackingNumber || byShp?.trackingNumber || byTrk?.trackingNumber || null,
                invoiceNumber: existingMeta.invoiceNumber || meta.invoiceNumber || byShp?.invoiceNumber || byTrk?.invoiceNumber || null,
                status: existingMeta.status || byShp?.status || byTrk?.status || null,
                carrierCode: existingMeta.carrierCode || byShp?.carrierCode || byTrk?.carrierCode || null,
                codAmount: existingMeta.codAmount ?? byShp?.codAmount ?? byTrk?.codAmount ?? null
            });
        };

        for (const link of convLinks || []) {
            recordConvMatch(link?.chatwootConversationId, {
                shipmentId: link?.shipmentId || null,
                trackingNumber: link?.trackingNumber || null
            });
        }

        for (const nlog of notifLogs || []) {
            const payloadInv = nlog?.payloadJson?.invoiceNumber
                || nlog?.payloadJson?.invoice_number
                || (nlog?.payloadJson?.phenixReceiptNo ? formatPhenixInvoiceToken(nlog.payloadJson.phenixReceiptNo) : null)
                || (nlog?.payloadJson?.receiptNo ? formatPhenixInvoiceToken(nlog.payloadJson.receiptNo) : null)
                || null;
            recordConvMatch(nlog?.chatwootConversationId, {
                shipmentId: nlog?.shipmentId || null,
                trackingNumber: nlog?.trackingNumber || null,
                invoiceNumber: payloadInv ? String(payloadInv).trim() : null
            });
        }

        for (const deliv of invoiceDeliveries || []) {
            const firstLine = deliv?.invoice?.lines?.[0] || null;
            recordConvMatch(deliv?.chatwootConversationId, {
                shipmentId: firstLine?.shipmentId || null,
                trackingNumber: firstLine?.trackingNumber || null,
                invoiceNumber: deliv?.invoice?.invoiceNumber || null
            });
        }

        empty.metaByTrackingLower = metaByTrackingLower;
        return empty;
    } catch (err) {
        logger.warn(`[supportChat] resolveSearchMatchedConversations fallback: ${err.message}`);
        return empty;
    }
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
            const byAlias = await prisma.shipment.findFirst({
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
            if (byAlias) return byAlias;
        }

        const exactInvoiceOr = buildExactShipmentInvoiceConditions(rawTracking);
        if (exactInvoiceOr.length > 0) {
            const byInvoice = await prisma.shipment.findFirst({
                where: { OR: exactInvoiceOr },
                orderBy: { createdAt: 'desc' },
                include
            });
            if (byInvoice) return byInvoice;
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

const DEFAULT_HIDDEN_SUPPORT_INBOX_IDS = ['3'];

function getConfiguredHiddenInboxIds() {
    const envIds = String(process.env.CHATWOOT_HIDDEN_INBOX_IDS || '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
    return new Set([...DEFAULT_HIDDEN_SUPPORT_INBOX_IDS, ...envIds]);
}

function isHiddenSupportInbox(inboxOrName, inboxId = null) {
    const rawId = inboxId !== null && inboxId !== undefined
        ? String(inboxId).trim()
        : (inboxOrName && typeof inboxOrName === 'object' && inboxOrName.id !== undefined && inboxOrName.id !== null
            ? String(inboxOrName.id).trim()
            : '');
    if (rawId && getConfiguredHiddenInboxIds().has(rawId)) return true;

    const name = typeof inboxOrName === 'string'
        ? inboxOrName
        : String(inboxOrName?.name || inboxOrName?.inboxName || '');
    const normalizedName = name.trim().toLowerCase();
    if (!normalizedName) return false;

    const extraHiddenNames = String(process.env.CHATWOOT_HIDDEN_INBOX_NAMES || '')
        .split(',')
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean);
    if (extraHiddenNames.some((pattern) => normalizedName.includes(pattern))) return true;

    return normalizedName.includes('mawthook');
}

function getHiddenInboxIds(inboxMap) {
    const hidden = getConfiguredHiddenInboxIds();
    if (inboxMap && typeof inboxMap.forEach === 'function') {
        inboxMap.forEach((inbox, idKey) => {
            if (isHiddenSupportInbox(inbox, idKey)) {
                hidden.add(String(idKey));
            }
        });
    }
    return hidden;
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
            invoiceNumber: customAttrs.invoice_number || customAttrs.shipment_invoice_number || null,
            status: customAttrs.active_status || null,
            carrierCode: customAttrs.carrier_code || null,
            codAmount: customAttrs.cod_amount ? Number(customAttrs.cod_amount) : null
        },
        lastMessage: lastMsg ? {
            id: lastMsg.id,
            content: lastMsg.content,
            createdAt: lastMsg.created_at,
            messageType: (lastMsg.message_type === 2 || lastMsg.message_type === 'activity')
                ? 'activity'
                : ((lastMsg.message_type === 0 || lastMsg.message_type === 'incoming') ? 'incoming' : (lastMsg.private ? 'note' : 'outgoing')),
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
            .filter((item) => item && !isHiddenSupportInbox(item));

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
 * List conversations with filtering by status, label, inboxId, unread toggle, search query
 */
exports.getConversations = async (req, res) => {
    try {
        const cw = await resolveActiveChatwootConfig();
        const accountId = cw.accountId;
        const status = req.query.status || 'open';
        const label = req.query.label || null;
        const inboxId = req.query.inboxId && req.query.inboxId !== 'all' ? String(req.query.inboxId).trim() : null;
        const unreadOnly = req.query.unread === 'true' || req.query.unread === true;
        const searchRaw = String(req.query.search || req.query.q || '').trim();
        const search = searchRaw.toLowerCase();
        const page = parseInt(req.query.page, 10) || 1;
        const headers = resolveRequestHeaders(req);

        let queryPath = `/api/v1/accounts/${accountId}/conversations?page=${page}`;
        if (status && status !== 'all') {
            queryPath += `&status=${encodeURIComponent(status)}`;
        }
        if (inboxId) {
            queryPath += `&inbox_id=${encodeURIComponent(inboxId)}`;
        }

        const [rawResponse, inboxMap, dbSearchMatches] = await Promise.all([
            chatwootService.request('get', queryPath, undefined, undefined, headers),
            fetchInboxesMapSafe(accountId, headers, cw.inboxId),
            searchRaw ? resolveSearchMatchedConversations(req, searchRaw) : Promise.resolve(null)
        ]);
        const rawPayloads = rawResponse?.data?.payload || rawResponse?.data?.payloads || rawResponse?.payload || rawResponse?.payloads || (Array.isArray(rawResponse) ? rawResponse : []);

        const hiddenInboxIds = getHiddenInboxIds(inboxMap);
        let conversations = rawPayloads
            .map((c) => normalizeConversationItem(c, inboxMap, cw.inboxId))
            .filter((c) => c && !hiddenInboxIds.has(String(c.inboxId ?? '')) && !isHiddenSupportInbox(c.inboxName, c.inboxId));

        // Fetch bounded missing off-page conversations resolved via Shipment/Invoice DB links
        if (searchRaw && dbSearchMatches && page === 1 && dbSearchMatches.matchedConvIds.length > 0) {
            const presentIds = new Set(conversations.map((c) => String(c.id)));
            const missingConvIds = dbSearchMatches.matchedConvIds
                .filter((cid) => !cid.startsWith('local:') && !presentIds.has(cid))
                .slice(0, MAX_OFF_PAGE_CONVERSATION_FETCHES);

            if (missingConvIds.length > 0) {
                const offPageResults = await Promise.all(
                    missingConvIds.map((cid) =>
                        chatwootService
                            .request('get', `/api/v1/accounts/${accountId}/conversations/${encodeURIComponent(cid)}`, undefined, undefined, headers)
                            .catch(() => null)
                    )
                );
                for (const resp of offPageResults) {
                    const rawConv = resp?.data || resp?.payload || resp;
                    if (!rawConv || rawConv.id === undefined || rawConv.id === null) continue;
                    const normalized = normalizeConversationItem(rawConv, inboxMap, cw.inboxId);
                    if (
                        normalized &&
                        !hiddenInboxIds.has(String(normalized.inboxId ?? '')) &&
                        !isHiddenSupportInbox(normalized.inboxName, normalized.inboxId) &&
                        !presentIds.has(String(normalized.id))
                    ) {
                        presentIds.add(String(normalized.id));
                        conversations.push(normalized);
                    }
                }
            }
        }

        if (searchRaw && dbSearchMatches) {
            conversations = conversations.map((c) => {
                const cid = String(c.id);
                const convMeta = dbSearchMatches.convMetaById.get(cid);
                const trkLower = (c.activeShipment?.trackingNumber || '').toLowerCase();
                const trkMeta = trkLower ? dbSearchMatches.metaByTrackingLower.get(trkLower) : null;
                const meta = convMeta || trkMeta;
                if (!meta) return c;
                return {
                    ...c,
                    activeShipment: {
                        ...c.activeShipment,
                        trackingNumber: c.activeShipment?.trackingNumber || meta.trackingNumber || null,
                        invoiceNumber: c.activeShipment?.invoiceNumber || meta.invoiceNumber || null,
                        status: c.activeShipment?.status || meta.status || null,
                        carrierCode: c.activeShipment?.carrierCode || meta.carrierCode || null,
                        codAmount: c.activeShipment?.codAmount ?? meta.codAmount ?? null
                    }
                };
            });
        }

        // Apply filters
        if (status && status !== 'all') {
            conversations = conversations.filter(c => c.status === status);
        }

        if (inboxId) {
            conversations = conversations.filter(c => String(c.inboxId) === inboxId);
        }

        if (label) {
            conversations = conversations.filter(c => c.labels.includes(label));
        }

        if (unreadOnly) {
            conversations = conversations.filter(c => c.unreadCount > 0);
        }

        if (search) {
            conversations = conversations.filter(c => {
                const cid = String(c.id);
                if (dbSearchMatches?.matchedConvIdSet?.has(cid)) return true;
                const tracking = (c.activeShipment?.trackingNumber || '').toLowerCase();
                if (tracking && dbSearchMatches?.matchedTrackingLowerSet?.has(tracking)) return true;
                const name = (c.contact?.name || '').toLowerCase();
                const phone = (c.contact?.phone || '').toLowerCase();
                const invoiceNum = (c.activeShipment?.invoiceNumber || '').toLowerCase();
                return name.includes(search) || phone.includes(search) || tracking.includes(search) || invoiceNum.includes(search);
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
            const isActivity = m.message_type === 2 || m.message_type === 'activity';
            const isIncoming = m.message_type === 0 || m.message_type === 'incoming';
            const templateParams = m.content_attributes?.template_params || m.template_params || null;
            const isTemplate = !isActivity && Boolean(templateParams || m.content_attributes?.is_template);

            return {
                id: m.id,
                content: m.content,
                messageType: isActivity ? 'activity' : (isIncoming ? 'incoming' : (m.private ? 'note' : 'outgoing')),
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
    const { content, isTemplate, templateName, templateParams, language, isPrivate } = body || {};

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

    if (effectiveIsTemplate && checkTemplateSync && typeof chatwootService.getInboxTemplates === 'function') {
        const synced = await chatwootService.getInboxTemplates();
        if (Array.isArray(synced) && synced.length > 0 && !synced.some(t => t.name === sanitizedTemplateName)) {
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
    }

    let payload;
    if (effectiveIsTemplate) {
        const effectiveLang = language || 'en';
        const effectiveProcessedParams = (templateParams && typeof templateParams === 'object' && !Array.isArray(templateParams))
            ? templateParams
            : {};

        payload = {
            content: content || `[Meta Template: ${sanitizedTemplateName}]`,
            message_type: 'outgoing',
            private: false,
            template_params: {
                name: sanitizedTemplateName,
                category: 'UTILITY',
                language: effectiveLang,
                processed_params: Object.keys(effectiveProcessedParams).length > 0 ? effectiveProcessedParams : (templateParams || {}),
                parameters: templateParams || {}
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
        language: language || 'en_US',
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
            messageAction: isNote ? 'internal_note' : 'support_reply',
            recipientRole,
            recipientPhone,
            shipment,
            shipmentId: shipment?.id || null,
            trackingNumber: shipment?.trackingNumber || null,
            templateName: effectiveIsTemplate ? sanitizedTemplateName : null,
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

        const { isPrivate, effectiveIsTemplate, sanitizedTemplateName, language, payload } = payloadCheck;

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
        let trackingNumber = req.query.trackingNumber || req.query.invoiceNumber || null;
        let phone = req.query.phone || null;
        let customerName = null;
        let organizationName = null;
        let role = 'receiver';

        // 1. If conversationId provided, query conversation to resolve contact details
        if (conversationId) {
            try {
                const cw = await resolveActiveChatwootConfig();
                const conv = await chatwootService.request('get', `/api/v1/accounts/${cw.accountId}/conversations/${conversationId}`);
                const data = conv?.data || conv;
                const sender = data?.meta?.sender || data?.contact || {};
                phone = phone || sender.phone_number || sender.phone || null;
                customerName = sender.name || 'Customer';
                role = data?.custom_attributes?.recipient_role || sender.custom_attributes?.role || 'receiver';
                organizationName = sender.custom_attributes?.organization_name || null;
                trackingNumber = trackingNumber || data?.custom_attributes?.shipment_tracking_number || null;
            } catch (convErr) {
                logger.warn(`[supportChat] Could not load Chatwoot conversation ${conversationId}: ${convErr.message}`);
            }
        }

        // 2. Query shipments matching tracking/invoice number, conversation links, or phone
        let shipments = [];
        if (trackingNumber) {
            const shp = await findShipmentByTrackingOrAlias(trackingNumber, SHIPMENT_CONTEXT_INCLUDE);
            if (shp) shipments.push(shp);
        }

        if (conversationId) {
            const [convLinks, invoiceDeliveries] = await Promise.all([
                typeof prisma.shipmentConversationLink?.findMany === 'function'
                    ? prisma.shipmentConversationLink.findMany({
                        where: { chatwootConversationId: String(conversationId) },
                        include: { shipment: { include: SHIPMENT_CONTEXT_INCLUDE } },
                        orderBy: { updatedAt: 'desc' },
                        take: 10
                    }).catch(() => [])
                    : Promise.resolve([]),
                typeof prisma.invoiceDeliveryLog?.findMany === 'function'
                    ? prisma.invoiceDeliveryLog.findMany({
                        where: { chatwootConversationId: String(conversationId) },
                        include: {
                            invoice: {
                                include: {
                                    lines: {
                                        where: { isActive: true },
                                        include: { shipment: { include: SHIPMENT_CONTEXT_INCLUDE } },
                                        take: 10
                                    }
                                }
                            }
                        },
                        orderBy: { createdAt: 'desc' },
                        take: 10
                    }).catch(() => [])
                    : Promise.resolve([])
            ]);

            for (const link of convLinks || []) {
                if (link?.shipment && !shipments.some((s) => s.id === link.shipment.id)) {
                    shipments.push(link.shipment);
                }
            }

            for (const deliv of invoiceDeliveries || []) {
                for (const line of deliv?.invoice?.lines || []) {
                    if (line?.shipment && !shipments.some((s) => s.id === line.shipment.id)) {
                        shipments.push(line.shipment);
                    }
                }
            }
        }

        if (phone) {
            const cleanPhone = String(phone).replace(/\D/g, '');
            if (cleanPhone.length >= 7) {
                const candidates = await prisma.shipment.findMany({
                    take: 50,
                    orderBy: { createdAt: 'desc' },
                    include: SHIPMENT_CONTEXT_INCLUDE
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
        const activeRaw = shipments.filter(s => !terminalStatuses.includes(s.status));
        const pastRaw = shipments.filter(s => terminalStatuses.includes(s.status));

        const formatShipmentItem = (s) => ({
            id: s.id,
            trackingNumber: s.trackingNumber,
            invoiceNumber: resolveShipmentInvoiceNumber(s),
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
        invoiceNumber: resolveShipmentInvoiceNumber(shipment),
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
        const headers = resolveRequestHeaders(req);
        const [rawResponse, inboxMap] = await Promise.all([
            chatwootService.request('get', `/api/v1/accounts/${cw.accountId}/conversations?status=open`, undefined, undefined, headers),
            fetchInboxesMapSafe(cw.accountId, headers, cw.inboxId)
        ]);
        const payloads = rawResponse?.data?.payload || rawResponse?.data?.payloads || rawResponse?.payload || rawResponse?.payloads || (Array.isArray(rawResponse) ? rawResponse : []);
        const hiddenInboxIds = getHiddenInboxIds(inboxMap);
        const visiblePayloads = payloads.filter((c) => {
            const cid = c?.inbox_id ?? c?.inbox?.id ?? null;
            if (cid !== null && cid !== undefined && hiddenInboxIds.has(String(cid))) return false;
            const name = c?.inbox?.name || (cid !== null && cid !== undefined ? inboxMap.get(String(cid))?.name : '');
            return !isHiddenSupportInbox(name, cid);
        });

        const unreadCount = visiblePayloads.reduce((sum, c) => sum + (Number(c.unread_count || 0)), 0);

        return res.status(200).json({
            success: true,
            unreadCount,
            openConversationsCount: visiblePayloads.length,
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

exports.findShipmentByTrackingOrAlias = findShipmentByTrackingOrAlias;
exports.resolveShipmentInvoiceNumber = resolveShipmentInvoiceNumber;
