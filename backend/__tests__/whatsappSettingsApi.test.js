const express = require('express');
const request = require('supertest');

// Shared mutable in-memory store for stateful tests
const mockDbState = {
    config: null,
    rules: [],
    revisions: [],
    shipment: null
};

jest.mock('../src/config/database', () => ({
    prisma: {
        whatsAppConfig: {
            findFirst: jest.fn(async () => ({
                ...mockDbState.config,
                rules: [...mockDbState.rules]
            })),
            findUnique: jest.fn(async () => ({
                ...mockDbState.config,
                rules: [...mockDbState.rules]
            })),
            create: jest.fn(async ({ data }) => {
                mockDbState.config = { id: 'wa-cfg-1', version: 1, ...data };
                return mockDbState.config;
            }),
            update: jest.fn(async ({ data }) => {
                mockDbState.config = { ...mockDbState.config, ...data, updatedAt: new Date() };
                return { ...mockDbState.config, rules: [...mockDbState.rules] };
            })
        },
        whatsAppEventRule: {
            findMany: jest.fn(async () => [...mockDbState.rules]),
            findFirst: jest.fn(async ({ where }) =>
                mockDbState.rules.find(
                    r => r.eventType === where?.eventType && r.recipientRole === where?.recipientRole
                ) || null
            ),
            create: jest.fn(async ({ data }) => {
                const row = { id: `rule-${mockDbState.rules.length + 1}`, ruleVersion: 1, ...data };
                mockDbState.rules.push(row);
                return row;
            }),
            upsert: jest.fn(async ({ where, update, create }) => {
                const key = where?.configId_eventType_recipientRole;
                const idx = mockDbState.rules.findIndex(
                    r => r.eventType === key?.eventType && r.recipientRole === key?.recipientRole
                );
                if (idx >= 0) {
                    mockDbState.rules[idx] = { ...mockDbState.rules[idx], ...update };
                    return mockDbState.rules[idx];
                }
                const row = { id: `rule-${mockDbState.rules.length + 1}`, ...create };
                mockDbState.rules.push(row);
                return row;
            })
        },
        whatsAppConfigRevision: {
            create: jest.fn(async ({ data }) => {
                const rev = { id: `rev-${mockDbState.revisions.length + 1}`, createdAt: new Date(), ...data };
                mockDbState.revisions.unshift(rev);
                return rev;
            }),
            findMany: jest.fn(async ({ take = 25 } = {}) => mockDbState.revisions.slice(0, take))
        },
        whatsAppPolicyDecision: {
            create: jest.fn(async ({ data }) => ({ id: 'dec-1', ...data }))
        },
        shipment: {
            findFirst: jest.fn(async () => mockDbState.shipment)
        },
        organization: {
            findUnique: jest.fn(async () => null)
        },
        shipmentNotificationLog: {
            findFirst: jest.fn(async () => null)
        }
    }
}));

jest.mock('axios', () => ({
    get: jest.fn(),
    post: jest.fn()
}));

jest.mock('../src/services/systemSettings.service', () => ({
    getSystemSettings: jest.fn(() => ({
        whatsapp: {
            enabled: true,
            provider: 'CHATWOOT',
            serviceUrl: 'https://msg.target-kw.com'
        }
    })),
    updateSystemSettings: jest.fn(),
    isOrganizationWhatsappEnabled: jest.fn(() => true)
}));

jest.mock('../src/controllers/auth.controller', () => ({
    protect: (req, res, next) => {
        const role = req.headers['x-test-role'];
        if (!role) {
            return res.status(401).json({ success: false, error: 'Authentication required' });
        }
        req.user = {
            id: req.headers['x-test-user-id'] || 'user-1',
            name: req.headers['x-test-user-name'] || 'Test User',
            email: 'admin@target.test',
            role
        };
        return next();
    },
    optionalProtect: (req, res, next) => next()
}));

jest.mock('../src/utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
}));

const axios = require('axios');
const settingsRoutes = require('../src/routes/settings.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/settings', settingsRoutes);
    return app;
}

describe('Admin WhatsApp Settings API (/api/settings/whatsapp)', () => {
    let app;

    beforeEach(() => {
        jest.clearAllMocks();
        app = buildApp();
        mockDbState.config = {
            id: 'wa-cfg-1',
            version: 1,
            enabled: true,
            provider: 'CHATWOOT',
            fallbackProvider: 'NONE',
            serviceUrl: 'https://msg.target-kw.com',
            apiKey: 'secret-ms-key-9999',
            phoneId: 'phone-id-secret',
            chatwootBaseUrl: 'https://inbox.mawthook.io',
            chatwootAccountId: '1',
            chatwootInboxId: '2',
            chatwootApiToken: 'secret-cw-token-1234',
            expectedSenderId: '2',
            expectedSenderPhone: '+96596749435',
            expectedSenderInboxId: '2',
            defaultLanguage: 'en_US',
            quietHoursEnabled: true,
            quietHoursStart: '22:00',
            quietHoursEnd: '08:00',
            quietHoursTimezone: 'Asia/Kuwait',
            allowDeliveryQuietHours: false,
            retentionDays: 365,
            autoDeleteEnabled: false,
            overdueQueueThresholdMinutes: 15,
            missingReceiptThresholdMinutes: 60,
            updatedAt: new Date('2026-12-08T10:00:00Z'),
            updatedById: 'admin-0'
        };
        mockDbState.rules = [
            {
                id: 'r-1',
                configId: 'wa-cfg-1',
                category: 'SHIPMENT_LIFECYCLE',
                eventType: 'shipment_created',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: true,
                ruleVersion: 1
            },
            {
                id: 'r-2',
                configId: 'wa-cfg-1',
                category: 'SHIPMENT_LIFECYCLE',
                eventType: 'shipment_created',
                recipientRole: 'shipper',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: false,
                ruleVersion: 1
            }
        ];
        mockDbState.revisions = [];
        mockDbState.shipment = {
            id: 'ship-1',
            trackingNumber: 'TRK-777',
            invoiceNumber: 'INV-777',
            createdAt: new Date('2026-12-08T08:00:00Z'),
            origin: { contactPerson: 'Shipper Name', phone: '+96590000001' },
            destination: { contactPerson: 'Receiver Name', phone: '+96590000002' },
            organization: { id: 'org-1', name: 'Org One', phone: '+96590000001' }
        };
    });

    test('rejects non-admin roles with 403 on all WhatsApp settings endpoints', async () => {
        const endpoints = [
            ['get', '/api/settings/whatsapp'],
            ['put', '/api/settings/whatsapp'],
            ['put', '/api/settings/whatsapp/rules'],
            ['get', '/api/settings/whatsapp/revisions'],
            ['get', '/api/settings/whatsapp/templates'],
            ['post', '/api/settings/whatsapp/validate-credentials'],
            ['post', '/api/settings/whatsapp/preview-policy']
        ];

        for (const role of ['client', 'staff', 'manager', 'accounting']) {
            for (const [method, path] of endpoints) {
                const res = await request(app)[method](path).set('x-test-role', role).send({});
                expect(res.status).toBe(403);
            }
        }
    });

    test('GET /api/settings/whatsapp returns masked secrets, version, normalized rules, legacyConflicts, and policies', async () => {
        const res = await request(app)
            .get('/api/settings/whatsapp')
            .set('x-test-role', 'admin');

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.version).toBe(1);
        expect(res.body.config.chatwootApiToken).not.toBe('secret-cw-token-1234');
        expect(res.body.config.apiKey).not.toBe('secret-ms-key-9999');
        expect(res.body.config.phoneId).not.toBe('phone-id-secret');
        expect(res.body.operationalPolicies).toEqual(
            expect.objectContaining({
                retentionDays: 365,
                autoDeleteEnabled: false,
                overdueQueueThresholdMinutes: 15,
                missingReceiptThresholdMinutes: 60
            })
        );
        expect(res.body.lastCheck).toEqual(
            expect.objectContaining({ version: 1, updatedById: 'admin-0' })
        );
        // Legacy conflict between sender (true) and shipper (false) preserves disabled=false
        const createdSender = res.body.normalizedRules.find(
            r => r.eventType === 'shipment_created' && r.recipientRole === 'sender'
        );
        expect(createdSender.enabled).toBe(false);
        expect(res.body.legacyConflicts.length).toBeGreaterThanOrEqual(1);
    });

    test('PUT /api/settings/whatsapp returns 409 on stale expectedVersion and increments version + writes redacted revision on valid save', async () => {
        const staleRes = await request(app)
            .put('/api/settings/whatsapp')
            .set('x-test-role', 'admin')
            .send({
                expectedVersion: 99,
                config: { quietHoursStart: '21:00' }
            });
        expect(staleRes.status).toBe(409);
        expect(staleRes.body.code).toBe('VERSION_CONFLICT');

        const okRes = await request(app)
            .put('/api/settings/whatsapp')
            .set('x-test-role', 'admin')
            .set('x-test-user-id', 'admin-42')
            .set('x-test-user-name', 'Alice Admin')
            .send({
                expectedVersion: 1,
                changeSummary: 'Rotate token & adjust retention',
                config: {
                    retentionDays: 180,
                    chatwootApiToken: 'new-super-secret-token-xyz'
                }
            });

        expect(okRes.status).toBe(200);
        expect(okRes.body.version).toBe(2);
        expect(okRes.body.config.retentionDays).toBe(180);
        expect(okRes.body.config.chatwootApiToken).not.toBe('new-super-secret-token-xyz');

        expect(mockDbState.revisions).toHaveLength(1);
        const rev = mockDbState.revisions[0];
        expect(rev.version).toBe(2);
        expect(rev.changedById).toBe('admin-42');
        expect(rev.changedByName).toBe('Alice Admin');
        expect(rev.changeSummary).toBe('Rotate token & adjust retention');
        expect(JSON.stringify(rev)).not.toContain('new-super-secret-token-xyz');
        expect(JSON.stringify(rev)).not.toContain('secret-ms-key-9999');
    });

    test('PUT /api/settings/whatsapp/rules validates templates, resolves legacy conflicts preserving disabled, and enforces expectedVersion', async () => {
        // Stale version -> 409
        const stale = await request(app)
            .put('/api/settings/whatsapp/rules')
            .set('x-test-role', 'admin')
            .send({ expectedVersion: 5, rules: [] });
        expect(stale.status).toBe(409);

        // Unapproved template -> 400
        const invalidTpl = await request(app)
            .put('/api/settings/whatsapp/rules')
            .set('x-test-role', 'admin')
            .send({
                expectedVersion: 1,
                rules: [
                    {
                        eventType: 'shipment_created',
                        recipientRole: 'sender',
                        templateName: 'unapproved_rogue_template',
                        language: 'en_US',
                        enabled: true
                    }
                ]
            });
        expect(invalidTpl.status).toBe(400);

        // Valid update with legacy alias conflict (shipper=false vs sender=true -> false wins)
        const ok = await request(app)
            .put('/api/settings/whatsapp/rules')
            .set('x-test-role', 'admin')
            .set('x-test-user-id', 'admin-42')
            .send({
                expectedVersion: 1,
                changeSummary: 'Update shipment_created rule',
                rules: [
                    {
                        eventType: 'shipment_created',
                        recipientRole: 'sender',
                        templateName: 'shipment_confirmation_2',
                        language: 'en_US',
                        enabled: true
                    },
                    {
                        eventType: 'shipment_created',
                        recipientRole: 'shipper',
                        templateName: 'shipment_confirmation_2',
                        language: 'en_US',
                        enabled: false
                    }
                ]
            });

        expect(ok.status).toBe(200);
        expect(ok.body.version).toBe(2);
        const normalized = ok.body.normalizedRules.find(
            r => r.eventType === 'shipment_created' && r.recipientRole === 'sender'
        );
        expect(normalized.enabled).toBe(false);
        expect(mockDbState.revisions).toHaveLength(1);
    });

    test('GET /api/settings/whatsapp/revisions and /templates return history and approved templates', async () => {
        mockDbState.revisions.push({
            id: 'rev-1',
            version: 1,
            changeSummary: 'Initial setup',
            diffJson: { chatwootApiToken: 'secret-should-redact' },
            snapshotJson: { apiKey: 'secret-should-redact' },
            changedById: 'admin-1',
            changedByName: 'Admin',
            createdAt: new Date()
        });

        const revRes = await request(app)
            .get('/api/settings/whatsapp/revisions')
            .set('x-test-role', 'admin');
        expect(revRes.status).toBe(200);
        expect(revRes.body.revisions).toHaveLength(1);
        expect(JSON.stringify(revRes.body.revisions)).not.toContain('secret-should-redact');

        const tplRes = await request(app)
            .get('/api/settings/whatsapp/templates')
            .set('x-test-role', 'admin');
        expect(tplRes.status).toBe(200);
        expect(tplRes.body.templates.length).toBeGreaterThan(0);
        const confirmation = tplRes.body.templates.find(t => t.name === 'shipment_confirmation_2');
        expect(confirmation).toBeDefined();
        expect(confirmation.requiredVariables.length).toBeGreaterThan(0);
    });

    test('POST /api/settings/whatsapp/validate-credentials performs read-only check and never sends a customer message', async () => {
        axios.get.mockResolvedValueOnce({
            status: 200,
            data: {
                payload: [
                    { id: 2, name: 'Target KW', channel_type: 'Channel::Whatsapp', phone_number: '+96596749435' }
                ]
            }
        });

        const res = await request(app)
            .post('/api/settings/whatsapp/validate-credentials')
            .set('x-test-role', 'admin')
            .send({});

        expect(res.status).toBe(200);
        expect(res.body.valid).toBe(true);
        expect(res.body.readOnly).toBe(true);
        expect(res.body.customerMessagesSent).toBe(0);
        expect(axios.get).toHaveBeenCalled();
        expect(axios.post).not.toHaveBeenCalled();
    });

    test('POST /api/settings/whatsapp/preview-policy returns read-only effective policy preview', async () => {
        const res = await request(app)
            .post('/api/settings/whatsapp/preview-policy')
            .set('x-test-role', 'admin')
            .send({
                trackingNumber: 'TRK-777',
                eventType: 'shipment_created',
                recipientRole: 'sender'
            });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.preview).toBeDefined();
        expect(res.body.preview.readOnly).toBe(true);
        expect(res.body.preview.decision).toBe('BLOCKED'); // because shipper legacy rule is disabled in mockDbState
        expect(axios.post).not.toHaveBeenCalled();
    });
});
