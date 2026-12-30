import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../../context/AuthContext';
import { useLanguage } from '../../../context/LanguageContext';
import { whatsappService } from '../../../services/api';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';
import { CAPABILITIES } from '../../../utils/capabilities';
import { canUserBypassQuietHours } from '../../../utils/kuwaitQuietHours';
import NativeChatDrawer from '../../support/NativeChatDrawer';
import WhatsAppReportKpiHeader from './WhatsAppReportKpiHeader';
import WhatsAppLogsTableAndCards from './WhatsAppLogsTableAndCards';
import WhatsAppFallbackApprovalsTab from './WhatsAppFallbackApprovalsTab';
import WhatsAppOperationalAlertsTab from './WhatsAppOperationalAlertsTab';
import { ResendLogModal, RevealLogModal } from './WhatsAppLogModals';

const INITIAL_FILTERS = {
    search: '',
    shipment: '',
    bill: '',
    recipientSuffix: '',
    providerMessageId: '',
    chatwootMessageId: '',
    eventType: 'ALL',
    role: 'ALL',
    sender: '',
    provider: 'ALL',
    status: 'ALL',
    receiptState: 'ALL',
    dateRange: 'ALL',
    fromDate: '',
    toDate: ''
};

const buildQueryParams = (filters, extra = {}) => {
    const params = { ...extra };
    if (filters.search?.trim()) params.search = filters.search.trim();
    if (filters.shipment?.trim()) params.shipment = filters.shipment.trim();
    if (filters.bill?.trim()) params.bill = filters.bill.trim();
    if (filters.recipientSuffix?.trim()) params.recipientSuffix = filters.recipientSuffix.trim();
    if (filters.providerMessageId?.trim()) params.providerMessageId = filters.providerMessageId.trim();
    if (filters.chatwootMessageId?.trim()) params.chatwootMessageId = filters.chatwootMessageId.trim();
    if (filters.eventType && filters.eventType !== 'ALL') params.eventType = filters.eventType;
    if (filters.role && filters.role !== 'ALL') params.role = filters.role;
    if (filters.sender?.trim()) params.sender = filters.sender.trim();
    if (filters.provider && filters.provider !== 'ALL') params.provider = filters.provider;
    if (filters.status && filters.status !== 'ALL') params.status = filters.status;
    if (filters.receiptState && filters.receiptState !== 'ALL') params.receiptState = filters.receiptState;
    if (filters.fromDate || filters.toDate) {
        if (filters.fromDate) params.fromDate = filters.fromDate;
        if (filters.toDate) params.toDate = filters.toDate;
    } else if (filters.dateRange && filters.dateRange !== 'ALL') {
        params.dateRange = filters.dateRange;
    }
    return params;
};

export const WhatsAppLogsDashboard = ({ variant = 'v1' }) => {
    const languageCtx = useLanguage() || {};
    const lang = languageCtx.lang || 'en';
    const isRTL = Boolean(languageCtx.isRTL);
    const t = languageCtx.t || ((k) => k);
    const isAr = lang === 'ar';

    const auth = useAuth() || {};
    const user = auth.user;
    const can = auth.can || (() => false);
    const { enqueueSnackbar } = useSnackbar();

    const hasPageAccess = !user || ['admin', 'manager', 'accounting'].includes(user?.role) || can(CAPABILITIES.VIEW_FINANCE) || can(CAPABILITIES.MANAGE_SYSTEM_SETTINGS);
    const canRevealAndExport = Boolean(
        !user
            ? false
            : (can(CAPABILITIES.MANAGE_SYSTEM_SETTINGS) || can(CAPABILITIES.VIEW_FINANCE) || ['admin', 'manager', 'accounting'].includes(user?.role))
    );

    const [activeTab, setActiveTab] = useState('logs');
    const [filters, setFilters] = useState(INITIAL_FILTERS);
    const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);

    const [logs, setLogs] = useState([]);
    const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, pages: 1 });
    const [logsLoading, setLogsLoading] = useState(false);
    const [logsError, setLogsError] = useState(null);

    const [summary, setSummary] = useState({});
    const [summaryLoading, setSummaryLoading] = useState(false);

    const [expandedLogId, setExpandedLogId] = useState(null);
    const [logDetailsMap, setLogDetailsMap] = useState({});
    const [detailLoadingId, setDetailLoadingId] = useState(null);
    const [detailErrorMap, setDetailErrorMap] = useState({});
    const [revealedMap, setRevealedMap] = useState({});

    const [revealModalLog, setRevealModalLog] = useState(null);
    const [revealing, setRevealing] = useState(false);
    const [resendModalLog, setResendModalLog] = useState(null);
    const [resending, setResending] = useState(false);

    const [exportingCsv, setExportingCsv] = useState(false);
    const [dispatchingQueued, setDispatchingQueued] = useState(false);
    const [syncingTelemetry, setSyncingTelemetry] = useState(false);
    const [chatwootDrawerLog, setChatwootDrawerLog] = useState(null);

    const [pendingFallbacksCount, setPendingFallbacksCount] = useState(null);
    const [openAlertsCount, setOpenAlertsCount] = useState(null);

    const textFilters = useMemo(() => ({
        search: filters.search,
        shipment: filters.shipment,
        bill: filters.bill,
        recipientSuffix: filters.recipientSuffix,
        providerMessageId: filters.providerMessageId,
        chatwootMessageId: filters.chatwootMessageId,
        sender: filters.sender
    }), [
        filters.search,
        filters.shipment,
        filters.bill,
        filters.recipientSuffix,
        filters.providerMessageId,
        filters.chatwootMessageId,
        filters.sender
    ]);
    const debouncedTextFilters = useDebouncedValue(textFilters, 300);

    const activeQueryParams = useMemo(
        () => buildQueryParams({ ...filters, ...debouncedTextFilters }),
        [filters, debouncedTextFilters]
    );

    const fetchLogsAndSummary = useCallback(async (page = 1) => {
        if (!hasPageAccess) return;
        setLogsLoading(true);
        setSummaryLoading(true);
        setLogsError(null);

        try {
            const [logsRes, summaryRes] = await Promise.all([
                whatsappService.getLogs({ ...activeQueryParams, page, limit: pagination.limit }),
                typeof whatsappService.getReportSummary === 'function'
                    ? whatsappService.getReportSummary(activeQueryParams).catch(() => null)
                    : Promise.resolve(null)
            ]);

            const logsData = logsRes?.data || logsRes || {};
            setLogs(logsData.logs || []);
            if (logsData.pagination) setPagination(logsData.pagination);

            const summaryData = summaryRes?.summary || summaryRes?.data?.summary || null;
            if (summaryData) {
                setSummary(summaryData);
            } else if (logsData.stats) {
                setSummary({
                    queued: logsData.stats.totalQueued ?? 0,
                    accepted: logsData.stats.totalDispatched ?? 0,
                    submitted: logsData.stats.totalDispatched ?? 0,
                    delivered: logsData.stats.totalDelivered ?? 0,
                    read: logsData.stats.totalRead ?? 0,
                    failed: logsData.stats.totalFailed ?? 0,
                    skipped: 0,
                    unresolved: 0,
                    deliveryRate: logsData.stats.deliveryRate ?? 0,
                    pendingReceiptCount: Math.max(0, (logsData.stats.totalDispatched ?? 0) - (logsData.stats.totalDelivered ?? 0))
                });
            }
        } catch (err) {
            setLogsError(err?.response?.data?.error || err?.message || (isAr ? 'فشل تحميل سجلات واتساب' : 'Failed to load WhatsApp logs'));
        } finally {
            setLogsLoading(false);
            setSummaryLoading(false);
        }
    }, [hasPageAccess, activeQueryParams, pagination.limit, isAr]);

    useEffect(() => {
        fetchLogsAndSummary(1);
    }, [fetchLogsAndSummary]);

    const handleFilterChange = (key, value) => {
        setFilters((prev) => ({ ...prev, [key]: value }));
    };

    const handleResetFilters = () => {
        setFilters(INITIAL_FILTERS);
    };

    const handleKpiSelectStatus = (nextStatus) => {
        setFilters((prev) => ({ ...prev, status: nextStatus }));
        setActiveTab('logs');
    };

    const handleToggleExpand = async (log) => {
        if (!log?.id) return;
        if (expandedLogId === log.id) {
            setExpandedLogId(null);
            return;
        }
        setExpandedLogId(log.id);
        if (typeof whatsappService.getLogById === 'function') {
            setDetailLoadingId(log.id);
            setDetailErrorMap((prev) => ({ ...prev, [log.id]: null }));
            try {
                const res = await whatsappService.getLogById(log.id);
                const detail = res?.log || res?.data?.log || res;
                if (detail) {
                    setLogDetailsMap((prev) => ({ ...prev, [log.id]: detail }));
                }
            } catch (err) {
                setDetailErrorMap((prev) => ({
                    ...prev,
                    [log.id]: err?.response?.data?.error || err?.message || 'Failed to load log details'
                }));
            } finally {
                setDetailLoadingId(null);
            }
        }
    };

    const handleRevealSubmit = async (id, payload) => {
        setRevealing(true);
        try {
            const res = await whatsappService.revealLog(id, payload);
            setRevealedMap((prev) => ({
                ...prev,
                [id]: {
                    ...(prev[id] || {}),
                    ...(res.recipientPhone !== undefined ? { recipientPhone: res.recipientPhone } : {}),
                    ...(res.payloadJson !== undefined ? { payloadJson: res.payloadJson } : {}),
                    ...(res.responseJson !== undefined ? { responseJson: res.responseJson } : {})
                }
            }));
            enqueueSnackbar(
                isAr ? 'تم كشف البيانات وتسجيل الوصول في سجل التدقيق' : 'Data revealed and recorded in audit log',
                { variant: 'info' }
            );
            setRevealModalLog(null);
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err?.message || 'Reveal failed', { variant: 'error' });
        } finally {
            setRevealing(false);
        }
    };

    const handleResendSubmit = async (id, payload) => {
        setResending(true);
        try {
            const res = typeof whatsappService.resendLog === 'function'
                ? await whatsappService.resendLog(id, payload)
                : await whatsappService.resendNotification(id, payload);
            if (res?.queued || res?.dispatchStatus === 'QUEUED') {
                enqueueSnackbar(
                    res?.message || (isAr ? 'تمت جدولة إعادة الإرسال لساعات الهدوء' : 'Notification resend queued for Kuwait quiet hours'),
                    { variant: 'info' }
                );
            } else {
                enqueueSnackbar(
                    res?.message || (isAr ? 'تمت إعادة الإرسال بنجاح' : 'Notification resent successfully'),
                    { variant: 'success' }
                );
            }
            setResendModalLog(null);
            fetchLogsAndSummary(pagination.page);
        } catch (err) {
            enqueueSnackbar(
                err?.response?.data?.reason || err?.response?.data?.error || err?.message || 'Resend failed',
                { variant: 'error' }
            );
        } finally {
            setResending(false);
        }
    };

    const handleExportCsv = async () => {
        setExportingCsv(true);
        try {
            const blobData = await whatsappService.exportLogsCsv(activeQueryParams);
            const blob = blobData instanceof Blob ? blobData : new Blob([blobData], { type: 'text/csv;charset=utf-8;' });
            if (typeof window !== 'undefined' && window.URL?.createObjectURL) {
                const url = window.URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.setAttribute('download', 'whatsapp-logs-export.csv');
                document.body.appendChild(link);
                link.click();
                link.remove();
                window.URL.revokeObjectURL(url);
            }
            enqueueSnackbar(
                t('wa_export_success') !== 'wa_export_success' ? t('wa_export_success') : (isAr ? 'تم تنزيل ملف CSV المحجوب' : 'Masked WhatsApp logs CSV downloaded'),
                { variant: 'success' }
            );
        } catch (err) {
            enqueueSnackbar(
                err?.response?.data?.error || (t('wa_export_error') !== 'wa_export_error' ? t('wa_export_error') : 'Failed to export CSV'),
                { variant: 'error' }
            );
        } finally {
            setExportingCsv(false);
        }
    };

    const handleDispatchQueued = async () => {
        setDispatchingQueued(true);
        try {
            const res = await whatsappService.dispatchQueued({ limit: 200 });
            enqueueSnackbar(
                isAr ? `تم إرسال ${res?.dispatched || 0} رسالة` : `Dispatched ${res?.dispatched || 0} queued messages`,
                { variant: res?.dispatched > 0 ? 'success' : 'info' }
            );
            fetchLogsAndSummary(1);
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err?.message || 'Dispatch failed', { variant: 'error' });
        } finally {
            setDispatchingQueued(false);
        }
    };

    const handleSyncTelemetry = async () => {
        setSyncingTelemetry(true);
        try {
            const res = await whatsappService.syncTelemetry();
            enqueueSnackbar(
                isAr ? `تم تحديث ${res?.updatedCount || 0} سجل` : `Synchronized ${res?.updatedCount || 0} delivery records`,
                { variant: 'success' }
            );
            fetchLogsAndSummary(pagination.page);
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err?.message || 'Sync failed', { variant: 'error' });
        } finally {
            setSyncingTelemetry(false);
        }
    };

    if (!hasPageAccess) {
        return (
            <div dir={isRTL ? 'rtl' : 'ltr'} className="max-w-3xl mx-auto px-4 py-12 text-center space-y-2">
                <h1 className="text-lg font-semibold text-slate-900 dark:text-white">
                    {isAr ? 'صلاحية الوصول مقيدة' : 'Access Restricted'}
                </h1>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                    {isAr ? 'سجلات إشعارات واتساب متاحة فقط لمسؤولي النظام والإدارة والمالية.' : 'WhatsApp audit logs are restricted to Admin, Manager, and Accounting roles.'}
                </p>
            </div>
        );
    }

    return (
        <div
            dir={isRTL ? 'rtl' : 'ltr'}
            data-variant={variant}
            className="max-w-7xl mx-auto px-3 sm:px-6 py-6 space-y-6 overflow-x-hidden"
        >
            {/* Page Header */}
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                        {t('wa_report_summary_title') !== 'wa_report_summary_title'
                            ? t('wa_report_summary_title')
                            : (isAr ? 'ملخص عمليات وسجلات واتساب' : 'WhatsApp Delivery & Operations Summary')}
                    </h1>
                    <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                        {isAr
                            ? 'توقيت الكويت (Asia/Kuwait) • السجلات محجوبة افتراضياً مع تدقيق كامل'
                            : 'Asia/Kuwait boundaries • Masked by default with audited reveal & CSV export'}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        disabled={dispatchingQueued}
                        onClick={handleDispatchQueued}
                        className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                        {dispatchingQueued ? (isAr ? 'جاري الإرسال...' : 'Dispatching...') : (isAr ? 'إرسال المعلق' : 'Dispatch Queued')}
                    </button>

                    <button
                        type="button"
                        disabled={syncingTelemetry}
                        onClick={handleSyncTelemetry}
                        className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                        {syncingTelemetry ? (isAr ? 'جاري المزامنة...' : 'Syncing...') : (isAr ? 'مزامنة الإيصالات' : 'Sync Telemetry')}
                    </button>

                    {canRevealAndExport && (
                        <button
                            type="button"
                            data-testid="export-csv-btn"
                            disabled={exportingCsv}
                            onClick={handleExportCsv}
                            className="px-3 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50"
                        >
                            {exportingCsv
                                ? (t('wa_exporting_csv') !== 'wa_exporting_csv' ? t('wa_exporting_csv') : (isAr ? 'جاري التصدير...' : 'Exporting CSV...'))
                                : (t('wa_export_csv') !== 'wa_export_csv' ? t('wa_export_csv') : (isAr ? 'تصدير CSV محجوب' : 'Export Masked CSV'))}
                        </button>
                    )}
                </div>
            </div>

            {/* KPI Summary Header */}
            <WhatsAppReportKpiHeader
                summary={summary}
                loading={summaryLoading}
                activeStatus={filters.status}
                onSelectStatus={handleKpiSelectStatus}
                lang={lang}
                t={t}
            />

            {/* Navigation Tabs */}
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
                <button
                    type="button"
                    data-testid="tab-logs"
                    onClick={() => setActiveTab('logs')}
                    className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                        activeTab === 'logs'
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                >
                    {isAr ? 'سجلات الإشعارات' : 'Notification Logs'}
                </button>

                <button
                    type="button"
                    data-testid="tab-fallbacks"
                    onClick={() => setActiveTab('fallbacks')}
                    className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 ${
                        activeTab === 'fallbacks'
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                >
                    <span>{isAr ? 'موافقات المسار البديل' : 'Fallback Approvals'}</span>
                    {pendingFallbacksCount !== null && pendingFallbacksCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full text-[11px] bg-amber-500 text-white font-semibold">
                            {pendingFallbacksCount}
                        </span>
                    )}
                </button>

                <button
                    type="button"
                    data-testid="tab-alerts"
                    onClick={() => setActiveTab('alerts')}
                    className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 ${
                        activeTab === 'alerts'
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                >
                    <span>{t('wa_alerts_title') !== 'wa_alerts_title' ? t('wa_alerts_title') : (isAr ? 'التنبيهات التشغيلية' : 'Operational Alerts')}</span>
                    {openAlertsCount !== null && openAlertsCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full text-[11px] bg-rose-500 text-white font-semibold">
                            {openAlertsCount}
                        </span>
                    )}
                </button>
            </div>

            {activeTab === 'logs' && (
                <div className="space-y-4">
                    {/* Search & Filters Bar */}
                    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                            <input
                                type="text"
                                value={filters.search}
                                onChange={(e) => handleFilterChange('search', e.target.value)}
                                placeholder={isAr ? 'بحث عام (تتبع، رقم الفاتورة، اسم، قالب...)' : 'Search tracking, invoice #, template, key...'}
                                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                            />

                            <select
                                value={filters.status}
                                onChange={(e) => handleFilterChange('status', e.target.value)}
                                aria-label="Status Filter"
                                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                            >
                                <option value="ALL">{isAr ? 'كل الحالات' : 'All Statuses'}</option>
                                <option value="QUEUED">Queued</option>
                                <option value="ACCEPTED">Submitted / Accepted</option>
                                <option value="DELIVERED">Delivered</option>
                                <option value="READ">Read</option>
                                <option value="FAILED">Failed</option>
                                <option value="SKIPPED">Skipped</option>
                                <option value="UNRESOLVED">Unresolved (Needs Review)</option>
                            </select>

                            <select
                                value={filters.provider}
                                onChange={(e) => handleFilterChange('provider', e.target.value)}
                                aria-label="Provider Filter"
                                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                            >
                                <option value="ALL">{isAr ? 'كل المزودين' : 'All Providers'}</option>
                                <option value="CHATWOOT">Chatwoot (Inbox)</option>
                                <option value="META">Meta Cloud API</option>
                                <option value="EVOLUTION">Evolution API</option>
                                <option value="SHIPMENT_WHATSAPP">Target Gateway</option>
                                <option value="POLICY">Policy Engine</option>
                                <option value="MOCK">Mock</option>
                            </select>

                            <select
                                value={filters.role}
                                onChange={(e) => handleFilterChange('role', e.target.value)}
                                aria-label="Role Filter"
                                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                            >
                                <option value="ALL">{isAr ? 'كل الأدوار' : 'All Roles'}</option>
                                <option value="sender">{isAr ? 'المرسل (Shipper)' : 'Sender / Shipper'}</option>
                                <option value="receiver">{isAr ? 'المستلم (Receiver)' : 'Receiver'}</option>
                                <option value="driver">{isAr ? 'السائق (Driver)' : 'Driver'}</option>
                            </select>

                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowAdvancedFilters((v) => !v)}
                                    className="flex-1 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                                >
                                    {showAdvancedFilters
                                        ? (isAr ? 'إخفاء الفلاتر المتقدمة' : 'Hide Filters')
                                        : (isAr ? 'فلاتر متقدمة' : 'More Filters')}
                                </button>
                                <button
                                    type="button"
                                    onClick={handleResetFilters}
                                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                                >
                                    {isAr ? 'إعادة ضبط' : 'Reset'}
                                </button>
                            </div>
                        </div>

                        {showAdvancedFilters && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                                <input
                                    type="text"
                                    value={filters.shipment}
                                    onChange={(e) => handleFilterChange('shipment', e.target.value)}
                                    placeholder={isAr ? 'رقم الشحنة / التتبع' : 'Shipment / Tracking #'}
                                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                                />
                                <input
                                    type="text"
                                    value={filters.bill}
                                    onChange={(e) => handleFilterChange('bill', e.target.value)}
                                    placeholder={isAr ? 'رقم الفاتورة / البيل' : 'Bill / Invoice / Key'}
                                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                                />
                                <input
                                    type="text"
                                    value={filters.recipientSuffix}
                                    onChange={(e) => handleFilterChange('recipientSuffix', e.target.value)}
                                    placeholder={isAr ? 'آخر 4 أرقام للمستلم' : 'Recipient suffix (4 digits)'}
                                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                                />
                                <input
                                    type="text"
                                    value={filters.sender}
                                    onChange={(e) => handleFilterChange('sender', e.target.value)}
                                    placeholder={isAr ? 'معرف المرسل / Inbox' : 'Sender ID / Phone / Inbox'}
                                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                                />
                                <input
                                    type="text"
                                    value={filters.providerMessageId}
                                    onChange={(e) => handleFilterChange('providerMessageId', e.target.value)}
                                    placeholder={isAr ? 'معرف رسالة المزود (Meta)' : 'Provider Message ID'}
                                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                                />
                                <input
                                    type="text"
                                    value={filters.chatwootMessageId}
                                    onChange={(e) => handleFilterChange('chatwootMessageId', e.target.value)}
                                    placeholder={isAr ? 'معرف رسالة Chatwoot' : 'Chatwoot Message ID'}
                                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                                />
                                <select
                                    value={filters.receiptState}
                                    onChange={(e) => handleFilterChange('receiptState', e.target.value)}
                                    aria-label="Receipt State Filter"
                                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                                >
                                    <option value="ALL">{isAr ? 'كل حالات الإيصال' : 'All Receipt States'}</option>
                                    <option value="UNKNOWN">Unknown</option>
                                    <option value="PENDING_RECEIPT">Pending Receipt</option>
                                    <option value="ACCEPTED">Accepted</option>
                                    <option value="DELIVERED">Delivered</option>
                                    <option value="READ">Read</option>
                                    <option value="FAILED">Failed</option>
                                </select>
                                <select
                                    value={filters.dateRange}
                                    onChange={(e) => handleFilterChange('dateRange', e.target.value)}
                                    aria-label="Date Range Filter"
                                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                                >
                                    <option value="ALL">{isAr ? 'كل الأوقات' : 'All Dates'}</option>
                                    <option value="TODAY">{isAr ? 'اليوم (توقيت الكويت)' : 'Today (Asia/Kuwait)'}</option>
                                    <option value="24H">{isAr ? 'آخر 24 ساعة' : 'Last 24 Hours'}</option>
                                    <option value="7D">{isAr ? 'آخر 7 أيام' : 'Last 7 Days'}</option>
                                    <option value="30D">{isAr ? 'آخر 30 يوم' : 'Last 30 Days'}</option>
                                </select>
                                <div className="flex items-center gap-2 sm:col-span-2">
                                    <input
                                        type="date"
                                        value={filters.fromDate}
                                        onChange={(e) => handleFilterChange('fromDate', e.target.value)}
                                        aria-label="From Date (Asia/Kuwait)"
                                        className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                                    />
                                    <span className="text-xs text-slate-400">→</span>
                                    <input
                                        type="date"
                                        value={filters.toDate}
                                        onChange={(e) => handleFilterChange('toDate', e.target.value)}
                                        aria-label="To Date (Asia/Kuwait)"
                                        className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                                    />
                                </div>
                            </div>
                        )}
                    </div>

                    {logsError && (
                        <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-sm text-rose-700 dark:text-rose-200">
                            {logsError}
                        </div>
                    )}

                    <WhatsAppLogsTableAndCards
                        logs={logs}
                        loading={logsLoading}
                        pagination={pagination}
                        onPageChange={(nextPage) => fetchLogsAndSummary(nextPage)}
                        expandedLogId={expandedLogId}
                        logDetailsMap={logDetailsMap}
                        detailLoadingId={detailLoadingId}
                        detailErrorMap={detailErrorMap}
                        revealedMap={revealedMap}
                        canReveal={canRevealAndExport}
                        onToggleExpand={handleToggleExpand}
                        onOpenReveal={(log) => setRevealModalLog(log)}
                        onOpenResend={(log) => setResendModalLog(log)}
                        onOpenChatwootDrawer={(log) => setChatwootDrawerLog(log)}
                        lang={lang}
                        t={t}
                    />
                </div>
            )}

            {activeTab === 'fallbacks' && (
                <WhatsAppFallbackApprovalsTab
                    canApproveFallback={canRevealAndExport}
                    onCountChange={setPendingFallbacksCount}
                    enqueueSnackbar={enqueueSnackbar}
                    lang={lang}
                    isRTL={isRTL}
                    t={t}
                />
            )}

            {activeTab === 'alerts' && (
                <WhatsAppOperationalAlertsTab
                    canManageAlerts={canRevealAndExport}
                    onCountChange={setOpenAlertsCount}
                    enqueueSnackbar={enqueueSnackbar}
                    lang={lang}
                    isRTL={isRTL}
                    t={t}
                />
            )}

            {/* Modals */}
            <RevealLogModal
                log={revealModalLog}
                isOpen={Boolean(revealModalLog)}
                onClose={() => setRevealModalLog(null)}
                onSubmit={handleRevealSubmit}
                submitting={revealing}
                lang={lang}
                isRTL={isRTL}
                t={t}
            />

            <ResendLogModal
                log={resendModalLog}
                isOpen={Boolean(resendModalLog)}
                onClose={() => setResendModalLog(null)}
                onSubmit={handleResendSubmit}
                submitting={resending}
                lang={lang}
                isRTL={isRTL}
                canBypassQuietHours={canUserBypassQuietHours(auth, resendModalLog?.messageCategory || 'SHIPMENT_LIFECYCLE')}
            />

            {chatwootDrawerLog && (
                <NativeChatDrawer
                    isOpen={Boolean(chatwootDrawerLog)}
                    onClose={() => setChatwootDrawerLog(null)}
                    conversationId={chatwootDrawerLog.chatwootConversationId}
                    chatwootConversationId={chatwootDrawerLog.chatwootConversationId}
                    accountId={chatwootDrawerLog.chatwootAccountId || '1'}
                    phone={chatwootDrawerLog.recipientPhone || chatwootDrawerLog.phone || ''}
                    recipientName={chatwootDrawerLog.recipientName || ''}
                    initialParty={
                        ['sender', 'shipper', 'merchant'].includes((chatwootDrawerLog.recipientRole || '').toLowerCase())
                            ? 'sender'
                            : ['receiver', 'consignee', 'customer'].includes((chatwootDrawerLog.recipientRole || '').toLowerCase())
                                ? 'receiver'
                                : null
                    }
                    trackingNumber={chatwootDrawerLog.trackingNumber}
                />
            )}
        </div>
    );
};

export default WhatsAppLogsDashboard;
