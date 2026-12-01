const fs = require('fs');
const path = require('path');

jest.mock('../src/config/database', () => ({
    prisma: {
        shipment: {
            findUnique: jest.fn(),
            findMany: jest.fn(),
            count: jest.fn(),
            update: jest.fn(),
        },
        paymentAllocation: {
            findMany: jest.fn(),
        },
        shipmentAuditLog: {
            create: jest.fn(),
        },
        organization: {
            findUnique: jest.fn(),
        },
    },
}));

jest.mock('../src/utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
}));

jest.mock('../src/services/financeLedger.service', () => ({
    getShipmentAccounting: jest.fn(),
}));

jest.mock('../src/middleware/authorize.middleware', () => ({
    authorize: jest.fn((cap) => {
        const mw = (req, res, next) => next();
        mw.requiredCapability = cap;
        return mw;
    }),
    authorizeAny: jest.fn((...caps) => {
        const mw = (req, res, next) => next();
        mw.requiredCapabilities = caps;
        return mw;
    }),
    canAccessOrganization: jest.fn(() => true),
    canAccessShipment: jest.fn(() => true),
    scopeShipmentWhere: jest.fn(() => ({})),
}));

const { prisma } = require('../src/config/database');
const financeLedgerService = require('../src/services/financeLedger.service');
const {
    resolveShipmentFinancials,
    computeSignedMarkup,
} = require('../src/services/shipmentCost.service');
const {
    redactShipmentRates,
    redactShipmentCostData,
} = require('../src/middleware/rbac.policy');
const financeRouter = require('../src/routes/finance.routes');
const financeController = require('../src/controllers/finance.controller');
const shipmentCrudController = require('../src/controllers/shipment-crud.controller');

function mockRes() {
    const res = {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
    return res;
}

describe('Phase 1: Schema, Cost Separation & RBAC Masking', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('schema.prisma and additive migration.sql define all 4 Shipment cost-layer columns', () => {
        const schemaPath = path.resolve(__dirname, '../prisma/schema.prisma');
        const migrationPath = path.resolve(
            __dirname,
            '../prisma/migrations/20261202000000_add_shipment_cost_layers/migration.sql'
        );
        const schema = fs.readFileSync(schemaPath, 'utf8');
        const migration = fs.readFileSync(migrationPath, 'utf8');

        expect(schema).toContain('rateCardCost      Decimal? @db.Decimal(18, 4)');
        expect(schema).toContain('carrierQuotedCost Decimal? @db.Decimal(18, 4)');
        expect(schema).toContain('carrierBilledCost Decimal? @db.Decimal(18, 4)');
        expect(schema).toContain('costStatus        String?  @default("UNESTIMATED")');

        expect(migration).toContain('ALTER TABLE `Shipment`');
        expect(migration).toContain('ADD COLUMN `rateCardCost` DECIMAL(18, 4) NULL');
        expect(migration).toContain('ADD COLUMN `carrierQuotedCost` DECIMAL(18, 4) NULL');
        expect(migration).toContain('ADD COLUMN `carrierBilledCost` DECIMAL(18, 4) NULL');
        expect(migration).toContain("ADD COLUMN `costStatus` VARCHAR(191) NULL DEFAULT 'UNESTIMATED'");
    });

    describe('resolveShipmentFinancials & computeSignedMarkup', () => {
        test('resolves cost precedence (billed > quoted > tariff) and 3-way variances', () => {
            const result = resolveShipmentFinancials({
                price: '25.0000',
                rateCardCost: '15.0000',
                carrierQuotedCost: '16.5000',
                carrierBilledCost: '18.0000',
            });

            expect(result.sellingPrice).toBe(25);
            expect(result.rateCardCost).toBe(15);
            expect(result.carrierQuotedCost).toBe(16.5);
            expect(result.carrierBilledCost).toBe(18);
            expect(result.effectiveCost).toBe(18);
            expect(result.accruedCost).toBe(16.5);
            expect(result.quoteVariance).toBe(1.5);
            expect(result.billingVariance).toBe(1.5);
            expect(result.tariffVariance).toBe(3);
            expect(result.markupAmount).toBe(7);
            expect(result.grossMargin).toBe(7);
            expect(result.marginPct).toBe(28);
            expect(result.costStatus).toBe('RECONCILED');
        });

        test('preserves negative margins without Math.max(0, ...) clamping', () => {
            expect(computeSignedMarkup(10, 14.5)).toBe(-4.5);

            const result = resolveShipmentFinancials({
                price: 10,
                rateCardCost: 12,
                carrierBilledCost: 14.5,
            });

            expect(result.effectiveCost).toBe(14.5);
            expect(result.markupAmount).toBe(-4.5);
            expect(result.grossMargin).toBe(-4.5);
            expect(result.marginPct).toBe(-45);
        });

        test('does not treat legacy SELLING_PRICE snapshot carrierRate/costPrice as wholesale cost', () => {
            const result = resolveShipmentFinancials({
                price: 20,
                costPrice: 20,
                pricingSnapshot: {
                    pricingMode: 'SELLING_PRICE',
                    carrierRate: 20,
                    totalPrice: 20,
                },
            });

            expect(result.effectiveCost).toBeNull();
            expect(result.markupAmount).toBeNull();
            expect(result.grossMargin).toBeNull();
            expect(result.costStatus).toBe('UNESTIMATED');
        });

        test('falls back to legacy costPrice/carrierRate for non-SELLING_PRICE shipments', () => {
            const result = resolveShipmentFinancials({
                price: 30,
                costPrice: 21,
                pricingSnapshot: {
                    pricingMode: 'BASE_COST',
                    carrierRate: 21,
                },
            });

            expect(result.effectiveCost).toBe(21);
            expect(result.markupAmount).toBe(9);
        });
    });

    describe('RBAC cost & rate redaction helpers', () => {
        test('redactShipmentRates nulls all new cost-layer and snapshot fields', () => {
            const shipment = {
                price: 25,
                costPrice: 15,
                rateCardCost: 14,
                carrierQuotedCost: 15,
                carrierBilledCost: 16,
                costStatus: 'RECONCILED',
                markupAmount: 9,
                pricingSnapshot: {
                    isTest: false,
                    environment: 'production',
                    totalPrice: 25,
                    carrierRate: 15,
                    rateCardCost: 14,
                    carrierQuotedCost: 15,
                    carrierBilledCost: 16,
                    markupBasis: 'RATE_CARD_COST',
                    pricingBase: 14,
                    markup: 11,
                },
            };

            redactShipmentRates(shipment);

            expect(shipment.price).toBeNull();
            expect(shipment.costPrice).toBeNull();
            expect(shipment.rateCardCost).toBeNull();
            expect(shipment.carrierQuotedCost).toBeNull();
            expect(shipment.carrierBilledCost).toBeNull();
            expect(shipment.costStatus).toBeNull();
            expect(shipment.markupAmount).toBeNull();
            expect(shipment.pricingSnapshot.rateCardCost).toBeNull();
            expect(shipment.pricingSnapshot.carrierQuotedCost).toBeNull();
            expect(shipment.pricingSnapshot.carrierBilledCost).toBeNull();
            expect(shipment.pricingSnapshot.markupBasis).toBeNull();
            expect(shipment.pricingSnapshot.pricingBase).toBeNull();
        });

        test('redactShipmentCostData strips cost fields while keeping selling price', () => {
            const shipment = {
                price: 25,
                costPrice: 15,
                rateCardCost: 14,
                carrierQuotedCost: 15,
                carrierBilledCost: 16,
                costStatus: 'RECONCILED',
                markupAmount: 9,
                pricingSnapshot: {
                    totalPrice: 25,
                    currency: 'KWD',
                    carrierRate: 15,
                    rateCardCost: 14,
                    carrierQuotedCost: 15,
                    carrierBilledCost: 16,
                    markupBasis: 'CARRIER_RATE',
                    pricingBase: 15,
                    markup: 10,
                },
            };

            redactShipmentCostData(shipment);

            expect(shipment.price).toBe(25);
            expect(shipment.costPrice).toBeNull();
            expect(shipment.rateCardCost).toBeNull();
            expect(shipment.carrierQuotedCost).toBeNull();
            expect(shipment.carrierBilledCost).toBeNull();
            expect(shipment.costStatus).toBeNull();
            expect(shipment.markupAmount).toBeNull();
            expect(shipment.pricingSnapshot.totalPrice).toBe(25);
            expect(shipment.pricingSnapshot.carrierRate).toBeNull();
            expect(shipment.pricingSnapshot.rateCardCost).toBeNull();
            expect(shipment.pricingSnapshot.carrierQuotedCost).toBeNull();
            expect(shipment.pricingSnapshot.carrierBilledCost).toBeNull();
            expect(shipment.pricingSnapshot.markupBasis).toBeNull();
        });
    });

    describe('finance.routes.js VIEW_COST_DATA route gating', () => {
        function getRouteCapability(method, routePath) {
            const layer = financeRouter.stack.find(
                (l) => l.route && l.route.path === routePath && l.route.methods[method]
            );
            if (!layer) return null;
            const authLayer = layer.route.stack.find((s) => s.handle?.requiredCapability);
            return authLayer?.handle?.requiredCapability || null;
        }

        test('gates profitability, carrier-invoice reconciliation, AP bills, and AP reconcile on VIEW_COST_DATA', () => {
            expect(getRouteCapability('get', '/reports/profitability')).toBe('VIEW_COST_DATA');
            expect(getRouteCapability('post', '/reconciliation/carrier-invoice')).toBe('VIEW_COST_DATA');
            expect(getRouteCapability('get', '/ap/bills')).toBe('VIEW_COST_DATA');
            expect(getRouteCapability('post', '/ap/reconcile')).toBe('VIEW_COST_DATA');
        });
    });

    describe('getShipmentAccounting cost masking', () => {
        const baseAccounting = {
            shipment: {
                id: 'ship_1',
                trackingNumber: 'TRK123',
                price: 30,
                costPrice: 18,
                rateCardCost: 17,
                carrierQuotedCost: 18,
                carrierBilledCost: 19,
                costStatus: 'RECONCILED',
                markupAmount: 11,
                currency: 'KWD',
                pricingSnapshot: {
                    totalPrice: 30,
                    carrierRate: 18,
                    rateCardCost: 17,
                    carrierQuotedCost: 18,
                    carrierBilledCost: 19,
                    markupBasis: 'CARRIER_RATE',
                    markup: 12,
                },
            },
            totalCharge: 30,
            totalPaid: 0,
            remainingBalance: 30,
            currency: 'KWD',
        };

        test('redacts wholesale cost & pricingSnapshot fields for manager (no VIEW_COST_DATA)', async () => {
            financeLedgerService.getShipmentAccounting.mockResolvedValue(
                JSON.parse(JSON.stringify(baseAccounting))
            );
            prisma.paymentAllocation.findMany.mockResolvedValue([]);

            const req = { params: { shipmentId: 'ship_1' }, user: { id: 'u1', role: 'manager' } };
            const res = mockRes();
            await financeController.getShipmentAccounting(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.shipment.price).toBe(30);
            expect(res.body.data.shipment.costPrice).toBeNull();
            expect(res.body.data.shipment.rateCardCost).toBeNull();
            expect(res.body.data.shipment.carrierQuotedCost).toBeNull();
            expect(res.body.data.shipment.carrierBilledCost).toBeNull();
            expect(res.body.data.shipment.costStatus).toBeNull();
            expect(res.body.data.shipment.pricingSnapshot.carrierRate).toBeNull();
            expect(res.body.data.shipment.pricingSnapshot.rateCardCost).toBeNull();
            expect(res.body.data.shipment.pricingSnapshot.markupBasis).toBeNull();
        });

        test('preserves wholesale cost & pricingSnapshot fields for accounting (has VIEW_COST_DATA)', async () => {
            financeLedgerService.getShipmentAccounting.mockResolvedValue(
                JSON.parse(JSON.stringify(baseAccounting))
            );
            prisma.paymentAllocation.findMany.mockResolvedValue([]);

            const req = { params: { shipmentId: 'ship_1' }, user: { id: 'u2', role: 'accounting' } };
            const res = mockRes();
            await financeController.getShipmentAccounting(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body.data.shipment.costPrice).toBe(18);
            expect(res.body.data.shipment.rateCardCost).toBe(17);
            expect(res.body.data.shipment.pricingSnapshot.carrierRate).toBe(18);
        });
    });

    describe('shipment-crud.controller.js manual costPrice & masking', () => {
        test('blocks staff and manager from editing manual costPrice (403)', async () => {
            prisma.shipment.findUnique.mockResolvedValue({
                id: 'ship_ote',
                trackingNumber: 'OTE1',
                carrierCode: 'OTE',
                status: 'pending',
                price: 25,
                costPrice: 12,
                origin: {},
                destination: {},
            });

            for (const role of ['staff', 'manager']) {
                const req = {
                    params: { trackingNumber: 'OTE1' },
                    user: { id: 'u_staff', role },
                    body: { costPrice: 10 },
                };
                const res = mockRes();
                await shipmentCrudController.updateShipment(req, res);
                expect(res.statusCode).toBe(403);
                expect(prisma.shipment.update).not.toHaveBeenCalled();
            }
        });

        test('allows accounting to edit costPrice and stores signed negative markupAmount', async () => {
            prisma.shipment.findUnique.mockResolvedValue({
                id: 'ship_ote',
                trackingNumber: 'OTE1',
                carrierCode: 'OTE',
                status: 'pending',
                price: 10,
                costPrice: 8,
                totalPaid: 0,
                paid: false,
                currency: 'KWD',
                origin: {},
                destination: {},
                pricingSnapshot: {},
            });
            prisma.shipment.update.mockImplementation(async ({ data }) => ({
                id: 'ship_ote',
                trackingNumber: 'OTE1',
                carrierCode: 'OTE',
                ...data,
                origin: data.origin || {},
            }));

            const req = {
                params: { trackingNumber: 'OTE1' },
                user: { id: 'u_acc', role: 'accounting' },
                body: { price: 10, costPrice: 15 },
            };
            const res = mockRes();
            await shipmentCrudController.updateShipment(req, res);

            expect(res.statusCode).toBe(200);
            const updateArg = prisma.shipment.update.mock.calls[0][0].data;
            expect(updateArg.costPrice).toBe(15);
            expect(updateArg.markupAmount).toBe(-5);
            expect(res.body.data.markupAmount).toBe(-5);
        });
    });
});
