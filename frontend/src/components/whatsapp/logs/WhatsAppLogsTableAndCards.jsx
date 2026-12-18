import React from 'react';
import { Link } from 'react-router-dom';
import {
    getWhatsAppLogStatusPresentation,
    getWhatsAppPreviewMetadata,
    getWhatsAppReceiptStatePresentation,
    getWhatsAppStatusBadgeStyle,
    resolveWhatsAppSentAt
} from '../../../utils/whatsappLogStatus';
import WhatsAppLogDetailPanel from './WhatsAppLogDetailPanel';

const formatShortDate = (value, lang = 'en') => {
    if (!value) return lang === 'ar' ? 'غير معروف' : 'Unknown';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return lang === 'ar' ? 'غير معروف' : 'Unknown';
    return d.toLocaleString(lang === 'ar' ? 'ar-KW' : 'en-GB', {
        timeZone: 'Asia/Kuwait',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
};

export const WhatsAppLogsTableAndCards = ({
    logs = [],
    loading = false,
    pagination = { page: 1, pages: 1, total: 0 },
    onPageChange,
    expandedLogId = null,
    logDetailsMap = {},
    detailLoadingId = null,
    detailErrorMap = {},
    revealedMap = {},
    canReveal = false,
    onToggleExpand,
    onOpenReveal,
    onOpenResend,
    onOpenChatwootDrawer,
    lang = 'en',
    t = (k) => k
}) => {
    const isAr = lang === 'ar';

    if (loading && logs.length === 0) {
        return (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500">
                {isAr ? 'جاري تحميل سجلات واتساب...' : 'Loading WhatsApp notification logs...'}
            </div>
        );
    }

    if (!loading && logs.length === 0) {
        return (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                {t('wa_empty_logs') !== 'wa_empty_logs' ? t('wa_empty_logs') : (isAr ? 'لا توجد سجلات إشعارات واتساب مطابقة.' : 'No WhatsApp notification logs found.')}
            </div>
        );
    }

    return (
        <div className="space-y-4">
            {/* Desktop Table */}
            <div className="hidden md:block rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xs">
                <div className="overflow-x-auto">
                    <table className="w-full text-sm text-start">
                        <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                            <tr>
                                <th className="px-4 py-3 text-start">{isAr ? 'الشحنة / الفئة' : 'Shipment / Category'}</th>
                                <th className="px-4 py-3 text-start">{isAr ? 'الحدث والدور' : 'Event & Role'}</th>
                                <th className="px-4 py-3 text-start">{isAr ? 'المستلم (محجوب)' : 'Recipient (Masked)'}</th>
                                <th className="px-4 py-3 text-start">{isAr ? 'المزود والمرسل' : 'Provider & Sender'}</th>
                                <th className="px-4 py-3 text-start">{isAr ? 'الحالة والإيصال' : 'Status & Receipt'}</th>
                                <th className="px-4 py-3 text-start">{isAr ? 'وقت القبول' : 'Accepted At'}</th>
                                <th className="px-4 py-3 text-end">{isAr ? 'الإجراءات' : 'Actions'}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                            {logs.map((log) => {
                                const isExpanded = expandedLogId === log.id;
                                const statusInfo = getWhatsAppLogStatusPresentation(log.status, lang);
                                const statusStyle = getWhatsAppStatusBadgeStyle(log.status);
                                const receiptInfo = getWhatsAppReceiptStatePresentation(log.receiptState, lang);
                                const previewMeta = getWhatsAppPreviewMetadata(log, lang);
                                const sentAt = resolveWhatsAppSentAt(log);
                                const maskedPhone = revealedMap[log.id]?.recipientPhone || log.recipientPhoneMasked || log.recipientPhone || '****';
                                const senderDisplay = log.confirmedSenderId || log.intendedSenderId || log.confirmedInboxId || log.chatwootInboxId || '—';
                                const resolvedInvoiceNumber = log.invoiceNumber || log.shipment?.invoiceNumber || null;

                                return (
                                    <React.Fragment key={log.id}>
                                        <tr
                                            data-testid={`log-row-${log.id}`}
                                            className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors ${isExpanded ? 'bg-indigo-50/30 dark:bg-indigo-950/20' : ''}`}
                                        >
                                            <td className="px-4 py-3 align-top">
                                                <div className="font-semibold text-slate-900 dark:text-white">
                                                    {log.trackingNumber ? (
                                                        <Link to={`/shipment/${log.trackingNumber}`} className="hover:underline text-indigo-600 dark:text-indigo-400">
                                                            {log.trackingNumber}
                                                        </Link>
                                                    ) : (
                                                        <span>{log.shipmentId || '—'}</span>
                                                    )}
                                                </div>
                                                {resolvedInvoiceNumber && (
                                                    <div className="mt-0.5">
                                                        <span
                                                            data-testid={`log-invoice-${log.id}`}
                                                            className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
                                                        >
                                                            {resolvedInvoiceNumber}
                                                        </span>
                                                    </div>
                                                )}
                                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                                    {log.messageCategory || 'SHIPMENT_LIFECYCLE'}
                                                </div>
                                                {previewMeta.isEstimated && (
                                                    <span className="mt-1 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200">
                                                        {isAr ? 'تقديري (Estimated)' : 'Estimated'}
                                                    </span>
                                                )}
                                            </td>

                                            <td className="px-4 py-3 align-top">
                                                <div className="font-medium text-slate-800 dark:text-slate-200">{log.eventType}</div>
                                                <div className="text-xs text-slate-500 dark:text-slate-400">{log.recipientRole}</div>
                                            </td>

                                            <td className="px-4 py-3 align-top">
                                                <div className="text-xs text-slate-800 dark:text-slate-200">{log.recipientName || '—'}</div>
                                                <div className="font-mono text-xs text-slate-600 dark:text-slate-300" data-testid={`log-phone-${log.id}`}>
                                                    {maskedPhone}
                                                </div>
                                            </td>

                                            <td className="px-4 py-3 align-top">
                                                <div className="font-medium text-xs text-slate-800 dark:text-slate-200">{log.provider || '—'}</div>
                                                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">{senderDisplay}</div>
                                                {log.senderMismatch && (
                                                    <span className="mt-0.5 inline-block text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                                                        {isAr ? 'عدم تطابق المرسل' : 'Sender mismatch'}
                                                    </span>
                                                )}
                                            </td>

                                            <td className="px-4 py-3 align-top space-y-1">
                                                <div>
                                                    <span
                                                        title={statusInfo.title}
                                                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold border ${statusStyle.bg} ${statusStyle.text} ${statusStyle.border}`}
                                                    >
                                                        {statusInfo.label}
                                                    </span>
                                                </div>
                                                <div>
                                                    <span
                                                        title={receiptInfo.title}
                                                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border ${receiptInfo.style.bg} ${receiptInfo.style.text} ${receiptInfo.style.border}`}
                                                    >
                                                        {receiptInfo.label}
                                                    </span>
                                                </div>
                                                {log.needsOperatorReview && (
                                                    <div className="text-[11px] font-semibold text-orange-700 dark:text-orange-300">
                                                        {isAr ? 'يحتاج مراجعة' : 'Needs Review'}
                                                    </div>
                                                )}
                                            </td>

                                            <td className="px-4 py-3 align-top text-xs text-slate-600 dark:text-slate-300">
                                                <div>{formatShortDate(sentAt, lang)}</div>
                                                <div className="text-[11px] text-slate-400">
                                                    {isAr ? 'إنشاء:' : 'Created:'} {formatShortDate(log.createdAt, lang)}
                                                </div>
                                            </td>

                                            <td className="px-4 py-3 align-top text-end">
                                                <div className="flex flex-wrap items-center justify-end gap-1.5">
                                                    <button
                                                        type="button"
                                                        data-testid={`expand-log-${log.id}`}
                                                        onClick={() => onToggleExpand?.(log)}
                                                        className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                                    >
                                                        {isExpanded ? (isAr ? 'إخفاء' : 'Hide') : (isAr ? 'التفاصيل' : 'Details')}
                                                    </button>
                                                    {canReveal && (
                                                        <button
                                                            type="button"
                                                            data-testid={`row-reveal-${log.id}`}
                                                            onClick={() => onOpenReveal?.(log)}
                                                            className="px-2.5 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
                                                        >
                                                            {isAr ? 'كشف' : 'Reveal'}
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        data-testid={`row-resend-${log.id}`}
                                                        onClick={() => onOpenResend?.(log)}
                                                        className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700"
                                                    >
                                                        {isAr ? 'إعادة إرسال' : 'Resend'}
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>

                                        {isExpanded && (
                                            <tr>
                                                <td colSpan={7} className="px-4 py-3 bg-slate-50/50 dark:bg-slate-950/40">
                                                    <WhatsAppLogDetailPanel
                                                        detail={logDetailsMap[log.id] || log}
                                                        loading={detailLoadingId === log.id}
                                                        error={detailErrorMap[log.id]}
                                                        revealedData={revealedMap[log.id]}
                                                        canReveal={canReveal}
                                                        onOpenReveal={onOpenReveal}
                                                        onOpenResend={onOpenResend}
                                                        onOpenChatwootDrawer={onOpenChatwootDrawer}
                                                        onClose={() => onToggleExpand?.(log)}
                                                        lang={lang}
                                                        t={t}
                                                    />
                                                </td>
                                            </tr>
                                        )}
                                    </React.Fragment>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Mobile Cards (Zero horizontal overflow) */}
            <div className="md:hidden space-y-3" data-testid="whatsapp-logs-mobile-cards">
                {logs.map((log) => {
                    const isExpanded = expandedLogId === log.id;
                    const statusInfo = getWhatsAppLogStatusPresentation(log.status, lang);
                    const statusStyle = getWhatsAppStatusBadgeStyle(log.status);
                    const receiptInfo = getWhatsAppReceiptStatePresentation(log.receiptState, lang);
                    const previewMeta = getWhatsAppPreviewMetadata(log, lang);
                    const sentAt = resolveWhatsAppSentAt(log);
                    const maskedPhone = revealedMap[log.id]?.recipientPhone || log.recipientPhoneMasked || log.recipientPhone || '****';
                    const resolvedInvoiceNumber = log.invoiceNumber || log.shipment?.invoiceNumber || null;

                    return (
                        <div
                            key={log.id}
                            data-testid={`log-card-${log.id}`}
                            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 overflow-hidden"
                        >
                            <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="font-semibold text-sm text-slate-900 dark:text-white truncate">
                                        {log.trackingNumber || log.shipmentId || '—'}
                                    </div>
                                    {resolvedInvoiceNumber && (
                                        <div className="mt-0.5">
                                            <span
                                                data-testid={`log-card-invoice-${log.id}`}
                                                className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700"
                                            >
                                                {resolvedInvoiceNumber}
                                            </span>
                                        </div>
                                    )}
                                    <div className="text-xs text-slate-500 dark:text-slate-400">
                                        {log.eventType} • {log.recipientRole}
                                    </div>
                                </div>
                                <div className="flex flex-col items-end gap-1 shrink-0">
                                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold border ${statusStyle.bg} ${statusStyle.text} ${statusStyle.border}`}>
                                        {statusInfo.label}
                                    </span>
                                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${receiptInfo.style.bg} ${receiptInfo.style.text} ${receiptInfo.style.border}`}>
                                        {receiptInfo.label}
                                    </span>
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-2 text-xs">
                                <div>
                                    <span className="text-slate-400 block">{isAr ? 'المستلم:' : 'Recipient:'}</span>
                                    <span className="font-mono text-slate-800 dark:text-slate-200">{maskedPhone}</span>
                                </div>
                                <div>
                                    <span className="text-slate-400 block">{isAr ? 'المزود:' : 'Provider:'}</span>
                                    <span className="text-slate-800 dark:text-slate-200">{log.provider || '—'}</span>
                                </div>
                                <div>
                                    <span className="text-slate-400 block">{isAr ? 'وقت القبول:' : 'Accepted At:'}</span>
                                    <span className="text-slate-800 dark:text-slate-200">{formatShortDate(sentAt, lang)}</span>
                                </div>
                                {previewMeta.isEstimated && (
                                    <div className="flex items-end">
                                        <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200">
                                            {isAr ? 'تقديري (Estimated)' : 'Estimated'}
                                        </span>
                                    </div>
                                )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                                <button
                                    type="button"
                                    onClick={() => onToggleExpand?.(log)}
                                    className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200"
                                >
                                    {isExpanded ? (isAr ? 'إخفاء' : 'Hide') : (isAr ? 'التفاصيل' : 'Details')}
                                </button>
                                {canReveal && (
                                    <button
                                        type="button"
                                        onClick={() => onOpenReveal?.(log)}
                                        className="px-2.5 py-1 rounded-lg border border-indigo-300 dark:border-indigo-700 text-xs font-medium text-indigo-700 dark:text-indigo-300"
                                    >
                                        {isAr ? 'كشف' : 'Reveal'}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => onOpenResend?.(log)}
                                    className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                                >
                                    {isAr ? 'إعادة إرسال' : 'Resend'}
                                </button>
                            </div>

                            {isExpanded && (
                                <WhatsAppLogDetailPanel
                                    detail={logDetailsMap[log.id] || log}
                                    loading={detailLoadingId === log.id}
                                    error={detailErrorMap[log.id]}
                                    revealedData={revealedMap[log.id]}
                                    canReveal={canReveal}
                                    onOpenReveal={onOpenReveal}
                                    onOpenResend={onOpenResend}
                                    onOpenChatwootDrawer={onOpenChatwootDrawer}
                                    onClose={() => onToggleExpand?.(log)}
                                    lang={lang}
                                    t={t}
                                />
                            )}
                        </div>
                    );
                })}
            </div>

            {/* Pagination */}
            {pagination && pagination.pages > 1 && (
                <div className="flex items-center justify-between px-2 py-2 text-xs text-slate-600 dark:text-slate-400">
                    <div>
                        {isAr
                            ? `صفحة ${pagination.page} من ${pagination.pages} (${pagination.total} سجل)`
                            : `Page ${pagination.page} of ${pagination.pages} (${pagination.total} records)`}
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            disabled={pagination.page <= 1}
                            onClick={() => onPageChange?.(pagination.page - 1)}
                            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-40"
                        >
                            {isAr ? 'السابق' : 'Previous'}
                        </button>
                        <button
                            type="button"
                            disabled={pagination.page >= pagination.pages}
                            onClick={() => onPageChange?.(pagination.page + 1)}
                            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-40"
                        >
                            {isAr ? 'التالي' : 'Next'}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default WhatsAppLogsTableAndCards;
