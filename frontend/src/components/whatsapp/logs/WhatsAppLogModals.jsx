import React, { useEffect, useState } from 'react';
import { useAuth } from '../../../context/AuthContext';
import { canUserBypassQuietHours, isKuwaitQuietHoursNow } from '../../../utils/kuwaitQuietHours';

const PROVIDER_OPTIONS = [
    { value: 'CHATWOOT', label: 'Chatwoot (Inbox)' },
    { value: 'META', label: 'Meta Cloud API' },
    { value: 'EVOLUTION', label: 'Evolution API' },
    { value: 'SHIPMENT_WHATSAPP', label: 'Target Gateway (SHIPMENT_WHATSAPP)' }
];

export const RevealLogModal = ({
    log,
    isOpen,
    onClose,
    onSubmit,
    submitting = false,
    lang = 'en',
    isRTL = false,
    t = (k) => k
}) => {
    const isAr = lang === 'ar';
    const [reason, setReason] = useState('');
    const [target, setTarget] = useState('BOTH');
    const [error, setError] = useState('');

    const isOtp = Boolean(
        log && (
            String(log.messageCategory || '').toUpperCase() === 'AUTH_OTP' ||
            ['auth_otp', 'auth_otp_login', 'receiver_location_otp', 'login_otp'].includes(String(log.eventType || '').toLowerCase()) ||
            String(log.templateName || '').toLowerCase() === 'otptargetlogin'
        )
    );

    useEffect(() => {
        if (isOpen) {
            setReason('');
            setTarget(isOtp ? 'PHONE' : 'BOTH');
            setError('');
        }
    }, [isOpen, isOtp, log?.id]);

    if (!isOpen || !log) return null;

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!reason.trim()) {
            setError(isAr ? 'يرجى إدخال سبب الكشف عن البيانات' : 'Audit reason is required.');
            return;
        }
        setError('');
        await onSubmit?.(log.id, { reason: reason.trim(), target });
    };

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
            dir={isRTL ? 'rtl' : 'ltr'}
            role="dialog"
            aria-modal="true"
            data-testid="reveal-log-modal"
        >
            <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                        {t('wa_reveal_title') !== 'wa_reveal_title' ? t('wa_reveal_title') : (isAr ? 'كشف البيانات المحجوبة' : 'Reveal Masked Log Data')}
                    </h3>
                    <button
                        type="button"
                        onClick={onClose}
                        className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-sm px-2 py-1"
                    >
                        ✕
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="p-5 space-y-4">
                    <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200">
                        {t('wa_reveal_warning') !== 'wa_reveal_warning'
                            ? t('wa_reveal_warning')
                            : (isAr ? 'سيتم تسجيل عملية الوصول هذه في سجل التدقيق الأمني.' : 'This access will be recorded in the security audit log.')}
                    </div>

                    {isOtp && (
                        <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-200">
                            {t('wa_reveal_otp_blocked') !== 'wa_reveal_otp_blocked'
                                ? t('wa_reveal_otp_blocked')
                                : (isAr ? 'لا يمكن كشف محتوى رسائل رموز التحقق (OTP) لأسباب أمنية.' : 'OTP message payloads cannot be revealed for security reasons.')}
                        </div>
                    )}

                    <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            {t('wa_reveal_scope') !== 'wa_reveal_scope' ? t('wa_reveal_scope') : (isAr ? 'نطاق الكشف' : 'Reveal Scope')}
                        </label>
                        <select
                            value={target}
                            onChange={(e) => setTarget(e.target.value)}
                            aria-label="Reveal Scope"
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                        >
                            <option value="PHONE">
                                {t('wa_reveal_scope_phone') !== 'wa_reveal_scope_phone' ? t('wa_reveal_scope_phone') : (isAr ? 'رقم هاتف المستلم' : 'Recipient Phone Number')}
                            </option>
                            {!isOtp && (
                                <option value="PAYLOAD">
                                    {t('wa_reveal_scope_payload') !== 'wa_reveal_scope_payload' ? t('wa_reveal_scope_payload') : (isAr ? 'محتوى الرسالة (Payload)' : 'Message Payload')}
                                </option>
                            )}
                            {!isOtp && (
                                <option value="BOTH">
                                    {isAr ? 'الهاتف والمحتوى معاً' : 'Phone & Payload'}
                                </option>
                            )}
                        </select>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            {t('wa_reveal_reason_label') !== 'wa_reveal_reason_label' ? t('wa_reveal_reason_label') : (isAr ? 'سبب التدقيق *' : 'Audit Reason *')}
                        </label>
                        <textarea
                            rows={3}
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder={t('wa_reveal_reason_placeholder') !== 'wa_reveal_reason_placeholder'
                                ? t('wa_reveal_reason_placeholder')
                                : (isAr ? 'لماذا تحتاج إلى عرض البيانات غير المحجوبة؟' : 'Why do you need to view unmasked data?')}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                        />
                        {error && <p className="mt-1 text-xs text-rose-600">{error}</p>}
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                            {isAr ? 'إلغاء' : 'Cancel'}
                        </button>
                        <button
                            type="submit"
                            disabled={submitting}
                            className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50"
                        >
                            {submitting
                                ? (isAr ? 'جاري الكشف...' : 'Revealing...')
                                : (t('wa_reveal_submit_btn') !== 'wa_reveal_submit_btn' ? t('wa_reveal_submit_btn') : (isAr ? 'كشف وتسجيل الوصول' : 'Reveal & Log Access'))}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export const ResendLogModal = ({
    log,
    isOpen,
    onClose,
    onSubmit,
    submitting = false,
    lang = 'en',
    isRTL = false,
    canBypassQuietHours: canBypassProp
}) => {
    const isAr = lang === 'ar';
    const auth = useAuth();
    const canBypassQuietHours = typeof canBypassProp === 'boolean'
        ? canBypassProp
        : canUserBypassQuietHours(auth, log?.messageCategory || 'SHIPMENT_LIFECYCLE');
    const [operatorReason, setOperatorReason] = useState('');
    const [quietHoursExceptionRequested, setQuietHoursExceptionRequested] = useState(false);
    const [error, setError] = useState('');
    const isQuietHours = isKuwaitQuietHoursNow();

    useEffect(() => {
        if (isOpen) {
            setOperatorReason('');
            setQuietHoursExceptionRequested(false);
            setError('');
        }
    }, [isOpen, log?.id]);

    if (!isOpen || !log) return null;

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!operatorReason.trim()) {
            setError(isAr ? 'يرجى إدخال سبب إعادة الإرسال' : 'Operator reason is required to resend.');
            return;
        }
        setError('');
        await onSubmit?.(log.id, {
            operatorReason: operatorReason.trim(),
            confirmed: true,
            ...(quietHoursExceptionRequested && canBypassQuietHours
                ? { quietHoursExceptionRequested: true }
                : {})
        });
    };

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
            dir={isRTL ? 'rtl' : 'ltr'}
            role="dialog"
            aria-modal="true"
            data-testid="resend-log-modal"
        >
            <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                        {isAr ? 'تأكيد إعادة إرسال الإشعار' : 'Confirm Notification Resend'}
                    </h3>
                    <button
                        type="button"
                        onClick={onClose}
                        className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-sm px-2 py-1"
                    >
                        ✕
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="p-5 space-y-4">
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-3 text-xs text-slate-700 dark:text-slate-300 space-y-1">
                        <div>
                            <span className="font-semibold">{isAr ? 'رقم الشحنة:' : 'Tracking:'}</span>{' '}
                            {log.trackingNumber || log.shipmentId || '—'}
                        </div>
                        <div>
                            <span className="font-semibold">{isAr ? 'الحدث:' : 'Event:'}</span>{' '}
                            {log.eventType} ({log.recipientRole})
                        </div>
                        <div>
                            <span className="font-semibold">{isAr ? 'المستلم:' : 'Recipient:'}</span>{' '}
                            {log.recipientPhoneMasked || log.recipientPhone || '****'}
                        </div>
                    </div>

                    {isQuietHours && (
                        <div
                            data-testid="resend-quiet-hours-banner"
                            className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-800 dark:text-amber-200 space-y-1.5"
                        >
                            <div className="font-semibold">
                                {isAr
                                    ? 'ساعات الهدوء نشطة حالياً (22:00-08:00 بتوقيت الكويت). سيتم جدولة إعادة الإرسال ما لم يتم التجاوز.'
                                    : 'Quiet hours active (22:00-08:00 Asia/Kuwait). Resend will be queued unless overridden.'}
                            </div>
                            {canBypassQuietHours ? (
                                <label className="flex items-center gap-2 cursor-pointer select-none font-bold">
                                    <input
                                        type="checkbox"
                                        data-testid="resend-quiet-hours-exception-checkbox"
                                        checked={quietHoursExceptionRequested}
                                        onChange={(e) => setQuietHoursExceptionRequested(e.target.checked)}
                                        disabled={submitting}
                                    />
                                    <span>
                                        {isAr
                                            ? 'تجاوز ساعات الهدوء (إرسال فوري)'
                                            : 'Override quiet hours (send immediately)'}
                                    </span>
                                </label>
                            ) : (
                                <p className="text-[11px] opacity-80">
                                    {isAr
                                        ? 'لا تملك صلاحية تجاوز ساعات الهدوء؛ سيتم جدولة الرسالة.'
                                        : 'You do not have permission to override quiet hours; message will be queued.'}
                                </p>
                            )}
                        </div>
                    )}

                    <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            {isAr ? 'سبب إعادة الإرسال *' : 'Operator Reason *'}
                        </label>
                        <textarea
                            rows={3}
                            value={operatorReason}
                            onChange={(e) => setOperatorReason(e.target.value)}
                            placeholder={isAr ? 'أدخل سبب إعادة الإرسال للتدقيق...' : 'Enter reason for resending this notification...'}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                        />
                        {error && <p className="mt-1 text-xs text-rose-600">{error}</p>}
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                            {isAr ? 'إلغاء' : 'Cancel'}
                        </button>
                        <button
                            type="submit"
                            disabled={submitting}
                            className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-medium hover:bg-emerald-700 disabled:opacity-50"
                        >
                            {submitting
                                ? (isAr ? 'جاري الإرسال...' : 'Resending...')
                                : (isAr ? 'تأكيد وإعادة الإرسال' : 'Confirm Resend')}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export const FallbackDecisionModal = ({
    approval,
    mode = 'approve',
    isOpen,
    onClose,
    onSubmit,
    submitting = false,
    lang = 'en',
    isRTL = false,
    t = (k) => k
}) => {
    const isAr = lang === 'ar';
    const isApprove = mode === 'approve';
    const [chosenProvider, setChosenProvider] = useState('META');
    const [chosenSenderId, setChosenSenderId] = useState('');
    const [chosenInboxId, setChosenInboxId] = useState('');
    const [decisionReason, setDecisionReason] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
        if (isOpen && approval) {
            setChosenProvider(approval.requestedProvider || 'META');
            setChosenSenderId(approval.requestedSenderId || '');
            setChosenInboxId(approval.requestedInboxId || '');
            setDecisionReason('');
            setError('');
        }
    }, [isOpen, approval]);

    if (!isOpen || !approval) return null;

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!decisionReason.trim()) {
            setError(isAr ? 'سبب القرار مطلوب' : 'Decision reason is required.');
            return;
        }
        if (isApprove && !chosenProvider) {
            setError(isAr ? 'يرجى اختيار المزود البديل' : 'Chosen provider is required.');
            return;
        }
        setError('');
        if (isApprove) {
            await onSubmit?.(approval.id, {
                chosenProvider,
                chosenSenderId: chosenSenderId.trim() || undefined,
                chosenInboxId: chosenInboxId.trim() || undefined,
                decisionReason: decisionReason.trim()
            });
        } else {
            await onSubmit?.(approval.id, {
                decisionReason: decisionReason.trim()
            });
        }
    };

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
            dir={isRTL ? 'rtl' : 'ltr'}
            role="dialog"
            aria-modal="true"
            data-testid="fallback-decision-modal"
        >
            <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                        {isApprove
                            ? (t('wa_fallback_approve_btn') !== 'wa_fallback_approve_btn' ? t('wa_fallback_approve_btn') : (isAr ? 'اعتماد المسار البديل' : 'Approve Fallback'))
                            : (t('wa_fallback_reject_btn') !== 'wa_fallback_reject_btn' ? t('wa_fallback_reject_btn') : (isAr ? 'رفض المسار البديل' : 'Reject Fallback'))}
                    </h3>
                    <button
                        type="button"
                        onClick={onClose}
                        className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-sm px-2 py-1"
                    >
                        ✕
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="p-5 space-y-4">
                    {isApprove && (
                        <>
                            <div>
                                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                                    {t('wa_fallback_chosen_provider') !== 'wa_fallback_chosen_provider' ? t('wa_fallback_chosen_provider') : (isAr ? 'المزود المختار' : 'Chosen Provider')}
                                </label>
                                <select
                                    value={chosenProvider}
                                    onChange={(e) => setChosenProvider(e.target.value)}
                                    aria-label="Chosen Provider"
                                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                                >
                                    {PROVIDER_OPTIONS.map((opt) => (
                                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                                    ))}
                                </select>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                                        {isAr ? 'معرف المرسل (Sender ID)' : 'Chosen Sender ID'}
                                    </label>
                                    <input
                                        type="text"
                                        value={chosenSenderId}
                                        onChange={(e) => setChosenSenderId(e.target.value)}
                                        placeholder={isAr ? 'مثال: sender-2' : 'e.g. 96596749435'}
                                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                                        {isAr ? 'معرف صندوق الوارد (Inbox ID)' : 'Chosen Inbox ID'}
                                    </label>
                                    <input
                                        type="text"
                                        value={chosenInboxId}
                                        onChange={(e) => setChosenInboxId(e.target.value)}
                                        placeholder="e.g. 2"
                                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                                    />
                                </div>
                            </div>
                        </>
                    )}

                    <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            {t('wa_fallback_decision_reason') !== 'wa_fallback_decision_reason' ? t('wa_fallback_decision_reason') : (isAr ? 'سبب القرار *' : 'Decision Reason *')}
                        </label>
                        <textarea
                            rows={3}
                            value={decisionReason}
                            onChange={(e) => setDecisionReason(e.target.value)}
                            placeholder={isAr ? 'اذكر سبب الموافقة أو الرفض...' : 'Explain why this fallback is approved or rejected...'}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                        />
                        {error && <p className="mt-1 text-xs text-rose-600">{error}</p>}
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                            {isAr ? 'إلغاء' : 'Cancel'}
                        </button>
                        <button
                            type="submit"
                            disabled={submitting}
                            className={`px-4 py-2 rounded-lg text-white text-sm font-medium disabled:opacity-50 ${
                                isApprove ? 'bg-indigo-600 hover:bg-indigo-700' : 'bg-rose-600 hover:bg-rose-700'
                            }`}
                        >
                            {submitting
                                ? (isAr ? 'جاري التنفيذ...' : 'Submitting...')
                                : (isApprove ? (isAr ? 'اعتماد وإرسال' : 'Approve & Execute') : (isAr ? 'تأكيد الرفض' : 'Confirm Reject'))}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export const AlertActionModal = ({
    alert,
    mode = 'acknowledge',
    isOpen,
    onClose,
    onSubmit,
    submitting = false,
    lang = 'en',
    isRTL = false
}) => {
    const isAr = lang === 'ar';
    const isResolve = mode === 'resolve';
    const [note, setNote] = useState('');

    useEffect(() => {
        if (isOpen) setNote('');
    }, [isOpen, alert?.id, mode]);

    if (!isOpen || !alert) return null;

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (isResolve) {
            await onSubmit?.(alert.id, { resolutionNote: note.trim() || undefined });
        } else {
            await onSubmit?.(alert.id, { note: note.trim() || undefined });
        }
    };

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
            dir={isRTL ? 'rtl' : 'ltr'}
            role="dialog"
            aria-modal="true"
            data-testid="alert-action-modal"
        >
            <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                        {isResolve
                            ? (isAr ? 'حل التنبيه التشغيلي' : 'Resolve Operational Alert')
                            : (isAr ? 'الإقرار بالتنبيه التشغيلي' : 'Acknowledge Operational Alert')}
                    </h3>
                    <button
                        type="button"
                        onClick={onClose}
                        className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-sm px-2 py-1"
                    >
                        ✕
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="p-5 space-y-4">
                    <div className="rounded-lg bg-slate-50 dark:bg-slate-800/70 p-3 text-xs text-slate-700 dark:text-slate-300">
                        <div className="font-semibold">{alert.alertType}</div>
                        <div className="mt-1">{alert.summary}</div>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                            {isResolve
                                ? (isAr ? 'ملاحظة الحل (اختياري)' : 'Resolution Note (optional)')
                                : (isAr ? 'ملاحظة الإقرار (اختياري)' : 'Acknowledgement Note (optional)')}
                        </label>
                        <textarea
                            rows={3}
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            placeholder={isAr ? 'أضف ملاحظة تشغيلية...' : 'Add an operational note...'}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                        />
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                            {isAr ? 'إلغاء' : 'Cancel'}
                        </button>
                        <button
                            type="submit"
                            disabled={submitting}
                            className={`px-4 py-2 rounded-lg text-white text-sm font-medium disabled:opacity-50 ${
                                isResolve ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-amber-600 hover:bg-amber-700'
                            }`}
                        >
                            {submitting
                                ? (isAr ? 'جاري الحفظ...' : 'Saving...')
                                : (isResolve ? (isAr ? 'تأكيد الحل' : 'Confirm Resolve') : (isAr ? 'تأكيد الإقرار' : 'Confirm Acknowledge'))}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};
