import React, { useEffect, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import { whatsappService } from '../../../services/api';
import { useLanguage } from '../../../context/LanguageContext';
import { useAuth } from '../../../context/AuthContext';
import {
    KUWAIT_QUIET_HOURS_WINDOW,
    KUWAIT_TIMEZONE,
    canUserBypassQuietHours,
    isKuwaitQuietHoursNow
} from '../../../utils/kuwaitQuietHours';

/**
 * Mask a phone number for safe operator preview display (e.g. +965****4433).
 */
export function maskPhoneForDisplay(phone) {
    const raw = String(phone || '').trim();
    if (!raw) return '—';
    if (raw.includes('***')) return raw;
    const digits = raw.replace(/\D/g, '');
    if (digits.length <= 4) return '****';
    const prefix = raw.startsWith('+') ? `+${digits.slice(0, 3)}` : digits.slice(0, 3);
    const suffix = digits.slice(-4);
    return `${prefix}****${suffix}`;
}

/**
 * Shared pre-send confirmation modal for all staff/operator WhatsApp sends.
 * Calls whatsappService.previewPolicy(...) before dispatch, displays masked recipient,
 * sender/route, template preview, matched rule, and timing/quiet-hours status.
 */
export const WhatsAppConfirmSendModal = ({
    isOpen,
    onClose,
    onConfirm,
    previewPayload = {},
    fallbackSummary = {},
    title,
    confirmLabel,
    isResend = false,
    isSubmitting: externalSubmitting = false,
    externalError = '',
    canBypassQuietHours: canBypassProp
}) => {
    const { t, isRTL } = useLanguage();
    const auth = useAuth() || {};

    const [loadingPreview, setLoadingPreview] = useState(false);
    const [preview, setPreview] = useState(null);
    const [previewError, setPreviewError] = useState('');
    const [previewNotice, setPreviewNotice] = useState('');
    const [operatorReason, setOperatorReason] = useState('');
    const [quietHoursExceptionRequested, setQuietHoursExceptionRequested] = useState(false);
    const [confirmedChecked, setConfirmedChecked] = useState(true);
    const [internalSubmitting, setInternalSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState('');

    const isSubmitting = externalSubmitting || internalSubmitting;
    const effectiveCategory = preview?.category || previewPayload?.category || fallbackSummary?.category || '';

    const canBypassQuietHours = useMemo(() => {
        if (typeof canBypassProp === 'boolean') return canBypassProp;
        return canUserBypassQuietHours(auth, effectiveCategory);
    }, [canBypassProp, auth, effectiveCategory]);

    const serializedPayload = JSON.stringify(previewPayload || {});

    useEffect(() => {
        if (!isOpen) return;
        let cancelled = false;

        setOperatorReason('');
        setQuietHoursExceptionRequested(false);
        setConfirmedChecked(true);
        setSubmitError('');
        setPreviewError('');
        setPreviewNotice('');

        const fetchPreview = async () => {
            setLoadingPreview(true);
            try {
                const payload = JSON.parse(serializedPayload);
                const res = await whatsappService.previewPolicy(payload);
                if (!cancelled) {
                    setPreview(res?.preview || res || null);
                }
            } catch (err) {
                if (cancelled) return;
                const status = err?.response?.status;
                if (status === 403) {
                    setPreviewNotice(
                        isRTL
                            ? 'معاينة السياسة الكاملة متاحة للمشرفين فقط؛ يتم عرض ملخص الإرسال المحلي.'
                            : 'Full policy preview requires admin permissions; showing local dispatch summary.'
                    );
                } else {
                    setPreviewError(
                        err?.response?.data?.error ||
                        err?.message ||
                        (isRTL ? 'تعذر تحميل معاينة السياسة' : 'Unable to load policy preview')
                    );
                }
                setPreview(null);
            } finally {
                if (!cancelled) setLoadingPreview(false);
            }
        };

        fetchPreview();
        return () => {
            cancelled = true;
        };
    }, [isOpen, serializedPayload, isRTL]);

    useEffect(() => {
        if (!isOpen) return;
        const onKeyDown = (e) => {
            if (e.key === 'Escape' && !isSubmitting) {
                onClose?.();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [isOpen, isSubmitting, onClose]);

    if (!isOpen) return null;

    const recipientName = preview?.deliveryRecipient?.name || fallbackSummary?.recipientName || '—';
    const recipientRole = preview?.deliveryRecipient?.normalizedRole || preview?.deliveryRecipient?.role || previewPayload?.recipientRole || fallbackSummary?.recipientRole || '—';
    const recipientPhoneMasked = preview?.deliveryRecipient?.phoneMasked || maskPhoneForDisplay(fallbackSummary?.recipientPhone);

    const senderProvider = preview?.sender?.provider || fallbackSummary?.provider || 'CHATWOOT';
    const senderInbox = preview?.sender?.inboxId || fallbackSummary?.inboxId || null;
    const senderPhoneMasked = preview?.sender?.senderPhoneMasked || (fallbackSummary?.senderPhone ? maskPhoneForDisplay(fallbackSummary.senderPhone) : null);

    const templateName = preview?.template?.name || previewPayload?.templateName || fallbackSummary?.templateName || '—';
    const templateLanguage = preview?.template?.language || previewPayload?.language || fallbackSummary?.language || 'en_US';
    const renderedPreview = preview?.renderedPreview || fallbackSummary?.renderedPreview || '';

    const matchedRule = preview?.eventType || previewPayload?.eventType || fallbackSummary?.ruleLabel || '—';
    const isBlocked = preview?.decision === 'BLOCKED' || String(preview?.outcome || '').startsWith('BLOCK_');
    const isQuietHours = preview
        ? (preview.decision === 'WAIT_QUIET_HOURS' || Boolean(preview.quietHours?.active))
        : isKuwaitQuietHoursNow();
    const effectiveQuietHoursBypass = Boolean(quietHoursExceptionRequested && canBypassQuietHours);
    const requiresReason = Boolean(
        isResend ||
        effectiveQuietHoursBypass ||
        preview?.requiresReason ||
        fallbackSummary?.requiresReason
    );

    const reasonMissing = requiresReason && !operatorReason.trim();
    const cannotSubmit = loadingPreview || isSubmitting || isBlocked || !confirmedChecked || reasonMissing;

    const handleConfirmClick = async (e) => {
        e?.preventDefault();
        if (cannotSubmit) return;
        setSubmitError('');
        setInternalSubmitting(true);
        try {
            await onConfirm?.({
                operatorReason: operatorReason.trim() || null,
                quietHoursExceptionRequested: Boolean(quietHoursExceptionRequested && canBypassQuietHours),
                confirmed: true,
                preview
            });
        } catch (err) {
            setSubmitError(
                err?.response?.data?.reason ||
                err?.response?.data?.error ||
                err?.message ||
                (isRTL ? 'فشل إرسال إشعار واتساب' : 'Failed to send WhatsApp notification')
            );
        } finally {
            setInternalSubmitting(false);
        }
    };

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4"
            data-testid="whatsapp-confirm-send-modal"
            role="dialog"
            aria-modal="true"
            dir={isRTL ? 'rtl' : 'ltr'}
        >
            <div
                className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
                onClick={() => !isSubmitting && onClose?.()}
                aria-hidden="true"
            />
            <div className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 rounded-2xl shadow-2xl z-10 border border-slate-200 dark:border-slate-800">
                {/* Header */}
                <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800 sticky top-0 bg-white dark:bg-slate-900 z-10">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                            <span className="material-symbols-outlined text-xl">verified_user</span>
                        </div>
                        <div className="min-w-0">
                            <h3 className="font-extrabold text-sm sm:text-base text-slate-900 dark:text-white truncate">
                                {title || t('wa_presend_title', 'Confirm WhatsApp Notification')}
                            </h3>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                {t('wa_presend_subtitle', 'Review recipient, sender, template, and policy status before dispatching')}
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={isSubmitting}
                        className="inline-flex items-center justify-center h-8 w-8 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                        aria-label="Close"
                    >
                        <span className="material-symbols-outlined text-xl">close</span>
                    </button>
                </div>

                <form onSubmit={handleConfirmClick} className="p-5 space-y-4">
                    {loadingPreview && (
                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                            <span className="inline-block w-3.5 h-3.5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                            <span>{isRTL ? 'جاري التحقق من السياسة...' : 'Evaluating WhatsApp policy...'}</span>
                        </div>
                    )}

                    {previewNotice && (
                        <div className="p-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/60 text-sky-700 dark:text-sky-300 text-[11px]">
                            {previewNotice}
                        </div>
                    )}

                    {previewError && (
                        <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-300 text-[11px]">
                            {previewError}
                        </div>
                    )}

                    {(submitError || externalError) && (
                        <div
                            data-testid="whatsapp-confirm-error"
                            className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2"
                        >
                            <span className="material-symbols-outlined text-base shrink-0">error</span>
                            <span>{submitError || externalError}</span>
                        </div>
                    )}

                    {isBlocked && (
                        <div
                            data-testid="whatsapp-policy-blocked-banner"
                            className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs space-y-1"
                        >
                            <div className="font-bold flex items-center gap-1.5">
                                <span className="material-symbols-outlined text-base">block</span>
                                <span>{t('wa_presend_blocked_title', 'Action Blocked by Policy')}</span>
                            </div>
                            <p>{preview?.reason || (isRTL ? 'هذا الإجراء محظور بموجب سياسة واتساب الحالية.' : 'This action is blocked by current WhatsApp policy.')}</p>
                            {preview?.reasonCode && (
                                <p className="font-mono text-[10px] opacity-80">{preview.reasonCode}</p>
                            )}
                        </div>
                    )}

                    {!isBlocked && isQuietHours && (
                        <div
                            data-testid="whatsapp-quiet-hours-banner"
                            className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-200 text-xs space-y-2"
                        >
                            <div className="font-bold flex items-center gap-1.5">
                                <span className="material-symbols-outlined text-base">bedtime</span>
                                <span>{t('wa_presend_quiet_hours_warning', 'Currently inside quiet hours. Dispatch will be queued unless an exception reason is provided.')}</span>
                            </div>
                            {preview?.quietHours?.queuedDueAt && (
                                <p className="text-[11px] font-mono">
                                    {isRTL ? 'موعد الإرسال المجدول:' : 'Scheduled due:'} {new Date(preview.quietHours.queuedDueAt).toLocaleString()}
                                </p>
                            )}
                            {canBypassQuietHours ? (
                                <label className="flex items-center gap-2 pt-1 cursor-pointer select-none font-semibold">
                                    <input
                                        type="checkbox"
                                        data-testid="quiet-hours-exception-checkbox"
                                        checked={quietHoursExceptionRequested}
                                        onChange={(e) => setQuietHoursExceptionRequested(e.target.checked)}
                                        disabled={isSubmitting}
                                        className="rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                                    />
                                    <span>{t('wa_presend_quiet_hours_exception', 'Override quiet hours (send immediately)')}</span>
                                </label>
                            ) : (
                                <p className="text-[11px] opacity-80">
                                    {isRTL
                                        ? 'لا تملك صلاحية تجاوز ساعات الهدوء؛ سيتم جدولة الرسالة.'
                                        : 'You do not have permission to override quiet hours; message will be queued.'}
                                </p>
                            )}
                        </div>
                    )}

                    {/* Summary Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/80">
                            <span className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
                                {t('wa_presend_recipient', 'Recipient')}
                            </span>
                            <div className="font-bold text-slate-900 dark:text-white truncate">{recipientName}</div>
                            <div className="flex items-center gap-2 mt-0.5 text-[11px] text-slate-600 dark:text-slate-300">
                                <span className="font-mono" dir="ltr">{recipientPhoneMasked}</span>
                                <span className="px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700 text-[10px] uppercase font-bold">
                                    {recipientRole}
                                </span>
                            </div>
                        </div>

                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/80">
                            <span className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
                                {t('wa_presend_sender', 'Sender / Route')}
                            </span>
                            <div className="font-bold text-slate-900 dark:text-white">{senderProvider}</div>
                            <div className="text-[11px] text-slate-600 dark:text-slate-300 font-mono mt-0.5" dir="ltr">
                                {senderPhoneMasked || (senderInbox ? `Inbox #${senderInbox}` : 'Default Active Sender')}
                            </div>
                        </div>

                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/80">
                            <span className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
                                {t('wa_presend_rule', 'Matched Rule')}
                            </span>
                            <div className="font-mono font-bold text-slate-900 dark:text-white">{matchedRule}</div>
                            {preview?.versions?.ruleVersion && (
                                <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                                    v{preview.versions.ruleVersion}
                                </div>
                            )}
                        </div>

                        <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/80">
                            <span className="block text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1">
                                {t('wa_presend_timing', 'Dispatch Timing')}
                            </span>
                            <div className="font-bold text-slate-900 dark:text-white">
                                {isBlocked
                                    ? (isRTL ? 'محظور' : 'Blocked')
                                    : (isQuietHours && !effectiveQuietHoursBypass
                                        ? (isRTL ? 'مجدول (ساعات الهدوء)' : 'Queued (Quiet Hours)')
                                        : (isRTL ? 'فوري' : 'Immediate'))}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                                {preview?.quietHours?.timezone || KUWAIT_TIMEZONE} ({preview?.quietHours?.window || KUWAIT_QUIET_HOURS_WINDOW})
                            </div>
                        </div>
                    </div>

                    {/* Template Preview */}
                    <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-bold text-emerald-900 dark:text-emerald-200">
                                {t('wa_presend_template_preview', 'Template Preview')}
                            </span>
                            <span className="font-mono text-[10px] px-2 py-0.5 rounded-full bg-emerald-200/70 dark:bg-emerald-900 text-emerald-900 dark:text-emerald-200 font-bold">
                                {templateName} ({templateLanguage})
                            </span>
                        </div>
                        {renderedPreview ? (
                            <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-emerald-100 dark:border-emerald-900/50">
                                {renderedPreview}
                            </p>
                        ) : (
                            <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80 italic">
                                {isRTL
                                    ? `سيتم الإرسال باستخدام القالب المعتمد ${templateName}.`
                                    : `Will dispatch using approved template ${templateName}.`}
                            </p>
                        )}
                    </div>

                    {/* Operator Reason */}
                    <div>
                        <label htmlFor="wa-operator-reason" className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                            {t('wa_presend_reason_label', 'Operator Reason')}{' '}
                            {requiresReason ? (
                                <span className="text-rose-500">*</span>
                            ) : (
                                <span className="text-slate-400 font-normal">({isRTL ? 'اختياري' : 'Optional'})</span>
                            )}
                        </label>
                        <textarea
                            id="wa-operator-reason"
                            data-testid="operator-reason-input"
                            rows={2}
                            value={operatorReason}
                            onChange={(e) => setOperatorReason(e.target.value)}
                            disabled={isSubmitting || isBlocked}
                            placeholder={t('wa_presend_reason_placeholder', 'Enter reason for sending or overriding policy...')}
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-50"
                        />
                        {reasonMissing && (
                            <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-1">
                                {t('wa_presend_reason_required', 'An operator reason is required for this action')}
                            </p>
                        )}
                    </div>

                    {/* Explicit Confirmation Checkbox */}
                    <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                        <input
                            type="checkbox"
                            data-testid="explicit-confirm-checkbox"
                            checked={confirmedChecked}
                            onChange={(e) => setConfirmedChecked(e.target.checked)}
                            disabled={isSubmitting || isBlocked}
                            className="rounded border-slate-300 text-primary focus:ring-primary"
                        />
                        <span>
                            {isRTL
                                ? 'أؤكد مراجعة المستلم والقالب وحالة السياسة قبل الإرسال.'
                                : 'I confirm the recipient, template, and policy details above.'}
                        </span>
                    </label>

                    {/* Actions */}
                    <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
                        <button
                            type="button"
                            onClick={onClose}
                            disabled={isSubmitting}
                            className="px-3.5 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                        >
                            {t('wa_presend_cancel_btn', 'Cancel')}
                        </button>
                        <button
                            type="submit"
                            data-testid="confirm-send-whatsapp-btn"
                            disabled={cannotSubmit}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-white text-xs font-bold shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {isSubmitting ? (
                                <>
                                    <span className="inline-block w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                                    <span>{isRTL ? 'جاري الإرسال...' : 'Sending...'}</span>
                                </>
                            ) : (
                                <>
                                    <span className="material-symbols-outlined text-sm">send</span>
                                    <span>{confirmLabel || t('wa_presend_confirm_btn', 'Send Notification')}</span>
                                </>
                            )}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

WhatsAppConfirmSendModal.propTypes = {
    isOpen: PropTypes.bool.isRequired,
    onClose: PropTypes.func.isRequired,
    onConfirm: PropTypes.func.isRequired,
    previewPayload: PropTypes.object,
    fallbackSummary: PropTypes.object,
    title: PropTypes.string,
    confirmLabel: PropTypes.string,
    isResend: PropTypes.bool,
    isSubmitting: PropTypes.bool,
    externalError: PropTypes.string,
    canBypassQuietHours: PropTypes.bool
};

export default WhatsAppConfirmSendModal;
