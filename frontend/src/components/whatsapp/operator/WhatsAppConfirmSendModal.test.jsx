import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import WhatsAppConfirmSendModal from './WhatsAppConfirmSendModal';
import { whatsappService } from '../../../services/api';

const mocks = vi.hoisted(() => ({
    authState: {
        user: { id: 'u-1', role: 'admin' },
        isAdmin: true,
        isManager: false,
        isAccounting: false,
        can: () => true
    }
}));

vi.mock('../../../services/api', () => ({
    whatsappService: {
        previewPolicy: vi.fn()
    }
}));

vi.mock('../../../context/LanguageContext', () => ({
    useLanguage: () => ({
        isRTL: false,
        t: (_k, fallback) => fallback || _k
    })
}));

vi.mock('../../../context/AuthContext', () => ({
    useAuth: () => mocks.authState
}));

describe('WhatsAppConfirmSendModal quiet-hours exception bypass', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.authState = {
            user: { id: 'u-1', role: 'admin' },
            isAdmin: true,
            isManager: false,
            isAccounting: false,
            can: () => true
        };
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('falls back to Asia/Kuwait quiet hours on 403 previewPolicy for manager and forwards quietHoursExceptionRequested', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-11T20:30:00.000Z')); // 23:30 Asia/Kuwait

        mocks.authState = {
            user: { id: 'mgr-1', role: 'manager' },
            isAdmin: false,
            isManager: true,
            isAccounting: false,
            can: () => false
        };
        whatsappService.previewPolicy.mockRejectedValueOnce({
            response: { status: 403, data: { error: 'Forbidden' } }
        });

        const onConfirm = vi.fn().mockResolvedValueOnce({ success: true });

        render(
            <WhatsAppConfirmSendModal
                isOpen={true}
                onClose={vi.fn()}
                onConfirm={onConfirm}
                previewPayload={{
                    trackingNumber: 'TRK-QH-1',
                    eventType: 'manual_payment_request',
                    recipientRole: 'sender',
                    category: 'STAFF_ACTION'
                }}
                fallbackSummary={{
                    recipientName: 'Shipper Co',
                    recipientPhone: '+96599887766',
                    recipientRole: 'sender',
                    templateName: 'payment_request_v1',
                    category: 'STAFF_ACTION'
                }}
            />
        );

        await waitFor(() => {
            expect(screen.getByTestId('whatsapp-quiet-hours-banner')).toBeInTheDocument();
        });

        const overrideCheckbox = screen.getByTestId('quiet-hours-exception-checkbox');
        fireEvent.click(overrideCheckbox);

        const submitBtn = screen.getByTestId('confirm-send-whatsapp-btn');
        expect(submitBtn).toBeDisabled();

        fireEvent.change(screen.getByTestId('operator-reason-input'), {
            target: { value: 'Urgent VIP dispatch' }
        });
        expect(submitBtn).not.toBeDisabled();

        fireEvent.click(submitBtn);

        await waitFor(() => {
            expect(onConfirm).toHaveBeenCalledWith({
                operatorReason: 'Urgent VIP dispatch',
                quietHoursExceptionRequested: true,
                confirmed: true,
                preview: null
            });
        });
    });

    it('allows accounting to override quiet hours for BILLING on 403 previewPolicy, but denies staff', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-11T20:30:00.000Z')); // 23:30 Asia/Kuwait

        mocks.authState = {
            user: { id: 'acc-1', role: 'accounting' },
            isAdmin: false,
            isManager: false,
            isAccounting: true,
            can: () => false
        };
        whatsappService.previewPolicy.mockRejectedValue({
            response: { status: 403, data: { error: 'Forbidden' } }
        });

        const { unmount } = render(
            <WhatsAppConfirmSendModal
                isOpen={true}
                onClose={vi.fn()}
                onConfirm={vi.fn()}
                previewPayload={{ eventType: 'billing_statement', category: 'BILLING' }}
                fallbackSummary={{ templateName: 'account_statement_v1', category: 'BILLING' }}
            />
        );

        await waitFor(() => {
            expect(screen.getByTestId('quiet-hours-exception-checkbox')).toBeInTheDocument();
        });
        unmount();

        mocks.authState = {
            user: { id: 'staff-1', role: 'staff' },
            isAdmin: false,
            isManager: false,
            isAccounting: false,
            can: () => false
        };

        render(
            <WhatsAppConfirmSendModal
                isOpen={true}
                onClose={vi.fn()}
                onConfirm={vi.fn()}
                previewPayload={{ eventType: 'location_request', category: 'STAFF_ACTION' }}
                fallbackSummary={{ templateName: 'location_request_v1', category: 'STAFF_ACTION' }}
            />
        );

        await waitFor(() => {
            expect(screen.getByTestId('whatsapp-quiet-hours-banner')).toBeInTheDocument();
        });
        expect(screen.queryByTestId('quiet-hours-exception-checkbox')).not.toBeInTheDocument();
    });

    it('does not show quiet-hours banner on 403 previewPolicy outside Kuwait quiet hours', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-11T10:00:00.000Z')); // 13:00 Asia/Kuwait

        whatsappService.previewPolicy.mockRejectedValueOnce({
            response: { status: 403, data: { error: 'Forbidden' } }
        });

        render(
            <WhatsAppConfirmSendModal
                isOpen={true}
                onClose={vi.fn()}
                onConfirm={vi.fn()}
                previewPayload={{ eventType: 'location_request', category: 'STAFF_ACTION' }}
                fallbackSummary={{ templateName: 'location_request_v1', category: 'STAFF_ACTION' }}
            />
        );

        await waitFor(() => {
            expect(screen.getByTestId('confirm-send-whatsapp-btn')).not.toBeDisabled();
        });
        expect(screen.queryByTestId('whatsapp-quiet-hours-banner')).not.toBeInTheDocument();
    });
});
