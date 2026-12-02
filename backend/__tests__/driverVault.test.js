const { createMockRes } = require('../testUtils');

const mockTx = {
    driverVaultEntry: {
        findFirst: jest.fn(),
        create: jest.fn()
    },
    codHandoverBatch: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn()
    },
    shipment: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn()
    },
    deliveryRun: {
        findUnique: jest.fn(),
        update: jest.fn()
    },
    user: {
        findUnique: jest.fn()
    }
};

const mockPrisma = {
    ...mockTx,
    driverVaultEntry: {
        ...mockTx.driverVaultEntry,
        findMany: jest.fn(),
        count: jest.fn()
    },
    codHandoverBatch: {
        ...mockTx.codHandoverBatch,
        findMany: jest.fn()
    },
    journalEntryLine: {
        findMany: jest.fn()
    },
    invoice: {
        findUnique: jest.fn()
    },
    shipmentAuditLog: {
        create: jest.fn()
    },
    systemAuditLog: {
        create: jest.fn()
    },
    $transaction: jest.fn((fn) => fn(mockTx))
};

jest.mock('../src/config/database', () => ({ prisma: mockPrisma }));
jest.mock('../src/utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
}));
jest.mock('../src/services/chatwootNotificationService', () => ({
    mapStatusToNotificationEvent: jest.fn(() => null),
    triggerShipmentNotification: jest.fn()
}));
jest.mock('../src/services/WebhookDispatcher', () => ({
    dispatch: jest.fn(() => Promise.resolve())
}));
jest.mock('../src/services/ShipmentLifecycleService', () => ({
    recordPickup: jest.fn(async (shipment) => ({
        updated: { ...shipment, status: 'picked_up' },
        alreadyPickedUp: false,
        nextStatus: 'picked_up'
    }))
}));
jest.mock('../src/middleware/authorize.middleware', () => ({
    canAccessShipment: jest.fn(() => true),
    canAccessOrganization: jest.fn(() => true)
}));
jest.mock('../src/services/generalLedger.service', () => ({
    postJournalEntry: jest.fn(),
    postDriverCodCollectionEntry: jest.fn(async () => ({ id: 'je-cod-1' })),
    postDriverVaultHandoverEntry: jest.fn(async () => ({ id: 'je-handover-1' })),
    postPickupCashCustodyEntry: jest.fn(async () => ({ id: 'je-pickup-1' })),
    postDriverShortageRepaymentEntry: jest.fn(async () => ({ id: 'je-repay-1' })),
    getControlAccountReconciliation: jest.fn(async () => ({
        checks: [
            { code: '1100', name: 'Accounts Receivable', isBalanced: true },
            { code: '1020', name: 'Driver Cash Custody', isBalanced: true },
            { code: '2100', name: 'Merchant COD Payable', isBalanced: true },
            { code: '2015', name: 'Accrued Carrier AP', isBalanced: true }
        ]
    }))
}));
jest.mock('../src/services/financeLedger.service', () => ({
    createLedgerEntry: jest.fn(async () => ({ id: 'ledger-1' }))
}));
jest.mock('../src/services/financeInvoice.service', () => ({
    listBillableShipments: jest.fn(),
    createConsolidatedInvoice: jest.fn(),
    createInvoiceFromPeriod: jest.fn(),
    payInvoice: jest.fn(),
    voidInvoice: jest.fn()
}));

const driverVaultService = require('../src/services/driverVault.service');
const generalLedgerService = require('../src/services/generalLedger.service');
const financeLedgerService = require('../src/services/financeLedger.service');
const financeInvoiceService = require('../src/services/financeInvoice.service');
const fleetService = require('../src/services/fleet.service');
const shipmentOpsController = require('../src/controllers/shipment-ops.controller');
const financeController = require('../src/controllers/finance.controller');

describe('Driver COD Vault, Handover Batches & Phase 2 API Wiring', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockPrisma.$transaction.mockImplementation((fn) => fn(mockTx));
    });

    describe('driverVaultService', () => {
        it('records DEBIT and CREDIT vault entries with accurate KWD runningBalance', async () => {
            mockTx.driverVaultEntry.findFirst
                .mockResolvedValueOnce({ runningBalance: '100.000' })
                .mockResolvedValueOnce({ runningBalance: '125.500' });
            mockTx.driverVaultEntry.create.mockImplementation(async ({ data }) => ({
                id: `dve-${Date.now()}`,
                ...data
            }));

            const debitEntry = await driverVaultService.recordVaultEntry({
                driverId: 'driver-1',
                entryType: 'DEBIT',
                sourceType: 'DELIVERY_COD_CASH',
                amount: 25.5,
                shipmentId: 'ship-1'
            });
            expect(debitEntry.runningBalance).toBe('125.500');
            expect(debitEntry.amount).toBe('25.500');

            const creditEntry = await driverVaultService.recordVaultEntry({
                driverId: 'driver-1',
                entryType: 'CREDIT',
                sourceType: 'HANDOVER_VERIFIED',
                amount: 100
            });
            expect(creditEntry.runningBalance).toBe('25.500');
        });

        it('computes per-driver summary including 500 KWD ceiling, pending bags, KNET slips, and 1160 shortage', async () => {
            mockPrisma.user.findUnique.mockResolvedValue({
                id: 'driver-1',
                name: 'Ali Courier',
                phone: '99990000',
                email: 'ali@example.com'
            });
            mockPrisma.driverVaultEntry.findFirst.mockResolvedValue({
                runningBalance: '510.000',
                createdAt: new Date('2026-12-01T10:00:00Z')
            });
            mockPrisma.codHandoverBatch.findMany.mockResolvedValue([
                { id: 'b-1', declaredCashAmount: '200.000', knetSlipTotal: '45.000', knetSlipCount: 2 }
            ]);
            mockPrisma.journalEntryLine.findMany.mockResolvedValue([
                { baseDebit: '15.000', baseCredit: '0.000' },
                { baseDebit: '0.000', baseCredit: '5.000' }
            ]);
            mockPrisma.shipment.findMany.mockResolvedValue([]);
            mockPrisma.driverVaultEntry.findMany.mockResolvedValue([]);

            const summary = await driverVaultService.getDriverVaultSummary({ driverId: 'driver-1' });
            expect(summary.physicalCashInCustody).toBe(510);
            expect(summary.isLimitExceeded).toBe(true);
            expect(summary.remainingCeilingKwd).toBe(0);
            expect(summary.pendingBagTotal).toBe(200);
            expect(summary.knetSlipTotal).toBe(45);
            expect(summary.knetSlipCount).toBe(2);
            expect(summary.shortageBalance1160).toBe(10);
        });

        it('verifyHandoverBatch handles cash shortage by posting HANDOVER_VERIFIED + SHORTAGE_TRANSFERRED and marking shipments REMITTED', async () => {
            mockTx.codHandoverBatch.findUnique.mockResolvedValue({
                id: 'batch-1',
                batchNumber: 'BAG-20261202-0001',
                driverId: 'driver-1',
                deliveryRunId: 'run-1',
                status: 'PENDING_CASHIER',
                expectedCashAmount: '125.000',
                shipmentIds: ['s-1', 's-2'],
                driver: { id: 'driver-1', name: 'Ali Courier' }
            });
            mockTx.driverVaultEntry.findFirst
                .mockResolvedValueOnce({ runningBalance: '125.000' })
                .mockResolvedValueOnce({ runningBalance: '5.000' });
            mockTx.driverVaultEntry.create.mockImplementation(async ({ data }) => ({
                id: `dve-${data.sourceType}`,
                ...data
            }));
            mockTx.codHandoverBatch.update.mockImplementation(async ({ data }) => ({
                id: 'batch-1',
                batchNumber: 'BAG-20261202-0001',
                ...data
            }));

            const result = await driverVaultService.verifyHandoverBatch({
                batchId: 'batch-1',
                verifiedCashAmount: 120,
                verifiedById: 'cashier-1'
            });

            expect(generalLedgerService.postDriverVaultHandoverEntry).toHaveBeenCalledWith(
                expect.objectContaining({
                    batchId: 'batch-1',
                    resolutionType: 'DRIVER_RECEIVABLE_1160'
                }),
                mockTx
            );
            expect(result.vaultEntries).toHaveLength(2);
            expect(result.vaultEntries[0].sourceType).toBe('HANDOVER_VERIFIED');
            expect(result.vaultEntries[1].sourceType).toBe('SHORTAGE_TRANSFERRED');
            expect(result.vaultEntries[1].runningBalance).toBe('0.000');
            expect(mockTx.shipment.updateMany).toHaveBeenCalledWith({
                where: { id: { in: ['s-1', 's-2'] } },
                data: { codStatus: 'REMITTED' }
            });
        });

        it('verifyHandoverBatch supports PARTIAL_FLOAT_RETAINED without marking shipments REMITTED', async () => {
            mockTx.codHandoverBatch.findUnique.mockResolvedValue({
                id: 'batch-2',
                batchNumber: 'BAG-20261202-0002',
                driverId: 'driver-1',
                deliveryRunId: null,
                status: 'PENDING_CASHIER',
                expectedCashAmount: '340.000',
                shipmentIds: ['s-1'],
                driver: { id: 'driver-1', name: 'Ali Courier' }
            });
            mockTx.driverVaultEntry.findFirst.mockResolvedValueOnce({ runningBalance: '340.000' });
            mockTx.driverVaultEntry.create.mockImplementation(async ({ data }) => ({ id: 'dve-1', ...data }));
            mockTx.codHandoverBatch.update.mockImplementation(async ({ data }) => ({ id: 'batch-2', ...data }));

            const result = await driverVaultService.verifyHandoverBatch({
                batchId: 'batch-2',
                verifiedCashAmount: 300,
                resolutionType: 'PARTIAL_FLOAT_RETAINED',
                verifiedById: 'cashier-1'
            });

            expect(result.vaultEntries).toHaveLength(1);
            expect(result.vaultEntries[0].runningBalance).toBe('40.000');
            expect(mockTx.shipment.updateMany).not.toHaveBeenCalled();
        });
    });

    describe('fleetService integration with driverVaultService', () => {
        it('completeDeliveryStop records DELIVERY_COD_CASH for physical CASH and skips vault for KNET', async () => {
            mockTx.shipment.findFirst.mockResolvedValue({
                id: 'ship-cash-1',
                trackingNumber: 'TRK-CASH-1',
                status: 'out_for_delivery',
                codAmount: 45,
                codCurrency: 'KWD',
                currency: 'KWD',
                assignedDriverId: 'driver-1',
                organizationId: 'org-1'
            });
            mockTx.shipment.update.mockImplementation(async ({ data }) => ({
                id: 'ship-cash-1',
                trackingNumber: 'TRK-CASH-1',
                assignedDriverId: 'driver-1',
                organizationId: 'org-1',
                codCurrency: 'KWD',
                currency: 'KWD',
                ...data
            }));
            mockTx.driverVaultEntry.findFirst.mockResolvedValue({ runningBalance: '0.000' });
            mockTx.driverVaultEntry.create.mockImplementation(async ({ data }) => ({ id: 'dve-cash', ...data }));

            await fleetService.completeDeliveryStop({
                shipmentId: 'ship-cash-1',
                driverId: 'driver-1',
                callerRole: 'driver',
                collectedCodAmount: 45,
                paymentMethod: 'CASH'
            });

            expect(mockTx.driverVaultEntry.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        driverId: 'driver-1',
                        entryType: 'DEBIT',
                        sourceType: 'DELIVERY_COD_CASH',
                        amount: '45.000'
                    })
                })
            );

            jest.clearAllMocks();
            mockPrisma.$transaction.mockImplementation((fn) => fn(mockTx));
            mockTx.shipment.findFirst.mockResolvedValue({
                id: 'ship-knet-1',
                trackingNumber: 'TRK-KNET-1',
                status: 'out_for_delivery',
                codAmount: 60,
                codCurrency: 'KWD',
                currency: 'KWD',
                assignedDriverId: 'driver-1',
                organizationId: 'org-1'
            });
            mockTx.shipment.update.mockImplementation(async ({ data }) => ({
                id: 'ship-knet-1',
                trackingNumber: 'TRK-KNET-1',
                assignedDriverId: 'driver-1',
                organizationId: 'org-1',
                codCurrency: 'KWD',
                currency: 'KWD',
                ...data
            }));

            await fleetService.completeDeliveryStop({
                shipmentId: 'ship-knet-1',
                driverId: 'driver-1',
                callerRole: 'driver',
                collectedCodAmount: 60,
                paymentMethod: 'KNET'
            });

            expect(mockTx.driverVaultEntry.create).not.toHaveBeenCalled();
            expect(financeLedgerService.createLedgerEntry).toHaveBeenCalledTimes(1);
        });

        it('settleDeliveryRunCod delegates to CodHandoverBatch + verifyHandoverBatch with 1160 shortage', async () => {
            const run = {
                id: 'run-1',
                runNumber: 'RUN-001',
                driverId: 'driver-1',
                totalCodCollected: 125,
                codSettled: false,
                driver: { id: 'driver-1', name: 'Ali Courier', organizationId: 'org-platform' },
                shipments: [
                    { id: 's-1', trackingNumber: 'AWB-1', status: 'delivered', codAmount: 125, codStatus: 'COLLECTED', organizationId: 'org-m1', currency: 'KWD' }
                ]
            };
            mockPrisma.deliveryRun.findUnique.mockResolvedValue(run);
            mockTx.shipment.findMany.mockResolvedValue([
                { id: 's-1', codAmount: 125, codStatus: 'COLLECTED', trackingNumber: 'AWB-1' }
            ]);
            mockTx.codHandoverBatch.create.mockResolvedValue({
                id: 'batch-run-1',
                batchNumber: 'BAG-RUN-1',
                driverId: 'driver-1',
                deliveryRunId: 'run-1',
                status: 'PENDING_CASHIER',
                expectedCashAmount: '125.000',
                declaredCashAmount: '120.000',
                shipmentIds: ['s-1']
            });
            mockTx.codHandoverBatch.findUnique.mockResolvedValue({
                id: 'batch-run-1',
                batchNumber: 'BAG-RUN-1',
                driverId: 'driver-1',
                deliveryRunId: 'run-1',
                status: 'PENDING_CASHIER',
                expectedCashAmount: '125.000',
                shipmentIds: ['s-1'],
                driver: { id: 'driver-1', name: 'Ali Courier' }
            });
            mockTx.driverVaultEntry.findFirst
                .mockResolvedValueOnce({ runningBalance: '125.000' })
                .mockResolvedValueOnce({ runningBalance: '5.000' });
            mockTx.driverVaultEntry.create.mockImplementation(async ({ data }) => ({ id: 'dve-1', ...data }));
            mockTx.codHandoverBatch.update.mockImplementation(async ({ data }) => ({ id: 'batch-run-1', ...data }));
            mockTx.deliveryRun.update.mockResolvedValue({ ...run, codSettled: true });

            const updated = await fleetService.settleDeliveryRunCod({
                runId: 'run-1',
                cashierUser: { id: 'cashier-1' },
                countedAmount: 120,
                notes: '5 KWD short'
            });

            expect(updated.codSettled).toBe(true);
            expect(generalLedgerService.postDriverVaultHandoverEntry).toHaveBeenCalledWith(
                expect.objectContaining({ resolutionType: 'DRIVER_RECEIVABLE_1160' }),
                mockTx
            );
            expect(financeLedgerService.createLedgerEntry).toHaveBeenCalledTimes(1);
        });
    });

    describe('shipmentOpsController pickup cash custody', () => {
        it('records PICKUP_FREIGHT_CASH and posts GL 1020 -> 1100 when driver collects CASH at pickup', async () => {
            mockPrisma.shipment.findUnique.mockResolvedValue({
                id: 'ship-pkp-1',
                trackingNumber: 'TRK-PKP-1',
                status: 'ready_for_pickup',
                organizationId: 'org-1',
                currency: 'KWD',
                price: 15,
                totalPaid: 0,
                assignedDriverId: 'driver-1'
            });
            mockPrisma.shipment.update.mockImplementation(async ({ data }) => ({
                id: 'ship-pkp-1',
                trackingNumber: 'TRK-PKP-1',
                status: 'picked_up',
                ...data
            }));
            mockTx.driverVaultEntry.findFirst.mockResolvedValue(null);
            mockTx.driverVaultEntry.create.mockImplementation(async ({ data }) => ({ id: 'dve-pkp', ...data }));

            const req = {
                params: {},
                user: { id: 'driver-1', role: 'driver', name: 'Ali' },
                body: {
                    trackingNumber: 'TRK-PKP-1',
                    collectedFreightAmount: 15,
                    paymentMethod: 'CASH'
                }
            };
            const res = createMockRes();

            await shipmentOpsController.driverPickupScan(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            expect(generalLedgerService.postPickupCashCustodyEntry).toHaveBeenCalledWith(
                expect.objectContaining({
                    shipmentId: 'ship-pkp-1',
                    amount: 15,
                    driverId: 'driver-1'
                }),
                mockTx
            );
            expect(mockTx.driverVaultEntry.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        driverId: 'driver-1',
                        entryType: 'DEBIT',
                        sourceType: 'PICKUP_FREIGHT_CASH',
                        amount: '15.000',
                        journalEntryId: 'je-pickup-1'
                    })
                })
            );
        });
    });

    describe('financeController endpoints', () => {
        it('wires listBillableShipments, createOrganizationInvoice (shipmentIds), payInvoice, voidInvoice, and getControlAccountReconciliation', async () => {
            financeInvoiceService.listBillableShipments.mockResolvedValue([{ id: 's-1', trackingNumber: 'TRK-1' }]);
            const res1 = createMockRes();
            await financeController.listBillableShipments(
                { params: { orgId: 'org-1' }, query: {}, user: { id: 'acc-1', role: 'accounting' } },
                res1
            );
            expect(res1.status).toHaveBeenCalledWith(200);
            expect(res1.json).toHaveBeenCalledWith({ success: true, data: [{ id: 's-1', trackingNumber: 'TRK-1' }] });

            financeInvoiceService.createConsolidatedInvoice.mockResolvedValue({ id: 'inv-1', total: 45 });
            const res2 = createMockRes();
            await financeController.createOrganizationInvoice(
                { params: { orgId: 'org-1' }, body: { shipmentIds: ['s-1', 's-2'] }, user: { id: 'acc-1', role: 'accounting' } },
                res2
            );
            expect(financeInvoiceService.createConsolidatedInvoice).toHaveBeenCalled();
            expect(res2.status).toHaveBeenCalledWith(201);

            mockPrisma.invoice.findUnique.mockResolvedValue({ id: 'inv-1', organizationId: 'org-1' });
            financeInvoiceService.payInvoice.mockResolvedValue({ invoice: { id: 'inv-1', status: 'partially_paid' } });
            const res3 = createMockRes();
            await financeController.payInvoice(
                { params: { invoiceId: 'inv-1' }, body: { amount: 25, method: 'BANK_TRANSFER' }, user: { id: 'acc-1', role: 'accounting' } },
                res3
            );
            expect(financeInvoiceService.payInvoice).toHaveBeenCalledWith(expect.objectContaining({ invoiceId: 'inv-1', amount: 25 }));
            expect(res3.status).toHaveBeenCalledWith(200);

            financeInvoiceService.voidInvoice.mockResolvedValue({ id: 'inv-1', status: 'void' });
            const res4 = createMockRes();
            await financeController.voidInvoice(
                { params: { invoiceId: 'inv-1' }, body: { reason: 'Duplicate' }, user: { id: 'acc-1', role: 'accounting' } },
                res4
            );
            expect(financeInvoiceService.voidInvoice).toHaveBeenCalledWith({ invoiceId: 'inv-1', reason: 'Duplicate', voidedBy: 'acc-1' });
            expect(res4.status).toHaveBeenCalledWith(200);

            const res5 = createMockRes();
            await financeController.getControlAccountReconciliation({ query: {}, user: { id: 'acc-1', role: 'accounting' } }, res5);
            expect(generalLedgerService.getControlAccountReconciliation).toHaveBeenCalled();
            expect(res5.status).toHaveBeenCalledWith(200);
        });
    });
});
