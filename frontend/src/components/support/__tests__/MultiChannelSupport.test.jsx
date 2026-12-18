import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ChannelRail } from '../ChannelRail';
import { ConversationList } from '../ConversationList';
import { CustomerContextPanel } from '../CustomerContextPanel';
import { MessageThread } from '../MessageThread';
import { ReplyComposer } from '../ReplyComposer';

const chat = vi.hoisted(() => ({
    inboxes: [],
    conversations: [],
    activeConversation: null,
    selectConversation: vi.fn(),
    logisticsContext: null,
    loadingContext: false,
    messages: [],
    filters: { status: 'open', inboxId: '', label: '', search: '', unread: false },
    setFilters: vi.fn(),
    windowStatus: { inside24hWindow: false, remainingSeconds: 0 },
    loadingConversations: false,
    loadingMessages: false,
    sendingMessage: false,
    sendMessage: vi.fn(),
    sendLocationRequest: vi.fn(),
    toggleConversationStatus: vi.fn()
}));
const auth = vi.hoisted(() => ({ user: { name: 'Agent', hasChatwootToken: true } }));

vi.mock('../../../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../../context/LanguageContext', () => ({ useLanguage: () => ({ isRTL: false }) }));
vi.mock('../../../context/SupportChatContext', () => ({ useSupportChat: () => chat }));

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe('Multi-channel support, activity logs, and compact composer', () => {
    it('renders all account inboxes on ChannelRail (including locked Inbox 1) and switches inboxId filter', () => {
        chat.inboxes = [
            { id: 1, name: 'Legacy WhatsApp', channelType: 'whatsapp', isReadOnly: true },
            { id: 2, name: 'Target OPS WhatsApp', channelType: 'whatsapp', isReadOnly: false },
            { id: 3, name: 'Instagram DM', channelType: 'instagram', isReadOnly: false },
            { id: 4, name: 'Website Chat', channelType: 'web_widget', isReadOnly: false }
        ];
        chat.filters = { status: 'open', inboxId: '' };

        render(<ChannelRail onRefresh={vi.fn()} />);

        expect(screen.getByTestId('channel-rail-all')).toBeInTheDocument();
        expect(screen.getByTestId('channel-rail-inbox-1')).toBeInTheDocument();
        expect(screen.getByTestId('channel-rail-inbox-2')).toBeInTheDocument();
        expect(screen.getByTestId('channel-rail-inbox-3')).toBeInTheDocument();
        expect(screen.getByTestId('channel-rail-inbox-4')).toBeInTheDocument();

        fireEvent.click(screen.getByTestId('channel-rail-inbox-3'));
        expect(chat.setFilters).toHaveBeenCalledTimes(1);
        const updater = chat.setFilters.mock.calls[0][0];
        expect(updater({ status: 'open', inboxId: '' })).toEqual({ status: 'open', inboxId: '3' });
    });

    it('renders Chatwoot activity events as centered activity pills rather than outbound WhatsApp bubbles', () => {
        chat.messages = [
            {
                id: 901,
                content: 'Jassim Bloushi removed out_for_delivery',
                messageType: 'activity',
                createdAt: '2026-12-14T12:16:00Z'
            }
        ];

        render(
            <MemoryRouter initialEntries={['/support-v2/10']}>
                <MessageThread
                    conversation={{
                        id: 10,
                        status: 'open',
                        channelType: 'whatsapp',
                        inboxName: 'Target OPS WhatsApp',
                        contact: { name: 'Om Rakan', phone: '+96566637062', role: 'sender' },
                        activeShipment: { trackingNumber: 'TRK-38272050740' }
                    }}
                />
            </MemoryRouter>
        );

        expect(screen.getByTestId('message-activity-901')).toBeInTheDocument();
        expect(screen.queryByTestId('message-outgoing-901')).toBeNull();
        expect(screen.getByText('TRK-38272050740').closest('a')).toHaveAttribute(
            'href',
            '/shipment-v2/TRK-38272050740'
        );
    });

    it('hides WhatsApp Meta Templates on non-24h channels like Web Chat and locks replies on read-only inboxes', () => {
        chat.windowStatus = { inside24hWindow: false, remainingSeconds: 0 };

        const { rerender } = render(
            <ReplyComposer
                conversation={{
                    id: 20,
                    channelType: 'web_widget',
                    channelCapabilities: { has24hWindow: false, supportsMetaTemplates: false, isReadOnly: false }
                }}
            />
        );

        expect(screen.queryByTestId('composer-mode-template')).toBeNull();
        expect(screen.getByTestId('free-text-input')).toBeInTheDocument();
        expect(screen.getByTestId('free-text-input').disabled).toBe(false);

        rerender(
            <ReplyComposer
                conversation={{
                    id: 21,
                    channelType: 'whatsapp',
                    isReadOnly: true,
                    channelCapabilities: { has24hWindow: true, supportsMetaTemplates: false, isReadOnly: true }
                }}
            />
        );

        expect(screen.getByTestId('readonly-channel-banner')).toBeInTheDocument();
        expect(screen.queryByTestId('composer-mode-free')).toBeNull();
        expect(screen.getByTestId('private-note-toggle')).toHaveAttribute('aria-pressed', 'true');
    });

    it('does not prefill fake TRG-KW-001 tracking number when no active shipment exists', () => {
        chat.windowStatus = { inside24hWindow: false, remainingSeconds: 0 };

        render(
            <ReplyComposer
                conversation={{
                    id: 30,
                    channelType: 'whatsapp',
                    contact: { name: 'Om Rakan' },
                    activeShipment: {}
                }}
            />
        );

        expect(screen.getByTestId('template-value-shipment')).toHaveValue('');
        expect(screen.getByTestId('send-template-btn')).toBeDisabled();
    });

    it('exposes invoice # search placeholder & invoice chip in ConversationList and displays shipment invoiceNumber in CustomerContextPanel', () => {
        chat.filters = { status: 'open', inboxId: '', label: '', search: '', unread: false };
        chat.conversations = [
            {
                id: 501,
                status: 'open',
                channelType: 'whatsapp',
                unreadCount: 1,
                labels: [],
                contact: { name: 'Merchant One', phone: '+96550001111', role: 'sender' },
                activeShipment: {
                    trackingNumber: 'TRK-5501',
                    invoiceNumber: 'INV-PH-7701',
                    status: 'in_transit'
                },
                lastMessage: { content: 'Invoice inquiry', isTemplate: false },
                updatedAt: '2026-12-18T10:00:00Z'
            }
        ];
        chat.logisticsContext = {
            customer: { name: 'Merchant One', phone: '+96550001111', role: 'sender' },
            activeShipments: [
                {
                    id: 'shp-5501',
                    trackingNumber: 'TRK-5501',
                    invoiceNumber: 'INV-PH-7701',
                    carrierCode: 'DGR',
                    carrierName: 'DHL Express',
                    status: 'in_transit',
                    origin: 'Kuwait',
                    destination: 'Riyadh',
                    codAmount: 12.5,
                    isPaid: true
                }
            ],
            pastShipments: [
                {
                    id: 'shp-5500',
                    trackingNumber: 'TRK-5500',
                    invoiceNumber: 'COM-INV-2026-09',
                    carrierCode: 'ARAMEX',
                    carrierName: 'ARAMEX',
                    status: 'delivered'
                }
            ]
        };

        render(
            <MemoryRouter initialEntries={['/support-v2/501']}>
                <ConversationList />
                <CustomerContextPanel conversation={chat.conversations[0]} />
            </MemoryRouter>
        );

        const searchInput = screen.getByTestId('support-search-input');
        expect(searchInput).toHaveAttribute('placeholder', 'Search name, phone, AWB, invoice #...');
        expect(screen.getByTestId('conversation-invoice-501')).toHaveTextContent('INV-PH-7701');

        fireEvent.change(searchInput, { target: { value: 'INV-PH-7701' } });
        expect(chat.setFilters).toHaveBeenCalledTimes(1);
        const filterUpdater = chat.setFilters.mock.calls[0][0];
        expect(filterUpdater({ status: 'open', search: '' })).toEqual({
            status: 'open',
            search: 'INV-PH-7701'
        });

        expect(screen.getByTestId('context-shipment-invoice-TRK-5501')).toHaveTextContent('INV-PH-7701');
        expect(screen.getByTestId('context-past-shipment-invoice-TRK-5500')).toHaveTextContent('COM-INV-2026-09');
    });
});
