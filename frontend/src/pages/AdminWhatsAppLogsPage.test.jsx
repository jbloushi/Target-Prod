import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminWhatsAppLogsPage, { formatExactMessageCopy } from './AdminWhatsAppLogsPage';
import AdminWhatsAppLogsV2Page from './v2/AdminWhatsAppLogsV2Page';

const mocks = vi.hoisted(() => ({
    getLogs: vi.fn(),
    getReportSummary: vi.fn(),
    getLogById: vi.fn(),
    revealLog: vi.fn(),
    resendLog: vi.fn(),
    exportLogsCsv: vi.fn(),
    dispatchQueued: vi.fn(),
    syncTelemetry: vi.fn(),
    listFallbackApprovals: vi.fn(),
    approveFallback: vi.fn(),
    rejectFallback: vi.fn(),
    listAlerts: vi.fn(),
    acknowledgeAlert: vi.fn(),
    resolveAlert: vi.fn(),
    sweepAlerts: vi.fn(),
    enqueueSnackbar: vi.fn()
}));

vi.mock('../services/api', () => ({
    whatsappService: {
        getLogs: mocks.getLogs,
        getReportSummary: mocks.getReportSummary,
        getLogById: mocks.getLogById,
        revealLog: mocks.revealLog,
        resendLog: mocks.resendLog,
        exportLogsCsv: mocks.exportLogsCsv,
        dispatchQueued: mocks.dispatchQueued,
        syncTelemetry: mocks.syncTelemetry,
        listFallbackApprovals: mocks.listFallbackApprovals,
        approveFallback: mocks.approveFallback,
        rejectFallback: mocks.rejectFallback,
        listAlerts: mocks.listAlerts,
        acknowledgeAlert: mocks.acknowledgeAlert,
        resolveAlert: mocks.resolveAlert,
        sweepAlerts: mocks.sweepAlerts
    }
}));

vi.mock('../context/AuthContext', () => ({
    useAuth: () => ({
        user: { id: 'admin-1', role: 'admin', name: 'Ops Admin' },
        can: () => true
    })
}));

vi.mock('../context/LanguageContext', () => ({
    useLanguage: () => ({
        lang: 'en',
        isRTL: false,
        t: (k) => k
    })
}));

vi.mock('notistack', () => ({
    useSnackbar: () => ({ enqueueSnackbar: mocks.enqueueSnackbar })
}));

vi.mock('../components/support/NativeChatDrawer', () => ({
    default: () => null
}));

const sampleSummary = {
    queued: 3,
    submitted: 10,
    accepted: 10,
    delivered: 8,
    read: 5,
    failed: 2,
    skipped: 1,
    unresolved: 1,
    pendingReceiptCount: 2,
    deliveryRate: 80
};

const sampleLog = {
    id: 'log-1',
    trackingNumber: 'TRK-1001',
    shipmentId: 'ship-1',
    messageCategory: 'SHIPMENT_LIFECYCLE',
    eventType: 'shipment_created',
    recipientRole: 'sender',
    recipientName: 'Acme Shipper',
    recipientPhone: '****1234',
    recipientPhoneMasked: '****1234',
    provider: 'CHATWOOT',
    intendedSenderId: '96596749435',
    confirmedSenderId: '96596749435',
    confirmedInboxId: '2',
    status: 'FAILED',
    receiptState: 'FAILED',
    errorMessage: 'Provider timeout',
    isEstimatedPreview: true,
    sentAt: null,
    acceptedAt: null,
    deliveredAt: null,
    readAt: null,
    failedAt: '2026-12-08T10:05:00.000Z',
    createdAt: '2026-12-08T10:00:00.000Z'
};

const sampleLogDetail = {
    ...sampleLog,
    chatwootMessageId: 'cw-msg-777',
    providerMessageId: 'wamid.HBgM965',
    policyDecisions: [
        { id: 'pd-1', decision: 'ALLOW', reasonCode: 'RULE_ENABLED', reasonDetail: 'Shipper lifecycle enabled' }
    ],
    dispatchAttempts: [
        { id: 'da-1', attemptNumber: 1, provider: 'CHATWOOT', status: 'FAILED', chatwootMessageId: 'cw-msg-777', errorMessage: 'Provider timeout' }
    ],
    fallbackApprovals: [
        { id: 'fa-1', status: 'PENDING', requestedProvider: 'META', chosenProvider: null, decisionReason: null }
    ],
    receiptEvents: [
        { id: 're-1', provider: 'META', rawStatus: 'failed', normalizedState: 'FAILED', eventTimestamp: '2026-12-08T10:05:00.000Z' }
    ]
};

describe('WhatsApp log message copy', () => {
    it('shows the recorded Inbox message instead of rebuilding it from recipient fields', () => {
        const content = 'Thank you for choosing us.\nReceiver Name: AMIRA ALOTAIBI\nReceiver Tel: 966533309338';
        const log = {
            templateName: 'shipment_confirmation_2',
            recipientRole: 'sender',
            recipientName: '55757585',
            recipientPhone: '+96555757585',
            payloadJson: {
                content,
                template_params: {
                    parameters: ['Bill #47251', '21 October 2026', 'AMIRA ALOTAIBI', '966533309338', 'https://target-kw.com/track/TRK-38290497081']
                }
            }
        };

        expect(formatExactMessageCopy(log)).toBe(content);
    });

    it('uses recorded template parameters when message content is unavailable', () => {
        const log = {
            trackingNumber: 'TRK-38290497081',
            templateName: 'shipment_confirmation_2',
            recipientName: '55757585',
            recipientPhone: '+96555757585',
            payloadJson: {
                template_params: {
                    parameters: ['Bill #47251', '21 October 2026', 'AMIRA ALOTAIBI', '966533309338', 'https://target-kw.com/track/TRK-38290497081']
                }
            }
        };

        const display = formatExactMessageCopy(log);
        expect(display).toContain('Receiver Name: AMIRA ALOTAIBI');
        expect(display).toContain('Receiver Tel: 966533309338');
        expect(display).not.toContain('55757585');
    });
});

describe('AdminWhatsAppLogsPage & V2 shared dashboard', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getLogs.mockResolvedValue({
            success: true,
            logs: [sampleLog],
            pagination: { page: 1, limit: 20, total: 1, pages: 1 }
        });
        mocks.getReportSummary.mockResolvedValue({
            success: true,
            summary: sampleSummary
        });
        mocks.getLogById.mockResolvedValue({
            success: true,
            log: sampleLogDetail
        });
        mocks.revealLog.mockResolvedValue({
            success: true,
            id: 'log-1',
            recipientPhone: '+96599991234'
        });
        mocks.resendLog.mockResolvedValue({ success: true });
        mocks.exportLogsCsv.mockResolvedValue(new Blob(['id,status\nlog-1,FAILED'], { type: 'text/csv' }));
        mocks.listFallbackApprovals.mockResolvedValue({
            success: true,
            total: 1,
            approvals: [
                {
                    id: 'fb-1',
                    notificationLogId: 'log-1',
                    trackingNumber: 'TRK-1001',
                    eventType: 'shipment_created',
                    status: 'PENDING',
                    requestedProvider: 'META',
                    requestedSenderId: '96596749435',
                    requestReason: 'Chatwoot inbox locked',
                    previousAttemptEvidence: { error: '131031 Business Account locked' }
                }
            ]
        });
        mocks.approveFallback.mockResolvedValue({ success: true });
        mocks.listAlerts.mockResolvedValue({
            success: true,
            total: 1,
            alerts: [
                {
                    id: 'al-1',
                    alertType: 'MISSING_RECEIPT',
                    severity: 'MEDIUM',
                    status: 'OPEN',
                    trackingNumber: 'TRK-1001',
                    summary: 'Accepted notification missing delivery receipt after 60m',
                    occurrenceCount: 1
                }
            ]
        });
        mocks.acknowledgeAlert.mockResolvedValue({ success: true });
        mocks.resolveAlert.mockResolvedValue({ success: true });
        mocks.sweepAlerts.mockResolvedValue({ success: true, overdueQueueCount: 1, missingReceiptCount: 2 });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('renders KPI summary header and filters logs when clicking a KPI card', async () => {
        render(
            <MemoryRouter>
                <AdminWhatsAppLogsPage />
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('kpi-card-DELIVERY_RATE')).toHaveTextContent('80%');
        });
        expect(screen.getByTestId('kpi-card-DELIVERY_RATE')).toHaveTextContent('8 / 10');
        expect(screen.getByTestId('kpi-card-DELIVERY_RATE')).toHaveTextContent('Pending receipt: 2');

        fireEvent.click(screen.getByTestId('kpi-card-FAILED'));

        await waitFor(() => {
            expect(mocks.getLogs).toHaveBeenCalledWith(expect.objectContaining({ status: 'FAILED' }));
            expect(mocks.getReportSummary).toHaveBeenCalledWith(expect.objectContaining({ status: 'FAILED' }));
        });
    });

    it('keeps logs masked by default without wa.me links and supports audited reveal', async () => {
        const { container } = render(
            <MemoryRouter>
                <AdminWhatsAppLogsPage />
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('log-phone-log-1')).toHaveTextContent('****1234');
        });

        expect(container.querySelector('a[href*="wa.me"]')).toBeNull();

        fireEvent.click(screen.getByTestId('row-reveal-log-1'));
        const modal = screen.getByTestId('reveal-log-modal');
        const reasonInput = within(modal).getByPlaceholderText(/Why do you need to view unmasked data/i);
        fireEvent.change(reasonInput, { target: { value: 'Customer support verification' } });
        fireEvent.click(within(modal).getByRole('button', { name: /Reveal/i }));

        await waitFor(() => {
            expect(mocks.revealLog).toHaveBeenCalledWith('log-1', {
                reason: 'Customer support verification',
                target: 'BOTH'
            });
            expect(screen.getByTestId('log-phone-log-1')).toHaveTextContent('+96599991234');
        });
    });

    it('expands timeline with separate IDs, Unknown missing timestamps, Estimated badge, and confirmed resend', async () => {
        render(
            <MemoryRouter>
                <AdminWhatsAppLogsPage />
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('expand-log-log-1')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByTestId('expand-log-log-1'));

        await waitFor(() => {
            expect(mocks.getLogById).toHaveBeenCalledWith('log-1');
            expect(screen.getAllByTestId('log-detail-panel-log-1').length).toBeGreaterThan(0);
        });

        const panel = screen.getAllByTestId('log-detail-panel-log-1')[0];
        expect(panel).toHaveTextContent('cw-msg-777');
        expect(panel).toHaveTextContent('wamid.HBgM965');
        expect(panel).toHaveTextContent('96596749435');
        expect(panel).toHaveTextContent('Unknown');
        expect(within(panel).getByTestId('estimated-preview-badge')).toHaveTextContent(/Estimated/i);
        expect(panel).toHaveTextContent('Policy Decisions (1)');
        expect(panel).toHaveTextContent('Dispatch Attempts (1)');
        expect(panel).toHaveTextContent('Fallback Approvals (1)');
        expect(panel).toHaveTextContent('Receipt Events (1)');

        fireEvent.click(within(panel).getByTestId('resend-btn-log-1'));
        const resendModal = screen.getByTestId('resend-log-modal');
        fireEvent.change(within(resendModal).getByPlaceholderText(/Enter reason for resending/i), {
            target: { value: 'Retry after provider recovery' }
        });
        fireEvent.click(within(resendModal).getByRole('button', { name: /Confirm Resend/i }));

        await waitFor(() => {
            expect(mocks.resendLog).toHaveBeenCalledWith('log-1', {
                operatorReason: 'Retry after provider recovery',
                confirmed: true
            });
        });
    });

    it('supports quiet-hours override in ResendLogModal and handles 202 queued resend status', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-11T20:30:00.000Z')); // 23:30 Asia/Kuwait

        mocks.resendLog.mockResolvedValueOnce({
            success: true,
            queued: true,
            dispatchStatus: 'QUEUED',
            message: 'Resend queued for Kuwait quiet hours'
        });

        render(
            <MemoryRouter>
                <AdminWhatsAppLogsPage />
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('expand-log-log-1')).toBeInTheDocument();
        });
        fireEvent.click(screen.getByTestId('expand-log-log-1'));
        await waitFor(() => {
            expect(screen.getAllByTestId('log-detail-panel-log-1').length).toBeGreaterThan(0);
        });

        const panel = screen.getAllByTestId('log-detail-panel-log-1')[0];
        fireEvent.click(within(panel).getByTestId('resend-btn-log-1'));

        const resendModal = screen.getByTestId('resend-log-modal');
        expect(within(resendModal).getByTestId('resend-quiet-hours-banner')).toBeInTheDocument();
        fireEvent.click(within(resendModal).getByTestId('resend-quiet-hours-exception-checkbox'));
        fireEvent.change(within(resendModal).getByPlaceholderText(/Enter reason for resending/i), {
            target: { value: 'Urgent midnight resend' }
        });
        fireEvent.click(within(resendModal).getByRole('button', { name: /Confirm Resend/i }));

        await waitFor(() => {
            expect(mocks.resendLog).toHaveBeenCalledWith('log-1', {
                operatorReason: 'Urgent midnight resend',
                confirmed: true,
                quietHoursExceptionRequested: true
            });
            expect(mocks.enqueueSnackbar).toHaveBeenCalledWith(
                'Resend queued for Kuwait quiet hours',
                { variant: 'info' }
            );
        });
    });

    it('renders Fallback Approvals tab and submits operator-approved fallback', async () => {
        render(
            <MemoryRouter>
                <AdminWhatsAppLogsV2Page />
            </MemoryRouter>
        );

        fireEvent.click(screen.getByTestId('tab-fallbacks'));

        await waitFor(() => {
            expect(mocks.listFallbackApprovals).toHaveBeenCalled();
            expect(screen.getByTestId('fallback-card-fb-1')).toHaveTextContent('131031 Business Account locked');
        });

        fireEvent.click(screen.getByTestId('approve-fallback-fb-1'));
        const modal = screen.getByTestId('fallback-decision-modal');
        fireEvent.change(within(modal).getByLabelText('Chosen Provider'), { target: { value: 'EVOLUTION' } });
        fireEvent.change(within(modal).getByPlaceholderText(/Explain why/i), { target: { value: 'Approved failover to Evolution' } });
        fireEvent.click(within(modal).getByRole('button', { name: /Approve & Execute/i }));

        await waitFor(() => {
            expect(mocks.approveFallback).toHaveBeenCalledWith('fb-1', expect.objectContaining({
                chosenProvider: 'EVOLUTION',
                chosenSenderId: '96596749435',
                decisionReason: 'Approved failover to Evolution'
            }));
        });
    });

    it('renders Operational Alerts tab with acknowledge, resolve, and sweep actions', async () => {
        render(
            <MemoryRouter>
                <AdminWhatsAppLogsPage />
            </MemoryRouter>
        );

        fireEvent.click(screen.getByTestId('tab-alerts'));

        await waitFor(() => {
            expect(mocks.listAlerts).toHaveBeenCalled();
            expect(screen.getByTestId('alert-card-al-1')).toHaveTextContent('MISSING_RECEIPT');
        });

        fireEvent.click(screen.getByTestId('ack-alert-al-1'));
        let modal = screen.getByTestId('alert-action-modal');
        fireEvent.change(within(modal).getByPlaceholderText(/Add an operational note/i), { target: { value: 'Investigating webhook' } });
        fireEvent.click(within(modal).getByRole('button', { name: /Confirm Acknowledge/i }));

        await waitFor(() => {
            expect(mocks.acknowledgeAlert).toHaveBeenCalledWith('al-1', { note: 'Investigating webhook' });
            expect(mocks.listAlerts).toHaveBeenCalledTimes(2);
        });

        fireEvent.click(await screen.findByTestId('resolve-alert-al-1'));
        modal = screen.getByTestId('alert-action-modal');
        fireEvent.change(within(modal).getByPlaceholderText(/Add an operational note/i), { target: { value: 'Receipt arrived' } });
        fireEvent.click(within(modal).getByRole('button', { name: /Confirm Resolve/i }));

        await waitFor(() => {
            expect(mocks.resolveAlert).toHaveBeenCalledWith('al-1', { resolutionNote: 'Receipt arrived' });
        });

        fireEvent.click(screen.getByTestId('sweep-alerts-btn'));
        await waitFor(() => {
            expect(mocks.sweepAlerts).toHaveBeenCalled();
        });
    });

    it('renders resolved invoiceNumber badge under tracking # and searches by invoice # via updated placeholder', async () => {
        mocks.getLogs.mockResolvedValueOnce({
            success: true,
            logs: [
                {
                    ...sampleLog,
                    id: 'log-inv-1',
                    trackingNumber: 'TRK-7701',
                    invoiceNumber: 'INV-PH-47251'
                }
            ],
            pagination: { page: 1, limit: 20, total: 1, pages: 1 }
        });

        render(
            <MemoryRouter>
                <AdminWhatsAppLogsV2Page />
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('log-invoice-log-inv-1')).toHaveTextContent('INV-PH-47251');
        });
        expect(screen.getByTestId('log-card-invoice-log-inv-1')).toHaveTextContent('INV-PH-47251');
        expect(screen.getByTestId('log-phone-log-inv-1')).toHaveTextContent('****1234');

        const searchInput = screen.getByPlaceholderText('Search tracking, invoice #, template, key...');
        fireEvent.change(searchInput, { target: { value: 'INV-PH-47251' } });

        await waitFor(() => {
            expect(mocks.getLogs).toHaveBeenCalledWith(expect.objectContaining({ search: 'INV-PH-47251' }));
            expect(mocks.getReportSummary).toHaveBeenCalledWith(expect.objectContaining({ search: 'INV-PH-47251' }));
        });
    });
});
