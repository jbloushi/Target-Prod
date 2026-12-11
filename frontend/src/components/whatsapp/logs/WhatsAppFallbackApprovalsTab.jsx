import React, { useCallback, useEffect, useState } from 'react';
import { whatsappService } from '../../../services/api';
import { FallbackDecisionModal } from './WhatsAppLogModals';

const STATUS_BADGE = {
    PENDING: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    APPROVED: 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
    EXECUTED: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
    REJECTED: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
    EXPIRED: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
};

export const WhatsAppFallbackApprovalsTab = ({
    canApproveFallback = false,
    onCountChange,
    enqueueSnackbar,
    lang = 'en',
    isRTL = false,
    t = (k) => k
}) => {
    const isAr = lang === 'ar';
    const [statusFilter, setStatusFilter] = useState('PENDING');
    const [approvals, setApprovals] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [modalState, setModalState] = useState({ open: false, approval: null, mode: 'approve' });
    const [submitting, setSubmitting] = useState(false);

    const fetchApprovals = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const res = await whatsappService.listFallbackApprovals({
                status: statusFilter === 'ALL' ? undefined : statusFilter,
                limit: 50
            });
            const list = res?.approvals || res?.data?.approvals || [];
            setApprovals(list);
            if (statusFilter === 'PENDING') {
                onCountChange?.(res?.total ?? list.length);
            }
        } catch (err) {
            setError(err?.response?.data?.error || err?.message || 'Failed to load fallback approvals');
        } finally {
            setLoading(false);
        }
    }, [statusFilter, onCountChange]);

    useEffect(() => {
        fetchApprovals();
    }, [fetchApprovals]);

    const handleDecision = async (id, payload) => {
        setSubmitting(true);
        try {
            if (modalState.mode === 'approve') {
                await whatsappService.approveFallback(id, payload);
                enqueueSnackbar?.(
                    isAr ? 'تم اعتماد المسار البديل وتنفيذ الإرسال' : 'Fallback approved and dispatched',
                    { variant: 'success' }
                );
            } else {
                await whatsappService.rejectFallback(id, payload);
                enqueueSnackbar?.(
                    isAr ? 'تم رفض المسار البديل' : 'Fallback request rejected',
                    { variant: 'info' }
                );
            }
            setModalState({ open: false, approval: null, mode: 'approve' });
            await fetchApprovals();
        } catch (err) {
            enqueueSnackbar?.(
                err?.response?.data?.error || err?.message || 'Fallback decision failed',
                { variant: 'error' }
            );
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="space-y-4" data-testid="fallback-approvals-tab">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                        {t('wa_fallback_approval_title') !== 'wa_fallback_approval_title'
                            ? t('wa_fallback_approval_title')
                            : (isAr ? 'موافقات الإرسال البديل' : 'Fallback Dispatch Approvals')}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                        {t('wa_fallback_approval_desc') !== 'wa_fallback_approval_desc'
                            ? t('wa_fallback_approval_desc')
                            : (isAr ? 'تتطلب عمليات التحويل البديل موافقة المشغل قبل الإرسال عبر مزود أو مرسل بديل.' : 'Primary dispatch requires operator approval before falling back to an alternate provider/sender.')}
                    </p>
                </div>

                <div className="flex items-center gap-2">
                    <select
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                        aria-label="Fallback Status Filter"
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                    >
                        <option value="PENDING">{isAr ? 'قيد الانتظار' : 'Pending'}</option>
                        <option value="EXECUTED">{isAr ? 'تم التنفيذ' : 'Executed'}</option>
                        <option value="APPROVED">{isAr ? 'معتمد' : 'Approved'}</option>
                        <option value="REJECTED">{isAr ? 'مرفوض' : 'Rejected'}</option>
                        <option value="ALL">{isAr ? 'الكل' : 'All'}</option>
                    </select>
                    <button
                        type="button"
                        onClick={fetchApprovals}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                        {isAr ? 'تحديث' : 'Refresh'}
                    </button>
                </div>
            </div>

            {error && (
                <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-sm text-rose-700 dark:text-rose-200">
                    {error}
                </div>
            )}

            {loading && approvals.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                    {isAr ? 'جاري تحميل طلبات الموافقة...' : 'Loading fallback approval tasks...'}
                </div>
            ) : approvals.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                    {isAr ? 'لا توجد طلبات موافقة بديلة مطابقة.' : 'No fallback approval tasks found.'}
                </div>
            ) : (
                <div className="space-y-3">
                    {approvals.map((item) => {
                        const statusKey = String(item.status || 'PENDING').toUpperCase();
                        const badgeClass = STATUS_BADGE[statusKey] || STATUS_BADGE.PENDING;
                        const isPending = statusKey === 'PENDING';
                        return (
                            <div
                                key={item.id}
                                data-testid={`fallback-card-${item.id}`}
                                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 shadow-xs"
                            >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div className="space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold border ${badgeClass}`}>
                                                {statusKey}
                                            </span>
                                            <span className="text-sm font-semibold text-slate-900 dark:text-white">
                                                {item.trackingNumber || item.notificationLog?.trackingNumber || item.notificationLogId}
                                            </span>
                                            {item.eventType && (
                                                <span className="text-xs px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                                    {item.eventType}
                                                </span>
                                            )}
                                        </div>
                                        <div className="text-xs text-slate-500 dark:text-slate-400">
                                            {isAr ? 'المزود المطلوب:' : 'Requested Provider:'}{' '}
                                            <span className="font-medium text-slate-700 dark:text-slate-200">{item.requestedProvider || '—'}</span>
                                            {item.requestedSenderId && (
                                                <> • {isAr ? 'المرسل:' : 'Sender:'} <span className="font-mono">{item.requestedSenderId}</span></>
                                            )}
                                            {item.chosenProvider && (
                                                <> • {isAr ? 'المزود المختار:' : 'Chosen:'} <span className="font-medium text-emerald-700 dark:text-emerald-300">{item.chosenProvider}</span></>
                                            )}
                                        </div>
                                    </div>

                                    {isPending && canApproveFallback && (
                                        <div className="flex items-center gap-2">
                                            <button
                                                type="button"
                                                data-testid={`approve-fallback-${item.id}`}
                                                onClick={() => setModalState({ open: true, approval: item, mode: 'approve' })}
                                                className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
                                            >
                                                {t('wa_fallback_approve_btn') !== 'wa_fallback_approve_btn' ? t('wa_fallback_approve_btn') : (isAr ? 'اعتماد' : 'Approve Fallback')}
                                            </button>
                                            <button
                                                type="button"
                                                data-testid={`reject-fallback-${item.id}`}
                                                onClick={() => setModalState({ open: true, approval: item, mode: 'reject' })}
                                                className="px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 text-xs font-medium hover:bg-rose-50 dark:hover:bg-rose-950/30"
                                            >
                                                {t('wa_fallback_reject_btn') !== 'wa_fallback_reject_btn' ? t('wa_fallback_reject_btn') : (isAr ? 'رفض' : 'Reject Fallback')}
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {item.requestReason && (
                                    <div className="text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 rounded-lg p-2.5">
                                        <span className="font-semibold">{isAr ? 'سبب الطلب:' : 'Request Reason:'}</span> {item.requestReason}
                                    </div>
                                )}

                                {item.decisionReason && (
                                    <div className="text-xs text-slate-700 dark:text-slate-300 bg-indigo-50/70 dark:bg-indigo-950/30 rounded-lg p-2.5">
                                        <span className="font-semibold">{isAr ? 'قرار المشغل:' : 'Decision Reason:'}</span> {item.decisionReason}
                                        {item.approvedByName && <span className="opacity-75"> ({item.approvedByName})</span>}
                                    </div>
                                )}

                                {item.previousAttemptEvidence && (
                                    <div className="text-xs">
                                        <div className="font-semibold text-slate-600 dark:text-slate-400 mb-1">
                                            {isAr ? 'أدلة المحاولة السابقة:' : 'Previous Attempt Evidence:'}
                                        </div>
                                        <pre className="rounded-lg bg-slate-900 text-slate-100 p-2.5 overflow-x-auto text-[11px] leading-relaxed">
                                            {typeof item.previousAttemptEvidence === 'string'
                                                ? item.previousAttemptEvidence
                                                : JSON.stringify(item.previousAttemptEvidence, null, 2)}
                                        </pre>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            <FallbackDecisionModal
                approval={modalState.approval}
                mode={modalState.mode}
                isOpen={modalState.open}
                onClose={() => setModalState({ open: false, approval: null, mode: 'approve' })}
                onSubmit={handleDecision}
                submitting={submitting}
                lang={lang}
                isRTL={isRTL}
                t={t}
            />
        </div>
    );
};

export default WhatsAppFallbackApprovalsTab;
