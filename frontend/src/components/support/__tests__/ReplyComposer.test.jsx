import React from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { ReplyComposer } from '../ReplyComposer';

const chat = vi.hoisted(() => ({
    windowStatus: { inside24hWindow: true },
    sendingMessage: false,
    sendMessage: vi.fn(),
    templates: [],
    templatesSource: null,
    loadingTemplates: false,
    loadTemplates: vi.fn(),
    logisticsContext: null
}));
const auth = vi.hoisted(() => ({ user: {} }));
const quietHours = vi.hoisted(() => ({
    isQuiet: false,
    canBypass: true
}));

vi.mock('../../../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../../context/LanguageContext', () => ({ useLanguage: () => ({ isRTL: false }) }));
vi.mock('../../../context/SupportChatContext', () => ({ useSupportChat: () => chat }));
vi.mock('../../../utils/kuwaitQuietHours', () => ({
    KUWAIT_QUIET_HOURS_WINDOW: '22:00-08:00',
    isKuwaitQuietHoursNow: () => quietHours.isQuiet,
    canUserBypassQuietHours: () => quietHours.canBypass
}));

beforeEach(() => {
    vi.clearAllMocks();
    chat.windowStatus = { inside24hWindow: true };
    chat.sendingMessage = false;
    chat.sendMessage = vi.fn().mockResolvedValue({ success: true });
    chat.templates = [];
    chat.templatesSource = null;
    chat.loadingTemplates = false;
    chat.loadTemplates = vi.fn().mockResolvedValue([]);
    chat.logisticsContext = null;
    auth.user = { name: 'Agent', role: 'admin', hasChatwootToken: true };
    quietHours.isQuiet = false;
    quietHours.canBypass = true;
});

afterEach(cleanup);

it.each([true, false, undefined])('uses safe token configuration flag (%s) without receiving credentials', (configured) => {
    auth.user = { name: 'Agent', hasChatwootToken: configured };
    render(<ReplyComposer conversation={{ id: 1 }} draftText="Hello" />);
    expect(screen.getByTestId('free-text-input').disabled).toBe(configured !== true);
    expect(screen.getByTestId('send-free-text-btn').disabled).toBe(configured !== true);
});

it('saves private notes outside the WhatsApp reply window without sending a template', async () => {
    auth.user = { hasChatwootToken: true };
    chat.windowStatus.inside24hWindow = false;
    chat.sendMessage.mockResolvedValue({});
    render(<ReplyComposer conversation={{ id: 1 }} draftText="Staff follow-up" />);
    fireEvent.click(screen.getByTestId('private-note-toggle'));
    expect(screen.queryByTestId('window-expired-composer-banner')).toBeNull();
    fireEvent.click(screen.getByTestId('send-free-text-btn'));
    await waitFor(() => expect(chat.sendMessage).toHaveBeenCalledWith({
        content: 'Staff follow-up', isPrivate: true, isTemplate: false
    }));
});

describe('Live Meta template sync, dynamic fields, and quiet-hours bypass', () => {
    const liveTemplates = [
        {
            name: 'otptargetlogin',
            language: 'en_US',
            category: 'AUTHENTICATION',
            status: 'APPROVED',
            bodyText: 'Your OTP is {{1}}',
            headerFields: [],
            bodyFields: [{ index: 1, key: 'otp', label: 'OTP', hint: 'text' }],
            buttonFields: []
        },
        {
            name: 'customer_inquiry_start',
            language: 'en_US',
            category: 'UTILITY',
            status: 'APPROVED',
            headerText: '',
            bodyText: 'Hello {{1}}, regarding shipment {{2}}.',
            footerText: 'Target Logistics',
            headerFields: [],
            bodyFields: [
                { index: 1, key: 'customer', label: 'Customer Name', hint: 'contact' },
                { index: 2, key: 'shipment', label: 'Tracking Number', hint: 'tracking' }
            ],
            buttonFields: []
        },
        {
            name: 'payment_request_v1',
            language: 'en_US',
            category: 'UTILITY',
            status: 'APPROVED',
            headerText: 'Invoice {{1}}',
            bodyText: 'Hello {{1}}, shipment {{2}} amount {{3}} is due. Pay at {{4}}.',
            footerText: 'Target Logistics Billing',
            headerFields: [
                { index: 1, key: 'header_tn', label: 'Header Tracking', hint: 'tracking' }
            ],
            bodyFields: [
                { index: 1, key: 'customer', label: 'Customer Name', hint: 'contact' },
                { index: 2, key: 'shipment', label: 'Tracking Number', hint: 'tracking' },
                { index: 3, key: 'amount', label: 'Amount Due', hint: 'amount' },
                { index: 4, key: 'payment_link', label: 'Payment Link', hint: 'paymentUrl' }
            ],
            buttonFields: [
                { index: 1, buttonIndex: 0, subType: 'url', key: 'pay_btn', label: 'Checkout URL Suffix', text: 'Pay Now', url: 'https://target-kw.com/pay/{{1}}', hint: 'paymentUrl' }
            ]
        }
    ];

    it('renders live synced templates (excluding otptargetlogin), supports refresh, and auto-fills 4+ fields for payment_request_v1', async () => {
        chat.windowStatus = { inside24hWindow: false };
        chat.templates = liveTemplates;
        chat.templatesSource = 'chatwoot';
        chat.logisticsContext = {
            customer: { name: 'Noura Al-Sabah', phone: '+96599887766' },
            activeShipments: [{ trackingNumber: 'DGR-2RVN36ZRHRG0', codAmount: 24.5 }]
        };

        render(<ReplyComposer conversation={{ id: 1292, contact: { name: 'Noura Al-Sabah', phone: '+96599887766' } }} />);

        // Collapsed by default to keep message thread spacious
        expect(screen.getByTestId('template-collapsed-preview')).toBeInTheDocument();
        expect(screen.queryByTestId('template-drawer-panel')).toBeNull();

        // Excludes otptargetlogin
        const selector = screen.getByTestId('template-selector');
        const optionValues = Array.from(selector.options).map((o) => o.value);
        expect(optionValues).not.toContain('otptargetlogin');
        expect(optionValues).toContain('payment_request_v1');

        // Refresh button triggers force refresh
        fireEvent.click(screen.getByTestId('refresh-templates-btn'));
        expect(chat.loadTemplates).toHaveBeenCalledWith(true);

        // Select payment_request_v1 -> opens drawer & auto-fills all header/body/button fields
        fireEvent.change(selector, { target: { value: 'payment_request_v1' } });
        expect(screen.getByTestId('template-drawer-panel')).toBeInTheDocument();

        expect(screen.getByTestId('template-value-header_tn').value).toBe('DGR-2RVN36ZRHRG0');
        expect(screen.getByTestId('template-value-customer').value).toBe('Noura Al-Sabah');
        expect(screen.getByTestId('template-value-shipment').value).toBe('DGR-2RVN36ZRHRG0');
        expect(screen.getByTestId('template-value-amount').value).toBe('24.500 KWD');
        expect(screen.getByTestId('template-value-payment_link').value).toBe('https://target-kw.com/pay/DGR-2RVN36ZRHRG0');
        expect(screen.getByTestId('template-value-pay_btn').value).toBe('DGR-2RVN36ZRHRG0');

        const preview = screen.getByTestId('template-preview');
        expect(preview.textContent).toContain('en_US');
        expect(preview.textContent).toContain('LIVE');
        expect(preview.textContent).toContain('https://target-kw.com/pay/DGR-2RVN36ZRHRG0');

        // Send template
        fireEvent.click(screen.getByTestId('send-template-btn'));
        await waitFor(() => {
            expect(chat.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
                isTemplate: true,
                templateName: 'payment_request_v1',
                language: 'en_US',
                recipientPhone: '+96599887766',
                recipientName: 'Noura Al-Sabah',
                trackingNumber: 'DGR-2RVN36ZRHRG0',
                headerParams: ['DGR-2RVN36ZRHRG0'],
                buttonParams: ['DGR-2RVN36ZRHRG0'],
                templateParams: {
                    header: ['DGR-2RVN36ZRHRG0'],
                    body: ['Noura Al-Sabah', 'DGR-2RVN36ZRHRG0', '24.500 KWD', 'https://target-kw.com/pay/DGR-2RVN36ZRHRG0'],
                    buttons: ['DGR-2RVN36ZRHRG0']
                }
            }));
        });
    });

    it('surfaces 4xx error/reason and unlocks quiet-hours bypass when server returns QUIET_HOURS_SUPPRESSED', async () => {
        chat.windowStatus = { inside24hWindow: false };
        chat.templates = liveTemplates;
        chat.sendMessage.mockRejectedValueOnce({
            response: {
                status: 422,
                data: {
                    code: 'QUIET_HOURS_SUPPRESSED',
                    error: 'Kuwait quiet hours active',
                    reason: 'Deferred between 22:00-08:00 Asia/Kuwait unless operator overrides'
                }
            }
        }).mockResolvedValueOnce({ success: true });

        render(
            <ReplyComposer
                conversation={{
                    id: 1292,
                    contact: { name: 'Noura', phone: '+96599887766' },
                    activeShipment: { trackingNumber: 'DGR-2RVN36ZRHRG0' }
                }}
            />
        );

        fireEvent.click(screen.getByTestId('send-template-btn'));

        await waitFor(() => {
            const errBanner = screen.getByTestId('composer-send-error');
            expect(errBanner.textContent).toContain('Kuwait quiet hours active');
            expect(errBanner.textContent).toContain('Deferred between 22:00-08:00 Asia/Kuwait');
        });

        // Drawer auto-expanded with quiet-hours bypass checkbox
        const bypassCheckbox = screen.getByTestId('quiet-hours-bypass-checkbox');
        fireEvent.click(bypassCheckbox);

        const reasonInput = screen.getByTestId('quiet-hours-operator-reason');
        fireEvent.change(reasonInput, { target: { value: 'Urgent customer callback requested' } });

        fireEvent.click(screen.getByTestId('send-template-btn'));

        await waitFor(() => {
            expect(chat.sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({
                templateName: 'customer_inquiry_start',
                language: 'en_US',
                quietHoursExceptionRequested: true,
                operatorReason: 'Urgent customer callback requested',
                confirmed: true
            }));
        });
    });
});
