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

    describe('PATCH /api/public/shipments/:trackingNumber/location (pin-drop 500 regression & validation)', () => {
        async function issueVerifiedOtpToken(trackingNumber = 'DGR-2RVN36ZRHRG0') {
            const sendRes = await request(app)
                .post(`/api/public/shipments/${trackingNumber}/location/send-otp`)
                .send({ phone: '+96599115678' });
            expect(sendRes.status).toBe(200);

            const verifyRes = await request(app)
                .post(`/api/public/shipments/${trackingNumber}/location/verify-otp`)
                .send({ otp: sendRes.body.devOtp });
            expect(verifyRes.status).toBe(200);
            return verifyRes.body.otpToken;
        }

        test('persists full OTP pin-drop payload without invalid Prisma fields like allowPublicLocationUpdate', async () => {
            const shipment = makeShipment({ currentLocation: null });
            prisma.shipment.findUnique.mockResolvedValue(shipment);
            prisma.shipment.update.mockResolvedValueOnce({ ...shipment });
            prisma.shipmentAuditLog.create.mockResolvedValueOnce({});

            const otpToken = await issueVerifiedOtpToken();

            const patchRes = await request(app)
                .patch('/api/public/shipments/DGR-2RVN36ZRHRG0/location')
                .set('X-Forwarded-For', '203.0.113.42')
                .send({
                    otpToken,
                    coordinates: [48.0758, 29.3375],
                    formattedAddress: 'Block 4, Street 2, Building 12, Salmiya, Kuwait',
                    address: 'Block 4, Street 2, Building 12, Salmiya, Kuwait',
                    streetLines: ['Block 4, Street 2', 'Building 12'],
                    city: 'Salmiya',
                    state: 'Hawalli',
                    postalCode: '22004',
                    country: 'Kuwait',
                    countryCode: 'KW',
                    buildingName: 'Al Dana Tower',
                    unitNumber: 'Apt 8',
                    floor: '3',
                    landmark: 'Near Marina Mall',
                    deliveryNotes: 'Call upon arrival at gate B'
                });

            expect(patchRes.status).toBe(200);
            expect(patchRes.body).toMatchObject({
                success: true,
                trackingNumber: 'DGR-2RVN36ZRHRG0'
            });

            expect(prisma.shipment.update).toHaveBeenCalledTimes(1);
            const updateArg = prisma.shipment.update.mock.calls[0][0];
            expect(updateArg.where).toEqual({ id: shipment.id });
            expect(Object.keys(updateArg.data).sort()).toEqual(['destination', 'history']);
            expect(updateArg.data).not.toHaveProperty('allowPublicLocationUpdate');

            expect(updateArg.data.destination).toMatchObject({
                formattedAddress: 'Block 4, Street 2, Building 12, Salmiya, Kuwait',
                latitude: 29.3375,
                longitude: 48.0758,
                coordinates: [48.0758, 29.3375],
                streetLines: ['Block 4, Street 2', 'Building 12'],
                city: 'Salmiya',
                state: 'Hawalli',
                postalCode: '22004',
                country: 'Kuwait',
                countryCode: 'KW',
                buildingName: 'Al Dana Tower',
                unitNumber: 'Apt 8',
                floor: '3',
                landmark: 'Near Marina Mall',
                deliveryNotes: 'Call upon arrival at gate B'
            });
            expect(typeof updateArg.data.destination.locationConfirmedAt).toBe('string');

            const addedEvent = updateArg.data.history[updateArg.data.history.length - 1];
            expect(addedEvent).toMatchObject({
                event: 'LOCATION_PINNED_BY_RECEIVER',
                location: 'Block 4, Street 2, Building 12, Salmiya, Kuwait',
                coordinates: [48.0758, 29.3375],
                latitude: 29.3375,
                longitude: 48.0758
            });
            expect(typeof addedEvent.timestamp).toBe('string');

            expect(prisma.shipmentAuditLog.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    shipmentId: shipment.id,
                    trackingNumber: 'DGR-2RVN36ZRHRG0',
                    actorType: 'RECEIVER_OTP',
                    action: 'LOCATION_PINNED'
                })
            }));
        });

        test('normalizes inverted Kuwait [lat, lng] coordinates and supports latitude/longitude or lat/lng', async () => {
            const shipment = makeShipment({ destination: null });
            prisma.shipment.findUnique.mockResolvedValue(shipment);
            prisma.shipment.update.mockResolvedValue({ ...shipment });
            prisma.shipmentAuditLog.create.mockResolvedValue({});

            // Need send-otp to find phone, so supply destination with phone for send-otp, then null destination for patch
            prisma.shipment.findUnique
                .mockResolvedValueOnce(makeShipment()) // send-otp
                .mockResolvedValueOnce(makeShipment({ destination: null })); // patch

            const otpToken = await issueVerifiedOtpToken();
            const swappedRes = await request(app)
                .patch('/api/public/shipments/DGR-2RVN36ZRHRG0/location')
                .send({
                    otpToken,
                    coordinates: [29.3759, 47.9774],
                    notes: 'Ring bell twice'
                });

            expect(swappedRes.status).toBe(200);
            const firstUpdate = prisma.shipment.update.mock.calls[0][0].data;
            expect(firstUpdate.destination.latitude).toBe(29.3759);
            expect(firstUpdate.destination.longitude).toBe(47.9774);
            expect(firstUpdate.destination.coordinates).toEqual([47.9774, 29.3759]);
            expect(firstUpdate.destination.deliveryNotes).toBe('Ring bell twice');

            // Verify explicit lat/lng payload
            publicController.__resetLocationOtpStores();
            prisma.shipment.findUnique.mockResolvedValue(makeShipment());
            const otpToken2 = await issueVerifiedOtpToken();
            const latLngRes = await request(app)
                .patch('/api/public/shipments/DGR-2RVN36ZRHRG0/location')
                .send({
                    otpToken: otpToken2,
                    lat: 29.3117,
                    lng: 47.4818,
                    address: 'Kuwait City'
                });
            expect(latLngRes.status).toBe(200);
            const secondUpdate = prisma.shipment.update.mock.calls[1][0].data;
            expect(secondUpdate.destination.latitude).toBe(29.3117);
            expect(secondUpdate.destination.longitude).toBe(47.4818);
        });

        test.each([
            [{}, 'missing coordinates'],
            [{ coordinates: [] }, 'empty coordinates array'],
            [{ coordinates: ['abc', 'def'] }, 'non-numeric coordinates'],
            [{ coordinates: [null, null] }, 'null coordinates'],
            [{ latitude: 95, longitude: 47.9774 }, 'latitude > 90'],
            [{ latitude: -95, longitude: 47.9774 }, 'latitude < -90'],
            [{ latitude: 29.3759, longitude: 185 }, 'longitude > 180'],
            [{ latitude: 29.3759, longitude: -185 }, 'longitude < -180']
        ])('returns 400 for invalid pin payload (%s)', async (badCoords) => {
            prisma.shipment.findUnique.mockResolvedValue(makeShipment());
            const otpToken = await issueVerifiedOtpToken();

            const res = await request(app)
                .patch('/api/public/shipments/DGR-2RVN36ZRHRG0/location')
                .send({ otpToken, ...badCoords });

            expect(res.status).toBe(400);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toBeTruthy();
            expect(prisma.shipment.update).not.toHaveBeenCalled();
        });

        test('returns 403 when otpToken is missing, mismatched, or expired', async () => {
            prisma.shipment.findUnique.mockResolvedValue(makeShipment());
            const otpToken = await issueVerifiedOtpToken();

            const missingRes = await request(app)
                .patch('/api/public/shipments/DGR-2RVN36ZRHRG0/location')
                .send({ coordinates: [47.9774, 29.3759] });
            expect(missingRes.status).toBe(403);

            const wrongRes = await request(app)
                .patch('/api/public/shipments/DGR-2RVN36ZRHRG0/location')
                .send({ otpToken: 'TOKEN_WRONG', coordinates: [47.9774, 29.3759] });
            expect(wrongRes.status).toBe(403);

            // Simulate expired verified token (> 15 min after verify-otp)
            const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60 * 1000);
            const expiredRes = await request(app)
                .patch('/api/public/shipments/DGR-2RVN36ZRHRG0/location')
                .send({ otpToken, coordinates: [47.9774, 29.3759] });
            nowSpy.mockRestore();

            expect(expiredRes.status).toBe(403);
            expect(prisma.shipment.update).not.toHaveBeenCalled();
        });

        test('still returns 200 when non-critical audit log creation fails', async () => {
            const shipment = makeShipment();
            prisma.shipment.findUnique.mockResolvedValue(shipment);
            prisma.shipment.update.mockResolvedValueOnce({ ...shipment });
            prisma.shipmentAuditLog.create.mockRejectedValueOnce(new Error('Audit DB unavailable'));

            const otpToken = await issueVerifiedOtpToken();
            const res = await request(app)
                .patch('/api/public/shipments/DGR-2RVN36ZRHRG0/location')
                .send({
                    otpToken,
                    coordinates: [47.9774, 29.3759],
                    formattedAddress: 'Salmiya Block 4',
                    deliveryNotes: 'Leave with security'
                });

            expect(res.status).toBe(200);
            expect(res.body.success).toBe(true);
            expect(prisma.shipment.update).toHaveBeenCalledTimes(1);
        });
    });

    describe('POST/PATCH /api/public/shipments/location (single-use token flow)', () => {
        test('confirms full pin-drop payload via X-Location-Token without invalid fields or audit crash', async () => {
            const shipment = makeShipment({
                locationToken: 'loc-tok-abc123',
                locationTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
            });
            prisma.shipment.findFirst.mockResolvedValueOnce(shipment);
            prisma.shipment.update.mockResolvedValueOnce({ ...shipment });
            prisma.shipmentAuditLog.create.mockRejectedValueOnce(new Error('Audit write failed'));

            const res = await request(app)
                .post('/api/public/shipments/location')
                .set('X-Location-Token', 'loc-tok-abc123')
                .send({
                    coordinates: [48.0758, 29.3375],
                    latitude: 29.3375,
                    longitude: 48.0758,
                    formattedAddress: 'Salmiya Block 10, St 5',
                    address: 'Salmiya Block 10, St 5',
                    streetLines: ['Block 10, St 5', ''],
                    city: 'Salmiya',
                    state: 'Hawalli',
                    postalCode: '22010',
                    country: 'Kuwait',
                    countryCode: 'KW',
                    buildingName: 'Sea View Bldg',
                    unitNumber: '4B',
                    floor: '2',
                    landmark: 'Opposite Co-op',
                    deliveryNotes: 'Call before delivery',
                    notes: 'Call before delivery'
                });

            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({
                success: true,
                trackingNumber: 'DGR-2RVN36ZRHRG0'
            });

            const updateArg = prisma.shipment.update.mock.calls[0][0];
            expect(updateArg.data).not.toHaveProperty('allowPublicLocationUpdate');
            expect(updateArg.data.destination).toMatchObject({
                formattedAddress: 'Salmiya Block 10, St 5',
                latitude: 29.3375,
                longitude: 48.0758,
                coordinates: [48.0758, 29.3375],
                buildingName: 'Sea View Bldg',
                unitNumber: '4B',
                floor: '2',
                landmark: 'Opposite Co-op',
                deliveryNotes: 'Call before delivery'
            });
            expect(typeof updateArg.data.destination.locationConfirmedAt).toBe('string');
            expect(typeof updateArg.data.destination.locationTokenUsedAt).toBe('string');
        });

        test('returns 400 (never 500) when token-mode request has no body', async () => {
            const shipment = makeShipment({
                locationToken: 'loc-tok-empty',
                locationTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
            });
            prisma.shipment.findFirst.mockResolvedValueOnce(shipment);

            const res = await request(app)
                .post('/api/public/shipments/location')
                .set('X-Location-Token', 'loc-tok-empty');

            expect(res.status).toBe(400);
            expect(res.body.success).toBe(false);
            expect(res.body.error).toMatch(/coordinates/i);
            expect(prisma.shipment.update).not.toHaveBeenCalled();
        });
    });
});
