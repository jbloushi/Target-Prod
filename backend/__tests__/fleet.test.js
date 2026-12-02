const fleetService = require('../src/services/fleet.service');
const { prisma } = require('../src/config/database');
const generalLedgerService = require('../src/services/generalLedger.service');
const financeLedgerService = require('../src/services/financeLedger.service');

jest.mock('../src/config/database', () => {
    const mPrisma = {
        shipment: {
            findFirst: jest.fn(),
            findMany: jest.fn(),
            update: jest.fn(),
            updateMany: jest.fn()
        },
        deliveryRun: {
            findUnique: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
            count: jest.fn()
        },
        $transaction: jest.fn()
    };
    mPrisma.$transaction.mockImplementation((fn) => fn(mPrisma));
    return { prisma: mPrisma };
});

jest.mock('../src/services/chatwootNotificationService', () => ({
    triggerShipmentNotification: jest.fn()
}));

jest.mock('../src/services/generalLedger.service', () => ({
    postJournalEntry: jest.fn(),
    postDriverCodCollectionEntry: jest.fn()
}));

jest.mock('../src/services/financeLedger.service', () => ({
    createLedgerEntry: jest.fn()
}));

describe('fleet.service - COD Fiduciary Lifecycle (F13 & F14)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        prisma.$transaction.mockImplementation((fn) => fn(prisma));
    });

    describe('completeDeliveryStop (F13)', () => {
        it('posts Dr 1020 / Cr 2100 journal entry when driver collects CASH COD amount', async () => {
            const shipment = {
                id: 'ship-101',
                trackingNumber: 'TRK-101',
                organizationId: 'org-merchant-1',
                currency: 'KWD',
                codAmount: 50.0,
                codStatus: 'pending',
                status: 'out_for_delivery',
                assignedDriverId: 'driver-9',
                history: []
            };

            prisma.shipment.findFirst.mockResolvedValue(shipment);
            prisma.shipment.update.mockResolvedValue({
                ...shipment,
                status: 'delivered',
                codStatus: 'COLLECTED'
            });

            const result = await fleetService.completeDeliveryStop({
                shipmentId: 'ship-101',
                driverId: 'driver-9',
                callerRole: 'driver',
                collectedCodAmount: 50.0,
                paymentMethod: 'CASH',
                recipientName: 'Ali Ahmed'
            });

            expect(result.status).toBe('delivered');
            expect(prisma.shipment.update).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: 'ship-101' },
                data: expect.objectContaining({
                    codStatus: 'COLLECTED'
                })
            }));

            expect(generalLedgerService.postDriverCodCollectionEntry).toHaveBeenCalledWith(
                expect.objectContaining({
                    shipmentId: 'ship-101',
                    trackingNumber: 'TRK-101',
                    organizationId: 'org-merchant-1',
                    codAmount: 50.0,
                    currency: 'KWD',
                    driverId: 'driver-9',
                    createdById: 'driver-9',
                    paymentMethod: 'CASH'
                }),
                prisma
            );
        });

        it('does not post GL entry when shipment has no COD amount', async () => {
            const shipment = {
                id: 'ship-102',
                trackingNumber: 'TRK-102',
                organizationId: 'org-merchant-1',
                currency: 'KWD',
                codAmount: 0,
                status: 'out_for_delivery',
                assignedDriverId: 'driver-9',
                history: []
            };

            prisma.shipment.findFirst.mockResolvedValue(shipment);
            prisma.shipment.update.mockResolvedValue({
                ...shipment,
                status: 'delivered'
            });

            await fleetService.completeDeliveryStop({
                shipmentId: 'ship-102',
                driverId: 'driver-9',
                callerRole: 'driver',
                collectedCodAmount: 0,
                recipientName: 'Bader'
            });

            expect(generalLedgerService.postDriverCodCollectionEntry).not.toHaveBeenCalled();
        });

        it('is idempotent when shipment is already delivered (prevents double COD addition)', async () => {
            const shipment = {
                id: 'ship-103',
                trackingNumber: 'TRK-103',
                status: 'delivered',
                codAmount: 30,
                codStatus: 'COLLECTED',
                assignedDriverId: 'driver-9',
                deliveryRunId: 'run-1'
            };
            prisma.shipment.findFirst.mockResolvedValue(shipment);

            const result = await fleetService.completeDeliveryStop({
                shipmentId: 'ship-103',
                driverId: 'driver-9',
                callerRole: 'driver',
                collectedCodAmount: 30
            });

            expect(result.status).toBe('delivered');
            expect(prisma.shipment.update).not.toHaveBeenCalled();
            expect(prisma.deliveryRun.update).not.toHaveBeenCalled();
            expect(generalLedgerService.postDriverCodCollectionEntry).not.toHaveBeenCalled();
        });

        it('enforces driver ownership when caller is driver', async () => {
            prisma.shipment.findFirst.mockResolvedValue({
                id: 'ship-104',
                trackingNumber: 'TRK-104',
                status: 'out_for_delivery',
                assignedDriverId: 'driver-other',
                codAmount: 20
            });

            await expect(
                fleetService.completeDeliveryStop({
                    shipmentId: 'ship-104',
                    driverId: 'driver-9',
                    callerRole: 'driver',
                    collectedCodAmount: 20
                })
            ).rejects.toThrow(/not assigned/i);
        });

        it('locks collectedCodAmount against shipment.codAmount unless ops/accounting provides overrideReason', async () => {
            const shipment = {
                id: 'ship-105',
                trackingNumber: 'TRK-105',
                organizationId: 'org-1',
                status: 'out_for_delivery',
                assignedDriverId: 'driver-9',
                codAmount: 45,
                history: []
            };
            prisma.shipment.findFirst.mockResolvedValue(shipment);

            // Driver cannot under-collect even with overrideReason
            await expect(
                fleetService.completeDeliveryStop({
                    shipmentId: 'ship-105',
                    driverId: 'driver-9',
                    callerRole: 'driver',
                    collectedCodAmount: 0,
                    overrideReason: 'Customer refused'
                })
            ).rejects.toThrow(/cannot be less than expected COD/i);

            // Accounting can override with overrideReason
            prisma.shipment.update.mockResolvedValue({ ...shipment, status: 'delivered', codStatus: 'COLLECTED' });
            const res = await fleetService.completeDeliveryStop({
                shipmentId: 'ship-105',
                driverId: 'ops-1',
                callerRole: 'accounting',
                collectedCodAmount: 40,
                overrideReason: 'Approved 5 KWD partial waiver'
            });
            expect(res.status).toBe('delivered');
        });

        it('routes KNET/WAMD/LINK to skip 1020 cash bag liability and credit merchant escrow', async () => {
            const shipment = {
                id: 'ship-106',
                trackingNumber: 'TRK-106',
                organizationId: 'org-merchant-1',
                currency: 'KWD',
                codAmount: 60,
                status: 'out_for_delivery',
                assignedDriverId: 'driver-9',
                deliveryRunId: 'run-9',
                history: []
            };
            prisma.shipment.findFirst.mockResolvedValue(shipment);
            prisma.deliveryRun.findUnique.mockResolvedValue({
                id: 'run-9',
                totalStops: 1,
                totalCodCollected: 0,
                shipments: [shipment]
            });
            prisma.shipment.update.mockResolvedValue({
                ...shipment,
                status: 'delivered',
                codStatus: 'REMITTED'
            });

            await fleetService.completeDeliveryStop({
                shipmentId: 'ship-106',
                driverId: 'driver-9',
                callerRole: 'driver',
                collectedCodAmount: 60,
                paymentMethod: 'KNET',
                paymentReference: 'KNET-9988'
            });

            expect(prisma.shipment.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ codStatus: 'REMITTED' })
            }));
            expect(generalLedgerService.postDriverCodCollectionEntry).toHaveBeenCalledWith(
                expect.objectContaining({ paymentMethod: 'KNET', codAmount: 60 }),
                prisma
            );
            expect(financeLedgerService.createLedgerEntry).toHaveBeenCalledWith(
                'org-merchant-1',
                expect.objectContaining({ category: 'COD_COLLECTED_ESCROW', amount: 60 }),
                prisma
            );
            expect(prisma.deliveryRun.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ totalCodCollected: 0 })
            }));
        });
    });

    describe('settleDeliveryRunCod (F14)', () => {
        it('runs in transaction, marks shipments REMITTED, credits merchant escrow, and posts 1030/1020 once', async () => {
            const run = {
                id: 'run-1',
                runNumber: 'RUN-20261017-001',
                driverId: 'driver-1',
                totalCodCollected: 125.0,
                codSettled: false,
                driver: { id: 'driver-1', name: 'Mustafa Courier', organizationId: 'org-platform' },
                shipments: [
                    { id: 's-1', trackingNumber: 'AWB-1', status: 'delivered', codAmount: 75, codStatus: 'COLLECTED', organizationId: 'org-m1', currency: 'KWD' },
                    { id: 's-2', trackingNumber: 'AWB-2', status: 'delivered', codAmount: 50, codStatus: 'COLLECTED', organizationId: 'org-m2', currency: 'KWD' }
                ]
            };

            prisma.deliveryRun.findUnique.mockResolvedValue(run);
            prisma.deliveryRun.update.mockResolvedValue({
                ...run,
                codSettled: true,
                codSettledAt: new Date()
            });

            await fleetService.settleDeliveryRunCod({
                runId: 'run-1',
                cashierUser: { id: 'cashier-10' }
            });

            expect(prisma.shipment.updateMany).toHaveBeenCalledWith({
                where: { id: { in: ['s-1', 's-2'] } },
                data: { codStatus: 'REMITTED' }
            });
            expect(financeLedgerService.createLedgerEntry).toHaveBeenCalledTimes(2);
            expect(generalLedgerService.postJournalEntry).toHaveBeenCalledWith(
                expect.objectContaining({
                    entryNumber: 'REMIT-RUN-20261017-001',
                    sourceType: 'COD_REMITTANCE',
                    sourceId: 'run:run-1',
                    createdById: 'cashier-10',
                    lines: expect.arrayContaining([
                        expect.objectContaining({
                            accountCode: '1030',
                            debit: 125.0,
                            credit: 0
                        }),
                        expect.objectContaining({
                            accountCode: '1020',
                            debit: 0,
                            credit: 125.0
                        })
                    ])
                }),
                prisma
            );
        });

        it('supports countedAmount variance by posting shortage to 6050', async () => {
            const run = {
                id: 'run-2',
                runNumber: 'RUN-20261017-002',
                driverId: 'driver-1',
                totalCodCollected: 125.0,
                codSettled: false,
                driver: { id: 'driver-1', name: 'Mustafa Courier' },
                shipments: []
            };

            prisma.deliveryRun.findUnique.mockResolvedValue(run);
            prisma.deliveryRun.update.mockResolvedValue({ ...run, codSettled: true });

            await fleetService.settleDeliveryRunCod({
                runId: 'run-2',
                cashierUser: { id: 'cashier-10' },
                countedAmount: 120.0,
                notes: '5 KWD short'
            });

            expect(generalLedgerService.postJournalEntry).toHaveBeenCalledWith(
                expect.objectContaining({
                    lines: expect.arrayContaining([
                        expect.objectContaining({ accountCode: '1030', debit: 120.0, credit: 0 }),
                        expect.objectContaining({ accountCode: '1020', debit: 0, credit: 125.0 }),
                        expect.objectContaining({ accountCode: '6050', debit: 5.0, credit: 0 })
                    ])
                }),
                prisma
            );
        });
    });

    describe('createDeliveryRun - 500 KWD / 24h COD dispatch ceiling', () => {
        it('rejects assigning COD shipments when driver exceeds 500 KWD unless admin/accounting passes overrideReason', async () => {
            prisma.deliveryRun.count.mockResolvedValue(0);
            prisma.shipment.findMany
                .mockResolvedValueOnce([{ id: 's-new', trackingNumber: 'AWB-NEW', codAmount: 200, history: [] }])
                .mockResolvedValueOnce([{ id: 's-old', trackingNumber: 'AWB-OLD', status: 'delivered', codAmount: 350, codStatus: 'COLLECTED', deliveredAt: new Date() }]);

            await expect(
                fleetService.createDeliveryRun({
                    driverId: 'driver-1',
                    shipmentIds: ['s-new'],
                    callerRole: 'staff',
                    createdById: 'staff-1'
                })
            ).rejects.toThrow(/ceiling exceeded/i);

            // Now with admin + overrideReason
            prisma.shipment.findMany
                .mockResolvedValueOnce([{ id: 's-new', trackingNumber: 'AWB-NEW', codAmount: 200, history: [] }])
                .mockResolvedValueOnce([{ id: 's-old', trackingNumber: 'AWB-OLD', status: 'delivered', codAmount: 350, codStatus: 'COLLECTED', deliveredAt: new Date() }]);
            prisma.deliveryRun.create.mockResolvedValue({ id: 'run-new', runNumber: 'RUN-1' });
            prisma.shipment.update.mockResolvedValue({ id: 's-new', status: 'out_for_delivery' });
            prisma.deliveryRun.findUnique.mockResolvedValue({ id: 'run-new', runNumber: 'RUN-1', shipments: [] });

            const run = await fleetService.createDeliveryRun({
                driverId: 'driver-1',
                shipmentIds: ['s-new'],
                callerRole: 'admin',
                overrideReason: 'Approved VIP batch',
                createdById: 'admin-1'
            });
            expect(run.id).toBe('run-new');
        });
    });

    describe('getDriverVanCustodySummary', () => {
        it('summarizes picked_up and exception shipments grouped by driver', async () => {
            prisma.shipment.findMany.mockResolvedValue([
                { id: 's1', status: 'picked_up', assignedDriverId: 'd1', assignedDriver: { id: 'd1', name: 'Driver A' } },
                { id: 's2', status: 'exception', assignedDriverId: 'd1', assignedDriver: { id: 'd1', name: 'Driver A' } }
            ]);

            const summary = await fleetService.getDriverVanCustodySummary({ driverId: 'd1' });
            expect(summary.totalCount).toBe(2);
            expect(summary.pickedUpCount).toBe(1);
            expect(summary.exceptionCount).toBe(1);
            expect(summary.byDriver).toHaveLength(1);
            expect(summary.byDriver[0].driverName).toBe('Driver A');
        });
    });
});
