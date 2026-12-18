import React from 'react';
import {
    getWhatsAppLogStatusPresentation,
    getWhatsAppPreviewMetadata,
    getWhatsAppReceiptStatePresentation,
    getWhatsAppStatusBadgeStyle,
    resolveWhatsAppSentAt
} from '../../../utils/whatsappLogStatus';

const formatTimestamp = (value, lang = 'en') => {
    if (!value) return lang === 'ar' ? 'غير معروف' : 'Unknown';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return lang === 'ar' ? 'غير معروف' : 'Unknown';
    return d.toLocaleString(lang === 'ar' ? 'ar-KW' : 'en-GB', {
        timeZone: 'Asia/Kuwait',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
};

export const WhatsAppLogDetailPanel = ({
    detail,
    loading = false,
    error = null,
    revealedData = null,
    canReveal = false,
    onOpenReveal,
    onOpenResend,
    onOpenChatwootDrawer,
    onClose,
    lang = 'en',
    t = (k) => k
}) => {
    const isAr = lang === 'ar';
    const unknownLabel = isAr ? 'غير معروف' : 'Unknown';

    if (loading) {
        return (
            <div data-testid="log-detail-loading" className="p-4 text-xs text-slate-500 dark:text-slate-400">
                {isAr ? 'جاري تحميل التفاصيل...' : 'Loading notification timeline & evidence...'}
            </div>
        );
    }

    if (error) {
        return (
            <div className="p-4 text-xs text-rose-600 dark:text-rose-400">
                {error}
            </div>
        );
    }

    if (!detail) return null;

    const statusInfo = getWhatsAppLogStatusPresentation(detail.status, lang);
    const statusStyle = getWhatsAppStatusBadgeStyle(detail.status);
    const receiptInfo = getWhatsAppReceiptStatePresentation(detail.receiptState, lang);
    const previewMeta = getWhatsAppPreviewMetadata(detail, lang);

    const sentAt = resolveWhatsAppSentAt(detail);
    const inboxId = detail.confirmedInboxId || detail.intendedInboxId || detail.chatwootInboxId || null;
    const senderId = detail.confirmedSenderId || detail.intendedSenderId || null;
    const effectivePhone = revealedData?.recipientPhone || detail.recipientPhoneMasked || detail.recipientPhone || '****';
    const effectivePayload = revealedData?.payloadJson !== undefined ? revealedData.payloadJson : detail.payloadJson;
    const effectiveResponse = revealedData?.responseJson !== undefined ? revealedData.responseJson : detail.responseJson;

    const policyDecisions = Array.isArray(detail.policyDecisions) ? detail.policyDecisions : [];
    const dispatchAttempts = Array.isArray(detail.dispatchAttempts) ? detail.dispatchAttempts : [];
    const fallbackApprovals = Array.isArray(detail.fallbackApprovals) ? detail.fallbackApprovals : [];
    const receiptEvents = Array.isArray(detail.receiptEvents) ? detail.receiptEvents : [];

    return (
        <div
            data-testid={`log-detail-panel-${detail.id}`}
            className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/90 p-4 space-y-4 text-xs"
        >
            {/* Header & Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div className="flex flex-wrap items-center gap-2">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full font-semibold border ${statusStyle.bg} ${statusStyle.text} ${statusStyle.border}`}>
                        {statusInfo.label}
                    </span>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full font-medium border ${receiptInfo.style.bg} ${receiptInfo.style.text} ${receiptInfo.style.border}`}>
                        {isAr ? 'الإيصال:' : 'Receipt:'} {receiptInfo.label}
                    </span>
                    {previewMeta.isEstimated && (
                        <span
                            data-testid="estimated-preview-badge"
                            title={t('wa_estimated_preview_tooltip') !== 'wa_estimated_preview_tooltip' ? t('wa_estimated_preview_tooltip') : undefined}
                            className="inline-flex items-center px-2 py-0.5 rounded-full font-medium bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-700"
                        >
                            {isAr ? 'تقديري (Estimated)' : 'Estimated'} — {previewMeta.label}
                        </span>
                    )}
                    {detail.senderMismatch && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full font-semibold bg-rose-100 dark:bg-rose-900/40 text-rose-800 dark:text-rose-200">
                            {isAr ? 'عدم تطابق المرسل' : 'Sender Mismatch'}
                        </span>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {canReveal && (
                        <button
                            type="button"
                            data-testid={`reveal-btn-${detail.id}`}
                            onClick={() => onOpenReveal?.(detail)}
                            className="px-2.5 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 font-medium hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
                        >
                            {isAr ? 'كشف البيانات' : 'Reveal'}
                        </button>
                    )}
                    <button
                        type="button"
                        data-testid={`resend-btn-${detail.id}`}
                        onClick={() => onOpenResend?.(detail)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-medium hover:bg-emerald-700"
                    >
                        {isAr ? 'إعادة الإرسال' : 'Resend'}
                    </button>
                    {detail.chatwootConversationId && onOpenChatwootDrawer && (
                        <button
                            type="button"
                            onClick={() => onOpenChatwootDrawer({
                                ...detail,
                                recipientPhone: revealedData?.recipientPhone || detail.recipientPhone || detail.recipientPhoneMasked || '',
                                recipientName: detail.recipientName || (
                                    ['sender', 'shipper', 'merchant'].includes((detail.recipientRole || '').toLowerCase())
                                        ? (isAr ? 'الراسل' : 'Shipper')
                                        : ['receiver', 'consignee', 'customer'].includes((detail.recipientRole || '').toLowerCase())
                                            ? (isAr ? 'المستلم' : 'Consignee')
                                            : ''
                                )
                            })}
                            className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                            {isAr ? 'فتح المحادثة' : 'Open Inbox'}
                        </button>
                    )}
                    {onClose && (
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-2 py-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                        >
                            ✕
                        </button>
                    )}
                </div>
            </div>

            {/* Failure / Skip / Review Explanation */}
            {(detail.errorMessage || detail.reviewReason || detail.fallbackReason || detail.operatorReason) && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/20 p-3 space-y-1 text-rose-800 dark:text-rose-200">
                    {detail.errorMessage && (
                        <div><span className="font-semibold">{isAr ? 'السبب / الخطأ:' : 'Failure / Skip Reason:'}</span> {detail.errorMessage}</div>
                    )}
                    {detail.reviewReason && (
                        <div><span className="font-semibold">{isAr ? 'سبب المراجعة:' : 'Review Reason:'}</span> {detail.reviewReason}</div>
                    )}
                    {detail.fallbackReason && (
                        <div><span className="font-semibold">{isAr ? 'سبب التحويل البديل:' : 'Fallback Reason:'}</span> {detail.fallbackReason}</div>
                    )}
                    {detail.operatorReason && (
                        <div><span className="font-semibold">{isAr ? 'سبب المشغل:' : 'Operator Reason:'}</span> {detail.operatorReason}</div>
                    )}
                </div>
            )}

            {/* Separate IDs & Recipient */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{isAr ? 'رقم المستلم' : 'Recipient Phone'}</div>
                    <div className="mt-0.5 font-mono font-medium text-slate-900 dark:text-slate-100 break-all">{effectivePhone}</div>
                </div>
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{isAr ? 'معرف رسالة Chatwoot' : 'Chatwoot Message ID'}</div>
                    <div className="mt-0.5 font-mono font-medium text-slate-900 dark:text-slate-100 break-all">{detail.chatwootMessageId || unknownLabel}</div>
                </div>
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{isAr ? 'معرف رسالة Meta / المزود' : 'Meta / Provider Message ID'}</div>
                    <div className="mt-0.5 font-mono font-medium text-slate-900 dark:text-slate-100 break-all">{detail.providerMessageId || unknownLabel}</div>
                </div>
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{isAr ? 'معرف صندوق الوارد (Inbox ID)' : 'Inbox ID'}</div>
                    <div className="mt-0.5 font-mono font-medium text-slate-900 dark:text-slate-100 break-all">{inboxId || unknownLabel}</div>
                </div>
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{isAr ? 'معرف رقم المرسل' : 'Sender Phone-Number ID'}</div>
                    <div className="mt-0.5 font-mono font-medium text-slate-900 dark:text-slate-100 break-all">{senderId || unknownLabel}</div>
                </div>
            </div>

            {/* Distinct Timestamps (never derive sentAt from createdAt) */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{isAr ? 'تاريخ القبول (Accepted)' : 'Accepted At'}</div>
                    <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">{formatTimestamp(detail.acceptedAt || sentAt, lang)}</div>
                </div>
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{isAr ? 'تاريخ التوصيل (Delivered)' : 'Delivered At'}</div>
                    <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">{formatTimestamp(detail.deliveredAt, lang)}</div>
                </div>
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{isAr ? 'تاريخ القراءة (Read)' : 'Read At'}</div>
                    <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">{formatTimestamp(detail.readAt, lang)}</div>
                </div>
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{isAr ? 'تاريخ الفشل (Failed)' : 'Failed At'}</div>
                    <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">{formatTimestamp(detail.failedAt, lang)}</div>
                </div>
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-2.5">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{isAr ? 'تاريخ الإنشاء (Created)' : 'Created At'}</div>
                    <div className="mt-0.5 font-medium text-slate-900 dark:text-slate-100">{formatTimestamp(detail.createdAt, lang)}</div>
                </div>
            </div>

            {/* Audit Timelines: Policy Decisions, Dispatch Attempts, Fallback Approvals, Receipt Events */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {/* Policy Decisions */}
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-3 space-y-2">
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                        {isAr ? 'قرارات السياسة' : 'Policy Decisions'} ({policyDecisions.length})
                    </div>
                    {policyDecisions.length === 0 ? (
                        <div className="text-slate-400">{unknownLabel}</div>
                    ) : (
                        <ul className="space-y-1.5">
                            {policyDecisions.map((d) => (
                                <li key={d.id} className="border-s-2 border-indigo-400 ps-2">
                                    <div className="font-medium text-slate-900 dark:text-slate-100">
                                        {d.decision} {d.reasonCode ? `(${d.reasonCode})` : ''}
                                    </div>
                                    {d.reasonDetail && <div className="text-slate-500 dark:text-slate-400">{d.reasonDetail}</div>}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                {/* Dispatch Attempts */}
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-3 space-y-2">
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                        {isAr ? 'محاولات الإرسال' : 'Dispatch Attempts'} ({dispatchAttempts.length})
                    </div>
                    {dispatchAttempts.length === 0 ? (
                        <div className="text-slate-400">{unknownLabel}</div>
                    ) : (
                        <ul className="space-y-1.5">
                            {dispatchAttempts.map((a) => (
                                <li key={a.id} className="border-s-2 border-sky-400 ps-2">
                                    <div className="font-medium text-slate-900 dark:text-slate-100">
                                        #{a.attemptNumber} • {a.provider} • {a.status}
                                    </div>
                                    <div className="text-slate-500 dark:text-slate-400">
                                        {a.providerMessageId ? `Provider ID: ${a.providerMessageId}` : ''}
                                        {a.chatwootMessageId ? ` Chatwoot ID: ${a.chatwootMessageId}` : ''}
                                        {a.errorMessage ? ` — ${a.errorMessage}` : ''}
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                {/* Fallback Approvals */}
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-3 space-y-2">
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                        {isAr ? 'موافقات التحويل البديل' : 'Fallback Approvals'} ({fallbackApprovals.length})
                    </div>
                    {fallbackApprovals.length === 0 ? (
                        <div className="text-slate-400">{isAr ? 'لا يوجد' : 'None'}</div>
                    ) : (
                        <ul className="space-y-1.5">
                            {fallbackApprovals.map((fa) => (
                                <li key={fa.id} className="border-s-2 border-amber-400 ps-2">
                                    <div className="font-medium text-slate-900 dark:text-slate-100">
                                        {fa.status} • {fa.requestedProvider} → {fa.chosenProvider || '—'}
                                    </div>
                                    {fa.decisionReason && <div className="text-slate-500 dark:text-slate-400">{fa.decisionReason}</div>}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>

                {/* Receipt Events */}
                <div className="rounded-lg bg-white dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-3 space-y-2">
                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                        {isAr ? 'أحداث إيصالات الاستلام' : 'Receipt Events'} ({receiptEvents.length})
                    </div>
                    {receiptEvents.length === 0 ? (
                        <div className="text-slate-400">{unknownLabel}</div>
                    ) : (
                        <ul className="space-y-1.5">
                            {receiptEvents.map((re) => (
                                <li key={re.id} className="border-s-2 border-emerald-400 ps-2">
                                    <div className="font-medium text-slate-900 dark:text-slate-100">
                                        {re.normalizedState || re.rawStatus} ({re.provider})
                                    </div>
                                    <div className="text-slate-500 dark:text-slate-400">
                                        {formatTimestamp(re.eventTimestamp || re.createdAt, lang)}
                                        {re.ignoredReason ? ` • Ignored: ${re.ignoredReason}` : ''}
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>

            {/* Redacted or Revealed Payload Preview */}
            {(effectivePayload || effectiveResponse) && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {effectivePayload && (
                        <div>
                            <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1">
                                {isAr ? 'محتوى الطلب (Payload)' : 'Payload'}
                            </div>
                            <pre className="rounded-lg bg-slate-900 text-slate-100 p-2.5 overflow-x-auto text-[11px] max-h-48">
                                {typeof effectivePayload === 'string' ? effectivePayload : JSON.stringify(effectivePayload, null, 2)}
                            </pre>
                        </div>
                    )}
                    {effectiveResponse && (
                        <div>
                            <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1">
                                {isAr ? 'استجابة المزود (Response)' : 'Response'}
                            </div>
                            <pre className="rounded-lg bg-slate-900 text-slate-100 p-2.5 overflow-x-auto text-[11px] max-h-48">
                                {typeof effectiveResponse === 'string' ? effectiveResponse : JSON.stringify(effectiveResponse, null, 2)}
                            </pre>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default WhatsAppLogDetailPanel;
