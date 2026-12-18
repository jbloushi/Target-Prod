const { createMockRes } = require('../testUtils');
const {
    buildShipmentInvoiceSearchConditions,
    buildExactShipmentInvoiceConditions,
    extractShipmentInvoiceNumber
} = require('../src/utils/invoiceSearch.util');

describe('invoiceSearch.util', () => {
    it('builds partial search conditions for AR, Phenix, and commercial/customs invoice fields', () => {
        const conditions = buildShipmentInvoiceSearchConditions('INV-PH-9012', { includeArInvoice: true });

        expect(conditions).toEqual(
            expect.arrayContaining([
                { invoiceLines: { some: { invoice: { invoiceNumber: { contains: 'INV-PH-9012' } } } } },
                { phenixSourceKey: { contains: 'INV-PH-9012' } },
                { documents: { path: '$.phenixBillId', string_contains: 'INV-PH-9012' } },
                { documents: { path: '$.phenixReceiptNo', string_contains: 'INV-PH-9012' } },
                { documents: { path: '$.invoiceNumber', string_contains: 'INV-PH-9012' } },
                { documents: { path: '$.commercialInvoiceNumber', string_contains: 'INV-PH-9012' } },
                { documents: { path: '$.customsInvoiceNumber', string_contains: 'INV-PH-9012' } },
                { documents: { path: '$.customsInvoice.invoiceNumber', string_contains: 'INV-PH-9012' } },
                { documents: { path: '$.customsInvoice.invoiceNum', string_contains: 'INV-PH-9012' } },
                { phenixSourceKey: { contains: '9012' } },
                { documents: { path: '$.phenixBillId', string_contains: '9012' } },
                { documents: { path: '$.phenixReceiptNo', string_contains: '9012' } }
            ])
        );
    });

    it('excludes AR invoiceLines and INV-PH stripping when includeArInvoice is false (rate-suppressed)', () => {
        const conditions = buildShipmentInvoiceSearchConditions('INV-PH-9012', { includeArInvoice: false });
        const serialized = JSON.stringify(conditions);

        expect(serialized).not.toContain('invoiceLines');
        expect(serialized).not.toContain('"9012"');
        expect(conditions).toEqual(
            expect.arrayContaining([
                { documents: { path: '$.invoiceNumber', string_contains: 'INV-PH-9012' } },
                { documents: { path: '$.commercialInvoiceNumber', string_contains: 'INV-PH-9012' } },
                { documents: { path: '$.customsInvoiceNumber', string_contains: 'INV-PH-9012' } },
                { documents: { path: '$.customsInvoice.invoiceNumber', string_contains: 'INV-PH-9012' } },
                { documents: { path: '$.customsInvoice.invoiceNum', string_contains: 'INV-PH-9012' } }
            ])
        );
    });

    it('builds exact lookup conditions for AR, Phenix, and commercial/customs fields', () => {
        const exact = buildExactShipmentInvoiceConditions('PH-REC-555', { includeArInvoice: true });
        expect(exact).toEqual(
            expect.arrayContaining([
                { invoiceLines: { some: { invoice: { invoiceNumber: 'PH-REC-555' } } } },
                { phenixSourceKey: 'PH-REC-555' },
                { documents: { path: '$.phenixBillId', equals: 'PH-REC-555' } },
                { documents: { path: '$.phenixReceiptNo', equals: 'PH-REC-555' } },
                { documents: { path: '$.customsInvoice.invoiceNum', equals: 'PH-REC-555' } }
            ])
        );

        const suppressedExact = buildExactShipmentInvoiceConditions('INV-2026-001', { includeArInvoice: false });
        expect(JSON.stringify(suppressedExact)).not.toContain('invoiceLines');
    });

    it('extracts resolved invoiceNumber with AR > commercial/customs > Phenix precedence and respects includeArInvoice', () => {
        const shipment = {
            invoiceLines: [{ invoice: { invoiceNumber: 'INV-PH-4421' } }],
            documents: {
                invoiceNumber: 'COMM-100',
                customsInvoice: { invoiceNum: 'CUST-99' },
                phenixReceiptNo: '4421',
                phenixBillId: 'BILL-77'
            }
        };

        expect(extractShipmentInvoiceNumber(shipment, { includeArInvoice: true })).toBe('INV-PH-4421');
        expect(extractShipmentInvoiceNumber(shipment, { includeArInvoice: false })).toBe('COMM-100');
        expect(
            extractShipmentInvoiceNumber(
                { documents: { customsInvoice: { invoiceNum: 'CUST-99' }, phenixReceiptNo: '4421' } },
                { includeArInvoice: true }
            )
        ).toBe('CUST-99');
        expect(
            extractShipmentInvoiceNumber(
                { documents: { phenixReceiptNo: '4421', phenixBillId: 'BILL-77' } },
                { includeArInvoice: true }
            )
        ).toBe('4421');
        expect(extractShipmentInvoiceNumber({ documents: [{ type: 'label' }] })).toBeNull();
    });
});

describe('shipment-crud & shipment-ops invoice search integration', () => {
    let prisma;

    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        prisma = {
            shipment: {
                findMany: jest.fn(),
                count: jest.fn(),
                findFirst: jest.fn(),
                findUnique: jest.fn(),
                update: jest.fn()
            },
            pickupRequest: {
                findUnique: jest.fn()
            }
        };
        jest.doMock('../src/config/database', () => ({ prisma }));
        jest.doMock('../src/services/chatwootNotificationService', () => ({
            mapStatusToNotificationEvent: jest.fn(() => null),
            triggerShipmentNotification: jest.fn()
        }));
        jest.doMock('../src/services/WebhookDispatcher', () => ({
            dispatch: jest.fn()
        }));
        jest.doMock('../src/services/ShipmentLifecycleService', () => ({
            receiveAtOffice: jest.fn(async (shipment) => ({
                nextStatus: 'received_at_hub',
                updated: { ...shipment, status: 'received_at_hub' },
                discrepancyDetected: false,
                weightDifference: 0
            })),
            completeReview: jest.fn(async (shipment) => ({
                nextStatus: 'received_at_hub',
                updated: { ...shipment, status: 'received_at_hub' },
                discrepancyDetected: false,
                weightDifference: 0
            })),
            recordPickup: jest.fn(async (shipment) => ({
                alreadyPickedUp: false,
                nextStatus: 'picked_up',
                updated: { ...shipment, status: 'picked_up' }
            }))
        }));
    });

    it('getAllShipments searches AR + Phenix + commercial invoice fields and exposes invoiceNumber for staff', async () => {
        const controller = require('../src/controllers/shipment-crud.controller');
        prisma.shipment.findMany.mockResolvedValue([
            {
                id: 's1',
                trackingNumber: 'TRK-1001',
                status: 'booked',
                price: 15,
                documents: { phenixReceiptNo: '8812', phenixBillId: 'B-8812' },
                invoiceLines: [{ invoice: { invoiceNumber: 'INV-PH-8812' } }],
                pricingSnapshot: {}
            }
        ]);
        prisma.shipment.count.mockResolvedValue(1);

        const req = {
            query: { q: 'INV-PH-8812' },
            user: { id: 'staff-1', role: 'staff', name: 'Staff' }
        };
        const res = createMockRes();

        await controller.getAllShipments(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        const findManyArgs = prisma.shipment.findMany.mock.calls[0][0];
        const serializedOr = JSON.stringify(findManyArgs.where.OR);
        expect(serializedOr).toContain('invoiceLines');
        expect(serializedOr).toContain('$.phenixReceiptNo');
        expect(serializedOr).toContain('$.phenixBillId');
        expect(serializedOr).toContain('phenixSourceKey');
        expect(findManyArgs.include.invoiceLines).toBeDefined();

        const body = res.json.mock.calls[0][0];
        expect(body.data[0].invoiceNumber).toBe('INV-PH-8812');
        expect(body.data[0].invoiceLines).toBeUndefined();
    });

    it('getAllShipments enforces gov_client rate-suppression: excludes AR invoiceLines from search & response', async () => {
        const controller = require('../src/controllers/shipment-crud.controller');
        prisma.shipment.findMany.mockResolvedValue([
            {
                id: 's-gov',
                trackingNumber: 'TRK-GOV-1',
                userId: 'gov-1',
                status: 'booked',
                price: 99,
                documents: { commercialInvoiceNumber: 'COMM-GOV-77' },
                invoiceLines: [{ invoice: { invoiceNumber: 'INV-20261201-000099' } }],
                pricingSnapshot: {}
            }
        ]);
        prisma.shipment.count.mockResolvedValue(1);

        const req = {
            query: { q: 'COMM-GOV-77' },
            user: { id: 'gov-1', role: 'gov_client', name: 'Gov User' }
        };
        const res = createMockRes();

        await controller.getAllShipments(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        const findManyArgs = prisma.shipment.findMany.mock.calls[0][0];
        const serializedWhere = JSON.stringify(findManyArgs.where);
        expect(serializedWhere).not.toContain('invoiceLines');
        expect(serializedWhere).toContain('$.commercialInvoiceNumber');
        expect(findManyArgs.include.invoiceLines).toBeUndefined();

        const body = res.json.mock.calls[0][0];
        expect(body.data[0].price).toBeNull();
        expect(body.data[0].invoiceNumber).toBe('COMM-GOV-77');
        expect(body.data[0].invoiceLines).toBeUndefined();
    });

    it('getShipmentByTrackingNumber matches exact invoice / Phenix # and exposes invoiceNumber', async () => {
        const controller = require('../src/controllers/shipment-crud.controller');
        prisma.shipment.findFirst.mockResolvedValue({
            id: 's2',
            trackingNumber: 'TRK-2002',
            userId: 'client-1',
            status: 'delivered',
            history: [],
            documents: { phenixReceiptNo: 'REC-2002' },
            invoiceLines: [{ invoice: { invoiceNumber: 'INV-PH-REC-2002' } }],
            pricingSnapshot: {}
        });

        const req = {
            params: { trackingNumber: 'INV-PH-REC-2002' },
            query: {},
            user: { id: 'admin-1', role: 'admin', name: 'Admin' }
        };
        const res = createMockRes();

        await controller.getShipmentByTrackingNumber(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        const findFirstArgs = prisma.shipment.findFirst.mock.calls[0][0];
        expect(JSON.stringify(findFirstArgs.where.OR)).toContain('INV-PH-REC-2002');
        expect(JSON.stringify(findFirstArgs.where.OR)).toContain('$.phenixReceiptNo');
        const body = res.json.mock.calls[0][0];
        expect(body.data.invoiceNumber).toBe('INV-PH-REC-2002');
        expect(body.data.invoiceLines).toBeUndefined();
    });

    it('processWarehouseScan falls back to exact invoice / Phenix # lookup when trackingNumber is not found', async () => {
        const opsController = require('../src/controllers/shipment-ops.controller');
        const shipment = {
            id: 's3',
            trackingNumber: 'TRK-3003',
            status: 'picked_up',
            documents: { phenixBillId: 'PH-BILL-3003' }
        };
        prisma.shipment.findUnique.mockResolvedValue(null);
        prisma.shipment.findFirst.mockResolvedValue(shipment);

        const req = {
            params: { trackingNumber: 'PH-BILL-3003' },
            body: { action: 'receive', weight: 2.5 },
            user: { id: 'staff-1', role: 'staff', name: 'Warehouse Staff' },
            headers: {}
        };
        const res = createMockRes();

        await opsController.processWarehouseScan(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(prisma.shipment.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    OR: expect.arrayContaining([
                        { documents: { path: '$.phenixBillId', equals: 'PH-BILL-3003' } }
                    ])
                })
            })
        );
    });

    it('pickupShipment falls back to exact invoice / Phenix # lookup when trackingNumber is not found', async () => {
        const opsController = require('../src/controllers/shipment-ops.controller');
        const shipment = {
            id: 's4',
            trackingNumber: 'TRK-4004',
            status: 'booked',
            assignedDriverId: 'driver-1',
            documents: { customsInvoiceNumber: 'CUST-4004' }
        };
        prisma.shipment.findUnique.mockResolvedValue(null);
        prisma.shipment.findFirst.mockResolvedValue(shipment);

        const req = {
            params: { trackingNumber: 'CUST-4004' },
            body: {},
            user: { id: 'driver-1', role: 'driver', name: 'Driver' }
        };
        const res = createMockRes();

        await opsController.pickupShipment(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(prisma.shipment.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({
                    OR: expect.arrayContaining([
                        { documents: { path: '$.customsInvoiceNumber', equals: 'CUST-4004' } }
                    ])
                })
            })
        );
    });
});
