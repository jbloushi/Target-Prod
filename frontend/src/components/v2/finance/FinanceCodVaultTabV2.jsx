import React, { useState, useEffect, useCallback } from 'react';
import { format } from 'date-fns';
import { useSnackbar } from 'notistack';
import { financeService } from '../../../services/api';
import {
    getHandoverBatchStatusLabel,
    getHandoverResolutionLabel,
    getVaultSourceLabel,
    getPaymentMethodLabel
} from '../../../utils/financeLabels';
import EmptyStateV2 from '../../../pages/v2/components/EmptyStateV2';

const COD_CEILING_KWD = 500;

const RESOLUTION_OPTIONS = [
    'PARTIAL_FLOAT_RETAINED',
    'DRIVER_RECEIVABLE_1160',
    'EXPENSE_WRITEOFF_6050'
];

const FinanceCodVaultTabV2 = ({
    isRTL = false,
    canManagePayments = false,
    formatKWD,
    onVaultUpdated
}) => {
    const { enqueueSnackbar } = useSnackbar();
    const [loading, setLoading] = useState(true);
    const [vaultData, setVaultData] = useState({
        drivers: [],
        pendingBatches: [],
        totalCashInCustody: 0,
        totalShortages: 0
    });

    // Verify Handover Batch Drawer State
    const [verifyBatch, setVerifyBatch] = useState(null);
    const [verifiedCashInput, setVerifiedCashInput] = useState('');
    const [resolutionType, setResolutionType] = useState('EXACT');
    const [verifyNotes, setVerifyNotes] = useState('');
    const [verifying, setVerifying] = useState(false);

    // Shortage Repayment Modal State
    const [repayDriver, setRepayDriver] = useState(null);
    const [repayForm, setRepayForm] = useState({
        amount: '',
        method: 'cash',
        reference: '',
        notes: ''
    });
    const [repaying, setRepaying] = useState(false);

    // Driver Ledger Drilldown Drawer State
    const [ledgerDriver, setLedgerDriver] = useState(null);
    const [ledgerEntries, setLedgerEntries] = useState([]);
    const [ledgerLoading, setLedgerLoading] = useState(false);

    const loadVaults = useCallback(async () => {
        try {
            setLoading(true);
            const res = await financeService.getCodVaults();
            const d = res?.data || {};
            setVaultData({
                drivers: Array.isArray(d.drivers) ? d.drivers : [],
                pendingBatches: Array.isArray(d.pendingBatches) ? d.pendingBatches : [],
                totalCashInCustody: Number(d.totalCashInCustody || 0),
                totalShortages: Number(d.totalShortages || 0)
            });
        } catch (err) {
            enqueueSnackbar(
                err?.response?.data?.error ||
                    err?.message ||
                    (isRTL ? 'تعذر تحميل بيانات خزينة السائقين' : 'Failed to load driver COD vaults'),
                { variant: 'error' }
            );
        } finally {
            setLoading(false);
        }
    }, [enqueueSnackbar, isRTL]);

    useEffect(() => {
        loadVaults();
    }, [loadVaults]);

    const openVerifyDrawer = (batch) => {
        const expected = Number(batch.expectedCashAmount ?? batch.declaredCashAmount ?? 0);
        setVerifyBatch(batch);
        setVerifiedCashInput(expected.toFixed(3));
        setResolutionType('EXACT');
        setVerifyNotes('');
    };

    const handleConfirmVerify = async (e) => {
        e.preventDefault();
        if (!verifyBatch) return;
        const counted = parseFloat(verifiedCashInput);
        if (Number.isNaN(counted) || counted < 0) {
            enqueueSnackbar(
                isRTL ? 'يرجى إدخال مبلغ نقدي صحيح' : 'Please enter a valid counted cash amount',
                { variant: 'warning' }
            );
            return;
        }
        const expected = Number(verifyBatch.expectedCashAmount ?? verifyBatch.declaredCashAmount ?? 0);
        const variance = Number((counted - expected).toFixed(3));
        const finalResolution = Math.abs(variance) < 0.001 ? 'EXACT' : resolutionType;

        try {
            setVerifying(true);
            await financeService.verifyCodHandoverBatch(verifyBatch.id, {
                verifiedCashAmount: counted,
                resolutionType: finalResolution,
                notes: verifyNotes.trim() || undefined
            });
            enqueueSnackbar(
                isRTL ? 'تم جرد وتأكيد الحقيبة النقدية بنجاح' : 'Handover bag counted and verified',
                { variant: 'success' }
            );
            setVerifyBatch(null);
            await loadVaults();
            if (onVaultUpdated) onVaultUpdated();
        } catch (err) {
            enqueueSnackbar(
                err?.response?.data?.error || err?.message || (isRTL ? 'فشل تأكيد الجرد' : 'Verification failed'),
                { variant: 'error' }
            );
        } finally {
            setVerifying(false);
        }
    };

    const openRepayModal = (driver) => {
        const shortage = Number(driver.shortageBalance || 0);
        setRepayDriver(driver);
        setRepayForm({
            amount: shortage > 0 ? shortage.toFixed(3) : '',
            method: 'cash',
            reference: '',
            notes: ''
        });
    };

    const handleConfirmRepay = async (e) => {
        e.preventDefault();
        if (!repayDriver) return;
        const amt = parseFloat(repayForm.amount);
        if (Number.isNaN(amt) || amt <= 0) {
            enqueueSnackbar(
                isRTL ? 'يرجى إدخال مبلغ سداد صحيح' : 'Please enter a valid repayment amount',
                { variant: 'warning' }
            );
            return;
        }
        try {
            setRepaying(true);
            await financeService.repayDriverShortage(repayDriver.id || repayDriver.driverId, {
                amount: amt,
                method: repayForm.method,
                reference: repayForm.reference.trim() || undefined,
                notes: repayForm.notes.trim() || undefined
            });
            enqueueSnackbar(
                isRTL ? 'تم تسجيل سداد العجز بنجاح' : 'Driver shortage repayment recorded',
                { variant: 'success' }
            );
            setRepayDriver(null);
            await loadVaults();
            if (onVaultUpdated) onVaultUpdated();
        } catch (err) {
            enqueueSnackbar(
                err?.response?.data?.error || err?.message || (isRTL ? 'فشل تسجيل السداد' : 'Repayment failed'),
                { variant: 'error' }
            );
        } finally {
            setRepaying(false);
        }
    };

    const openDriverLedger = async (driver) => {
        setLedgerDriver(driver);
        setLedgerEntries([]);
        setLedgerLoading(true);
        try {
            const res = await financeService.getDriverVaultLedger(driver.id || driver.driverId, { limit: 50 });
            const entries = res?.data?.entries || res?.data || [];
            setLedgerEntries(Array.isArray(entries) ? entries : []);
        } catch (err) {
            enqueueSnackbar(
                err?.response?.data?.error || err?.message || (isRTL ? 'تعذر تحميل كشف العهدة' : 'Failed to load driver ledger'),
                { variant: 'error' }
            );
        } finally {
            setLedgerLoading(false);
        }
    };

    const expectedVerifyCash = Number(verifyBatch?.expectedCashAmount ?? verifyBatch?.declaredCashAmount ?? 0);
    const countedVerifyCash = parseFloat(verifiedCashInput || 0);
    const liveVariance = Number.isNaN(countedVerifyCash) ? 0 : Number((countedVerifyCash - expectedVerifyCash).toFixed(3));
    const hasVariance = Math.abs(liveVariance) >= 0.001;

    return (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {/* Header Strip */}
            <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h2 className="font-extrabold text-sm text-slate-900 dark:text-slate-100">
                        {isRTL ? 'خزينة تحصيل السائقين وعُهد النقد' : 'Per-Driver COD & Cash Custody Vaults'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {isRTL
                            ? 'مراقبة النقد الفعلي لدى كل مندوب مقابل سقف 500 د.ك، الحقائب المغلقة، ومستحقات العجز'
                            : 'Live physical cash per courier against the 500.000 KWD ceiling, sealed bags, digital slips, and shortage balances'}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 text-xs font-extrabold tabular-nums">
                        <span>{isRTL ? 'إجمالي النقد بالصناديق:' : 'Total Cash in Custody:'}</span>
                        <span>{formatKWD(vaultData.totalCashInCustody)}</span>
                    </span>
                    {vaultData.totalShortages > 0 && (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-600/15 text-rose-700 dark:text-rose-300 text-xs font-extrabold tabular-nums">
                            <span>{isRTL ? 'إجمالي العجز:' : 'Open Shortages:'}</span>
                            <span>{formatKWD(vaultData.totalShortages)}</span>
                        </span>
                    )}
                    <button
                        type="button"
                        onClick={loadVaults}
                        disabled={loading}
                        className="h-8 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                    >
                        {isRTL ? 'تحديث' : 'Refresh'}
                    </button>
                </div>
            </div>

            {/* Pending Sealed-Bag Handovers Queue */}
            {vaultData.pendingBatches.length > 0 && (
                <div className="p-4 sm:p-5 bg-amber-50/40 dark:bg-amber-950/15 space-y-3">
                    <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <span className="material-symbols-outlined text-amber-600 dark:text-amber-400 text-lg" aria-hidden="true">
                                inventory_2
                            </span>
                            <h3 className="font-extrabold text-xs uppercase tracking-wider text-amber-800 dark:text-amber-300">
                                {isRTL
                                    ? `حقائب تسليم بانتظار جرد أمين الصندوق (${vaultData.pendingBatches.length})`
                                    : `Pending Sealed-Bag Handovers (${vaultData.pendingBatches.length})`}
                            </h3>
                        </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                        {vaultData.pendingBatches.map((batch) => {
                            const expected = Number(batch.expectedCashAmount ?? 0);
                            const declared = Number(batch.declaredCashAmount ?? expected);
                            const knetTotal = Number(batch.knetSlipTotal ?? 0);
                            return (
                                <div
                                    key={batch.id}
                                    className="rounded-xl border border-amber-200/80 dark:border-amber-800/60 bg-white dark:bg-slate-900 p-3.5 space-y-2.5 shadow-2xs"
                                >
                                    <div className="flex items-start justify-between gap-2">
                                        <div>
                                            <div className="font-mono text-xs font-extrabold text-slate-900 dark:text-white">
                                                {batch.batchNumber || batch.bagReference || 'BAG'}
                                            </div>
                                            <div className="text-xs font-bold text-slate-600 dark:text-slate-300 mt-0.5">
                                                {batch.driver?.name || (isRTL ? 'مندوب التوصيل' : 'Courier')}
                                            </div>
                                        </div>
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200">
                                            {getHandoverBatchStatusLabel(batch.status, isRTL)}
                                        </span>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2 text-xs pt-1 border-t border-slate-100 dark:border-slate-800">
                                        <div>
                                            <span className="text-[10px] text-slate-500 block">
                                                {isRTL ? 'النقد المتوقع' : 'Expected Cash'}
                                            </span>
                                            <span className="font-mono font-extrabold text-slate-900 dark:text-slate-100 tabular-nums">
                                                {formatKWD(expected)}
                                            </span>
                                        </div>
                                        <div>
                                            <span className="text-[10px] text-slate-500 block">
                                                {isRTL ? 'المصرّح من السائق' : 'Driver Declared'}
                                            </span>
                                            <span className="font-mono font-extrabold text-primary dark:text-sky-400 tabular-nums">
                                                {formatKWD(declared)}
                                            </span>
                                        </div>
                                    </div>
                                    {knetTotal > 0 && (
                                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-between bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1 rounded-lg">
                                            <span>{isRTL ? 'إيصالات كي نت / ومض (غير نقدي):' : 'KNET / WAMD Slips:'}</span>
                                            <span className="font-mono font-bold text-slate-700 dark:text-slate-200">{formatKWD(knetTotal)}</span>
                                        </div>
                                    )}
                                    {canManagePayments && (
                                        <button
                                            type="button"
                                            onClick={() => openVerifyDrawer(batch)}
                                            className="w-full py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer transition-colors"
                                        >
                                            {isRTL ? 'جرد وتأكيد النقد' : 'Count & Verify Cash'}
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* Per-Driver Vault Cards Grid */}
            <div className="p-4 sm:p-5">
                {loading && vaultData.drivers.length === 0 ? (
                    <div className="py-12 text-center text-xs font-semibold text-slate-500">
                        {isRTL ? 'جاري تحميل خزائن السائقين...' : 'Loading courier vaults...'}
                    </div>
                ) : vaultData.drivers.length === 0 ? (
                    <EmptyStateV2
                        icon="savings"
                        title={isRTL ? 'جميع عُهد السائقين مسواة بالكامل' : 'All Driver COD Vaults Cleared'}
                        description={
                            isRTL
                                ? 'لا توجد أرصدة نقدية أو حقائب معلقة لدى مناديب التوصيل حالياً.'
                                : 'No active physical cash custody balances, pending bags, or open shortages across the fleet.'
                        }
                    />
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                        {vaultData.drivers.map((driver) => {
                            const cashInCustody = Number(driver.physicalCashBalance ?? driver.cashInCustody ?? 0);
                            const pendingBagTotal = Number(driver.pendingBatchTotal ?? 0);
                            const pendingBagCount = Number(driver.pendingBatchCount ?? 0);
                            const digitalSlips = Number(driver.digitalSlipTotal ?? driver.knetSlipTotal ?? 0);
                            const shortage = Number(driver.shortageBalance ?? 0);
                            const ceilingPct = Math.min(100, Math.max(0, (cashInCustody / COD_CEILING_KWD) * 100));
                            const isLocked = cashInCustody >= COD_CEILING_KWD;
                            const isWarning = !isLocked && cashInCustody >= COD_CEILING_KWD * 0.8;

                            return (
                                <div
                                    key={driver.id || driver.driverId}
                                    onClick={() => openDriverLedger(driver)}
                                    className="group rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3 hover:border-primary/50 hover:shadow-md transition-all cursor-pointer"
                                >
                                    <div className="flex items-start justify-between gap-2">
                                        <div>
                                            <div className="font-extrabold text-sm text-slate-900 dark:text-white group-hover:text-primary transition-colors">
                                                {driver.name || (isRTL ? 'مندوب توصيل' : 'Courier')}
                                            </div>
                                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                                {driver.phone || driver.email || (isRTL ? 'كشف العهدة النقدية' : 'Click to view vault ledger')}
                                            </div>
                                        </div>
                                        {isLocked ? (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-extrabold">
                                                <span className="material-symbols-outlined text-xs leading-none" aria-hidden="true">lock</span>
                                                {isRTL ? 'تجاوز السقف' : 'Ceiling Reached'}
                                            </span>
                                        ) : isWarning ? (
                                            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-extrabold">
                                                {isRTL ? 'قريب من السقف' : 'Near Limit'}
                                            </span>
                                        ) : (
                                            <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                                                {isRTL ? 'ضمن الحد' : 'Within Limit'}
                                            </span>
                                        )}
                                    </div>

                                    {/* Physical Cash Progress vs 500 KWD */}
                                    <div className="space-y-1.5">
                                        <div className="flex items-baseline justify-between text-xs">
                                            <span className="font-semibold text-slate-600 dark:text-slate-300">
                                                {isRTL ? 'النقد الفعلي في العهدة' : 'Physical Cash in Custody'}
                                            </span>
                                            <span className="font-mono font-extrabold text-slate-900 dark:text-white tabular-nums">
                                                {formatKWD(cashInCustody)}
                                            </span>
                                        </div>
                                        <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                            <div
                                                className={`h-full rounded-full transition-all ${
                                                    isLocked
                                                        ? 'bg-rose-600'
                                                        : isWarning
                                                        ? 'bg-amber-500'
                                                        : 'bg-emerald-500'
                                                }`}
                                                style={{ width: `${ceilingPct}%` }}
                                            />
                                        </div>
                                        <div className="flex justify-between text-[10px] text-slate-400">
                                            <span>{ceilingPct.toFixed(0)}%</span>
                                            <span>{isRTL ? 'السقف الأقصى: 500.000 د.ك' : 'Limit: 500.000 KWD'}</span>
                                        </div>
                                    </div>

                                    {/* Sub-metrics: Pending Bags & Digital Slips */}
                                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                                        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-2.5 py-2">
                                            <span className="text-[10px] text-slate-500 block">
                                                {isRTL ? `حقائب معلقة (${pendingBagCount})` : `Pending Bags (${pendingBagCount})`}
                                            </span>
                                            <span className="font-mono font-bold text-slate-800 dark:text-slate-100 tabular-nums">
                                                {formatKWD(pendingBagTotal)}
                                            </span>
                                        </div>
                                        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-2.5 py-2">
                                            <span className="text-[10px] text-slate-500 block">
                                                {isRTL ? 'كي نت / ومض (رقمي)' : 'KNET / WAMD Slips'}
                                            </span>
                                            <span className="font-mono font-bold text-sky-700 dark:text-sky-300 tabular-nums">
                                                {formatKWD(digitalSlips)}
                                            </span>
                                        </div>
                                    </div>

                                    {/* Shortage Balance Alert + Repay Action */}
                                    {shortage > 0 && (
                                        <div
                                            className="flex items-center justify-between gap-2 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 px-3 py-2"
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            <div>
                                                <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400 block">
                                                    {isRTL ? 'رصيد عجز على السائق' : 'Driver Shortage Balance'}
                                                </span>
                                                <span className="font-mono text-xs font-extrabold text-rose-700 dark:text-rose-300 tabular-nums">
                                                    {formatKWD(shortage)}
                                                </span>
                                            </div>
                                            {canManagePayments && (
                                                <button
                                                    type="button"
                                                    onClick={() => openRepayModal(driver)}
                                                    className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold cursor-pointer"
                                                >
                                                    {isRTL ? 'تسجيل سداد' : 'Record Repayment'}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* Count & Verify Handover Batch Drawer / Modal */}
            {verifyBatch && (
                <div className="fixed inset-0 z-50 flex items-center justify-end bg-black/50 backdrop-blur-xs" role="dialog" aria-modal="true">
                    <form
                        onSubmit={handleConfirmVerify}
                        className="w-full max-w-md h-full bg-white dark:bg-slate-900 border-s border-slate-200 dark:border-slate-800 shadow-2xl p-5 flex flex-col justify-between overflow-y-auto text-xs"
                    >
                        <div className="space-y-4">
                            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
                                <div>
                                    <h3 className="font-extrabold text-sm text-slate-900 dark:text-white">
                                        {isRTL ? 'جرد وتأكيد الحقيبة النقدية' : 'Count & Verify Handover Bag'}
                                    </h3>
                                    <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
                                        {verifyBatch.batchNumber || verifyBatch.bagReference} • {verifyBatch.driver?.name}
                                    </p>
                                </div>
                                <button type="button" onClick={() => setVerifyBatch(null)} className="text-slate-500 hover:text-slate-800 cursor-pointer text-base">
                                    ✕
                                </button>
                            </div>

                            <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3">
                                <div>
                                    <span className="text-[10px] text-slate-500 block">{isRTL ? 'النقد المتوقع' : 'System Expected'}</span>
                                    <span className="font-mono font-extrabold text-sm text-slate-900 dark:text-white">{formatKWD(expectedVerifyCash)}</span>
                                </div>
                                <div>
                                    <span className="text-[10px] text-slate-500 block">{isRTL ? 'المصرّح من السائق' : 'Driver Declared'}</span>
                                    <span className="font-mono font-extrabold text-sm text-primary dark:text-sky-400">
                                        {formatKWD(verifyBatch.declaredCashAmount ?? expectedVerifyCash)}
                                    </span>
                                </div>
                            </div>

                            <div>
                                <label className="font-bold block mb-1 text-slate-700 dark:text-slate-200">
                                    {isRTL ? 'المبلغ المعدود فعلياً (د.ك)' : 'Physically Counted Cash (KWD)'}
                                </label>
                                <input
                                    type="number"
                                    step="0.001"
                                    min="0"
                                    required
                                    value={verifiedCashInput}
                                    onChange={(e) => setVerifiedCashInput(e.target.value)}
                                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-mono text-sm font-extrabold"
                                />
                            </div>

                            {/* Live Variance Display */}
                            <div
                                className={`rounded-xl p-3 border ${
                                    !hasVariance
                                        ? 'bg-emerald-50 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/50 text-emerald-800 dark:text-emerald-200'
                                        : 'bg-amber-50 dark:bg-amber-950/25 border-amber-200 dark:border-amber-800/50 text-amber-900 dark:text-amber-200'
                                }`}
                            >
                                <div className="flex items-center justify-between font-bold">
                                    <span>{isRTL ? 'الفرق النقدي المباشر:' : 'Live Count Variance:'}</span>
                                    <span className="font-mono font-extrabold">
                                        {liveVariance > 0 ? '+' : ''}
                                        {formatKWD(liveVariance)}
                                    </span>
                                </div>
                                {!hasVariance && (
                                    <p className="text-[11px] mt-1">
                                        {getHandoverResolutionLabel('EXACT', isRTL)}
                                    </p>
                                )}
                            </div>

                            {hasVariance && (
                                <div>
                                    <label className="font-bold block mb-1 text-slate-700 dark:text-slate-200">
                                        {isRTL ? 'معالجة الفرق النقدي' : 'Variance Resolution'}
                                    </label>
                                    <select
                                        value={resolutionType === 'EXACT' ? 'DRIVER_RECEIVABLE_1160' : resolutionType}
                                        onChange={(e) => setResolutionType(e.target.value)}
                                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold"
                                    >
                                        {RESOLUTION_OPTIONS.map((opt) => (
                                            <option key={opt} value={opt}>
                                                {getHandoverResolutionLabel(opt, isRTL)}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}

                            <div>
                                <label className="font-bold block mb-1 text-slate-700 dark:text-slate-200">
                                    {isRTL ? 'ملاحظات أمين الصندوق (اختياري)' : 'Cashier Notes (Optional)'}
                                </label>
                                <textarea
                                    rows={3}
                                    value={verifyNotes}
                                    onChange={(e) => setVerifyNotes(e.target.value)}
                                    placeholder={isRTL ? 'ملاحظات حول الجرد أو سبب الفرق...' : 'Count remarks or variance explanation...'}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                                />
                            </div>
                        </div>

                        <div className="flex justify-end gap-2 pt-4 mt-4 border-t border-slate-100 dark:border-slate-800">
                            <button
                                type="button"
                                onClick={() => setVerifyBatch(null)}
                                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-bold cursor-pointer"
                            >
                                {isRTL ? 'إلغاء' : 'Cancel'}
                            </button>
                            <button
                                type="submit"
                                disabled={verifying}
                                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
                            >
                                {verifying ? '...' : (isRTL ? 'تأكيد وإيداع بالخزينة' : 'Confirm & Deposit to Safe')}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Shortage Repayment Modal */}
            {repayDriver && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs" role="dialog" aria-modal="true">
                    <form
                        onSubmit={handleConfirmRepay}
                        className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-5 space-y-3 text-xs"
                    >
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                            <h3 className="font-extrabold text-sm text-slate-900 dark:text-white">
                                {isRTL ? 'تسجيل سداد عجز سائق' : 'Record Driver Shortage Repayment'}
                            </h3>
                            <button type="button" onClick={() => setRepayDriver(null)} className="text-slate-500 cursor-pointer">✕</button>
                        </div>
                        <div className="rounded-xl bg-rose-50 dark:bg-rose-950/25 px-3 py-2 flex items-center justify-between">
                            <span className="font-bold text-slate-700 dark:text-slate-200">{repayDriver.name}</span>
                            <span className="font-mono font-extrabold text-rose-600 dark:text-rose-400">
                                {formatKWD(repayDriver.shortageBalance)}
                            </span>
                        </div>
                        <div>
                            <label className="font-bold block mb-1">{isRTL ? 'مبلغ السداد (د.ك)' : 'Repayment Amount (KWD)'}</label>
                            <input
                                type="number"
                                step="0.001"
                                min="0.001"
                                required
                                value={repayForm.amount}
                                onChange={(e) => setRepayForm({ ...repayForm, amount: e.target.value })}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono font-bold"
                            />
                        </div>
                        <div>
                            <label className="font-bold block mb-1">{isRTL ? 'طريقة السداد' : 'Method'}</label>
                            <select
                                value={repayForm.method}
                                onChange={(e) => setRepayForm({ ...repayForm, method: e.target.value })}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold"
                            >
                                <option value="cash">{getPaymentMethodLabel('CASH', isRTL)}</option>
                                <option value="bank_transfer">{getPaymentMethodLabel('BANK_TRANSFER', isRTL)}</option>
                                <option value="knet">{getPaymentMethodLabel('KNET', isRTL)}</option>
                            </select>
                        </div>
                        <div>
                            <label className="font-bold block mb-1">{isRTL ? 'المرجع (اختياري)' : 'Reference (Optional)'}</label>
                            <input
                                type="text"
                                value={repayForm.reference}
                                onChange={(e) => setRepayForm({ ...repayForm, reference: e.target.value })}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                            />
                        </div>
                        <div>
                            <label className="font-bold block mb-1">{isRTL ? 'ملاحظات' : 'Notes'}</label>
                            <input
                                type="text"
                                value={repayForm.notes}
                                onChange={(e) => setRepayForm({ ...repayForm, notes: e.target.value })}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                            />
                        </div>
                        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                            <button type="button" onClick={() => setRepayDriver(null)} className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 font-bold cursor-pointer">
                                {isRTL ? 'إلغاء' : 'Cancel'}
                            </button>
                            <button type="submit" disabled={repaying} className="px-4 py-1.5 rounded-xl bg-primary text-white font-bold cursor-pointer disabled:opacity-50">
                                {repaying ? '...' : (isRTL ? 'تأكيد السداد' : 'Record Repayment')}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Driver Vault Ledger Drilldown Drawer */}
            {ledgerDriver && (
                <div className="fixed inset-0 z-50 flex items-center justify-end bg-black/50 backdrop-blur-xs" role="dialog" aria-modal="true">
                    <div className="w-full max-w-2xl h-full bg-white dark:bg-slate-900 border-s border-slate-200 dark:border-slate-800 shadow-2xl p-5 flex flex-col overflow-hidden text-xs">
                        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
                            <div>
                                <h3 className="font-extrabold text-sm text-slate-900 dark:text-white">
                                    {isRTL ? `كشف عهدة السائق: ${ledgerDriver.name}` : `Courier Vault Ledger: ${ledgerDriver.name}`}
                                </h3>
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                    {isRTL ? 'سجل الحركات النقدية والتوريدات والتسويات بترتيب زمني' : 'Chronological custody entries, sealed bag handovers, and shortage adjustments'}
                                </p>
                            </div>
                            <button type="button" onClick={() => setLedgerDriver(null)} className="text-slate-500 hover:text-slate-800 cursor-pointer text-base">
                                ✕
                            </button>
                        </div>

                        <div className="flex-1 overflow-y-auto mt-3">
                            {ledgerLoading ? (
                                <div className="py-12 text-center text-slate-500">{isRTL ? 'جاري التحميل...' : 'Loading ledger...'}</div>
                            ) : ledgerEntries.length === 0 ? (
                                <div className="py-12 text-center text-slate-500">
                                    {isRTL ? 'لا توجد حركات مسجلة في عهدة هذا السائق.' : 'No vault entries recorded for this courier yet.'}
                                </div>
                            ) : (
                                <table className="w-full text-start border-collapse">
                                    <thead>
                                        <tr className="bg-slate-50 dark:bg-slate-800/70 text-[10px] font-extrabold uppercase text-slate-500 border-b border-slate-200 dark:border-slate-800">
                                            <th className="py-2 px-2.5 text-start">{isRTL ? 'التاريخ' : 'Date'}</th>
                                            <th className="py-2 px-2.5 text-start">{isRTL ? 'البيان' : 'Activity'}</th>
                                            <th className="py-2 px-2.5 text-end">{isRTL ? 'المبلغ' : 'Amount'}</th>
                                            <th className="py-2 px-2.5 text-end">{isRTL ? 'الرصيد' : 'Balance'}</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                        {ledgerEntries.map((entry) => {
                                            const isDebit = String(entry.entryType || '').toUpperCase() === 'DEBIT';
                                            return (
                                                <tr key={entry.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                                                    <td className="py-2 px-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                                                        {entry.createdAt ? format(new Date(entry.createdAt), 'dd MMM HH:mm') : '—'}
                                                    </td>
                                                    <td className="py-2 px-2.5">
                                                        <div className="font-bold text-slate-800 dark:text-slate-100">
                                                            {getVaultSourceLabel(entry.sourceType, isRTL)}
                                                        </div>
                                                        {entry.notes && (
                                                            <div className="text-[10px] text-slate-500 truncate max-w-[240px]">
                                                                {entry.notes}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className={`py-2 px-2.5 text-end font-mono font-extrabold whitespace-nowrap tabular-nums ${isDebit ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                                        {isDebit ? '+' : '-'}{formatKWD(entry.amount)}
                                                    </td>
                                                    <td className="py-2 px-2.5 text-end font-mono font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap tabular-nums">
                                                        {formatKWD(entry.runningBalance)}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default FinanceCodVaultTabV2;
