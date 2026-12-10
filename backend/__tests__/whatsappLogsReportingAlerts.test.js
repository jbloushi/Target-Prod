const express = require('express');
const request = require('supertest');

// Mutable in-memory test state
let mockCurrentUser = { id: 'admin-1', name: 'Admin User', email: 'admin@test.kw', role: 'admin' };
const mockDb = {
    logs: [],
    auditLogs: [],
    alerts: [],
    fallbackApprovals: [],
    shipments: [],
    config: {
        id: 'wa-cfg-1',
        overdueQueueThresholdMinutes: 15,
        missingReceiptThresholdMinutes: 60
    }
};

jest.mock('../src/config/database', () => ({
    prisma: {
        whatsAppConfig: {
            findFirst: jest.fn(async () => mockDb.config)
        },
        shipment: {
            findFirst: jest.fn(async ({ where } = {}) => {
                if (!where) return null;
                return mockDb.shipments.find(s =>
                    (where.id && s.id === where.id) ||
                    (where.trackingNumber && s.trackingNumber === where.trackingNumber) ||
                    (Array.isArray(where.OR) && where.OR.some(cond =>
                        (cond.id && s.id === cond.id) ||
                        (cond.trackingNumber && s.trackingNumber === cond.trackingNumber)
                    ))
                ) || null;
            })
        },
        shipmentNotificationLog: {
            count: jest.fn(async ({ where } = {}) => {
                return mockFilterRows(mockDb.logs, where).length;
            }),
            findMany: jest.fn(async ({ where, take, skip } = {}) => {
                const filtered = mockFilterRows(mockDb.logs, where);
                const start = skip || 0;
                const end = take ? start + take : undefined;
                return filtered.slice(start, end);
            }),
            findUnique: jest.fn(async ({ where } = {}) => {
                return mockDb.logs.find(l => l.id === where?.id) || null;
            }),
            findFirst: jest.fn(async ({ where } = {}) => {
                return mockFilterRows(mockDb.logs, where)[0] || null;
            }),
            update: jest.fn(async ({ where, data }) => {
                const idx = mockDb.logs.findIndex(l => l.id === where?.id);
                if (idx >= 0) {
                    mockDb.logs[idx] = { ...mockDb.logs[idx], ...data };
                    return mockDb.logs[idx];
                }
                return null;
            })
        },
        whatsAppAuditAccessLog: {
            create: jest.fn(async ({ data }) => {
                const row = { id: `audit-${mockDb.auditLogs.length + 1}`, createdAt: new Date(), ...data };
                mockDb.auditLogs.push(row);
                return row;
            })
        },
        whatsAppOperationalAlert: {
            count: jest.fn(async ({ where } = {}) => mockFilterRows(mockDb.alerts, where).length),
            findMany: jest.fn(async ({ where, take, skip } = {}) => {
                const filtered = mockFilterRows(mockDb.alerts, where);
                const start = skip || 0;
                const end = take ? start + take : undefined;
                return filtered.slice(start, end);
            }),
            findUnique: jest.fn(async ({ where } = {}) => mockDb.alerts.find(a => a.id === where?.id) || null),
            update: jest.fn(async ({ where, data }) => {
                const idx = mockDb.alerts.findIndex(a => a.id === where?.id);
                if (idx < 0) return null;
                mockDb.alerts[idx] = { ...mockDb.alerts[idx], ...data };
                return mockDb.alerts[idx];
            }),
            upsert: jest.fn(async ({ where, create, update }) => {
                const idx = mockDb.alerts.findIndex(a => a.dedupeKey === where?.dedupeKey);
                if (idx >= 0) {
                    mockDb.alerts[idx] = {
                        ...mockDb.alerts[idx],
                        lastSeenAt: update.lastSeenAt || new Date(),
                        occurrenceCount: (mockDb.alerts[idx].occurrenceCount || 1) + 1
                    };
                    return mockDb.alerts[idx];
                }
                const row = { id: `alert-${mockDb.alerts.length + 1}`, ...create };
                mockDb.alerts.push(row);
                return row;
            })
        },
        whatsAppFallbackApproval: {
            count: jest.fn(async ({ where } = {}) => {
                if (!where?.status) return mockDb.fallbackApprovals.length;
                return mockDb.fallbackApprovals.filter(f => f.status === where.status).length;
            }),
            findMany: jest.fn(async ({ where } = {}) => {
                if (!where?.status) return mockDb.fallbackApprovals;
                return mockDb.fallbackApprovals.filter(f => f.status === where.status);
            }),
            findUnique: jest.fn(async ({ where } = {}) => mockDb.fallbackApprovals.find(f => f.id === where?.id) || null),
            update: jest.fn(async ({ where, data }) => {
                const idx = mockDb.fallbackApprovals.findIndex(f => f.id === where?.id);
                if (idx < 0) return null;
                mockDb.fallbackApprovals[idx] = { ...mockDb.fallbackApprovals[idx], ...data };
                return mockDb.fallbackApprovals[idx];
            })
        },
        whatsAppQueueLease: {
            create: jest.fn(async () => ({})),
            deleteMany: jest.fn(async () => ({ count: 1 }))
        }
    }
}));

function mockMatchesCondition(row, where) {
    if (!where || Object.keys(where).length === 0) return true;
    if (Array.isArray(where.AND)) {
        if (!where.AND.every(clause => mockMatchesCondition(row, clause))) return false;
    }
    if (Array.isArray(where.OR)) {
        if (!where.OR.some(clause => mockMatchesCondition(row, clause))) return false;
    }
    for (const [key, val] of Object.entries(where)) {
        if (key === 'AND' || key === 'OR' || val === undefined) continue;
        const rowVal = row[key];
        if (val === null) {
            if (rowVal !== null && rowVal !== undefined) return false;
            continue;
        }
        if (typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
            if (Array.isArray(val.in)) {
                if (!val.in.includes(rowVal)) return false;
            }
            if (val.contains !== undefined) {
                if (!String(rowVal || '').includes(String(val.contains))) return false;
            }
            if (val.gte !== undefined) {
                if (!rowVal || new Date(rowVal).getTime() < new Date(val.gte).getTime()) return false;
            }
            if (val.lte !== undefined) {
                if (!rowVal || new Date(rowVal).getTime() > new Date(val.lte).getTime()) return false;
            }
            if (val.not !== undefined) {
                if (rowVal === val.not) return false;
            }
            continue;
        }
        if (rowVal !== val) return false;
    }
    return true;
}

function mockFilterRows(rows, where) {
    return (rows || []).filter(r => mockMatchesCondition(r, where));
}

jest.mock('../src/controllers/auth.controller', () => ({
    protect: (req, res, next) => {
        if (!mockCurrentUser) {
            return res.status(401).json({ success: false, error: 'Authentication required' });
        }
        req.user = mockCurrentUser;
        next();
    },
    optionalProtect: (req, _res, next) => {
        req.user = mockCurrentUser || null;
        next();
    }
}));

jest.mock('../src/services/whatsappIntegration.service', () => ({
    sendNotification: jest.fn(async () => ({ status: 'ACCEPTED', attemptId: 'att-fb-1' })),
    sendPaymentLinkNotification: jest.fn(async () => ({ status: 'ACCEPTED' })),
    getMetaTemplates: jest.fn(async () => [])
}));

jest.mock('../src/services/chatwootNotificationService', () => ({
    isShipmentConfirmationEvent: jest.fn(() => false),
    sendShipmentNotification: jest.fn(async () => ({ results: [{ status: 'submitted' }] })),
    getNotificationTargets: jest.fn(() => [])
}));

jest.mock('../src/services/whatsAppConfig.service', () => ({
    normalizeRecipientRole: jest.fn((r) => {
        const low = String(r || '').toLowerCase();
        if (['sender', 'shipper', 'merchant'].includes(low)) return 'sender';
        if (['receiver', 'customer', 'consignee'].includes(low)) return 'receiver';
        return low;
    }),
    isQuietHours: jest.fn(async () => false),
    getConfig: jest.fn(async () => ({ enabled: true })),
    getRules: jest.fn(async () => [])
}));

jest.mock('../src/utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
}));

const whatsappRoutes = require('../src/routes/whatsapp.routes');

const app = express();
app.use(express.json());
app.use('/api', whatsappRoutes);

describe('WhatsApp Logs, Reporting, Exports, Fallback Approvals & Alerts API', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockCurrentUser = { id: 'admin-1', name: 'Admin User', email: 'admin@test.kw', role: 'admin' };
        mockDb.logs = [];
        mockDb.auditLogs = [];
        mockDb.alerts = [];
        mockDb.fallbackApprovals = [];
        mockDb.shipments = [];
        mockDb.config = {
            id: 'wa-cfg-1',
            overdueQueueThresholdMinutes: 15,
            missingReceiptThresholdMinutes: 60
        };
    });

    describe('1. RBAC isolation (no org_manager / client leak)', () => {
        test.each([
            ['GET', '/api/admin/whatsapp/logs'],
            ['GET', '/api/admin/whatsapp/logs/log-1'],
            ['POST', '/api/admin/whatsapp/logs/log-1/reveal'],
            ['GET', '/api/admin/whatsapp/logs/export'],
            ['GET', '/api/admin/whatsapp/reports/summary'],
            ['GET', '/api/admin/whatsapp/fallback-approvals'],
            ['POST', '/api/admin/whatsapp/fallback-approvals/fb-1/approve'],
            ['POST', '/api/admin/whatsapp/fallback-approvals/fb-1/reject'],
            ['GET', '/api/admin/whatsapp/alerts'],
            ['POST', '/api/admin/whatsapp/alerts/al-1/acknowledge'],
            ['POST', '/api/admin/whatsapp/alerts/al-1/resolve'],
            ['POST', '/api/admin/whatsapp/alerts/sweep']
        ])('rejects org_manager with 403 on %s %s', async (method, url) => {
            mockCurrentUser = { id: 'orgm-1', name: 'Org Manager', role: 'org_manager' };
            const res = await request(app)[method.toLowerCase()](url).send({ reason: 'test', decisionReason: 'test' });
            expect(res.status).toBe(403);
        });

        test('rejects client and driver with 403 on admin logs and reports', async () => {
            mockCurrentUser = { id: 'client-1', role: 'client' };
            expect((await request(app).get('/api/admin/whatsapp/logs')).status).toBe(403);
            expect((await request(app).get('/api/admin/whatsapp/reports/summary')).status).toBe(403);

            mockCurrentUser = { id: 'driver-1', role: 'driver' };
            expect((await request(app).get('/api/admin/whatsapp/logs')).status).toBe(403);
            expect((await request(app).post('/api/admin/whatsapp/alerts/sweep')).status).toBe(403);
        });

        test('allows accounting and manager roles on admin logs, reports, exports, approvals, and alerts', async () => {
            for (const role of ['accounting', 'manager']) {
                mockCurrentUser = { id: `${role}-1`, role };
                expect((await request(app).get('/api/admin/whatsapp/logs')).status).toBe(200);
                expect((await request(app).get('/api/admin/whatsapp/reports/summary')).status).toBe(200);
                expect((await request(app).get('/api/admin/whatsapp/fallback-approvals')).status).toBe(200);
                expect((await request(app).get('/api/admin/whatsapp/alerts')).status).toBe(200);
            }
        });
    });

    describe('2. Masked-by-default logs, expandable detail & audited reveal', () => {
        test('masks recipientPhone, redacts OTPs/secrets in list & detail, keeps providerMessageId separate from chatwootMessageId', async () => {
            mockDb.logs.push({
                id: 'log-1',
                shipmentId: 'shp-1',
                trackingNumber: 'TRK-100',
                messageCategory: 'SHIPMENT_LIFECYCLE',
                eventType: 'shipment_created',
                recipientRole: 'sender',
                recipientName: 'Ali',
                recipientPhone: '+96599887766',
                provider: 'CHATWOOT',
                providerMessageId: 'wamid.HBgM123',
                chatwootMessageId: 'cw-999',
                status: 'SUBMITTED',
                receiptState: 'ACCEPTED',
                isEstimatedPreview: true,
                payloadJson: { content: 'Shipment created', apiKey: 'super-secret-key' },
                responseJson: { message_id: 'cw-999', access_token: 'EAAsecret123456' },
                policyDecisions: [{ id: 'pd-1', outcome: 'ALLOW', metadataJson: { token: 'secret' } }],
                dispatchAttempts: [{ id: 'da-1', attemptNumber: 1, intendedSenderPhone: '+96590001111', confirmedSenderPhone: '+96590001111' }],
                fallbackApprovals: [{ id: 'fb-1', status: 'PENDING', requestedSenderPhone: '+96590002222', previousAttemptEvidence: { apiKey: 'leak' } }],
                receiptEvents: [{ id: 're-1', normalizedState: 'ACCEPTED', payloadRedacted: { ok: true } }],
                createdAt: new Date('2026-12-08T10:00:00Z')
            });

            const listRes = await request(app).get('/api/admin/whatsapp/logs');
            expect(listRes.status).toBe(200);
            expect(listRes.body.logs[0].recipientPhone).toBe('****7766');
            expect(listRes.body.logs[0].providerMessageId).toBe('wamid.HBgM123');
            expect(listRes.body.logs[0].chatwootMessageId).toBe('cw-999');
            expect(listRes.body.logs[0].isEstimatedPreview).toBe(true);
            expect(listRes.body.logs[0].sentAt).toBeNull(); // never derived from createdAt

            const detailRes = await request(app).get('/api/admin/whatsapp/logs/log-1');
            expect(detailRes.status).toBe(200);
            expect(detailRes.body.log.recipientPhone).toBe('****7766');
            expect(detailRes.body.log.payloadJson.apiKey).toBe('[REDACTED]');
            expect(detailRes.body.log.responseJson.access_token).toBe('[REDACTED]');
            expect(detailRes.body.log.policyDecisions).toHaveLength(1);
            expect(detailRes.body.log.dispatchAttempts[0].intendedSenderPhone).toBe('****1111');
            expect(detailRes.body.log.fallbackApprovals[0].requestedSenderPhone).toBe('****2222');
            expect(detailRes.body.log.fallbackApprovals[0].previousAttemptEvidence.apiKey).toBe('[REDACTED]');
            expect(detailRes.body.log.receiptEvents).toHaveLength(1);
        });

        test('POST /logs/:id/reveal requires reason, writes WhatsAppAuditAccessLog, and refuses to reveal OTP payloads', async () => {
            mockDb.logs.push({
                id: 'log-ship',
                trackingNumber: 'TRK-200',
                messageCategory: 'SHIPMENT_LIFECYCLE',
                eventType: 'delivered',
                recipientPhone: '+96555443322',
                payloadJson: { content: 'Delivered', apiKey: 'secret-token' },
                responseJson: { status: 'accepted' }
            });
            mockDb.logs.push({
                id: 'log-otp',
                messageCategory: 'AUTH_OTP',
                eventType: 'auth_otp',
                templateName: 'otptargetlogin',
                recipientPhone: '+96555443322',
                payloadJson: { otp: '654321', content: '654321 is your verification code' }
            });

            // Missing reason -> 400
            const missingReasonRes = await request(app)
                .post('/api/admin/whatsapp/logs/log-ship/reveal')
                .send({ target: 'PHONE' });
            expect(missingReasonRes.status).toBe(400);

            // Valid phone reveal -> 200 + audit log
            const revealPhoneRes = await request(app)
                .post('/api/admin/whatsapp/logs/log-ship/reveal')
                .send({ target: 'PHONE', reason: 'Investigating carrier complaint #44' });
            expect(revealPhoneRes.status).toBe(200);
            expect(revealPhoneRes.body.recipientPhone).toBe('+96555443322');
            expect(mockDb.auditLogs).toHaveLength(1);
            expect(mockDb.auditLogs[0]).toMatchObject({
                action: 'REVEAL_PHONE',
                notificationLogId: 'log-ship',
                actorId: 'admin-1',
                reason: 'Investigating carrier complaint #44'
            });

            // OTP payload reveal -> 403 refusal
            const otpRevealRes = await request(app)
                .post('/api/admin/whatsapp/logs/log-otp/reveal')
                .send({ target: 'PAYLOAD', reason: 'Support check' });
            expect(otpRevealRes.status).toBe(403);
        });
    });

    describe('3. CSV export formula injection protection & audit logging', () => {
        test('escapes spreadsheet formula prefixes (=, +, -, @, tab, CR) and records EXPORT_CSV audit log', async () => {
            mockDb.logs.push(
                {
                    id: 'log-csv-1',
                    trackingNumber: '=CMD("calc")',
                    eventType: '+1SUM',
                    recipientRole: 'sender',
                    recipientPhone: '+96599112233',
                    provider: 'CHATWOOT',
                    status: 'DELIVERED',
                    receiptState: 'DELIVERED',
                    errorMessage: '@SUM(A1:A2)',
                    payloadJson: { content: '\tTAB_INJECT' },
                    createdAt: new Date('2026-12-08T10:00:00Z')
                },
                {
                    id: 'log-csv-2',
                    trackingNumber: '-1234',
                    eventType: '\rCR_INJECT',
                    recipientRole: 'sender',
                    recipientPhone: '+96599114455',
                    provider: 'CHATWOOT',
                    status: 'FAILED',
                    receiptState: 'FAILED',
                    payloadJson: { otp: '998877', content: '998877 is your verification code' },
                    createdAt: new Date('2026-12-08T11:00:00Z')
                }
            );

            const res = await request(app).get('/api/admin/whatsapp/logs/export?reason=Monthly+audit');
            expect(res.status).toBe(200);
            expect(res.headers['content-type']).toContain('text/csv');
            const csv = res.text;

            // Phones must be masked, never raw
            expect(csv).not.toContain('99112233');
            expect(csv).toContain('****2233');
            // OTPs must be redacted
            expect(csv).not.toContain('998877');
            // Formula prefixes must be neutralized with leading single quote
            expect(csv).toContain("'=CMD");
            expect(csv).toContain("'+1SUM");
            expect(csv).toContain("'@SUM(A1:A2)");
            expect(csv).toContain("'-1234");
            expect(csv).toContain("'\tTAB_INJECT");
            expect(csv).toContain("'\rCR_INJECT");

            // Audit log written
            expect(mockDb.auditLogs).toHaveLength(1);
            expect(mockDb.auditLogs[0]).toMatchObject({
                action: 'EXPORT_CSV',
                actorId: 'admin-1',
                rowCount: 2,
                reason: 'Monthly audit'
            });
        });
    });

    describe('4. Kuwait-time report summary', () => {
        test('computes deliveryRate = delivered / accepted * 100 and pendingReceiptCount with Kuwait-time boundaries', async () => {
            // 2026-12-08 00:30:00 +03:00 === 2026-12-07 21:30:00Z (inside Kuwait Dec 8, outside UTC Dec 8)
            const kuwaitEarlyDec8 = new Date('2026-12-07T21:30:00.000Z');
            const kuwaitMidDec8 = new Date('2026-12-08T10:00:00.000Z');
            const kuwaitDec7 = new Date('2026-12-07T10:00:00.000Z');

            mockDb.logs.push(
                { id: 'r1', status: 'DELIVERED', receiptState: 'DELIVERED', createdAt: kuwaitEarlyDec8 },
                { id: 'r2', status: 'READ', receiptState: 'READ', createdAt: kuwaitMidDec8 },
                { id: 'r3', status: 'SUBMITTED', receiptState: 'ACCEPTED', createdAt: kuwaitMidDec8 },
                { id: 'r4', status: 'QUEUED', receiptState: 'UNKNOWN', createdAt: kuwaitMidDec8 },
                { id: 'r5', status: 'FAILED', receiptState: 'FAILED', createdAt: kuwaitMidDec8 },
                { id: 'r6', status: 'SKIPPED', receiptState: 'UNKNOWN', createdAt: kuwaitMidDec8 },
                { id: 'r7', status: 'DELIVERED', receiptState: 'DELIVERED', needsOperatorReview: true, createdAt: kuwaitDec7 }
            );

            const res = await request(app).get('/api/admin/whatsapp/reports/summary?fromDate=2026-12-08&toDate=2026-12-08');
            expect(res.status).toBe(200);
            expect(res.body.summary).toEqual({
                total: 6,
                queued: 1,
                submitted: 3, // r1 (DELIVERED), r2 (READ), r3 (ACCEPTED)
                accepted: 3,
                delivered: 2, // r1 + r2 (r2 not double-counted)
                read: 1,
                failed: 1,
                skipped: 1,
                unresolved: 0,
                pendingReceiptCount: 1, // 3 accepted - 2 delivered
                deliveryRate: 66.67
            });
        });
    });

    describe('5. Operational alerts list, acknowledge, resolve & configurable sweep', () => {
        test('lists, acknowledges, resolves alerts and sweeps 15m overdue queue / 60m missing receipt', async () => {
            const now = new Date('2026-12-08T12:00:00.000Z');
            mockDb.logs.push(
                // Overdue queued (> 15m)
                {
                    id: 'q-overdue',
                    trackingNumber: 'TRK-Q1',
                    status: 'QUEUED',
                    queuedDueAt: new Date('2026-12-08T11:40:00.000Z'),
                    createdAt: new Date('2026-12-08T11:30:00.000Z')
                },
                // Fresh queued (5m ago -> not overdue)
                {
                    id: 'q-fresh',
                    trackingNumber: 'TRK-Q2',
                    status: 'QUEUED',
                    queuedDueAt: new Date('2026-12-08T11:55:00.000Z'),
                    createdAt: new Date('2026-12-08T11:55:00.000Z')
                },
                // Missing receipt (> 60m)
                {
                    id: 'm-missing',
                    trackingNumber: 'TRK-M1',
                    status: 'ACCEPTED',
                    receiptState: 'ACCEPTED',
                    acceptedAt: new Date('2026-12-08T10:50:00.000Z'),
                    deliveredAt: null,
                    readAt: null,
                    createdAt: new Date('2026-12-08T10:50:00.000Z')
                }
            );

            const sweepRes = await request(app)
                .post('/api/admin/whatsapp/alerts/sweep')
                .send({ now: now.toISOString() });
            expect(sweepRes.status).toBe(200);
            expect(sweepRes.body).toMatchObject({
                success: true,
                overdueQueueCount: 1,
                missingReceiptCount: 1,
                thresholds: {
                    overdueQueueThresholdMinutes: 15,
                    missingReceiptThresholdMinutes: 60
                }
            });

            const listRes = await request(app).get('/api/admin/whatsapp/alerts?status=OPEN');
            expect(listRes.status).toBe(200);
            expect(listRes.body.alerts).toHaveLength(2);

            const alertId = listRes.body.alerts[0].id;
            const ackRes = await request(app)
                .post(`/api/admin/whatsapp/alerts/${alertId}/acknowledge`)
                .send({ note: 'Investigating queue delay' });
            expect(ackRes.status).toBe(200);
            expect(ackRes.body.alert.status).toBe('ACKNOWLEDGED');

            const resolveRes = await request(app)
                .post(`/api/admin/whatsapp/alerts/${alertId}/resolve`)
                .send({ resolutionNote: 'Drained successfully' });
            expect(resolveRes.status).toBe(200);
            expect(resolveRes.body.alert.status).toBe('RESOLVED');
        });
    });
});
