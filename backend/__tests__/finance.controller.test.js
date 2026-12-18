const { createMockRes } = require('../testUtils');

describe('finance controller', () => {
    const tx = {
        payment: { create: jest.fn() },
        organization: { findUnique: jest.fn(), update: jest.fn() }
    };
    const prisma = {
        $transaction: jest.fn(),
        organization: { findUnique: jest.fn() },
        payment: { findUnique: jest.fn() },
        shipment: { findMany: jest.fn() },
        paymentAllocation: { findMany: jest.fn() }
    };
    const financeLedgerService = {
        createLedgerEntry: jest.fn(),
        getShipmentAccounting: jest.fn(),
        allocatePayment: jest.fn(),
        settleMerchantCod: jest.fn(),
        requestDriverCodRemittance: jest.fn(),
        confirmDriverCodRemittance: jest.fn(),
        getLedger: jest.fn(),
        getProfitabilityReport: jest.fn()
    };
    const financeInvoiceService = {
        listInvoices: jest.fn()
    };
    const accountsPayableService = {
        listBills: jest.fn()
    };
    const generalLedgerService = {
        listJournalEntries: jest.fn(),
        postPaymentReceiptEntry: jest.fn()
    };

    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        jest.doMock('../src/config/database', () => ({ prisma }));
        jest.doMock('../src/services/financeLedger.service', () => financeLedgerService);
        jest.doMock('../src/services/financeInvoice.service', () => financeInvoiceService);
        jest.doMock('../src/services/accountsPayable.service', () => accountsPayableService);
        jest.doMock('../src/services/generalLedger.service', () => generalLedgerService);
        prisma.$transaction.mockImplementation(async (callback) => callback(tx));
    });

    it('rejects invalid payment amounts', async () => {
        const controller = require('../src/controllers/finance.controller');
        const req = {
            params: { orgId: 'org-1' },
            user: { id: 'admin-1', role: 'admin' },
            body: { amount: 0 }
        };
        const res = createMockRes();

        await controller.postPayment(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('posts payments as credit ledger entries and increments unapplied balance', async () => {
        const controller = require('../src/controllers/finance.controller');
        const req = {
            params: { orgId: 'org-1' },
            user: { id: 'accounting-1', role: 'accounting' },
            body: { amount: 100, method: 'bank', reference: 'PAY-1', notes: 'Wire' }
        };
        const res = createMockRes();

        tx.payment.create.mockResolvedValue({ id: 'payment-1', amount: 100 });
        tx.organization.findUnique.mockResolvedValue({ currency: 'KWD' });

        await controller.postPayment(req, res);

        expect(tx.payment.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                organizationId: 'org-1',
                amount: 100,
                createdById: 'accounting-1'
            })
        }));
        expect(financeLedgerService.createLedgerEntry).toHaveBeenCalledWith('org-1', expect.objectContaining({
            sourceRepo: 'Payment',
            amount: 100,
            entryType: 'CREDIT',
            category: 'PAYMENT'
        }), tx);
        expect(tx.organization.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'org-1' },
            data: { unappliedBalance: { increment: 100 } }
        }));
        expect(res.status).toHaveBeenCalledWith(201);
    });

    it('allocates payments manually across shipment balances', async () => {
        const controller = require('../src/controllers/finance.controller');
        const req = {
            params: { orgId: 'org-1' },
            user: { id: 'accounting-1', role: 'accounting' },
            body: { paymentId: 'payment-1', shipmentIds: ['s1', 's2'], amount: 75 }
        };
        const res = createMockRes();

        financeLedgerService.getShipmentAccounting
            .mockResolvedValueOnce({ remainingBalance: 50 })
            .mockResolvedValueOnce({ remainingBalance: 100 });
        financeLedgerService.allocatePayment
            .mockResolvedValueOnce({ shipmentId: 's1', amount: 50 })
            .mockResolvedValueOnce({ shipmentId: 's2', amount: 25 });
        prisma.payment.findUnique.mockResolvedValue({
            id: 'payment-1',
            organizationId: 'org-1',
            currency: 'KWD'
        });
        prisma.shipment.findMany.mockResolvedValue([
            { id: 's1', organizationId: 'org-1', currency: 'KWD', pricingSnapshot: { currency: 'KWD' } },
            { id: 's2', organizationId: 'org-1', currency: 'KWD', pricingSnapshot: { currency: 'KWD' } }
        ]);

        await controller.allocatePaymentManual(req, res);

        expect(financeLedgerService.allocatePayment).toHaveBeenNthCalledWith(1, expect.objectContaining({
            paymentId: 'payment-1',
            shipmentId: 's1',
            amount: 50,
            createdBy: 'accounting-1'
        }), tx);
        expect(financeLedgerService.allocatePayment).toHaveBeenNthCalledWith(2, expect.objectContaining({
            shipmentId: 's2',
            amount: 25
        }), tx);
        expect(res.status).toHaveBeenCalledWith(201);
    });

    it('returns billing currency for shipment accounting when shipment declared currency differs', async () => {
        const controller = require('../src/controllers/finance.controller');
        const req = {
            params: { shipmentId: 'shipment-1' },
            user: { id: 'accounting-1', role: 'accounting' }
        };
        const res = createMockRes();

        financeLedgerService.getShipmentAccounting.mockResolvedValue({
            shipment: {
                id: 'shipment-1',
                organizationId: null,
                currency: 'USD',
                pricingSnapshot: {
                    billingCurrency: 'KWD',
                    declaredCurrency: 'USD'
                }
            },
            currency: 'KWD',
            totalCharge: 12.5,
            totalPaid: 0,
            remainingBalance: 12.5,
            status: 'unpaid',
            daysOutstanding: 0
        });
        prisma.paymentAllocation.findMany.mockResolvedValue([]);

        await controller.getShipmentAccounting(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            success: true,
            data: expect.objectContaining({
                currency: 'KWD'
            })
        }));
    });

    describe('settleMerchantCod', () => {
        it('rejects missing organizationId', async () => {
            const controller = require('../src/controllers/finance.controller');
            const req = {
                user: { id: 'admin-1', role: 'admin' },
                body: { grossCodAmount: 100.0 }
            };
            const res = createMockRes();

            await controller.settleMerchantCod(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: false,
                error: 'organizationId is required'
            }));
        });

        it('rejects invalid or non-positive grossCodAmount', async () => {
            const controller = require('../src/controllers/finance.controller');
            const req = {
                user: { id: 'admin-1', role: 'admin' },
                body: { organizationId: 'org-1', grossCodAmount: 0 }
            };
            const res = createMockRes();

            await controller.settleMerchantCod(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: false,
                error: 'grossCodAmount must be a positive number'
            }));
        });

        it('successfully settles merchant COD payout and returns 200', async () => {
            const controller = require('../src/controllers/finance.controller');
            const req = {
                user: { id: 'finance-1', role: 'accounting' },
                body: {
                    organizationId: 'org-merchant-5',
                    shipmentIds: ['ship-1', 'ship-2'],
                    grossCodAmount: 250.0,
                    freightDeductions: 40.0,
                    handlingFee: 10.0,
                    netPayout: 200.0,
                    reference: 'SETTL-TEST-001'
                }
            };
            const res = createMockRes();

            financeLedgerService.settleMerchantCod.mockResolvedValue({
                success: true,
                status: 'SETTLED',
                organizationId: 'org-merchant-5',
                grossCodAmount: 250.0,
                freightDeductions: 40.0,
                handlingFee: 10.0,
                netPayout: 200.0,
                currency: 'KWD',
                reference: 'SETTL-TEST-001'
            });

            await controller.settleMerchantCod(req, res);

            expect(financeLedgerService.settleMerchantCod).toHaveBeenCalledWith(expect.objectContaining({
                organizationId: 'org-merchant-5',
                shipmentIds: ['ship-1', 'ship-2'],
                grossCodAmount: 250.0,
                freightDeductions: 40.0,
                handlingFee: 10.0,
                netPayout: 200.0,
                reference: 'SETTL-TEST-001',
                settledById: 'finance-1'
            }));
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: true,
                message: 'Merchant COD settlement processed successfully'
            }));
        });

        it('exports initiateDriverCodHandover as alias of requestDriverCodRemittance', () => {
            const controller = require('../src/controllers/finance.controller');
            expect(controller.initiateDriverCodHandover).toBe(controller.requestDriverCodRemittance);
        });
    });

    describe('server-side invoice & Phenix search forwarding', () => {
        it('forwards search to financeInvoiceService.listInvoices', async () => {
            const controller = require('../src/controllers/finance.controller');
            const req = {
                params: { orgId: 'all' },
                query: { status: 'issued', search: 'INV-PH-9001', page: '2', limit: '10' },
                user: { id: 'admin-1', role: 'admin' }
            };
            const res = createMockRes();
            financeInvoiceService.listInvoices.mockResolvedValue({ data: [], pagination: { total: 0, page: 2, limit: 10, pages: 0 } });

            await controller.listOrganizationInvoices(req, res);

            expect(financeInvoiceService.listInvoices).toHaveBeenCalledWith({
                organizationId: 'all',
                status: 'issued',
                search: 'INV-PH-9001',
                page: '2',
                limit: '10'
            });
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('forwards search to financeLedgerService.getLedger', async () => {
            const controller = require('../src/controllers/finance.controller');
            const req = {
                query: { orgId: 'org-1', search: 'PHX-BILL-42', page: '1', limit: '50' },
                user: { id: 'accounting-1', role: 'accounting' }
            };
            const res = createMockRes();
            financeLedgerService.getLedger.mockResolvedValue({ data: [], pagination: { total: 0, page: 1, limit: 50, pages: 0 } });

            await controller.getLedger(req, res);

            expect(financeLedgerService.getLedger).toHaveBeenCalledWith(expect.objectContaining({
                organizationId: 'org-1',
                search: 'PHX-BILL-42',
                page: '1',
                limit: '50'
            }));
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('forwards search, period, and costStatus to financeLedgerService.getProfitabilityReport', async () => {
            const controller = require('../src/controllers/finance.controller');
            const req = {
                query: {
                    orgId: 'org-1',
                    period: 'this_month',
                    costStatus: 'RECONCILED',
                    search: 'INV-PH-77',
                    carrierCode: 'DHL',
                    page: '1',
                    limit: '25'
                },
                user: { id: 'accounting-1', role: 'accounting' }
            };
            const res = createMockRes();
            financeLedgerService.getProfitabilityReport.mockResolvedValue({ items: [], summary: {} });

            await controller.getProfitabilityReport(req, res);

            expect(financeLedgerService.getProfitabilityReport).toHaveBeenCalledWith({
                organizationId: 'org-1',
                startDate: undefined,
                endDate: undefined,
                period: 'this_month',
                search: 'INV-PH-77',
                carrierCode: 'DHL',
                costStatus: 'RECONCILED',
                page: '1',
                limit: '25'
            });
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('forwards search to accountsPayableService.listBills', async () => {
            const controller = require('../src/controllers/finance.controller');
            const req = {
                query: { status: 'OPEN', search: 'BILL-2026-01', page: '1', limit: '20' },
                user: { id: 'accounting-1', role: 'accounting' }
            };
            const res = createMockRes();
            accountsPayableService.listBills.mockResolvedValue({ bills: [], pagination: { total: 0, page: 1, limit: 20, pages: 0 } });

            await controller.listBills(req, res);

            expect(accountsPayableService.listBills).toHaveBeenCalledWith(expect.objectContaining({
                status: 'OPEN',
                search: 'BILL-2026-01',
                page: 1,
                limit: 20
            }));
            expect(res.status).toHaveBeenCalledWith(200);
        });

        it('forwards search to generalLedgerService.listJournalEntries', async () => {
            const controller = require('../src/controllers/finance.controller');
            const req = {
                query: { search: 'JE-2026-009', page: '1', limit: '50' },
                user: { id: 'accounting-1', role: 'accounting' }
            };
            const res = createMockRes();
            generalLedgerService.listJournalEntries.mockResolvedValue({ items: [], pagination: { total: 0, page: 1, limit: 50, pages: 0 } });

            await controller.listJournalEntries(req, res);

            expect(generalLedgerService.listJournalEntries).toHaveBeenCalledWith(expect.objectContaining({
                search: 'JE-2026-009',
                page: 1,
                limit: 50
            }));
            expect(res.status).toHaveBeenCalledWith(200);
        });
    });
});

