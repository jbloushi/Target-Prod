jest.mock('../src/config/database', () => ({
    prisma: {
        whatsAppQueueLease: {
            create: jest.fn(),
            updateMany: jest.fn(),
            deleteMany: jest.fn()
        },
        shipmentNotificationLog: {
            updateMany: jest.fn(),
            findMany: jest.fn(),
            findFirst: jest.fn(),
            findUnique: jest.fn(),
            update: jest.fn(),
            create: jest.fn()
        },
        whatsAppDispatchAttempt: {
            findFirst: jest.fn(),
            findUnique: jest.fn(),
            create: jest.fn(),
            update: jest.fn()
        },
        whatsAppOperationalAlert: {
            upsert: jest.fn(),
            create: jest.fn()
        },
        whatsAppPolicyDecision: {
            create: jest.fn()
        },
        shipment: {
            findFirst: jest.fn()
        }
    }
}));

jest.mock('../src/services/whatsAppConfig.service', () => ({
    isQuietHours: jest.fn(),
    getConfig: jest.fn(),
    normalizeRecipientRole: jest.fn(role => String(role || 'sender').toLowerCase()),
    isQuietHoursKuwait: jest.fn(),
    getNextQuietHoursEndKuwait: jest.fn()
}));

jest.mock('../src/services/whatsappPolicyEngine.service', () => ({
    evaluatePolicy: jest.fn()
}));

jest.mock('../src/services/chatwootNotificationService', () => ({
    getNotificationTargets: jest.fn(),
    sendShipmentNotification: jest.fn()
}));

jest.mock('../src/services/whatsappIntegration.service', () => ({
    sendNotification: jest.fn()
}));

jest.mock('../src/utils/logger', () => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
}));

const { prisma } = require('../src/config/database');
const whatsAppConfigService = require('../src/services/whatsAppConfig.service');
const whatsappPolicyEngine = require('../src/services/whatsappPolicyEngine.service');
const chatwootNotificationService = require('../src/services/chatwootNotificationService');
const whatsappDispatch = require('../src/services/whatsappDispatch.service');
const drainer = require('../src/services/whatsappQueueDrainer.service');

describe('WhatsApp Dispatch, Leases, Quiet Hours & Reconciliation', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        drainer.isDraining = false;
        whatsAppConfigService.isQuietHours.mockResolvedValue(false);
        prisma.whatsAppQueueLease.create.mockResolvedValue({ lockKey: 'whatsapp_queue_drainer' });
        prisma.whatsAppQueueLease.updateMany.mockResolvedValue({ count: 0 });
        prisma.whatsAppQueueLease.deleteMany.mockResolvedValue({ count: 1 });
        prisma.shipmentNotificationLog.updateMany.mockResolvedValue({ count: 1 });
        prisma.shipmentNotificationLog.findMany.mockResolvedValue([]);
        prisma.shipmentNotificationLog.findFirst.mockResolvedValue(null);
        prisma.shipmentNotificationLog.findUnique.mockResolvedValue(null);
        prisma.shipmentNotificationLog.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }));
        prisma.whatsAppDispatchAttempt.findFirst.mockResolvedValue(null);
        prisma.whatsAppDispatchAttempt.findUnique.mockResolvedValue(null);
        prisma.whatsAppDispatchAttempt.create.mockImplementation(async ({ data }) => ({ id: 'att-1', ...data }));
        prisma.whatsAppDispatchAttempt.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }));
        prisma.whatsAppOperationalAlert.upsert.mockImplementation(async ({ create }) => ({ id: 'alert-1', ...create }));
        prisma.whatsAppOperationalAlert.create.mockImplementation(async ({ data }) => ({ id: 'alert-1', ...data }));
        chatwootNotificationService.getNotificationTargets.mockReturnValue([{ role: 'sender', phone: '+96590000000' }]);
        chatwootNotificationService.sendShipmentNotification.mockResolvedValue({ results: [{ status: 'submitted' }] });
    });

    describe('1. Atomic queue lease & row claim concurrency protection', () => {
        test('acquireQueueLease allows first worker and blocks second concurrent worker while lease is active', async () => {
            prisma.whatsAppQueueLease.create
                .mockResolvedValueOnce({ lockKey: 'whatsapp_queue_drainer', ownerId: 'worker-1' })
                .mockRejectedValueOnce(Object.assign(new Error('Unique constraint'), { code: 'P2002' }));
            prisma.whatsAppQueueLease.updateMany.mockResolvedValueOnce({ count: 0 });

            const first = await whatsappDispatch.acquireQueueLease({
                lockKey: 'whatsapp_queue_drainer',
                ownerId: 'worker-1',
                ttlMs: 60000
            });
            const second = await whatsappDispatch.acquireQueueLease({
                lockKey: 'whatsapp_queue_drainer',
                ownerId: 'worker-2',
                ttlMs: 60000
            });

            expect(first.acquired).toBe(true);
            expect(second.acquired).toBe(false);
        });

        test('claimNotificationRowLease prevents concurrent workers from double-sending the same queued row', async () => {
            const shipment = { id: 'ship-1', trackingNumber: 'TRK-CONC-1' };
            const queuedRow = {
                id: 'log-conc-1',
                shipmentId: shipment.id,
                trackingNumber: shipment.trackingNumber,
                eventType: 'shipment_created',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2'
            };

            prisma.shipment.findFirst.mockResolvedValue(shipment);
            prisma.shipmentNotificationLog.findMany.mockResolvedValue([queuedRow]);
            whatsappPolicyEngine.evaluatePolicy.mockResolvedValue({
                allowed: true,
                outcome: 'ALLOW',
                notificationKey: 'ship:ship-1:shipment_created:sender'
            });

            // Simulate worker 2 failing to claim row lease (updateMany count === 0)
            prisma.shipmentNotificationLog.updateMany
                .mockResolvedValueOnce({ count: 0 }) // step 1 consignee cleanup
                .mockResolvedValueOnce({ count: 0 }); // claimNotificationRowLease returns 0

            await drainer.drainQueue({ ownerId: 'worker-2' });
            expect(chatwootNotificationService.sendShipmentNotification).not.toHaveBeenCalled();

            // Simulate worker 1 claiming row lease (updateMany count === 1)
            prisma.shipmentNotificationLog.updateMany
                .mockResolvedValueOnce({ count: 0 }) // step 1 consignee cleanup
                .mockResolvedValueOnce({ count: 1 }) // claimNotificationRowLease returns 1
                .mockResolvedValueOnce({ count: 1 }); // releaseNotificationRowLease

            await drainer.drainQueue({ ownerId: 'worker-1' });
            expect(chatwootNotificationService.sendShipmentNotification).toHaveBeenCalledTimes(1);
        });
    });

    describe('2. Live policy re-evaluation & Kuwait quiet hours (10 PM–8 AM)', () => {
        test('marks queued row SKIPPED without sentAt when later settings disable the rule', async () => {
            const shipment = { id: 'ship-2', trackingNumber: 'TRK-POL-1' };
            prisma.shipment.findFirst.mockResolvedValue(shipment);
            prisma.shipmentNotificationLog.findMany.mockResolvedValue([{
                id: 'log-pol-1',
                shipmentId: shipment.id,
                trackingNumber: shipment.trackingNumber,
                eventType: 'delivered',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2'
            }]);

            whatsappPolicyEngine.evaluatePolicy.mockResolvedValue({
                allowed: false,
                outcome: 'BLOCK_DISABLED',
                reasonCode: 'EVENT_RULE_DISABLED'
            });

            await drainer.drainQueue();

            expect(whatsappPolicyEngine.evaluatePolicy).toHaveBeenCalledWith(expect.objectContaining({
                eventType: 'delivered',
                recipientRole: 'sender',
                existingLogId: 'log-pol-1',
                force: false
            }));
            expect(prisma.shipmentNotificationLog.update).toHaveBeenCalledWith({
                where: { id: 'log-pol-1' },
                data: { status: 'SKIPPED', errorMessage: 'EVENT_RULE_DISABLED' }
            });
            const updateArg = prisma.shipmentNotificationLog.update.mock.calls[0][0];
            expect(updateArg.data.sentAt).toBeUndefined();
            expect(chatwootNotificationService.sendShipmentNotification).not.toHaveBeenCalled();
        });

        test('defers queued row during 10 PM–8 AM Kuwait quiet hours with queuedDueAt and never sets sentAt', async () => {
            const shipment = { id: 'ship-3', trackingNumber: 'TRK-QH-1' };
            const nextMorning = new Date('2026-12-09T05:00:00.000Z'); // 08:00 Asia/Kuwait
            prisma.shipment.findFirst.mockResolvedValue(shipment);
            prisma.shipmentNotificationLog.findMany.mockResolvedValue([{
                id: 'log-qh-1',
                shipmentId: shipment.id,
                trackingNumber: shipment.trackingNumber,
                eventType: 'shipment_created',
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2'
            }]);

            whatsappPolicyEngine.evaluatePolicy.mockResolvedValue({
                allowed: false,
                outcome: 'DEFER_QUIET_HOURS',
                reasonCode: 'QUIET_HOURS_SUPPRESSED',
                queuedDueAt: nextMorning
            });

            await drainer.drainQueue();

            expect(prisma.shipmentNotificationLog.update).toHaveBeenCalledWith({
                where: { id: 'log-qh-1' },
                data: {
                    status: 'QUEUED',
                    queuedDueAt: nextMorning,
                    errorMessage: 'QUIET_HOURS_SUPPRESSED'
                }
            });
            const updateArg = prisma.shipmentNotificationLog.update.mock.calls[0][0];
            expect(updateArg.data.sentAt).toBeUndefined();
            expect(chatwootNotificationService.sendShipmentNotification).not.toHaveBeenCalled();
        });
    });

    describe('3. Ambiguous timeout reconciliation before retry', () => {
        test('reconcileAmbiguousTimeout halts retry when providerLookupFn confirms accepted', async () => {
            prisma.whatsAppDispatchAttempt.findUnique.mockResolvedValue({
                id: 'att-amb-1',
                notificationLogId: 'log-amb-1',
                provider: 'CHATWOOT',
                status: 'AMBIGUOUS_TIMEOUT'
            });
            prisma.shipmentNotificationLog.findUnique.mockResolvedValue({
                id: 'log-amb-1',
                shipmentId: 'ship-amb-1',
                trackingNumber: 'TRK-AMB-1',
                provider: 'CHATWOOT'
            });

            const result = await whatsappDispatch.reconcileAmbiguousTimeout({
                notificationLogId: 'log-amb-1',
                attemptId: 'att-amb-1',
                provider: 'CHATWOOT',
                providerLookupFn: async () => ({
                    status: 'ACCEPTED',
                    accepted: true,
                    chatwootMessageId: 'cw-msg-777'
                })
            });

            expect(result.status).toBe('RECONCILED_ACCEPTED');
            expect(result.canRetry).toBe(false);
            expect(result.needsOperatorReview).toBe(false);
            expect(prisma.shipmentNotificationLog.update).toHaveBeenCalledWith({
                where: { id: 'log-amb-1' },
                data: expect.objectContaining({
                    status: 'ACCEPTED',
                    chatwootMessageId: 'cw-msg-777',
                    needsOperatorReview: false
                })
            });
        });

        test('reconcileAmbiguousTimeout sets UNRESOLVED_REVIEW, needsOperatorReview=true, and raises alert when inconclusive', async () => {
            prisma.whatsAppDispatchAttempt.findUnique.mockResolvedValue({
                id: 'att-amb-2',
                notificationLogId: 'log-amb-2',
                provider: 'CHATWOOT',
                status: 'AMBIGUOUS_TIMEOUT'
            });
            prisma.shipmentNotificationLog.findUnique.mockResolvedValue({
                id: 'log-amb-2',
                shipmentId: 'ship-amb-2',
                trackingNumber: 'TRK-AMB-2',
                provider: 'CHATWOOT'
            });

            const result = await whatsappDispatch.reconcileAmbiguousTimeout({
                notificationLogId: 'log-amb-2',
                attemptId: 'att-amb-2',
                provider: 'CHATWOOT',
                errorMessage: 'ETIMEDOUT waiting for Chatwoot response',
                providerLookupFn: async () => ({ status: 'UNKNOWN' })
            });

            expect(result.status).toBe('UNRESOLVED_REVIEW');
            expect(result.canRetry).toBe(false);
            expect(result.needsOperatorReview).toBe(true);
            expect(prisma.shipmentNotificationLog.update).toHaveBeenCalledWith({
                where: { id: 'log-amb-2' },
                data: expect.objectContaining({
                    needsOperatorReview: true
                })
            });
            expect(prisma.whatsAppOperationalAlert.upsert).toHaveBeenCalledWith(expect.objectContaining({
                create: expect.objectContaining({
                    alertType: 'AMBIGUOUS_TIMEOUT',
                    severity: 'HIGH',
                    status: 'OPEN',
                    notificationLogId: 'log-amb-2'
                })
            }));
        });
    });

    describe('4. Sender mismatch & suspected duplicate alerts + sentAt invariant', () => {
        test('completeDispatchAttempt flags senderMismatch and creates UNEXPECTED_SENDER alert on mismatch', async () => {
            prisma.whatsAppDispatchAttempt.findUnique.mockResolvedValue({
                id: 'att-mm-1',
                notificationLogId: 'log-mm-1',
                intendedInboxId: '2',
                intendedSenderPhone: '****9435'
            });
            prisma.shipmentNotificationLog.findUnique.mockResolvedValue({
                id: 'log-mm-1',
                shipmentId: 'ship-mm-1',
                trackingNumber: 'TRK-MM-1',
                intendedInboxId: '2',
                intendedSenderPhone: '****9435',
                notificationKey: 'ship:ship-mm-1:shipment_created:sender'
            });

            const res = await whatsappDispatch.completeDispatchAttempt({
                attemptId: 'att-mm-1',
                notificationLogId: 'log-mm-1',
                status: 'SUBMITTED',
                confirmedSender: {
                    inboxId: '1',
                    senderPhone: '+96569656563'
                },
                chatwootMessageId: 'cw-123'
            });

            expect(res.senderMismatch).toBe(true);
            expect(prisma.shipmentNotificationLog.update).toHaveBeenCalledWith({
                where: { id: 'log-mm-1' },
                data: expect.objectContaining({
                    senderMismatch: true,
                    confirmedInboxId: '1',
                    chatwootMessageId: 'cw-123'
                })
            });
            expect(prisma.whatsAppOperationalAlert.upsert).toHaveBeenCalledWith(expect.objectContaining({
                create: expect.objectContaining({
                    alertType: 'UNEXPECTED_SENDER',
                    severity: 'CRITICAL'
                })
            }));
        });

        test('completeDispatchAttempt creates SUSPECTED_DUPLICATE alert when another accepted send exists for notificationKey', async () => {
            prisma.shipmentNotificationLog.findUnique.mockResolvedValue({
                id: 'log-dup-2',
                shipmentId: 'ship-dup-1',
                trackingNumber: 'TRK-DUP-1',
                notificationKey: 'ship:ship-dup-1:shipment_created:sender'
            });
            prisma.shipmentNotificationLog.update.mockResolvedValueOnce({
                id: 'log-dup-2',
                shipmentId: 'ship-dup-1',
                trackingNumber: 'TRK-DUP-1',
                notificationKey: 'ship:ship-dup-1:shipment_created:sender',
                status: 'ACCEPTED'
            });
            prisma.shipmentNotificationLog.findFirst.mockResolvedValue({
                id: 'log-dup-1',
                status: 'ACCEPTED'
            });

            const res = await whatsappDispatch.completeDispatchAttempt({
                attemptId: 'att-dup-2',
                notificationLogId: 'log-dup-2',
                status: 'ACCEPTED',
                providerMessageId: 'wamid.dup2'
            });

            expect(res.alerts.some(a => a.alertType === 'SUSPECTED_DUPLICATE')).toBe(true);
            expect(prisma.whatsAppOperationalAlert.upsert).toHaveBeenCalledWith(expect.objectContaining({
                create: expect.objectContaining({
                    alertType: 'SUSPECTED_DUPLICATE',
                    severity: 'CRITICAL',
                    notificationLogId: 'log-dup-2'
                })
            }));
        });

        test('completeDispatchAttempt never sets sentAt or acceptedAt on QUEUED, SKIPPED, or FAILED', async () => {
            for (const status of ['QUEUED', 'SKIPPED', 'FAILED']) {
                prisma.shipmentNotificationLog.update.mockClear();
                await whatsappDispatch.completeDispatchAttempt({
                    attemptId: `att-${status}`,
                    notificationLogId: `log-${status}`,
                    status,
                    errorMessage: `Test ${status}`
                });

                const updateCall = prisma.shipmentNotificationLog.update.mock.calls[0][0];
                expect(updateCall.data.sentAt).toBeUndefined();
                expect(updateCall.data.acceptedAt).toBeUndefined();
            }
        });
    });
});
