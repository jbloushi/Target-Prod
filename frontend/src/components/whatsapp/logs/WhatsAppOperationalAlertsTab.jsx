import React, { useCallback, useEffect, useState } from 'react';
import { whatsappService } from '../../../services/api';
import { AlertActionModal } from './WhatsAppLogModals';

const ALERT_STATUS_BADGE = {
    OPEN: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
    ACKNOWLEDGED: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    RESOLVED: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
};

const SEVERITY_BADGE = {
    HIGH: 'bg-rose-100 dark:bg-rose-900/50 text-rose-800 dark:text-rose-200',
    MEDIUM: 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200',
    LOW: 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
};

const ALERT_TYPES = [
    'ALL',
    'UNEXPECTED_SENDER',
    'SUSPECTED_DUPLICATE',
    'OVERDUE_QUEUE',
    'MISSING_RECEIPT',
    'AMBIGUOUS_TIMEOUT',
    'AMBIGUOUS_DISPATCH_REVIEW',
    'POLICY_LOOKUP_FAILURE'
];

export const WhatsAppOperationalAlertsTab = ({
    canManageAlerts = false,
    onCountChange,
    enqueueSnackbar,
    lang = 'en',
    isRTL = false,
    t = (k) => k
}) => {
    const isAr = lang === 'ar';
    const [statusFilter, setStatusFilter] = useState('OPEN');
    const [typeFilter, setTypeFilter] = useState('ALL');
    const [severityFilter, setSeverityFilter] = useState('ALL');
    const [alerts, setAlerts] = useState([]);
    const [loading, setLoading] = useState(false);
    const [sweeping, setSweeping] = useState(false);
    const [error, setError] = useState(null);
    const [modalState, setModalState] = useState({ open: false, alert: null, mode: 'acknowledge' });
    const [submitting, setSubmitting] = useState(false);

    const fetchAlerts = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const res = await whatsappService.listAlerts({
                status: statusFilter,
                alertType: typeFilter,
                severity: severityFilter,
                limit: 50
            });
            const list = res?.alerts || res?.data?.alerts || [];
            setAlerts(list);
            if (statusFilter === 'OPEN' && typeFilter === 'ALL' && severityFilter === 'ALL') {
                onCountChange?.(res?.total ?? list.length);
            }
        } catch (err) {
            setError(err?.response?.data?.error || err?.message || 'Failed to load operational alerts');
        } finally {
            setLoading(false);
        }
    }, [statusFilter, typeFilter, severityFilter, onCountChange]);

    useEffect(() => {
        fetchAlerts();
    }, [fetchAlerts]);

    const handleSweep = async () => {
        setSweeping(true);
        try {
            const res = await whatsappService.sweepAlerts();
            const overdue = res?.overdueQueueCount ?? 0;
            const missing = res?.missingReceiptCount ?? 0;
            enqueueSnackbar?.(
                isAr
                    ? `تم الفحص: ${overdue} طابور متأخر، ${missing} إيصال مفقود`
                    : `Alert sweep complete: ${overdue} overdue queued, ${missing} missing receipts`,
                { variant: 'info' }
            );
            await fetchAlerts();
        } catch (err) {
            enqueueSnackbar?.(err?.response?.data?.error || err?.message || 'Alert sweep failed', { variant: 'error' });
        } finally {
            setSweeping(false);
        }
    };

    const handleAlertAction = async (id, payload) => {
        setSubmitting(true);
        try {
            if (modalState.mode === 'resolve') {
                await whatsappService.resolveAlert(id, payload);
                enqueueSnackbar?.(isAr ? 'تم حل التنبيه بنجاح' : 'Operational alert resolved', { variant: 'success' });
            } else {
                await whatsappService.acknowledgeAlert(id, payload);
                enqueueSnackbar?.(isAr ? 'تم الإقرار بالتنبيه' : 'Operational alert acknowledged', { variant: 'info' });
            }
            setModalState({ open: false, alert: null, mode: 'acknowledge' });
            await fetchAlerts();
        } catch (err) {
            enqueueSnackbar?.(err?.response?.data?.error || err?.message || 'Alert update failed', { variant: 'error' });
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="space-y-4" data-testid="operational-alerts-tab">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                        {t('wa_alerts_title') !== 'wa_alerts_title' ? t('wa_alerts_title') : (isAr ? 'التنبيهات التشغيلية' : 'Operational Alerts')}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                        {isAr
                            ? 'مراقبة المرسلين غير المتوقعين، التكرارات المحتملة، الطوابير المتأخرة، وإيصالات الاستلام المفقودة.'
                            : 'Monitors unexpected senders, suspected duplicates, overdue queues, missing receipts, and ambiguous timeouts.'}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <select
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                        aria-label="Alert Status Filter"
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                    >
                        <option value="OPEN">{t('wa_alert_status_open') !== 'wa_alert_status_open' ? t('wa_alert_status_open') : 'Open'}</option>
                        <option value="ACKNOWLEDGED">{t('wa_alert_status_acknowledged') !== 'wa_alert_status_acknowledged' ? t('wa_alert_status_acknowledged') : 'Acknowledged'}</option>
                        <option value="RESOLVED">{t('wa_alert_status_resolved') !== 'wa_alert_status_resolved' ? t('wa_alert_status_resolved') : 'Resolved'}</option>
                        <option value="ALL">{isAr ? 'كل الحالات' : 'All Statuses'}</option>
                    </select>

                    <select
                        value={typeFilter}
                        onChange={(e) => setTypeFilter(e.target.value)}
                        aria-label="Alert Type Filter"
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                    >
                        {ALERT_TYPES.map((type) => (
                            <option key={type} value={type}>{type === 'ALL' ? (isAr ? 'كل الأنواع' : 'All Types') : type}</option>
                        ))}
                    </select>

                    <select
                        value={severityFilter}
                        onChange={(e) => setSeverityFilter(e.target.value)}
                        aria-label="Alert Severity Filter"
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                    >
                        <option value="ALL">{isAr ? 'كل الأولويات' : 'All Severities'}</option>
                        <option value="HIGH">HIGH</option>
                        <option value="MEDIUM">MEDIUM</option>
                        <option value="LOW">LOW</option>
                    </select>

                    {canManageAlerts && (
                        <button
                            type="button"
                            data-testid="sweep-alerts-btn"
                            disabled={sweeping}
                            onClick={handleSweep}
                            className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50"
                        >
                            {sweeping
                                ? (isAr ? 'جاري الفحص...' : 'Sweeping...')
                                : (t('wa_alerts_sweep') !== 'wa_alerts_sweep' ? t('wa_alerts_sweep') : (isAr ? 'تشغيل فحص التنبيهات' : 'Run Alert Sweep'))}
                        </button>
                    )}
                </div>
            </div>

            {error && (
                <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-sm text-rose-700 dark:text-rose-200">
                    {error}
                </div>
            )}

            {loading && alerts.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                    {isAr ? 'جاري تحميل التنبيهات...' : 'Loading operational alerts...'}
                </div>
            ) : alerts.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                    {t('wa_empty_alerts') !== 'wa_empty_alerts' ? t('wa_empty_alerts') : (isAr ? 'لا توجد تنبيهات تشغيلية.' : 'No operational alerts found.')}
                </div>
            ) : (
                <div className="space-y-3">
                    {alerts.map((alert) => {
                        const statusKey = String(alert.status || 'OPEN').toUpperCase();
                        const sevKey = String(alert.severity || 'MEDIUM').toUpperCase();
                        return (
                            <div
                                key={alert.id}
                                data-testid={`alert-card-${alert.id}`}
                                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-2.5"
                            >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div className="space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold border ${ALERT_STATUS_BADGE[statusKey] || ALERT_STATUS_BADGE.OPEN}`}>
                                                {statusKey}
                                            </span>
                                            <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${SEVERITY_BADGE[sevKey] || SEVERITY_BADGE.MEDIUM}`}>
                                                {sevKey}
                                            </span>
                                            <span className="text-xs font-mono font-semibold text-slate-800 dark:text-slate-200">
                                                {alert.alertType}
                                            </span>
                                            {alert.trackingNumber && (
                                                <span className="text-xs px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                                    {alert.trackingNumber}
                                                </span>
                                            )}
                                            {alert.occurrenceCount > 1 && (
                                                <span className="text-[11px] text-slate-500">
                                                    ×{alert.occurrenceCount}
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-sm text-slate-800 dark:text-slate-200">{alert.summary}</p>
                                    </div>

                                    {canManageAlerts && statusKey !== 'RESOLVED' && (
                                        <div className="flex items-center gap-2">
                                            {statusKey === 'OPEN' && (
                                                <button
                                                    type="button"
                                                    data-testid={`ack-alert-${alert.id}`}
                                                    onClick={() => setModalState({ open: true, alert, mode: 'acknowledge' })}
                                                    className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 text-amber-700 dark:text-amber-300 text-xs font-medium hover:bg-amber-50 dark:hover:bg-amber-950/30"
                                                >
                                                    {t('wa_alert_acknowledge') !== 'wa_alert_acknowledge' ? t('wa_alert_acknowledge') : (isAr ? 'إقرار' : 'Acknowledge')}
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                data-testid={`resolve-alert-${alert.id}`}
                                                onClick={() => setModalState({ open: true, alert, mode: 'resolve' })}
                                                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700"
                                            >
                                                {t('wa_alert_resolve') !== 'wa_alert_resolve' ? t('wa_alert_resolve') : (isAr ? 'حل' : 'Resolve')}
                                            </button>
                                        </div>
                                    )}
                                </div>

                                {alert.resolutionReason && (
                                    <div className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 rounded-lg p-2">
                                        <span className="font-semibold">{isAr ? 'ملاحظة الحل:' : 'Resolution:'}</span> {alert.resolutionReason}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            <AlertActionModal
                alert={modalState.alert}
                mode={modalState.mode}
                isOpen={modalState.open}
                onClose={() => setModalState({ open: false, alert: null, mode: 'acknowledge' })}
                onSubmit={handleAlertAction}
                submitting={submitting}
                lang={lang}
                isRTL={isRTL}
            />
        </div>
    );
};

export default WhatsAppOperationalAlertsTab;
