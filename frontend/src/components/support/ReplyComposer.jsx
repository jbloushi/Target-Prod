import React, { useState, useEffect } from 'react';
import PropTypes from 'prop-types';
import { useLanguage } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { useSupportChat } from '../../context/SupportChatContext';

const APPROVED_META_TEMPLATES = [
    {
        name: 'customer_inquiry_start',
        fields: [{ key: 'customer', labelEn: 'Customer name', labelAr: 'اسم العميل', defaultValue: 'contact' }, { key: 'shipment', labelEn: 'Shipment number', labelAr: 'رقم الشحنة', defaultValue: 'tracking' }],
        titleEn: 'Customer Support Engagement (General)',
        titleAr: 'بدء استفسار دعم العملاء',
        bodyEn: 'Hello {{1}}, we are contacting you regarding your Target Logistics shipment {{2}}. How can we assist you today?',
        bodyAr: 'مرحباً {{1}}، نتواصل معك بخصوص شحنتك رقم {{2}} مع تارجت للخدمات اللوجستية. كيف يمكننا مساعدتك اليوم؟'
    },
    {
        name: 'location_request_v1',
        fields: [{ key: 'customer', labelEn: 'Customer name', labelAr: 'اسم العميل', defaultValue: 'contact' }, { key: 'shipment', labelEn: 'Shipment number', labelAr: 'رقم الشحنة', defaultValue: 'tracking' }],
        titleEn: 'Request GPS Location Pin (Delivery)',
        titleAr: 'طلب تحديد موقع التوصيل (GPS Pin)',
        bodyEn: 'Hello {{1}}, your shipment {{2}} is out for delivery. Please tap below to confirm your exact delivery map pin location.',
        bodyAr: 'مرحباً {{1}}، شحنتك رقم {{2}} خرجت للتوصيل. يرجى الضغط أدناه لتأكيد موقعك الدقيق على الخريطة.'
    },
    {
        name: 'payment_request_v1',
        fields: [{ key: 'customer', labelEn: 'Customer name', labelAr: 'اسم العميل', defaultValue: 'contact' }, { key: 'shipment', labelEn: 'Shipment number', labelAr: 'رقم الشحنة', defaultValue: 'tracking' }, { key: 'amount', labelEn: 'Amount', labelAr: 'المبلغ', defaultValue: '' }],
        titleEn: 'Payment Request & Checkout Link',
        titleAr: 'رابط دفع وتأكيد الفاتورة',
        bodyEn: 'Hello {{1}}, your invoice for shipment {{2}} is ready (Amount: {{3}}). Please complete payment via our secure portal.',
        bodyAr: 'مرحباً {{1}}، فاتورة شحنتك رقم {{2}} جاهزة بمبلغ {{3}}. يرجى إتمام الدفع عبر البوابة الآمنة.'
    },
    {
        name: 'target_documents_needed',
        fields: [{ key: 'customer', labelEn: 'Customer name', labelAr: 'اسم العميل', defaultValue: 'contact' }, { key: 'shipment', labelEn: 'Shipment number', labelAr: 'رقم الشحنة', defaultValue: 'tracking' }],
        titleEn: 'Customs Documents Required (Civil ID)',
        titleAr: 'طلب مستندات جمركية (البطاقة المدنية)',
        bodyEn: 'Dear {{1}}, customs clearance for shipment {{2}} requires a copy of your Civil ID. Please share a photo or scan.',
        bodyAr: 'عزيزي {{1}}، التخليص الجمركي للشحنة {{2}} يتطلب صورة من البطاقة المدنية. يرجى تزويدنا بها لمتابعة التخليص.'
    },
    {
        name: 'target_shipment_out_for_delivery',
        fields: [{ key: 'customer', labelEn: 'Customer name', labelAr: 'اسم العميل', defaultValue: 'contact' }, { key: 'shipment', labelEn: 'Shipment number', labelAr: 'رقم الشحنة', defaultValue: 'tracking' }, { key: 'courier', labelEn: 'Courier', labelAr: 'المندوب', defaultValue: '' }, { key: 'destination', labelEn: 'Destination', labelAr: 'الوجهة', defaultValue: 'destination' }],
        titleEn: 'Out for Delivery Notice',
        titleAr: 'إشعار الخروج للتوصيل',
        bodyEn: 'Hello {{1}}, parcel {{2}} is with your courier {{3}} and out for delivery today to {{4}}.',
        bodyAr: 'مرحباً {{1}}، طردك رقم {{2}} مع المندوب {{3}} وخرج للتوصيل اليوم إلى {{4}}.'
    },
    {
        name: 'target_delivery_attempt',
        fields: [{ key: 'customer', labelEn: 'Customer name', labelAr: 'اسم العميل', defaultValue: 'contact' }, { key: 'shipment', labelEn: 'Shipment number', labelAr: 'رقم الشحنة', defaultValue: 'tracking' }],
        titleEn: 'Delivery Reschedule Notice',
        titleAr: 'إشعار محاولة تسليم وإعادة جدولة',
        bodyEn: 'Hello {{1}}, we attempted delivery of {{2}} today but could not reach you. Please reply to reschedule delivery.',
        bodyAr: 'مرحباً {{1}}، حاولنا تسليم شحنتك {{2}} اليوم ولم نتمكن من الوصول إليك. يرجى الرد لتحديد موعد جديد.'
    },
    {
        name: 'target_customs_exception_hold',
        fields: [{ key: 'shipment', labelEn: 'Shipment number', labelAr: 'رقم الشحنة', defaultValue: 'tracking' }, { key: 'location', labelEn: 'Customs location', labelAr: 'موقع الجمارك', defaultValue: 'destination' }, { key: 'reason', labelEn: 'Hold reason', labelAr: 'سبب الإيقاف', defaultValue: '' }],
        titleEn: 'Customs Hold Alert',
        titleAr: 'إشعار احتجاز جمركي',
        bodyEn: 'Notice: Shipment {{1}} is currently on hold at customs clearance in {{2}}. Reason: {{3}}.',
        bodyAr: 'تنبيه: الشحنة {{1}} محتجزة حالياً لدى الجمارك في {{2}}. السبب: {{3}}.'
    }
];

const formatDestination = (dest) => {
    if (!dest) return '';
    if (typeof dest === 'string') return dest;
    if (typeof dest === 'object') {
        return [dest.area, dest.city, dest.country].filter(Boolean).join(', ') || dest.address || '';
    }
    return String(dest);
};

export const ReplyComposer = ({
    conversation,
    shipment,
    draftText,
    onDraftChange
}) => {
    const { isRTL } = useLanguage();
    const { user } = useAuth();
    const {
        windowStatus,
        pendingDraftConversation,
        activePartyRole,
        sendMessage,
        sendingMessage
    } = useSupportChat();

    // Mode: 'free' vs 'template'
    const [composerMode, setComposerMode] = useState('free');
    const [freeText, setFreeText] = useState(draftText || '');
    const [isPrivate, setIsPrivate] = useState(false);
    const [selectedTemplateName, setSelectedTemplateName] = useState('customer_inquiry_start');
    const [templateValues, setTemplateValues] = useState({});
    const [showTemplateDetails, setShowTemplateDetails] = useState(false);
    const [sendError, setSendError] = useState(null);

    // Synchronize draftText changes
    useEffect(() => {
        if (typeof draftText === 'string') {
            setFreeText(draftText);
        }
    }, [draftText]);

    const activeConv = conversation;
    const activeShipment = shipment || activeConv?.activeShipment || {};
    const trackingNumber = activeShipment?.trackingNumber || '';
    const customerName = activeConv?.contact?.name || 'Customer';
    const isDraftConversation = Boolean(activeConv?.isDraft || (!activeConv?.id && pendingDraftConversation));
    const composerResetKey = `${activeConv?.id ?? 'draft'}:${activeConv?.partyRole || activePartyRole || ''}`;
    const prevResetKeyRef = React.useRef(composerResetKey);

    // Channel capabilities (default to WhatsApp capabilities when omitted by legacy callers/tests)
    const capabilities = activeConv?.channelCapabilities || {
        has24hWindow: true,
        supportsMetaTemplates: true,
        isReadOnly: Boolean(activeConv?.isReadOnly)
    };
    const isReadOnlyChannel = Boolean(activeConv?.isReadOnly || capabilities.isReadOnly);
    const has24hWindow = capabilities.has24hWindow !== false;
    const supportsMetaTemplates = capabilities.supportsMetaTemplates !== false && !isReadOnlyChannel;
    const canSendFreeText = !isDraftConversation && !isReadOnlyChannel && (!has24hWindow || windowStatus.inside24hWindow);

    // The API exposes configuration state, never the personal token itself.
    const hasChatwootToken = user?.hasChatwootToken === true;

    // Reset composer state when switching conversations or party role
    useEffect(() => {
        if (prevResetKeyRef.current !== composerResetKey) {
            prevResetKeyRef.current = composerResetKey;
            setFreeText(draftText || '');
            setTemplateValues({});
            setSendError(null);
        }
        setShowTemplateDetails(false);
        if (isReadOnlyChannel) {
            setIsPrivate(true);
            setComposerMode('free');
        } else if (isDraftConversation) {
            setComposerMode(supportsMetaTemplates ? 'template' : 'free');
        } else if (!supportsMetaTemplates) {
            setComposerMode('free');
        }
    }, [composerResetKey, draftText, isDraftConversation, isReadOnlyChannel, supportsMetaTemplates]);

    // Public replies require templates after expiry on WhatsApp or on lazy draft threads; private notes remain available.
    useEffect(() => {
        if (isReadOnlyChannel) {
            setIsPrivate(true);
            setComposerMode('free');
            return;
        }
        if ((isDraftConversation || (has24hWindow && !windowStatus.inside24hWindow)) && !isPrivate) {
            setComposerMode(supportsMetaTemplates ? 'template' : 'free');
        }
    }, [has24hWindow, supportsMetaTemplates, isReadOnlyChannel, isDraftConversation, windowStatus.inside24hWindow, isPrivate]);

    if (!activeConv) return null;

    const handleSend = async (e) => {
        e?.preventDefault();
        setSendError(null);

        if (!hasChatwootToken) {
            setSendError(isRTL
                ? 'يلزم وجود رمز Inbox شخصي لحسابك لإرسال الردود. يرجى التواصل مع مسؤول النظام.'
                : 'Inbox Personal Access Token Required: Please ask an admin to configure your credentials in User Management to send replies.'
            );
            return;
        }

        try {
            if (!isPrivate && supportsMetaTemplates && (composerMode === 'template' || isDraftConversation || (has24hWindow && !windowStatus.inside24hWindow))) {
                const tmpl = APPROVED_META_TEMPLATES.find(t => t.name === selectedTemplateName) || APPROVED_META_TEMPLATES[0];
                const params = currentTemplate.fields.map(field => String(templateValuesForCurrent[field.key] || '').trim());

                await sendMessage({
                    content: previewBody,
                    isTemplate: true,
                    templateName: tmpl.name,
                    templateParams: params,
                    language: isRTL ? 'ar' : 'en'
                });
                setShowTemplateDetails(false);
            } else {
                if (!freeText.trim()) return;
                await sendMessage({
                    content: freeText.trim(),
                    isTemplate: false,
                    isPrivate
                });
                setFreeText('');
                onDraftChange?.('');
            }
        } catch (err) {
            console.error('[ReplyComposer] send error:', err);
            setSendError(err.response?.data?.error || err.message || 'Failed to send message');
        }
    };

    const handleKeyDown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend();
        }
    };

    const currentTemplate = APPROVED_META_TEMPLATES.find(t => t.name === selectedTemplateName) || APPROVED_META_TEMPLATES[0];
    const defaultTemplateValue = (field) => {
        if (field.defaultValue === 'contact') return customerName;
        if (field.defaultValue === 'tracking') return trackingNumber;
        if (field.defaultValue === 'destination') return formatDestination(activeShipment?.destination);
        return '';
    };
    const templateValuesForCurrent = Object.fromEntries(currentTemplate.fields.map(field => [
        field.key,
        templateValues[`${currentTemplate.name}:${field.key}`] ?? defaultTemplateValue(field)
    ]));
    const previewBody = (isRTL ? currentTemplate.bodyAr : currentTemplate.bodyEn)
        .replace(/{{(\d+)}}/g, (_, index) => templateValuesForCurrent[currentTemplate.fields[Number(index) - 1]?.key] || `[${currentTemplate.fields[Number(index) - 1]?.labelEn || 'value'}]`);
    const templateValuesComplete = currentTemplate.fields.every(field => String(templateValuesForCurrent[field.key] || '').trim());

    return (
        <div data-testid="reply-composer-pane" className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 space-y-2 shrink-0">
            {/* Missing Agent Token RBAC Guard Alert */}
            {!hasChatwootToken && (
                <div
                    data-testid="no-token-warning"
                    className="p-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 flex items-center gap-2 text-xs font-semibold"
                >
                    <span className="material-symbols-outlined text-base shrink-0">lock</span>
                    <span className="flex-1">
                        {isRTL
                            ? 'يلزم وجود رمز دخول شخصي (Inbox Access Token) لحسابك لإرسال الردود. يرجى التواصل مع مسؤول النظام لتفعيله في إدارة المستخدمين.'
                            : 'Personal Inbox token required to reply: Please contact an administrator to configure your Inbox credentials in User Management to send replies.'}
                    </span>
                </div>
            )}

            {/* Read-only / Locked Channel Alert (e.g., locked WhatsApp Inbox 1) */}
            {isReadOnlyChannel && (
                <div
                    data-testid="readonly-channel-banner"
                    className="px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300 flex items-center gap-2 text-[11px] font-semibold"
                >
                    <span className="material-symbols-outlined text-sm shrink-0">lock</span>
                    <span>
                        {isRTL
                            ? 'هذه القناة مقفلة (للقراءة فقط). يمكنك حفظ ملاحظات داخلية لفريق العمل فقط.'
                            : 'This channel is locked (read-only). Customer replies are disabled; internal staff notes remain available.'}
                    </span>
                </div>
            )}

            {/* Error banner if send failed */}
            {sendError && (
                <div className="p-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs flex items-center justify-between gap-2">
                    <span>{sendError}</span>
                    <button
                        type="button"
                        onClick={() => setSendError(null)}
                        className="inline-flex items-center justify-center h-6 w-6 rounded-full hover:bg-rose-100 dark:hover:bg-rose-900/50 transition-colors shrink-0"
                    >
                        <span className="material-symbols-outlined text-xs">close</span>
                    </button>
                </div>
            )}

            {/* Non-WhatsApp 24h expired notice (e.g., Instagram/Messenger) */}
            {!isReadOnlyChannel && has24hWindow && !supportsMetaTemplates && !windowStatus.inside24hWindow && !isPrivate && (
                <div
                    data-testid="window-expired-composer-banner"
                    className="px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-center gap-2 text-[11px]"
                >
                    <span className="material-symbols-outlined text-sm text-amber-600 dark:text-amber-400 shrink-0">info</span>
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {isRTL
                            ? 'انتهت نافذة الرد (24 ساعة) لهذه القناة. يمكنك إضافة ملاحظة داخلية فقط.'
                            : '24-hour reply window expired for this channel. Only internal notes are available until the customer messages again.'}
                    </span>
                </div>
            )}

            {/* Segmented Mode Switcher: Free Text | Meta Template (WhatsApp only) | Internal Note */}
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="inline-flex items-center bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg border border-slate-200/80 dark:border-slate-700 text-xs font-bold">
                    {!isReadOnlyChannel && (
                        <button
                            type="button"
                            data-testid="composer-mode-free"
                            disabled={!canSendFreeText}
                            onClick={() => { setIsPrivate(false); setComposerMode('free'); }}
                            aria-pressed={!isPrivate && composerMode === 'free'}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed ${
                                !isPrivate && composerMode === 'free'
                                    ? 'bg-primary text-white shadow-xs'
                                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                            }`}
                        >
                            <span className="material-symbols-outlined text-xs">edit_note</span>
                            <span>{isRTL ? 'رد حر' : 'Free Text'}</span>
                        </button>
                    )}

                    {supportsMetaTemplates && (
                        <button
                            type="button"
                            data-testid="composer-mode-template"
                            onClick={() => { setIsPrivate(false); setComposerMode('template'); }}
                            aria-pressed={!isPrivate && composerMode === 'template'}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                                !isPrivate && composerMode === 'template'
                                    ? 'bg-primary text-white shadow-xs'
                                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                            }`}
                        >
                            <span className="material-symbols-outlined text-xs">verified</span>
                            <span>{isRTL ? 'قالب ميتا' : 'Meta Template'}</span>
                        </button>
                    )}

                    <button
                        type="button"
                        data-testid="private-note-toggle"
                        onClick={() => {
                            setIsPrivate(true);
                            setComposerMode('free');
                        }}
                        aria-pressed={isPrivate}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                            isPrivate
                                ? 'bg-amber-500 text-white shadow-xs'
                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                    >
                        <span className="material-symbols-outlined text-xs">lock</span>
                        <span>{isRTL ? 'ملاحظة داخلية' : 'Internal Note'}</span>
                    </button>
                </div>

                {!isPrivate && supportsMetaTemplates && composerMode === 'template' && (
                    <button
                        type="button"
                        data-testid="toggle-template-details-btn"
                        onClick={() => setShowTemplateDetails((prev) => !prev)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-sm" aria-hidden="true">
                            {showTemplateDetails ? 'expand_more' : 'tune'}
                        </span>
                        <span>
                            {showTemplateDetails
                                ? (isRTL ? 'إخفاء الحقول والمعاينة' : 'Hide fields & preview')
                                : (isRTL ? 'تعديل الحقول والمعاينة' : 'Edit fields & preview')}
                        </span>
                        {!templateValuesComplete && (
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" title={isRTL ? 'حقول مطلوبة' : 'Required fields missing'} />
                        )}
                    </button>
                )}
            </div>

            {/* Mode A: Free Text or Internal Note Composer */}
            {isPrivate || (composerMode === 'free' && canSendFreeText) ? (
                <form onSubmit={handleSend} className="space-y-1.5">
                    <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                        <textarea
                            data-testid="free-text-input"
                            value={freeText}
                            onChange={(e) => {
                                setFreeText(e.target.value);
                                onDraftChange?.(e.target.value);
                            }}
                            onKeyDown={handleKeyDown}
                            disabled={!hasChatwootToken || sendingMessage}
                            rows={2}
                            placeholder={
                                !hasChatwootToken
                                    ? (isRTL ? 'يتطلب إدخال رمز Inbox في إدارة المستخدمين...' : 'Personal Inbox token required to reply...')
                                    : (isPrivate
                                        ? (isRTL ? 'اكتب ملاحظة داخلية خاصة بفريق العمل...' : 'Write an internal note for staff (hidden from customer)...')
                                        : (isRTL ? 'اكتب رداً حراً للعميل (Enter للإرسال)...' : 'Type a reply to customer (Enter to send)...'))
                            }
                            className={`w-full sm:flex-1 px-3 py-2 text-xs rounded-xl border focus:outline-none focus:ring-2 focus:ring-primary/30 resize-none leading-relaxed transition-colors disabled:opacity-50 ${
                                isPrivate
                                    ? 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-300 dark:border-amber-700/70 text-amber-950 dark:text-amber-100 placeholder:text-amber-700/60 dark:placeholder:text-amber-300/50 focus:border-amber-500'
                                    : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-primary'
                            }`}
                        />

                        <button
                            type="submit"
                            data-testid="send-free-text-btn"
                            disabled={!hasChatwootToken || sendingMessage || !freeText.trim()}
                            className={`w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold shadow-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0 cursor-pointer ${
                                isPrivate
                                    ? 'bg-amber-500 hover:bg-amber-600 text-white'
                                    : 'bg-primary hover:bg-primary/90 text-white'
                            }`}
                        >
                            {sendingMessage ? (
                                <span className="inline-block w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                            ) : (
                                <>
                                    <span className="material-symbols-outlined text-base">send</span>
                                    <span>{isPrivate ? (isRTL ? 'حفظ الملاحظة' : 'Save Note') : (isRTL ? 'إرسال' : 'Send')}</span>
                                </>
                            )}
                        </button>
                    </div>
                </form>
            ) : supportsMetaTemplates ? (
                /* Mode B: Compact Collapsible Meta Template Dispatcher */
                <form onSubmit={handleSend} className="space-y-2">
                    {/* Always-compact single row on desktop/laptop; wraps cleanly on narrow phones */}
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                        <select
                            data-testid="template-selector"
                            aria-label={isRTL ? 'اختر قالب ميتا المعتمد' : 'Select Approved Meta Template'}
                            value={selectedTemplateName}
                            onChange={(e) => {
                                setSelectedTemplateName(e.target.value);
                                setShowTemplateDetails(true);
                            }}
                            disabled={!hasChatwootToken || sendingMessage}
                            className="w-full sm:flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white font-semibold focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary disabled:opacity-50"
                        >
                            {APPROVED_META_TEMPLATES.map(t => (
                                <option key={t.name} value={t.name}>
                                    {isRTL ? t.titleAr : t.titleEn}
                                </option>
                            ))}
                        </select>

                        <button
                            type="submit"
                            data-testid="send-template-btn"
                            disabled={!hasChatwootToken || sendingMessage || !templateValuesComplete}
                            onClick={(e) => {
                                if (!templateValuesComplete) {
                                    e.preventDefault();
                                    setShowTemplateDetails(true);
                                }
                            }}
                            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-primary hover:bg-primary/90 text-white text-xs font-bold shadow-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0 cursor-pointer"
                        >
                            {sendingMessage ? (
                                <span className="inline-block w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                            ) : (
                                <>
                                    <span className="material-symbols-outlined text-sm">verified</span>
                                    <span>{isRTL ? 'إرسال القالب' : 'Send Template'}</span>
                                </>
                            )}
                        </button>
                    </div>

                    {/* Expandable fields & preview drawer (collapsed by default to preserve chat reading height on laptops) */}
                    {(showTemplateDetails || !templateValuesComplete) && (
                        <div className="space-y-2 pt-1">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" data-testid="template-value-inputs">
                                {currentTemplate.fields.map(field => (
                                    <label key={field.key} className="space-y-0.5 min-w-0">
                                        <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                            {isRTL ? field.labelAr : field.labelEn}
                                        </span>
                                        <input
                                            type="text"
                                            data-testid={`template-value-${field.key}`}
                                            value={templateValuesForCurrent[field.key]}
                                            placeholder={isRTL ? `أدخل ${field.labelAr}` : `Enter ${field.labelEn.toLowerCase()}`}
                                            onChange={(event) => setTemplateValues(values => ({ ...values, [`${currentTemplate.name}:${field.key}`]: event.target.value }))}
                                            disabled={!hasChatwootToken || sendingMessage}
                                            className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary disabled:opacity-50"
                                        />
                                    </label>
                                ))}
                            </div>

                            <div className="px-2.5 py-2 rounded-lg bg-primary/5 dark:bg-primary/10 border border-primary/20" data-testid="template-preview">
                                <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed font-medium whitespace-pre-wrap">{previewBody}</p>
                            </div>
                        </div>
                    )}
                </form>
            ) : null}
        </div>
    );
};

ReplyComposer.propTypes = {
    conversation: PropTypes.object,
    shipment: PropTypes.object,
    draftText: PropTypes.string,
    onDraftChange: PropTypes.func
};

export default ReplyComposer;
