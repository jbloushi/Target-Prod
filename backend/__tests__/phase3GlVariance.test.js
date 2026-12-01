const fs = require('fs');
const path = require('path');

jest.mock('../src/config/database', () => {
  const mPrisma = {
    account: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn()
    },
    accountingPeriod: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn()
    },
    journalEntry: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn()
    },
    journalEntryLine: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn()
    },
    vendor: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn()
    },
    bill: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn()
    },
    billLine: {
      create: jest.fn()
    },
    billPayment: {
      create: jest.fn()
    },
    bankAccount: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn()
    },
    bankTransaction: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn()
    },
    shipment: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      count: jest.fn()
    },
    organizationLedger: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn()
    },
    $connect: jest.fn(),
    $transaction: jest.fn()
  };
  mPrisma.$transaction.mockImplementation((cb) => cb(mPrisma));
  return { prisma: mPrisma };
});

const { prisma } = require('../src/config/database');
const generalLedgerService = require('../src/services/generalLedger.service');
const accountsPayableService = require('../src/services/accountsPayable.service');
const carrierReconciliationService = require('../src/services/carrierReconciliation.service');
const financeLedgerService = require('../src/services/financeLedger.service');

const ACCOUNT_MAP = {
  '1010': { id: 'acc-1010', code: '1010', type: 'ASSET', currency: 'KWD' },
  '1100': { id: 'acc-1100', code: '1100', type: 'ASSET', currency: 'KWD' },
  '2010': { id: 'acc-2010', code: '2010', type: 'LIABILITY', currency: 'KWD' },
  '2015': { id: 'acc-2015', code: '2015', type: 'LIABILITY', currency: 'KWD' },
  '2020': { id: 'acc-2020', code: '2020', type: 'LIABILITY', currency: 'KWD' },
  '4010': { id: 'acc-4010', code: '4010', type: 'REVENUE', currency: 'KWD' },
  '4020': { id: 'acc-4020', code: '4020', type: 'REVENUE', currency: 'KWD' },
  '5010': { id: 'acc-5010', code: '5010', type: 'COGS', currency: 'KWD' },
  '5020': { id: 'acc-5020', code: '5020', type: 'COGS', currency: 'KWD' },
  '5090': { id: 'acc-5090', code: '5090', type: 'COGS', currency: 'KWD' }
};

describe('Phase 3: GL / AP Integrity & 3-Way Variance', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((cb) => cb(prisma));
    prisma.accountingPeriod.findUnique.mockResolvedValue({
      id: 'period-1',
      name: '2026-12',
      isClosed: false
    });
    prisma.account.findUnique.mockImplementation(({ where }) => {
      if (where?.code && ACCOUNT_MAP[where.code]) {
        return Promise.resolve(ACCOUNT_MAP[where.code]);
      }
      if (where?.id) {
        return Promise.resolve(Object.values(ACCOUNT_MAP).find((a) => a.id === where.id) || null);
      }
      return Promise.resolve(null);
    });
    prisma.journalEntry.findFirst.mockResolvedValue(null);
    prisma.journalEntry.create.mockImplementation(async ({ data }) => ({
      id: 'je-created',
      entryNumber: data.entryNumber,
      sourceType: data.sourceType,
      sourceId: data.sourceId,
      totalDebit: data.totalDebit,
      totalCredit: data.totalCredit,
      lines: data.lines?.create || []
    }));
  });

  describe('1. COA Seeding (2015 & 5090)', () => {
    it('defines 2015 Accrued Carrier AP and 5090 Carrier Cost Variance in seedAccounting.js', () => {
      const seedSource = fs.readFileSync(
        path.join(__dirname, '../src/scripts/seedAccounting.js'),
        'utf8'
      );
      expect(seedSource).toContain("code: '2015'");
      expect(seedSource).toContain('Accrued Carrier AP');
      expect(seedSource).toContain("code: '5090'");
      expect(seedSource).toContain('Carrier Cost Variance');
    });
  });

  describe('2. General Ledger Booking Routing (4010/4020, 5010/5020 -> 2015)', () => {
    it('routes international carrier (DHL) to 4010 revenue and 5010/2015 accrued COGS/AP', async () => {
      const je = await generalLedgerService.postShipmentBookingEntry({
        shipmentId: 'shp-intl-1',
        trackingNumber: 'TRK-DHL-1',
        organizationId: 'org-1',
        customerPrice: 25,
        carrierQuotedCost: 15,
        carrierCode: 'DHL',
        createdById: 'user-1'
      });

      expect(Number(je.totalDebit)).toBe(40);
      expect(Number(je.totalCredit)).toBe(40);
      const createArg = prisma.journalEntry.create.mock.calls[0][0].data;
      const lines = createArg.lines.create;
      expect(lines).toHaveLength(4);
      expect(lines.every((l) => l.shipmentId === 'shp-intl-1')).toBe(true);

      const codes = lines.map((l) => {
        const acc = Object.values(ACCOUNT_MAP).find((a) => a.id === l.accountId);
        return { code: acc.code, debit: Number(l.debit), credit: Number(l.credit) };
      });
      expect(codes).toEqual([
        { code: '1100', debit: 25, credit: 0 },
        { code: '4010', debit: 0, credit: 25 },
        { code: '5010', debit: 15, credit: 0 },
        { code: '2015', debit: 0, credit: 15 }
      ]);
    });

    it('routes OTE/LogesTechs domestic shipments to 4020 revenue and 5020/2015 accrued COGS/AP', async () => {
      await generalLedgerService.postShipmentBookingEntry({
        shipmentId: 'shp-ote-1',
        trackingNumber: 'TRK-OTE-1',
        organizationId: 'org-1',
        customerPrice: 25,
        rateCardCost: 12,
        carrierCode: 'OTE',
        createdById: 'user-1'
      });

      const lines = prisma.journalEntry.create.mock.calls[0][0].data.lines.create;
      const codes = lines.map((l) => {
        const acc = Object.values(ACCOUNT_MAP).find((a) => a.id === l.accountId);
        return { code: acc.code, debit: Number(l.debit), credit: Number(l.credit) };
      });
      expect(codes).toEqual([
        { code: '1100', debit: 25, credit: 0 },
        { code: '4020', debit: 0, credit: 25 },
        { code: '5020', debit: 12, credit: 0 },
        { code: '2015', debit: 0, credit: 12 }
      ]);
    });

    it('skips COGS/2015 accrual when real cost is 0 (UNESTIMATED SELLING_PRICE)', async () => {
      await generalLedgerService.postShipmentBookingEntry({
        shipmentId: 'shp-unest-1',
        trackingNumber: 'TRK-UNEST-1',
        organizationId: 'org-1',
        customerPrice: 30,
        carrierCost: 0,
        rateCardCost: null,
        carrierQuotedCost: null,
        carrierCode: 'DHL',
        createdById: 'user-1'
      });

      const lines = prisma.journalEntry.create.mock.calls[0][0].data.lines.create;
      expect(lines).toHaveLength(2);
      const codes = lines.map((l) => Object.values(ACCOUNT_MAP).find((a) => a.id === l.accountId).code);
      expect(codes).toEqual(['1100', '4010']);
    });
  });

  describe('3. Accounts Payable: createBill 2015->2010+5090 Clearing & payBill Dedup Fix', () => {
    it('clears 2015 Accrued AP to 2010 Carrier AP + 5090 Variance without double-counting 5010', async () => {
      prisma.vendor.findUnique.mockResolvedValue({
        id: 'v-dhl',
        code: 'DHL',
        name: 'DHL Express',
        carrierCode: 'DHL',
        termsDays: 30
      });
      prisma.bill.create.mockResolvedValue({
        id: 'bill-100',
        billNumber: 'BILL-DHL-100',
        subtotal: 18,
        total: 18,
        currency: 'KWD'
      });
      prisma.shipment.findUnique.mockResolvedValue({
        id: 'shp-100',
        price: 25,
        costPrice: 15,
        rateCardCost: 14,
        carrierQuotedCost: 15,
        costStatus: 'QUOTED',
        carrierCode: 'DHL',
        pricingSnapshot: { totalPrice: 25, carrierRate: 15 }
      });
      prisma.journalEntryLine.findFirst.mockResolvedValue({ id: 'jel-2015' });

      await accountsPayableService.createBill({
        vendorId: 'v-dhl',
        billNumber: 'BILL-DHL-100',
        lines: [{ shipmentId: 'shp-100', trackingNumber: 'TRK-100', amount: 18 }]
      }, 'user-admin');

      const jeData = prisma.journalEntry.create.mock.calls[0][0].data;
      expect(jeData.sourceType).toBe('CARRIER_BILL');
      expect(jeData.sourceId).toBe('bill-100');
      expect(Number(jeData.totalDebit)).toBe(18);
      expect(Number(jeData.totalCredit)).toBe(18);

      const lines = jeData.lines.create.map((l) => ({
        code: Object.values(ACCOUNT_MAP).find((a) => a.id === l.accountId).code,
        debit: Number(l.debit),
        credit: Number(l.credit),
        shipmentId: l.shipmentId
      }));
      expect(lines).toEqual([
        { code: '2015', debit: 15, credit: 0, shipmentId: 'shp-100' },
        { code: '5090', debit: 3, credit: 0, shipmentId: 'shp-100' },
        { code: '2010', debit: 0, credit: 18, shipmentId: null }
      ]);

      expect(prisma.shipment.update).toHaveBeenCalledWith({
        where: { id: 'shp-100' },
        data: {
          carrierBilledCost: 18,
          costPrice: 18,
          markupAmount: 7,
          costStatus: 'RECONCILED'
        }
      });
    });

    it('uses sourceType BILL_PAYMENT and billPayment.id in payBill (avoiding CARRIER_BILL dedup collision)', async () => {
      prisma.bill.findUnique.mockResolvedValue({
        id: 'bill-100',
        billNumber: 'BILL-DHL-100',
        total: 18,
        paidAmount: 0,
        status: 'OPEN',
        currency: 'KWD',
        vendor: { code: 'DHL', name: 'DHL Express', carrierCode: 'DHL' }
      });
      prisma.bankAccount.findUnique.mockResolvedValue({
        id: 'bank-1',
        accountName: 'NBK Main',
        glAccount: { id: 'acc-1010', code: '1010' }
      });
      prisma.billPayment.create.mockResolvedValue({
        id: 'bpay-999',
        amount: 18,
        reference: 'WIRE-100'
      });

      await accountsPayableService.payBill({
        billId: 'bill-100',
        bankAccountId: 'bank-1',
        amount: 18,
        reference: 'WIRE-100',
        userId: 'user-admin'
      });

      const jeData = prisma.journalEntry.create.mock.calls[0][0].data;
      expect(jeData.sourceType).toBe('BILL_PAYMENT');
      expect(jeData.sourceId).toBe('bpay-999');
    });
  });

  describe('4. Carrier Reconciliation: carrierBilledCost, Signed Margin & 5090 Variance', () => {
    it('sets carrierBilledCost, costStatus=RECONCILED, allows negative markupAmount, and posts to 5090', async () => {
      prisma.organizationLedger.create.mockResolvedValue({ id: 'led-adj-1' });
      prisma.shipment.findUnique.mockResolvedValue({
        id: 'shp-loss-1',
        price: 15,
        costPrice: 14,
        rateCardCost: 12,
        carrierQuotedCost: 14,
        costStatus: 'QUOTED',
        carrierCode: 'DHL',
        pricingSnapshot: { totalPrice: 15, carrierRate: 14 }
      });

      await carrierReconciliationService.postAdjustments([
        {
          shipmentId: 'shp-loss-1',
          organizationId: 'org-1',
          deltaAmount: 4,
          currency: 'KWD',
          reason: 'Oversize penalty'
        }
      ], 'user-admin');

      expect(prisma.shipment.update).toHaveBeenCalledWith({
        where: { id: 'shp-loss-1' },
        data: {
          carrierBilledCost: 18,
          costPrice: 18,
          markupAmount: -3, // Negative margin preserved!
          costStatus: 'RECONCILED'
        }
      });

      const jeData = prisma.journalEntry.create.mock.calls[0][0].data;
      const lines = jeData.lines.create.map((l) => ({
        code: Object.values(ACCOUNT_MAP).find((a) => a.id === l.accountId).code,
        debit: Number(l.debit),
        credit: Number(l.credit),
        shipmentId: l.shipmentId
      }));
      expect(lines).toEqual([
        { code: '5090', debit: 4, credit: 0, shipmentId: 'shp-loss-1' },
        { code: '2010', debit: 0, credit: 4, shipmentId: 'shp-loss-1' }
      ]);
    });
  });

  describe('5. FinanceLedger Profitability Report (period, search, 3-way cost + variance)', () => {
    it('honors period and search filters and returns 3-way cost & variance columns', async () => {
      prisma.shipment.findMany.mockResolvedValue([
        {
          id: 'shp-p1',
          trackingNumber: 'TRK-P1',
          carrierCode: 'DHL',
          serviceCode: 'EXPRESS',
          status: 'delivered',
          price: 25,
          costPrice: 18,
          rateCardCost: 12,
          carrierQuotedCost: 15,
          carrierBilledCost: 18,
          costStatus: 'RECONCILED',
          currency: 'KWD',
          pricingSnapshot: { pricingMode: 'RATE_CARD_COST', markupBasis: 'RATE_CARD_COST', rateCardId: 'rc-1', totalPrice: 25 },
          paid: true,
          totalPaid: 25,
          remainingBalance: 0,
          organization: { id: 'org-1', name: 'Acme Corp' },
          user: { id: 'u-1', name: 'Alice' },
          createdAt: new Date()
        },
        {
          id: 'shp-p2',
          trackingNumber: 'TRK-P2',
          carrierCode: 'OTE',
          serviceCode: 'DOMESTIC',
          status: 'created',
          price: 25,
          costPrice: 25,
          rateCardCost: null,
          carrierQuotedCost: null,
          carrierBilledCost: null,
          costStatus: 'UNESTIMATED',
          currency: 'KWD',
          pricingSnapshot: { pricingMode: 'SELLING_PRICE', totalPrice: 25 },
          paid: false,
          totalPaid: 0,
          remainingBalance: 25,
          organization: { id: 'org-1', name: 'Acme Corp' },
          user: { id: 'u-1', name: 'Alice' },
          createdAt: new Date()
        }
      ]);
      prisma.shipment.count.mockResolvedValue(2);

      const report = await financeLedgerService.getProfitabilityReport({
        period: '7days',
        search: 'TRK-P',
        page: 1,
        limit: 50
      });

      const findWhere = prisma.shipment.findMany.mock.calls[0][0].where;
      expect(findWhere.createdAt.gte).toBeInstanceOf(Date);
      expect(findWhere.OR).toEqual(expect.arrayContaining([
        { trackingNumber: { contains: 'TRK-P' } }
      ]));

      expect(report.items[0]).toMatchObject({
        id: 'shp-p1',
        costStatus: 'RECONCILED',
        sellingPrice: 25,
        rateCardCost: 12,
        carrierQuotedCost: 15,
        carrierBilledCost: 18,
        effectiveCost: 18,
        quoteVariance: 3,
        billingVariance: 3,
        tariffVariance: 6,
        grossMargin: 7
      });

      expect(report.items[1]).toMatchObject({
        id: 'shp-p2',
        costStatus: 'UNESTIMATED',
        effectiveCost: null,
        grossMargin: null
      });

      expect(report.summary).toMatchObject({
        totalShipments: 2,
        totalRevenue: 50,
        totalEffectiveCost: 18,
        totalGrossMargin: 7,
        unestimatedCount: 1,
        reconciledCount: 1,
        netCostVariance: 3
      });
    });
  });
});
