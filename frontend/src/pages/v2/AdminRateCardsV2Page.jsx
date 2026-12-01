import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { rateCardService, settingsService, shipmentService } from '../../services/api';
import { CAPABILITIES, hasCapability } from '../../utils/capabilities';
import { exportRateCardPdf } from '../../utils/rateCardPdf';
import RateCardAssignmentsDrawer from './components/RateCardAssignmentsDrawer';
import ErrorBannerV2 from './components/ErrorBannerV2';
import EmptyStateV2 from './components/EmptyStateV2';

export const AdminRateCardsV2Page = () => {
    const navigate = useNavigate();
    const { lang } = useLanguage();
    const { user } = useAuth();
    const { enqueueSnackbar } = useSnackbar();
    const fileInputRef = useRef(null);

    const role = user?.role;
    const hasPageAccess = ['admin', 'accounting'].includes(role) && hasCapability(role, CAPABILITIES.MANAGE_RATE_CARDS);
    const canDeleteRateCards = hasCapability(role, CAPABILITIES.DELETE_RATE_CARDS);
    const canViewCostData = hasCapability(role, CAPABILITIES.VIEW_COST_DATA);

    const [rateCards, setRateCards] = useState([]);
    const [loading, setLoading] = useState(false);
    const [fetchError, setFetchError] = useState(null);
    const [searchQuery, setSearchQuery] = useState('');

    // New Card Modal (blank | duplicate | import)
    const [createModalOpen, setCreateModalOpen] = useState(false);
    const [createMode, setCreateMode] = useState('blank'); // 'blank' | 'duplicate' | 'import'
    const [creating, setCreating] = useState(false);
    const [createForm, setCreateForm] = useState({
        name: '',
        code: '',
        currency: 'KWD',
        pricingMode: 'SELLING_PRICE',
        fromId: '',
        carrierCode: 'DGR',
        fileBase64: '',
        fileName: '',
    });

    // Assignments Drawer
    const [assignCard, setAssignCard] = useState(null);

    // Delete Modal
    const [deleteTarget, setDeleteTarget] = useState(null); // { id, code, name, forceRequired? }
    const [deleting, setDeleting] = useState(false);
    const [availableCarriers, setAvailableCarriers] = useState([
        { code: 'DGR2', name: 'DHL' },
        { code: 'DGR', name: 'DGR' },
        { code: 'ARAMEX', name: 'Aramex' },
        { code: 'OTE', name: 'OTE UAE' },
        { code: 'SMSA', name: 'SMSA Express' },
        { code: 'FEDEX', name: 'FedEx Express' },
    ]);

    useEffect(() => {
        if (!hasPageAccess) return;
        shipmentService.getAvailableCarriers(undefined, { scope: 'assignment' })
            .then((res) => {
                const list = (res?.data || []).filter((c) => c.code && !['INTERNAL', 'MANUAL'].includes(c.code.toUpperCase()));
                if (list.length > 0) setAvailableCarriers(list);
            })
            .catch(() => {});
    }, [hasPageAccess]);

    const fetchRateCards = useCallback(async () => {
        if (!hasPageAccess) return;
        setLoading(true);
        setFetchError(null);
        try {
            const res = await rateCardService.list();
            setRateCards(res?.data || []);
        } catch (err) {
            setFetchError(err?.response?.data?.error || err?.message || (lang === 'ar' ? 'فشل تحميل بطاقات الأسعار' : 'Failed to load rate cards'));
        } finally {
            setLoading(false);
        }
    }, [hasPageAccess, lang]);

    useEffect(() => {
        fetchRateCards();
    }, [fetchRateCards]);

    const visibleCards = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return rateCards.filter((card) => {
            if (!canViewCostData && card.pricingMode !== 'SELLING_PRICE') return false;
            if (!q) return true;
            return (
                card.code?.toLowerCase().includes(q) ||
                card.name?.toLowerCase().includes(q) ||
                (card.carriers || []).some((c) => c.carrierCode?.toLowerCase().includes(q) || c.title?.toLowerCase().includes(q))
            );
        });
    }, [rateCards, canViewCostData, searchQuery]);

    const handleDownloadSample = async () => {
        try {
            await settingsService.downloadRateCardSample();
            enqueueSnackbar(lang === 'ar' ? 'تم تحميل نموذج بطاقة الأسعار' : 'Sample rate card template downloaded', { variant: 'success' });
        } catch (err) {
            enqueueSnackbar(err?.message || 'Failed to download sample template', { variant: 'error' });
        }
    };

    const handleFileChange = (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (!file.name.match(/\.(xlsx|xls)$/i)) {
            enqueueSnackbar(lang === 'ar' ? 'يرجى رفع ملف Excel (.xlsx)' : 'Please upload an Excel file (.xlsx)', { variant: 'warning' });
            return;
        }
        if (file.size > 5 * 1024 * 1024) {
            enqueueSnackbar('File exceeds 5 MB limit', { variant: 'error' });
            return;
        }
        const reader = new FileReader();
        reader.onload = (ev) => {
            const clean = file.name.replace(/\.[^/.]+$/, '');
            setCreateForm((prev) => ({
                ...prev,
                fileBase64: ev.target.result,
                fileName: file.name,
                code: prev.code || clean.toUpperCase().replace(/[^A-Z0-9_-]/g, '_'),
                name: prev.name || clean,
            }));
        };
        reader.readAsDataURL(file);
    };

    const handleCreateSubmit = async (e) => {
        e.preventDefault();
        setCreating(true);
        try {
            let res;
            if (createMode === 'import') {
                if (!createForm.fileBase64 || !createForm.name.trim() || !createForm.code.trim()) {
                    enqueueSnackbar('Name, code, and Excel file are required', { variant: 'warning' });
                    setCreating(false);
                    return;
                }
                res = await rateCardService.importExcel({
                    id: createForm.code.trim().toUpperCase(),
                    name: createForm.name.trim(),
                    carrierCode: createForm.carrierCode,
                    currency: createForm.currency,
                    pricingMode: createForm.pricingMode,
                    fileBase64: createForm.fileBase64,
                });
            } else {
                res = await rateCardService.create({
                    name: createForm.name.trim() || undefined,
                    code: createForm.code.trim() || undefined,
                    currency: createForm.currency,
                    pricingMode: createForm.pricingMode,
                    fromId: createMode === 'duplicate' ? createForm.fromId : undefined,
                });
            }
            const createdId = res?.data?.id;
            setCreateModalOpen(false);
            enqueueSnackbar(lang === 'ar' ? 'تم إنشاء بطاقة الأسعار' : 'Rate card created', { variant: 'success' });
            if (createdId) {
                navigate(`/admin/rate-cards-v2/${createdId}`);
            } else {
                fetchRateCards();
            }
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err?.message || 'Failed to create rate card', { variant: 'error' });
        } finally {
            setCreating(false);
        }
    };

    const handleOpenAssign = async (card) => {
        try {
            const res = await rateCardService.get(card.id);
            setAssignCard(res?.data || card);
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || 'Failed to load card assignments', { variant: 'error' });
        }
    };

    const handleExportPdf = async (card) => {
        try {
            const res = await rateCardService.get(card.id);
            if (res?.data) exportRateCardPdf(res.data);
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || 'Failed to export PDF', { variant: 'error' });
        }
    };

    const handleArchive = async (card) => {
        try {
            await rateCardService.archive(card.id);
            enqueueSnackbar(lang === 'ar' ? 'تمت الأرشفة' : 'Rate card archived', { variant: 'success' });
            fetchRateCards();
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || 'Failed to archive', { variant: 'error' });
        }
    };

    const handleDelete = async (force = false) => {
        if (!deleteTarget) return;
        setDeleting(true);
        try {
            await rateCardService.remove(deleteTarget.id, force);
            enqueueSnackbar(lang === 'ar' ? 'تم الحذف' : 'Rate card deleted', { variant: 'success' });
            setDeleteTarget(null);
            fetchRateCards();
        } catch (err) {
            const data = err?.response?.data;
            if (err?.response?.status === 409 && data?.code === 'CARD_HAS_ASSIGNMENTS') {
                setDeleteTarget((prev) => ({ ...prev, forceRequired: true, activeAssignments: data.activeAssignments }));
            } else {
                enqueueSnackbar(data?.error || 'Failed to delete rate card', { variant: 'error' });
            }
        } finally {
            setDeleting(false);
        }
    };

    if (!hasPageAccess) {
        return (
            <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-6 flex items-center justify-center">
                <div className="max-w-md w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 text-center space-y-3">
                    <h2 className="text-lg font-black text-slate-900 dark:text-slate-100">
                        {lang === 'ar' ? 'الوصول مرفوض' : 'Access Restricted'}
                    </h2>
                    <p className="text-xs text-slate-500">
                        {lang === 'ar' ? 'إدارة بطاقات الأسعار مقصورة على الإدارة والمحاسبة.' : 'Rate card management is restricted to Admin and Accounting roles.'}
                    </p>
                    <Link to="/dashboard-v2" className="inline-flex px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold">Back</Link>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-4 sm:p-6">
            <div className="max-w-7xl mx-auto space-y-5">
                {/* Header */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="min-w-0">
                        <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 dark:text-slate-100">
                            {lang === 'ar' ? 'بطاقات أسعار العقود (V2)' : 'Carrier Contract Rate Cards'}
                        </h1>
                        <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1">
                            {lang === 'ar'
                                ? 'إنشاء وتعديل بطاقات الأسعار بالشبكة وتعيينها للشركات والمستخدمين.'
                                : 'Create and edit multi-carrier rate cards in a cell grid, assign to organizations & users, and export PDFs.'}
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <Link to="/settings-v2?tab=fallback" className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200">
                            <span className="material-symbols-outlined text-base text-primary">shield</span>
                            <span>{lang === 'ar' ? 'تسعير الطوارئ' : 'Fallback Pricing'}</span>
                        </Link>
                        <button type="button" onClick={handleDownloadSample} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                            <span className="material-symbols-outlined text-base text-emerald-600">download</span>
                            <span>{lang === 'ar' ? 'نموذج Excel' : 'Sample (.xlsx)'}</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                setCreateMode('blank');
                                setCreateForm({ name: '', code: '', currency: 'KWD', pricingMode: 'SELLING_PRICE', fromId: rateCards[0]?.id || '', carrierCode: 'DGR', fileBase64: '', fileName: '' });
                                setCreateModalOpen(true);
                            }}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-white text-xs font-bold shadow-xs cursor-pointer"
                        >
                            <span className="material-symbols-outlined text-base">add</span>
                            <span>{lang === 'ar' ? 'بطاقة أسعار جديدة' : 'New Rate Card'}</span>
                        </button>
                    </div>
                </div>

                {fetchError && <ErrorBannerV2 message={fetchError} onRetry={fetchRateCards} isRetrying={loading} />}

                {/* Search */}
                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 p-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
                        {lang === 'ar' ? `البطاقات: ${visibleCards.length}` : `Rate Cards: ${visibleCards.length}`}
                    </div>
                    <div className="relative w-full sm:w-72">
                        <span className="material-symbols-outlined text-lg text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none">search</span>
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder={lang === 'ar' ? 'بحث بالرمز أو الاسم...' : 'Search by code, name, or carrier...'}
                            className="w-full ps-9 pe-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-xs text-slate-900 dark:text-slate-100"
                        />
                    </div>
                </div>

                {/* Table */}
                {loading ? (
                    <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-12 text-center">
                        <span className="loading loading-spinner loading-md text-primary" />
                    </div>
                ) : visibleCards.length === 0 ? (
                    <EmptyStateV2
                        icon="table_chart"
                        title={lang === 'ar' ? 'لا توجد بطاقات أسعار' : 'No rate cards found'}
                        description={lang === 'ar' ? 'أنشئ بطاقة جديدة أو استورد ملف Excel.' : 'Create a blank card, duplicate an existing one, or import from Excel.'}
                        actionLabel={lang === 'ar' ? 'بطاقة أسعار جديدة' : 'New Rate Card'}
                        onAction={() => setCreateModalOpen(true)}
                    />
                ) : (
                    <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-2xs overflow-hidden">
                        <div className="overflow-x-auto">
                            <table className="w-full text-xs text-start">
                                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 uppercase font-bold border-b border-slate-200 dark:border-slate-800">
                                    <tr>
                                        <th className="px-4 py-3 text-start">{lang === 'ar' ? 'الرمز والاسم' : 'Code & Name'}</th>
                                        <th className="px-4 py-3 text-start">{lang === 'ar' ? 'الأقسام' : 'Sections'}</th>
                                        <th className="px-4 py-3 text-start">{lang === 'ar' ? 'المعينون' : 'Assigned'}</th>
                                        <th className="px-4 py-3 text-start">{lang === 'ar' ? 'الحالة' : 'Status'}</th>
                                        <th className="px-4 py-3 text-end">{lang === 'ar' ? 'الإجراءات' : 'Actions'}</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                    {visibleCards.map((card) => (
                                        <tr key={card.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                                            <td className="px-4 py-3">
                                                <Link to={`/admin/rate-cards-v2/${card.id}`} className="font-mono font-bold text-primary hover:underline" dir="ltr">
                                                    {card.code}
                                                </Link>
                                                <div className="font-semibold text-slate-900 dark:text-slate-100">{card.name}</div>
                                                {canViewCostData && (
                                                    <div className="mt-1 flex items-center gap-1.5" dir="ltr">
                                                        <span className={`inline-flex px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                                            card.pricingMode === 'RATE_CARD_COST' || card.pricingMode === 'BASE_COST'
                                                                ? 'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800'
                                                                : 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800'
                                                        }`}>
                                                            {card.pricingMode === 'RATE_CARD_COST' || card.pricingMode === 'BASE_COST'
                                                                ? 'RATE CARD COST'
                                                                : 'SELLING PRICE'}
                                                        </span>
                                                        <span className="text-[10px] font-mono text-slate-400">{card.currency || 'KWD'}</span>
                                                    </div>
                                                )}
                                            </td>
                                            <td className="px-4 py-3">
                                                <div className="flex flex-wrap gap-1" dir="ltr">
                                                    {(card.carriers || []).map((c, idx) => (
                                                        <span key={c.id || idx} className="px-2 py-0.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-300">
                                                            {c.title || c.carrierCode}
                                                        </span>
                                                    ))}
                                                    {(card.carriers || []).length === 0 && <span className="text-slate-400">Empty</span>}
                                                </div>
                                            </td>
                                            <td className="px-4 py-3">
                                                <button
                                                    type="button"
                                                    onClick={() => handleOpenAssign(card)}
                                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-primary text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                                                >
                                                    <span>{card.orgCount || 0} orgs • {card.userCount || 0} users</span>
                                                </button>
                                            </td>
                                            <td className="px-4 py-3">
                                                <span className={`inline-flex px-2 py-0.5 rounded-lg text-[11px] font-bold ${
                                                    card.status === 'PUBLISHED'
                                                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                                        : card.status === 'ARCHIVED'
                                                            ? 'bg-slate-200 dark:bg-slate-800 text-slate-600'
                                                            : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                                                }`}>
                                                    {card.status} • v{card.version}
                                                </span>
                                            </td>
                                            <td className="px-4 py-3 text-end">
                                                <div className="inline-flex items-center justify-end gap-1">
                                                    <Link
                                                        to={`/admin/rate-cards-v2/${card.id}`}
                                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-primary hover:bg-primary/10 font-bold"
                                                    >
                                                        <span className="material-symbols-outlined text-sm">grid_on</span>
                                                        <span>{lang === 'ar' ? 'تعديل' : 'Edit'}</span>
                                                    </Link>
                                                    <button type="button" onClick={() => handleExportPdf(card)} className="p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer" title="Export PDF">
                                                        <span className="material-symbols-outlined text-base">picture_as_pdf</span>
                                                    </button>
                                                    {!card.isSystem && card.status !== 'ARCHIVED' && (
                                                        <button type="button" onClick={() => handleArchive(card)} className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer" title="Archive">
                                                            <span className="material-symbols-outlined text-base">archive</span>
                                                        </button>
                                                    )}
                                                    {!card.isSystem && canDeleteRateCards && (
                                                        <button type="button" onClick={() => setDeleteTarget(card)} className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer" title="Delete">
                                                            <span className="material-symbols-outlined text-base">delete</span>
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
            </div>

            {/* Create Modal (Blank | Duplicate | Import Excel) */}
            {createModalOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true">
                    <form onSubmit={handleCreateSubmit} className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4">
                        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
                            <h2 className="text-lg font-black text-slate-900 dark:text-slate-100">
                                {lang === 'ar' ? 'بطاقة أسعار جديدة' : 'New Rate Card'}
                            </h2>
                            <button type="button" onClick={() => setCreateModalOpen(false)} className="p-1 text-slate-500 cursor-pointer">
                                <span className="material-symbols-outlined text-lg">close</span>
                            </button>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                            {[
                                { id: 'blank', label: lang === 'ar' ? 'فارغة' : 'Blank' },
                                { id: 'duplicate', label: lang === 'ar' ? 'نسخ موجودة' : 'Duplicate' },
                                { id: 'import', label: lang === 'ar' ? 'استيراد Excel' : 'Import .xlsx' },
                            ].map((m) => (
                                <button
                                    key={m.id}
                                    type="button"
                                    onClick={() => setCreateMode(m.id)}
                                    className={`py-2 rounded-xl text-xs font-bold border cursor-pointer ${
                                        createMode === m.id
                                            ? 'bg-primary text-white border-primary'
                                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                                    }`}
                                >
                                    {m.label}
                                </button>
                            ))}
                        </div>

                        {createMode === 'duplicate' && (
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                                    {lang === 'ar' ? 'نسخ من' : 'Duplicate From'}
                                </label>
                                <select
                                    value={createForm.fromId}
                                    onChange={(e) => setCreateForm((p) => ({ ...p, fromId: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold"
                                >
                                    {rateCards.map((c) => (
                                        <option key={c.id} value={c.id}>{c.code} — {c.name}</option>
                                    ))}
                                </select>
                            </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                                    {lang === 'ar' ? 'الاسم' : 'Display Name'}
                                </label>
                                <input
                                    type="text"
                                    required={createMode !== 'duplicate'}
                                    value={createForm.name}
                                    onChange={(e) => setCreateForm((p) => ({ ...p, name: e.target.value }))}
                                    placeholder="e.g. DGR - Perfumes : 20773 - Abdulaziz"
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                                    {lang === 'ar' ? 'الرمز' : 'Card Code'}
                                </label>
                                <input
                                    type="text"
                                    dir="ltr"
                                    value={createForm.code}
                                    onChange={(e) => setCreateForm((p) => ({ ...p, code: e.target.value.toUpperCase() }))}
                                    placeholder="e.g. 20773_ABDULAZIZ"
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono"
                                />
                            </div>
                        </div>

                        {canViewCostData && createMode !== 'duplicate' && (
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                                    {lang === 'ar' ? 'وضع التسعير (Pricing Mode)' : 'Pricing Mode'}
                                </label>
                                <select
                                    value={createForm.pricingMode}
                                    onChange={(e) => setCreateForm((p) => ({ ...p, pricingMode: e.target.value }))}
                                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
                                >
                                    <option value="SELLING_PRICE">
                                        {lang === 'ar' ? 'سعر البيع (Selling Price — بدون هامش إضافي)' : 'Selling Price (Final Customer Rate, 0% Markup)'}
                                    </option>
                                    <option value="RATE_CARD_COST">
                                        {lang === 'ar' ? 'تكلفة بطاقة الأسعار (Rate Card Cost + هامش)' : 'Rate Card Cost (Tariff Cost + Rate-Card Markup)'}
                                    </option>
                                </select>
                            </div>
                        )}

                        {createMode === 'import' && (
                            <div className="space-y-3">
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">Carrier</label>
                                        <select
                                            value={createForm.carrierCode}
                                            onChange={(e) => setCreateForm((p) => ({ ...p, carrierCode: e.target.value }))}
                                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold"
                                        >
                                            {availableCarriers.map((c) => (
                                                <option key={c.code} value={c.code}>{c.name || c.code}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">Currency</label>
                                        <select
                                            value={createForm.currency}
                                            onChange={(e) => setCreateForm((p) => ({ ...p, currency: e.target.value }))}
                                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold"
                                        >
                                            <option value="KWD">KWD</option>
                                            <option value="USD">USD</option>
                                            <option value="SAR">SAR</option>
                                        </select>
                                    </div>
                                </div>
                                <input ref={fileInputRef} type="file" accept=".xlsx,.xls" onChange={handleFileChange} className="hidden" />
                                <button
                                    type="button"
                                    onClick={() => fileInputRef.current?.click()}
                                    className="w-full py-3 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:border-primary cursor-pointer"
                                >
                                    {createForm.fileName ? `Selected: ${createForm.fileName}` : 'Choose Excel (.xlsx) file'}
                                </button>
                            </div>
                        )}

                        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                            <button type="button" onClick={() => setCreateModalOpen(false)} className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold cursor-pointer">
                                {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                            </button>
                            <button type="submit" disabled={creating} className="px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold cursor-pointer disabled:opacity-50">
                                {creating ? '...' : (lang === 'ar' ? 'إنشاء وفتح المحرر' : 'Create & Open Editor')}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Delete Confirm Modal */}
            {deleteTarget && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true">
                    <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4">
                        <h3 className="text-base font-black text-rose-600">
                            {lang === 'ar' ? 'تأكيد الحذف' : 'Delete Rate Card'}
                        </h3>
                        <p className="text-xs text-slate-600 dark:text-slate-300">
                            {deleteTarget.forceRequired
                                ? `"${deleteTarget.name}" is assigned to ${deleteTarget.activeAssignments} target(s). Unassign all and delete permanently?`
                                : `Are you sure you want to delete "${deleteTarget.name}" (${deleteTarget.code})?`}
                        </p>
                        <div className="flex justify-end gap-2">
                            <button type="button" onClick={() => setDeleteTarget(null)} className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold cursor-pointer">
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={deleting}
                                onClick={() => handleDelete(Boolean(deleteTarget.forceRequired))}
                                className="px-3 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                            >
                                {deleting ? '...' : (deleteTarget.forceRequired ? 'Unassign & Delete' : 'Delete')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            <RateCardAssignmentsDrawer
                open={Boolean(assignCard)}
                card={assignCard}
                lang={lang}
                onClose={() => setAssignCard(null)}
                onSaved={() => fetchRateCards()}
            />
        </div>
    );
};

export default AdminRateCardsV2Page;
