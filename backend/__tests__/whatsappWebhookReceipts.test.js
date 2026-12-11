const crypto = require('crypto');
const { createMockRes } = require('../testUtils');

jest.mock('../src/config/database', () => ({
    prisma: {
        whatsAppConfig: {
            findFirst: jest.fn()
        },
        shipmentNotificationLog: {
            findMany: jest.fn(),
            update: jest.fn()
        },
        whatsAppReceiptEvent: {
            findUnique: jest.fn(),
            create: jest.fn()
        }
    }
}));

jest.mock('../src/services/systemSettings.service', () => ({
    getSystemSettings: jest.fn()
}));

jest.mock('../src/services/chatwootNotificationService', () => ({}));
jest.mock('../src/controllers/shipment.helpers', () => ({}));
jest.mock('../src/services/supportEvents', () => ({
    broadcastUnreadUpdate: jest.fn()
}));
jest.mock('axios', () => ({
    post: jest.fn(() => Promise.resolve({ data: {} }))
}));
jest.mock('../src/utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
}));

const { prisma } = require('../src/config/database');
const { getSystemSettings } = require('../src/services/systemSettings.service');
const config = require('../src/config/config');
const whatsappWebhookController = require('../src/controllers/whatsappWebhook.controller');
const integrationController = require('../src/controllers/integration.controller');
const whatsappReceiptService = require('../src/services/whatsappReceipt.service');

describe('WhatsApp Webhook Auth & Monotonic Receipt State Machine', () => {
    const META_SECRET = 'meta-app-secret-test-123';
    const SERVICE_SECRET = 'microservice-webhook-secret-456';
    const CHATWOOT_SECRET = 'chatwoot-webhook-secret-789';

    beforeEach(() => {
        jest.clearAllMocks();
        delete process.env.WHATSAPP_META_APP_SECRET;
        delete process.env.WHATSAPP_WEBHOOK_SECRET;
        delete process.env.WHATSAPP_EVOLUTION_API_KEY;
        delete process.env.ADMIN_TOKEN;

        prisma.whatsAppConfig.findFirst.mockResolvedValue(null);
        prisma.whatsAppReceiptEvent.findUnique.mockResolvedValue(null);
        prisma.whatsAppReceiptEvent.create.mockImplementation(async ({ data }) => ({ id: 'evt-1', ...data }));
        prisma.shipmentNotificationLog.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }));

        getSystemSettings.mockReturnValue({
            whatsapp: {
                metaAppSecret: META_SECRET,
                webhookSecret: SERVICE_SECRET,
                serviceUrl: 'https://msg.target-kw.com'
            }
        });

        config.chatwoot = {
            webhookSecret: CHATWOOT_SECRET,
            accountId: '1'
        };
    });

    function buildMetaPayload(statusObj) {
        return {
            object: 'whatsapp_business_account',
            entry: [{
                changes: [{
                    value: {
                        metadata: { phone_number_id: 'pn-1', display_phone_number: '96596749435' },
                        statuses: [statusObj]
                    }
                }]
            }]
        };
    }

    function signMeta(rawBody, secret = META_SECRET) {
        return `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    }

    function signChatwoot(rawBody, secret = CHATWOOT_SECRET) {
        return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    }

    describe('Fail-closed webhook authentication (401 + zero DB mutations)', () => {
        it('rejects Meta webhook with invalid HMAC signature and performs zero DB mutations', async () => {
            const payload = buildMetaPayload({ id: 'wamid.1', status: 'delivered', timestamp: '1763632800' });
            const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
            const req = {
                headers: { 'x-hub-signature-256': signMeta(rawBody, 'wrong-secret') },
                rawBody,
                body: payload
            };
            const res = createMockRes();

            await whatsappWebhookController.handleWebhookEvent(req, res);

            expect(res.status).toHaveBeenCalledWith(401);
            expect(prisma.shipmentNotificationLog.findMany).not.toHaveBeenCalled();
            expect(prisma.shipmentNotificationLog.update).not.toHaveBeenCalled();
            expect(prisma.whatsAppReceiptEvent.create).not.toHaveBeenCalled();
        });

        it('rejects Meta webhook when req.rawBody is missing even if signature header is present', async () => {
            const payload = buildMetaPayload({ id: 'wamid.2', status: 'delivered', timestamp: '1763632800' });
            const req = {
                headers: { 'x-hub-signature-256': signMeta(JSON.stringify(payload)) },
                rawBody: undefined,
                body: payload
            };
            const res = createMockRes();

            await whatsappWebhookController.handleWebhookEvent(req, res);

            expect(res.status).toHaveBeenCalledWith(401);
            expect(prisma.shipmentNotificationLog.findMany).not.toHaveBeenCalled();
            expect(prisma.shipmentNotificationLog.update).not.toHaveBeenCalled();
            expect(prisma.whatsAppReceiptEvent.create).not.toHaveBeenCalled();
        });

        it('rejects microservice/Evolution callbacks with invalid or hardcoded legacy secret (401, zero DB mutations)', async () => {
            const req = {
                headers: { 'x-whatsapp-webhook-secret': 'target-admin-secret-token-2026' },
                body: { messageId: 'msg-1', status: 'delivered' }
            };
            const res = createMockRes();

            await whatsappWebhookController.handleWebhookEvent(req, res);

            expect(res.status).toHaveBeenCalledWith(401);
            expect(prisma.shipmentNotificationLog.findMany).not.toHaveBeenCalled();
            expect(prisma.shipmentNotificationLog.update).not.toHaveBeenCalled();
            expect(prisma.whatsAppReceiptEvent.create).not.toHaveBeenCalled();
        });

        it('rejects Chatwoot webhook with invalid x-chatwoot-signature or missing secret (401, zero DB mutations)', async () => {
            const body = { event: 'message_updated', id: 'cw-1', status: 'delivered', account: { id: '1' } };
            const rawBody = JSON.stringify(body);

            const reqBadSig = {
                headers: { 'x-chatwoot-signature': signChatwoot(rawBody, 'bad-secret') },
                rawBody,
                body
            };
            const resBadSig = createMockRes();
            await integrationController.handleChatwootWebhook(reqBadSig, resBadSig);

            expect(resBadSig.status).toHaveBeenCalledWith(401);

            config.chatwoot = { webhookSecret: null, accountId: '1' };
            const reqNoSecret = {
                headers: { 'x-chatwoot-signature': signChatwoot(rawBody, 'any') },
                rawBody,
                body
            };
            const resNoSecret = createMockRes();
            await integrationController.handleChatwootWebhook(reqNoSecret, resNoSecret);

            expect(resNoSecret.status).toHaveBeenCalledWith(401);
            expect(prisma.shipmentNotificationLog.findMany).not.toHaveBeenCalled();
            expect(prisma.shipmentNotificationLog.update).not.toHaveBeenCalled();
            expect(prisma.whatsAppReceiptEvent.create).not.toHaveBeenCalled();
        });
    });

    describe('Authenticated receipt processing & timestamps', () => {
        it('accepts valid Meta rawBody HMAC, updates receiptState + deliveredAt, and records redacted WhatsAppReceiptEvent', async () => {
            const tsSec = 1763632800; // 2025-11-20T10:00:00.000Z
            const expectedDate = new Date(tsSec * 1000);
            const payload = buildMetaPayload({
                id: 'wamid.meta.1',
                status: 'delivered',
                timestamp: String(tsSec),
                recipient_id: '+96599112233'
            });
            const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');

            prisma.shipmentNotificationLog.findMany.mockResolvedValue([{
                id: 'log-meta-1',
                trackingNumber: 'TRK-100',
                status: 'SENT',
                receiptState: 'ACCEPTED',
                acceptedAt: new Date('2025-11-20T09:59:00.000Z'),
                providerMessageId: 'wamid.meta.1',
                chatwootMessageId: null,
                responseJson: {}
            }]);

            const req = {
                headers: { 'x-hub-signature-256': signMeta(rawBody) },
                rawBody,
                body: payload
            };
            const res = createMockRes();

            await whatsappWebhookController.handleWebhookEvent(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            expect(prisma.shipmentNotificationLog.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'log-meta-1' },
                    data: expect.objectContaining({
                        status: 'DELIVERED',
                        receiptState: 'DELIVERED',
                        deliveredAt: expectedDate
                    })
                })
            );
            expect(prisma.whatsAppReceiptEvent.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        notificationLogId: 'log-meta-1',
                        provider: 'META',
                        providerMessageId: 'wamid.meta.1',
                        chatwootMessageId: null,
                        normalizedState: 'DELIVERED',
                        applied: true,
                        sourceWebhook: 'META',
                        payloadRedacted: expect.objectContaining({
                            recipient_id: '****2233'
                        })
                    })
                })
            );
        });

        it('accepts valid microservice secret and updates receiptState to READ', async () => {
            const ts = '2026-11-20T12:00:00.000Z';
            prisma.shipmentNotificationLog.findMany.mockResolvedValue([{
                id: 'log-svc-1',
                trackingNumber: 'TRK-200',
                status: 'DELIVERED',
                receiptState: 'DELIVERED',
                deliveredAt: new Date('2026-11-20T11:55:00.000Z'),
                providerMessageId: 'msg-svc-1',
                responseJson: { deliveredAt: '2026-11-20T11:55:00.000Z' }
            }]);

            const req = {
                headers: { 'x-whatsapp-webhook-secret': SERVICE_SECRET },
                body: { messageId: 'msg-svc-1', status: 'read', timestamp: ts }
            };
            const res = createMockRes();

            await whatsappWebhookController.handleWebhookEvent(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            expect(prisma.shipmentNotificationLog.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'log-svc-1' },
                    data: expect.objectContaining({
                        status: 'READ',
                        receiptState: 'READ',
                        readAt: new Date(ts),
                        deliveredAt: new Date('2026-11-20T11:55:00.000Z')
                    })
                })
            );
        });

        it('accepts valid Chatwoot callback and updates receiptState, timestamps, and separate chatwootMessageId', async () => {
            const deliveredAt = '2026-11-20T10:00:00.000Z';
            prisma.shipmentNotificationLog.findMany.mockResolvedValue([{
                id: 'log-cw-1',
                status: 'SUBMITTED',
                receiptState: 'ACCEPTED',
                chatwootMessageId: 'cw-100',
                providerMessageId: null,
                responseJson: {}
            }]);

            const body = {
                event: 'message_updated',
                id: 'cw-100',
                source_id: 'wamid.cw.100',
                status: 'delivered',
                updated_at: deliveredAt,
                account: { id: '1' }
            };
            const rawBody = JSON.stringify(body);
            const req = {
                headers: { 'x-chatwoot-signature': signChatwoot(rawBody) },
                rawBody,
                body
            };
            const res = createMockRes();

            await integrationController.handleChatwootWebhook(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            expect(prisma.shipmentNotificationLog.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'log-cw-1' },
                    data: expect.objectContaining({
                        status: 'DELIVERED',
                        receiptState: 'DELIVERED',
                        deliveredAt: new Date(deliveredAt),
                        providerMessageId: 'wamid.cw.100'
                    })
                })
            );
            expect(prisma.whatsAppReceiptEvent.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        notificationLogId: 'log-cw-1',
                        provider: 'CHATWOOT',
                        providerMessageId: 'wamid.cw.100',
                        chatwootMessageId: 'cw-100',
                        normalizedState: 'DELIVERED',
                        applied: true,
                        sourceWebhook: 'CHATWOOT'
                    })
                })
            );
        });
    });

    describe('Monotonicity, idempotency, historical evidence & error propagation', () => {
        it('ignores duplicate receipts with matching idempotencyHash without mutating ShipmentNotificationLog', async () => {
            const payload = buildMetaPayload({ id: 'wamid.dup.1', status: 'delivered', timestamp: '1763632800' });
            const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');

            prisma.whatsAppReceiptEvent.findUnique.mockResolvedValue({
                id: 'existing-evt-1',
                applied: true
            });

            const req = {
                headers: { 'x-hub-signature-256': signMeta(rawBody) },
                rawBody,
                body: payload
            };
            const res = createMockRes();

            await whatsappWebhookController.handleWebhookEvent(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            expect(prisma.shipmentNotificationLog.findMany).not.toHaveBeenCalled();
            expect(prisma.shipmentNotificationLog.update).not.toHaveBeenCalled();
            expect(prisma.whatsAppReceiptEvent.create).not.toHaveBeenCalled();
        });

        it('never downgrades DELIVERED -> ACCEPTED/SENT or READ -> DELIVERED, and preserves deliveredAt/readAt', async () => {
            const existingDeliveredAt = new Date('2026-11-20T10:00:00.000Z');
            const existingReadAt = new Date('2026-11-20T10:05:00.000Z');

            // 1. DELIVERED -> SENT (ACCEPTED)
            prisma.shipmentNotificationLog.findMany.mockResolvedValueOnce([{
                id: 'log-mono-1',
                status: 'DELIVERED',
                receiptState: 'DELIVERED',
                deliveredAt: existingDeliveredAt,
                responseJson: { deliveredAt: existingDeliveredAt.toISOString() }
            }]);

            const res1 = await whatsappReceiptService.processReceiptEvent({
                provider: 'META',
                providerMessageId: 'wamid.mono.1',
                rawStatus: 'sent',
                eventTimestamp: '2026-11-20T10:10:00.000Z',
                sourceWebhook: 'META'
            });

            expect(res1.applied).toBe(false);
            expect(res1.ignoredReason).toBe('DOWNGRADE_FROM_DELIVERED');
            expect(prisma.shipmentNotificationLog.update).not.toHaveBeenCalled();

            // 2. READ -> DELIVERED
            prisma.shipmentNotificationLog.findMany.mockResolvedValueOnce([{
                id: 'log-mono-2',
                status: 'READ',
                receiptState: 'READ',
                deliveredAt: existingDeliveredAt,
                readAt: existingReadAt,
                responseJson: {
                    deliveredAt: existingDeliveredAt.toISOString(),
                    readAt: existingReadAt.toISOString()
                }
            }]);

            const res2 = await whatsappReceiptService.processReceiptEvent({
                provider: 'META',
                providerMessageId: 'wamid.mono.2',
                rawStatus: 'delivered',
                eventTimestamp: '2026-11-20T10:15:00.000Z',
                sourceWebhook: 'META'
            });

            expect(res2.applied).toBe(false);
            expect(res2.ignoredReason).toBe('DOWNGRADE_FROM_READ');
            expect(prisma.shipmentNotificationLog.update).not.toHaveBeenCalled();
        });

        it('leaves missing historical evidence as UNKNOWN and never derives sentAt from createdAt', async () => {
            const historicalLog = {
                id: 'log-hist-1',
                status: 'submitted',
                receiptState: 'UNKNOWN',
                sentAt: null,
                acceptedAt: null,
                deliveredAt: null,
                readAt: null,
                failedAt: null,
                createdAt: new Date('2026-01-01T00:00:00.000Z'),
                responseJson: null
            };

            expect(whatsappReceiptService.deriveEffectiveReceiptState(historicalLog)).toBe('UNKNOWN');

            prisma.shipmentNotificationLog.findMany.mockResolvedValue([historicalLog]);
            await whatsappReceiptService.processReceiptEvent({
                provider: 'META',
                providerMessageId: 'wamid.hist.1',
                rawStatus: 'delivered',
                eventTimestamp: '2026-11-20T10:00:00.000Z',
                sourceWebhook: 'META'
            });

            const updateCall = prisma.shipmentNotificationLog.update.mock.calls[0][0];
            expect(updateCall.data.sentAt).toBeUndefined();
            expect(updateCall.data.receiptState).toBe('DELIVERED');
        });

        it('returns HTTP 500 when DB persistence fails so provider retries instead of silently swallowing errors', async () => {
            const payload = buildMetaPayload({ id: 'wamid.err.1', status: 'delivered', timestamp: '1763632800' });
            const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');

            prisma.shipmentNotificationLog.findMany.mockRejectedValue(new Error('DB connection lost'));

            const req = {
                headers: { 'x-hub-signature-256': signMeta(rawBody) },
                rawBody,
                body: payload
            };
            const res = createMockRes();

            await whatsappWebhookController.handleWebhookEvent(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ ok: false, error: 'Failed to process webhook receipt' });
        });
    });
});
