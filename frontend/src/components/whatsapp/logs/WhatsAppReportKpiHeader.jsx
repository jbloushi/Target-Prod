import React from 'react';

/**
 * KPI Summary Header for WhatsApp Notification Logs.
 * Displays counts from `whatsappService.getReportSummary(filters)` and allows
 * clicking any count card to filter the logs table by that status.
 */
export const WhatsAppReportKpiHeader = ({
    summary = {},
    loading = false,
    activeStatus = 'ALL',
    onSelectStatus,
    lang = 'en',
    t = (k) => k
}) => {
    const isAr = lang === 'ar';
    const queued = summary?.queued ?? 0;
    const accepted = summary?.accepted ?? summary?.submitted ?? 0;
    const delivered = summary?.delivered ?? 0;
    const read = summary?.read ?? 0;
    const failed = summary?.failed ?? 0;
    const skipped = summary?.skipped ?? 0;
    const unresolved = summary?.unresolved ?? 0;
    const pendingReceiptCount = summary?.pendingReceiptCount ?? Math.max(0, accepted - delivered);
    const deliveryRate = summary?.deliveryRate ?? 0;

    const cards = [
        {
            key: 'QUEUED',
            label: t('wa_kpi_queued') !== 'wa_kpi_queued' ? t('wa_kpi_queued') : (isAr ? 'في الانتظار' : 'Queued'),
            value: queued,
            colorClass: 'border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200',
            activeRing: 'ring-2 ring-amber-500'
        },
        {
            key: 'ACCEPTED',
            label: isAr ? 'تم القبول (مُرسل)' : 'Submitted (Accepted)',
            value: accepted,
            colorClass: 'border-sky-200 dark:border-sky-800 bg-sky-50/70 dark:bg-sky-950/30 text-sky-800 dark:text-sky-200',
            activeRing: 'ring-2 ring-sky-500'
        },
        {
            key: 'DELIVERED',
            label: t('wa_kpi_delivered') !== 'wa_kpi_delivered' ? t('wa_kpi_delivered') : (isAr ? 'تم التوصيل' : 'Delivered'),
            value: delivered,
            colorClass: 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200',
            activeRing: 'ring-2 ring-emerald-500'
        },
        {
            key: 'READ',
            label: t('wa_kpi_read') !== 'wa_kpi_read' ? t('wa_kpi_read') : (isAr ? 'تمت القراءة' : 'Read'),
            value: read,
            colorClass: 'border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/30 text-teal-800 dark:text-teal-200',
            activeRing: 'ring-2 ring-teal-500'
        },
        {
            key: 'FAILED',
            label: t('wa_kpi_failed') !== 'wa_kpi_failed' ? t('wa_kpi_failed') : (isAr ? 'فشل' : 'Failed'),
            value: failed,
            colorClass: 'border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200',
            activeRing: 'ring-2 ring-rose-500'
        },
        {
            key: 'SKIPPED',
            label: isAr ? 'تم التخطي' : 'Skipped',
            value: skipped,
            colorClass: 'border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/60 text-slate-800 dark:text-slate-200',
            activeRing: 'ring-2 ring-slate-500'
        },
        {
            key: 'UNRESOLVED',
            label: t('wa_kpi_needs_review') !== 'wa_kpi_needs_review' ? t('wa_kpi_needs_review') : (isAr ? 'يحتاج مراجعة' : 'Unresolved'),
            value: unresolved,
            colorClass: 'border-orange-200 dark:border-orange-800 bg-orange-50/70 dark:bg-orange-950/30 text-orange-800 dark:text-orange-200',
            activeRing: 'ring-2 ring-orange-500'
        }
    ];

    const normalizedActive = String(activeStatus || 'ALL').toUpperCase();

    return (
        <div className="space-y-3" data-testid="whatsapp-kpi-header">
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                {cards.map((card) => {
                    const isActive = normalizedActive === card.key || (card.key === 'ACCEPTED' && ['SENT', 'SUBMITTED'].includes(normalizedActive));
                    return (
                        <button
                            key={card.key}
                            type="button"
                            data-testid={`kpi-card-${card.key}`}
                            onClick={() => onSelectStatus?.(isActive ? 'ALL' : card.key)}
                            className={`text-start rounded-xl border p-3 transition-all hover:shadow-sm focus:outline-none ${card.colorClass} ${isActive ? card.activeRing : ''}`}
                        >
                            <div className="text-xs font-medium opacity-80 truncate">{card.label}</div>
                            <div className="mt-1 text-2xl font-bold tabular-nums">
                                {loading ? '—' : card.value}
                            </div>
                        </button>
                    );
                })}

                <div
                    data-testid="kpi-card-DELIVERY_RATE"
                    className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/30 text-indigo-900 dark:text-indigo-200 p-3"
                >
                    <div className="text-xs font-medium opacity-80 truncate">
                        {t('wa_kpi_delivery_rate') !== 'wa_kpi_delivery_rate' ? t('wa_kpi_delivery_rate') : (isAr ? 'نسبة التوصيل' : 'Delivery Rate')}
                    </div>
                    <div className="mt-1 text-2xl font-bold tabular-nums">
                        {loading ? '—' : `${deliveryRate}%`}
                    </div>
                    <div className="mt-1 text-[11px] opacity-80 leading-tight">
                        <span>{delivered} / {accepted}</span>
                        <span className="mx-1">•</span>
                        <span>
                            {isAr ? `بانتظار الإيصال: ${pendingReceiptCount}` : `Pending receipt: ${pendingReceiptCount}`}
                        </span>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default WhatsAppReportKpiHeader;
