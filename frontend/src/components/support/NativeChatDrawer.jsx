import React, { useState, useEffect, useCallback, useRef } from 'react';
import PropTypes from 'prop-types';
import { Link, useLocation } from 'react-router-dom';
import { useLanguage } from '../../context/LanguageContext';
import { useSupportChat } from '../../context/SupportChatContext';
import { MessageThread } from './MessageThread';
import { ReplyComposer } from './ReplyComposer';
import { CustomerContextPanel } from './CustomerContextPanel';

export const NativeChatDrawer = ({
    isOpen,
    onClose,
    phone,
    recipientName,
    trackingNumber,
    chatwootConversationId,
    conversationId,
    accountId,
    shipment,
    title,
    initialParty = null
}) => {
    const { isRTL } = useLanguage();
    const location = useLocation();
    const isV2Route = location.pathname.includes('-v2') || location.pathname.includes('/v2');
    const {
        activeConversation,
        activePartyRole,
        shipmentParties,
        pendingDraftConversation,
        conversationError,
        selectConversation,
        loadShipmentConversations,
        loadConversationByTrackingNumber,
        loadConversationByPhone
    } = useSupportChat();

    const [activeTab, setActiveTab] = useState('chat'); // 'chat' | 'context'
    const [draftText, setDraftText] = useState('');
    const [localLoading, setLocalLoading] = useState(false);
    const [legacyViewMode, setLegacyViewMode] = useState('legacy'); // 'legacy' | 'active'
    const dialogRef = useRef(null);
    const previousActiveElementRef = useRef(null);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    const effectiveConversationId = chatwootConversationId || conversationId || null;
    const effectiveTrackingNumber = trackingNumber || shipment?.trackingNumber || null;
    const effectivePhone = phone || shipment?.origin?.phone || shipment?.destination?.phone || shipment?.customerPhone || '';
    const displayName = recipientName || shipment?.origin?.contactPerson || shipment?.destination?.contactPerson || shipment?.customerName || title || 'Customer';
    const effectiveAccountId = accountId || shipmentParties?.accountId || '1';
    const currentPartyRole = activePartyRole || initialParty || shipmentParties?.defaultRole || 'sender';
    const activePartySummary = shipmentParties?.[currentPartyRole] || pendingDraftConversation?.party || null;
    const headerDisplayName = activePartySummary?.name || activeConversation?.contact?.name || displayName;
    const headerPhone = activePartySummary?.phone || activePartySummary?.phoneMasked || activeConversation?.contact?.phone || effectivePhone;

    useEffect(() => {
        setLegacyViewMode('legacy');
    }, [pendingDraftConversation?.legacyConversationId, currentPartyRole, effectiveTrackingNumber]);

    // Auto-bind / select conversation when drawer opens
    const initDrawerConversation = useCallback(async () => {
        if (!isOpen) return;
        setLocalLoading(true);
        try {
            if (effectiveTrackingNumber && typeof loadShipmentConversations === 'function') {
                loadShipmentConversations(effectiveTrackingNumber);
            }
            if (effectiveConversationId && !initialParty) {
                const parsedId = String(effectiveConversationId).startsWith('local:')
                    ? effectiveConversationId
                    : Number(effectiveConversationId);
                await selectConversation(parsedId);
            } else if (effectiveTrackingNumber) {
                await loadConversationByTrackingNumber(
                    effectiveTrackingNumber,
                    initialParty ? { role: initialParty } : undefined
                );
            } else if (effectivePhone) {
                await loadConversationByPhone(effectivePhone, { trackingNumber: effectiveTrackingNumber });
            }
        } catch (err) {
            console.error('[NativeChatDrawer] init error:', err);
        } finally {
            setLocalLoading(false);
        }
    }, [
        isOpen,
        effectiveConversationId,
        effectiveTrackingNumber,
        effectivePhone,
        initialParty,
        selectConversation,
        loadShipmentConversations,
        loadConversationByTrackingNumber,
        loadConversationByPhone
    ]);

    useEffect(() => {
        initDrawerConversation();
    }, [initDrawerConversation]);

    const handleSwitchParty = useCallback(async (role) => {
        if (!effectiveTrackingNumber || !role) return;
        setLocalLoading(true);
        try {
            await loadConversationByTrackingNumber(effectiveTrackingNumber, { role });
        } catch (err) {
            console.error('[NativeChatDrawer] switch party error:', err);
        } finally {
            setLocalLoading(false);
        }
    }, [effectiveTrackingNumber, loadConversationByTrackingNumber]);

    // Keep keyboard focus inside the drawer and return it to the opener on close.
    // Stabilize onClose via ref so parent re-renders never steal focus while typing.
    useEffect(() => {
        if (!isOpen) return;
        previousActiveElementRef.current = document.activeElement;
        const previousOverflow = document.body.style.overflow;
        const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        const focusTimer = setTimeout(() => {
            dialogRef.current?.querySelector('[data-testid="native-chat-drawer-close-btn"]')?.focus();
        }, 0);

        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation?.();
                onCloseRef.current?.();
                return;
            }
            if (e.key === 'Tab' && dialogRef.current) {
                const focusables = Array.from(dialogRef.current.querySelectorAll(focusableSelector))
                    .filter((element) => element.getAttribute('aria-hidden') !== 'true');
                if (focusables.length === 0) {
                    e.preventDefault();
                    return;
                }
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (e.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && (document.activeElement === last || !dialogRef.current.contains(document.activeElement))) {
                    e.preventDefault();
                    first.focus();
                }
            }
        };
        window.addEventListener('keydown', handleKeyDown, true);
        document.body.style.overflow = 'hidden';
        return () => {
            clearTimeout(focusTimer);
            window.removeEventListener('keydown', handleKeyDown, true);
            document.body.style.overflow = previousOverflow;
            previousActiveElementRef.current?.focus?.();
        };
    }, [isOpen]);

    if (!isOpen) return null;

    return (
        <div
            ref={dialogRef}
            data-testid="native-chat-drawer"
            className="fixed inset-0 z-50 flex justify-end"
            role="dialog"
            aria-modal="true"
            aria-labelledby="native-chat-drawer-title"
        >
            {/* Backdrop */}
            <div
                data-testid="native-chat-drawer-backdrop"
                className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs transition-opacity"
                onClick={onClose}
                aria-hidden="true"
            />

            {/* Slide-over Container (Zero iframes) */}
            <div className="relative w-full max-w-xl lg:max-w-2xl bg-white dark:bg-slate-900 h-full shadow-2xl z-10 flex flex-col border-s border-slate-200 dark:border-slate-800">
                {/* Drawer Header */}
                <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm shrink-0">
                    <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0 border border-primary/20">
                            <span className="material-symbols-outlined text-xl">support_agent</span>
                        </div>
                        <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                                <h2
                                    id="native-chat-drawer-title"
                                    className="font-black text-sm text-slate-900 dark:text-white truncate"
                                >
                                    {headerDisplayName}
                                </h2>
                                {effectiveTrackingNumber && (
                                    <span
                                        dir="ltr"
                                        className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-primary/10 text-primary border border-primary/20"
                                    >
                                        {effectiveTrackingNumber}
                                    </span>
                                )}
                            </div>
                            {headerPhone && (
                                <p dir="ltr" className="font-mono text-xs text-slate-500 dark:text-slate-400 font-semibold truncate">
                                    {headerPhone}
                                </p>
                            )}
                        </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                        {/* Open directly in external Inbox (inbox.mawthook.io) */}
                        <a
                            href={
                                activeConversation?.id && !String(activeConversation.id).startsWith('local:')
                                    ? `https://inbox.mawthook.io/app/accounts/${effectiveAccountId}/conversations/${activeConversation.id}`
                                    : pendingDraftConversation?.legacyConversationId
                                        ? `https://inbox.mawthook.io/app/accounts/${effectiveAccountId}/conversations/${pendingDraftConversation.legacyConversationId}`
                                        : headerPhone
                                            ? `https://inbox.mawthook.io/app/accounts/${effectiveAccountId}/contacts?page=1&search=${encodeURIComponent(headerPhone)}`
                                            : 'https://inbox.mawthook.io'
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid="native-chat-drawer-external-chatwoot-btn"
                            className="inline-flex items-center justify-center h-8 px-2.5 gap-1 rounded-xl border border-primary/30 bg-primary/5 text-primary hover:bg-primary hover:text-white font-bold transition-colors"
                            title={isRTL ? 'فتح في منصة Inbox (inbox.mawthook.io)' : 'Open in Inbox (inbox.mawthook.io)'}
                        >
                            <span className="material-symbols-outlined text-sm">forum</span>
                            <span className="hidden sm:inline text-[11px]">Inbox</span>
                        </a>

                        {/* Open in full Support Center button */}
                        {activeConversation?.id && (
                            <Link
                                to={isV2Route ? `/support-v2/${activeConversation.id}` : `/support/${activeConversation.id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                data-testid="native-chat-drawer-open-full-btn"
                                className="inline-flex items-center justify-center h-8 w-8 rounded-xl text-primary hover:bg-primary/10 transition-colors"
                                title={isRTL ? 'فتح في مركز الدعم الكامل' : 'Open in full Support Center'}
                            >
                                <span className="material-symbols-outlined text-base">open_in_new</span>
                            </Link>
                        )}

                        {/* Close button */}
                        <button
                            type="button"
                            data-testid="native-chat-drawer-close-btn"
                            onClick={onClose}
                            className="inline-flex items-center justify-center h-8 w-8 rounded-xl text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
                            aria-label="Close"
                        >
                            <span className="material-symbols-outlined text-lg">close</span>
                        </button>
                    </div>
                </div>

                {/* Party Segmented Switcher (Shipper | Receiver) when trackingNumber is present */}
                {effectiveTrackingNumber && (
                    <div
                        data-testid="party-switcher"
                        className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80 flex items-center justify-between gap-2 flex-wrap shrink-0"
                    >
                        <div className="inline-flex items-center p-0.5 rounded-xl bg-slate-200/70 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 gap-0.5 w-full sm:w-auto">
                            {['sender', 'receiver'].map((role) => {
                                const party = shipmentParties?.[role];
                                const fallbackName = role === 'sender'
                                    ? (shipment?.origin?.contactPerson || (isRTL ? 'المرسل' : 'Shipper'))
                                    : (shipment?.destination?.contactPerson || (isRTL ? 'المستلم' : 'Receiver'));
                                const partyName = party?.name || fallbackName;
                                const partyPhone = party?.phoneMasked || party?.phone || (role === 'sender' ? shipment?.origin?.phone : shipment?.destination?.phone) || '';
                                const isActive = currentPartyRole === role;
                                const hasThread = Boolean(party?.exists && party?.conversationId);
                                return (
                                    <button
                                        key={role}
                                        type="button"
                                        data-testid={`party-tab-${role}`}
                                        aria-pressed={isActive}
                                        onClick={() => handleSwitchParty(role)}
                                        className={`flex-1 sm:flex-initial inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer min-w-0 ${
                                            isActive
                                                ? 'bg-white dark:bg-slate-900 text-primary shadow-xs border border-primary/20'
                                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                                        }`}
                                    >
                                        <span className="uppercase tracking-wider text-[10px] opacity-80 shrink-0">
                                            {role === 'sender' ? (isRTL ? 'المرسل' : 'Shipper') : (isRTL ? 'المستلم' : 'Receiver')}
                                        </span>
                                        <span className="truncate max-w-[100px]">{partyName}</span>
                                        {partyPhone && (
                                            <span dir="ltr" className="hidden md:inline font-mono text-[10px] opacity-70 shrink-0">
                                                {partyPhone}
                                            </span>
                                        )}
                                        <span
                                            className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold shrink-0 ${
                                                hasThread
                                                    ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                                    : 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                                            }`}
                                        >
                                            {hasThread
                                                ? `#${party.conversationId}`
                                                : party?.legacyConversationId
                                                    ? `#${party.legacyConversationId} (Inbox 1)`
                                                    : (isRTL ? 'جديد' : 'New')}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>

                        {shipmentParties?.sameContact && (
                            <span
                                data-testid="same-contact-badge"
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800/60"
                            >
                                <span className="material-symbols-outlined text-xs">link</span>
                                <span>{isRTL ? 'نفس جهة الاتصال' : 'Same contact'}</span>
                            </span>
                        )}
                    </div>
                )}

                {/* Subheader: Tab Switcher (Chat vs Logistics Info) */}
                <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 flex items-center justify-between gap-2 flex-wrap shrink-0">
                    <div className="inline-flex items-center p-0.5 rounded-xl bg-slate-200/70 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700">
                        <button
                            type="button"
                            data-testid="native-chat-drawer-tab-chat"
                            onClick={() => setActiveTab('chat')}
                            aria-pressed={activeTab === 'chat'}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                                activeTab === 'chat'
                                    ? 'bg-primary text-white shadow-xs'
                                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                            }`}
                        >
                            <span className="material-symbols-outlined text-xs">chat</span>
                            <span>{isRTL ? 'المحادثة الحية' : 'Live Chat'}</span>
                        </button>

                        <button
                            type="button"
                            data-testid="native-chat-drawer-tab-context"
                            onClick={() => setActiveTab('context')}
                            aria-pressed={activeTab === 'context'}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                                activeTab === 'context'
                                    ? 'bg-primary text-white shadow-xs'
                                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                            }`}
                        >
                            <span className="material-symbols-outlined text-xs">local_shipping</span>
                            <span>{isRTL ? 'بيانات الشحنة والعميل' : 'Logistics & Actions'}</span>
                        </button>
                    </div>

                    {activeConversation?.id && (
                        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            #{activeConversation.id}
                        </span>
                    )}
                </div>

                {/* Drawer Body */}
                <div className="flex-1 flex flex-col overflow-hidden relative bg-white dark:bg-slate-900">
                    {conversationError && (
                        <div
                            data-testid="native-chat-drawer-error"
                            className="px-4 py-2 bg-rose-50 dark:bg-rose-950/40 border-b border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-2 shrink-0"
                        >
                            <span className="material-symbols-outlined text-sm shrink-0">error</span>
                            <span>{conversationError}</span>
                        </div>
                    )}
                    {localLoading ? (
                        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                            <span className="inline-block w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin mb-2" />
                            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                                {isRTL ? 'جاري ربط واسترجاع محادثة الشحنة...' : 'Connecting live shipment chat thread...'}
                            </p>
                        </div>
                    ) : activeTab === 'chat' ? (
                        (() => {
                            const isLazyDraft = Boolean(pendingDraftConversation && !activeConversation);
                            const hasLegacyInbox = Boolean(isLazyDraft && pendingDraftConversation?.legacyConversationId);
                            const showingLegacyHistory = hasLegacyInbox && legacyViewMode === 'legacy';
                            const composerConversation = activeConversation || (isLazyDraft ? {
                                id: null,
                                isDraft: true,
                                trackingNumber: pendingDraftConversation.trackingNumber,
                                partyRole: pendingDraftConversation.partyRole,
                                contact: {
                                    name: pendingDraftConversation.party?.name || headerDisplayName,
                                    phone: pendingDraftConversation.party?.phone || headerPhone,
                                    role: pendingDraftConversation.partyRole
                                },
                                activeShipment: { trackingNumber: effectiveTrackingNumber },
                                channelCapabilities: {
                                    has24hWindow: true,
                                    supportsMetaTemplates: true,
                                    isReadOnly: false
                                }
                            } : {
                                id: effectiveConversationId || 0,
                                contact: { name: headerDisplayName, phone: headerPhone },
                                activeShipment: { trackingNumber: effectiveTrackingNumber }
                            });

                            return (
                                <div className="flex-1 flex flex-col h-full overflow-hidden">
                                    {/* Message Thread or Legacy Inbox 1 / Lazy Empty State */}
                                    <div
                                        data-testid="native-chat-drawer-thread"
                                        className="flex-1 overflow-y-auto flex flex-col"
                                    >
                                        {showingLegacyHistory ? (
                                            <>
                                                <div
                                                    data-testid="legacy-inbox-banner"
                                                    className="px-4 py-2 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs font-semibold flex items-center justify-between gap-2 flex-wrap shrink-0"
                                                >
                                                    <div className="flex items-center gap-2 min-w-0">
                                                        <span className="material-symbols-outlined text-sm shrink-0">history</span>
                                                        <span>
                                                            {isRTL
                                                                ? `سجل أرشيفي من Inbox #1 (#${pendingDraftConversation.legacyConversationId}، للقراءة فقط).`
                                                                : `Archived Inbox #1 history (#${pendingDraftConversation.legacyConversationId}, read-only).`}
                                                        </span>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        data-testid="switch-to-active-inbox-btn"
                                                        onClick={() => setLegacyViewMode('active')}
                                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary text-white hover:bg-primary/90 text-[11px] font-bold transition-colors cursor-pointer shrink-0"
                                                    >
                                                        <span>{isRTL ? 'التبديل إلى صندوق الوارد النشط #2' : 'Switch to Active Inbox #2'}</span>
                                                    </button>
                                                </div>
                                                <MessageThread
                                                    conversation={pendingDraftConversation.legacyConversation || {
                                                        id: pendingDraftConversation.legacyConversationId,
                                                        contact: { name: headerDisplayName, phone: headerPhone },
                                                        activeShipment: { trackingNumber: effectiveTrackingNumber }
                                                    }}
                                                />
                                            </>
                                        ) : isLazyDraft ? (
                                            <>
                                                {hasLegacyInbox && (
                                                    <div className="px-4 py-1.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
                                                        <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                                            {isRTL ? 'بدء محادثة جديدة على Inbox #2' : 'New conversation on Active Inbox #2'}
                                                        </span>
                                                        <button
                                                            type="button"
                                                            data-testid="view-legacy-inbox-btn"
                                                            onClick={() => setLegacyViewMode('legacy')}
                                                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-[11px] font-bold transition-colors cursor-pointer"
                                                        >
                                                            <span className="material-symbols-outlined text-xs">history</span>
                                                            <span>
                                                                {isRTL
                                                                    ? `عرض أرشيف صندوق الوارد #1 (#${pendingDraftConversation.legacyConversationId})`
                                                                    : `View Archived Inbox #1 (#${pendingDraftConversation.legacyConversationId})`}
                                                            </span>
                                                        </button>
                                                    </div>
                                                )}
                                                <div
                                                    data-testid="lazy-empty-thread-state"
                                                    className="flex-1 flex flex-col items-center justify-center p-8 text-center text-slate-500 dark:text-slate-400"
                                                >
                                                    <div className="w-14 h-14 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-center justify-center mb-3 text-amber-600 dark:text-amber-400">
                                                        <span className="material-symbols-outlined text-2xl">add_comment</span>
                                                    </div>
                                                    <h3 className="font-bold text-sm text-slate-900 dark:text-white">
                                                        {isRTL
                                                            ? `بدء محادثة جديدة مع ${pendingDraftConversation.partyRole === 'sender' ? 'المرسل' : 'المستلم'}`
                                                            : `Start conversation with ${pendingDraftConversation.partyRole === 'sender' ? 'Shipper' : 'Receiver'}`}
                                                    </h3>
                                                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mt-1">
                                                        {isRTL
                                                            ? 'لا توجد محادثة سابقة لهذا الطرف بعد. أرسل قالب ميتا معتمداً أو احفظ ملاحظة داخلية لإنشاء المحادثة.'
                                                            : 'No Inbox thread exists yet for this party. Send an approved Meta template or save an internal note to create and link the thread.'}
                                                    </p>
                                                </div>
                                            </>
                                        ) : (
                                            <MessageThread conversation={composerConversation} />
                                        )}
                                    </div>

                                    {/* Reply Composer or Disabled Legacy Footer */}
                                    <div
                                        data-testid="native-chat-drawer-composer"
                                        className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0"
                                    >
                                        {showingLegacyHistory ? (
                                            <div
                                                data-testid="legacy-composer-disabled"
                                                className="px-4 py-3 bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between gap-3 flex-wrap"
                                            >
                                                <div className="flex items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
                                                    <span className="material-symbols-outlined text-base text-amber-600 dark:text-amber-400">lock</span>
                                                    <span>
                                                        {isRTL
                                                            ? 'المحادثة معطلة على أرشيف Inbox #1. انتقل إلى Inbox #2 النشط لإرسال قالب.'
                                                            : 'Chat is disabled on archived Inbox #1. Switch to active Inbox #2 to send a template.'}
                                                    </span>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => setLegacyViewMode('active')}
                                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-primary text-white hover:bg-primary/90 text-xs font-bold transition-colors cursor-pointer shrink-0"
                                                >
                                                    <span>{isRTL ? 'التبديل إلى صندوق الوارد النشط #2' : 'Switch to Active Inbox #2'}</span>
                                                </button>
                                            </div>
                                        ) : (
                                            <ReplyComposer
                                                conversation={composerConversation}
                                                shipment={shipment || activeConversation?.activeShipment || { trackingNumber: effectiveTrackingNumber }}
                                                draftText={draftText}
                                                onDraftChange={setDraftText}
                                            />
                                        )}
                                    </div>
                                </div>
                            );
                        })()
                    ) : (
                        /* Logistics Context Tab */
                        <div className="flex-1 overflow-y-auto">
                            <CustomerContextPanel
                                conversation={activeConversation || {
                                    id: effectiveConversationId || 0,
                                    contact: { name: headerDisplayName, phone: headerPhone },
                                    activeShipment: { trackingNumber: effectiveTrackingNumber }
                                }}
                                shipment={shipment || activeConversation?.activeShipment || { trackingNumber: effectiveTrackingNumber }}
                                onSelectQuickReply={(text) => {
                                    setDraftText(text);
                                    setActiveTab('chat');
                                }}
                            />
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

NativeChatDrawer.propTypes = {
    isOpen: PropTypes.bool.isRequired,
    onClose: PropTypes.func.isRequired,
    phone: PropTypes.string,
    recipientName: PropTypes.string,
    trackingNumber: PropTypes.string,
    chatwootConversationId: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
    conversationId: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
    accountId: PropTypes.string,
    shipment: PropTypes.object,
    title: PropTypes.string,
    initialParty: PropTypes.oneOf(['sender', 'receiver'])
};

export default NativeChatDrawer;
