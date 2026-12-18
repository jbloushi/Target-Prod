const {
    normalizeE164Phone,
    hashNormalizedPhone,
    phonesMatch,
    normalizePartyRole
} = require('../../utils/phoneNormalization.util');

jest.mock('../../config/database', () => ({
    prisma: {
        shipmentConversationLink: {
            findUnique: jest.fn(),
            findFirst: jest.fn(),
            upsert: jest.fn()
        },
        shipmentNotificationLog: {
            findFirst: jest.fn(),
            create: jest.fn(),
            update: jest.fn()
        },
        whatsAppConfig: {
            findFirst: jest.fn()
        },
        whatsAppQueueLease: {
            create: jest.fn(),
            updateMany: jest.fn(),
            deleteMany: jest.fn()
        },
        organization: {
            findUnique: jest.fn()
        }
    }
}));

jest.mock('../../config/config', () => ({
    chatwoot: {
        enabled: true,
        baseUrl: 'https://inbox.mawthook.io',
        accountId: '1',
        inboxId: '2',
        apiAccessToken: 'test-token-12345',
        allowPlainTextFallback: false,
        templateConfig: {}
    }
}));

jest.mock('../whatsappDispatch.service', () => ({
    generateOwnerId: jest.fn(() => 'cw_conv:test-owner-1'),
    acquireQueueLease: jest.fn(async () => ({
        acquired: true,
        lockKey: 'cw_conv:2:hash',
        ownerId: 'cw_conv:test-owner-1'
    })),
    releaseQueueLease: jest.fn(async () => ({ released: true, count: 1 }))
}));

const { prisma } = require('../../config/database');
const whatsappDispatch = require('../whatsappDispatch.service');
const chatwootService = require('../chatwootNotificationService');

describe('phoneNormalization.util', () => {
    test('normalizes Kuwait local, 00-prefixed, GCC, and trunk-zero numbers to E.164', () => {
        expect(normalizeE164Phone('97959567')).toBe('+96597959567');
        expect(normalizeE164Phone('00965 9795 9567')).toBe('+96597959567');
        expect(normalizeE164Phone('+966501234567')).toBe('+966501234567');
        expect(normalizeE164Phone('01040957289', '20')).toBe('+201040957289');
        expect(normalizeE164Phone('04155551234', '1')).toBe('+104155551234');
    });

    test('rejects masked and invalid-length numbers', () => {
        expect(normalizeE164Phone('****9567')).toBeNull();
        expect(normalizeE164Phone('•••9567')).toBeNull();
        expect(normalizeE164Phone('1234')).toBeNull();
        expect(normalizeE164Phone('+12345')).toBeNull();
        expect(normalizeE164Phone('+1234567890123456')).toBeNull();
        expect(normalizeE164Phone(null)).toBeNull();
    });

    test('hashNormalizedPhone and phonesMatch enforce strict E.164 equality', () => {
        const hashA = hashNormalizedPhone('97959567');
        const hashB = hashNormalizedPhone('0096597959567');
        expect(hashA).toMatch(/^[a-f0-9]{64}$/);
        expect(hashA).toBe(hashB);

        expect(phonesMatch('97959567', '+96597959567')).toBe(true);
        // Must NOT match partial suffix collisions
        expect(phonesMatch('+96597959567', '+201097959567')).toBe(false);
    });

    test('normalizePartyRole maps aliases and rejects unknown roles', () => {
        expect(normalizePartyRole('shipper')).toBe('sender');
        expect(normalizePartyRole('merchant')).toBe('sender');
        expect(normalizePartyRole('SENDER')).toBe('sender');
        expect(normalizePartyRole('consignee')).toBe('receiver');
        expect(normalizePartyRole('customer')).toBe('receiver');
        expect(normalizePartyRole('RECEIVER')).toBe('receiver');
        expect(normalizePartyRole('driver')).toBeNull();
    });
});

describe('chatwootNotificationService canonical conversation & 24h window', () => {
    const sampleShipment = {
        id: 'shp-100',
        trackingNumber: 'TRK-100',
        origin: {
            contactPerson: 'Ali Shipper',
            phone: '97959567',
            phoneCountryCode: '965'
        },
        destination: {
            contactPerson: 'Sara Receiver',
            phone: '+96566112233',
            phoneCountryCode: '965'
        }
    };

    let requestSpy;

    beforeEach(() => {
        jest.clearAllMocks();
        prisma.whatsAppConfig.findFirst.mockResolvedValue(null);
        prisma.shipmentConversationLink.findUnique.mockResolvedValue(null);
        prisma.shipmentConversationLink.findFirst.mockResolvedValue(null);
        prisma.shipmentNotificationLog.findFirst.mockResolvedValue(null);
        prisma.shipmentConversationLink.upsert.mockImplementation(async ({ create }) => ({
            id: 'link-1',
            ...create
        }));
        requestSpy = jest.spyOn(chatwootService, 'request');
    });

    afterEach(() => {
        if (requestSpy) requestSpy.mockRestore();
    });

    test('resolveCanonicalConversationForParty filters strictly to Inbox 2 and is read-only when createIfMissing=false', async () => {
        requestSpy.mockImplementation(async (method, path) => {
            if (method === 'get' && path.includes('/contacts/search')) {
                return {
                    payload: [{ id: 501, phone_number: '+96566112233', name: 'Sara Receiver' }]
                };
            }
            if (method === 'get' && path.includes('/contacts/501/conversations')) {
                // Only locked Inbox 1 and null-inbox conversations exist — must be ignored!
                return {
                    payload: [
                        { id: 1001, inbox_id: 1, status: 'open', can_reply: true },
                        { id: 1002, status: 'open', can_reply: true }
                    ]
                };
            }
            throw new Error(`Unexpected ${method} ${path}`);
        });

        const result = await chatwootService.resolveCanonicalConversationForParty({
            shipment: sampleShipment,
            role: 'receiver',
            createIfMissing: false
        });

        expect(result.exists).toBe(false);
        expect(result.created).toBe(false);
        expect(result.conversationId).toBeNull();
        expect(result.inboxId).toBe('2');
        expect(result.contactId).toBe('501');
        // Never called POST /contacts or POST /conversations in read-only mode
        const postCalls = requestSpy.mock.calls.filter(([m]) => m === 'post');
        expect(postCalls).toHaveLength(0);
        expect(whatsappDispatch.acquireQueueLease).not.toHaveBeenCalled();
    });

    test('resolveCanonicalConversationForParty acquires WhatsAppQueueLease and persists link when createIfMissing=true', async () => {
        requestSpy.mockImplementation(async (method, path) => {
            if (method === 'get' && path.includes('/contacts/search')) {
                return { payload: [] };
            }
            if (method === 'post' && path.endsWith('/contacts')) {
                return { payload: { contact: { id: 601, phone_number: '+96566112233' } } };
            }
            if (method === 'post' && path.endsWith('/conversations')) {
                return { payload: { id: 2202, inbox_id: 2, status: 'open' } };
            }
            throw new Error(`Unexpected ${method} ${path}`);
        });

        const result = await chatwootService.resolveCanonicalConversationForParty({
            shipment: sampleShipment,
            role: 'receiver',
            createIfMissing: true
        });

        expect(result.exists).toBe(true);
        expect(result.created).toBe(true);
        expect(result.conversationId).toBe('2202');
        expect(result.inboxId).toBe('2');

        const expectedHash = hashNormalizedPhone('+96566112233');
        expect(whatsappDispatch.acquireQueueLease).toHaveBeenCalledWith(
            expect.objectContaining({
                lockKey: `cw_conv:2:${expectedHash}`,
                ttlMs: 15000
            })
        );
        expect(whatsappDispatch.releaseQueueLease).toHaveBeenCalledWith(
            expect.objectContaining({
                lockKey: `cw_conv:2:${expectedHash}`
            })
        );
        expect(prisma.shipmentConversationLink.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    shipmentId_partyRole_chatwootInboxId: {
                        shipmentId: 'shp-100',
                        partyRole: 'receiver',
                        chatwootInboxId: '2'
                    }
                },
                create: expect.objectContaining({
                    chatwootConversationId: '2202',
                    recipientPhoneHash: expectedHash
                })
            })
        );
    });

    test('resolveShipmentPartySummaries sets defaultRole=receiver when only receiver has an Inbox 2 conversation', async () => {
        requestSpy.mockImplementation(async (method, path, _body, query) => {
            if (method === 'get' && path.includes('/contacts/search')) {
                if (String(query?.q).includes('97959567')) {
                    return { payload: [] };
                }
                return { payload: [{ id: 501, phone_number: '+96566112233' }] };
            }
            if (method === 'get' && path.includes('/contacts/501/conversations')) {
                return {
                    payload: [{ id: 2205, inbox_id: 2, status: 'open', unread_count: 3, can_reply: true }]
                };
            }
            if (method === 'get' && path.includes('/conversations/2205/messages')) {
                return { payload: [{ id: 10, message_type: 0, created_at: Math.floor(Date.now() / 1000) - 60 }] };
            }
            return { payload: [] };
        });

        const summary = await chatwootService.resolveShipmentPartySummaries({ shipment: sampleShipment });

        expect(summary.defaultRole).toBe('receiver');
        expect(summary.sameContact).toBe(false);
        expect(summary.activeInboxId).toBe('2');
        expect(summary.parties.sender.exists).toBe(false);
        expect(summary.parties.receiver.exists).toBe(true);
        expect(summary.parties.receiver.conversationId).toBe('2205');
        expect(summary.parties.receiver.unreadCount).toBe(3);
    });

    test('checkCustomer24hWindow bypasses non-WhatsApp channels and paginates backwards up to 5 pages', async () => {
        const nonWa = await chatwootService.checkCustomer24hWindow('999', {
            channelType: 'Channel::WebWidget'
        });
        expect(nonWa.inside24hWindow).toBe(true);
        expect(nonWa.reason).toBe('NO_WINDOW_RESTRICTION');
        expect(requestSpy).not.toHaveBeenCalled();

        const now = new Date('2026-12-18T12:00:00Z');
        const twoHoursAgoSec = Math.floor((now.getTime() - 2 * 3600 * 1000) / 1000);

        requestSpy.mockImplementation(async (_method, _path, _body, query) => {
            if (!query?.before) {
                return {
                    payload: [
                        { id: 300, message_type: 1, created_at: twoHoursAgoSec + 100 },
                        { id: 299, message_type: 2, created_at: twoHoursAgoSec + 90 }
                    ]
                };
            }
            if (query.before === 299) {
                return {
                    payload: [
                        { id: 250, message_type: 1, created_at: twoHoursAgoSec + 50 }
                    ]
                };
            }
            if (query.before === 250) {
                return {
                    payload: [
                        { id: 200, message_type: 0, created_at: twoHoursAgoSec }
                    ]
                };
            }
            return { payload: [] };
        });

        const win = await chatwootService.checkCustomer24hWindow('2202', { now });
        expect(win.inside24hWindow).toBe(true);
        expect(win.reason).toBe('INSIDE_WINDOW');
        expect(requestSpy).toHaveBeenCalledTimes(3);
        expect(requestSpy).toHaveBeenNthCalledWith(
            2,
            'get',
            '/api/v1/accounts/1/conversations/2202/messages',
            undefined,
            { before: 299 },
            undefined
        );
        expect(requestSpy).toHaveBeenNthCalledWith(
            3,
            'get',
            '/api/v1/accounts/1/conversations/2202/messages',
            undefined,
            { before: 250 },
            undefined
        );
    });

    test('dispatchSingleNotification persists ShipmentConversationLink on outbound send', async () => {
        jest.spyOn(chatwootService, 'getInboxTemplates').mockResolvedValue([
            { name: 'shipment_confirmation_2', language: 'en_US', status: 'approved', parameter_format: 'POSITIONAL', components: [] }
        ]);
        jest.spyOn(chatwootService, 'findOrCreateContact').mockResolvedValue({ id: 701, phone_number: '+96597959567' });
        jest.spyOn(chatwootService, 'findOrCreateConversation').mockResolvedValue({ id: 3301, inbox_id: 2, status: 'open' });
        jest.spyOn(chatwootService, 'sendMessage').mockResolvedValue({ id: 8801, source_id: 'wamid.123' });

        await chatwootService.dispatchSingleNotification({
            shipment: sampleShipment,
            eventType: 'shipment_created',
            recipientRole: 'sender',
            recipientPhone: '+96597959567',
            recipientName: 'Ali Shipper',
            templateName: 'shipment_confirmation_2'
        });

        expect(prisma.shipmentConversationLink.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    shipmentId_partyRole_chatwootInboxId: {
                        shipmentId: 'shp-100',
                        partyRole: 'sender',
                        chatwootInboxId: '2'
                    }
                },
                create: expect.objectContaining({
                    chatwootConversationId: '3301',
                    chatwootContactId: '701'
                })
            })
        );
    });

    test('ShipmentNotificationLog wins over newer duplicate Inbox 2 conversation and repairs drifted ShipmentConversationLink', async () => {
        prisma.shipmentNotificationLog.findFirst.mockResolvedValue({
            id: 'log-1294',
            shipmentId: 'shp-100',
            trackingNumber: 'TRK-100',
            recipientRole: 'sender',
            chatwootConversationId: '1294'
        });
        prisma.shipmentConversationLink.findUnique.mockResolvedValue({
            id: 'link-drifted',
            shipmentId: 'shp-100',
            partyRole: 'sender',
            chatwootInboxId: '2',
            chatwootConversationId: '1925'
        });

        requestSpy.mockImplementation(async (method, path) => {
            if (method === 'get' && path.endsWith('/conversations/1294')) {
                return {
                    payload: {
                        id: 1294,
                        inbox_id: 2,
                        status: 'open',
                        meta: { sender: { id: 501, phone_number: '+96597959567' }, channel: 'Channel::Whatsapp' }
                    }
                };
            }
            if (method === 'get' && path.endsWith('/conversations/1294/messages')) {
                return { payload: [{ id: 10, message_type: 0, created_at: Math.floor(Date.now() / 1000) - 60 }] };
            }
            if (method === 'get' && path.includes('/contacts/501/conversations')) {
                return {
                    payload: [
                        { id: 1294, inbox_id: 2, status: 'open', can_reply: true, last_activity_at: 1000 },
                        { id: 1925, inbox_id: 2, status: 'open', can_reply: true, last_activity_at: 2000 }
                    ]
                };
            }
            throw new Error(`Unexpected ${method} ${path}`);
        });

        const result = await chatwootService.resolveCanonicalConversationForParty({
            shipment: sampleShipment,
            role: 'sender',
            createIfMissing: false
        });

        expect(result.exists).toBe(true);
        expect(result.conversationId).toBe('1294');
        expect(prisma.shipmentNotificationLog.findFirst).toHaveBeenCalledWith({
            where: {
                OR: [{ shipmentId: 'shp-100' }, { trackingNumber: 'TRK-100' }],
                recipientRole: { in: ['sender', 'shipper', 'merchant'] },
                chatwootConversationId: { not: null }
            },
            orderBy: { updatedAt: 'desc' }
        });
        expect(prisma.shipmentConversationLink.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    shipmentId_partyRole_chatwootInboxId: {
                        shipmentId: 'shp-100',
                        partyRole: 'sender',
                        chatwootInboxId: '2'
                    }
                },
                update: expect.objectContaining({
                    chatwootConversationId: '1294'
                })
            })
        );
    });

    test('returns read-only legacyConversationId when contact only has an Inbox 1 conversation without persisting a link', async () => {
        requestSpy.mockImplementation(async (method, path) => {
            if (method === 'get' && path.includes('/contacts/search')) {
                return {
                    payload: [{ id: 501, phone_number: '+96566112233', name: 'Sara Receiver' }]
                };
            }
            if (method === 'get' && path.includes('/contacts/501/conversations')) {
                return {
                    payload: [
                        { id: 651, inbox_id: 1, status: 'open', can_reply: true, last_activity_at: 2000 },
                        { id: 640, inbox_id: 1, status: 'resolved', can_reply: false, last_activity_at: 1000 }
                    ]
                };
            }
            throw new Error(`Unexpected ${method} ${path}`);
        });

        const result = await chatwootService.resolveCanonicalConversationForParty({
            shipment: sampleShipment,
            role: 'receiver',
            createIfMissing: false
        });

        expect(result.exists).toBe(false);
        expect(result.conversationId).toBeNull();
        expect(result.legacyConversationId).toBe('651');
        expect(result.legacyConversation).toEqual(expect.objectContaining({ id: 651, inbox_id: 1 }));
        expect(prisma.shipmentConversationLink.upsert).not.toHaveBeenCalled();
    });
});
