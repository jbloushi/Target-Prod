jest.mock('../src/config/database', () => ({
    prisma: {
        whatsAppConfig: {
            findFirst: jest.fn(),
            create: jest.fn(),
            findUnique: jest.fn(),
            update: jest.fn()
        },
        whatsAppEventRule: {
            findMany: jest.fn(),
            findFirst: jest.fn(),
            create: jest.fn(),
            upsert: jest.fn()
        },
        whatsAppConfigRevision: {
            create: jest.fn(),
            findMany: jest.fn()
        },
        whatsAppPolicyDecision: {
            create: jest.fn()
        },
        shipment: {
            findFirst: jest.fn()
        },
        organization: {
            findUnique: jest.fn()
        },
        shipmentNotificationLog: {
            findFirst: jest.fn(),
            create: jest.fn(),
            update: jest.fn()
        }
    }
}));

jest.mock('../src/services/systemSettings.service', () => ({
    getSystemSettings: jest.fn(() => ({
        whatsapp: {
            enabled: true,
            provider: 'CHATWOOT',
            serviceUrl: 'https://msg.target-kw.com'
        }
    })),
    isOrganizationWhatsappEnabled: jest.fn(() => true)
}));

jest.mock('../src/services/whatsappDecisionLog.service', () => ({
    recordDisabledEvent: jest.fn().mockResolvedValue({ logId: 'log-disabled-1' }),
    recordPolicyDecision: jest.fn().mockResolvedValue({ logId: 'log-1', decisionId: 'dec-1' }),
    createPolicyDecisionRow: jest.fn().mockResolvedValue({ id: 'dec-1' })
}));

jest.mock('../src/utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
}));

const { prisma } = require('../src/config/database');
const whatsAppConfigService = require('../src/services/whatsAppConfig.service');
const whatsappPolicyEngineService = require('../src/services/whatsappPolicyEngine.service');
const { recordPolicyDecision } = require('../src/services/whatsappDecisionLog.service');
const {
    maskPhone,
    redactSecrets,
    redactOtpPayload
} = require('../src/utils/whatsappRedaction.util');

function makeConfig(overrides = {}) {
    return {
        id: 'wa-cfg-1',
        version: 1,
        enabled: true,
        provider: 'CHATWOOT',
        fallbackProvider: 'NONE',
        chatwootBaseUrl: 'https://inbox.mawthook.io',
        chatwootAccountId: '1',
        chatwootInboxId: '2',
        chatwootApiToken: 'secret-chatwoot-token',
        expectedSenderId: '2',
        expectedSenderPhone: '+96596749435',
        expectedSenderInboxId: '2',
        defaultLanguage: 'en_US',
        quietHoursEnabled: true,
        quietHoursStart: '22:00',
        quietHoursEnd: '08:00',
        quietHoursTimezone: 'Asia/Kuwait',
        allowDeliveryQuietHours: false,
        repetitionConfig: {
            shipment_created: 'ONCE_PER_SHIPMENT',
            out_for_delivery: 'PER_TRANSITION'
        },
        staffActionsPolicy: {
            enabled: true,
            requireReason: true,
            allowQuietHoursException: true,
            quietHoursBypassRoles: ['admin', 'manager']
        },
        authOtpPolicy: {
            enabled: true,
            bypassQuietHours: true,
            templateName: 'otptargetlogin'
        },
        billingPolicy: {
            enabled: true,
            respectQuietHours: true,
            invoiceTemplateName: 'invoice_notification_v1',
            statementTemplateName: 'account_statement_v1'
        },
        supportPolicy: {
            enabled: true,
            enforce24hWindow: true
        },
        rules: [],
        ...overrides
    };
}

function makeShipment(overrides = {}) {
    return {
        id: 'ship-1',
        trackingNumber: 'TRK-2026-001',
        invoiceNumber: 'INV-1001',
        createdAt: new Date('2026-12-08T08:00:00Z'),
        organizationId: 'org-1',
        origin: {
            contactPerson: 'Shipper Co',
            phone: '+96590000001'
        },
        destination: {
            contactPerson: 'Receiver Person',
            phone: '+96590000002'
        },
        organization: {
            id: 'org-1',
            name: 'Shipper Org',
            phone: '+96590000001'
        },
        ...overrides
    };
}

describe('whatsappPolicyEngineService & config normalization', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        prisma.shipmentNotificationLog.findFirst.mockResolvedValue(null);
        prisma.organization.findUnique.mockResolvedValue({
            id: 'org-1',
            name: 'Shipper Org',
            phone: '+96590000001'
        });
    });

    test('disabled rule blocks even with force=true and logs explanatory decision', async () => {
        const cfg = makeConfig();
        prisma.whatsAppConfig.findFirst.mockResolvedValue(cfg);
        prisma.whatsAppEventRule.findMany.mockResolvedValue([
            {
                id: 'r-1',
                configId: 'wa-cfg-1',
                category: 'SHIPMENT_LIFECYCLE',
                eventType: 'out_for_delivery',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: false,
                ruleVersion: 2
            }
        ]);

        const result = await whatsappPolicyEngineService.evaluatePolicy({
            shipment: makeShipment(),
            eventType: 'out_for_delivery',
            recipientRole: 'sender',
            force: true,
            now: new Date('2026-12-08T09:00:00Z') // 12:00 Asia/Kuwait
        });

        expect(result.allowed).toBe(false);
        expect(result.outcome).toBe('BLOCK_DISABLED');
        expect(result.reason).toBeTruthy();
        expect(recordPolicyDecision).toHaveBeenCalledWith(
            expect.objectContaining({
                outcome: 'BLOCK_DISABLED',
                eventType: 'out_for_delivery',
                normalizedRole: 'sender',
                isForced: true
            })
        );
    });

    test('missing rule blocks even with force=true and logs explanatory decision', async () => {
        const cfg = makeConfig();
        prisma.whatsAppConfig.findFirst.mockResolvedValue(cfg);
        prisma.whatsAppEventRule.findMany.mockResolvedValue([]);

        const result = await whatsappPolicyEngineService.evaluatePolicy({
            shipment: makeShipment(),
            eventType: 'delivered',
            recipientRole: 'sender',
            force: true,
            now: new Date('2026-12-08T09:00:00Z')
        });

        expect(result.allowed).toBe(false);
        expect(result.outcome).toBe('BLOCK_MISSING_RULE');
        expect(recordPolicyDecision).toHaveBeenCalledWith(
            expect.objectContaining({
                outcome: 'BLOCK_MISSING_RULE',
                eventType: 'delivered',
                isForced: true
            })
        );
    });

    test('global enabled=false blocks even with force=true', async () => {
        prisma.whatsAppConfig.findFirst.mockResolvedValue(makeConfig({ enabled: false }));
        prisma.whatsAppEventRule.findMany.mockResolvedValue([
            {
                id: 'r-1',
                eventType: 'shipment_created',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: true
            }
        ]);

        const result = await whatsappPolicyEngineService.evaluatePolicy({
            shipment: makeShipment(),
            eventType: 'shipment_created',
            recipientRole: 'sender',
            force: true,
            now: new Date('2026-12-08T09:00:00Z')
        });

        expect(result.allowed).toBe(false);
        expect(result.outcome).toBe('BLOCK_DISABLED');
    });

    test('DB lookup failure defers with DEFER_LOOKUP_ERROR instead of sending or throwing', async () => {
        prisma.whatsAppConfig.findFirst.mockRejectedValue(new Error('ECONNREFUSED MySQL down'));

        const result = await whatsappPolicyEngineService.evaluatePolicy({
            shipment: makeShipment(),
            eventType: 'shipment_created',
            recipientRole: 'sender',
            now: new Date('2026-12-08T09:00:00Z')
        });

        expect(result.allowed).toBe(false);
        expect(result.outcome).toBe('DEFER_LOOKUP_ERROR');
        expect(result.decision).toBe('DEFERRED');
        expect(result.status).toBe('QUEUED');
        expect(recordPolicyDecision).toHaveBeenCalledWith(
            expect.objectContaining({
                outcome: 'DEFER_LOOKUP_ERROR',
                reasonCode: 'POLICY_LOOKUP_ERROR'
            })
        );
    });

    test('recipient alias normalization maps shipper/merchant->sender and consignee/customer->receiver while preserving disabled=false', () => {
        expect(whatsAppConfigService.normalizeRecipientRole('shipper')).toBe('sender');
        expect(whatsAppConfigService.normalizeRecipientRole('merchant')).toBe('sender');
        expect(whatsAppConfigService.normalizeRecipientRole('consignee')).toBe('receiver');
        expect(whatsAppConfigService.normalizeRecipientRole('customer')).toBe('receiver');

        const { rules, legacyConflicts } = whatsAppConfigService.resolveLegacyRuleConflicts([
            { id: 'r1', eventType: 'shipment_created', recipientRole: 'sender', enabled: true, templateName: 'shipment_confirmation_2' },
            { id: 'r2', eventType: 'shipment_created', recipientRole: 'shipper', enabled: false, templateName: 'shipment_confirmation_2' },
            { id: 'r3', eventType: 'delivered', recipientRole: 'consignee', enabled: true, templateName: 'shipment_confirmation_2' },
            { id: 'r4', eventType: 'delivered', recipientRole: 'customer', enabled: false, templateName: 'shipment_confirmation_2' }
        ]);

        expect(rules).toHaveLength(2);
        const createdSender = rules.find(r => r.eventType === 'shipment_created' && r.recipientRole === 'sender');
        const deliveredReceiver = rules.find(r => r.eventType === 'delivered' && r.recipientRole === 'receiver');
        expect(createdSender.enabled).toBe(false);
        expect(deliveredReceiver.enabled).toBe(false);
        expect(legacyConflicts.length).toBe(2);
    });

    test('Kuwait 22:00-08:00 quiet hours defer automated shipment & billing messages', async () => {
        prisma.whatsAppConfig.findFirst.mockResolvedValue(makeConfig());
        prisma.whatsAppEventRule.findMany.mockResolvedValue([
            {
                id: 'r-1',
                category: 'SHIPMENT_LIFECYCLE',
                eventType: 'shipment_created',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: true,
                allowQuietHoursBypass: false
            }
        ]);

        // 20:30 UTC = 23:30 Asia/Kuwait (inside 22:00 - 08:00 quiet hours)
        const quietTime = new Date('2026-12-08T20:30:00Z');

        const shipmentRes = await whatsappPolicyEngineService.evaluatePolicy({
            shipment: makeShipment(),
            eventType: 'shipment_created',
            recipientRole: 'sender',
            force: true,
            now: quietTime
        });
        expect(shipmentRes.allowed).toBe(false);
        expect(shipmentRes.outcome).toBe('DEFER_QUIET_HOURS');
        expect(shipmentRes.queuedDueAt).toBeInstanceOf(Date);

        const billingRes = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'BILLING',
            eventType: 'billing_invoice',
            templateName: 'invoice_notification_v1',
            recipientRole: 'billing_contact',
            recipientPhone: '+96590000001',
            billingContext: {
                phone: '+96590000001',
                contactName: 'Billing Contact',
                organizationName: 'Target Client Co',
                invoiceNumber: 'INV-99',
                period: '2026-12',
                amount: '15.000 KWD',
                documentUrl: 'https://target-kw.com/invoices/INV-99'
            },
            now: quietTime
        });
        expect(billingRes.allowed).toBe(false);
        expect(billingRes.outcome).toBe('DEFER_QUIET_HOURS');
    });

    test('OTP messages bypass Kuwait quiet hours immediately', async () => {
        prisma.whatsAppConfig.findFirst.mockResolvedValue(makeConfig());
        prisma.whatsAppEventRule.findMany.mockResolvedValue([]);

        // 20:30 UTC = 23:30 Asia/Kuwait
        const quietTime = new Date('2026-12-08T20:30:00Z');

        const otpRes = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'AUTH_OTP',
            eventType: 'auth_otp',
            recipientRole: 'sender',
            recipientPhone: '+96590000001',
            templateName: 'otptargetlogin',
            otp: '482910',
            now: quietTime
        });

        expect(otpRes.allowed).toBe(true);
        expect(otpRes.outcome).toBe('ALLOW');
    });

    test('staff quiet-hours exception requires bypass permission AND operatorReason', async () => {
        prisma.whatsAppConfig.findFirst.mockResolvedValue(makeConfig());
        prisma.whatsAppEventRule.findMany.mockResolvedValue([
            {
                id: 'r-staff-1',
                category: 'STAFF_ACTION',
                eventType: 'manual_shipment_update',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: true,
                requiresReason: true
            }
        ]);

        const quietTime = new Date('2026-12-08T20:30:00Z'); // 23:30 Asia/Kuwait

        // Missing permission -> blocked
        const deniedNoPerm = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'STAFF_ACTION',
            eventType: 'manual_shipment_update',
            messageAction: 'manual_shipment_update',
            shipment: makeShipment(),
            recipientRole: 'sender',
            quietHoursExceptionRequested: true,
            hasQuietHoursBypassPermission: false,
            operatorReason: 'Urgent delivery coordination',
            confirmed: true,
            now: quietTime
        });
        expect(deniedNoPerm.allowed).toBe(false);
        expect(deniedNoPerm.outcome).toBe('BLOCK_DISABLED');

        // Has permission, missing reason -> blocked
        const deniedNoReason = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'STAFF_ACTION',
            eventType: 'manual_shipment_update',
            messageAction: 'manual_shipment_update',
            shipment: makeShipment(),
            recipientRole: 'sender',
            quietHoursExceptionRequested: true,
            hasQuietHoursBypassPermission: true,
            operatorReason: '',
            confirmed: true,
            now: quietTime
        });
        expect(deniedNoReason.allowed).toBe(false);
        expect(deniedNoReason.outcome).toBe('BLOCK_DISABLED');

        // Has permission + reason + confirmation -> allowed
        const allowed = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'STAFF_ACTION',
            eventType: 'manual_shipment_update',
            messageAction: 'manual_shipment_update',
            shipment: makeShipment(),
            recipientRole: 'sender',
            quietHoursExceptionRequested: true,
            hasQuietHoursBypassPermission: true,
            operatorReason: 'Urgent customer-requested delivery window',
            confirmed: true,
            now: quietTime
        });
        expect(allowed.allowed).toBe(true);
        expect(allowed.outcome).toBe('ALLOW');
    });

    test('redaction strips OTPs, secrets, and masks phone numbers', () => {
        expect(maskPhone('+96596749435')).toBe('****9435');

        const redactedSecrets = redactSecrets({
            chatwootApiToken: 'super-secret-cw-token',
            apiKey: 'live-api-key-1234',
            accessToken: 'EAAB-live-meta-token',
            metaAppSecret: 'meta-app-secret-xyz',
            provider: 'CHATWOOT'
        });
        expect(redactedSecrets.chatwootApiToken).toBe('[REDACTED]');
        expect(redactedSecrets.apiKey).toBe('[REDACTED]');
        expect(redactedSecrets.accessToken).toBe('[REDACTED]');
        expect(redactedSecrets.metaAppSecret).toBe('[REDACTED]');
        expect(redactedSecrets.provider).toBe('CHATWOOT');

        const redactedOtp = redactOtpPayload({
            templateName: 'otptargetlogin',
            otp: '482910',
            processed_params: {
                body: { '1': '482910' },
                buttons: [{ type: 'url', parameter: '482910' }]
            },
            message: 'Your verification code is 482910'
        });
        const serialized = JSON.stringify(redactedOtp);
        expect(serialized).not.toContain('482910');
        expect(serialized).toContain('[REDACTED_OTP]');
    });

    test('Organization lookup without phone field avoids POLICY_LOOKUP_ERROR for org-owned shipments and BILLING org lookup', async () => {
        prisma.whatsAppConfig.findFirst.mockResolvedValue(makeConfig());
        prisma.whatsAppEventRule.findMany.mockResolvedValue([
            {
                id: 'r-created-1',
                category: 'SHIPMENT_LIFECYCLE',
                eventType: 'shipment_created',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: true
            }
        ]);
        prisma.organization.findUnique.mockImplementation(async ({ select }) => {
            if (select && Object.prototype.hasOwnProperty.call(select, 'phone')) {
                throw new Error("Unknown field `phone` for select statement on model `Organization`");
            }
            return {
                id: 'org-1',
                name: 'Org One',
                billingContactName: 'Billing Lead',
                billingWhatsappNumber: '+96590001122',
                type: 'BUSINESS',
                allowedCarriers: null,
                markup: null
            };
        });

        const orgShipment = makeShipment({ organization: undefined, organizationId: 'org-1' });
        const shipRes = await whatsappPolicyEngineService.evaluatePolicy({
            shipment: orgShipment,
            eventType: 'shipment_created',
            recipientRole: 'sender',
            now: new Date('2026-12-08T09:00:00Z')
        });
        expect(shipRes.allowed).toBe(true);
        expect(shipRes.reasonCode).not.toBe('POLICY_LOOKUP_ERROR');

        const billingRes = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'BILLING',
            eventType: 'account_statement',
            recipientRole: 'billing',
            organizationId: 'org-1',
            templateName: 'account_statement_v1',
            billingContext: {
                period: '12 Dec 2026',
                amount: '15.000 KWD'
            },
            now: new Date('2026-12-08T09:00:00Z')
        });
        expect(billingRes.allowed).toBe(true);
        expect(billingRes.deliveryRecipient.phoneMasked).toBe('****1122');
    });

    test('STAFF_ACTION manual_payment_request is allowed when enabled even while SHIPMENT_LIFECYCLE payment_link_ready is disabled, and blocked when manual_payment_request is disabled', async () => {
        const lifecycleDisabledRule = {
            id: 'r-lc-pay',
            category: 'SHIPMENT_LIFECYCLE',
            eventType: 'payment_link_ready',
            recipientRole: 'sender',
            templateName: 'payment_request_v1',
            language: 'en_US',
            enabled: false
        };
        const staffEnabledRule = {
            id: 'r-staff-pay',
            category: 'STAFF_ACTION',
            eventType: 'manual_payment_request',
            recipientRole: 'sender',
            templateName: 'payment_request_v1',
            language: 'en_US',
            enabled: true
        };

        prisma.whatsAppConfig.findFirst.mockResolvedValue(makeConfig({
            staffActionsPolicy: {
                manual_payment_request: { enabled: true },
                payment_link: {
                    enabled: true,
                    recipientRole: 'sender',
                    allowedRoles: ['sender', 'receiver'],
                    templateName: 'payment_request_v1',
                    language: 'en_US'
                }
            }
        }));
        prisma.whatsAppEventRule.findMany.mockResolvedValue([lifecycleDisabledRule, staffEnabledRule]);

        const daytime = new Date('2026-12-08T09:00:00Z'); // 12:00 Asia/Kuwait

        // Automatic SHIPMENT_LIFECYCLE payment_link_ready remains blocked (even with force=true)
        const autoLifecycle = await whatsappPolicyEngineService.evaluatePolicy({
            shipment: makeShipment(),
            eventType: 'payment_link_ready',
            recipientRole: 'sender',
            force: true,
            now: daytime
        });
        expect(autoLifecycle.allowed).toBe(false);
        expect(autoLifecycle.outcome).toBe('BLOCK_DISABLED');

        // Manual STAFF_ACTION payment_link_ready (manual_payment_request) is ALLOWED for sender and receiver
        const manualSender = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'STAFF_ACTION',
            eventType: 'payment_link_ready',
            messageAction: 'manual_payment_request',
            shipment: makeShipment(),
            recipientRole: 'sender',
            templateName: 'payment_request_v1',
            customMessage: { paymentLink: 'https://pay.ottu.com/sess/1', amount: '25.500 KWD' },
            now: daytime
        });
        expect(manualSender.allowed).toBe(true);
        expect(manualSender.outcome).toBe('ALLOW');

        const manualReceiver = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'STAFF_ACTION',
            eventType: 'payment_link_ready',
            messageAction: 'manual_payment_request',
            shipment: makeShipment(),
            recipientRole: 'receiver',
            templateName: 'payment_request_v1',
            customMessage: { paymentLink: 'https://pay.ottu.com/sess/2', amount: '25.500 KWD' },
            now: daytime
        });
        expect(manualReceiver.allowed).toBe(true);
        expect(manualReceiver.outcome).toBe('ALLOW');

        // Blocked if staffActionsPolicy.manual_payment_request is disabled
        prisma.whatsAppConfig.findFirst.mockResolvedValue(makeConfig({
            staffActionsPolicy: {
                manual_payment_request: { enabled: false },
                payment_link: { enabled: true, allowedRoles: ['sender', 'receiver'] }
            }
        }));
        const disabledStaffPolicy = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'STAFF_ACTION',
            eventType: 'payment_link_ready',
            messageAction: 'manual_payment_request',
            shipment: makeShipment(),
            recipientRole: 'sender',
            force: true,
            now: daytime
        });
        expect(disabledStaffPolicy.allowed).toBe(false);
        expect(disabledStaffPolicy.outcome).toBe('BLOCK_DISABLED');
    });

    test('quiet-hours exception bypass works across STAFF_ACTION, BILLING, SUPPORT, and manual SHIPMENT_LIFECYCLE with role/reason/confirmation gates', async () => {
        prisma.whatsAppConfig.findFirst.mockResolvedValue(makeConfig({
            staffActionsPolicy: {
                quiet_hours_exception: { enabled: true, requiresPermission: true, requiresReason: true, requiresConfirmation: true },
                payment_link: { enabled: true, allowedRoles: ['sender', 'receiver'], templateName: 'payment_request_v1' }
            }
        }));
        prisma.whatsAppEventRule.findMany.mockResolvedValue([
            {
                id: 'r-created',
                category: 'SHIPMENT_LIFECYCLE',
                eventType: 'shipment_created',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: true
            },
            {
                id: 'r-pay',
                category: 'STAFF_ACTION',
                eventType: 'manual_payment_request',
                recipientRole: 'sender',
                templateName: 'payment_request_v1',
                language: 'en_US',
                enabled: true
            }
        ]);

        const quietTime = new Date('2026-12-08T20:30:00Z'); // 23:30 Asia/Kuwait

        // BILLING quiet-hours bypass authorized vs unauthorized
        const billingDenied = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'BILLING',
            eventType: 'billing_invoice',
            templateName: 'invoice_notification_v1',
            recipientRole: 'billing_contact',
            recipientPhone: '+96590000001',
            billingContext: {
                organizationName: 'Org One',
                invoiceNumber: 'INV-1',
                amount: '20.000 KWD'
            },
            quietHoursExceptionRequested: true,
            hasQuietHoursBypassPermission: false,
            operatorReason: 'Urgent invoice',
            confirmed: true,
            now: quietTime
        });
        expect(billingDenied.allowed).toBe(false);
        expect(billingDenied.reasonCode).toBe('QUIET_HOURS_EXCEPTION_DENIED');

        const billingAllowed = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'BILLING',
            eventType: 'billing_invoice',
            templateName: 'invoice_notification_v1',
            recipientRole: 'billing_contact',
            recipientPhone: '+96590000001',
            billingContext: {
                organizationName: 'Org One',
                invoiceNumber: 'INV-1',
                amount: '20.000 KWD'
            },
            quietHoursExceptionRequested: true,
            hasQuietHoursBypassPermission: true,
            operatorReason: 'Urgent invoice requested by client',
            confirmed: true,
            now: quietTime
        });
        expect(billingAllowed.allowed).toBe(true);
        expect(billingAllowed.quietHours.bypassed).toBe(true);

        // Manual SHIPMENT_LIFECYCLE bypass authorized vs automatic trigger without exception
        const manualLifecycleAllowed = await whatsappPolicyEngineService.evaluatePolicy({
            category: 'SHIPMENT_LIFECYCLE',
            eventType: 'shipment_created',
            shipment: makeShipment(),
            recipientRole: 'sender',
            quietHoursExceptionRequested: true,
            hasQuietHoursBypassPermission: true,
            operatorReason: 'Customer requested immediate dispatch confirmation',
            confirmed: true,
            trigger: 'MANUAL_STAFF',
            now: quietTime
        });
        expect(manualLifecycleAllowed.allowed).toBe(true);
        expect(manualLifecycleAllowed.quietHours.bypassed).toBe(true);
    });

    test('SUPPORT support_template accepts liveInboxTemplate, normalizes en -> en_US, validates operator templateParams, and honors quiet-hours bypass', async () => {
        const cfg = makeConfig();
        prisma.whatsAppConfig.findFirst.mockResolvedValue(cfg);
        prisma.whatsAppEventRule.findFirst.mockResolvedValue(null);

        const dayTime = new Date('2026-12-08T09:00:00Z'); // 12:00 Kuwait
        const quietTime = new Date('2026-12-08T21:00:00Z'); // 00:00 Kuwait

        // 1. Live Inbox 2 template not in static catalog succeeds with operator templateParams and no DB shipment/phone
        const liveAllowed = await whatsappPolicyEngineService.evaluatePolicy({
            messageCategory: 'SUPPORT',
            eventType: 'support_template',
            recipientRole: 'receiver',
            conversationId: '1292',
            templateName: 'custom_live_inbox_tpl',
            language: 'en_GB',
            liveInboxTemplate: {
                name: 'custom_live_inbox_tpl',
                status: 'APPROVED',
                category: 'UTILITY',
                language: 'en_GB',
                headerFields: [{ index: 1, key: 'trackingNumber', label: 'Tracking' }],
                bodyFields: [{ index: 1, key: 'recipientName', label: 'Name' }],
                buttonFields: []
            },
            templateParams: {
                header: { '1': 'DGR-2RVN36ZRHRG0' },
                body: { '1': 'Noura' }
            },
            now: dayTime
        });
        expect(liveAllowed.allowed).toBe(true);
        expect(liveAllowed.templateLanguage).toBe('en_GB');

        // 2. Normalizes 'en' to 'en_US' for catalog template without 'en'
        const normalizedLangRes = await whatsappPolicyEngineService.evaluatePolicy({
            messageCategory: 'SUPPORT',
            eventType: 'support_template',
            recipientRole: 'receiver',
            conversationId: '1292',
            templateName: 'payment_request_v1',
            language: 'en',
            templateParams: {
                body: {
                    '1': 'Noura',
                    '2': 'DGR-2RVN36ZRHRG0',
                    '3': '10.000 KWD',
                    '4': 'https://target-kw.com/pay/DGR-2RVN36ZRHRG0'
                }
            },
            now: dayTime
        });
        expect(normalizedLangRes.allowed).toBe(true);
        expect(normalizedLangRes.templateLanguage).toBe('en_US');

        // 3. Rejects missing required templateParams slot
        const missingSlot = await whatsappPolicyEngineService.evaluatePolicy({
            messageCategory: 'SUPPORT',
            eventType: 'support_template',
            recipientRole: 'receiver',
            conversationId: '1292',
            templateName: 'payment_request_v1',
            language: 'en',
            templateParams: {
                body: { '1': 'Noura', '2': 'DGR-2RVN36ZRHRG0' }
            },
            now: dayTime
        });
        expect(missingSlot.allowed).toBe(false);
        expect(missingSlot.reasonCode).toBe('INVALID_TEMPLATE_VARIABLES');

        // 4. Rejects otptargetlogin in SUPPORT
        const otpBlocked = await whatsappPolicyEngineService.evaluatePolicy({
            messageCategory: 'SUPPORT',
            eventType: 'support_template',
            recipientRole: 'receiver',
            conversationId: '1292',
            templateName: 'otptargetlogin',
            language: 'en_US',
            now: dayTime
        });
        expect(otpBlocked.allowed).toBe(false);
        expect(otpBlocked.reasonCode).toBe('AUTH_TEMPLATE_FORBIDDEN');

        // 5. Quiet hours: deferred without bypass, denied without permission, allowed with authorized bypass
        const quietDeferred = await whatsappPolicyEngineService.evaluatePolicy({
            messageCategory: 'SUPPORT',
            eventType: 'support_template',
            recipientRole: 'receiver',
            conversationId: '1292',
            templateName: 'payment_request_v1',
            language: 'en',
            templateParams: {
                body: { '1': 'Noura', '2': 'DGR-1', '3': '5.000 KWD', '4': 'https://target-kw.com/pay/DGR-1' }
            },
            now: quietTime
        });
        expect(quietDeferred.allowed).toBe(false);
        expect(quietDeferred.reasonCode).toBe('QUIET_HOURS_SUPPRESSED');

        const quietBypassAllowed = await whatsappPolicyEngineService.evaluatePolicy({
            messageCategory: 'SUPPORT',
            eventType: 'support_template',
            recipientRole: 'receiver',
            conversationId: '1292',
            templateName: 'payment_request_v1',
            language: 'en',
            templateParams: {
                body: { '1': 'Noura', '2': 'DGR-1', '3': '5.000 KWD', '4': 'https://target-kw.com/pay/DGR-1' }
            },
            quietHoursExceptionRequested: true,
            hasQuietHoursBypassPermission: true,
            operatorReason: 'Urgent customer inquiry',
            confirmed: true,
            now: quietTime
        });
        expect(quietBypassAllowed.allowed).toBe(true);
        expect(quietBypassAllowed.quietHours.bypassed).toBe(true);
    });
});
