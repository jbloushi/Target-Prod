jest.mock('../src/config/database', () => ({
    prisma: {
        whatsAppConfig: {
            findFirst: jest.fn(),
            create: jest.fn()
        },
        whatsAppEventRule: {
            findMany: jest.fn(),
            findFirst: jest.fn()
        },
        whatsAppPolicyDecision: {
            create: jest.fn()
        },
        shipment: {
            findFirst: jest.fn(),
            findUnique: jest.fn(),
            update: jest.fn()
        },
        organization: {
            findUnique: jest.fn()
        },
        invoice: {
            findUnique: jest.fn()
        },
        invoiceDeliveryLog: {
            create: jest.fn()
        },
        shipmentNotificationLog: {
            findFirst: jest.fn(),
            findUnique: jest.fn(),
            findMany: jest.fn(),
            create: jest.fn(),
            update: jest.fn()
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
            provider: 'SHIPMENT_WHATSAPP',
            serviceUrl: 'https://msg.target-kw.com'
        }
    })),
    isOrganizationWhatsappEnabled: jest.fn(() => true)
}));

jest.mock('../src/services/whatsappDispatch.service', () => ({
    beginDispatchAttempt: jest.fn().mockResolvedValue({ id: 'attempt-1' }),
    completeDispatchAttempt: jest.fn().mockResolvedValue({}),
    hasDuplicateAcceptedSend: jest.fn().mockResolvedValue({ duplicate: false }),
    claimNotificationRowLease: jest.fn().mockResolvedValue(true),
    releaseNotificationRowLease: jest.fn().mockResolvedValue(true),
    detectSenderMismatch: jest.fn().mockReturnValue(false),
    createFallbackApproval: jest.fn().mockResolvedValue(null)
}));

jest.mock('../src/services/whatsappDecisionLog.service', () => ({
    recordDisabledEvent: jest.fn().mockResolvedValue({ logId: 'log-disabled-1' }),
    recordPolicyDecision: jest.fn().mockResolvedValue({ logId: 'log-dec-1', decisionId: 'dec-1' }),
    createPolicyDecisionRow: jest.fn().mockResolvedValue({ id: 'dec-1' })
}));

jest.mock('../src/services/chatwootNotificationService', () => ({
    isShipmentConfirmationEvent: jest.fn(() => false),
    sendShipmentNotification: jest.fn(),
    getNotificationTargets: jest.fn(() => []),
    buildShipmentNotificationContext: jest.fn((shipment) => ({
        trackingNumber: shipment?.trackingNumber || 'TRK-QB-001',
        publicTrackingLink: `https://target-kw.com/track/${shipment?.trackingNumber || 'TRK-QB-001'}`,
        updatedAt: new Date('2026-12-08T08:00:00Z'),
        shipmentDateDisplay: '8 December 2026'
    }))
}));

jest.mock('../src/services/ottuPayment.service', () => ({
    createPaymentSession: jest.fn().mockResolvedValue({
        checkoutUrl: 'https://pay.ottu.com/checkout/sess-123',
        amount: 25.5,
        currency: 'KWD',
        gateway: 'ottu'
    })
}));

jest.mock('../src/services/financeLedger.service', () => ({
    getOrganizationOverview: jest.fn().mockResolvedValue({ balance: 120.5, unappliedCash: 0 })
}));

jest.mock('../src/middleware/authorize.middleware', () => ({
    canAccessShipment: jest.fn(() => true),
    canAccessOrganization: jest.fn(() => true)
}));

jest.mock('../src/utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
}));

const axios = require('axios');
const { prisma } = require('../src/config/database');
const chatwootNotificationService = require('../src/services/chatwootNotificationService');
const whatsappIntegration = require('../src/services/whatsappIntegration.service');
const whatsappPolicyEngine = require('../src/services/whatsappPolicyEngine.service');
const adminWhatsAppLogs = require('../src/controllers/adminWhatsAppLogs.controller');
const shipmentOps = require('../src/controllers/shipment-ops.controller');
const financeController = require('../src/controllers/finance.controller');
const supportChatController = require('../src/controllers/supportChat.controller');

function mockRes() {
    const res = {
        statusCode: 200,
        body: null,
        status: jest.fn(function status(code) {
            res.statusCode = code;
            return res;
        }),
        json: jest.fn(function json(payload) {
            res.body = payload;
            return res;
        })
    };
    return res;
}

function makePolicyConfig(overrides = {}) {
    return {
        id: 'wa-cfg-1',
        version: 1,
        enabled: true,
        provider: 'SHIPMENT_WHATSAPP',
        fallbackProvider: 'NONE',
        serviceUrl: 'https://msg.target-kw.com',
        chatwootBaseUrl: 'https://inbox.mawthook.io',
        chatwootAccountId: '1',
        chatwootInboxId: '2',
        expectedSenderId: '2',
        expectedSenderPhone: '+96596749435',
        expectedSenderInboxId: '2',
        defaultLanguage: 'en_US',
        quietHoursEnabled: true,
        quietHoursStart: '00:00',
        quietHoursEnd: '23:59',
        quietHoursTimezone: 'Asia/Kuwait',
        allowDeliveryQuietHours: false,
        repetitionConfig: { mode: 'PER_TRANSITION' },
        staffActionsPolicy: {
            payment_link: {
                enabled: true,
                recipientRole: 'sender',
                allowedRoles: ['sender', 'receiver'],
                templateName: 'payment_request_v1',
                language: 'en_US'
            },
            location_request: {
                enabled: true,
                recipientRole: 'receiver',
                templateName: 'location_request_v1',
                language: 'en_US'
            },
            confirmed_resend: {
                enabled: true,
                requiresReason: true,
                requiresConfirmation: true
            },
            quiet_hours_exception: {
                enabled: true,
                requiresPermission: true,
                requiresReason: true,
                requiresConfirmation: true
            }
        },
        authOtpPolicy: { enabled: true, bypassQuietHours: true, templateName: 'otptargetlogin' },
        billingPolicy: {
            enabled: true,
            statementTemplateName: 'account_statement_v1',
            invoiceTemplateName: 'invoice_notification_v1',
            language: 'en_US',
            quietHoursEnabled: true,
            quietHoursStart: '00:00',
            quietHoursEnd: '23:59',
            quietHoursTimezone: 'Asia/Kuwait'
        },
        supportPolicy: { enabled: true, quietHoursAppliesToTemplates: true },
        rules: [],
        ...overrides
    };
}

function makeShipment(overrides = {}) {
    return {
        id: 'shp-1',
        trackingNumber: 'TRK-QB-001',
        organizationId: 'org-1',
        remainingBalance: 25.5,
        price: 25.5,
        currency: 'KWD',
        createdAt: new Date('2026-12-08T08:00:00Z'),
        locationToken: 'loc-token-abc',
        locationTokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        origin: {
            contactPerson: 'Shipper Corp',
            phone: '+96590000001',
            city: 'Kuwait City',
            countryCode: 'KW'
        },
        destination: {
            contactPerson: 'Consignee Person',
            phone: '+96590000002',
            city: 'Salmiya',
            countryCode: 'KW'
        },
        ...overrides
    };
}

describe('WhatsApp Payment-Link Fixes & End-to-End Quiet-Hours Exception Bypass', () => {
    beforeEach(() => {
        jest.clearAllMocks();

        prisma.whatsAppConfig.findFirst.mockResolvedValue(makePolicyConfig());
        prisma.whatsAppEventRule.findMany.mockResolvedValue([
            {
                id: 'rule-lc-pay',
                category: 'SHIPMENT_LIFECYCLE',
                eventType: 'payment_link_ready',
                recipientRole: 'sender',
                templateName: 'payment_request_v1',
                language: 'en_US',
                enabled: false
            },
            {
                id: 'rule-staff-pay',
                category: 'STAFF_ACTION',
                eventType: 'manual_payment_request',
                recipientRole: 'sender',
                templateName: 'payment_request_v1',
                language: 'en_US',
                enabled: true
            },
            {
                id: 'rule-lc-created',
                category: 'SHIPMENT_LIFECYCLE',
                eventType: 'shipment_created',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: true
            },
            {
                id: 'rule-lc-ofd',
                category: 'SHIPMENT_LIFECYCLE',
                eventType: 'out_for_delivery',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: true
            },
            {
                id: 'rule-staff-loc',
                category: 'STAFF_ACTION',
                eventType: 'location_request',
                recipientRole: 'receiver',
                templateName: 'location_request_v1',
                language: 'en_US',
                enabled: true
            },
            {
                id: 'rule-staff-resend',
                category: 'STAFF_ACTION',
                eventType: 'confirmed_resend',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                language: 'en_US',
                enabled: true,
                requiresReason: true
            }
        ]);

        // Reject if any code attempts to select non-existent `Organization.phone`
        prisma.organization.findUnique.mockImplementation(async ({ select }) => {
            if (select && Object.prototype.hasOwnProperty.call(select, 'phone')) {
                throw new Error("PrismaClientValidationError: Unknown field `phone` for select statement on model `Organization`");
            }
            return {
                id: 'org-1',
                name: 'Target Client Org',
                billingContactName: 'Finance Manager',
                billingWhatsappNumber: '+96590009999',
                type: 'BUSINESS',
                allowedCarriers: null,
                markup: null,
                currency: 'KWD',
                balance: 120.5,
                creditLimit: 500,
                unappliedBalance: 0,
                members: []
            };
        });

        prisma.shipment.findFirst.mockResolvedValue(makeShipment());
        prisma.shipment.findUnique.mockResolvedValue(makeShipment());
        prisma.shipmentNotificationLog.findFirst.mockResolvedValue(null);
        prisma.shipmentNotificationLog.create.mockResolvedValue({ id: 'log-100' });
        prisma.shipmentNotificationLog.update.mockResolvedValue({ id: 'log-100', status: 'SENT' });
        prisma.invoice.findUnique.mockResolvedValue({
            id: 'inv-1',
            invoiceNumber: 'INV-2026-01',
            organizationId: 'org-1',
            total: 42.25,
            currency: 'KWD',
            dueDate: new Date('2026-12-20T00:00:00Z'),
            status: 'issued',
            lines: [{ id: 'line-1' }],
            organization: {
                id: 'org-1',
                name: 'Target Client Org',
                billingContactName: 'Finance Manager',
                billingWhatsappNumber: '+96590009999',
                members: []
            }
        });
        prisma.invoiceDeliveryLog.create.mockResolvedValue({ id: 'inv-del-1' });

        axios.post.mockResolvedValue({
            status: 200,
            data: { success: true, messageId: 'msg-ok-1' }
        });
    });

    describe('sendPaymentLink (shipment-ops.controller)', () => {
        test('allows manager quiet-hours exception bypass for org-owned shipment payment link (sender & receiver) even when lifecycle payment_link_ready is disabled', async () => {
            for (const recipientRole of ['sender', 'receiver']) {
                const req = {
                    params: { trackingNumber: 'TRK-QB-001' },
                    user: { id: 'mgr-1', name: 'Ops Manager', role: 'manager' },
                    body: {
                        recipientRole,
                        quietHoursExceptionRequested: true,
                        operatorReason: 'Customer requested immediate link',
                        confirmed: true
                    }
                };
                const res = mockRes();
                await shipmentOps.sendPaymentLink(req, res);

                expect(res.statusCode).toBe(200);
                expect(res.body.success).toBe(true);
                expect(res.body.paymentLink).toBe('https://pay.ottu.com/checkout/sess-123');
            }
        });

        test('returns 403 QUIET_HOURS_EXCEPTION_DENIED for unauthorized staff role', async () => {
            const req = {
                params: { trackingNumber: 'TRK-QB-001' },
                user: { id: 'staff-1', name: 'Staff Agent', role: 'staff' },
                body: {
                    recipientRole: 'sender',
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Urgent',
                    confirmed: true
                }
            };
            const res = mockRes();
            await shipmentOps.sendPaymentLink(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.code).toBe('QUIET_HOURS_EXCEPTION_DENIED');
            expect(axios.post).not.toHaveBeenCalled();
        });

        test('returns 202 QUEUED during quiet hours when no exception is requested', async () => {
            const req = {
                params: { trackingNumber: 'TRK-QB-001' },
                user: { id: 'staff-1', name: 'Staff Agent', role: 'staff' },
                body: {
                    recipientRole: 'sender'
                }
            };
            const res = mockRes();
            await shipmentOps.sendPaymentLink(req, res);

            expect(res.statusCode).toBe(202);
            expect(res.body.queued).toBe(true);
            expect(res.body.dispatchStatus).toBe('QUEUED');
        });
    });

    describe('sendManualPaymentLinkNotice (adminWhatsAppLogs.controller)', () => {
        test('allows admin quiet-hours exception bypass, returns 403 for staff, and returns 202 when queued', async () => {
            const okReq = {
                params: { trackingNumber: 'TRK-QB-001' },
                user: { id: 'adm-1', name: 'Admin User', role: 'admin' },
                body: {
                    customPaymentUrl: 'https://pay.ottu.com/checkout/manual-1',
                    amount: '25.500',
                    recipientRole: 'receiver',
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Approved manual payment override',
                    confirmed: true
                }
            };
            const okRes = mockRes();
            await adminWhatsAppLogs.sendManualPaymentLinkNotice(okReq, okRes);
            expect(okRes.statusCode).toBe(200);
            expect(okRes.body.success).toBe(true);

            const deniedReq = {
                ...okReq,
                user: { id: 'staff-1', name: 'Staff User', role: 'staff' }
            };
            const deniedRes = mockRes();
            await adminWhatsAppLogs.sendManualPaymentLinkNotice(deniedReq, deniedRes);
            expect(deniedRes.statusCode).toBe(403);
            expect(deniedRes.body.code).toBe('QUIET_HOURS_EXCEPTION_DENIED');

            const queuedReq = {
                params: { trackingNumber: 'TRK-QB-001' },
                user: { id: 'adm-1', name: 'Admin User', role: 'admin' },
                body: {
                    customPaymentUrl: 'https://pay.ottu.com/checkout/manual-2',
                    amount: '25.500',
                    recipientRole: 'sender'
                }
            };
            const queuedRes = mockRes();
            await adminWhatsAppLogs.sendManualPaymentLinkNotice(queuedReq, queuedRes);
            expect(queuedRes.statusCode).toBe(202);
            expect(queuedRes.body.queued).toBe(true);
            expect(queuedRes.body.dispatchStatus).toBe('QUEUED');
        });
    });

    describe('manualSendNotification, sendShipmentWhatsApp, resendNotification (adminWhatsAppLogs.controller)', () => {
        test('manualSendNotification supports 200 authorized bypass, 403 denied bypass, and 202 queued without 400 rejection', async () => {
            const queuedRes = mockRes();
            await adminWhatsAppLogs.manualSendNotification({
                user: { id: 'staff-1', name: 'Staff', role: 'staff' },
                body: { trackingNumber: 'TRK-QB-001', recipientRole: 'sender', eventType: 'out_for_delivery' }
            }, queuedRes);
            expect(queuedRes.statusCode).toBe(202);
            expect(queuedRes.body.queued).toBe(true);

            const deniedRes = mockRes();
            await adminWhatsAppLogs.manualSendNotification({
                user: { id: 'staff-1', name: 'Staff', role: 'staff' },
                body: {
                    trackingNumber: 'TRK-QB-001',
                    recipientRole: 'sender',
                    eventType: 'out_for_delivery',
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Urgent',
                    confirmed: true
                }
            }, deniedRes);
            expect(deniedRes.statusCode).toBe(403);
            expect(deniedRes.body.code).toBe('QUIET_HOURS_EXCEPTION_DENIED');

            const okRes = mockRes();
            await adminWhatsAppLogs.manualSendNotification({
                user: { id: 'mgr-1', name: 'Manager', role: 'manager' },
                body: {
                    trackingNumber: 'TRK-QB-001',
                    recipientRole: 'sender',
                    eventType: 'out_for_delivery',
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Customer urgent request',
                    confirmed: true
                }
            }, okRes);
            expect(okRes.statusCode).toBe(200);
            expect(okRes.body.success).toBe(true);
        });

        test('sendShipmentWhatsApp supports 200 authorized bypass, 403 denied bypass, and 202 queued', async () => {
            const deniedRes = mockRes();
            await adminWhatsAppLogs.sendShipmentWhatsApp({
                params: { trackingNumber: 'TRK-QB-001' },
                user: { id: 'staff-1', name: 'Staff', role: 'staff' },
                body: {
                    recipientRole: 'sender',
                    eventType: 'out_for_delivery',
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Urgent',
                    confirmed: true
                }
            }, deniedRes);
            expect(deniedRes.statusCode).toBe(403);
            expect(deniedRes.body.code).toBe('QUIET_HOURS_EXCEPTION_DENIED');

            const okRes = mockRes();
            await adminWhatsAppLogs.sendShipmentWhatsApp({
                params: { trackingNumber: 'TRK-QB-001' },
                user: { id: 'admin-1', name: 'Admin', role: 'admin' },
                body: {
                    recipientRole: 'sender',
                    eventType: 'out_for_delivery',
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Customer confirmed urgent notice',
                    confirmed: true
                }
            }, okRes);
            expect(okRes.statusCode).toBe(200);
            expect(okRes.body.success).toBe(true);
        });

        test('resendNotification forwards quiet-hours & actor fields on Chatwoot and WhatsApp paths and maps 403/202/200', async () => {
            prisma.shipmentNotificationLog.findUnique.mockResolvedValue({
                id: 'log-fail-1',
                trackingNumber: 'TRK-QB-001',
                eventType: 'out_for_delivery',
                recipientRole: 'sender',
                recipientName: 'Shipper Corp',
                templateName: 'shipment_confirmation_2',
                status: 'FAILED'
            });

            // WhatsApp path: 403 on unauthorized role
            const deniedRes = mockRes();
            await adminWhatsAppLogs.resendNotification({
                params: { id: 'log-fail-1' },
                originalUrl: '/api/admin/whatsapp/logs/log-fail-1/resend',
                user: { id: 'staff-1', name: 'Staff', role: 'staff' },
                body: {
                    operatorReason: 'Retry failed message',
                    quietHoursExceptionRequested: true,
                    confirmed: true
                }
            }, deniedRes);
            expect(deniedRes.statusCode).toBe(403);
            expect(deniedRes.body.code).toBe('QUIET_HOURS_EXCEPTION_DENIED');

            // WhatsApp path: 200 on authorized bypass
            const okRes = mockRes();
            await adminWhatsAppLogs.resendNotification({
                params: { id: 'log-fail-1' },
                originalUrl: '/api/admin/whatsapp/logs/log-fail-1/resend',
                user: { id: 'admin-1', name: 'Admin', role: 'admin' },
                body: {
                    operatorReason: 'Retry failed message immediately',
                    quietHoursExceptionRequested: true,
                    confirmed: true
                }
            }, okRes);
            expect(okRes.statusCode).toBe(200);
            expect(okRes.body.success).toBe(true);

            // Chatwoot path: 202 when queued and 403 when denied
            chatwootNotificationService.isShipmentConfirmationEvent.mockReturnValueOnce(true);
            chatwootNotificationService.sendShipmentNotification.mockResolvedValueOnce({
                skipped: true,
                reason: 'QUIET_HOURS_SUPPRESSED',
                results: [{ target: 'sender', status: 'QUEUED', reason: 'QUIET_HOURS_SUPPRESSED', queuedDueAt: new Date('2026-12-09T05:00:00Z') }]
            });
            const cwQueuedRes = mockRes();
            await adminWhatsAppLogs.resendNotification({
                params: { id: 'log-fail-1' },
                originalUrl: '/api/admin/whatsapp/logs/log-fail-1/resend',
                user: { id: 'admin-1', name: 'Admin', role: 'admin' },
                body: { operatorReason: 'Retry during quiet hours', confirmed: true }
            }, cwQueuedRes);
            expect(cwQueuedRes.statusCode).toBe(202);
            expect(cwQueuedRes.body.queued).toBe(true);
            expect(chatwootNotificationService.sendShipmentNotification).toHaveBeenCalledWith(
                'out_for_delivery',
                expect.any(Object),
                expect.objectContaining({
                    actorId: 'admin-1',
                    actorName: 'Admin',
                    isConfirmedResend: true,
                    hasQuietHoursBypassPermission: true,
                    confirmed: true,
                    trigger: 'MANUAL_STAFF'
                })
            );
        });
    });

    describe('finance.controller (sendStatementNotification & sendInvoiceWhatsApp)', () => {
        test('allows accounting/manager quiet-hours bypass, denies unauthorized role with 403, and queues with 202', async () => {
            // Statement: 403 on unauthorized role
            const stmtDenied = mockRes();
            await financeController.sendStatementNotification({
                params: { orgId: 'org-1' },
                user: { id: 'staff-1', name: 'Staff', role: 'staff' },
                body: {
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Need statement now',
                    confirmed: true
                }
            }, stmtDenied);
            expect(stmtDenied.statusCode).toBe(403);
            expect(stmtDenied.body.code).toBe('QUIET_HOURS_EXCEPTION_DENIED');

            // Statement: 202 when deferred
            const stmtQueued = mockRes();
            await financeController.sendStatementNotification({
                params: { orgId: 'org-1' },
                user: { id: 'acc-1', name: 'Accountant', role: 'accounting' },
                body: {}
            }, stmtQueued);
            expect(stmtQueued.statusCode).toBe(202);
            expect(stmtQueued.body.queued).toBe(true);

            // Statement: 200 on authorized bypass
            const stmtOk = mockRes();
            await financeController.sendStatementNotification({
                params: { orgId: 'org-1' },
                user: { id: 'acc-1', name: 'Accountant', role: 'accounting' },
                body: {
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Client requested urgent EOD statement',
                    confirmed: true
                }
            }, stmtOk);
            expect(stmtOk.statusCode).toBe(200);
            expect(stmtOk.body.success).toBe(true);

            // Invoice: 403 on unauthorized role, 200 on authorized bypass
            const invDenied = mockRes();
            await financeController.sendInvoiceWhatsApp({
                params: { invoiceId: 'inv-1' },
                user: { id: 'staff-1', name: 'Staff', role: 'staff' },
                body: {
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Urgent invoice',
                    confirmed: true
                }
            }, invDenied);
            expect(invDenied.statusCode).toBe(403);
            expect(invDenied.body.code).toBe('QUIET_HOURS_EXCEPTION_DENIED');

            const invOk = mockRes();
            await financeController.sendInvoiceWhatsApp({
                params: { invoiceId: 'inv-1' },
                user: { id: 'mgr-1', name: 'Finance Mgr', role: 'manager' },
                body: {
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Client asked for urgent invoice',
                    confirmed: true
                }
            }, invOk);
            expect(invOk.statusCode).toBe(200);
            expect(invOk.body.success).toBe(true);
        });
    });

    describe('supportChat.controller (requestLocation)', () => {
        test('allows manager quiet-hours bypass, denies staff with 403, and queues with 202', async () => {
            const deniedRes = mockRes();
            await supportChatController.requestLocation({
                user: { id: 'staff-1', name: 'Support Agent', role: 'staff' },
                body: {
                    trackingNumber: 'TRK-QB-001',
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Customer on live chat',
                    confirmed: true
                }
            }, deniedRes);
            expect(deniedRes.statusCode).toBe(403);
            expect(deniedRes.body.code).toBe('QUIET_HOURS_EXCEPTION_DENIED');

            const queuedRes = mockRes();
            await supportChatController.requestLocation({
                user: { id: 'staff-1', name: 'Support Agent', role: 'staff' },
                body: { trackingNumber: 'TRK-QB-001' }
            }, queuedRes);
            expect(queuedRes.statusCode).toBe(202);
            expect(queuedRes.body.queued).toBe(true);

            const okRes = mockRes();
            await supportChatController.requestLocation({
                user: { id: 'mgr-1', name: 'Support Mgr', role: 'manager' },
                body: {
                    trackingNumber: 'TRK-QB-001',
                    quietHoursExceptionRequested: true,
                    operatorReason: 'Customer confirmed live chat pin request',
                    confirmed: true
                }
            }, okRes);
            expect(okRes.statusCode).toBe(200);
            expect(okRes.body.success).toBe(true);
        });
    });

    describe('whatsappIntegration.service return shape', () => {
        test('sendNotification returns allowed=false, reasonCode, and policyDecision when blocked', async () => {
            const blocked = await whatsappIntegration.sendNotification({
                shipment: makeShipment(),
                recipientRole: 'sender',
                eventType: 'payment_link_ready',
                force: true
            });
            expect(blocked.allowed).toBe(false);
            expect(blocked.reasonCode).toBe('EVENT_RULE_DISABLED');
            expect(blocked.policyDecision).toEqual(expect.objectContaining({
                allowed: false,
                reasonCode: 'EVENT_RULE_DISABLED'
            }));
        });

        test('whatsappPolicyEngine is exported and avoids POLICY_LOOKUP_ERROR on org lookup', async () => {
            prisma.whatsAppConfig.findFirst.mockResolvedValueOnce(makePolicyConfig({
                quietHoursStart: '22:00',
                quietHoursEnd: '08:00'
            }));
            const res = await whatsappPolicyEngine.evaluatePolicy({
                shipment: makeShipment(),
                eventType: 'shipment_created',
                recipientRole: 'sender',
                now: new Date('2026-12-08T09:00:00Z')
            });
            expect(res.allowed).toBe(true);
        });
    });
});
