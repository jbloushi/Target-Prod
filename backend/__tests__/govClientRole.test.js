const {
    CAPABILITIES,
    hasCapability,
    isPlatformRole,
    isOrganizationRateSuppressed,
    isOrganizationWhatsappEnabled,
    isUserRateSuppressed,
    redactShipmentRates,
    redactOrganizationFinancials,
    redactUserFinancials
} = require('../src/middleware/rbac.policy');
const { scopeShipmentWhere, canAccessShipment } = require('../src/middleware/authorize.middleware');
const { generateCarrierInvoicePdf } = require('../src/utils/carrierPdfMock');
const { createMockRes } = require('../testUtils');

describe('Government Client Role (gov_client) & Organization-Wide Rate Suppression', () => {
    describe('1. RBAC Capabilities & Rate Suppression Helpers', () => {
        test('gov_client has shipment creation, carrier booking, own-shipment, documents, and API key capabilities, and ZERO finance/pricing/cost capabilities', () => {
            expect(isPlatformRole('gov_client')).toBe(false);
            expect(hasCapability('gov_client', CAPABILITIES.CREATE_SHIPMENTS)).toBe(true);
            expect(hasCapability('gov_client', CAPABILITIES.BOOK_CARRIERS)).toBe(true);
            expect(hasCapability('gov_client', CAPABILITIES.VIEW_OWN_SHIPMENTS)).toBe(true);
            expect(hasCapability('gov_client', CAPABILITIES.VIEW_DOCUMENTS)).toBe(true);
            expect(hasCapability('gov_client', CAPABILITIES.GENERATE_API_KEY)).toBe(true);

            // Denied capabilities
            expect(hasCapability('gov_client', CAPABILITIES.VIEW_ALL_SHIPMENTS)).toBe(false);
            expect(hasCapability('gov_client', CAPABILITIES.VIEW_FINANCE)).toBe(false);
            expect(hasCapability('gov_client', CAPABILITIES.VIEW_INVOICES)).toBe(false);
            expect(hasCapability('gov_client', CAPABILITIES.VIEW_COST_DATA)).toBe(false);
            expect(hasCapability('gov_client', CAPABILITIES.MANAGE_PRICING)).toBe(false);
            expect(hasCapability('gov_client', CAPABILITIES.MANAGE_USERS)).toBe(false);
            expect(hasCapability('gov_client', CAPABILITIES.MANAGE_ORG_USERS)).toBe(false);
            expect(hasCapability('gov_client', CAPABILITIES.MANAGE_ORGS)).toBe(false);
        });

        test('isUserRateSuppressed returns true for gov_client and for any org_manager/org_agent in a rate-suppressed organization', () => {
            expect(isUserRateSuppressed({ id: 'u1', role: 'gov_client' })).toBe(true);

            const govOrg = { id: 'org-gov', type: 'GOVERNMENT', allowedCarriers: { suppressRates: true } };
            const customSuppressedOrg = { id: 'org-custom', type: 'BUSINESS', allowedCarriers: { suppressRates: true } };
            const standardOrg = { id: 'org-std', type: 'BUSINESS', allowedCarriers: {} };

            expect(isOrganizationRateSuppressed(govOrg)).toBe(true);
            expect(isOrganizationRateSuppressed(customSuppressedOrg)).toBe(true);
            expect(isOrganizationRateSuppressed(standardOrg)).toBe(false);

            expect(isUserRateSuppressed({ id: 'm1', role: 'org_manager' }, govOrg)).toBe(true);
            expect(isUserRateSuppressed({ id: 'm2', role: 'org_manager', organization: customSuppressedOrg })).toBe(true);
            expect(isUserRateSuppressed({ id: 'm3', role: 'org_manager' }, standardOrg)).toBe(false);

            // Platform roles are never rate-suppressed
            expect(isUserRateSuppressed({ id: 'a1', role: 'admin' }, govOrg)).toBe(false);
            expect(isUserRateSuppressed({ id: 's1', role: 'staff' }, govOrg)).toBe(false);
        });

        test('isOrganizationWhatsappEnabled defaults to true and respects enableWhatsappNotifications === false', () => {
            expect(isOrganizationWhatsappEnabled(null)).toBe(true);
            expect(isOrganizationWhatsappEnabled({ allowedCarriers: {} })).toBe(true);
            expect(isOrganizationWhatsappEnabled({ allowedCarriers: { enableWhatsappNotifications: true } })).toBe(true);
            expect(isOrganizationWhatsappEnabled({ allowedCarriers: { enableWhatsappNotifications: false } })).toBe(false);
        });

        test('redactShipmentRates strips all pricing, balance, markup, and Target Shipment Receipt fields while preserving AWB and Commercial/Customs Invoice', () => {
            const rawShipment = {
                id: 'sh-1',
                trackingNumber: 'DGR-1001',
                price: 24.5,
                costPrice: 14.2,
                estimatedCost: 24.5,
                actualCost: 14.2,
                totalPaid: 0,
                remainingBalance: 24.5,
                markupAmount: 10.3,
                pricingSnapshot: { finalPrice: 24.5, costPrice: 14.2 },
                paymentBreakdown: { knet: 24.5 },
                codAmount: 15,
                codCollectedAmount: 0,
                organization: {
                    id: 'org-gov',
                    name: 'Ministry of Health',
                    balance: 450,
                    creditLimit: 5000,
                    unappliedBalance: 0,
                    markup: { percentage: 15 }
                },
                documents: {
                    labelUrl: '/uploads/waybills/DGR-1001.pdf',
                    invoiceUrl: '/uploads/invoices/DGR-1001.pdf',
                    receiptUrl: '/uploads/receipts/DGR-1001-receipt.pdf',
                    target_shipment_receipt: { url: '/uploads/receipts/DGR-1001-receipt.pdf' },
                    files: [
                        { type: 'WAYBILL', url: '/uploads/waybills/DGR-1001.pdf' },
                        { type: 'COMMERCIAL_INVOICE', url: '/uploads/invoices/DGR-1001.pdf' },
                        { type: 'TARGET_SHIPMENT_RECEIPT', url: '/uploads/receipts/DGR-1001-receipt.pdf' }
                    ]
                }
            };

            const redacted = redactShipmentRates(rawShipment);

            expect(redacted.price).toBeNull();
            expect(redacted.costPrice).toBeNull();
            expect(redacted.estimatedCost).toBeNull();
            expect(redacted.actualCost).toBeNull();
            expect(redacted.totalPaid).toBeNull();
            expect(redacted.remainingBalance).toBeNull();
            expect(redacted.markupAmount).toBeNull();
            expect(redacted.pricingSnapshot.totalPrice).toBeNull();
            expect(redacted.pricingSnapshot.carrierRate).toBeNull();
            expect(redacted.paymentBreakdown).toBeNull();
            expect(redacted.codAmount).toBeNull();
            expect(redacted.organization.balance).toBeNull();
            expect(redacted.organization.creditLimit).toBeNull();
            expect(redacted.organization.markup).toBeNull();

            // Carrier AWB & Commercial Invoice preserved; Target Receipt stripped
            expect(redacted.documents.labelUrl).toBe('/uploads/waybills/DGR-1001.pdf');
            expect(redacted.documents.invoiceUrl).toBe('/uploads/invoices/DGR-1001.pdf');
            expect(redacted.documents.receiptUrl).toBeUndefined();
            expect(redacted.documents.target_shipment_receipt).toBeUndefined();
            expect(redacted.documents.files).toHaveLength(2);
            expect(redacted.documents.files.map((f) => f.type)).toEqual(['WAYBILL', 'COMMERCIAL_INVOICE']);
        });

        test('redactUserFinancials and redactOrganizationFinancials strip balances, credit limits, and markups', () => {
            const rawUser = {
                id: 'u-gov',
                role: 'gov_client',
                creditLimit: 1000,
                markup: { percentage: 10, flat: 2 },
                organization: {
                    id: 'org-gov',
                    name: 'Gov Entity',
                    balance: 250,
                    creditLimit: 5000,
                    unappliedBalance: 10,
                    markup: { percentage: 10 }
                }
            };
            const cleanUser = redactUserFinancials(rawUser);
            expect(cleanUser.creditLimit).toBeNull();
            expect(cleanUser.markup).toBeNull();
            expect(cleanUser.organization.balance).toBeNull();
            expect(cleanUser.organization.creditLimit).toBeNull();
            expect(cleanUser.organization.unappliedBalance).toBeNull();
            expect(cleanUser.organization.markup).toBeNull();

            const cleanOrg = redactOrganizationFinancials(rawUser.organization);
            expect(cleanOrg.balance).toBeNull();
            expect(cleanOrg.creditLimit).toBeNull();
        });
    });

    describe('2. Multi-Tenant & Own-Shipment Scoping (authorize.middleware)', () => {
        test('gov_client only sees their own shipments even when linked to an organization', () => {
            const req = {
                user: {
                    id: 'gov-user-1',
                    role: 'gov_client',
                    organizationId: 'org-gov-1'
                }
            };
            const where = scopeShipmentWhere(req);
            expect(where).toEqual({
                organizationId: 'org-gov-1',
                OR: [{ userId: 'gov-user-1' }, { createdOnBehalfOfUserId: 'gov-user-1' }]
            });

            // Own shipment passes
            expect(
                canAccessShipment(req, {
                    id: 's-own',
                    userId: 'gov-user-1',
                    organizationId: 'org-gov-1'
                })
            ).toBe(true);

            // Another user's shipment in the SAME organization is blocked for gov_client
            expect(
                canAccessShipment(req, {
                    id: 's-peer',
                    userId: 'gov-user-2',
                    organizationId: 'org-gov-1'
                })
            ).toBe(false);
        });

        test('org_manager in the government organization sees all shipments under that organization', () => {
            const req = {
                user: {
                    id: 'gov-mgr-1',
                    role: 'org_manager',
                    organizationId: 'org-gov-1'
                }
            };
            const where = scopeShipmentWhere(req);
            expect(where).toEqual({ organizationId: 'org-gov-1' });

            expect(
                canAccessShipment(req, {
                    id: 's-peer',
                    userId: 'gov-user-2',
                    organizationId: 'org-gov-1'
                })
            ).toBe(true);
        });
    });

    describe('3. Admin-Only gov_client Account Creation & Management (user.controller)', () => {
        let prisma;
        let userController;

        beforeEach(() => {
            jest.resetModules();
            jest.clearAllMocks();
            prisma = {
                user: {
                    findUnique: jest.fn(),
                    create: jest.fn(),
                    update: jest.fn()
                }
            };
            jest.doMock('../src/config/database', () => ({ prisma }));
            userController = require('../src/controllers/user.controller');
        });

        test('blocks org_manager from creating a gov_client account (403)', async () => {
            const req = {
                user: { id: 'mgr-1', role: 'org_manager', organizationId: 'org-1' },
                body: {
                    name: 'Gov User',
                    email: 'gov@ministry.gov.kw',
                    password: 'Password123!',
                    role: 'gov_client',
                    organizationId: 'org-1'
                }
            };
            const res = createMockRes();
            const next = jest.fn();

            await userController.createUser(req, res, next);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(res.json).toHaveBeenCalledWith(
                expect.objectContaining({
                    success: false,
                    error: expect.stringMatching(/Only platform administrators/i)
                })
            );
            expect(prisma.user.create).not.toHaveBeenCalled();
        });

        test('requires organizationId when admin creates a gov_client account (400)', async () => {
            const req = {
                user: { id: 'admin-1', role: 'admin' },
                body: {
                    name: 'Gov User',
                    email: 'gov@ministry.gov.kw',
                    password: 'Password123!',
                    role: 'gov_client'
                }
            };
            const res = createMockRes();
            const next = jest.fn();

            await userController.createUser(req, res, next);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(
                expect.objectContaining({
                    success: false,
                    error: expect.stringMatching(/linked to an organization/i)
                })
            );
            expect(prisma.user.create).not.toHaveBeenCalled();
        });

        test('allows platform admin to create a gov_client linked to an organization', async () => {
            prisma.user.create.mockResolvedValue({
                id: 'gov-1',
                name: 'Gov User',
                email: 'gov@ministry.gov.kw',
                role: 'gov_client',
                organizationId: 'org-gov-1'
            });

            const req = {
                user: { id: 'admin-1', role: 'admin' },
                body: {
                    name: 'Gov User',
                    email: 'gov@ministry.gov.kw',
                    password: 'Password123!',
                    role: 'gov_client',
                    organizationId: 'org-gov-1'
                }
            };
            const res = createMockRes();
            const next = jest.fn();

            await userController.createUser(req, res, next);

            expect(next).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(201);
            expect(prisma.user.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        role: 'gov_client',
                        organization: { connect: { id: 'org-gov-1' } }
                    })
                })
            );
        });
    });

    describe('4. Quote Blocking, Target Receipt Blocking, & Commercial Customs Invoice Purity', () => {
        let prisma;
        let bookingController;

        beforeEach(() => {
            jest.resetModules();
            jest.clearAllMocks();
            prisma = {
                organization: {
                    findUnique: jest.fn()
                },
                shipment: {
                    findUnique: jest.fn()
                }
            };
            jest.doMock('../src/config/database', () => ({ prisma }));
            bookingController = require('../src/controllers/shipment-booking.controller');
        });

        test('blocks /api/shipments/quote with 403 for gov_client', async () => {
            const req = {
                user: { id: 'gov-1', role: 'gov_client', organizationId: 'org-gov-1' },
                body: {}
            };
            const res = createMockRes();

            await bookingController.getQuotes(req, res);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(res.json).toHaveBeenCalledWith(
                expect.objectContaining({
                    success: false,
                    error: expect.stringMatching(/rate visibility is disabled/i)
                })
            );
        });

        test('blocks /api/shipments/:trackingNumber/target-receipt/generate with 403 for gov_client', async () => {
            const req = {
                params: { trackingNumber: 'DGR-1001' },
                user: { id: 'gov-1', role: 'gov_client', organizationId: 'org-gov-1' }
            };
            const res = createMockRes();

            await bookingController.generateTargetShipmentReceipt(req, res);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(res.json).toHaveBeenCalledWith(
                expect.objectContaining({
                    success: false,
                    error: expect.stringMatching(/receipts are disabled/i)
                })
            );
        });

        test('generateCarrierInvoicePdf uses declared customs goods value and never leaks shipment.price freight charges', async () => {
            const pdfDataUri = await generateCarrierInvoicePdf({
                trackingNumber: 'DGR-9001',
                carrierCode: 'DGR',
                currency: 'KWD',
                price: 999.999, // shipping freight rate that must NOT appear on Commercial Customs Invoice
                origin: { company: 'Ministry of Foreign Affairs', city: 'Kuwait City', country: 'Kuwait' },
                destination: { company: 'Embassy Consular Desk', city: 'Dubai', country: 'UAE' },
                items: [
                    { description: 'Diplomatic Pouches & Documents', quantity: 2, declaredValue: 15.0, hsCode: '4901.99.00' }
                ]
            });

            expect(typeof pdfDataUri).toBe('string');
            expect(pdfDataUri.startsWith('data:application/pdf;base64,')).toBe(true);
            const rawPdfText = Buffer.from(pdfDataUri.replace('data:application/pdf;base64,', ''), 'base64').toString('latin1');
            expect(rawPdfText).toContain('COMMERCIAL CUSTOMS INVOICE');
            expect(rawPdfText).toContain('30.000 KWD'); // 2 * 15.00 declared value
            expect(rawPdfText).not.toContain('999.99');
            expect(rawPdfText).not.toContain('1000.00');
        });
    });

    describe('5. Shipment CRUD Rate Redaction & Organization WhatsApp Toggle', () => {
        let prisma;
        let crudController;
        let chatwootNotificationService;

        beforeEach(() => {
            jest.resetModules();
            jest.clearAllMocks();
            prisma = {
                organization: {
                    findUnique: jest.fn()
                },
                shipment: {
                    findUnique: jest.fn(),
                    findFirst: jest.fn(),
                    findMany: jest.fn(),
                    count: jest.fn()
                }
            };
            jest.doMock('../src/config/database', () => ({ prisma }));
            crudController = require('../src/controllers/shipment-crud.controller');
            chatwootNotificationService = require('../src/services/chatwootNotificationService');
        });

        test('getShipmentByTrackingNumber redacts price, costPrice, pricingSnapshot, and Target Receipt for gov_client while preserving AWB & Commercial Invoice', async () => {
            prisma.shipment.findFirst.mockResolvedValue({
                id: 'sh-gov-1',
                trackingNumber: 'DGR-7777',
                userId: 'gov-1',
                organizationId: 'org-gov-1',
                status: 'booked',
                carrierCode: 'DGR',
                price: 42.5,
                costPrice: 28.0,
                pricingSnapshot: { totalPrice: 42.5, carrierRate: 28.0 },
                documents: {
                    labelUrl: '/uploads/waybills/DGR-7777.pdf',
                    invoiceUrl: '/uploads/invoices/DGR-7777.pdf',
                    receiptUrl: '/uploads/receipts/DGR-7777-receipt.pdf',
                    targetShipmentReceiptUrl: '/uploads/receipts/DGR-7777-receipt.pdf'
                }
            });

            const req = {
                params: { trackingNumber: 'DGR-7777' },
                query: {},
                user: { id: 'gov-1', role: 'gov_client', organizationId: 'org-gov-1' }
            };
            const res = createMockRes();

            await crudController.getShipmentByTrackingNumber(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            const payload = res.json.mock.calls[0][0].data;
            expect(payload.price).toBeNull();
            expect(payload.costPrice).toBeNull();
            expect(payload.pricingSnapshot.totalPrice).toBeNull();
            expect(payload.documents.labelUrl).toBe('/uploads/waybills/DGR-7777.pdf');
            expect(payload.documents.invoiceUrl).toBe('/uploads/invoices/DGR-7777.pdf');
            expect(payload.documents.receiptUrl).toBeUndefined();
            expect(payload.documents.targetShipmentReceiptUrl).toBeUndefined();
        });

        test('chatwootNotificationService.sendShipmentNotification skips automatic WhatsApp dispatch when organization has enableWhatsappNotifications === false', async () => {
            const result = await chatwootNotificationService.sendShipmentNotification(
                'shipment_created',
                {
                    id: 'sh-gov-1',
                    trackingNumber: 'DGR-7777',
                    organizationId: 'org-gov-1',
                    organization: {
                        id: 'org-gov-1',
                        name: 'Ministry of Health',
                        allowedCarriers: { enableWhatsappNotifications: false }
                    },
                    destination: { phone: '+96599999999', name: 'Receiver' }
                },
                { recipientRole: 'receiver' }
            );

            expect(result).toEqual([
                {
                    target: 'organization_policy',
                    status: 'SKIPPED',
                    reason: 'Organization WhatsApp notifications disabled'
                }
            ]);
        });
    });
});
