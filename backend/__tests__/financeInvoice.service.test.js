describe('financeInvoice service', () => {
    const prisma = {
        organization: { findUnique: jest.fn() },
        organizationLedger: { findMany: jest.fn() },
        shipment: { findMany: jest.fn() },
        invoiceLine: { findMany: jest.fn() },
        invoice: {
            findMany: jest.fn(),
            count: jest.fn(),
            create: jest.fn(),
            update: jest.fn()
        }
    };

    beforeEach(() => {
        jest.resetModules();
        jest.clearAllMocks();
        jest.doMock('../src/config/database', () => ({ prisma }));
    });

    it('returns an empty invoice list when the invoice schema is not available yet', async () => {
        const missingTableError = new Error('The table `invoice` does not exist in the current database.');
        missingTableError.code = 'P2021';
        missingTableError.meta = { table: 'invoice' };

        prisma.invoice.findMany.mockRejectedValue(missingTableError);
        prisma.invoice.count.mockRejectedValue(missingTableError);

        const financeInvoiceService = require('../src/services/financeInvoice.service');
        const result = await financeInvoiceService.listInvoices({ organizationId: 'org-1' });

        expect(result).toEqual({
            data: [],
            pagination: {
                total: 0,
                page: 1,
                limit: 20,
                pages: 0
            }
        });
    });

    it('listInvoices searches across invoiceNumber, notes, org name, and line shipment Phenix/document fields', async () => {
        prisma.invoice.findMany.mockResolvedValue([]);
        prisma.invoice.count.mockResolvedValue(0);

        const financeInvoiceService = require('../src/services/financeInvoice.service');
        await financeInvoiceService.listInvoices({ organizationId: 'all', search: 'INV-PH-555' });

        expect(prisma.invoice.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                OR: expect.arrayContaining([
                    { invoiceNumber: { contains: 'INV-PH-555' } },
                    { notes: { contains: 'INV-PH-555' } },
                    { organization: { name: { contains: 'INV-PH-555' } } },
                    expect.objectContaining({
                        lines: expect.objectContaining({
                            some: expect.objectContaining({
                                isActive: true,
                                OR: expect.arrayContaining([
                                    { trackingNumber: { contains: 'INV-PH-555' } },
                                    expect.objectContaining({
                                        shipment: expect.objectContaining({
                                            OR: expect.arrayContaining([
                                                { phenixSourceKey: { contains: 'INV-PH-555' } },
                                                { documents: { path: '$.phenixBillId', string_contains: 'INV-PH-555' } },
                                                { documents: { path: '$.phenixReceiptNo', string_contains: 'INV-PH-555' } },
                                                { documents: { path: '$.invoiceNumber', string_contains: 'INV-PH-555' } },
                                                { documents: { path: '$.customsInvoice.invoiceNumber', string_contains: 'INV-PH-555' } }
                                            ])
                                        })
                                    })
                                ])
                            })
                        })
                    })
                ])
            })
        }));
    });

    it('listBillableShipments searches across trackingNumber, phenixSourceKey, and documents invoice/Phenix fields', async () => {
        prisma.shipment.findMany.mockResolvedValue([
            {
                id: 'shp-1',
                trackingNumber: 'TRK-100',
                organizationId: 'org-1',
                status: 'delivered',
                price: 25,
                currency: 'KWD',
                paid: false,
                totalPaid: 0,
                remainingBalance: 25,
                pricingSnapshot: { currency: 'KWD', totalPrice: 25 },
                phenixSourceKey: 'PHX-KEY-1',
                documents: { phenixReceiptNo: 'RCP-7788' },
                createdAt: new Date('2026-01-01T00:00:00Z')
            }
        ]);

        const financeInvoiceService = require('../src/services/financeInvoice.service');
        const rows = await financeInvoiceService.listBillableShipments({ organizationId: 'org-1', search: 'RCP-7788' });

        expect(prisma.shipment.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                organizationId: 'org-1',
                OR: expect.arrayContaining([
                    { trackingNumber: { contains: 'RCP-7788' } },
                    { phenixSourceKey: { contains: 'RCP-7788' } },
                    { documents: { path: '$.phenixReceiptNo', string_contains: 'RCP-7788' } },
                    { documents: { path: '$.phenixBillId', string_contains: 'RCP-7788' } },
                    { documents: { path: '$.invoiceNumber', string_contains: 'RCP-7788' } }
                ])
            })
        }));
        expect(rows[0]).toEqual(expect.objectContaining({
            id: 'shp-1',
            trackingNumber: 'TRK-100',
            invoiceNumber: 'RCP-7788',
            phenixSourceKey: 'PHX-KEY-1'
        }));
    });
});
