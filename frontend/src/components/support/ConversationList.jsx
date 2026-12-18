import React from 'react';
import PropTypes from 'prop-types';
import { useLanguage } from '../../context/LanguageContext';
import { useSupportChat } from '../../context/SupportChatContext';
import { getChannelMeta } from './channelMeta';

const LABEL_OPTIONS = [
    { value: '', labelEn: 'All Labels', labelAr: 'جميع التصنيفات' },
    { value: 'role_both', labelEn: 'Role: Both', labelAr: 'الطرفين (مرسل ومستلم)' },
    { value: 'sender', labelEn: 'Role: Sender', labelAr: 'المرسل' },
    { value: 'receiver', labelEn: 'Role: Receiver', labelAr: 'المستلم' },
    { value: 'customs_hold', labelEn: 'Customs Hold', labelAr: 'احتجاز جمركي' },
    { value: 'cod_due', labelEn: 'COD Due', labelAr: 'تحصيل عند الاستلام' },
    { value: 'out_for_delivery', labelEn: 'Out for Delivery', labelAr: 'خرج للتوصيل' },
    { value: 'payment_pending', labelEn: 'Payment Pending', labelAr: 'في انتظار الدفع' }
];

export const ConversationList = ({ onSelectConversation, onRefresh }) => {
    const { isRTL } = useLanguage();
    const {
        inboxes = [],
        conversations,
        activeConversation,
        selectConversation,
        filters,
        setFilters,
        loadingConversations
    } = useSupportChat();

    const activeInbox = inboxes.find((item) => String(item.id) === String(filters.inboxId || ''));

    const handleSelect = (conv) => {
        selectConversation(conv);
        onSelectConversation?.(conv);
    };

    const handleStatusTab = (status) => {
        setFilters(prev => ({ ...prev, status }));
    };

    const handleLabelChange = (e) => {
        const value = e.target.value;
        setFilters(prev => ({ ...prev, label: value }));
    };

    const handleSearchChange = (e) => {
        const value = e.target.value;
        setFilters(prev => ({ ...prev, search: value }));
    };

    const handleUnreadToggle = () => {
        setFilters(prev => ({ ...prev, unread: !prev.unread }));
    };

    const formatTime = (isoString) => {
        if (!isoString) return '';
        try {
            const date = new Date(isoString);
            if (Number.isNaN(date.getTime())) return '';
            const now = new Date();
            const isToday = date.toDateString() === now.toDateString();
            const yesterday = new Date(now);
            yesterday.setDate(now.getDate() - 1);
            if (isToday) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            if (date.toDateString() === yesterday.toDateString()) return isRTL ? 'أمس' : 'Yesterday';
            const daysOld = (now.getTime() - date.getTime()) / 86400000;
            if (daysOld < 7 && daysOld >= 0) return date.toLocaleDateString(isRTL ? 'ar' : undefined, { weekday: 'short' });
            return date.toLocaleDateString(isRTL ? 'ar' : undefined, { month: 'short', day: 'numeric' });
        } catch (_) {
            return '';
        }
    };

    return (
        <aside
            data-testid="conversation-list-pane"
            className="w-full min-w-0 shrink-0 border-e border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col h-full"
        >
            {/* Header / Search Controls */}
            <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 space-y-2 bg-white dark:bg-slate-900">
                <div className="flex items-center justify-between gap-2">
                    <div className="flex items-baseline gap-1.5 min-w-0">
                        <h1 className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                            {activeInbox ? activeInbox.name : (isRTL ? 'صندوق الوارد' : 'Inbox')}
                        </h1>
                        <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                            ({conversations.length})
                        </span>
                    </div>
                    {onRefresh && (
                        <button
                            type="button"
                            onClick={onRefresh}
                            disabled={loadingConversations}
                            aria-label={isRTL ? 'تحديث المحادثات' : 'Refresh conversations'}
                            title={isRTL ? 'تحديث المحادثات' : 'Refresh conversations'}
                            className="inline-flex items-center justify-center w-7 h-7 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                        >
                            <span className={`material-symbols-outlined text-base ${loadingConversations ? 'animate-spin' : ''}`} aria-hidden="true">refresh</span>
                        </button>
                    )}
                </div>

                {/* Mobile-only horizontal channel chips */}
                {inboxes.length > 0 && (
                    <div className="flex lg:hidden items-center gap-1 overflow-x-auto pb-0.5">
                        <button
                            type="button"
                            onClick={() => setFilters((prev) => ({ ...prev, inboxId: '' }))}
                            className={`px-2 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-colors ${
                                !filters.inboxId
                                    ? 'bg-primary text-white'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                        >
                            {isRTL ? 'الكل' : 'All'}
                        </button>
                        {inboxes.map((inbox) => {
                            const idStr = String(inbox.id);
                            const isSelectedInbox = String(filters.inboxId || '') === idStr;
                            const meta = getChannelMeta(inbox.channelType);
                            return (
                                <button
                                    key={idStr}
                                    type="button"
                                    onClick={() => setFilters((prev) => ({ ...prev, inboxId: idStr }))}
                                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-colors ${
                                        isSelectedInbox
                                            ? meta.activeBg
                                            : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-xs" aria-hidden="true">{meta.icon}</span>
                                    <span>{inbox.name}</span>
                                    {inbox.isReadOnly && <span className="material-symbols-outlined text-[11px]" aria-hidden="true">lock</span>}
                                </button>
                            );
                        })}
                    </div>
                )}

                {/* Search Bar */}
                <div className="relative">
                    <span className="material-symbols-outlined absolute start-2.5 top-1/2 -translate-y-1/2 text-base text-slate-400 dark:text-slate-500">
                        search
                    </span>
                    <input
                        type="text"
                        data-testid="support-search-input"
                        value={filters.search}
                        onChange={handleSearchChange}
                        aria-label={isRTL ? 'البحث في المحادثات' : 'Search conversations'}
                        placeholder={isRTL ? 'بحث بالاسم، الهاتف، البوليصة، الفاتورة...' : 'Search name, phone, AWB, invoice #...'}
                        className="w-full ps-8 pe-7 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary transition-colors"
                    />
                    {filters.search && (
                        <button
                            type="button"
                            onClick={() => setFilters(prev => ({ ...prev, search: '' }))}
                            aria-label={isRTL ? 'مسح البحث' : 'Clear search'}
                            className="absolute end-1.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center h-5 w-5 rounded-full text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
                        >
                            <span className="material-symbols-outlined text-sm">close</span>
                        </button>
                    )}
                </div>

                {/* Status Tabs */}
                <div className="grid grid-cols-3 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg text-[11px] font-bold w-full border border-slate-200/70 dark:border-slate-700/70">
                    <button
                        type="button"
                        data-testid="status-tab-open"
                        onClick={() => handleStatusTab('open')}
                        aria-pressed={filters.status === 'open'}
                        className={`py-1 px-2 rounded-md text-[11px] font-bold transition-colors ${
                            filters.status === 'open'
                                ? 'bg-primary text-white shadow-xs'
                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                    >
                        {isRTL ? 'المفتوحة' : 'Open'}
                    </button>
                    <button
                        type="button"
                        data-testid="status-tab-resolved"
                        onClick={() => handleStatusTab('resolved')}
                        aria-pressed={filters.status === 'resolved'}
                        className={`py-1 px-2 rounded-md text-[11px] font-bold transition-colors ${
                            filters.status === 'resolved'
                                ? 'bg-primary text-white shadow-xs'
                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                    >
                        {isRTL ? 'المغلقة' : 'Resolved'}
                    </button>
                    <button
                        type="button"
                        data-testid="status-tab-all"
                        onClick={() => handleStatusTab('all')}
                        aria-pressed={filters.status === 'all'}
                        className={`py-1 px-2 rounded-md text-[11px] font-bold transition-colors ${
                            filters.status === 'all'
                                ? 'bg-primary text-white shadow-xs'
                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                    >
                        {isRTL ? 'الكل' : 'All'}
                    </button>
                </div>

                {/* Filter Row: Label Dropdown + Unread Toggle */}
                <div className="flex items-center gap-1.5">
                    <select
                        data-testid="support-label-filter"
                        aria-label={isRTL ? 'تصفية حسب التصنيف' : 'Filter by label'}
                        value={filters.label}
                        onChange={handleLabelChange}
                        className="flex-1 min-w-0 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-2 py-1 text-[11px] font-semibold text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
                    >
                        {LABEL_OPTIONS.map(opt => (
                            <option key={opt.value} value={opt.value}>
                                {isRTL ? opt.labelAr : opt.labelEn}
                            </option>
                        ))}
                    </select>

                    <button
                        type="button"
                        data-testid="support-unread-toggle"
                        onClick={handleUnreadToggle}
                        aria-pressed={filters.unread}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold shrink-0 transition-colors ${
                            filters.unread
                                ? 'bg-primary text-white shadow-xs'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200/80 dark:border-slate-700'
                        }`}
                        title={isRTL ? 'المحادثات غير المقروءة فقط' : 'Unread messages only'}
                    >
                        <span className="material-symbols-outlined text-xs">mark_chat_unread</span>
                        <span>{isRTL ? 'غير مقروءة' : 'Unread'}</span>
                    </button>
                </div>
            </div>

            {/* Conversation Items List */}
            <div className="flex-1 overflow-y-auto divide-y divide-slate-200/80 dark:divide-slate-800" aria-busy={loadingConversations}>
                {loadingConversations && conversations.length > 0 && (
                    <div className="h-0.5 w-full overflow-hidden bg-slate-100 dark:bg-slate-800" aria-label={isRTL ? 'جاري تحديث المحادثات' : 'Updating conversations'}>
                        <div className="h-full w-1/3 animate-pulse bg-primary" />
                    </div>
                )}
                {loadingConversations && conversations.length === 0 ? (
                    <div className="p-8 text-center space-y-2">
                        <span className="inline-block w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                        <p className="text-xs text-slate-500 dark:text-slate-400">{isRTL ? 'جارٍ تحميل المحادثات...' : 'Loading conversations...'}</p>
                    </div>
                ) : conversations.length === 0 ? (
                    <div className="p-8 text-center space-y-2 text-slate-400 dark:text-slate-500">
                        <span className="material-symbols-outlined text-3xl opacity-50">chat_bubble_outline</span>
                        <p className="text-xs font-semibold">{isRTL ? 'لا توجد محادثات مطابقة' : 'No conversations found'}</p>
                        {(filters.search || filters.label || filters.unread || filters.status !== 'open') && (
                            <button
                                type="button"
                                data-testid="support-clear-filters"
                                onClick={() => setFilters((prev) => ({ ...prev, status: 'open', label: '', search: '', unread: false }))}
                                className="mt-2 inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-[11px] font-bold text-primary hover:bg-primary/5"
                            >
                                {isRTL ? 'مسح عوامل التصفية' : 'Clear filters'}
                            </button>
                        )}
                    </div>
                ) : (
                    conversations.map(conv => {
                        const isSelected = activeConversation && String(activeConversation.id) === String(conv.id);
                        const contactName = conv.contact?.name || 'Customer';
                        const initials = contactName.slice(0, 2).toUpperCase();
                        const unread = conv.unreadCount || 0;
                        const channelMeta = getChannelMeta(conv.channelType);
                        const roleLower = String(conv.contact?.role || '').toLowerCase();
                        const dedupedLabels = (conv.labels || []).filter(
                            (lbl) => String(lbl).toLowerCase() !== roleLower
                        );

                        return (
                            <button
                                type="button"
                                key={conv.id}
                                data-testid={`conversation-item-${conv.id}`}
                                onClick={() => handleSelect(conv)}
                                aria-current={isSelected ? 'true' : undefined}
                                className={`w-full text-start font-[inherit] p-2.5 cursor-pointer transition-colors flex items-start gap-2.5 relative focus-visible:z-10 ${
                                    isSelected
                                        ? 'bg-primary/10'
                                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                                }`}
                            >
                                {/* Customer Avatar with Channel Indicator */}
                                <div className="relative shrink-0 mt-0.5">
                                    <div className="w-9 h-9 rounded-xl bg-primary/12 text-primary flex items-center justify-center font-bold text-xs font-mono border border-primary/20">
                                        {initials}
                                    </div>
                                    <span
                                        className={`absolute -bottom-1 -end-1 w-4 h-4 rounded-full ${conv.isReadOnly ? 'bg-amber-500' : channelMeta.dotBg} text-white border-2 border-white dark:border-slate-900 flex items-center justify-center`}
                                        title={conv.inboxName || (isRTL ? channelMeta.labelAr : channelMeta.labelEn)}
                                    >
                                        <span className="material-symbols-outlined text-[9px] leading-none" aria-hidden="true">
                                            {conv.isReadOnly ? 'lock' : channelMeta.icon}
                                        </span>
                                    </span>
                                </div>

                                {/* Content Details */}
                                <div className="min-w-0 flex-1">
                                    <div className="flex items-center justify-between gap-1">
                                        <span className="font-bold text-xs text-slate-900 dark:text-white truncate">
                                            {contactName}
                                        </span>
                                        <span className="text-[11px] text-slate-400 dark:text-slate-500 shrink-0 font-mono">
                                            {formatTime(conv.updatedAt)}
                                        </span>
                                    </div>

                                    {/* Phone & Role */}
                                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 flex-wrap">
                                        {conv.contact?.phone && (
                                            <span className="font-mono truncate" dir="ltr">
                                                {conv.contact.phone}
                                            </span>
                                        )}
                                        {conv.contact?.role && (
                                            <span className="inline-flex items-center px-1.5 py-0 rounded-full text-[10px] uppercase font-mono font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                                {conv.contact.role}
                                            </span>
                                        )}
                                    </div>

                                    {/* Active Shipment Chip if present */}
                                    {(conv.activeShipment?.trackingNumber || conv.activeShipment?.invoiceNumber) && (
                                        <div className="flex items-center gap-1 mt-1 flex-wrap">
                                            {conv.activeShipment.trackingNumber && (
                                                <span className="inline-flex items-center px-1.5 py-0 rounded-full text-[11px] font-mono font-bold border border-primary/30 text-primary bg-primary/5">
                                                    {conv.activeShipment.trackingNumber}
                                                </span>
                                            )}
                                            {conv.activeShipment.invoiceNumber && (
                                                <span
                                                    data-testid={`conversation-invoice-${conv.id}`}
                                                    className="inline-flex items-center px-1.5 py-0 rounded-full text-[10px] font-mono font-semibold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800"
                                                >
                                                    {conv.activeShipment.invoiceNumber}
                                                </span>
                                            )}
                                            {conv.activeShipment.status && (
                                                <span className="inline-flex items-center px-1.5 py-0 rounded-full text-[10px] font-bold uppercase bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800/60">
                                                    {conv.activeShipment.status.replace(/_/g, ' ')}
                                                </span>
                                            )}
                                        </div>
                                    )}

                                    {/* Last Message Snippet */}
                                    <p className="text-xs text-slate-600 dark:text-slate-300 truncate mt-1">
                                        {conv.lastMessage?.isTemplate ? (
                                            <span className="text-primary font-semibold flex items-center gap-1">
                                                <span className="material-symbols-outlined text-[13px]">verified</span>
                                                <span className="truncate">{conv.lastMessage.content || 'Template Message'}</span>
                                            </span>
                                        ) : (
                                            conv.lastMessage?.content || (isRTL ? 'لا توجد رسائل' : 'No messages yet')
                                        )}
                                    </p>

                                    {/* Operational Labels Tags (deduplicated against role) */}
                                    {dedupedLabels.length > 0 && (
                                        <div className="flex flex-wrap gap-1 mt-1">
                                            {dedupedLabels.slice(0, 2).map(lbl => (
                                                <span
                                                    key={lbl}
                                                    className="inline-flex items-center px-1.5 py-0 rounded-full text-[10px] font-mono font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
                                                >
                                                    {lbl}
                                                </span>
                                            ))}
                                            {dedupedLabels.length > 2 && (
                                                <span className="text-[11px] text-slate-400 dark:text-slate-500 font-mono">
                                                    +{dedupedLabels.length - 2}
                                                </span>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {/* Unread Counter Badge */}
                                {unread > 0 && (
                                    <span
                                        data-testid={`unread-badge-${conv.id}`}
                                        className="inline-flex items-center justify-center rounded-full bg-primary text-white text-[11px] font-mono font-bold px-1.5 min-w-[18px] h-4 self-center shrink-0"
                                    >
                                        {unread > 99 ? '99+' : unread}
                                    </span>
                                )}
                            </button>
                        );
                    })
                )}
            </div>
        </aside>
    );
};

ConversationList.propTypes = {
    onSelectConversation: PropTypes.func,
    onRefresh: PropTypes.func
};

export default ConversationList;
