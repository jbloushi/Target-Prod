import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../../context/LanguageContext';
import { useSupportChat } from '../../context/SupportChatContext';
import { ChannelRail } from '../../components/support/ChannelRail';
import { ConversationList } from '../../components/support/ConversationList';
import { MessageThread } from '../../components/support/MessageThread';
import { ReplyComposer } from '../../components/support/ReplyComposer';
import { CustomerContextPanel } from '../../components/support/CustomerContextPanel';
import ErrorBannerV2 from './components/ErrorBannerV2';
import EmptyStateV2 from './components/EmptyStateV2';

export const SupportCenterV2Page = () => {
    const { isRTL } = useLanguage();
    const navigate = useNavigate();
    const { conversationId: routeConversationId } = useParams();
    const [searchParams] = useSearchParams();

    const {
        conversations,
        activeConversation,
        selectConversation,
        loadConversations,
        loadConversationByTrackingNumber,
        loadConversationByPhone,
        loadingConversations
    } = useSupportChat();

    const [draftText, setDraftText] = useState('');
    const [mobileView, setMobileView] = useState('list');
    const [showContextPanel, setShowContextPanel] = useState(true);
    const [syncError, setSyncError] = useState(null);
    const currentSelectedRouteIdRef = useRef(null);

    useEffect(() => {
        const tracking = searchParams.get('trackingNumber') || searchParams.get('tracking');
        const phone = searchParams.get('phone');
        const rawRole = (searchParams.get('role') || searchParams.get('party') || '').toLowerCase().trim();
        const partyRole = ['sender', 'shipper', 'merchant'].includes(rawRole)
            ? 'sender'
            : ['receiver', 'consignee', 'customer'].includes(rawRole)
                ? 'receiver'
                : null;
        setSyncError(null);

        if (routeConversationId) {
            const resolvedId = /^\d+$/.test(String(routeConversationId))
                ? Number(routeConversationId)
                : String(routeConversationId);
            if (currentSelectedRouteIdRef.current !== resolvedId) {
                currentSelectedRouteIdRef.current = resolvedId;
                Promise.resolve(selectConversation(resolvedId)).catch((err) => {
                    setSyncError(err?.message || (isRTL ? 'تعذر فتح المحادثة.' : 'Failed to open conversation.'));
                });
            }
            setMobileView('thread');
        } else if (tracking) {
            currentSelectedRouteIdRef.current = null;
            const loadArgs = partyRole ? [tracking, { role: partyRole }] : [tracking];
            loadConversationByTrackingNumber(...loadArgs)
                .then((conv) => {
                    if (conv) setMobileView('thread');
                })
                .catch((err) => {
                    setSyncError(err?.message || (isRTL ? 'تعذر ربط محادثة الشحنة.' : 'Failed to load shipment conversation.'));
                });
        } else if (phone) {
            currentSelectedRouteIdRef.current = null;
            loadConversationByPhone(phone, { trackingNumber: tracking })
                .then((conv) => {
                    if (conv) setMobileView('thread');
                })
                .catch((err) => {
                    setSyncError(err?.message || (isRTL ? 'تعذر تحميل محادثة الرقم.' : 'Failed to load conversation by phone.'));
                });
        } else {
            currentSelectedRouteIdRef.current = null;
        }
    }, [
        isRTL,
        loadConversationByPhone,
        loadConversationByTrackingNumber,
        routeConversationId,
        searchParams,
        selectConversation
    ]);

    const handleSelectConversation = (conv) => {
        if (!conv) return;
        navigate(`/support-v2/${conv.id}`, { replace: true });
        setMobileView('thread');
    };

    const handleQuickReply = (text) => {
        setDraftText(text);
        if (mobileView === 'context') {
            setMobileView('thread');
        }
    };

    const handleRefresh = async () => {
        setSyncError(null);
        try {
            await loadConversations?.();
        } catch (err) {
            setSyncError(err?.message || (isRTL ? 'فشل تحديث المحادثات.' : 'Failed to refresh conversations.'));
        }
    };

    return (
        <div
            data-testid="support-center-v2-page"
            className="w-full h-full min-h-0 flex flex-col bg-slate-50 dark:bg-slate-950 overflow-hidden"
        >
            {syncError && (
                <div className="px-3 pt-2 shrink-0">
                    <ErrorBannerV2
                        message={syncError}
                        onRetry={handleRefresh}
                        isRetrying={loadingConversations}
                    />
                </div>
            )}

            {/* Compact navigation for phones; tablet keeps inbox and thread side by side. */}
            <div className="lg:hidden px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2 shrink-0">
                {mobileView !== 'list' && (
                    <button
                        type="button"
                        onClick={() => setMobileView('list')}
                        aria-pressed={mobileView === 'list'}
                        aria-label={isRTL ? 'العودة للقائمة' : 'Back to conversations'}
                        className="p-1.5 rounded-full text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                    >
                        <span className="material-symbols-outlined text-lg" aria-hidden="true">
                            {isRTL ? 'arrow_forward' : 'arrow_back'}
                        </span>
                    </button>
                )}
                <div className="grid grid-cols-3 gap-1 flex-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                    <button
                        type="button"
                        onClick={() => setMobileView('list')}
                        className={`inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                            mobileView === 'list'
                                ? 'bg-primary text-white'
                                : 'text-slate-600 dark:text-slate-300'
                        }`}
                    >
                        <span className="material-symbols-outlined text-xs" aria-hidden="true">forum</span>
                        <span>{isRTL ? 'المحادثات' : 'Chats'}</span>
                    </button>
                    <button
                        type="button"
                        disabled={!activeConversation}
                        onClick={() => setMobileView('thread')}
                        aria-pressed={mobileView === 'thread'}
                        className={`inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg text-xs font-bold transition-colors disabled:opacity-40 cursor-pointer ${
                            mobileView === 'thread'
                                ? 'bg-primary text-white'
                                : 'text-slate-600 dark:text-slate-300'
                        }`}
                    >
                        <span className="material-symbols-outlined text-xs" aria-hidden="true">chat</span>
                        <span>{isRTL ? 'الرسائل' : 'Thread'}</span>
                    </button>
                    <button
                        type="button"
                        disabled={!activeConversation}
                        onClick={() => { setShowContextPanel(true); setMobileView('context'); }}
                        aria-pressed={mobileView === 'context'}
                        className={`inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg text-xs font-bold transition-colors disabled:opacity-40 cursor-pointer ${
                            mobileView === 'context'
                                ? 'bg-primary text-white'
                                : 'text-slate-600 dark:text-slate-300'
                        }`}
                    >
                        <span className="material-symbols-outlined text-xs" aria-hidden="true">local_shipping</span>
                        <span>{isRTL ? 'الشحنات' : 'Logistics'}</span>
                    </button>
                </div>
            </div>

            {/* Multi-channel icon rail + inbox + thread + collapsible logistics inspector */}
            <div className="relative flex-1 flex min-h-0 overflow-hidden">
                {/* Far-left 48px Channel Rail (zero vertical height cost on desktop/laptop) */}
                <ChannelRail onRefresh={handleRefresh} />

                {/* Pane 1: Conversations */}
                <div
                    className={`w-full lg:w-68 xl:w-72 2xl:w-76 shrink-0 h-full bg-white dark:bg-slate-900 ${
                        mobileView === 'list' ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'
                    }`}
                >
                    <ConversationList onSelectConversation={handleSelectConversation} onRefresh={handleRefresh} />
                </div>

                {/* Pane 2: Thread & Composer */}
                <div
                    className={`flex-1 min-w-0 flex-col h-full overflow-hidden bg-white dark:bg-slate-950 ${
                        mobileView === 'thread' ? 'flex' : 'hidden lg:flex'
                    }`}
                >
                    {activeConversation ? (
                        <>
                            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                                <MessageThread
                                    conversation={activeConversation}
                                    showContextPanel={showContextPanel}
                                    onToggleContext={() => {
                                        if (window.innerWidth >= 1536) {
                                            setShowContextPanel((prev) => !prev);
                                        } else {
                                            setMobileView((view) => view === 'context' ? 'thread' : 'context');
                                        }
                                    }}
                                />
                            </div>

                            <div className="bg-white dark:bg-slate-900 shrink-0">
                                <ReplyComposer
                                    conversation={activeConversation}
                                    shipment={activeConversation.activeShipment}
                                    draftText={draftText}
                                    onDraftChange={setDraftText}
                                />
                            </div>
                        </>
                    ) : (
                        <div className="flex-1 flex items-center justify-center p-6">
                            <EmptyStateV2
                                icon="support_agent"
                                title={isRTL ? 'مركز دعم العملاء الموحد' : 'Target Logistics Support Center'}
                                description={
                                    isRTL
                                        ? 'اختر محادثة من القائمة للرد على استفسارات العملاء ومتابعة الشحنات.'
                                        : 'Select a conversation from the list to respond to inquiries and track active waybills.'
                                }
                                actionLabel={
                                    conversations.length > 0
                                        ? isRTL
                                            ? 'فتح أول محادثة'
                                            : 'Open First Conversation'
                                        : undefined
                                }
                                onAction={
                                    conversations.length > 0
                                        ? () => handleSelectConversation(conversations[0])
                                        : undefined
                                }
                            />
                        </div>
                    )}
                </div>

                {/* Pane 3: Customer Context */}
                {activeConversation && (showContextPanel || mobileView === 'context') && (
                    <div
                        className={`w-full lg:w-76 2xl:w-80 shrink-0 h-full bg-white dark:bg-slate-900 overflow-hidden ${
                            mobileView === 'context' ? 'flex flex-col' : 'hidden 2xl:flex 2xl:flex-col'
                        } ${mobileView === 'context' ? 'lg:absolute lg:z-30 lg:inset-y-0 lg:end-0 lg:shadow-2xl 2xl:static 2xl:shadow-none' : ''}`}
                    >
                        <div className="hidden lg:flex 2xl:hidden items-center justify-between px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 shrink-0">
                            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                                {isRTL ? 'سياق العميل والشحنات' : 'Customer & Shipments'}
                            </span>
                            <button
                                type="button"
                                onClick={() => setMobileView('thread')}
                                aria-label={isRTL ? 'إغلاق تفاصيل الشحنة' : 'Close shipment details'}
                                className="inline-flex items-center justify-center w-7 h-7 rounded-lg hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                            >
                                <span className="material-symbols-outlined text-base" aria-hidden="true">close</span>
                            </button>
                        </div>
                        <CustomerContextPanel
                            conversation={activeConversation}
                            shipment={activeConversation.activeShipment}
                            onSelectQuickReply={handleQuickReply}
                            compactHeader
                        />
                    </div>
                )}
            </div>
        </div>
    );
};

export default SupportCenterV2Page;
