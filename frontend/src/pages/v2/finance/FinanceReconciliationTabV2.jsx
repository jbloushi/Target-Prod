import React, { useState } from 'react';
import { useSnackbar } from 'notistack';
import { financeService } from '../../../services/api';
import { EmptyStateV2 } from '../components/EmptyStateV2';

export const FinanceReconciliationTabV2 = ({
    isRTL = false,
    canManagePayments = false,
    formatKWD
}) => {
    const { enqueueSnackbar } = useSnackbar();
    const [carrier, setCarrier] = useState('DHL');
    const [rawCsv, setRawCsv] = useState('');
    const [reconciling, setReconciling] = useState(false);
    const [posting, setPosting] = useState(false);
    const [result, setResult] = useState(null);
    const [selectedIds, setSelectedIds] = useState({});

    const parseCsvRows = (text) =>
        text
            .trim()
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => {
                const [awb, amtStr] = line.split(/[,\t]/).map((s) => s.trim());
                return {
                    trackingNumber: awb,
                    awb,
                    billedAmount: parseFloat(amtStr) || 0,
                    amount: parseFloat(amtStr) || 0
                };
            })
            .filter((r) => r.trackingNumber);

    const handleDryRun = async () => {
        if (reconciling) return;
        const records = parseCsvRows(rawCsv);
        if (records.length === 0) {
            enqueueSnackbar(
                isRTL ? 'يرجى إدخال صفوف CSV (رقم التتبع، المبلغ)' : 'Enter CSV rows (trackingNumber, amount)',
                { variant: 'warning' }
            );
            return;
        }
        try {
            setReconciling(true);
            const res = await financeService.reconcileCarrierInvoice({ records, carrier });
            const data = res?.data || res;
            setResult(data);
            const rows = Array.isArray(data?.rows)
                ? data.rows
                : Array.isArray(data?.items)
                ? data.items
                : Array.isArray(data)
                ? data
                : [];
            const defaultSelected = {};
            rows.forEach((r) => {
                if (r.shipmentId && Math.abs(Number(r.delta ?? r.variance ?? 0)) > 0.0001) {
                    defaultSelected[r.shipmentId] = true;
                }
            });
            setSelectedIds(defaultSelected);
            enqueueSnackbar(
                isRTL ? 'تم تحليل الفاتورة ومقارنتها بنجاح' : 'Carrier invoice reconciled against shipment costs',
                { variant: 'info' }
            );
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err.message || 'Reconciliation failed', { variant: 'error' });
        } finally {
            setReconciling(false);
        }
    };

    const rows = Array.isArray(result?.rows)
        ? result.rows
        : Array.isArray(result?.items)
        ? result.items
        : Array.isArray(result)
        ? result
        : [];

    const handlePostAdjustments = async () => {
        if (posting) return;
        const adjustments = rows
            .filter((r) => r.shipmentId && selectedIds[r.shipmentId])
            .map((r) => ({
                shipmentId: r.shipmentId,
                trackingNumber: r.trackingNumber,
                billedAmount: Number(r.billedAmount ?? r.billedCost ?? 0),
                carrierCode: r.carrierCode || carrier
            }));
        if (adjustments.length === 0) {
            enqueueSnackbar(isRTL ? 'اختر شحنة واحدة على الأقل للترحيل' : 'Select at least one shipment to post', {
                variant: 'warning'
            });
            return;
        }
        try {
            setPosting(true);
            await financeService.postCarrierReconciliationAdjustments({ adjustments });
            enqueueSnackbar(
                isRTL ? 'تم ترحيل التسويات إلى دفتر الأستاذ والتكاليف' : 'Reconciliation adjustments posted to GL (5090 / 2010)',
                { variant: 'success' }
            );
            setResult(null);
            setRawCsv('');
            setSelectedIds({});
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err.message || 'Failed to post adjustments', { variant: 'error' });
        } finally {
            setPosting(false);
        }
    };

    return (
        <>
            <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                    <h2 className="font-extrabold text-sm text-slate-900 dark:text-slate-100">
                        {isRTL ? 'مطابقة فواتير الناقلين والتباين الثلاثي' : 'Carrier Invoice Reconciliation & Variance Posting'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {isRTL
                            ? 'قارن فواتير الناقلين (CSV) مع تكلفة التعريفة والتكلفة المعروضة ورحّل الفروقات إلى 5090'
                            : 'Compare carrier CSV bills against Rate Card Cost & Quoted Cost, then post atomic variance to 5090'}
                    </p>
                </div>
            </div>

            <div className="p-4 sm:p-5 space-y-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/20 text-xs">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <div>
                        <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                            {isRTL ? 'الناقل' : 'Carrier'}
                        </label>
                        <select
                            value={carrier}
                            onChange={(e) => setCarrier(e.target.value)}
                            className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold"
                        >
                            <option value="DHL">DHL</option>
                            <option value="DGR">DGR</option>
                            <option value="ARAMEX">ARAMEX</option>
                            <option value="FEDEX">FEDEX</option>
                            <option value="OTE">OTE</option>
                            <option value="GENERIC">GENERIC</option>
                        </select>
                    </div>
                    <div className="md:col-span-3">
                        <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                            {isRTL ? 'بيانات الفاتورة (AWB, المبلغ)' : 'Carrier Invoice CSV Lines (trackingNumber, billedAmount)'}
                        </label>
                        <textarea
                            rows={3}
                            value={rawCsv}
                            onChange={(e) => setRawCsv(e.target.value)}
                            placeholder={'TRK-10001, 14.250\nTRK-10002, 9.800'}
                            className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs"
                        />
                    </div>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                        type="button"
                        disabled={reconciling || posting}
                        onClick={handleDryRun}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-white font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {reconciling ? (
                            <>
                                <span className="loading loading-spinner loading-xs" aria-hidden="true" />
                                <span>{isRTL ? 'جاري تحليل الفاتورة...' : 'Analyzing invoice...'}</span>
                            </>
                        ) : (
                            <span>{isRTL ? 'فحص ومقارنة الفاتورة' : 'Analyze & Compare'}</span>
                        )}
                    </button>
                    {canManagePayments && rows.length > 0 && (
                        <button
                            type="button"
                            disabled={posting || reconciling}
                            onClick={handlePostAdjustments}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {posting ? (
                                <>
                                    <span className="loading loading-spinner loading-xs" aria-hidden="true" />
                                    <span>{isRTL ? 'جاري ترحيل التسويات...' : 'Posting adjustments...'}</span>
                                </>
                            ) : (
                                <span>{isRTL ? 'اعتماد وترحيل التسويات' : 'Post Selected Adjustments'}</span>
                            )}
                        </button>
                    )}
                </div>
            </div>

            {rows.length === 0 ? (
                <EmptyStateV2
                    icon="compare_arrows"
                    title={isRTL ? 'لا توجد نتائج مطابقة بعد' : 'Ready to Reconcile Carrier Invoice'}
                    description={isRTL ? 'ألصق صفوف الفاتورة أعلاه واضغط فحص ومقارنة.' : 'Paste AWB & billed amount rows above to inspect 3-way cost variance.'}
                />
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-start border-collapse">
                        <thead>
                            <tr className="bg-slate-50/90 dark:bg-slate-800/70 text-[11px] font-extrabold text-slate-500 dark:text-slate-400 uppercase tracking-wider border-b border-slate-200/80 dark:border-slate-800">
                                <th className="py-2.5 px-3 w-8"></th>
                                <th className="text-start py-2.5 px-3">{isRTL ? 'رقم الشحنة' : 'Tracking #'}</th>
                                <th className="text-start py-2.5 px-3">{isRTL ? 'الحالة' : 'Match Status'}</th>
                                <th className="text-end py-2.5 px-3">{isRTL ? 'التكلفة المتوقعة' : 'Expected Cost'}</th>
                                <th className="text-end py-2.5 px-3">{isRTL ? 'المبلغ المفوتر' : 'Billed Amount'}</th>
                                <th className="text-end py-2.5 px-3">{isRTL ? 'الفرق (التباين)' : 'Variance'}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {rows.map((r, idx) => {
                                const expected = Number(r.expectedAmount ?? r.expectedCost ?? 0);
                                const billed = Number(r.billedAmount ?? r.billedCost ?? 0);
                                const delta = Number(r.delta ?? r.variance ?? (billed - expected));
                                return (
                                    <tr key={r.shipmentId || r.trackingNumber || idx} className="hover:bg-slate-50/90 dark:hover:bg-slate-800/60">
                                        <td className="py-2.5 px-3">
                                            {r.shipmentId && (
                                                <input
                                                    type="checkbox"
                                                    checked={Boolean(selectedIds[r.shipmentId])}
                                                    onChange={(e) =>
                                                        setSelectedIds((prev) => ({
                                                            ...prev,
                                                            [r.shipmentId]: e.target.checked
                                                        }))
                                                    }
                                                />
                                            )}
                                        </td>
                                        <td className="py-2.5 px-3 font-mono text-xs font-extrabold text-primary dark:text-sky-400">
                                            {r.trackingNumber || r.awb}
                                        </td>
                                        <td className="py-2.5 px-3 text-xs font-bold">
                                            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[10.5px]">
                                                {r.status || (Math.abs(delta) < 0.001 ? 'MATCHED' : 'DISCREPANCY')}
                                            </span>
                                        </td>
                                        <td className="py-2.5 px-3 text-end font-mono text-xs tabular-nums">
                                            {formatKWD(expected)}
                                        </td>
                                        <td className="py-2.5 px-3 text-end font-mono text-xs font-bold tabular-nums">
                                            {formatKWD(billed)}
                                        </td>
                                        <td className={`py-2.5 px-3 text-end font-mono text-xs font-extrabold tabular-nums ${
                                            delta > 0.001
                                                ? 'text-rose-600 dark:text-rose-400'
                                                : delta < -0.001
                                                ? 'text-emerald-600 dark:text-emerald-400'
                                                : 'text-slate-500'
                                        }`}>
                                            {delta > 0 ? '+' : ''}{formatKWD(delta)}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </>
    );
};

export default FinanceReconciliationTabV2;
