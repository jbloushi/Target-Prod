import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NativeChatDrawer from '../NativeChatDrawer';
import { SupportChatProvider, useSupportChat } from '../../../context/SupportChatContext';
import supportChatService from '../../../services/supportChatService';
import { useAuth } from '../../../context/AuthContext';
import { useLanguage } from '../../../context/LanguageContext';

vi.mock('../../../services/supportChatService', () => ({
    default: {
        getInboxes: vi.fn().mockResolvedValue({ success: true, inboxes: [] }),
        getUnreadCount: vi.fn().mockResolvedValue({ success: true, unreadCount: 0 }),
        getConversations: vi.fn().mockResolvedValue({ success: true, conversations: [] }),
        getMessages: vi.fn(),
        getLogisticsContext: vi.fn().mockResolvedValue({ success: true, activeShipments: [], pastShipments: [] }),
        getShipmentConversations: vi.fn(),
        getShipmentConversation: vi.fn(),
        sendShipmentConversationMessage: vi.fn(),
        sendMessage: vi.fn(),
        toggleStatus: vi.fn(),
        updateLabels: vi.fn(),
        requestLocation: vi.fn(),
        createEventsSource: vi.fn(() => null)
    }
}));

vi.mock('../../../context/AuthContext', () => ({
    useAuth: vi.fn()
}));

vi.mock('../../../context/LanguageContext', () => ({
    useLanguage: vi.fn()
}));

vi.mock('notistack', () => ({
    useSnackbar: () => ({ enqueueSnackbar: vi.fn() })
}));

describe('NativeChatDrawer Party Switcher, Lazy Empty State & Hardening', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useLanguage.mockReturnValue({ language: 'en', isRTL: false, t: (k, fb) => fb || k });
        useAuth.mockReturnValue({
            user: { id: 'agent-1', name: 'Layla', role: 'staff', hasChatwootToken: true }
        });
        supportChatService.getMessages.mockResolvedValue({
            success: true,
            messages: [{ id: 1, content: 'Shipper message', messageType: 'incoming', createdAt: '2026-12-18T00:00:00Z' }],
            windowStatus: { inside24hWindow: true, remainingSeconds: 3600 }
        });
        supportChatService.getShipmentConversations.mockResolvedValue({
            success: true,
            defaultRole: 'sender',
            sameContact: true,
            accountId: '42',
            activeInboxId: '2',
            parties: {
                sender: {
                    role: 'sender',
                    name: 'Al-Kout Trading',
                    phone: '+965 99112233',
                    phoneMasked: '+965 ****2233',
                    exists: true,
                    conversationId: 501
                },
                receiver: {
                    role: 'receiver',
                    name: 'Fatima Al-Ali',
                    phone: '+965 55443322',
                    phoneMasked: '+965 ****3322',
                    exists: false,
                    conversationId: null
                }
            }
        });
    });

    it('renders Shipper | Receiver switcher with #id, New badge, Same contact badge, and accountId link', async () => {
        supportChatService.getShipmentConversation.mockResolvedValueOnce({
            success: true,
            partyRole: 'sender',
            exists: true,
            conversationId: 501,
            conversation: {
                id: 501,
                status: 'open',
                contact: { name: 'Al-Kout Trading', phone: '+965 99112233', role: 'sender' },
                activeShipment: { trackingNumber: 'TRG-PARTY-1' }
            },
            windowStatus: { inside24hWindow: true, remainingSeconds: 3600 }
        });

        render(
            <MemoryRouter>
                <SupportChatProvider>
                    <NativeChatDrawer
                        isOpen={true}
                        onClose={vi.fn()}
                        trackingNumber="TRG-PARTY-1"
                        initialParty="sender"
                    />
                </SupportChatProvider>
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('party-tab-sender')).toHaveTextContent('#501');
        });

        expect(screen.getByTestId('party-tab-receiver')).toHaveTextContent('New');
        expect(screen.getByTestId('same-contact-badge')).toBeInTheDocument();

        const externalLink = screen.getByTestId('native-chat-drawer-external-chatwoot-btn');
        expect(externalLink.getAttribute('href')).toContain('/accounts/42/conversations/501');
    });

    it('renders lazy empty-thread state when exists === false, disables Free Text, and creates thread on template send', async () => {
        supportChatService.getShipmentConversation.mockResolvedValueOnce({
            success: true,
            partyRole: 'receiver',
            exists: false,
            accountId: '42',
            inboxId: '2',
            party: {
                role: 'receiver',
                name: 'Fatima Al-Ali',
                phone: '+965 55443322',
                hasPhone: true
            },
            windowStatus: { inside24hWindow: false, remainingSeconds: 0, reason: 'NO_CONVERSATION' }
        });

        supportChatService.sendShipmentConversationMessage.mockResolvedValueOnce({
            success: true,
            conversationId: 777,
            conversation: {
                id: 777,
                status: 'open',
                contact: { name: 'Fatima Al-Ali', phone: '+965 55443322', role: 'receiver' },
                activeShipment: { trackingNumber: 'TRG-PARTY-1' }
            },
            message: { id: 9001 }
        });

        render(
            <MemoryRouter>
                <SupportChatProvider>
                    <NativeChatDrawer
                        isOpen={true}
                        onClose={vi.fn()}
                        trackingNumber="TRG-PARTY-1"
                        initialParty="receiver"
                    />
                </SupportChatProvider>
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('lazy-empty-thread-state')).toBeInTheDocument();
        });

        expect(screen.getByTestId('composer-mode-free')).toBeDisabled();
        expect(screen.getByTestId('composer-mode-template')).toBeInTheDocument();
        expect(screen.getByTestId('private-note-toggle')).toBeInTheDocument();

        fireEvent.click(screen.getByTestId('send-template-btn'));

        await waitFor(() => {
            expect(supportChatService.sendShipmentConversationMessage).toHaveBeenCalledWith(
                'TRG-PARTY-1',
                expect.objectContaining({
                    role: 'receiver',
                    isTemplate: true,
                    templateName: 'customer_inquiry_start'
                })
            );
        });

        await waitFor(() => {
            expect(screen.queryByTestId('lazy-empty-thread-state')).toBeNull();
            expect(screen.getByText(/Hello Fatima Al-Ali, we are contacting you regarding your Target Logistics shipment TRG-PARTY-1/)).toBeInTheDocument();
        });
    });

    it('clears stale activeConversation and discards out-of-order responses on fast party switching', async () => {
        let resolveSlowSender;
        const slowSenderPromise = new Promise((resolve) => {
            resolveSlowSender = resolve;
        });

        supportChatService.getShipmentConversation
            .mockImplementationOnce(() => slowSenderPromise)
            .mockResolvedValueOnce({
                success: true,
                partyRole: 'receiver',
                exists: true,
                conversationId: 602,
                conversation: {
                    id: 602,
                    status: 'open',
                    contact: { name: 'Receiver Two', phone: '+965 55443322', role: 'receiver' },
                    activeShipment: { trackingNumber: 'TRG-RACE-1' }
                },
                windowStatus: { inside24hWindow: true, remainingSeconds: 1800 }
            });

        const Harness = () => {
            const { activeConversation, loadConversationByTrackingNumber } = useSupportChat();
            return (
                <div>
                    <span data-testid="active-conv-id">{activeConversation?.id || 'none'}</span>
                    <button
                        data-testid="load-sender"
                        onClick={() => loadConversationByTrackingNumber('TRG-RACE-1', { role: 'sender' })}
                    >
                        Sender
                    </button>
                    <button
                        data-testid="load-receiver"
                        onClick={() => loadConversationByTrackingNumber('TRG-RACE-1', { role: 'receiver' })}
                    >
                        Receiver
                    </button>
                </div>
            );
        };

        render(
            <MemoryRouter>
                <SupportChatProvider>
                    <Harness />
                </SupportChatProvider>
            </MemoryRouter>
        );

        fireEvent.click(screen.getByTestId('load-sender'));
        fireEvent.click(screen.getByTestId('load-receiver'));

        await waitFor(() => {
            expect(screen.getByTestId('active-conv-id')).toHaveTextContent('602');
        });

        // Now resolve the older slow sender request — it must be ignored
        await act(async () => {
            resolveSlowSender({
                success: true,
                partyRole: 'sender',
                exists: true,
                conversationId: 501,
                conversation: { id: 501, status: 'open' }
            });
        });

        expect(screen.getByTestId('active-conv-id')).toHaveTextContent('602');
    });

    it('stabilizes onClose focus trap on re-render and stops Escape propagation', async () => {
        supportChatService.getShipmentConversation.mockResolvedValue({
            success: true,
            partyRole: 'sender',
            exists: true,
            conversationId: 501,
            conversation: {
                id: 501,
                status: 'open',
                contact: { name: 'Al-Kout Trading', phone: '+965 99112233', role: 'sender' },
                activeShipment: { trackingNumber: 'TRG-ESC-1' }
            },
            windowStatus: { inside24hWindow: true, remainingSeconds: 3600 }
        });

        const parentWindowEscapeSpy = vi.fn();
        window.addEventListener('keydown', parentWindowEscapeSpy);
        const onCloseSpy = vi.fn();

        const Wrapper = () => {
            const [tick, setTick] = useState(0);
            return (
                <div>
                    <button data-testid="rerender-parent" onClick={() => setTick((t) => t + 1)}>
                        Tick {tick}
                    </button>
                    <NativeChatDrawer
                        isOpen={true}
                        onClose={() => onCloseSpy(tick)}
                        trackingNumber="TRG-ESC-1"
                    />
                </div>
            );
        };

        try {
            render(
                <MemoryRouter>
                    <SupportChatProvider>
                        <Wrapper />
                    </SupportChatProvider>
                </MemoryRouter>
            );

            await waitFor(() => {
                expect(screen.getByTestId('free-text-input')).toBeInTheDocument();
            });

            // Let initial mount focus timer settle before focusing the textarea
            await new Promise((r) => setTimeout(r, 20));

            const input = screen.getByTestId('free-text-input');
            input.focus();
            expect(document.activeElement).toBe(input);

            // Re-render parent with a brand-new inline onClose arrow function — focus must stay on input
            fireEvent.click(screen.getByTestId('rerender-parent'));
            await new Promise((r) => setTimeout(r, 20));
            expect(document.activeElement).toBe(input);

            // Pressing Escape closes drawer and stops propagation to parent window listener
            fireEvent.keyDown(window, { key: 'Escape' });
            expect(onCloseSpy).toHaveBeenCalledTimes(1);
            expect(parentWindowEscapeSpy).not.toHaveBeenCalled();
        } finally {
            window.removeEventListener('keydown', parentWindowEscapeSpy);
        }
    });

    it('renders read-only legacy Inbox 1 history with banner and promotes to Inbox 2 on template send', async () => {
        supportChatService.getShipmentConversations.mockResolvedValueOnce({
            success: true,
            defaultRole: 'receiver',
            sameContact: false,
            accountId: '42',
            activeInboxId: '2',
            parties: {
                sender: {
                    role: 'sender',
                    name: 'Al-Kout Trading',
                    phone: '+965 99112233',
                    exists: true,
                    conversationId: 501
                },
                receiver: {
                    role: 'receiver',
                    name: 'Fatima Al-Ali',
                    phone: '+965 55443322',
                    exists: false,
                    conversationId: null,
                    legacyConversationId: '651',
                    legacyInboxId: '1'
                }
            }
        });

        supportChatService.getShipmentConversation.mockResolvedValueOnce({
            success: true,
            partyRole: 'receiver',
            exists: false,
            accountId: '42',
            inboxId: '2',
            legacyConversationId: '651',
            legacyConversation: {
                id: 651,
                inboxId: 1,
                status: 'open',
                isReadOnly: true,
                contact: { name: 'Fatima Al-Ali', phone: '+965 55443322' },
                activeShipment: { trackingNumber: 'TRG-LEGACY-1' }
            },
            party: {
                role: 'receiver',
                name: 'Fatima Al-Ali',
                phone: '+965 55443322',
                hasPhone: true
            },
            windowStatus: { inside24hWindow: false, remainingSeconds: 0, reason: 'NO_CONVERSATION' }
        });

        supportChatService.getMessages.mockResolvedValueOnce({
            success: true,
            messages: [
                {
                    id: 65101,
                    content: 'Archived message from Inbox 1',
                    messageType: 'incoming',
                    createdAt: '2026-12-01T10:00:00Z'
                }
            ]
        });

        supportChatService.sendShipmentConversationMessage.mockResolvedValueOnce({
            success: true,
            conversationId: 888,
            conversation: {
                id: 888,
                inboxId: 2,
                status: 'open',
                contact: { name: 'Fatima Al-Ali', phone: '+965 55443322', role: 'receiver' },
                activeShipment: { trackingNumber: 'TRG-LEGACY-1' }
            },
            message: { id: 9002 }
        });

        render(
            <MemoryRouter>
                <SupportChatProvider>
                    <NativeChatDrawer
                        isOpen={true}
                        onClose={vi.fn()}
                        trackingNumber="TRG-LEGACY-1"
                        initialParty="receiver"
                    />
                </SupportChatProvider>
            </MemoryRouter>
        );

        await waitFor(() => {
            expect(screen.getByTestId('legacy-inbox-banner')).toBeInTheDocument();
        });

        expect(screen.getByTestId('legacy-inbox-banner')).toHaveTextContent('#651');
        expect(screen.getByTestId('party-tab-receiver')).toHaveTextContent('#651 (Inbox 1)');
        expect(screen.queryByTestId('lazy-empty-thread-state')).toBeNull();
        expect(screen.getByTestId('legacy-composer-disabled')).toBeInTheDocument();
        expect(screen.queryByTestId('reply-composer-pane')).toBeNull();
        expect(screen.getByTestId('native-chat-drawer-external-chatwoot-btn').getAttribute('href')).toContain('/accounts/42/conversations/651');

        await waitFor(() => {
            expect(screen.getByText('Archived message from Inbox 1')).toBeInTheDocument();
        });

        // Switch to Active Inbox #2 to enable ReplyComposer and start a new Inbox 2 thread
        fireEvent.click(screen.getByTestId('switch-to-active-inbox-btn'));

        await waitFor(() => {
            expect(screen.getByTestId('lazy-empty-thread-state')).toBeInTheDocument();
            expect(screen.getByTestId('view-legacy-inbox-btn')).toBeInTheDocument();
            expect(screen.getByTestId('reply-composer-pane')).toBeInTheDocument();
        });

        expect(screen.getByTestId('composer-mode-free')).toBeDisabled();
        fireEvent.click(screen.getByTestId('send-template-btn'));

        await waitFor(() => {
            expect(supportChatService.sendShipmentConversationMessage).toHaveBeenCalledWith(
                'TRG-LEGACY-1',
                expect.objectContaining({
                    role: 'receiver',
                    isTemplate: true,
                    templateName: 'customer_inquiry_start'
                })
            );
        });

        await waitFor(() => {
            expect(screen.queryByTestId('legacy-inbox-banner')).toBeNull();
            expect(screen.queryByTestId('lazy-empty-thread-state')).toBeNull();
            expect(screen.getByTestId('party-tab-receiver')).toHaveTextContent('#888');
        });
    });
});
