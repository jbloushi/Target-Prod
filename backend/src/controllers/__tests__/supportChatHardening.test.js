process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.JWT_SECRET = 'test_jwt_secret_hardening';
process.env.CHATWOOT_ENABLED = 'true';
process.env.CHATWOOT_ACCOUNT_ID = '1';
process.env.CHATWOOT_INBOX_ID = '2';
process.env.CHATWOOT_BASE_URL = 'https://inbox.mawthook.io';
process.env.CHATWOOT_API_ACCESS_TOKEN = 'platform_root_token';
process.env.CHATWOOT_WEBHOOK_SECRET = 'cw_webhook_secret_test';

const crypto = require('crypto');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../../server');
const { prisma } = require('../../config/database');
const chatwootService = require('../../services/chatwootNotificationService');
const whatsappPolicyEngine = require('../../services/whatsappPolicyEngine.service');
const whatsappReceiptService = require('../../services/whatsappReceipt.service');
const supportEvents = require('../../services/supportEvents');
const supportChatController = require('../supportChat.controller');
const fieldEncryption = require('../../utils/fieldEncryption');

function signChatwootWebhook(payloadObj, secret = process.env.CHATWOOT_WEBHOOK_SECRET) {
    const raw = JSON.stringify(payloadObj);
    const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    return { raw, sig };
}

describe('Support Chat & Canonical Party Conversation Hardening', () => {
    let staffUser;
    let staffToken;
    let noTokenStaffUser;
    let noTokenStaffToken;
    let orgManagerUser;
    let orgManagerToken;
    let sampleShipment;

    beforeEach(() => {
        jest.restoreAllMocks();
        jest.clearAllMocks();

        const encryptedToken = JSON.stringify(fieldEncryption.encrypt('agent_cw_pat_inbox2'));

        staffUser = {
            id: 'staff-01',
            email: 'staff01@target-kw.com',
            name: 'Staff Agent',
            role: 'staff',
            active: true,
            chatwootAccessToken: encryptedToken,
            organizationId: 'org-internal'
        };

        noTokenStaffUser = {
            id: 'staff-02',
            email: 'staff02@target-kw.com',
            name: 'No Token Staff',
            role: 'staff',
            active: true,
            chatwootAccessToken: null,
            organizationId: 'org-internal'
        };

        orgManagerUser = {
            id: 'org-mgr-01',
            email: 'mgr@other-org.com',
            name: 'Other Org Manager',
            role: 'org_manager',
            active: true,
            organizationId: 'org-other'
        };

        staffToken = jwt.sign({ id: staffUser.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
        noTokenStaffToken = jwt.sign({ id: noTokenStaffUser.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
        orgManagerToken = jwt.sign({ id: orgManagerUser.id }, process.env.JWT_SECRET, { expiresIn: '1h' });

        sampleShipment = {
            id: 'shp-hard-01',
            trackingNumber: 'TRK-9001',
            dhlTrackingNumber: '9001',
            status: 'out_for_delivery',
            carrierCode: 'DGR',
            organizationId: 'org-client-01',
            userId: 'client-user-01',
            price: 10,
            remainingBalance: 5,
            codAmount: 0,
            origin: { contactPerson: 'Sender Co', phone: '+96550001111', city: 'Kuwait City', country: 'KW' },
            destination: { contactPerson: 'Receiver Person', phone: '+96599112233', city: 'Hawally', country: 'KW' },
            organization: { id: 'org-client-01', name: 'Client Co', whatsappNotificationsEnabled: true },
            user: { id: 'client-user-01', name: 'Client User', phone: '+96550001111' },
            notificationLogs: [],
            conversationLinks: []
        };

        jest.spyOn(prisma.user, 'findUnique').mockImplementation(async ({ where }) => {
            if (where.id === staffUser.id) return staffUser;
            if (where.id === noTokenStaffUser.id) return noTokenStaffUser;
            if (where.id === orgManagerUser.id) return orgManagerUser;
            return null;
        });

        jest.spyOn(prisma.shipment, 'findUnique').mockImplementation(async ({ where }) => {
            if (where.trackingNumber === sampleShipment.trackingNumber) return sampleShipment;
            return null;
        });

        jest.spyOn(prisma.shipment, 'findFirst').mockImplementation(async ({ where }) => {
            const ors = where?.OR || [];
            const matched = ors.some((c) =>
                c.trackingNumber === sampleShipment.trackingNumber ||
                c.dhlTrackingNumber === sampleShipment.dhlTrackingNumber ||
                c.trackingNumber === '9001'
            );
            return matched ? sampleShipment : null;
        });

        jest.spyOn(chatwootService, 'refreshDbCredentialsIfNeeded').mockResolvedValue();
        chatwootService.getChatwootConfig = jest.fn().mockReturnValue({
            accountId: '1',
            inboxId: '2',
            expectedSenderInboxId: '2'
        });

        jest.spyOn(whatsappPolicyEngine, 'evaluatePolicy').mockResolvedValue({
            allowed: true,
            outcome: 'ALLOW',
            reasonCode: 'ALLOWED',
            reason: 'Allowed'
        });
    });

    afterAll(() => {
        supportChatController.resetSseClients();
    });

    describe('1. Party summaries & read-only canonical conversation resolution', () => {
        it('GET /shipments/:trackingNumber/conversations returns party summaries & supports alias lookup', async () => {
            chatwootService.resolveShipmentPartySummaries = jest.fn().mockResolvedValue({
                accountId: '1',
                activeInboxId: '2',
                defaultRole: 'sender',
                sameContact: false,
                parties: {
                    sender: { role: 'sender', name: 'Sender Co', phone: '+96550001111', phoneMasked: '+965****1111', hasPhone: true, exists: true, conversationId: 210, contactId: 10, inboxId: '2', unreadCount: 1, status: 'open', lastMessageAt: null },
                    receiver: { role: 'receiver', name: 'Receiver Person', phone: '+96599112233', phoneMasked: '+965****2233', hasPhone: true, exists: false, conversationId: null, contactId: null, inboxId: '2', unreadCount: 0, status: null, lastMessageAt: null }
                }
            });

            const res = await request(app)
                .get('/api/support/shipments/9001/conversations')
                .set('Authorization', `Bearer ${staffToken}`);

            expect(res.status).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.trackingNumber).toBe('TRK-9001');
            expect(res.body.accountId).toBe('1');
            expect(res.body.activeInboxId).toBe('2');
            expect(res.body.defaultRole).toBe('sender');
            expect(res.body.parties.sender.conversationId).toBe(210);
            expect(res.body.parties.receiver.exists).toBe(false);
        });

        it('GET /shipments/:trackingNumber/conversation defaults to read-only (createIfMissing: false) and rejects invalid role', async () => {
            chatwootService.resolveShipmentPartySummaries = jest.fn().mockResolvedValue({
                accountId: '1',
                activeInboxId: '2',
                defaultRole: 'sender',
                sameContact: false,
                parties: { sender: { role: 'sender', exists: false }, receiver: { role: 'receiver', exists: false } }
            });
            chatwootService.resolveCanonicalConversationForParty = jest.fn().mockResolvedValue({
                partyRole: 'receiver',
                exists: false,
                created: false,
                accountId: '1',
                inboxId: '2',
                conversationId: null,
                conversation: null,
                contactId: null,
                contact: null,
                party: { role: 'receiver', name: 'Receiver Person', phone: '+96599112233', phoneMasked: '+965****2233', phoneHash: 'abc', hasPhone: true },
                windowStatus: { inside24hWindow: false, remainingSeconds: 0, expiresAt: null, lastIncomingTimestamp: null, reason: 'NO_INCOMING_MESSAGES' },
                link: null
            });

            const badRes = await request(app)
                .get('/api/support/shipments/TRK-9001/conversation?role=unknown')
                .set('Authorization', `Bearer ${staffToken}`);
            expect(badRes.status).toBe(400);
            expect(badRes.body.code).toBe('INVALID_PARTY_ROLE');

            const res = await request(app)
                .get('/api/support/shipments/TRK-9001/conversation?role=receiver')
                .set('Authorization', `Bearer ${staffToken}`);

            expect(res.status).toBe(200);
            expect(res.body.exists).toBe(false);
            expect(res.body.conversationId).toBeNull();
            expect(chatwootService.resolveShipmentPartySummaries).toHaveBeenCalledWith(
                expect.objectContaining({ requestHeaders: undefined })
            );
            expect(chatwootService.resolveCanonicalConversationForParty).toHaveBeenCalledWith(
                expect.objectContaining({ role: 'receiver', createIfMissing: false, requestHeaders: undefined })
            );
        });

        it('GET /shipments/:trackingNumber/conversation forwards legacyConversationId and legacyConversation when exists is false', async () => {
            chatwootService.resolveShipmentPartySummaries = jest.fn().mockResolvedValue({
                accountId: '1',
                activeInboxId: '2',
                defaultRole: 'sender',
                sameContact: false,
                parties: {
                    sender: { role: 'sender', exists: false, legacyConversationId: '651', legacyInboxId: '1' },
                    receiver: { role: 'receiver', exists: false }
                }
            });
            chatwootService.resolveCanonicalConversationForParty = jest.fn().mockResolvedValue({
                partyRole: 'sender',
                exists: false,
                created: false,
                accountId: '1',
                inboxId: '2',
                conversationId: null,
                conversation: null,
                legacyConversationId: '651',
                legacyConversation: {
                    id: 651,
                    inbox_id: 1,
                    status: 'open',
                    unread_count: 0,
                    labels: [],
                    meta: { sender: { id: 44, name: 'Sender Co', phone_number: '+96550001111' } }
                },
                contactId: 44,
                contact: { id: 44, name: 'Sender Co' },
                party: { role: 'sender', name: 'Sender Co', phone: '+96550001111', phoneMasked: '+965****1111', phoneHash: 'abc', hasPhone: true },
                windowStatus: null,
                link: null
            });

            const res = await request(app)
                .get('/api/support/shipments/TRK-9001/conversation?role=sender')
                .set('Authorization', `Bearer ${staffToken}`);

            expect(res.status).toBe(200);
            expect(res.body.exists).toBe(false);
            expect(res.body.conversationId).toBeNull();
            expect(res.body.legacyConversationId).toBe('651');
            expect(res.body.legacyConversation).toEqual(
                expect.objectContaining({
                    id: 651,
                    inboxId: 1
                })
            );
        });

        it('GET /shipments/:trackingNumber/conversation maps upstream Chatwoot errors honestly without local:* fallback', async () => {
            chatwootService.resolveShipmentPartySummaries = jest.fn().mockRejectedValue(
                Object.assign(new Error('Unauthorized'), { status: 401 })
            );

            const res = await request(app)
                .get('/api/support/shipments/TRK-9001/conversation?role=sender')
                .set('Authorization', `Bearer ${staffToken}`);

            expect(res.status).toBe(401);
            expect(res.body.success).toBe(false);
            expect(res.body.code).toBe('CHATWOOT_UNAUTHORIZED');
            expect(res.body.conversationId).toBeUndefined();
        });
    });

    describe('2. Lazy first-message creation & strict Inbox 2 / template / channel hardening', () => {
        it('POST /shipments/:trackingNumber/conversation/messages rejects free text when no thread exists BEFORE creating conversation', async () => {
            chatwootService.resolveCanonicalConversationForParty = jest.fn().mockResolvedValue({
                partyRole: 'receiver',
                exists: false,
                created: false,
                accountId: '1',
                inboxId: '2',
                conversationId: null,
                party: { role: 'receiver', phone: '+96599112233', hasPhone: true },
                windowStatus: { inside24hWindow: false, reason: 'NO_INCOMING_MESSAGES' }
            });

            const res = await request(app)
                .post('/api/support/shipments/TRK-9001/conversation/messages')
                .set('Authorization', `Bearer ${staffToken}`)
                .send({ role: 'receiver', content: 'Hello free text' });

            expect(res.status).toBe(400);
            expect(res.body.code).toBe('OUTSIDE_24H_WINDOW');
            expect(chatwootService.resolveCanonicalConversationForParty).toHaveBeenCalledTimes(1);
            expect(chatwootService.resolveCanonicalConversationForParty).toHaveBeenCalledWith(
                expect.objectContaining({ createIfMissing: false })
            );
        });

        it('POST /shipments/:trackingNumber/conversation/messages creates Inbox 2 conversation on valid synced template', async () => {
            jest.spyOn(chatwootService, 'getInboxTemplates').mockResolvedValue([
                { name: 'shipment_confirmation_2', language: 'en_US' }
            ]);
            chatwootService.resolveCanonicalConversationForParty = jest.fn()
                .mockResolvedValueOnce({
                    partyRole: 'receiver',
                    exists: false,
                    created: false,
                    accountId: '1',
                    inboxId: '2',
                    conversationId: null,
                    party: { role: 'receiver', phone: '+96599112233', hasPhone: true },
                    windowStatus: { inside24hWindow: false, reason: 'NO_INCOMING_MESSAGES' }
                })
                .mockResolvedValueOnce({
                    partyRole: 'receiver',
                    exists: true,
                    created: true,
                    accountId: '1',
                    inboxId: '2',
                    conversationId: 333,
                    conversation: { id: 333, inbox_id: 2, status: 'open', meta: { sender: { id: 9, name: 'Receiver Person', phone_number: '+96599112233' } } },
                    party: { role: 'receiver', phone: '+96599112233', hasPhone: true }
                });
            const sendSpy = jest.spyOn(chatwootService, 'sendMessage').mockResolvedValue({ id: 777, content: 'sent' });

            const res = await request(app)
                .post('/api/support/shipments/TRK-9001/conversation/messages')
                .set('Authorization', `Bearer ${staffToken}`)
                .send({
                    role: 'receiver',
                    isTemplate: true,
                    templateName: 'shipment_confirmation_2',
                    language: 'en_US',
                    templateParams: { body: { '1': 'TRK-9001' } }
                });

            expect(res.status).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.created).toBe(true);
            expect(res.body.conversationId).toBe(333);
            expect(res.body.partyRole).toBe('receiver');
            expect(sendSpy).toHaveBeenCalledWith(
                333,
                expect.objectContaining({ template_params: expect.objectContaining({ name: 'shipment_confirmation_2' }) }),
                expect.objectContaining({ userAccessToken: 'agent_cw_pat_inbox2', skipWindowCheck: true })
            );
        });

        it('POST /conversations/:id/messages rejects locked/inactive WhatsApp inbox with 403 INBOX_LOCKED', async () => {
            jest.spyOn(chatwootService, 'request').mockResolvedValue({
                id: 101,
                inbox_id: 1,
                inbox: { id: 1, channel_type: 'Channel::Whatsapp', reauthorization_required: true },
                meta: { channel: 'Channel::Whatsapp', sender: { phone_number: '+96599112233' } }
            });

            const res = await request(app)
                .post('/api/support/conversations/101/messages')
                .set('Authorization', `Bearer ${staffToken}`)
                .send({ content: 'Hi there' });

            expect(res.status).toBe(403);
            expect(res.body.code).toBe('INBOX_LOCKED');
        });

        it('POST /conversations/:id/messages rejects unsynced template with 422 TEMPLATE_NOT_SYNCED (no silent rewrite)', async () => {
            jest.spyOn(chatwootService, 'request').mockResolvedValue({
                id: 202,
                inbox_id: 2,
                inbox: { id: 2, channel_type: 'Channel::Whatsapp' },
                meta: { channel: 'Channel::Whatsapp', sender: { phone_number: '+96599112233' } }
            });
            jest.spyOn(chatwootService, 'getInboxTemplates').mockResolvedValue([
                { name: 'new_shipment_created', language: 'en' }
            ]);

            const res = await request(app)
                .post('/api/support/conversations/202/messages')
                .set('Authorization', `Bearer ${staffToken}`)
                .send({
                    isTemplate: true,
                    templateName: 'shipment_confirmation_2',
                    templateParams: { body: { '1': 'TRK-9001' } }
                });

            expect(res.status).toBe(422);
            expect(res.body.code).toBe('TEMPLATE_NOT_SYNCED');
        });

        it('POST /conversations/:id/messages skips 24h window check for non-WhatsApp channels (web_widget)', async () => {
            jest.spyOn(chatwootService, 'request').mockResolvedValue({
                id: 205,
                inbox_id: 5,
                inbox: { id: 5, channel_type: 'Channel::WebWidget' },
                meta: { channel: 'Channel::WebWidget', sender: { name: 'Web Visitor' } }
            });
            const winSpy = jest.spyOn(chatwootService, 'checkCustomer24hWindow');
            const sendSpy = jest.spyOn(chatwootService, 'sendMessage').mockResolvedValue({ id: 888, content: 'Web reply' });

            const res = await request(app)
                .post('/api/support/conversations/205/messages')
                .set('Authorization', `Bearer ${staffToken}`)
                .send({ content: 'Web reply' });

            expect(res.status).toBe(201);
            expect(winSpy).not.toHaveBeenCalled();
            expect(sendSpy).toHaveBeenCalledTimes(1);
        });

        it('GET /conversations/:id/messages avoids double /messages fetch when incoming message is on page 1', async () => {
            const reqSpy = jest.spyOn(chatwootService, 'request').mockResolvedValue({
                payload: [
                    { id: 1, content: 'hi', message_type: 0, created_at: Math.floor(Date.now() / 1000) - 60 }
                ]
            });
            const winSpy = jest.spyOn(chatwootService, 'checkCustomer24hWindow').mockResolvedValue({
                inside24hWindow: true,
                remainingSeconds: 86340
            });

            const res = await request(app)
                .get('/api/support/conversations/202/messages')
                .set('Authorization', `Bearer ${staffToken}`);

            expect(res.status).toBe(200);
            expect(reqSpy).toHaveBeenCalledTimes(1);
            expect(winSpy).toHaveBeenCalledWith('202', expect.objectContaining({ messages: expect.any(Array) }));
        });

        it('GET /conversations/:id/messages retries once with system token when agent token fails with 404', async () => {
            const reqSpy = jest.spyOn(chatwootService, 'request')
                .mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }))
                .mockResolvedValueOnce({
                    payload: [
                        { id: 2, content: 'Fallback system message', message_type: 0, created_at: Math.floor(Date.now() / 1000) - 30 }
                    ]
                });
            jest.spyOn(chatwootService, 'checkCustomer24hWindow').mockResolvedValue({
                inside24hWindow: true,
                remainingSeconds: 86370
            });

            const res = await request(app)
                .get('/api/support/conversations/202/messages')
                .set('Authorization', `Bearer ${staffToken}`);

            expect(res.status).toBe(200);
            expect(res.body.messages).toHaveLength(1);
            expect(res.body.messages[0].content).toBe('Fallback system message');
            expect(reqSpy).toHaveBeenCalledTimes(2);
            expect(reqSpy).toHaveBeenNthCalledWith(
                2,
                'get',
                '/api/v1/accounts/1/conversations/202/messages'
            );
        });

        it('fail-closed role check rejects falsy req.user.role in controller', async () => {
            const mockReq = { user: { id: 'u1', role: '' }, params: { id: '202' }, body: { content: 'hi' } };
            const mockRes = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };

            await supportChatController.sendMessage(mockReq, mockRes);
            expect(mockRes.status).toHaveBeenCalledWith(403);
            expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'PERMISSION_DENIED' }));
        });

        it('toggleStatus and updateLabels attribute actions with agent personal token headers', async () => {
            const reqSpy = jest.spyOn(chatwootService, 'request').mockResolvedValue({ status: 'resolved', payload: ['vip'] });

            const statusRes = await request(app)
                .post('/api/support/conversations/202/status')
                .set('Authorization', `Bearer ${staffToken}`)
                .send({ status: 'resolved' });
            expect(statusRes.status).toBe(200);
            expect(reqSpy).toHaveBeenCalledWith(
                'post',
                '/api/v1/accounts/1/conversations/202/toggle_status',
                { status: 'resolved' },
                undefined,
                expect.objectContaining({ api_access_token: 'agent_cw_pat_inbox2' })
            );

            const labelsRes = await request(app)
                .post('/api/support/conversations/202/labels')
                .set('Authorization', `Bearer ${staffToken}`)
                .send({ labels: ['vip'] });
            expect(labelsRes.status).toBe(200);
            expect(reqSpy).toHaveBeenCalledWith(
                'post',
                '/api/v1/accounts/1/conversations/202/labels',
                { labels: ['vip'] },
                undefined,
                expect.objectContaining({ api_access_token: 'agent_cw_pat_inbox2' })
            );
        });
    });

    describe('3. Chatwoot webhook SSE broadcasting & shipment conversationLinks', () => {
        it('handleChatwootWebhook broadcasts message_created and conversation_status_changed scoped to expected accountId', async () => {
            const msgBroadcastSpy = jest.spyOn(supportEvents, 'broadcastMessage');
            const unreadBroadcastSpy = jest.spyOn(supportEvents, 'broadcastUnreadUpdate');

            const createdPayload = {
                event: 'message_created',
                id: 9001,
                content: 'Customer reply',
                message_type: 0,
                account: { id: 1 },
                conversation: { id: 202, inbox_id: 2, unread_count: 1 },
                sender: { id: 55, name: 'Receiver', type: 'contact' }
            };
            const { raw, sig } = signChatwootWebhook(createdPayload);

            const res1 = await request(app)
                .post('/api/integrations/chatwoot/webhook')
                .set('x-chatwoot-signature', sig)
                .set('Content-Type', 'application/json')
                .send(raw);

            expect(res1.status).toBe(200);
            expect(msgBroadcastSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    conversationId: 202,
                    message: expect.objectContaining({ content: 'Customer reply', messageType: 'incoming' })
                })
            );
            expect(unreadBroadcastSpy).toHaveBeenCalledWith(
                expect.objectContaining({ conversationId: 202, event: 'message_created' })
            );

            // Wrong accountId should be ignored
            msgBroadcastSpy.mockClear();
            unreadBroadcastSpy.mockClear();
            const wrongAccPayload = { ...createdPayload, account: { id: 999 } };
            const signedWrong = signChatwootWebhook(wrongAccPayload);
            const res2 = await request(app)
                .post('/api/integrations/chatwoot/webhook')
                .set('x-chatwoot-signature', signedWrong.sig)
                .set('Content-Type', 'application/json')
                .send(signedWrong.raw);
            expect(res2.status).toBe(200);
            expect(res2.body.ignored).toBe(true);
            expect(msgBroadcastSpy).not.toHaveBeenCalled();

            // conversation_status_changed
            const statusPayload = { event: 'conversation_status_changed', id: 202, status: 'resolved', account: { id: 1 } };
            const signedStatus = signChatwootWebhook(statusPayload);
            const res3 = await request(app)
                .post('/api/integrations/chatwoot/webhook')
                .set('x-chatwoot-signature', signedStatus.sig)
                .set('Content-Type', 'application/json')
                .send(signedStatus.raw);
            expect(res3.status).toBe(200);
            expect(unreadBroadcastSpy).toHaveBeenCalledWith(
                expect.objectContaining({ conversationId: 202, event: 'conversation_status_changed', status: 'resolved' })
            );

            // message_updated preserves receipt flow
            const receiptSpy = jest.spyOn(whatsappReceiptService, 'processReceiptEvent').mockResolvedValue({ matchedCount: 1, updatedCount: 1 });
            const updatedPayload = { event: 'message_updated', id: 9001, status: 'delivered', account: { id: 1 } };
            const signedUpdated = signChatwootWebhook(updatedPayload);
            const res4 = await request(app)
                .post('/api/integrations/chatwoot/webhook')
                .set('x-chatwoot-signature', signedUpdated.sig)
                .set('Content-Type', 'application/json')
                .send(signedUpdated.raw);
            expect(res4.status).toBe(200);
            expect(receiptSpy).toHaveBeenCalled();
        });

        it('GET /api/shipments/:trackingNumber includes conversationLinks alongside notificationLogs', async () => {
            sampleShipment.conversationLinks = [
                { id: 'link-1', partyRole: 'sender', chatwootInboxId: '2', chatwootConversationId: '210' }
            ];

            const res = await request(app)
                .get('/api/shipments/TRK-9001')
                .set('Authorization', `Bearer ${staffToken}`);

            expect(res.status).toBe(200);
            expect(prisma.shipment.findFirst).toHaveBeenCalledWith(
                expect.objectContaining({
                    include: expect.objectContaining({
                        notificationLogs: expect.any(Object),
                        conversationLinks: expect.any(Object)
                    })
                })
            );
            expect(res.body.data.conversationLinks).toHaveLength(1);
            expect(res.body.data.conversationLinks[0].chatwootConversationId).toBe('210');
        });
    });

    describe('4. Invoice & Phenix invoice search across getConversations, getLogisticsContext & findShipmentByTrackingOrAlias', () => {
        it('findShipmentByTrackingOrAlias resolves exact AR invoice, Phenix bill/receipt/INV-PH-*, and customs invoice fallback', async () => {
            const phenixShipment = {
                ...sampleShipment,
                id: 'shp-ph-47251',
                trackingNumber: 'TRK-778899',
                phenixSourceKey: 'PH-SRC-47251',
                documents: {
                    phenixBillId: '47251',
                    phenixReceiptNo: '88112',
                    customsInvoice: { invoiceNum: 'CST-9911' }
                },
                invoiceLines: [
                    { isActive: true, invoice: { invoiceNumber: 'INV-PH-88112', status: 'paid' } }
                ]
            };

            prisma.shipment.findUnique.mockResolvedValue(null);
            prisma.shipment.findFirst.mockImplementation(async ({ where }) => {
                const ors = where?.OR || [];
                const matchesInvoice = ors.some((c) =>
                    c.phenixSourceKey === 'PH-SRC-47251' ||
                    c.documents?.equals === '47251' ||
                    c.documents?.equals === 'CST-9911' ||
                    c.invoiceLines?.some?.invoice?.invoiceNumber === 'INV-PH-88112' ||
                    c.invoiceLines?.some?.invoice?.invoiceNumber === 'INV-PH-47251'
                );
                return matchesInvoice ? phenixShipment : null;
            });

            const byPhenixPrefixed = await supportChatController.findShipmentByTrackingOrAlias('INV-PH-47251');
            expect(byPhenixPrefixed).not.toBeNull();
            expect(byPhenixPrefixed.trackingNumber).toBe('TRK-778899');

            const byArInvoice = await supportChatController.findShipmentByTrackingOrAlias('INV-PH-88112');
            expect(byArInvoice?.id).toBe('shp-ph-47251');

            const byCustoms = await supportChatController.findShipmentByTrackingOrAlias('CST-9911');
            expect(byCustoms?.id).toBe('shp-ph-47251');
        });

        it('GET /api/support/conversations?search=... resolves ShipmentConversationLink, ShipmentNotificationLog & InvoiceDeliveryLog conv IDs and fetches missing off-page conversations bounded', async () => {
            const matchedShipment = {
                ...sampleShipment,
                id: 'shp-inv-01',
                trackingNumber: 'TRK-5501',
                phenixSourceKey: 'PH-5501',
                documents: { phenixBillId: '5501', phenixReceiptNo: '7701' },
                invoiceLines: [
                    { isActive: true, invoice: { invoiceNumber: 'INV-PH-7701', status: 'issued' } }
                ]
            };

            jest.spyOn(prisma.shipment, 'findMany').mockResolvedValue([matchedShipment]);
            jest.spyOn(prisma.invoice, 'findMany').mockResolvedValue([
                {
                    id: 'inv-01',
                    invoiceNumber: 'INV-PH-7701',
                    lines: [{ shipmentId: 'shp-inv-01', trackingNumber: 'TRK-5501' }]
                }
            ]);
            jest.spyOn(prisma.shipmentConversationLink, 'findMany').mockResolvedValue([
                { shipmentId: 'shp-inv-01', trackingNumber: 'TRK-5501', chatwootConversationId: '501' }
            ]);
            jest.spyOn(prisma.shipmentNotificationLog, 'findMany').mockResolvedValue([
                { shipmentId: 'shp-inv-01', trackingNumber: 'TRK-5501', chatwootConversationId: '502', payloadJson: { invoiceNumber: 'INV-PH-7701' } }
            ]);
            // Return 12 delivery-log conversation IDs to verify bounded off-page fetch cap (MAX = 10)
            const manyDeliveries = Array.from({ length: 12 }, (_, i) => ({
                invoiceId: 'inv-01',
                chatwootConversationId: String(600 + i),
                invoice: {
                    invoiceNumber: 'INV-PH-7701',
                    lines: [{ shipmentId: 'shp-inv-01', trackingNumber: 'TRK-5501' }]
                }
            }));
            jest.spyOn(prisma.invoiceDeliveryLog, 'findMany').mockResolvedValue(manyDeliveries);

            let offPageFetchCount = 0;
            jest.spyOn(chatwootService, 'request').mockImplementation(async (method, url) => {
                if (url.includes('/inboxes')) {
                    return { payload: [{ id: 2, name: 'Target OPS WhatsApp', channel_type: 'Channel::Whatsapp' }] };
                }
                if (url.includes('/conversations?')) {
                    // Page 1 only has conversation 501 and an unrelated conversation 999
                    return {
                        data: {
                            payload: [
                                {
                                    id: 501,
                                    inbox_id: 2,
                                    status: 'open',
                                    unread_count: 1,
                                    labels: [],
                                    custom_attributes: { shipment_tracking_number: 'TRK-5501' },
                                    meta: { sender: { id: 11, name: 'Merchant One', phone_number: '+96550001111' } }
                                },
                                {
                                    id: 999,
                                    inbox_id: 2,
                                    status: 'open',
                                    unread_count: 0,
                                    labels: [],
                                    custom_attributes: { shipment_tracking_number: 'TRK-OTHER' },
                                    meta: { sender: { id: 12, name: 'Unrelated Person', phone_number: '+96560009999' } }
                                }
                            ]
                        }
                    };
                }
                const singleMatch = url.match(/\/conversations\/(\d+)$/);
                if (singleMatch) {
                    offPageFetchCount += 1;
                    const cid = Number(singleMatch[1]);
                    return {
                        id: cid,
                        inbox_id: 2,
                        status: 'open',
                        unread_count: 0,
                        labels: [],
                        custom_attributes: {},
                        meta: { sender: { id: 50 + cid, name: `OffPage Contact ${cid}`, phone_number: '+96551112222' } }
                    };
                }
                return {};
            });

            const res = await request(app)
                .get('/api/support/conversations?search=INV-PH-7701')
                .set('Authorization', `Bearer ${staffToken}`);

            expect(res.status).toBe(200);
            expect(res.body.success).toBe(true);
            // Off-page fetches must be bounded to 10 (conv 502 + convs 600..608)
            expect(offPageFetchCount).toBe(10);
            // Unrelated conv 999 excluded; conv 501 + 10 off-page convs included = 11
            expect(res.body.conversations).toHaveLength(11);
            expect(res.body.conversations.some((c) => c.id === 999)).toBe(false);
            const conv501 = res.body.conversations.find((c) => c.id === 501);
            const conv502 = res.body.conversations.find((c) => c.id === 502);
            expect(conv501.activeShipment.invoiceNumber).toBe('INV-PH-7701');
            expect(conv502.activeShipment.invoiceNumber).toBe('INV-PH-7701');
            expect(conv502.activeShipment.trackingNumber).toBe('TRK-5501');
        });

        it('GET /api/support/context includes resolved invoiceNumber on active & past shipment cards and supports lookup by invoice #', async () => {
            const invoicedActiveShipment = {
                ...sampleShipment,
                id: 'shp-ctx-active',
                trackingNumber: 'TRK-8100',
                status: 'in_transit',
                documents: { phenixBillId: '47251', phenixReceiptNo: '81009' },
                invoiceLines: [
                    { isActive: true, invoice: { invoiceNumber: 'INV-PH-81009', status: 'paid' } }
                ]
            };
            const invoicedPastShipment = {
                ...sampleShipment,
                id: 'shp-ctx-past',
                trackingNumber: 'TRK-8099',
                status: 'delivered',
                documents: { invoiceNumber: 'COM-INV-2026-09' },
                invoiceLines: []
            };

            prisma.shipment.findUnique.mockResolvedValue(null);
            prisma.shipment.findFirst.mockResolvedValue(invoicedActiveShipment);
            jest.spyOn(prisma.shipment, 'findMany').mockResolvedValue([invoicedActiveShipment, invoicedPastShipment]);

            const res = await request(app)
                .get('/api/support/context?trackingNumber=INV-PH-81009&phone=%2B96599112233')
                .set('Authorization', `Bearer ${staffToken}`);

            expect(res.status).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.activeShipments).toHaveLength(1);
            expect(res.body.activeShipments[0].trackingNumber).toBe('TRK-8100');
            expect(res.body.activeShipments[0].invoiceNumber).toBe('INV-PH-81009');
            expect(res.body.pastShipments).toHaveLength(1);
            expect(res.body.pastShipments[0].trackingNumber).toBe('TRK-8099');
            expect(res.body.pastShipments[0].invoiceNumber).toBe('COM-INV-2026-09');
        });
    });
});
