import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../../context/LanguageContext';
import { useSupportChat } from '../../context/SupportChatContext';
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
        loadingConversations,
        sseStatus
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

    const sseBadgeLabel = sseStatus === 'connected'
        ? (isRTL ? 'بث مباشر' : 'Live')
        : sseStatus === 'polling'
            ? (isRTL ? 'مزامنة صامتة' : 'Sync')
            : (isRTL ? 'إعادة الاتصال' : 'Reconnecting');

    const sseDotClass = sseStatus === 'connected'
        ? 'bg-emerald-500'
        : sseStatus === 'polling'
            ? 'bg-sky-500'
            : 'bg-amber-500 animate-pulse';

    return (
        <div
            data-testid="support-center-v2-page"
            className="w-full h-[calc(100vh-64px)] min-h-0 flex flex-col bg-slate-50 dark:bg-slate-950 overflow-hidden"
        >
            {syncError && (
                <div className="px-4 pt-2 shrink-0">
                    <ErrorBannerV2
                        message={syncError}
                        onRetry={handleRefresh}
                        isRetrying={loadingConversations}
                    />
                </div>
            )}

            {/* Compact navigation for phones & tablets (< lg); desktop uses 3-pane layout */}
            <div className="lg:hidden px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2 shrink-0">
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
                <button
                    type="button"
                    onClick={handleRefresh}
                    disabled={loadingConversations}
                    aria-label={isRTL ? 'تحديث المحادثات' : 'Refresh conversations'}
                    className="inline-flex items-center justify-center h-8 w-8 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer disabled:opacity-50 shrink-0"
                >
                    <span className={`material-symbols-outlined text-sm ${loadingConversations ? 'animate-spin' : ''}`} aria-hidden="true">refresh</span>
                </button>
            </div>

            {/* Full-height 3-pane workspace: Conversations (left) · Thread & Composer (center) · Context (right on xl+) */}
            <div className="relative flex-1 flex min-h-0 overflow-hidden">
                {/* Pane 1: Conversations */}
                <div
                    data-testid="pane-conversations"
                    className={`w-full lg:w-72 xl:w-80 shrink-0 h-full border-e border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ${
                        mobileView === 'list' ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'
                    }`}
                >
                    <ConversationList onSelectConversation={handleSelectConversation} />
                </div>

                {/* Pane 2: Thread & Composer */}
                <div
                    data-testid="pane-thread"
                    className={`flex-1 min-w-0 flex-col h-full overflow-hidden bg-white dark:bg-slate-950 ${
                        mobileView === 'thread' ? 'flex' : 'hidden lg:flex'
                    }`}
                >
                    {activeConversation ? (
                        <>
                            {/* Slim Workspace Toolbar (replaces redundant V2 banner) */}
                            <div className="hidden lg:flex items-center justify-between gap-2 px-3 py-1 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/90 shrink-0">
                                <div className="flex items-center gap-2 min-w-0">
                                    <button
                                        type="button"
                                        data-testid="support-v2-refresh-btn"
                                        onClick={handleRefresh}
                                        disabled={loadingConversations}
                                        aria-label={isRTL ? 'تحديث المحادثات' : 'Refresh conversations'}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                                    >
                                        <span className={`material-symbols-outlined text-xs ${loadingConversations ? 'animate-spin' : ''}`} aria-hidden="true">refresh</span>
                                        <span>{isRTL ? 'تحديث' : 'Refresh'}</span>
                                    </button>
                                    <span
                                        data-testid="support-v2-sse-status"
                                        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold text-slate-500 dark:text-slate-400 bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700"
                                    >
                                        <span className={`w-1.5 h-1.5 rounded-full ${sseDotClass}`} />
                                        <span>{sseBadgeLabel}</span>
                                    </span>
                                </div>

                                <div className="flex items-center gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => setMobileView((view) => view === 'context' ? 'thread' : 'context')}
                                        aria-pressed={mobileView === 'context'}
                                        className="xl:hidden inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
                                    >
                                        <span className="material-symbols-outlined text-sm" aria-hidden="true">local_shipping</span>
                                        <span>{mobileView === 'context'
                                            ? isRTL ? 'إخفاء الشحنات' : 'Hide shipments'
                                            : isRTL ? 'عرض الشحنات' : 'Shipments'}</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setShowContextPanel((prev) => !prev)}
                                        aria-pressed={showContextPanel}
                                        className="hidden xl:inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer"
                                    >
                                        <span className="material-symbols-outlined text-sm" aria-hidden="true">
                                            {showContextPanel ? 'side_navigation' : 'dock_to_right'}
                                        </span>
                                        <span>{showContextPanel
                                            ? isRTL ? 'إخفاء الشحنات' : 'Hide shipments'
                                            : isRTL ? 'إظهار الشحنات' : 'Show shipments'}</span>
                                    </button>
                                </div>
                            </div>

                            <div className="flex-1 min-h-[240px] flex flex-col overflow-hidden">
                                <MessageThread
                                    conversation={activeConversation}
                                    onToggleContext={() => setMobileView((view) => view === 'context' ? 'thread' : 'context')}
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
                        <div className="flex-1 flex flex-col min-h-0">
                            <div className="hidden lg:flex items-center justify-between px-3 py-1.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/90 shrink-0">
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                                    <span className={`w-1.5 h-1.5 rounded-full ${sseDotClass}`} />
                                    <span>{sseBadgeLabel}</span>
                                </span>
                                <button
                                    type="button"
                                    data-testid="support-v2-refresh-btn"
                                    onClick={handleRefresh}
                                    disabled={loadingConversations}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                                >
                                    <span className={`material-symbols-outlined text-xs ${loadingConversations ? 'animate-spin' : ''}`} aria-hidden="true">refresh</span>
                                    <span>{isRTL ? 'تحديث' : 'Refresh'}</span>
                                </button>
                            </div>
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
                        </div>
                    )}
                </div>

                {/* Pane 3: Customer Context */}
                {activeConversation && (showContextPanel || mobileView === 'context') && (
                    <div
                        data-testid="pane-context"
                        className={`w-full lg:w-80 xl:w-80 shrink-0 h-full border-s border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-y-auto ${
                            mobileView === 'context' ? 'flex flex-col' : 'hidden xl:flex xl:flex-col'
                        } ${mobileView === 'context' ? 'lg:absolute lg:z-30 lg:inset-y-0 lg:end-0 lg:shadow-2xl xl:static xl:shadow-none' : ''}`}
                    >
                        <div className="hidden lg:flex xl:hidden absolute z-10 top-2 end-2">
                            <button
                                type="button"
                                onClick={() => setMobileView('thread')}
                                aria-label={isRTL ? 'إغلاق تفاصيل الشحنة' : 'Close shipment details'}
                                className="inline-flex items-center justify-center w-9 h-9 rounded-full bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shadow"
                            >
                                <span className="material-symbols-outlined text-lg" aria-hidden="true">close</span>
                            </button>
                        </div>
                        <CustomerContextPanel
                            conversation={activeConversation}
                            shipment={activeConversation.activeShipment}
                            onSelectQuickReply={handleQuickReply}
                        />
                    </div>
                )}
            </div>
        </div>
    );
};

export default SupportCenterV2Page;
