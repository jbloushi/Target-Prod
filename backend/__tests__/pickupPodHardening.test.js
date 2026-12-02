const fs = require('fs');
const path = require('path');
const { createMockRes } = require('../testUtils');

const mockTx = {
    pickupRequest: {
        findUnique: jest.fn(),
        update: jest.fn()
    },
    shipment: {
        create: jest.fn()
    }
};

const mockPrisma = {
    pickupRequest: {
        findUnique: jest.fn(),
        update: jest.fn()
    },
    shipment: {
        findUnique: jest.fn(),
        update: jest.fn()
    },
    shipmentAuditLog: {
        create: jest.fn()
    },
    $transaction: jest.fn((fn) => fn(mockTx))
};

jest.mock('../src/config/database', () => ({ prisma: mockPrisma }));
jest.mock('../src/middleware/authorize.middleware', () => ({
    canAccessShipment: jest.fn(() => true)
}));
jest.mock('../src/controllers/shipment.helpers', () => ({
    canUpdateShipmentStatus: jest.fn(() => true),
    isInternalShipment: jest.fn(() => true),
    isManualShipment: jest.fn(() => false),
    compactHistory: jest.fn((h) => h)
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
jest.mock('../src/utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
}));

const podStorageService = require('../src/services/podStorage.service');
const pickupController = require('../src/controllers/pickup.controller');
const shipmentOpsController = require('../src/controllers/shipment-ops.controller');

const ONE_PIXEL_PNG_DATA_URL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('Pickup, Driver Scan & POD Hardening', () => {
    const createdFiles = [];

    beforeEach(() => {
        jest.clearAllMocks();
    });

    afterAll(() => {
        for (const filePath of createdFiles) {
            try {
                if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
            } catch (_) {}
        }
    });

    describe('podStorage.service', () => {
        it('saves Base64 image data URL to backend/uploads/pod and returns relative /uploads/pod URL', async () => {
            const url = await podStorageService.savePodMedia('TRK-TEST-1', 'signature', ONE_PIXEL_PNG_DATA_URL);
            expect(url).toMatch(/^\/uploads\/pod\/TRK-TEST-1_signature_.*\.png$/);

            const filename = url.split('/').pop();
            const fullPath = path.join(podStorageService.POD_UPLOADS_DIR, filename);
            createdFiles.push(fullPath);
            expect(fs.existsSync(fullPath)).toBe(true);
        });

        it('falls back safely when input is already a URL', async () => {
            expect(await podStorageService.savePodMedia('TRK-TEST-1', 'photo', '/uploads/pod/existing.png')).toBe('/uploads/pod/existing.png');
            expect(await podStorageService.savePodMedia('TRK-TEST-1', 'photo', 'https://cdn.example.com/pod.jpg')).toBe('https://cdn.example.com/pod.jpg');
            expect(await podStorageService.savePodMedia('TRK-TEST-1', 'photo', null)).toBeNull();
        });
    });

    describe('pickup.controller', () => {
        it('uses an explicit allowlist in updateRequest and strips protected fields', async () => {
            mockPrisma.pickupRequest.findUnique.mockResolvedValue({
                id: 'req-1',
                organizationId: 'org-1',
                status: 'READY_FOR_PICKUP'
            });
            mockPrisma.pickupRequest.update.mockResolvedValue({ id: 'req-1', notes: 'Updated note' });

            const req = {
                params: { id: 'req-1' },
                user: { id: 'user-1', role: 'admin', organizationId: 'org-1' },
                body: {
                    notes: 'Updated note',
                    pickupLocation: { city: 'Kuwait City' },
                    userId: 'attacker-id',
                    organizationId: 'attacker-org',
                    shipmentId: 'hijack-ship'
                }
            };
            const res = createMockRes();

            await pickupController.updateRequest(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            expect(mockPrisma.pickupRequest.update).toHaveBeenCalledWith({
                where: { id: 'req-1' },
                data: {
                    pickupLocation: { city: 'Kuwait City' },
                    notes: 'Updated note'
                }
            });
        });

        it('does not overwrite destination with pickupLocation in processApproval when receiver details exist', async () => {
            const sender = { city: 'Kuwait City', contactPerson: 'Sender' };
            const receiver = { city: 'Salmiya', contactPerson: 'Receiver' };

            mockTx.pickupRequest.findUnique.mockResolvedValue({
                id: 'req-2',
                userId: 'user-1',
                organizationId: 'org-1',
                status: 'READY_FOR_PICKUP',
                pickupLocation: { ...sender, receiver },
                shipment: null
            });
            mockTx.shipment.create.mockImplementation(async ({ data }) => ({ id: 'ship-2', ...data }));
            mockTx.pickupRequest.update.mockResolvedValue({ id: 'req-2', status: 'APPROVED', shipmentId: 'ship-2' });

            const result = await pickupController.processApproval('req-2', 'staff-1');

            expect(mockTx.shipment.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    origin: sender,
                    destination: receiver
                })
            }));
            expect(result.shipment.destination).toEqual(receiver);
        });
    });

    describe('driverPickupScan / pickupShipment', () => {
        it('disallows scanning draft shipments as picked up', async () => {
            mockPrisma.shipment.findUnique.mockResolvedValue({
                id: 'ship-draft',
                trackingNumber: 'TRK-DRAFT-1',
                status: 'draft',
                assignedDriverId: 'driver-1'
            });

            const req = {
                params: { trackingNumber: 'TRK-DRAFT-1' },
                user: { id: 'driver-1', role: 'driver', name: 'Driver' },
                body: {}
            };
            const res = createMockRes();

            await shipmentOpsController.driverPickupScan(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
                success: false,
                error: expect.stringMatching(/draft/i)
            }));
        });

        it('supports batch trackingNumbers[], freight collection audit log, and driver custody timestamp', async () => {
            mockPrisma.shipment.findUnique
                .mockResolvedValueOnce({
                    id: 'ship-1',
                    trackingNumber: 'TRK-BATCH-1',
                    status: 'ready_for_pickup',
                    price: 10,
                    totalPaid: 0,
                    documents: {}
                })
                .mockResolvedValueOnce({
                    id: 'ship-2',
                    trackingNumber: 'TRK-BATCH-2',
                    status: 'draft',
                    documents: {}
                });
            mockPrisma.shipment.update.mockImplementation(async ({ where, data }) => ({
                id: where.id,
                trackingNumber: 'TRK-BATCH-1',
                status: 'picked_up',
                ...data
            }));
            mockPrisma.shipmentAuditLog.create.mockResolvedValue({ id: 'audit-1' });

            const req = {
                params: {},
                user: { id: 'driver-1', role: 'driver', name: 'Ahmed' },
                body: {
                    trackingNumbers: ['TRK-BATCH-1', 'TRK-BATCH-2'],
                    collectedFreightAmount: 10,
                    paymentMethod: 'KNET'
                }
            };
            const res = createMockRes();

            await shipmentOpsController.driverPickupScan(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            const payload = res.json.mock.calls[0][0];
            expect(payload.processedCount).toBe(1);
            expect(payload.failedCount).toBe(1);
            expect(payload.driverCustodyAt).toBeTruthy();
            expect(mockPrisma.shipmentAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    trackingNumber: 'TRK-BATCH-1',
                    action: 'FREIGHT_COLLECTED_AT_PICKUP',
                    fieldChanges: expect.objectContaining({
                        collectedFreightAmount: 10,
                        paymentMethod: 'KNET'
                    })
                })
            }));
        });
    });

    describe('confirmDeliveryWithPod & recordDeliveryException', () => {
        it('rejects delivery when shipment has deliveryOtp and provided OTP is missing or wrong', async () => {
            mockPrisma.shipment.findUnique.mockResolvedValue({
                id: 'ship-otp-1',
                trackingNumber: 'TRK-OTP-1',
                status: 'out_for_delivery',
                documents: { deliveryOtp: '4829' },
                history: []
            });

            const req = {
                params: { trackingNumber: 'TRK-OTP-1' },
                user: { id: 'driver-1', role: 'driver', name: 'Ahmed' },
                body: {
                    recipientName: 'Fatima',
                    deliveryOtp: '1111',
                    podLocation: { lat: 29.3759, lng: 47.9774 }
                }
            };
            const res = createMockRes();

            await shipmentOpsController.confirmDeliveryWithPod(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(mockPrisma.shipment.update).not.toHaveBeenCalled();
        });

        it('accepts matching 4-digit deliveryOtp and captures podLocation { lat, lng }', async () => {
            mockPrisma.shipment.findUnique.mockResolvedValue({
                id: 'ship-otp-2',
                trackingNumber: 'TRK-OTP-2',
                status: 'out_for_delivery',
                documents: { deliveryOtp: '4829' },
                history: []
            });
            mockPrisma.shipment.update.mockImplementation(async ({ data }) => ({
                id: 'ship-otp-2',
                trackingNumber: 'TRK-OTP-2',
                ...data
            }));

            const req = {
                params: { trackingNumber: 'TRK-OTP-2' },
                user: { id: 'driver-1', role: 'driver', name: 'Ahmed' },
                body: {
                    recipientName: 'Fatima',
                    deliveryOtp: '4829',
                    podLocation: { lat: 29.3759, lng: 47.9774 }
                }
            };
            const res = createMockRes();

            await shipmentOpsController.confirmDeliveryWithPod(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            expect(mockPrisma.shipment.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    status: 'delivered',
                    podLocation: { lat: 29.3759, lng: 47.9774 },
                    documents: expect.objectContaining({
                        pod: expect.objectContaining({
                            otpVerified: true,
                            podLocation: { lat: 29.3759, lng: 47.9774 }
                        })
                    })
                })
            }));
        });

        it('requires photo and notes on CUSTOMER_UNREACHABLE and WRONG_ADDRESS exceptions', async () => {
            const req = {
                params: { trackingNumber: 'TRK-EXC-1' },
                user: { id: 'driver-1', role: 'driver', name: 'Ahmed' },
                body: {
                    failureReason: 'CUSTOMER_UNREACHABLE',
                    failureNotes: 'Called 3 times',
                    podLocation: { lat: 29.37, lng: 47.98 }
                }
            };
            const res = createMockRes();

            await shipmentOpsController.recordDeliveryException(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(mockPrisma.shipment.update).not.toHaveBeenCalled();
        });

        it('records delivery exception with podLocation and saved photo URL', async () => {
            mockPrisma.shipment.findUnique.mockResolvedValue({
                id: 'ship-exc-2',
                trackingNumber: 'TRK-EXC-2',
                status: 'out_for_delivery',
                documents: {},
                history: []
            });
            mockPrisma.shipment.update.mockImplementation(async ({ data }) => ({
                id: 'ship-exc-2',
                trackingNumber: 'TRK-EXC-2',
                ...data
            }));

            const req = {
                params: { trackingNumber: 'TRK-EXC-2' },
                user: { id: 'driver-1', role: 'driver', name: 'Ahmed' },
                body: {
                    failureReason: 'WRONG_ADDRESS',
                    failureNotes: 'Building number does not exist on street',
                    photoUrl: ONE_PIXEL_PNG_DATA_URL,
                    podLocation: { lat: 29.31, lng: 47.92 }
                }
            };
            const res = createMockRes();

            await shipmentOpsController.recordDeliveryException(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            const updateArg = mockPrisma.shipment.update.mock.calls[0][0].data;
            expect(updateArg.status).toBe('exception');
            expect(updateArg.podLocation).toEqual({ lat: 29.31, lng: 47.92 });
            expect(updateArg.podPhotoUrl).toMatch(/^\/uploads\/pod\/TRK-EXC-2_exception_.*\.png$/);

            const filename = updateArg.podPhotoUrl.split('/').pop();
            createdFiles.push(path.join(podStorageService.POD_UPLOADS_DIR, filename));
        });
    });
});
