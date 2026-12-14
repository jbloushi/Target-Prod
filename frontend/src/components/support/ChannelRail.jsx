import React from 'react';
import PropTypes from 'prop-types';
import { useLanguage } from '../../context/LanguageContext';
import { useSupportChat } from '../../context/SupportChatContext';
import { getChannelMeta } from './channelMeta';

export const ChannelRail = ({ onRefresh }) => {
    const { isRTL } = useLanguage();
    const {
        inboxes = [],
        conversations = [],
        filters = {},
        setFilters,
        loadingConversations
    } = useSupportChat();

    const selectedInboxId = String(filters.inboxId || '');

    const handleSelectInbox = (inboxId) => {
        setFilters((prev) => ({
            ...prev,
            inboxId: inboxId ? String(inboxId) : ''
        }));
    };

    const unreadByInbox = conversations.reduce((acc, conv) => {
        if (conv.inboxId !== undefined && conv.inboxId !== null && (conv.unreadCount || 0) > 0) {
            const key = String(conv.inboxId);
            acc[key] = (acc[key] || 0) + 1;
        }
        return acc;
    }, {});

    const totalUnread = conversations.reduce((sum, c) => sum + ((c.unreadCount || 0) > 0 ? 1 : 0), 0);

    return (
        <nav
            data-testid="support-channel-rail"
            aria-label={isRTL ? 'قنوات الدعم' : 'Support channels'}
            className="hidden lg:flex flex-col items-center w-12 shrink-0 h-full border-e border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900 py-2 gap-1.5 select-none"
        >
            {/* All Channels button */}
            <button
                type="button"
                data-testid="channel-rail-all"
                onClick={() => handleSelectInbox('')}
                aria-pressed={selectedInboxId === ''}
                title={isRTL ? 'جميع القنوات' : 'All Channels'}
                className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                    selectedInboxId === ''
                        ? 'bg-primary text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800'
                }`}
            >
                <span className="material-symbols-outlined text-[19px]" aria-hidden="true">inbox</span>
                {totalUnread > 0 && selectedInboxId !== '' && (
                    <span className="absolute -top-0.5 -end-0.5 min-w-[14px] h-3.5 px-1 rounded-full bg-primary text-white text-[10px] font-mono font-bold flex items-center justify-center">
                        {totalUnread > 9 ? '9+' : totalUnread}
                    </span>
                )}
            </button>

            {inboxes.length > 0 && (
                <div className="w-6 h-px bg-slate-200 dark:bg-slate-800 my-0.5" aria-hidden="true" />
            )}

            {/* Per-Inbox Channel Icons (all inboxes in Account 1, including read-only/locked) */}
            <div className="flex-1 flex flex-col items-center gap-1.5 overflow-y-auto w-full px-1.5">
                {inboxes.map((inbox) => {
                    const idStr = String(inbox.id);
                    const isActive = selectedInboxId === idStr;
                    const meta = getChannelMeta(inbox.channelType);
                    const unread = unreadByInbox[idStr] || 0;
                    const tooltip = inbox.isReadOnly
                        ? `${inbox.name} (${isRTL ? 'للقراءة فقط — قناة مقفلة' : 'Read-only — Locked'})`
                        : `${inbox.name}${inbox.phoneNumber ? ` · ${inbox.phoneNumber}` : ''}`;

                    const shortTag = inbox.phoneNumber
                        ? String(inbox.phoneNumber).replace(/\D/g, '').slice(-4)
                        : (inbox.name ? inbox.name.slice(0, 4) : `#${idStr}`);

                    return (
                        <button
                            key={idStr}
                            type="button"
                            data-testid={`channel-rail-inbox-${idStr}`}
                            onClick={() => handleSelectInbox(idStr)}
                            aria-pressed={isActive}
                            title={tooltip}
                            className={`relative w-10 py-1.5 rounded-xl flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer shrink-0 ${
                                isActive
                                    ? `${meta.activeBg} shadow-xs`
                                    : inbox.isReadOnly
                                        ? 'text-slate-400 dark:text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-800'
                            }`}
                        >
                            <span className="material-symbols-outlined text-[18px] leading-none" aria-hidden="true">
                                {meta.icon}
                            </span>
                            <span className={`text-[9px] font-mono font-bold leading-none max-w-[36px] truncate ${
                                isActive ? 'text-white/95' : 'text-slate-500 dark:text-slate-400'
                            }`}>
                                {shortTag}
                            </span>

                            {/* Locked indicator for read-only/legacy inboxes */}
                            {inbox.isReadOnly && (
                                <span
                                    className="absolute -bottom-0.5 -end-0.5 w-3.5 h-3.5 rounded-full bg-amber-500 text-white border border-white dark:border-slate-900 flex items-center justify-center"
                                    aria-hidden="true"
                                >
                                    <span className="material-symbols-outlined text-[9px] leading-none">lock</span>
                                </span>
                            )}

                            {/* Unread badge when not locked */}
                            {!inbox.isReadOnly && unread > 0 && !isActive && (
                                <span className="absolute -top-0.5 -end-0.5 min-w-[14px] h-3.5 px-1 rounded-full bg-primary text-white text-[10px] font-mono font-bold flex items-center justify-center">
                                    {unread > 9 ? '9+' : unread}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>

            {/* Bottom Refresh Action */}
            {onRefresh && (
                <button
                    type="button"
                    data-testid="channel-rail-refresh"
                    onClick={onRefresh}
                    disabled={loadingConversations}
                    aria-label={isRTL ? 'تحديث المحادثات' : 'Refresh conversations'}
                    title={isRTL ? 'تحديث المحادثات' : 'Refresh conversations'}
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-200/80 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                >
                    <span className={`material-symbols-outlined text-[18px] ${loadingConversations ? 'animate-spin' : ''}`} aria-hidden="true">
                        refresh
                    </span>
                </button>
            )}
        </nav>
    );
};

ChannelRail.propTypes = {
    onRefresh: PropTypes.func
};

export default ChannelRail;
