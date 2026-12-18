import React, { useMemo, useState } from 'react';
import { EmptyStateV2 } from '../components/EmptyStateV2';
import {
    getCarrierDisplayName,
    getCostStatusLabel,
    getPricingBasisLabel
} from '../../../utils/financeLabels';

const PAGE_SIZE = 25;

const COST_STATUS_STYLES = {
    RECONCILED: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    QUOTED: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
    ESTIMATED_TARIFF: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
    UNESTIMATED: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30'
};

const fmtOptKWD = (val, formatKWD) => {
    if (val === null || val === undefined || val === '') return '—';
    const num = Number(val);
    if (Number.isNaN(num)) return '—';
    return formatKWD(num);
};

export const FinanceProfitabilityTabV2 = ({
    profitability,
    searchQuery = '',
    isRTL = false,
    formatKWD,
    onSelectShipment
}) => {
    const [page, setPage] = useState(1);
    const [costStatusFilter, setCostStatusFilter] = useState('ALL');

    const rawItems = useMemo(
        () => (Array.isArray(profitability?.items) ? profitability.items : []),
        [profitability]
    );

    const filteredItems = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return rawItems.filter((item) => {
            const status = item.costStatus || 'UNESTIMATED';
            if (costStatusFilter !== 'ALL' && status !== costStatusFilter) {
                return false;
            }
            if (!q) return true;
            return (
                String(item.trackingNumber || '').toLowerCase().includes(q) ||
                String(item.invoiceNumber || '').toLowerCase().includes(q) ||
                String(item.carrierCode || '').toLowerCase().includes(q) ||
                String(item.customerName || '').toLowerCase().includes(q) ||
                String(item.markupBasis || item.pricingMode || '').toLowerCase().includes(q)
            );
        });
    }, [rawItems, searchQuery, costStatusFilter]);

    const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE));
    const safePage = Math.min(page, totalPages);
    const pagedItems = useMemo(() => {
        const start = (safePage - 1) * PAGE_SIZE;
        return filteredItems.slice(start, start + PAGE_SIZE);
    }, [filteredItems, safePage]);

    const summary = profitability?.summary || {};

    return (
        <>
            <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                    <h2 className="font-extrabold text-sm text-slate-900 dark:text-slate-100">
                        {isRTL
                            ? 'تحليل تكاليف الناقلين والتباين الثلاثي (COGS)'
                            : 'Carrier 3-Way Cost Variance & Gross Margin Audit'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {isRTL
                            ? 'مقارنة التكلفة التعاقدية وعرض الناقل والفاتورة النهائية مقابل سعر العميل'
                            : 'Compare Standard Carrier Tariff, Live Carrier Quote, and Final Carrier Invoice against Client Price'}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <select
                        value={costStatusFilter}
                        onChange={(e) => {
                            setCostStatusFilter(e.target.value);
                            setPage(1);
                        }}
                        aria-label={isRTL ? 'تصفية حالة التكلفة' : 'Filter by cost status'}
                        className="h-8 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
                    >
                        <option value="ALL">{isRTL ? 'كل الحالات' : 'All Cost States'}</option>
                        <option value="RECONCILED">{getCostStatusLabel('RECONCILED', isRTL)}</option>
                        <option value="QUOTED">{getCostStatusLabel('QUOTED', isRTL)}</option>
                        <option value="ESTIMATED_TARIFF">{getCostStatusLabel('ESTIMATED_TARIFF', isRTL)}</option>
                        <option value="ACCRUED_ERP">{getCostStatusLabel('ACCRUED_ERP', isRTL)}</option>
                        <option value="UNESTIMATED">{getCostStatusLabel('UNESTIMATED', isRTL)}</option>
                    </select>
                    <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 tabular-nums">
                        {filteredItems.length} {isRTL ? 'شحنة' : 'shipments'}
                    </span>
                </div>
            </div>

            {/* Summary KPI Strip */}
            {rawItems.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 p-4 bg-slate-50/70 dark:bg-slate-800/30 border-b border-slate-100 dark:border-slate-800 text-xs">
                    <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                        <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                            {isRTL ? 'إجمالي سعر العملاء' : 'Total Client Price'}
                        </div>
                        <div className="font-mono font-extrabold text-slate-900 dark:text-white mt-0.5 tabular-nums">
                            {formatKWD(summary.totalRevenue ?? 0)}
                        </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                        <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                            {isRTL ? 'التكلفة المعتمدة' : 'Recognized Cost'}
                        </div>
                        <div className="font-mono font-extrabold text-rose-600 dark:text-rose-400 mt-0.5 tabular-nums">
                            {formatKWD(summary.totalEffectiveCost ?? summary.totalCost ?? 0)}
                        </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                        <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                            {isRTL ? 'صافي الربح' : 'Net Profit'}
                        </div>
                        <div
                            className={`font-mono font-extrabold mt-0.5 tabular-nums ${
                                Number(summary.totalGrossMargin ?? summary.totalProfit ?? 0) >= 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                            }`}
                        >
                            {formatKWD(summary.totalGrossMargin ?? summary.totalProfit ?? 0)}
                        </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                        <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                            {isRTL ? 'صافي التباين' : 'Net Cost Variance'}
                        </div>
                        <div
                            className={`font-mono font-extrabold mt-0.5 tabular-nums ${
                                Number(summary.netCostVariance ?? 0) > 0
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-emerald-600 dark:text-emerald-400'
                            }`}
                        >
                            {Number(summary.netCostVariance ?? 0) > 0 ? '+' : ''}
                            {formatKWD(summary.netCostVariance ?? 0)}
                        </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                        <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                            {isRTL ? 'شحنات مطابقة' : 'Reconciled'}
                        </div>
                        <div className="font-mono font-extrabold text-emerald-700 dark:text-emerald-400 mt-0.5 tabular-nums">
                            {summary.reconciledCount ?? 0}
                        </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
                        <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                            {isRTL ? 'بانتظار التكلفة' : 'Cost Pending'}
                        </div>
                        <div className="font-mono font-extrabold text-amber-600 dark:text-amber-400 mt-0.5 tabular-nums">
                            {summary.unestimatedCount ?? 0}
                        </div>
                    </div>
                </div>
            )}

            {pagedItems.length > 0 ? (
                <>
                    <div className="overflow-x-auto">
                        <table className="w-full text-start border-collapse">
                            <thead>
                                <tr className="bg-slate-50/90 dark:bg-slate-800/70 text-[11px] font-extrabold text-slate-500 dark:text-slate-400 uppercase tracking-wider border-b border-slate-200/80 dark:border-slate-800">
                                    <th className="text-start py-2.5 px-3">
                                        {isRTL ? 'الشحنة / العميل' : 'Tracking #'}
                                    </th>
                                    <th className="text-start py-2.5 px-3">
                                        {isRTL ? 'أساس التسعير' : 'Pricing Basis'}
                                    </th>
                                    <th className="text-end py-2.5 px-3">
                                        {isRTL ? 'التكلفة التعاقدية' : 'Standard Tariff'}
                                    </th>
                                    <th className="text-end py-2.5 px-3">
                                        {isRTL ? 'عرض الناقل' : 'Carrier Quote'}
                                    </th>
                                    <th className="text-end py-2.5 px-3">
                                        {isRTL ? 'فاتورة الناقل' : 'Carrier Invoice'}
                                    </th>
                                    <th className="text-end py-2.5 px-3">
                                        {isRTL ? 'التباين' : 'Variance'}
                                    </th>
                                    <th className="text-end py-2.5 px-3">
                                        {isRTL ? 'سعر العميل' : 'Client Price'}
                                    </th>
                                    <th className="text-end py-2.5 px-3">
                                        {isRTL ? 'صافي الربح' : 'Net Profit'}
                                    </th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                {pagedItems.map((item) => {
                                    const costStatus = item.costStatus || 'UNESTIMATED';
                                    const basisLabel = item.markupBasis || item.pricingMode || 'LEGACY';
                                    const marginVal = item.grossMargin ?? item.profit;
                                    const marginPct = item.marginPct ?? item.marginPercent;
                                    const varianceVal =
                                        item.billingVariance ?? item.tariffVariance ?? item.quoteVariance;
                                    const isNegativeMargin = marginVal !== null && marginVal !== undefined && Number(marginVal) < 0;

                                    return (
                                        <tr
                                            key={item.id || item.trackingNumber}
                                            onClick={() => onSelectShipment && onSelectShipment(item)}
                                            className="hover:bg-slate-50/90 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                                        >
                                            <td className="py-2.5 px-3 align-middle">
                                                <div className="font-mono text-xs font-extrabold text-primary dark:text-sky-400 whitespace-nowrap">
                                                    {item.trackingNumber}
                                                </div>
                                                {item.invoiceNumber && (
                                                    <div className="font-mono text-[10.5px] font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                                                        {item.invoiceNumber}
                                                    </div>
                                                )}
                                                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[180px]">
                                                    {getCarrierDisplayName(item.carrierCode, isRTL)} • {item.customerName || '—'}
                                                </div>
                                            </td>
                                            <td className="py-2.5 px-3 align-middle">
                                                <div className="flex flex-col gap-1 items-start">
                                                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                                        {getPricingBasisLabel(basisLabel, isRTL)}
                                                    </span>
                                                    <span
                                                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                                            COST_STATUS_STYLES[costStatus] || COST_STATUS_STYLES.UNESTIMATED
                                                        }`}
                                                    >
                                                        {getCostStatusLabel(costStatus, isRTL)}
                                                    </span>
                                                </div>
                                            </td>
                                            <td className="py-2.5 px-3 align-middle text-end font-mono text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap tabular-nums">
                                                {fmtOptKWD(item.rateCardCost, formatKWD)}
                                            </td>
                                            <td className="py-2.5 px-3 align-middle text-end font-mono text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap tabular-nums">
                                                {fmtOptKWD(item.carrierQuotedCost, formatKWD)}
                                            </td>
                                            <td className="py-2.5 px-3 align-middle text-end font-mono text-xs font-bold text-rose-600 dark:text-rose-400 whitespace-nowrap tabular-nums">
                                                {fmtOptKWD(item.carrierBilledCost ?? item.effectiveCost ?? item.cost, formatKWD)}
                                            </td>
                                            <td className="py-2.5 px-3 align-middle text-end font-mono text-xs whitespace-nowrap tabular-nums">
                                                {varianceVal === null || varianceVal === undefined ? (
                                                    <span className="text-slate-400">—</span>
                                                ) : (
                                                    <span
                                                        className={`font-bold ${
                                                            Number(varianceVal) > 0
                                                                ? 'text-rose-600 dark:text-rose-400'
                                                                : Number(varianceVal) < 0
                                                                ? 'text-emerald-600 dark:text-emerald-400'
                                                                : 'text-slate-500'
                                                        }`}
                                                    >
                                                        {Number(varianceVal) > 0 ? '+' : ''}
                                                        {formatKWD(varianceVal)}
                                                    </span>
                                                )}
                                            </td>
                                            <td className="py-2.5 px-3 align-middle text-end font-mono text-xs font-extrabold text-slate-900 dark:text-slate-100 whitespace-nowrap tabular-nums">
                                                {formatKWD(item.sellingPrice ?? item.revenue ?? 0)}
                                            </td>
                                            <td className="py-2.5 px-3 align-middle text-end">
                                                {costStatus === 'UNESTIMATED' && (marginVal === null || marginVal === undefined) ? (
                                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                                        {getCostStatusLabel('UNESTIMATED', isRTL)}
                                                    </span>
                                                ) : (
                                                    <span
                                                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold font-mono whitespace-nowrap tabular-nums ${
                                                            isNegativeMargin
                                                                ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                                                : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                                        }`}
                                                    >
                                                        {Number(marginVal || 0) >= 0 ? '+' : ''}
                                                        {formatKWD(marginVal || 0)}
                                                        {marginPct !== null && marginPct !== undefined ? ` (${marginPct}%)` : ''}
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>

                    {/* Pagination Footer */}
                    {totalPages > 1 && (
                        <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                            <span className="text-slate-500 dark:text-slate-400 font-semibold tabular-nums">
                                {isRTL
                                    ? `صفحة ${safePage} من ${totalPages} (${filteredItems.length} سجل)`
                                    : `Page ${safePage} of ${totalPages} (${filteredItems.length} records)`}
                            </span>
                            <div className="flex items-center gap-1.5">
                                <button
                                    type="button"
                                    disabled={safePage <= 1}
                                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                                    className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 font-bold text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                                >
                                    {isRTL ? 'السابق' : 'Prev'}
                                </button>
                                <button
                                    type="button"
                                    disabled={safePage >= totalPages}
                                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                                    className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 font-bold text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
                                >
                                    {isRTL ? 'التالي' : 'Next'}
                                </button>
                            </div>
                        </div>
                    )}
                </>
            ) : (
                <EmptyStateV2
                    icon="analytics"
                    title={
                        isRTL
                            ? 'لا توجد بيانات تكاليف مطابقة'
                            : 'No COGS profitability records found'
                    }
                    description={
                        isRTL
                            ? 'ستظهر مقارنة التكاليف والهوامش والتباين فور توفر الشحنات.'
                            : '3-way cost variance and realized margin records will appear here for matching shipments.'
                    }
                />
            )}
        </>
    );
};

export default FinanceProfitabilityTabV2;
