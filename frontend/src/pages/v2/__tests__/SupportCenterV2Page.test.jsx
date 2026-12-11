import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import SupportCenterV2Page from '../SupportCenterV2Page';
import SupportChatContext from '../../../context/SupportChatContext';
import { useLanguage } from '../../../context/LanguageContext';
import { useAuth } from '../../../context/AuthContext';

vi.mock('../../../context/LanguageContext', () => ({
    useLanguage: vi.fn()
}));

vi.mock('../../../context/AuthContext', () => ({
    useAuth: vi.fn()
}));

vi.mock('../../../services/api', () => ({
    default: { post: vi.fn() },
    whatsappService: {
        previewPolicy: vi.fn().mockResolvedValue({ preview: {} }),
        sendLocationRequest: vi.fn().mockResolvedValue({ success: true })
    }
}));

vi.mock('notistack', () => ({
    useSnackbar: () => ({ enqueueSnackbar: vi.fn() })
}));

describe('SupportCenterV2Page & CustomerContextPanel', () => {
    const sampleConv = {
        id: 1292,
        status: 'open',
        unreadCount: 0,
        labels: ['receiver'],
        contact: { id: 91, name: 'Tariq Al-Mansour', phone: '+96599112233', role: 'receiver' },
        activeShipment: {
            id: 'shp-1292',
            trackingNumber: 'DGR-2RVN36ZRHRG0',
            status: 'out_for_delivery',
            carrierCode: 'DGR',
            codAmount: 19.25,
            isPaid: false
        },
        lastMessage: { id: 1, content: 'Where is my shipment?', messageType: 'incoming', createdAt: '2026-12-10T10:00:00Z' }
    };

    const mockContext = {
        conversations: [sampleConv],
        activeConversation: sampleConv,
        messages: [
            { id: 1, content: 'Where is my shipment?', messageType: 'incoming', createdAt: '2026-12-10T10:00:00Z' }
        ],
        unreadCount: 0,
        windowStatus: { inside24hWindow: false, remainingSeconds: 0, reason: 'EXPIRED_24H' },
        logisticsContext: {
            customer: sampleConv.contact,
            activeShipments: [],
            pastShipments: []
        },
        filters: { status: 'open', label: '', unread: false, search: '' },
        loadingConversations: false,
        loadingMessages: false,
        loadingContext: false,
        sendingMessage: false,
        templates: [],
        templatesSource: 'chatwoot',
        loadingTemplates: false,
        sseStatus: 'connected',
        setFilters: vi.fn(),
        loadConversations: vi.fn(),
        loadTemplates: vi.fn(),
        selectConversation: vi.fn(),
        loadConversationByTrackingNumber: vi.fn(),
        loadConversationByPhone: vi.fn(),
        sendMessage: vi.fn(),
        toggleConversationStatus: vi.fn(),
        updateConversationLabels: vi.fn(),
        sendLocationRequest: vi.fn()
    };

    beforeEach(() => {
        vi.clearAllMocks();
        useLanguage.mockReturnValue({ language: 'en', isRTL: false, t: (k, fb) => fb || k });
        useAuth.mockReturnValue({ user: { id: 'u-1', name: 'Admin', role: 'admin', hasChatwootToken: true } });
    });

    afterEach(cleanup);

    it('renders full-height 3-pane layout without redundant V2 banner and keeps template drawer collapsed by default', () => {
        render(
            <MemoryRouter initialEntries={['/support-v2/1292']}>
                <SupportChatContext.Provider value={mockContext}>
                    <Routes>
                        <Route path="/support-v2/:conversationId" element={<SupportCenterV2Page />} />
                    </Routes>
                </SupportChatContext.Provider>
            </MemoryRouter>
        );

        const root = screen.getByTestId('support-center-v2-page');
        expect(root.className).toContain('h-[calc(100vh-64px)]');
        expect(screen.queryByText(/Support Center V2/i)).toBeNull();

        expect(screen.getByTestId('pane-conversations')).toBeInTheDocument();
        expect(screen.getByTestId('pane-thread')).toBeInTheDocument();
        expect(screen.getByTestId('pane-context')).toBeInTheDocument();
        expect(screen.getByTestId('support-v2-sse-status').textContent).toContain('Live');

        // Compact composer on expired 24h window: drawer is collapsed initially
        expect(screen.getByTestId('template-selector')).toBeInTheDocument();
        expect(screen.getByTestId('template-collapsed-preview')).toBeInTheDocument();
        expect(screen.queryByTestId('template-drawer-panel')).toBeNull();

        // Toggle opens drawer
        fireEvent.click(screen.getByTestId('template-drawer-toggle'));
        expect(screen.getByTestId('template-drawer-panel')).toBeInTheDocument();
    });

    it('falls back to conversation.activeShipment when logisticsContext.activeShipments is empty so linked shipments never show 0', () => {
        render(
            <MemoryRouter initialEntries={['/support-v2/1292']}>
                <SupportChatContext.Provider value={mockContext}>
                    <Routes>
                        <Route path="/support-v2/:conversationId" element={<SupportCenterV2Page />} />
                    </Routes>
                </SupportChatContext.Provider>
            </MemoryRouter>
        );

        expect(screen.getByTestId('context-active-shipments-count').textContent).toBe('1');
        expect(screen.getByTestId('context-shipment-card-DGR-2RVN36ZRHRG0')).toBeInTheDocument();
    });
});
