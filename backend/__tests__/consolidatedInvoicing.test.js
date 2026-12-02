const financeInvoiceService = require('../src/services/financeInvoice.service');
const financeLedgerService = require('../src/services/financeLedger.service');
const generalLedgerService = require('../src/services/generalLedger.service');
const driverVaultService = require('../src/services/driverVault.service');
const currencyRateService = require('../src/services/currencyRate.service');
const { prisma } = require('../src/config/database');

jest.mock('../src/config/database', () => ({
    prisma: {
        organization: {
            findUnique: jest.fn(),
            update: jest.fn()
        },
        organizationLedger: {
            findFirst: jest.fn(),
            findMany: jest.fn(),
            create: jest.fn(),
            groupBy: jest.fn()
        },
        shipment: {
            findUnique: jest.fn(),
            findMany: jest.fn(),
            update: jest.fn(),
            updateMany: jest.fn()
        },
        payment: {
            create: jest.fn(),
            findUnique: jest.fn(),
            findMany: jest.fn(),
            update: jest.fn()
        },
        paymentAllocation: {
            create: jest.fn(),
            findUnique: jest.fn(),
            findMany: jest.fn(),
            update: jest.fn(),
            aggregate: jest.fn()
        },
        invoice: {
            create: jest.fn(),
            findUnique: jest.fn(),
            findMany: jest.fn(),
            update: jest.fn(),
            count: jest.fn()
        },
        invoiceLine: {
            findFirst: jest.fn(),
            findMany: jest.fn(),
            update: jest.fn(),
            updateMany: jest.fn()
        },
        user: {
            findUnique: jest.fn()
        },
        codHandoverBatch: {
            create: jest.fn(),
            findUnique: jest.fn(),
            findFirst: jest.fn()
        },
        $transaction: jest.fn(),
        $queryRawUnsafe: jest.fn()
    }
}));

jest.mock('../src/services/generalLedger.service', () => ({
    postPaymentReceiptEntry: jest.fn(),
    postMerchantSettlementEntry: jest.fn(),
    postDriverCodRemittanceEntry: jest.fn()
}));

jest.mock('../src/services/driverVault.service', () => ({
    getDriverVaultSummary: jest.fn(),
    requestHandoverBatch: jest.fn(),
    verifyHandoverBatch: jest.fn()
}));

jest.mock('../src/services/currencyRate.service', () => ({
    getRates: jest.fn()
}));

describe('Phase 3: Consolidated Multi-Shipment Invoicing, Partial Payments & COD AR Netting', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        currencyRateService.getRates.mockResolvedValue({
            baseCurrency: 'KWD',
            rates: { KWD: 1.0 }
        });
    });

    describe('1. listBillableShipments', () => {
        it('returns un-invoiced shipments including partially paid ones with gross, paid, and remaining due', async () => {
            prisma.shipment.findMany.mockResolvedValue([
                {
                    id: 's-1',
                    trackingNumber: 'TRK-001',
                    organizationId: 'org-1',
                    status: 'delivered',
                    price: 10.0,
                    currency: 'KWD',
                    paid: false,
                    totalPaid: 4.0,
                    remainingBalance: 6.0,
                    createdAt: new Date('2026-11-01')
                },
                {
                    id: 's-2',
                    trackingNumber: 'TRK-002',
                    organizationId: 'org-1',
                    status: 'delivered',
                    price: 15.0,
                    currency: 'KWD',
                    paid: false,
                    totalPaid: 0,
                    remainingBalance: 15.0,
                    createdAt: new Date('2026-11-02')
                }
            ]);
            prisma.paymentAllocation.findMany.mockResolvedValue([
                { shipmentId: 's-1', amount: 4.0 }
            ]);

            const result = await financeInvoiceService.listBillableShipments({
                organizationId: 'org-1',
                search: 'TRK',
                limit: 50
            });

            expect(prisma.shipment.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: expect.objectContaining({
                    organizationId: 'org-1',
                    invoiceLines: {
                        none: {
                            isActive: true,
                            invoice: { status: { not: 'void' } }
                        }
                    }
                })
            }));
            expect(result).toHaveLength(2);
            expect(result[0]).toMatchObject({
                id: 's-1',
                grossTotal: 10,
                totalPaid: 4,
                remainingBalance: 6,
                paid: false
            });
            expect(result[1]).toMatchObject({
                id: 's-2',
                grossTotal: 15,
                totalPaid: 0,
                remainingBalance: 15,
                paid: false
            });
        });
    });

    describe('2. createConsolidatedInvoice', () => {
        it('consolidates cherry-picked shipments with prior partial payments into a partially_paid invoice without double-posting GL', async () => {
            prisma.organization.findUnique.mockResolvedValue({
                id: 'org-1',
                name: 'Merchant X',
                currency: 'KWD'
            });
            prisma.organizationLedger.findMany.mockResolvedValue([
                { id: 'led-1', sourceId: 's-1', amount: 10.0, currency: 'KWD', createdAt: new Date('2026-11-01'), reference: 'TRK-001' },
                { id: 'led-2', sourceId: 's-2', amount: 15.0, currency: 'KWD', createdAt: new Date('2026-11-02'), reference: 'TRK-002' },
                { id: 'led-3', sourceId: 's-3', amount: 20.0, currency: 'KWD', createdAt: new Date('2026-11-03'), reference: 'TRK-003' }
            ]);
            prisma.invoiceLine.findMany.mockResolvedValue([]);
            prisma.shipment.findMany.mockResolvedValue([
                { id: 's-1', trackingNumber: 'TRK-001', price: 10, currency: 'KWD', paid: false, totalPaid: 4, remainingBalance: 6, createdAt: new Date('2026-11-01') },
                { id: 's-2', trackingNumber: 'TRK-002', price: 15, currency: 'KWD', paid: false, totalPaid: 0, remainingBalance: 15, createdAt: new Date('2026-11-02') },
                { id: 's-3', trackingNumber: 'TRK-003', price: 20, currency: 'KWD', paid: false, totalPaid: 0, remainingBalance: 20, createdAt: new Date('2026-11-03') }
            ]);
            prisma.paymentAllocation.findMany.mockResolvedValue([
                { shipmentId: 's-1', amount: 4.0 }
            ]);
            prisma.invoice.create.mockImplementation(({ data }) => Promise.resolve({ id: 'inv-1', ...data }));

            const invoice = await financeInvoiceService.createConsolidatedInvoice({
                organizationId: 'org-1',
                shipmentIds: ['s-1', 's-2', 's-3'],
                createdBy: 'usr-acct'
            });

            expect(invoice.total).toBe(45);
            expect(invoice.amountPaid).toBe(4);
            expect(invoice.remainingBalance).toBe(41);
            expect(invoice.status).toBe('partially_paid');
            expect(invoice.lines.create).toHaveLength(3);
            expect(invoice.lines.create.every(l => l.isActive === true)).toBe(true);
            expect(generalLedgerService.postPaymentReceiptEntry).not.toHaveBeenCalled();
        });

        it('sets initial status to issued (or draft when requested) when no prior payments exist', async () => {
            prisma.organization.findUnique.mockResolvedValue({ id: 'org-1', name: 'Merchant X', currency: 'KWD' });
            prisma.organizationLedger.findMany.mockResolvedValue([
                { id: 'led-2', sourceId: 's-2', amount: 15.0, currency: 'KWD', createdAt: new Date('2026-11-02'), reference: 'TRK-002' }
            ]);
            prisma.invoiceLine.findMany.mockResolvedValue([]);
            prisma.shipment.findMany.mockResolvedValue([
                { id: 's-2', trackingNumber: 'TRK-002', price: 15, currency: 'KWD', paid: false, totalPaid: 0, remainingBalance: 15, createdAt: new Date('2026-11-02') }
            ]);
            prisma.paymentAllocation.findMany.mockResolvedValue([]);
            prisma.invoice.create.mockImplementation(({ data }) => Promise.resolve({ id: 'inv-2', ...data }));

            const issuedInv = await financeInvoiceService.createConsolidatedInvoice({
                organizationId: 'org-1',
                shipmentIds: ['s-2']
            });
            expect(issuedInv.status).toBe('issued');
            expect(issuedInv.remainingBalance).toBe(15);

            const draftInv = await financeInvoiceService.createConsolidatedInvoice({
                organizationId: 'org-1',
                shipmentIds: ['s-2'],
                status: 'draft'
            });
            expect(draftInv.status).toBe('draft');
        });
    });

    describe('3. payInvoice (FIFO, Explicit Line Allocations, Unapplied Credit)', () => {
        it('creates Payment + GL Dr 1010/Cr 1100, distributes FIFO across invoice lines, and syncs invoice to partially_paid', async () => {
            const allocByShipment = new Map([['s-1', 4]]);
            const lineState = [
                { id: 'il-1', invoiceId: 'inv-1', shipmentId: 's-1', trackingNumber: 'TRK-001', amount: 10, totalPaid: 4, remainingBalance: 6, isActive: true, shipmentDate: new Date('2026-11-01'), createdAt: new Date('2026-11-01') },
                { id: 'il-2', invoiceId: 'inv-1', shipmentId: 's-2', trackingNumber: 'TRK-002', amount: 15, totalPaid: 0, remainingBalance: 15, isActive: true, shipmentDate: new Date('2026-11-02'), createdAt: new Date('2026-11-02') },
                { id: 'il-3', invoiceId: 'inv-1', shipmentId: 's-3', trackingNumber: 'TRK-003', amount: 20, totalPaid: 0, remainingBalance: 20, isActive: true, shipmentDate: new Date('2026-11-03'), createdAt: new Date('2026-11-03') }
            ];

            const mockTx = {
                invoice: {
                    findUnique: jest.fn().mockImplementation(async () => ({
                        id: 'inv-1',
                        invoiceNumber: 'INV-20261103-TEST',
                        organizationId: 'org-1',
                        currency: 'KWD',
                        total: 45,
                        amountPaid: 4,
                        remainingBalance: 41,
                        status: 'partially_paid',
                        lines: lineState
                    })),
                    update: jest.fn().mockImplementation(async ({ data }) => ({
                        id: 'inv-1',
                        total: 45,
                        ...data
                    }))
                },
                invoiceLine: {
                    update: jest.fn().mockResolvedValue({})
                },
                payment: {
                    create: jest.fn().mockResolvedValue({
                        id: 'pay-new-1',
                        organizationId: 'org-1',
                        amount: 25,
                        currency: 'KWD',
                        reference: 'BANK-25000'
                    }),
                    findUnique: jest.fn().mockResolvedValue({ id: 'pay-new-1', amount: 25, currency: 'KWD' }),
                    update: jest.fn().mockResolvedValue({})
                },
                paymentAllocation: {
                    findMany: jest.fn().mockImplementation(async () => {
                        const rows = [];
                        for (const [sid, amt] of allocByShipment.entries()) {
                            rows.push({ shipmentId: sid, amount: amt });
                        }
                        return rows;
                    }),
                    create: jest.fn().mockImplementation(async ({ data }) => {
                        allocByShipment.set(data.shipmentId, (allocByShipment.get(data.shipmentId) || 0) + data.amount);
                        return { id: `alloc-${data.shipmentId}`, ...data };
                    }),
                    aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 25 } })
                },
                organizationLedger: {
                    findFirst: jest.fn().mockResolvedValue({ balanceAfter: 41 }),
                    create: jest.fn().mockResolvedValue({ id: 'led-1' })
                },
                organization: {
                    findUnique: jest.fn().mockResolvedValue({ id: 'org-1', currency: 'KWD' }),
                    update: jest.fn().mockResolvedValue({})
                },
                shipment: {
                    findUnique: jest.fn().mockImplementation(async ({ where }) => {
                        const line = lineState.find(l => l.shipmentId === where.id);
                        return {
                            id: where.id,
                            trackingNumber: line.trackingNumber,
                            price: line.amount,
                            currency: 'KWD',
                            createdAt: line.shipmentDate
                        };
                    }),
                    findMany: jest.fn().mockResolvedValue([]),
                    update: jest.fn().mockResolvedValue({})
                }
            };

            prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

            const result = await financeInvoiceService.payInvoice({
                invoiceId: 'inv-1',
                amount: 25,
                method: 'bank_transfer',
                reference: 'BANK-25000',
                createdBy: 'usr-acct'
            });

            expect(mockTx.payment.create).toHaveBeenCalledTimes(1);
            expect(generalLedgerService.postPaymentReceiptEntry).toHaveBeenCalledWith(
                expect.objectContaining({
                    paymentId: 'pay-new-1',
                    amount: 25,
                    currency: 'KWD'
                }),
                mockTx
            );
            expect(result.allocations).toHaveLength(3);
            expect(result.allocations[0]).toMatchObject({ shipmentId: 's-1', invoiceId: 'inv-1', amount: 6 });
            expect(result.allocations[1]).toMatchObject({ shipmentId: 's-2', invoiceId: 'inv-1', amount: 15 });
            expect(result.allocations[2]).toMatchObject({ shipmentId: 's-3', invoiceId: 'inv-1', amount: 4 });
            expect(result.invoice.amountPaid).toBe(29);
            expect(result.invoice.remainingBalance).toBe(16);
            expect(result.invoice.status).toBe('partially_paid');
        });

        it('consumes existing unapplied credit when useUnappliedCredit is true and transitions to paid on full settlement', async () => {
            const allocByShipment = new Map();
            const lineState = [
                { id: 'il-1', invoiceId: 'inv-2', shipmentId: 's-1', trackingNumber: 'TRK-001', amount: 15, totalPaid: 0, remainingBalance: 15, isActive: true, shipmentDate: new Date('2026-11-01'), createdAt: new Date('2026-11-01') }
            ];

            const mockTx = {
                invoice: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'inv-2',
                        invoiceNumber: 'INV-2',
                        organizationId: 'org-1',
                        currency: 'KWD',
                        total: 15,
                        amountPaid: 0,
                        remainingBalance: 15,
                        status: 'issued',
                        lines: lineState
                    }),
                    update: jest.fn().mockImplementation(async ({ data }) => ({
                        id: 'inv-2',
                        total: 15,
                        ...data
                    }))
                },
                invoiceLine: { update: jest.fn().mockResolvedValue({}) },
                payment: {
                    findMany: jest.fn().mockResolvedValue([
                        { id: 'pay-credit-1', organizationId: 'org-1', amount: 20, currency: 'KWD', status: 'UNAPPLIED', reference: 'CR-1' }
                    ]),
                    findUnique: jest.fn().mockResolvedValue({ id: 'pay-credit-1', amount: 20, currency: 'KWD' }),
                    create: jest.fn(),
                    update: jest.fn().mockResolvedValue({})
                },
                paymentAllocation: {
                    findMany: jest.fn().mockImplementation(async () => {
                        const rows = [];
                        for (const [sid, amt] of allocByShipment.entries()) {
                            rows.push({ shipmentId: sid, amount: amt });
                        }
                        return rows;
                    }),
                    create: jest.fn().mockImplementation(async ({ data }) => {
                        allocByShipment.set(data.shipmentId, (allocByShipment.get(data.shipmentId) || 0) + data.amount);
                        return { id: 'alloc-cr-1', ...data };
                    }),
                    aggregate: jest.fn().mockResolvedValueOnce({ _sum: { amount: 0 } }).mockResolvedValue({ _sum: { amount: 15 } })
                },
                organizationLedger: {
                    findFirst: jest.fn().mockResolvedValue({ balanceAfter: 15 }),
                    create: jest.fn().mockResolvedValue({ id: 'led-alloc' })
                },
                organization: {
                    findUnique: jest.fn().mockResolvedValue({ id: 'org-1', currency: 'KWD' }),
                    update: jest.fn().mockResolvedValue({})
                },
                shipment: {
                    findUnique: jest.fn().mockResolvedValue({ id: 's-1', trackingNumber: 'TRK-001', price: 15, currency: 'KWD', createdAt: new Date() }),
                    findMany: jest.fn().mockResolvedValue([]),
                    update: jest.fn().mockResolvedValue({})
                }
            };

            prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

            const result = await financeInvoiceService.payInvoice({
                invoiceId: 'inv-2',
                amount: 15,
                useUnappliedCredit: true,
                lineAllocations: [{ shipmentId: 's-1', amount: 15 }],
                createdBy: 'usr-acct'
            });

            expect(mockTx.payment.create).not.toHaveBeenCalled();
            expect(generalLedgerService.postPaymentReceiptEntry).not.toHaveBeenCalled();
            expect(result.invoice.status).toBe('paid');
            expect(result.invoice.remainingBalance).toBe(0);
            expect(result.invoice.paidAt).toBeInstanceOf(Date);
        });
    });

    describe('4. voidInvoice & updateInvoiceStatus guardrails', () => {
        it('voidInvoice marks invoice void and sets InvoiceLine.isActive = false so shipments can be re-invoiced', async () => {
            const mockTx = {
                invoice: {
                    findUnique: jest.fn().mockResolvedValue({ id: 'inv-1', status: 'issued', notes: '', lines: [{ id: 'il-1' }] }),
                    update: jest.fn().mockImplementation(async ({ data }) => ({ id: 'inv-1', ...data }))
                },
                invoiceLine: {
                    updateMany: jest.fn().mockResolvedValue({ count: 1 })
                }
            };
            prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

            const voided = await financeInvoiceService.voidInvoice({
                invoiceId: 'inv-1',
                reason: 'Move shipment to next cycle',
                voidedBy: 'usr-acct'
            });

            expect(mockTx.invoiceLine.updateMany).toHaveBeenCalledWith({
                where: { invoiceId: 'inv-1' },
                data: { isActive: false }
            });
            expect(voided.status).toBe('void');
            expect(voided.voidReason).toBe('Move shipment to next cycle');
            expect(voided.voidedAt).toBeInstanceOf(Date);
        });

        it('updateInvoiceStatus rejects raw transition to paid or partially_paid without real allocations', async () => {
            await expect(
                financeInvoiceService.updateInvoiceStatus({ invoiceId: 'inv-1', status: 'paid' })
            ).rejects.toMatchObject({ statusCode: 400 });

            await expect(
                financeInvoiceService.updateInvoiceStatus({ invoiceId: 'inv-1', status: 'partially_paid' })
            ).rejects.toMatchObject({ statusCode: 400 });
        });
    });

    describe('5. financeLedgerService AR Sync, COD Netting & Strict GL Rollback', () => {
        it('allocatePayment calls syncInvoiceBalances when shipment has an active InvoiceLine', async () => {
            const mockTx = {
                $queryRawUnsafe: jest.fn().mockResolvedValue([]),
                payment: {
                    findUnique: jest.fn().mockResolvedValue({ id: 'pay-1', organizationId: 'org-1', amount: 20, currency: 'KWD', reference: 'P-1' }),
                    update: jest.fn().mockResolvedValue({})
                },
                shipment: {
                    findUnique: jest.fn().mockResolvedValue({ id: 's-1', organizationId: 'org-1', trackingNumber: 'TRK-1', currency: 'KWD', price: 20, createdAt: new Date() }),
                    findMany: jest.fn().mockResolvedValue([]),
                    update: jest.fn().mockResolvedValue({})
                },
                paymentAllocation: {
                    aggregate: jest.fn().mockResolvedValueOnce({ _sum: { amount: 0 } }).mockResolvedValue({ _sum: { amount: 10 } }),
                    create: jest.fn().mockResolvedValue({ id: 'alloc-1', paymentId: 'pay-1', shipmentId: 's-1', invoiceId: 'inv-1', amount: 10, currency: 'KWD', status: 'ACTIVE' }),
                    findMany: jest.fn().mockResolvedValue([{ shipmentId: 's-1', amount: 10 }])
                },
                organizationLedger: {
                    findFirst: jest.fn().mockResolvedValue({ balanceAfter: 20 }),
                    create: jest.fn().mockResolvedValue({ id: 'led-1' })
                },
                organization: {
                    findUnique: jest.fn().mockResolvedValue({ id: 'org-1', currency: 'KWD' }),
                    update: jest.fn().mockResolvedValue({})
                },
                user: { findUnique: jest.fn().mockResolvedValue({ name: 'Admin' }) },
                invoiceLine: {
                    findFirst: jest.fn().mockResolvedValue({ invoiceId: 'inv-1' }),
                    findMany: jest.fn().mockResolvedValue([{ invoiceId: 'inv-1' }]),
                    update: jest.fn().mockResolvedValue({})
                },
                invoice: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'inv-1',
                        total: 20,
                        currency: 'KWD',
                        status: 'issued',
                        lines: [{ id: 'il-1', shipmentId: 's-1', amount: 20, isActive: true }]
                    }),
                    update: jest.fn().mockResolvedValue({ id: 'inv-1', status: 'partially_paid', amountPaid: 10, remainingBalance: 10 })
                }
            };

            prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));
            prisma.payment.findUnique.mockResolvedValue({ id: 'pay-1', amount: 20, currency: 'KWD' });
            prisma.payment.update.mockResolvedValue({});
            prisma.shipment.findUnique.mockResolvedValue({ id: 's-1', organizationId: 'org-1', trackingNumber: 'TRK-1', currency: 'KWD', price: 20, createdAt: new Date() });
            prisma.shipment.findMany.mockResolvedValue([]);
            prisma.shipment.update.mockResolvedValue({});
            prisma.paymentAllocation.aggregate.mockResolvedValue({ _sum: { amount: 10 } });
            prisma.paymentAllocation.findMany.mockResolvedValue([{ shipmentId: 's-1', amount: 10 }]);
            prisma.invoiceLine.findMany.mockResolvedValue([{ invoiceId: 'inv-1' }]);
            prisma.invoiceLine.update.mockResolvedValue({});
            prisma.invoice.findUnique.mockResolvedValue({
                id: 'inv-1',
                total: 20,
                currency: 'KWD',
                status: 'issued',
                lines: [{ id: 'il-1', shipmentId: 's-1', amount: 20, isActive: true }]
            });
            prisma.invoice.update.mockResolvedValue({ id: 'inv-1', status: 'partially_paid', amountPaid: 10, remainingBalance: 10 });

            await financeLedgerService.allocatePayment({
                organizationId: 'org-1',
                paymentId: 'pay-1',
                shipmentId: 's-1',
                amount: 10,
                createdBy: 'usr-admin'
            });

            expect(prisma.invoice.update).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: 'inv-1' },
                data: expect.objectContaining({
                    amountPaid: 10,
                    remainingBalance: 10,
                    status: 'partially_paid'
                })
            }));
        });

        it('settleMerchantCod creates internal cod_offset Payment, allocates freight against batch shipments first, and rolls back if GL fails', async () => {
            const mockTx = {
                $queryRawUnsafe: jest.fn().mockResolvedValue([]),
                shipment: {
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                    findMany: jest.fn()
                        .mockResolvedValueOnce([{ id: 's-cod-1', currency: 'KWD', createdAt: new Date('2026-11-02') }])
                        .mockResolvedValueOnce([])
                        .mockResolvedValue([]),
                    findUnique: jest.fn().mockResolvedValue({
                        id: 's-cod-1',
                        organizationId: 'org-1',
                        trackingNumber: 'TRK-COD-1',
                        currency: 'KWD',
                        price: 5.0,
                        createdAt: new Date('2026-11-02')
                    }),
                    update: jest.fn().mockResolvedValue({})
                },
                organizationLedger: {
                    findFirst: jest.fn().mockResolvedValue({ balanceAfter: 100 }),
                    create: jest.fn().mockResolvedValue({ id: 'led-settle-1' })
                },
                organization: {
                    findUnique: jest.fn().mockResolvedValue({ id: 'org-1', currency: 'KWD' }),
                    update: jest.fn().mockResolvedValue({})
                },
                payment: {
                    create: jest.fn().mockResolvedValue({
                        id: 'pay-offset-1',
                        organizationId: 'org-1',
                        amount: 5.0,
                        currency: 'KWD',
                        method: 'cod_offset',
                        reference: 'SETTL-1'
                    }),
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'pay-offset-1',
                        organizationId: 'org-1',
                        amount: 5.0,
                        currency: 'KWD',
                        reference: 'SETTL-1'
                    }),
                    update: jest.fn().mockResolvedValue({})
                },
                paymentAllocation: (() => {
                    let allocated = 0;
                    return {
                        aggregate: jest.fn().mockImplementation(async () => ({ _sum: { amount: allocated } })),
                        create: jest.fn().mockImplementation(async ({ data }) => {
                            allocated += Number(data.amount);
                            return { id: 'alloc-offset-1', ...data };
                        }),
                        findMany: jest.fn().mockImplementation(async () => (allocated > 0 ? [{ shipmentId: 's-cod-1', amount: allocated }] : []))
                    };
                })(),
                invoiceLine: {
                    findFirst: jest.fn().mockResolvedValue({ invoiceId: 'inv-cod-1' }),
                    findMany: jest.fn().mockResolvedValue([{ invoiceId: 'inv-cod-1' }]),
                    update: jest.fn().mockResolvedValue({})
                },
                invoice: {
                    findUnique: jest.fn().mockResolvedValue({
                        id: 'inv-cod-1',
                        total: 5.0,
                        currency: 'KWD',
                        status: 'issued',
                        lines: [{ id: 'il-cod-1', shipmentId: 's-cod-1', amount: 5.0, isActive: true }]
                    }),
                    update: jest.fn().mockResolvedValue({ id: 'inv-cod-1', status: 'paid' })
                },
                user: { findUnique: jest.fn().mockResolvedValue({ name: 'Accountant' }) }
            };

            prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));
            prisma.organization.findUnique.mockResolvedValue({ id: 'org-1', name: 'Merchant X', currency: 'KWD' });
            generalLedgerService.postMerchantSettlementEntry.mockResolvedValue({ id: 'je-1' });

            const result = await financeLedgerService.settleMerchantCod({
                organizationId: 'org-1',
                shipmentIds: ['s-cod-1'],
                grossCodAmount: 50,
                freightDeductions: 5,
                handlingFee: 1,
                netPayout: 44,
                reference: 'SETTL-1',
                settledById: 'usr-acct'
            });

            expect(result.codOffsetPayment).toMatchObject({ method: 'cod_offset', amount: 5 });
            expect(result.freightAllocations).toHaveLength(1);
            expect(mockTx.invoice.update).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: 'inv-cod-1' },
                data: expect.objectContaining({ status: 'paid', remainingBalance: 0 })
            }));

            // Verify GL failure is NOT swallowed and propagates to roll back transaction
            generalLedgerService.postMerchantSettlementEntry.mockRejectedValueOnce(new Error('Period is LOCKED'));
            await expect(
                financeLedgerService.settleMerchantCod({
                    organizationId: 'org-1',
                    shipmentIds: ['s-cod-1'],
                    grossCodAmount: 50,
                    freightDeductions: 0,
                    handlingFee: 1,
                    netPayout: 49,
                    reference: 'SETTL-2',
                    settledById: 'usr-acct'
                })
            ).rejects.toThrow('Period is LOCKED');
        });

        it('delegates COD clearing and handover methods to driverVaultService', async () => {
            driverVaultService.getDriverVaultSummary.mockResolvedValue({ physicalCashInCustody: 120 });
            driverVaultService.requestHandoverBatch.mockResolvedValue({ id: 'batch-1', batchNumber: 'BAG-1', status: 'PENDING_CASHIER', declaredCashAmount: 120 });
            driverVaultService.verifyHandoverBatch.mockResolvedValue({ batch: { id: 'batch-1', status: 'VERIFIED', verifiedCashAmount: 120 } });

            const summary = await financeLedgerService.getDriverCashClearing({ driverId: 'drv-1' });
            expect(driverVaultService.getDriverVaultSummary).toHaveBeenCalledWith({ driverId: 'drv-1', organizationId: undefined });
            expect(summary.physicalCashInCustody).toBe(120);

            const reqRes = await financeLedgerService.requestDriverCodRemittance({ driverId: 'drv-1', amount: 120, shipmentIds: ['s-1'], requestedBy: 'drv-1' });
            expect(driverVaultService.requestHandoverBatch).toHaveBeenCalled();
            expect(reqRes.status).toBe('PENDING_CASHIER');

            const confRes = await financeLedgerService.confirmDriverCodRemittance({ batchId: 'batch-1', driverId: 'drv-1', verifiedAmount: 120, verifiedBy: 'usr-cashier' });
            expect(driverVaultService.verifyHandoverBatch).toHaveBeenCalled();
            expect(confRes.status).toBe('VERIFIED');
        });
    });
});
