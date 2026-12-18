import React, { useCallback, useEffect, useState } from 'react';
import { useSnackbar } from 'notistack';
import { format } from 'date-fns';
import { financeService } from '../../../services/api';
import { EmptyStateV2 } from '../components/EmptyStateV2';
import StatusBadge from '../../../components/common/StatusBadge';

export const FinanceApTabV2 = ({
    isRTL = false,
    canManagePayments = false,
    formatKWD,
    searchQuery = ''
}) => {
    const { enqueueSnackbar } = useSnackbar();
    const [bills, setBills] = useState([]);
    const [vendors, setVendors] = useState([]);
    const [bankAccounts, setBankAccounts] = useState([]);
    const [statusFilter, setStatusFilter] = useState('ALL');
    const [loading, setLoading] = useState(true);
    const [debouncedSearch, setDebouncedSearch] = useState('');

    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearch(searchQuery.trim());
        }, 300);
        return () => clearTimeout(timer);
    }, [searchQuery]);

    // Create Bill Modal
    const [billModalOpen, setBillModalOpen] = useState(false);
    const [billForm, setBillForm] = useState({
        vendorId: '',
        billNumber: '',
        issueDate: new Date().toISOString().split('T')[0],
        dueDate: '',
        tax: '0',
        notes: '',
        lines: [{ accountCode: '5010', description: '', amount: '' }]
    });
    const [savingBill, setSavingBill] = useState(false);

    // Create Vendor Modal
    const [vendorModalOpen, setVendorModalOpen] = useState(false);
    const [vendorForm, setVendorForm] = useState({
        name: '',
        carrierCode: '',
        email: '',
        phone: ''
    });

    // Pay Bill Modal
    const [payBillTarget, setPayBillTarget] = useState(null);
    const [payForm, setPayForm] = useState({
        bankAccountId: '',
        amount: '',
        reference: '',
        method: 'bank_transfer',
        notes: ''
    });
    const [payingBill, setPayingBill] = useState(false);

    const loadApData = useCallback(async () => {
        setLoading(true);
        try {
            const [billsRes, vendorsRes, banksRes] = await Promise.all([
                financeService.listBills({
                    status: statusFilter !== 'ALL' ? statusFilter : undefined,
                    search: debouncedSearch || undefined
                }).catch(() => ({ data: [] })),
                financeService.listVendors().catch(() => ({ data: [] })),
                financeService.listBankAccounts().catch(() => ({ data: [] }))
            ]);
            setBills(Array.isArray(billsRes?.data) ? billsRes.data : Array.isArray(billsRes?.bills) ? billsRes.bills : []);
            setVendors(Array.isArray(vendorsRes?.data) ? vendorsRes.data : Array.isArray(vendorsRes?.vendors) ? vendorsRes.vendors : []);
            setBankAccounts(Array.isArray(banksRes?.data) ? banksRes.data : Array.isArray(banksRes?.accounts) ? banksRes.accounts : []);
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || 'Failed to load AP data', { variant: 'error' });
        } finally {
            setLoading(false);
        }
    }, [statusFilter, debouncedSearch, enqueueSnackbar]);

    useEffect(() => {
        loadApData();
    }, [loadApData]);

    const filteredBills = bills.filter((b) => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return true;
        if (debouncedSearch.toLowerCase() === q) return true;
        return (
            String(b.billNumber || '').toLowerCase().includes(q) ||
            String(b.vendor?.name || '').toLowerCase().includes(q) ||
            String(b.notes || '').toLowerCase().includes(q) ||
            String(b.status || '').toLowerCase().includes(q) ||
            (b.lines || []).some((l) => String(l.trackingNumber || '').toLowerCase().includes(q))
        );
    });

    const handleCreateVendor = async (e) => {
        e.preventDefault();
        if (!vendorForm.name.trim()) return;
        try {
            await financeService.createVendor(vendorForm);
            enqueueSnackbar(isRTL ? 'تمت إضافة المورد بنجاح' : 'Vendor created', { variant: 'success' });
            setVendorModalOpen(false);
            setVendorForm({ name: '', carrierCode: '', email: '', phone: '' });
            loadApData();
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err.message, { variant: 'error' });
        }
    };

    const handleCreateBill = async (e) => {
        e.preventDefault();
        if (!billForm.vendorId) {
            enqueueSnackbar(isRTL ? 'يرجى اختيار المورد' : 'Please select a vendor', { variant: 'warning' });
            return;
        }
        try {
            setSavingBill(true);
            await financeService.createBill({
                vendorId: billForm.vendorId,
                billNumber: billForm.billNumber || undefined,
                issueDate: billForm.issueDate,
                dueDate: billForm.dueDate || undefined,
                tax: parseFloat(billForm.tax) || 0,
                notes: billForm.notes,
                lines: billForm.lines.map((l) => ({
                    accountCode: l.accountCode || '5010',
                    description: l.description,
                    amount: parseFloat(l.amount) || 0
                }))
            });
            enqueueSnackbar(isRTL ? 'تم تسجيل فاتورة المورد بنجاح' : 'Vendor bill created and posted to AP', { variant: 'success' });
            setBillModalOpen(false);
            setBillForm({
                vendorId: '',
                billNumber: '',
                issueDate: new Date().toISOString().split('T')[0],
                dueDate: '',
                tax: '0',
                notes: '',
                lines: [{ accountCode: '5010', description: '', amount: '' }]
            });
            loadApData();
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err.message, { variant: 'error' });
        } finally {
            setSavingBill(false);
        }
    };

    const openPayModal = (bill) => {
        setPayBillTarget(bill);
        setPayForm({
            bankAccountId: bankAccounts[0]?.id || '',
            amount: String(bill.remainingBalance ?? bill.total ?? ''),
            reference: `WIRE-${bill.billNumber || bill.id}`,
            method: 'bank_transfer',
            notes: `Settlement for ${bill.billNumber || bill.id}`
        });
    };

    const handlePayBill = async (e) => {
        e.preventDefault();
        if (!payBillTarget || !payForm.bankAccountId || !payForm.amount) {
            enqueueSnackbar(isRTL ? 'يرجى اختيار الحساب البنكي والمبلغ' : 'Select bank account and amount', { variant: 'warning' });
            return;
        }
        try {
            setPayingBill(true);
            await financeService.payBill(payBillTarget.id, {
                bankAccountId: payForm.bankAccountId,
                amount: parseFloat(payForm.amount),
                reference: payForm.reference,
                method: payForm.method,
                notes: payForm.notes
            });
            enqueueSnackbar(isRTL ? 'تم سداد فاتورة المورد بنجاح' : 'Bill payment posted to GL', { variant: 'success' });
            setPayBillTarget(null);
            loadApData();
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err.message, { variant: 'error' });
        } finally {
            setPayingBill(false);
        }
    };

    return (
        <>
            <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                    <h2 className="font-extrabold text-sm text-slate-900 dark:text-slate-100">
                        {isRTL ? 'الذمم الدائنة وفواتير الموردين والناقلين (AP)' : 'Accounts Payable (AP) & Carrier Vendor Bills'}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {isRTL
                            ? 'إدارة فواتير الناقلين والموردين وتصفيتها مع حساب 2015/2010'
                            : 'Manage vendor & carrier bills, clear accrued AP (2015 → 2010), and disburse payments'}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <select
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                        className="h-8 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
                    >
                        <option value="ALL">{isRTL ? 'كل الحالات' : 'All Statuses'}</option>
                        <option value="OPEN">{isRTL ? 'مفتوحة' : 'Open'}</option>
                        <option value="PARTIAL">{isRTL ? 'مدفوعة جزئياً' : 'Partial'}</option>
                        <option value="PAID">{isRTL ? 'مدفوعة' : 'Paid'}</option>
                    </select>
                    {canManagePayments && (
                        <>
                            <button
                                type="button"
                                onClick={() => setVendorModalOpen(true)}
                                className="h-8 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                            >
                                {isRTL ? '+ مورد' : '+ Vendor'}
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setBillForm((prev) => ({
                                        ...prev,
                                        vendorId: prev.vendorId || vendors[0]?.id || ''
                                    }));
                                    setBillModalOpen(true);
                                }}
                                className="h-8 px-3 rounded-xl bg-primary hover:bg-primary/90 text-white text-xs font-bold cursor-pointer"
                            >
                                {isRTL ? '+ فاتورة مورد' : '+ New Bill'}
                            </button>
                        </>
                    )}
                </div>
            </div>

            {loading ? (
                <div className="p-8 text-center text-xs font-semibold text-slate-500">
                    {isRTL ? 'جاري تحميل فواتير الموردين...' : 'Loading vendor bills...'}
                </div>
            ) : filteredBills.length === 0 ? (
                <EmptyStateV2
                    icon="receipt"
                    title={isRTL ? 'لا توجد فواتير موردين' : 'No vendor bills found'}
                    description={isRTL ? 'أنشئ فاتورة مورد جديدة لتسجيل التزامات الناقلين.' : 'Create a vendor bill to record carrier or supplier payables.'}
                />
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-start border-collapse">
                        <thead>
                            <tr className="bg-slate-50/90 dark:bg-slate-800/70 text-[11px] font-extrabold text-slate-500 dark:text-slate-400 uppercase tracking-wider border-b border-slate-200/80 dark:border-slate-800">
                                <th className="text-start py-2.5 px-3">{isRTL ? 'رقم الفاتورة' : 'Bill #'}</th>
                                <th className="text-start py-2.5 px-3">{isRTL ? 'المورد' : 'Vendor'}</th>
                                <th className="text-start py-2.5 px-3">{isRTL ? 'الحالة' : 'Status'}</th>
                                <th className="text-start py-2.5 px-3">{isRTL ? 'الاستحقاق' : 'Due Date'}</th>
                                <th className="text-end py-2.5 px-3">{isRTL ? 'الإجمالي' : 'Total'}</th>
                                <th className="text-end py-2.5 px-3">{isRTL ? 'المتبقي' : 'Balance'}</th>
                                {canManagePayments && (
                                    <th className="text-end py-2.5 px-3">{isRTL ? 'إجراء' : 'Action'}</th>
                                )}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                            {filteredBills.map((bill) => {
                                const rem = Number(bill.remainingBalance ?? bill.total ?? 0);
                                return (
                                    <tr key={bill.id} className="hover:bg-slate-50/90 dark:hover:bg-slate-800/60">
                                        <td className="py-2.5 px-3 font-mono text-xs font-extrabold text-primary dark:text-sky-400">
                                            {bill.billNumber || bill.id}
                                        </td>
                                        <td className="py-2.5 px-3 text-xs font-bold text-slate-800 dark:text-slate-100">
                                            {bill.vendor?.name || '—'}
                                            {bill.vendor?.carrierCode && (
                                                <span className="ms-1.5 text-[10px] font-mono text-slate-500">
                                                    ({bill.vendor.carrierCode})
                                                </span>
                                            )}
                                        </td>
                                        <td className="py-2.5 px-3">
                                            <StatusBadge status={String(bill.status || 'OPEN').toLowerCase()} size="xs" />
                                        </td>
                                        <td className="py-2.5 px-3 font-mono text-xs text-slate-600 dark:text-slate-300">
                                            {bill.dueDate ? format(new Date(bill.dueDate), 'dd MMM yyyy') : '—'}
                                        </td>
                                        <td className="py-2.5 px-3 text-end font-mono text-xs font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                                            {formatKWD(bill.total)}
                                        </td>
                                        <td className="py-2.5 px-3 text-end font-mono text-xs font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
                                            {formatKWD(rem)}
                                        </td>
                                        {canManagePayments && (
                                            <td className="py-2.5 px-3 text-end">
                                                {rem > 0.001 && (
                                                    <button
                                                        type="button"
                                                        onClick={() => openPayModal(bill)}
                                                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                                                    >
                                                        {isRTL ? 'سداد' : 'Pay Bill'}
                                                    </button>
                                                )}
                                            </td>
                                        )}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            {/* Create Vendor Modal */}
            {vendorModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs" role="dialog" aria-modal="true">
                    <form onSubmit={handleCreateVendor} className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-5 space-y-3 text-xs">
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                            <h3 className="font-extrabold text-sm text-slate-900 dark:text-white">
                                {isRTL ? 'إضافة مورد / ناقل' : 'New AP Vendor'}
                            </h3>
                            <button type="button" onClick={() => setVendorModalOpen(false)} className="text-slate-500 cursor-pointer">✕</button>
                        </div>
                        <input
                            type="text"
                            required
                            placeholder={isRTL ? 'اسم المورد' : 'Vendor Name'}
                            value={vendorForm.name}
                            onChange={(e) => setVendorForm({ ...vendorForm, name: e.target.value })}
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                        />
                        <input
                            type="text"
                            placeholder={isRTL ? 'رمز الناقل (اختياري مثل DHL)' : 'Carrier Code (optional, e.g. DHL)'}
                            value={vendorForm.carrierCode}
                            onChange={(e) => setVendorForm({ ...vendorForm, carrierCode: e.target.value.toUpperCase() })}
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                        />
                        <div className="flex justify-end gap-2 pt-2">
                            <button type="button" onClick={() => setVendorModalOpen(false)} className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 font-bold cursor-pointer">
                                {isRTL ? 'إلغاء' : 'Cancel'}
                            </button>
                            <button type="submit" className="px-4 py-1.5 rounded-xl bg-primary text-white font-bold cursor-pointer">
                                {isRTL ? 'حفظ' : 'Create'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Create Bill Modal */}
            {billModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs" role="dialog" aria-modal="true">
                    <form onSubmit={handleCreateBill} className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-5 space-y-3 text-xs">
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                            <h3 className="font-extrabold text-sm text-slate-900 dark:text-white">
                                {isRTL ? 'تسجيل فاتورة مورد جديدة' : 'Create Vendor Bill'}
                            </h3>
                            <button type="button" onClick={() => setBillModalOpen(false)} className="text-slate-500 cursor-pointer">✕</button>
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                            <div>
                                <label className="font-bold block mb-1">{isRTL ? 'المورد' : 'Vendor'}</label>
                                <select
                                    required
                                    value={billForm.vendorId}
                                    onChange={(e) => setBillForm({ ...billForm, vendorId: e.target.value })}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold"
                                >
                                    <option value="">{isRTL ? 'اختر مورداً' : 'Select vendor'}</option>
                                    {vendors.map((v) => (
                                        <option key={v.id} value={v.id}>{v.name}</option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="font-bold block mb-1">{isRTL ? 'رقم الفاتورة' : 'Bill Number'}</label>
                                <input
                                    type="text"
                                    placeholder="BILL-2026-001"
                                    value={billForm.billNumber}
                                    onChange={(e) => setBillForm({ ...billForm, billNumber: e.target.value })}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                                />
                            </div>
                            <div>
                                <label className="font-bold block mb-1">{isRTL ? 'تاريخ الإصدار' : 'Issue Date'}</label>
                                <input
                                    type="date"
                                    value={billForm.issueDate}
                                    onChange={(e) => setBillForm({ ...billForm, issueDate: e.target.value })}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                                />
                            </div>
                            <div>
                                <label className="font-bold block mb-1">{isRTL ? 'تاريخ الاستحقاق' : 'Due Date'}</label>
                                <input
                                    type="date"
                                    value={billForm.dueDate}
                                    onChange={(e) => setBillForm({ ...billForm, dueDate: e.target.value })}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                                />
                            </div>
                        </div>

                        <div className="space-y-2 pt-1">
                            <div className="flex items-center justify-between font-bold">
                                <span>{isRTL ? 'بنود الفاتورة' : 'Bill Lines'}</span>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setBillForm({
                                            ...billForm,
                                            lines: [...billForm.lines, { accountCode: '5010', description: '', amount: '' }]
                                        })
                                    }
                                    className="text-primary font-extrabold cursor-pointer"
                                >
                                    {isRTL ? '+ بند' : '+ Add Line'}
                                </button>
                            </div>
                            {billForm.lines.map((line, idx) => (
                                <div key={idx} className="grid grid-cols-12 gap-2">
                                    <input
                                        type="text"
                                        value={line.accountCode}
                                        onChange={(e) => {
                                            const next = [...billForm.lines];
                                            next[idx] = { ...next[idx], accountCode: e.target.value };
                                            setBillForm({ ...billForm, lines: next });
                                        }}
                                        placeholder="5010"
                                        className="col-span-3 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                                    />
                                    <input
                                        type="text"
                                        value={line.description}
                                        onChange={(e) => {
                                            const next = [...billForm.lines];
                                            next[idx] = { ...next[idx], description: e.target.value };
                                            setBillForm({ ...billForm, lines: next });
                                        }}
                                        placeholder={isRTL ? 'البيان' : 'Description'}
                                        className="col-span-6 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800"
                                    />
                                    <input
                                        type="number"
                                        step="0.001"
                                        min="0"
                                        required
                                        value={line.amount}
                                        onChange={(e) => {
                                            const next = [...billForm.lines];
                                            next[idx] = { ...next[idx], amount: e.target.value };
                                            setBillForm({ ...billForm, lines: next });
                                        }}
                                        placeholder="0.000"
                                        className="col-span-3 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-end"
                                    />
                                </div>
                            ))}
                        </div>

                        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                            <button type="button" onClick={() => setBillModalOpen(false)} className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 font-bold cursor-pointer">
                                {isRTL ? 'إلغاء' : 'Cancel'}
                            </button>
                            <button type="submit" disabled={savingBill} className="px-4 py-1.5 rounded-xl bg-primary text-white font-bold cursor-pointer disabled:opacity-50">
                                {savingBill ? '...' : (isRTL ? 'حفظ وترحيل' : 'Post Bill')}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Pay Bill Modal */}
            {payBillTarget && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs" role="dialog" aria-modal="true">
                    <form onSubmit={handlePayBill} className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-5 space-y-3 text-xs">
                        <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-slate-800">
                            <h3 className="font-extrabold text-sm text-slate-900 dark:text-white">
                                {isRTL ? 'سداد فاتورة مورد' : `Pay Bill ${payBillTarget.billNumber || ''}`}
                            </h3>
                            <button type="button" onClick={() => setPayBillTarget(null)} className="text-slate-500 cursor-pointer">✕</button>
                        </div>
                        <div>
                            <label className="font-bold block mb-1">{isRTL ? 'الحساب البنكي' : 'Bank Account'}</label>
                            <select
                                required
                                value={payForm.bankAccountId}
                                onChange={(e) => setPayForm({ ...payForm, bankAccountId: e.target.value })}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold"
                            >
                                <option value="">{isRTL ? 'اختر حساباً' : 'Select bank account'}</option>
                                {bankAccounts.map((b) => (
                                    <option key={b.id} value={b.id}>
                                        {b.name || b.accountName} ({b.currency || 'KWD'})
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className="grid grid-cols-2 gap-2.5">
                            <div>
                                <label className="font-bold block mb-1">{isRTL ? 'المبلغ' : 'Amount'}</label>
                                <input
                                    type="number"
                                    step="0.001"
                                    min="0.001"
                                    required
                                    value={payForm.amount}
                                    onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                                />
                            </div>
                            <div>
                                <label className="font-bold block mb-1">{isRTL ? 'طريقة الدفع' : 'Method'}</label>
                                <select
                                    value={payForm.method}
                                    onChange={(e) => setPayForm({ ...payForm, method: e.target.value })}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-bold"
                                >
                                    <option value="bank_transfer">{isRTL ? 'تحويل بنكي' : 'Bank Transfer'}</option>
                                    <option value="cheque">{isRTL ? 'شيك' : 'Cheque'}</option>
                                    <option value="cash">{isRTL ? 'نقدي' : 'Cash'}</option>
                                </select>
                            </div>
                        </div>
                        <div>
                            <label className="font-bold block mb-1">{isRTL ? 'المرجع' : 'Reference'}</label>
                            <input
                                type="text"
                                value={payForm.reference}
                                onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })}
                                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono"
                            />
                        </div>
                        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                            <button type="button" onClick={() => setPayBillTarget(null)} className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 font-bold cursor-pointer">
                                {isRTL ? 'إلغاء' : 'Cancel'}
                            </button>
                            <button type="submit" disabled={payingBill} className="px-4 py-1.5 rounded-xl bg-emerald-600 text-white font-bold cursor-pointer disabled:opacity-50">
                                {payingBill ? '...' : (isRTL ? 'تأكيد السداد' : 'Disburse Payment')}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </>
    );
};

export default FinanceApTabV2;
