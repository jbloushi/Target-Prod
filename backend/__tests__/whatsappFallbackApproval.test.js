jest.mock('../src/config/database', () => ({
    prisma: {
        whatsAppFallbackApproval: {
            create: jest.fn(),
            findMany: jest.fn(),
            findUnique: jest.fn(),
            count: jest.fn(),
            update: jest.fn()
        },
        whatsAppDispatchAttempt: {
            update: jest.fn()
        }
    }
}));

const { prisma } = require('../src/config/database');
const fallbackApprovalService = require('../src/services/whatsappFallbackApproval.service');

describe('WhatsApp Fallback Approval Workflow', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('createPendingFallback stores redacted previousAttemptEvidence and masks phones', async () => {
        prisma.whatsAppFallbackApproval.create.mockImplementation(async ({ data }) => ({
            id: 'fb-1',
            ...data,
            createdAt: new Date(),
            updatedAt: new Date()
        }));

        const created = await fallbackApprovalService.createPendingFallback({
            notificationLogId: 'log-1',
            previousAttemptId: 'att-1',
            previousAttemptEvidence: {
                error: 'Meta 131031 account locked',
                otp: '482910',
                apiKey: 'super-secret-api-key',
                authorization: 'Bearer secret-jwt-token'
            },
            requestedProvider: 'meta',
            requestedSenderId: 'phone-id-999',
            requestedSenderPhone: '+96596749435',
            requestedInboxId: '2',
            requestReason: 'Primary Chatwoot inbox failed',
            requestedById: 'user-1',
            requestedByName: 'Ops Staff'
        });

        expect(created.status).toBe('PENDING');
        expect(created.requestedProvider).toBe('META');
        expect(created.requestedSenderPhoneMasked).toBe('****9435');
        const serialized = JSON.stringify(created.previousAttemptEvidence);
        expect(serialized).not.toContain('482910');
        expect(serialized).not.toContain('super-secret-api-key');
        expect(serialized).not.toContain('secret-jwt-token');
        expect(serialized).toContain('Meta 131031 account locked');
    });

    test('approveFallback requires decisionReason, chosenProvider, and chosenSenderId', async () => {
        prisma.whatsAppFallbackApproval.findUnique.mockResolvedValue({
            id: 'fb-2',
            notificationLogId: 'log-2',
            status: 'PENDING'
        });

        await expect(fallbackApprovalService.approveFallback({
            approvalId: 'fb-2',
            actorId: 'admin-1',
            actorName: 'Admin',
            chosenProvider: 'META',
            chosenSenderId: 'sender-2',
            decisionReason: '   '
        })).rejects.toMatchObject({ statusCode: 400, code: 'DECISION_REASON_REQUIRED' });

        await expect(fallbackApprovalService.approveFallback({
            approvalId: 'fb-2',
            actorId: 'admin-1',
            actorName: 'Admin',
            chosenProvider: '',
            chosenSenderId: 'sender-2',
            decisionReason: 'Approved by ops lead'
        })).rejects.toMatchObject({ statusCode: 400, code: 'CHOSEN_PROVIDER_REQUIRED' });

        await expect(fallbackApprovalService.approveFallback({
            approvalId: 'fb-2',
            actorId: 'admin-1',
            actorName: 'Admin',
            chosenProvider: 'META',
            chosenSenderId: '',
            decisionReason: 'Approved by ops lead'
        })).rejects.toMatchObject({ statusCode: 400, code: 'CHOSEN_SENDER_REQUIRED' });

        prisma.whatsAppFallbackApproval.update.mockImplementation(async ({ data }) => ({
            id: 'fb-2',
            notificationLogId: 'log-2',
            requestedProvider: 'META',
            ...data,
            createdAt: new Date(),
            updatedAt: new Date()
        }));

        const approved = await fallbackApprovalService.approveFallback({
            approvalId: 'fb-2',
            actorId: 'admin-1',
            actorName: 'Admin User',
            chosenProvider: 'meta',
            chosenSenderId: 'sender-2',
            chosenSenderPhone: '+96596749435',
            chosenInboxId: '2',
            decisionReason: 'Verified alternate Meta sender health'
        });

        expect(approved.status).toBe('APPROVED');
        expect(approved.chosenProvider).toBe('META');
        expect(approved.chosenSenderId).toBe('sender-2');
        expect(approved.approvedById).toBe('admin-1');
        expect(approved.decisionReason).toBe('Verified alternate Meta sender health');
    });

    test('rejectFallback requires decisionReason and rejects non-PENDING tasks', async () => {
        prisma.whatsAppFallbackApproval.findUnique.mockResolvedValue({
            id: 'fb-3',
            notificationLogId: 'log-3',
            status: 'PENDING'
        });

        await expect(fallbackApprovalService.rejectFallback({
            approvalId: 'fb-3',
            actorId: 'admin-1',
            decisionReason: ''
        })).rejects.toMatchObject({ statusCode: 400, code: 'DECISION_REASON_REQUIRED' });

        prisma.whatsAppFallbackApproval.update.mockImplementation(async ({ data }) => ({
            id: 'fb-3',
            notificationLogId: 'log-3',
            requestedProvider: 'EVOLUTION',
            ...data,
            createdAt: new Date(),
            updatedAt: new Date()
        }));

        const rejected = await fallbackApprovalService.rejectFallback({
            approvalId: 'fb-3',
            actorId: 'admin-1',
            actorName: 'Admin User',
            decisionReason: 'Do not fail over to Evolution for this template'
        });

        expect(rejected.status).toBe('REJECTED');
        expect(rejected.decisionReason).toBe('Do not fail over to Evolution for this template');

        prisma.whatsAppFallbackApproval.findUnique.mockResolvedValue({
            id: 'fb-3',
            notificationLogId: 'log-3',
            status: 'REJECTED'
        });

        await expect(fallbackApprovalService.approveFallback({
            approvalId: 'fb-3',
            actorId: 'admin-1',
            chosenProvider: 'META',
            chosenSenderId: 'sender-2',
            decisionReason: 'Late approval'
        })).rejects.toMatchObject({ statusCode: 409, code: 'INVALID_APPROVAL_STATE' });
    });

    test('markFallbackExecuted transitions APPROVED -> EXECUTED and links dispatch attempt', async () => {
        prisma.whatsAppFallbackApproval.findUnique.mockResolvedValueOnce({
            id: 'fb-4',
            notificationLogId: 'log-4',
            status: 'PENDING'
        });

        await expect(fallbackApprovalService.markFallbackExecuted({
            approvalId: 'fb-4',
            attemptId: 'att-4'
        })).rejects.toMatchObject({ statusCode: 409, code: 'INVALID_APPROVAL_STATE' });

        prisma.whatsAppFallbackApproval.findUnique.mockResolvedValueOnce({
            id: 'fb-4',
            notificationLogId: 'log-4',
            status: 'APPROVED'
        });
        prisma.whatsAppFallbackApproval.update.mockImplementation(async ({ data }) => ({
            id: 'fb-4',
            notificationLogId: 'log-4',
            requestedProvider: 'META',
            chosenProvider: 'META',
            chosenSenderId: 'sender-2',
            ...data,
            createdAt: new Date(),
            updatedAt: new Date()
        }));
        prisma.whatsAppDispatchAttempt.update.mockResolvedValue({ id: 'att-4', fallbackApprovalId: 'fb-4' });

        const executed = await fallbackApprovalService.markFallbackExecuted({
            approvalId: 'fb-4',
            attemptId: 'att-4'
        });

        expect(executed.status).toBe('EXECUTED');
        expect(executed.executedAt).toBeInstanceOf(Date);
        expect(prisma.whatsAppDispatchAttempt.update).toHaveBeenCalledWith({
            where: { id: 'att-4' },
            data: { fallbackApprovalId: 'fb-4' }
        });
    });
});
