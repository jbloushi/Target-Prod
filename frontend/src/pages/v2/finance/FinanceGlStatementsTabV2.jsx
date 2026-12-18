import React, { useCallback, useEffect, useState } from 'react';
import { useSnackbar } from 'notistack';
import { format } from 'date-fns';
import { financeService } from '../../../services/api';
import { EmptyStateV2 } from '../components/EmptyStateV2';

export const FinanceGlStatementsTabV2 = ({
    isRTL = false,
    canManagePayments = false,
    formatKWD,
    searchQuery = ''
}) => {
    const { enqueueSnackbar } = useSnackbar();
    const [debouncedSearch, setDebouncedSearch] = useState('');

    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearch(searchQuery.trim());
        }, 300);
        return () => clearTimeout(timer);
    }, [searchQuery]);
    const [subTab, setSubTab] = useState('statements'); // 'statements' | 'journal' | 'coa' | 'periods'
    const [statementType, setStatementType] = useState('trial-balance'); // 'trial-balance' | 'income-statement' | 'balance-sheet'
    const [asOfDate, setAsOfDate] = useState(new Date().toISOString().split('T')[0]);
    const [fromDate, setFromDate] = useState(
        new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().split('T')[0]
    );
    const [toDate, setToDate] = useState(new Date().toISOString().split('T')[0]);

    const [statementData, setStatementData] = useState(null);
    const [accounts, setAccounts] = useState([]);
    const [journalEntries, setJournalEntries] = useState([]);
    const [periods, setPeriods] = useState([]);
    const [loading, setLoading] = useState(false);

    // Manual JE Modal
    const [jeModalOpen, setJeModalOpen] = useState(false);
    const [jeForm, setJeForm] = useState({
        date: new Date().toISOString().split('T')[0],
        reference: '',
        notes: '',
        lines: [
            { accountCode: '1010', debit: '', credit: '', memo: '' },
            { accountCode: '4010', debit: '', credit: '', memo: '' }
        ]
    });

    const loadStatement = useCallback(async () => {
        setLoading(true);
        try {
            let res;
            if (statementType === 'trial-balance') {
                res = await financeService.getTrialBalance({ asOfDate });
            } else if (statementType === 'income-statement') {
                res = await financeService.getIncomeStatement({ fromDate, toDate });
            } else {
                res = await financeService.getBalanceSheet({ asOfDate });
            }
            setStatementData(res?.data || res || null);
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || 'Failed to load financial statement', { variant: 'error' });
        } finally {
            setLoading(false);
        }
    }, [statementType, asOfDate, fromDate, toDate, enqueueSnackbar]);

    const loadGlMeta = useCallback(async () => {
        setLoading(true);
        try {
            const [accRes, jeRes, perRes] = await Promise.all([
                financeService.listAccounts().catch(() => ({ data: [] })),
                financeService.listJournalEntries({ limit: 50, search: debouncedSearch || undefined }).catch(() => ({ data: [] })),
                financeService.listAccountingPeriods().catch(() => ({ data: [] }))
            ]);
            setAccounts(Array.isArray(accRes?.data) ? accRes.data : Array.isArray(accRes?.accounts) ? accRes.accounts : []);
            setJournalEntries(Array.isArray(jeRes?.data) ? jeRes.data : Array.isArray(jeRes?.entries) ? jeRes.entries : []);
            setPeriods(Array.isArray(perRes?.data) ? perRes.data : Array.isArray(perRes?.periods) ? perRes.periods : []);
        } finally {
            setLoading(false);
        }
    }, [debouncedSearch]);

    useEffect(() => {
        if (subTab === 'statements') {
            loadStatement();
        } else {
            loadGlMeta();
        }
    }, [subTab, loadStatement, loadGlMeta]);

    const totalDebit = jeForm.lines.reduce((s, l) => s + (parseFloat(l.debit) || 0), 0);
    const totalCredit = jeForm.lines.reduce((s, l) => s + (parseFloat(l.credit) || 0), 0);
    const isBalanced = totalDebit > 0 && Math.abs(totalDebit - totalCredit) < 0.0005;

    const handlePostJe = async (e) => {
        e.preventDefault();
        if (!isBalanced) {
            enqueueSnackbar(isRTL ? 'يجب تساوي المدين والدائن' : 'Debits must equal credits', { variant: 'error' });
            return;
        }
        try {
            await financeService.createJournalEntry({
                date: jeForm.date,
                reference: jeForm.reference,
                notes: jeForm.notes,
                sourceType: 'MANUAL',
                lines: jeForm.lines.map((l) => ({
                    accountCode: l.accountCode,
                    debit: parseFloat(l.debit) || 0,
                    credit: parseFloat(l.credit) || 0,
                    memo: l.memo
                }))
            });
            enqueueSnackbar(isRTL ? 'تم ترحيل القيد المحاسبي' : 'Journal entry posted', { variant: 'success' });
            setJeModalOpen(false);
            loadGlMeta();
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err.message, { variant: 'error' });
        }
    };

    const handleReverseJe = async (entryId) => {
        try {
            await financeService.reverseJournalEntry(entryId, { reason: 'V2 Finance reversal' });
            enqueueSnackbar(isRTL ? 'تم عكس القيد بنجاح' : 'Journal entry reversed', { variant: 'success' });
            loadGlMeta();
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err.message, { variant: 'error' });
        }
    };

    const handleTogglePeriod = async (period) => {
        try {
            if (period.status === 'CLOSED') {
                await financeService.reopenAccountingPeriod(period.id);
                enqueueSnackbar(isRTL ? 'تم إعادة فتح الفترة' : 'Period reopened', { variant: 'success' });
            } else {
                await financeService.closeAccountingPeriod(period.id);
                enqueueSnackbar(isRTL ? 'تم إقفال الفترة المحاسبية' : 'Period closed', { variant: 'success' });
            }
            loadGlMeta();
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err.message, { variant: 'error' });
        }
    };

    const filteredJournalEntries = journalEntries.filter((je) => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return true;
        if (debouncedSearch.toLowerCase() === q) return true;
        return (
            String(je.entryNumber || '').toLowerCase().includes(q) ||
            String(je.reference || '').toLowerCase().includes(q) ||
            String(je.notes || '').toLowerCase().includes(q) ||
            String(je.sourceType || '').toLowerCase().includes(q)
        );
    });

    const statementRows = Array.isArray(statementData?.accounts)
        ? statementData.accounts
        : Array.isArray(statementData?.lines)
        ? statementData.lines
        : Array.isArray(statementData?.rows)
        ? statementData.rows
        : [];

    return (
        <>
            <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                    <h2 className="font-extrabold text-sm text-slate-900 dark:text-slate-100">
                        {isRTL ? 'الأستاذ العام والقوائم المالية (GL)' : 'General Ledger (GL) & Financial Statements'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {isRTL
                            ? 'ميزان المراجعة، قائمة الدخل، الميزانية العمومية، قيود اليومية وإقفال الفترات'
                            : 'Trial Balance, Income Statement (P&L), Balance Sheet, Journal Entries & Period Closing'}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-bold">
                    {[
                        { id: 'statements', label: isRTL ? 'القوائم المالية' : 'Statements' },
                        { id: 'journal', label: isRTL ? 'قيود اليومية' : 'Journal Entries' },
                        { id: 'coa', label: isRTL ? 'دليل الحسابات' : 'Chart of Accounts' },
                        { id: 'periods', label: isRTL ? 'الفترات' : 'Periods' }
                    ].map((t) => (
                        <button
                            key={t.id}
                            type="button"
                            onClick={() => setSubTab(t.id)}
                            className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                                subTab === t.id
                                    ? 'bg-primary text-white'
                                    : 'text-slate-600 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-slate-700'
                            }`}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* SUB-TAB 1: FINANCIAL STATEMENTS */}
            {subTab === 'statements' && (
                <div className="p-4 sm:p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                            {[
                                { id: 'trial-balance', label: isRTL ? 'ميزان المراجعة' : 'Trial Balance' },
                                { id: 'income-statement', label: isRTL ? 'قائمة الدخل (P&L)' : 'Income Statement' },
                                { id: 'balance-sheet', label: isRTL ? 'الميزانية العمومية' : 'Balance Sheet' }
                            ].map((st) => (
                                <button
                                    key={st.id}
                                    type="button"
                                    onClick={() => setStatementType(st.id)}
                                    className={`px-3 py-1.5 rounded-xl border font-bold cursor-pointer ${
                                        statementType === st.id
                                            ? 'border-primary bg-primary/10 text-primary dark:text-sky-400'
                                            : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                                    }`}
                                >
                                    {st.label}
                                </button>
                            ))}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            {statementType === 'income-statement' ? (
                                <>
                                    <input
                                        type="date"
                                        value={fromDate}
                                        onChange={(e) => setFromDate(e.target.value)}
                                        className="h-8 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                                    />
                                    <span className="text-slate-400">→</span>
                                    <input
                                        type="date"
                                        value={toDate}
                                        onChange={(e) => setToDate(e.target.value)}
                                        className="h-8 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                                    />
                                </>
                            ) : (
                                <input
                                    type="date"
                                    value={asOfDate}
                                    onChange={(e) => setAsOfDate(e.target.value)}
                                    className="h-8 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                                />
                            )}
                            <button
                                type="button"
                                onClick={loadStatement}
                                className="h-8 px-3 rounded-xl bg-primary text-white font-bold cursor-pointer"
                            >
                                {isRTL ? 'تحديث' : 'Refresh'}
                            </button>
                        </div>
                    </div>

                    {loading ? (
                        <div className="p-6 text-center text-xs text-slate-500">
                            {isRTL ? 'جاري تحميل التقرير...' : 'Loading statement...'}
                        </div>
                    ) : statementData ? (
                        <div className="space-y-4">
                            {/* Summary strip for Income Statement / Balance Sheet */}
                            {statementType === 'income-statement' && (
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                                        <div className="text-slate-500">{isRTL ? 'الإيرادات' : 'Total Revenue'}</div>
                                        <div className="font-mono font-extrabold text-sm mt-0.5">{formatKWD(statementData.totalRevenue ?? statementData.revenue ?? 0)}</div>
                                    </div>
                                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                                        <div className="text-slate-500">{isRTL ? 'تكلفة المبيعات (COGS)' : 'Total COGS'}</div>
                                        <div className="font-mono font-extrabold text-sm text-rose-600 dark:text-rose-400 mt-0.5">{formatKWD(statementData.totalCogs ?? statementData.cogs ?? 0)}</div>
                                    </div>
                                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                                        <div className="text-slate-500">{isRTL ? 'إجمالي الربح' : 'Gross Profit'}</div>
                                        <div className="font-mono font-extrabold text-sm text-emerald-600 dark:text-emerald-400 mt-0.5">{formatKWD(statementData.grossProfit ?? 0)}</div>
                                    </div>
                                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                                        <div className="text-slate-500">{isRTL ? 'صافي الدخل' : 'Net Income'}</div>
                                        <div className="font-mono font-extrabold text-sm mt-0.5">{formatKWD(statementData.netIncome ?? 0)}</div>
                                    </div>
                                </div>
                            )}

                            {statementRows.length > 0 ? (
                                <div className="overflow-x-auto border border-slate-200/80 dark:border-slate-800 rounded-xl">
                                    <table className="w-full text-start border-collapse">
                                        <thead>
                                            <tr className="bg-slate-50 dark:bg-slate-800/70 text-[11px] font-extrabold text-slate-500 uppercase border-b border-slate-200 dark:border-slate-800">
                                                <th className="text-start py-2 px-3">{isRTL ? 'الرمز' : 'Code'}</th>
                                                <th className="text-start py-2 px-3">{isRTL ? 'الحساب' : 'Account'}</th>
                                                <th className="text-start py-2 px-3">{isRTL ? 'النوع' : 'Type'}</th>
                                                <th className="text-end py-2 px-3">{isRTL ? 'مدين' : 'Debit'}</th>
                                                <th className="text-end py-2 px-3">{isRTL ? 'دائن' : 'Credit'}</th>
                                                <th className="text-end py-2 px-3">{isRTL ? 'الرصيد' : 'Balance'}</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                                            {statementRows.map((row, i) => (
                                                <tr key={row.code || row.accountCode || i} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                                                    <td className="py-2 px-3 font-mono font-bold text-primary dark:text-sky-400">
                                                        {row.code || row.accountCode}
                                                    </td>
                                                    <td className="py-2 px-3 font-semibold text-slate-800 dark:text-slate-100">
                                                        {row.name || row.accountName}
                                                    </td>
                                                    <td className="py-2 px-3 text-[11px] text-slate-500">{row.type || '—'}</td>
                                                    <td className="py-2 px-3 text-end font-mono tabular-nums">{formatKWD(row.debit ?? row.totalDebit ?? 0)}</td>
                                                    <td className="py-2 px-3 text-end font-mono tabular-nums">{formatKWD(row.credit ?? row.totalCredit ?? 0)}</td>
                                                    <td className="py-2 px-3 text-end font-mono font-bold tabular-nums">{formatKWD(row.balance ?? row.net ?? 0)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <EmptyStateV2
                                    icon="account_balance"
                                    title={isRTL ? 'تم تحميل الملخص المالي' : 'Statement Summary Loaded'}
                                    description={isRTL ? 'لا توجد بنود حسابات تفصيلية ضمن هذه الفترة.' : 'No detailed account lines for the selected period.'}
                                />
                            )}
                        </div>
                    ) : null}
                </div>
            )}

            {/* SUB-TAB 2: JOURNAL ENTRIES */}
            {subTab === 'journal' && (
                <div>
                    <div className="px-4 py-3 flex items-center justify-between border-b border-slate-100 dark:border-slate-800 text-xs">
                        <span className="font-bold text-slate-600 dark:text-slate-300">
                            {filteredJournalEntries.length} {isRTL ? 'قيد يومية' : 'journal entries'}
                        </span>
                        {canManagePayments && (
                            <button
                                type="button"
                                onClick={() => setJeModalOpen(true)}
                                className="px-3 py-1.5 rounded-xl bg-primary text-white font-bold cursor-pointer"
                            >
                                {isRTL ? '+ قيد يدوي' : '+ New Journal Entry'}
                            </button>
                        )}
                    </div>
                    {filteredJournalEntries.length === 0 ? (
                        <EmptyStateV2 icon="menu_book" title={isRTL ? 'لا توجد قيود' : 'No journal entries'} description="" />
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full text-start border-collapse text-xs">
                                <thead>
                                    <tr className="bg-slate-50/90 dark:bg-slate-800/70 text-[11px] font-extrabold text-slate-500 uppercase border-b border-slate-200 dark:border-slate-800">
                                        <th className="text-start py-2.5 px-3">{isRTL ? 'رقم القيد' : 'Entry #'}</th>
                                        <th className="text-start py-2.5 px-3">{isRTL ? 'التاريخ' : 'Date'}</th>
                                        <th className="text-start py-2.5 px-3">{isRTL ? 'المصدر' : 'Source'}</th>
                                        <th className="text-start py-2.5 px-3">{isRTL ? 'البيان' : 'Notes'}</th>
                                        <th className="text-end py-2.5 px-3">{isRTL ? 'الإجراء' : 'Action'}</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                    {filteredJournalEntries.map((je) => (
                                        <tr key={je.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50">
                                            <td className="py-2.5 px-3 font-mono font-bold text-primary dark:text-sky-400">
                                                {je.entryNumber || je.id}
                                            </td>
                                            <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-300">
                                                {je.date ? format(new Date(je.date), 'dd MMM yyyy') : '—'}
                                            </td>
                                            <td className="py-2.5 px-3">
                                                <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10.5px] font-bold">
                                                    {je.sourceType || 'MANUAL'}
                                                </span>
                                            </td>
                                            <td className="py-2.5 px-3 text-slate-700 dark:text-slate-200 truncate max-w-[260px]">
                                                {je.notes || je.reference || '—'}
                                            </td>
                                            <td className="py-2.5 px-3 text-end">
                                                {canManagePayments && !je.reversedById && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleReverseJe(je.id)}
                                                        className="px-2.5 py-1 rounded-lg border border-rose-300 text-rose-600 dark:text-rose-400 font-bold text-[11px] cursor-pointer"
                                                    >
                                                        {isRTL ? 'عكس' : 'Reverse'}
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>
            )}

            {/* SUB-TAB 3: CHART OF ACCOUNTS */}
            {subTab === 'coa' && (
                <div className="overflow-x-auto">
                    <table className="w-full text-start border-collapse text-xs">
                        <thead>
                            <tr className="bg-slate-50/90 dark:bg-slate-800/70 text-[11px] font-extrabold text-slate-500 uppercase border-b border-slate-200 dark:border-slate-800">
                                <th className="text-start py-2.5 px-3">{isRTL ? 'الرمز' : 'Code'}</th>
                                <th className="text-start py-2.5 px-3">{isRTL ? 'اسم الحساب' : 'Account Name'}</th>
                                <th className="text-start py-2.5 px-3">{isRTL ? 'النوع' : 'Type'}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {accounts.map((acc) => (
                                <tr key={acc.id || acc.code} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50">
                                    <td className="py-2 px-3 font-mono font-extrabold text-primary dark:text-sky-400">{acc.code}</td>
                                    <td className="py-2 px-3 font-bold text-slate-800 dark:text-slate-100">{acc.name}</td>
                                    <td className="py-2 px-3 text-slate-500">{acc.type}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {/* SUB-TAB 4: ACCOUNTING PERIODS */}
            {subTab === 'periods' && (
                <div className="overflow-x-auto">
                    {periods.length === 0 ? (
                        <EmptyStateV2 icon="event" title={isRTL ? 'لا توجد فترات محاسبية' : 'No accounting periods'} description="" />
                    ) : (
                        <table className="w-full text-start border-collapse text-xs">
                            <thead>
                                <tr className="bg-slate-50/90 dark:bg-slate-800/70 text-[11px] font-extrabold text-slate-500 uppercase border-b border-slate-200 dark:border-slate-800">
                                    <th className="text-start py-2.5 px-3">{isRTL ? 'الفترة' : 'Period'}</th>
                                    <th className="text-start py-2.5 px-3">{isRTL ? 'الحالة' : 'Status'}</th>
                                    {canManagePayments && <th className="text-end py-2.5 px-3">{isRTL ? 'إجراء' : 'Action'}</th>}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                                {periods.map((p) => (
                                    <tr key={p.id}>
                                        <td className="py-2.5 px-3 font-bold">{p.name || `${p.year}-${p.month}`}</td>
                                        <td className="py-2.5 px-3">
                                            <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold ${
                                                p.status === 'CLOSED'
                                                    ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                            }`}>
                                                {p.status}
                                            </span>
                                        </td>
                                        {canManagePayments && (
                                            <td className="py-2.5 px-3 text-end">
                                                <button
                                                    type="button"
                                                    onClick={() => handleTogglePeriod(p)}
                                                    className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 font-bold cursor-pointer"
                                                >
                                                    {p.status === 'CLOSED' ? (isRTL ? 'إعادة فتح' : 'Reopen') : (isRTL ? 'إقفال' : 'Close')}
                                                </button>
                                            </td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            )}

            {/* Create Manual Journal Entry Modal */}
            {jeModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs" role="dialog" aria-modal="true">
                    <form onSubmit={handlePostJe} className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-5 space-y-3 text-xs">
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                            <h3 className="font-extrabold text-sm text-slate-900 dark:text-white">
                                {isRTL ? 'قيد يومية يدوي' : 'New Manual Journal Entry'}
                            </h3>
                            <button type="button" onClick={() => setJeModalOpen(false)} className="text-slate-500 cursor-pointer">✕</button>
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                            <input
                                type="date"
                                value={jeForm.date}
                                onChange={(e) => setJeForm({ ...jeForm, date: e.target.value })}
                                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                            />
                            <input
                                type="text"
                                placeholder={isRTL ? 'المرجع' : 'Reference'}
                                value={jeForm.reference}
                                onChange={(e) => setJeForm({ ...jeForm, reference: e.target.value })}
                                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                            />
                        </div>
                        <input
                            type="text"
                            placeholder={isRTL ? 'ملاحظات' : 'Notes'}
                            value={jeForm.notes}
                            onChange={(e) => setJeForm({ ...jeForm, notes: e.target.value })}
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                        />

                        <div className="space-y-2">
                            {jeForm.lines.map((line, idx) => (
                                <div key={idx} className="grid grid-cols-12 gap-2">
                                    <select
                                        value={line.accountCode}
                                        onChange={(e) => {
                                            const next = [...jeForm.lines];
                                            next[idx] = { ...next[idx], accountCode: e.target.value };
                                            setJeForm({ ...jeForm, lines: next });
                                        }}
                                        className="col-span-5 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                                    >
                                        {accounts.length > 0 ? (
                                            accounts.map((a) => (
                                                <option key={a.code} value={a.code}>
                                                    {a.code} - {a.name}
                                                </option>
                                            ))
                                        ) : (
                                            <>
                                                <option value="1010">1010 - Cash</option>
                                                <option value="4010">4010 - Revenue</option>
                                                <option value="5010">5010 - COGS</option>
                                            </>
                                        )}
                                    </select>
                                    <input
                                        type="number"
                                        step="0.001"
                                        placeholder="Debit"
                                        value={line.debit}
                                        onChange={(e) => {
                                            const next = [...jeForm.lines];
                                            next[idx] = { ...next[idx], debit: e.target.value, credit: e.target.value ? '' : next[idx].credit };
                                            setJeForm({ ...jeForm, lines: next });
                                        }}
                                        className="col-span-3 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-end"
                                    />
                                    <input
                                        type="number"
                                        step="0.001"
                                        placeholder="Credit"
                                        value={line.credit}
                                        onChange={(e) => {
                                            const next = [...jeForm.lines];
                                            next[idx] = { ...next[idx], credit: e.target.value, debit: e.target.value ? '' : next[idx].debit };
                                            setJeForm({ ...jeForm, lines: next });
                                        }}
                                        className="col-span-3 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-end"
                                    />
                                </div>
                            ))}
                            <button
                                type="button"
                                onClick={() =>
                                    setJeForm({
                                        ...jeForm,
                                        lines: [...jeForm.lines, { accountCode: '1010', debit: '', credit: '', memo: '' }]
                                    })
                                }
                                className="text-primary font-bold cursor-pointer"
                            >
                                {isRTL ? '+ سطر جديد' : '+ Add Line'}
                            </button>
                        </div>

                        <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
                            <span className={`font-mono font-bold ${isBalanced ? 'text-emerald-600' : 'text-rose-600'}`}>
                                Dr {totalDebit.toFixed(3)} / Cr {totalCredit.toFixed(3)}
                            </span>
                            <div className="flex gap-2">
                                <button type="button" onClick={() => setJeModalOpen(false)} className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 font-bold cursor-pointer">
                                    {isRTL ? 'إلغاء' : 'Cancel'}
                                </button>
                                <button type="submit" disabled={!isBalanced} className="px-4 py-1.5 rounded-xl bg-primary text-white font-bold cursor-pointer disabled:opacity-40">
                                    {isRTL ? 'ترحيل القيد' : 'Post Entry'}
                                </button>
                            </div>
                        </div>
                    </form>
                </div>
            )}
        </>
    );
};

export default FinanceGlStatementsTabV2;
