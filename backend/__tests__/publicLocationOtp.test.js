const express = require('express');
const request = require('supertest');

jest.mock('../src/config/database', () => ({
    connectDB: jest.fn(),
    closeDB: jest.fn(),
    prisma: {
        shipment: {
            findUnique: jest.fn(),
            findFirst: jest.fn(),
            update: jest.fn()
        },
        shipmentAuditLog: {
            create: jest.fn()
        }
    }
}));

jest.mock('../src/services/queue/trackingCache', () => ({
    isTrackingSyncDue: jest.fn(() => false),
    markTrackingSynced: jest.fn(),
    triggerBackgroundTrackingSync: jest.fn()
}));

const { prisma } = require('../src/config/database');
const whatsappService = require('../src/services/whatsappIntegration.service');
const shipmentPublicRoutes = require('../src/routes/shipment-public.routes');
const publicController = require('../src/controllers/shipment-public.controller');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/public/shipments', shipmentPublicRoutes);
    return app;
}

function makeShipment(overrides = {}) {
    return {
        id: 'ship-loc-1',
        trackingNumber: 'DGR-2RVN36ZRHRG0',
        status: 'out_for_delivery',
        carrierCode: 'DGR',
        serviceCode: 'DOMESTIC',
        shipmentType: 'package',
        origin: { city: 'Kuwait City', countryCode: 'KW', formattedAddress: 'Kuwait City' },
        destination: {
            city: 'Salmiya',
            countryCode: 'KW',
            formattedAddress: 'Salmiya, Kuwait',
            contactPerson: 'Ali Receiver',
            phone: '+965 9911 5678'
        },
        parcels: [{ weight: 1.5 }],
        history: [
            {
                source: 'carrier',
                status: 'out_for_delivery',
                description: 'Out for delivery',
                timestamp: '2026-12-10T10:00:00.000Z'
            }
        ],
        allowPublicLocationUpdate: false,
        allowPublicInfoUpdate: false,
        createdAt: '2026-12-10T08:00:00.000Z',
        ...overrides
    };
}

describe('Public Location Pre-OTP Phone Verification Gate', () => {
    let app;
    let sendAuthOtpSpy;

    beforeAll(() => {
        app = createTestApp();
    });

    beforeEach(() => {
        jest.clearAllMocks();
        publicController.__resetLocationOtpStores();
        sendAuthOtpSpy = jest.spyOn(whatsappService, 'sendAuthOtp').mockResolvedValue({
            allowed: true,
            status: 'SENT'
        });
    });

    afterEach(() => {
        if (sendAuthOtpSpy) sendAuthOtpSpy.mockRestore();
    });

    describe('GET /api/public/shipments/:trackingNumber (masked phone hint)', () => {
        test('exposes receiverPhoneMasked and receiverPhoneLast4 without leaking full phone number', async () => {
            prisma.shipment.findUnique.mockResolvedValueOnce(makeShipment());

            const res = await request(app).get('/api/public/shipments/DGR-2RVN36ZRHRG0');

            expect(res.status).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.data).toMatchObject({
                trackingNumber: 'DGR-2RVN36ZRHRG0',
                receiverPhoneMasked: '****5678',
                receiverPhoneLast4: '5678',
                hasReceiverPhone: true,
                receiverCountryDialCode: '+965'
            });

            const serialized = JSON.stringify(res.body);
            expect(serialized).not.toContain('99115678');
            expect(serialized).not.toContain('9911 5678');
            expect(serialized).not.toContain('+965 9911 5678');
        });

        test('falls back to documents.receiverPhone or customerPhone and resolves country dial code', async () => {
            prisma.shipment.findUnique.mockResolvedValueOnce(makeShipment({
                destination: { city: 'Riyadh', countryCode: 'SA', formattedAddress: 'Riyadh' },
                documents: { receiverPhone: '+966 50 123 9012' }
            }));

            const res = await request(app).get('/api/public/shipments/DGR-2RVN36ZRHRG0');

            expect(res.status).toBe(200);
            expect(res.body.data).toMatchObject({
                receiverPhoneMasked: '****9012',
                receiverPhoneLast4: '9012',
                hasReceiverPhone: true,
                receiverCountryDialCode: '+966'
            });
            expect(JSON.stringify(res.body)).not.toContain('50 123 9012');
        });

        test('returns null masked fields and hasReceiverPhone=false when phone is missing or under 4 digits', async () => {
            prisma.shipment.findUnique.mockResolvedValueOnce(makeShipment({
                destination: { city: 'Salmiya', countryCode: 'KW' },
                customerPhone: null
            }));

            const missingRes = await request(app).get('/api/public/shipments/DGR-2RVN36ZRHRG0');
            expect(missingRes.status).toBe(200);
            expect(missingRes.body.data).toMatchObject({
                receiverPhoneMasked: null,
                receiverPhoneLast4: null,
                hasReceiverPhone: false,
                receiverCountryDialCode: '+965'
            });

            prisma.shipment.findUnique.mockResolvedValueOnce(makeShipment({
                destination: { city: 'Salmiya', countryCode: 'KW', phone: '123' }
            }));

            const shortRes = await request(app).get('/api/public/shipments/DGR-2RVN36ZRHRG0');
            expect(shortRes.status).toBe(200);
            expect(shortRes.body.data).toMatchObject({
                receiverPhoneMasked: null,
                receiverPhoneLast4: null,
                hasReceiverPhone: false
            });
        });

        test('masks stored Arabic-Indic receiver phone digits cleanly', async () => {
            prisma.shipment.findUnique.mockResolvedValueOnce(makeShipment({
                destination: { city: 'Salmiya', countryCode: 'KW', phone: '+٩٦٥ ٩٩١١ ٥٦٧٨' }
            }));

            const res = await request(app).get('/api/public/shipments/DGR-2RVN36ZRHRG0');
            expect(res.status).toBe(200);
            expect(res.body.data).toMatchObject({
                receiverPhoneMasked: '****5678',
                receiverPhoneLast4: '5678',
                hasReceiverPhone: true
            });
        });
    });

    describe('phonesMatch helper', () => {
        test.each([
            ['+96599115678', '+965 9911 5678', '965'],
            ['0096599115678', '+965 9911 5678', '965'],
            ['00965 9911-5678', '+965 9911 5678', '965'],
            ['96599115678', '+965 9911 5678', '965'],
            ['99115678', '+965 9911 5678', '965'],
            ['9911 5678', '+965 9911 5678', '965'],
            ['099115678', '+965 9911 5678', '965'],
            ['(965) 9911.5678', '+965 9911 5678', '965'],
            ['\u200E+965 9911-5678\u200F', '+96599115678', '965'],
            ['٩٩١١٥٦٧٨', '+965 9911 5678', '965'],
            ['+٩٦٥ ٩٩١١ ٥٦٧٨', '+965 9911 5678', '965'],
            ['۰۰۹۶۵۹۹۱۱۵۶۷۸', '+965 9911 5678', '965'],
            ['+965 9911 5678', '99115678', '965'],
            ['0501234567', '+966 50 123 4567', '965'],
            ['+966 50 123 4567', '+966 050 123 4567', '965'],
            ['01012345678', '+20 10 1234 5678', '20']
        ])('matches equivalent phone format %s against %s (dial %s)', (input, stored, dial) => {
            expect(publicController.phonesMatch(input, stored, dial)).toBe(true);
        });

        test.each([
            ['5678', '+965 9911 5678', '965'],
            ['55115678', '+965 9911 5678', '965'],
            ['+965 5511 5678', '+965 9911 5678', '965'],
            ['+966 9911 5678', '+965 9911 5678', '965'],
            ['+44 7911 123456', '+33 7911 123456', '965'],
            ['abc99115678', '+965 9911 5678', '965'],
            ['', '+965 9911 5678', '965']
        ])('rejects non-matching phone %s against %s (dial %s)', (input, stored, dial) => {
            expect(publicController.phonesMatch(input, stored, dial)).toBe(false);
        });
    });

    describe('POST /api/public/shipments/:trackingNumber/location/send-otp', () => {
        test('returns 404 when shipment is not found and does not send OTP', async () => {
            prisma.shipment.findUnique.mockResolvedValueOnce(null);

            const res = await request(app)
                .post('/api/public/shipments/MISSING-123/location/send-otp')
                .send({ phone: '+96599115678' });

            expect(res.status).toBe(404);
            expect(res.body).toMatchObject({ success: false, code: 'SHIPMENT_NOT_FOUND' });
            expect(sendAuthOtpSpy).not.toHaveBeenCalled();
        });

        test('returns 400 RECEIVER_PHONE_MISSING when shipment has no receiver phone and does not send OTP', async () => {
            prisma.shipment.findUnique.mockResolvedValueOnce(makeShipment({
                destination: { city: 'Salmiya', countryCode: 'KW' },
                customerPhone: null
            }));

            const res = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp')
                .send({ phone: '+96599115678' });

            expect(res.status).toBe(400);
            expect(res.body).toMatchObject({ success: false, code: 'RECEIVER_PHONE_MISSING' });
            expect(sendAuthOtpSpy).not.toHaveBeenCalled();
        });

        test('returns 400 PHONE_REQUIRED when phone is missing or blank and does not send OTP', async () => {
            prisma.shipment.findUnique.mockResolvedValue(makeShipment());

            const emptyRes = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp')
                .send({});
            expect(emptyRes.status).toBe(400);
            expect(emptyRes.body).toMatchObject({ success: false, code: 'PHONE_REQUIRED' });

            const blankRes = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp')
                .send({ phone: '   ' });
            expect(blankRes.status).toBe(400);
            expect(blankRes.body).toMatchObject({ success: false, code: 'PHONE_REQUIRED' });
            expect(sendAuthOtpSpy).not.toHaveBeenCalled();
        });

        test('returns 403 PHONE_MISMATCH when submitted phone does not match and never calls sendAuthOtp', async () => {
            prisma.shipment.findUnique.mockResolvedValue(makeShipment());

            const mismatchRes = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp')
                .send({ phone: '+965 5511 5678' });

            expect(mismatchRes.status).toBe(403);
            expect(mismatchRes.body).toMatchObject({
                success: false,
                code: 'PHONE_MISMATCH'
            });
            expect(sendAuthOtpSpy).not.toHaveBeenCalled();

            // Verify no OTP was stored
            const verifyRes = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/verify-otp')
                .send({ otp: '123456' });
            expect(verifyRes.status).toBe(400);
        });

        test('rate-limits after 5 failed phone attempts with 429 TOO_MANY_PHONE_ATTEMPTS', async () => {
            prisma.shipment.findUnique.mockResolvedValue(makeShipment());

            for (let i = 0; i < 5; i += 1) {
                const res = await request(app)
                    .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp')
                    .send({ phone: '+965 5511 5678' });
                expect(res.status).toBe(403);
                expect(res.body.code).toBe('PHONE_MISMATCH');
            }

            // 6th attempt blocked even with the correct phone
            const blockedRes = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp')
                .send({ phone: '+96599115678' });

            expect(blockedRes.status).toBe(429);
            expect(blockedRes.body).toMatchObject({
                success: false,
                code: 'TOO_MANY_PHONE_ATTEMPTS'
            });
            expect(sendAuthOtpSpy).not.toHaveBeenCalled();
        });

        test.each([
            '+96599115678',
            '00965 9911-5678',
            '96599115678',
            '9911 5678',
            '٩٩١١٥٦٧٨'
        ])('sends OTP via WhatsApp when matching phone format %s is provided', async (submittedPhone) => {
            prisma.shipment.findUnique.mockResolvedValueOnce(makeShipment());

            const res = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp')
                .send({ phone: submittedPhone });

            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({
                success: true,
                maskedPhone: '****5678',
                message: 'OTP sent via WhatsApp to registered receiver phone (****5678)'
            });
            expect(res.body.devOtp).toMatch(/^\d{6}$/);
            expect(JSON.stringify(res.body)).not.toContain('99115678');

            expect(sendAuthOtpSpy).toHaveBeenCalledTimes(1);
            expect(sendAuthOtpSpy).toHaveBeenCalledWith(expect.objectContaining({
                phone: '+965 9911 5678',
                phoneCountryCode: '965',
                eventType: 'receiver_location_otp',
                trackingNumber: 'DGR-2RVN36ZRHRG0'
            }));
        });

        test('enforces 30-second resend cooldown on unverified OTP requests', async () => {
            prisma.shipment.findUnique.mockResolvedValue(makeShipment());

            const first = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp')
                .send({ phone: '99115678' });
            expect(first.status).toBe(200);
            expect(sendAuthOtpSpy).toHaveBeenCalledTimes(1);

            const second = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp')
                .send({ phone: '99115678' });
            expect(second.status).toBe(429);
            expect(second.body).toMatchObject({
                success: false,
                code: 'OTP_COOLDOWN'
            });
            expect(sendAuthOtpSpy).toHaveBeenCalledTimes(1);
        });

        test('completes full send-otp -> verify-otp -> PATCH location flow after phone verification', async () => {
            const shipment = makeShipment();
            prisma.shipment.findUnique.mockResolvedValue(shipment);
            prisma.shipment.update.mockResolvedValueOnce({ ...shipment });
            prisma.shipmentAuditLog.create.mockResolvedValueOnce({});

            const sendRes = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/send-otp')
                .send({ phone: '00965-9911-5678' });
            expect(sendRes.status).toBe(200);
            const otp = sendRes.body.devOtp;

            const verifyRes = await request(app)
                .post('/api/public/shipments/DGR-2RVN36ZRHRG0/location/verify-otp')
                .send({ otp });
            expect(verifyRes.status).toBe(200);
            expect(verifyRes.body.otpToken).toBeTruthy();

            const patchRes = await request(app)
                .patch('/api/public/shipments/DGR-2RVN36ZRHRG0/location')
                .send({
                    otpToken: verifyRes.body.otpToken,
                    coordinates: [48.0758, 29.3375],
                    address: 'Salmiya Block 4'
                });
            expect(patchRes.status).toBe(200);
            expect(patchRes.body.success).toBe(true);
            expect(prisma.shipment.update).toHaveBeenCalledTimes(1);
        });
    });
});
