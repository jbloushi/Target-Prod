import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useSnackbar } from 'notistack';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { rateCardService, shipmentService } from '../../services/api';
import { CAPABILITIES, hasCapability } from '../../utils/capabilities';
import RateCardGridEditor from './components/RateCardGridEditor';
import RateCardAssignmentsDrawer from './components/RateCardAssignmentsDrawer';
import ErrorBannerV2 from './components/ErrorBannerV2';
import { getPricingBasisLabel, getRateCardStatusLabel } from '../../utils/financeLabels';

const DEFAULT_WEIGHTS_HALF = Array.from({ length: 20 }, (_, i) => Number(((i + 1) * 0.5).toFixed(1)));

const CARRIER_PRESETS = {
    OTE: {
        carrierCode: 'OTE',
        serviceCode: 'STD',
        title: 'Economy',
        subtitle: 'GCC',
        appliesTo: 'Economy shipping to GCC countries',
        columns: [{ key: 'GCC', label: 'GCC', sublabel: '', countries: ['KW', 'SA', 'AE', 'BH', 'OM', 'QA'] }],
        rows: DEFAULT_WEIGHTS_HALF,
    },
    ARAMEX: {
        carrierCode: 'ARAMEX',
        serviceCode: 'EXP',
        title: 'Aramex',
        subtitle: 'GCC, Iraq, Egypt & Jordan',
        appliesTo: 'Aramex shipping to GCC countries, Iraq, Egypt and Jordan',
        columns: [
            { key: 'GCC', label: 'GCC', sublabel: '', countries: ['KW', 'SA', 'AE', 'BH', 'OM', 'QA'] },
            { key: 'IQ', label: 'Iraq', sublabel: '', countries: ['IQ'] },
            { key: 'EG_JO', label: 'Egypt & Jordan', sublabel: '', countries: ['EG', 'JO'] },
        ],
        rows: DEFAULT_WEIGHTS_HALF,
    },
    DGR: {
        carrierCode: 'DGR',
        serviceCode: 'P',
        title: 'DGR',
        subtitle: 'DHL DGR Export',
        appliesTo: 'DHL DGR shipping by destination zone',
        columns: [
            { key: '4', label: 'Zone 4', sublabel: 'Europe', countries: ['GB', 'DE', 'FR', 'IT', 'ES', 'NL'] },
            { key: '6', label: 'Zone 6', sublabel: 'USA', countries: ['US', 'CA'] },
        ],
        rows: DEFAULT_WEIGHTS_HALF.slice(1), // starts at 1.0 kg
    },
    DGR2: {
        carrierCode: 'DGR2',
        serviceCode: 'P',
        title: 'DHL',
        subtitle: 'Shipping Export',
        appliesTo: 'DHL Express shipping by destination zone',
        columns: [
            { key: '4', label: 'Zone 4', sublabel: 'Europe', countries: ['GB', 'DE', 'FR', 'IT', 'ES', 'NL'] },
            { key: '6', label: 'Zone 6', sublabel: 'USA', countries: ['US', 'CA'] },
        ],
        rows: DEFAULT_WEIGHTS_HALF,
    },
};

export const AdminRateCardEditorV2Page = () => {
    const { id } = useParams();
    const navigate = useNavigate();
    const { lang } = useLanguage();
    const { user } = useAuth();
    const { enqueueSnackbar } = useSnackbar();

    const role = user?.role;
    const canManage = ['admin', 'accounting'].includes(role) && hasCapability(role, CAPABILITIES.MANAGE_RATE_CARDS);
    const canViewCostData = hasCapability(role, CAPABILITIES.VIEW_COST_DATA);

    const [loading, setLoading] = useState(true);
    const [fetchError, setFetchError] = useState(null);
    const [baselineCard, setBaselineCard] = useState(null);
    const [card, setCard] = useState(null);
    const [activeSectionIdx, setActiveSectionIdx] = useState(0);
    const [saving, setSaving] = useState(false);

    // Modals / Drawers
    const [pushConfirm, setPushConfirm] = useState(null); // { diff, assigneeCounts, restoreRevisionId? }
    const [assignOpen, setAssignOpen] = useState(false);
    const [revisionsOpen, setRevisionsOpen] = useState(false);
    const [revisions, setRevisions] = useState([]);
    const [loadingRevisions, setLoadingRevisions] = useState(false);
    const [restoringRevId, setRestoringRevId] = useState(null);
    const [exportingPdf, setExportingPdf] = useState(false);
    const [archiving, setArchiving] = useState(false);
    const [addSectionOpen, setAddSectionOpen] = useState(false);
    const [availableCarriers, setAvailableCarriers] = useState([
        { code: 'DGR2', name: 'DHL' },
        { code: 'DGR', name: 'DGR' },
        { code: 'ARAMEX', name: 'Aramex' },
        { code: 'OTE', name: 'OTE UAE' },
        { code: 'SMSA', name: 'SMSA Express' },
        { code: 'FEDEX', name: 'FedEx Express' },
    ]);

    useEffect(() => {
        shipmentService.getAvailableCarriers(undefined, { scope: 'assignment' })
            .then((res) => {
                const list = (res?.data || []).filter((c) => c.code && !['INTERNAL', 'MANUAL'].includes(c.code.toUpperCase()));
                if (list.length > 0) setAvailableCarriers(list);
            })
            .catch(() => {});
    }, []);

    const loadCard = useCallback(async () => {
        if (!canManage || !id) return;
        setLoading(true);
        setFetchError(null);
        try {
            const res = await rateCardService.get(id);
            const data = res?.data;
            if (!data) throw new Error('Rate card not found');
            setBaselineCard(JSON.parse(JSON.stringify(data)));
            setCard(data);
            setActiveSectionIdx((idx) => Math.min(idx, Math.max(0, (data.sections?.length || 1) - 1)));
        } catch (err) {
            setFetchError(err?.response?.data?.error || err?.message || 'Failed to load rate card');
        } finally {
            setLoading(false);
        }
    }, [canManage, id]);

    useEffect(() => {
        loadCard();
    }, [loadCard]);

    const sections = useMemo(() => card?.sections || [], [card?.sections]);
    const activeSection = sections[activeSectionIdx] || null;
    const baselineSection = baselineCard?.sections?.[activeSectionIdx] || null;

    const orgCount = useMemo(
        () => (card?.assignments || []).filter((a) => a.organizationId).length,
        [card?.assignments]
    );
    const userCount = useMemo(
        () => (card?.assignments || []).filter((a) => a.userId).length,
        [card?.assignments]
    );

    const handleSave = async (confirmPush = false) => {
        if (!card) return;
        setSaving(true);
        try {
            const res = await rateCardService.update(card.id, {
                name: card.name,
                code: card.code,
                currency: card.currency,
                pricingMode: card.pricingMode,
                notes: card.notes,
                sections: card.sections,
                version: card.version,
                confirmPush,
            });
            setPushConfirm(null);
            enqueueSnackbar(
                card.status === 'PUBLISHED'
                    ? (lang === 'ar' ? 'تم نشر التغييرات فوراً' : 'Changes pushed live')
                    : (lang === 'ar' ? 'تم حفظ المسودة' : 'Draft saved'),
                { variant: 'success' }
            );
            await loadCard();
            return res;
        } catch (err) {
            const data = err?.response?.data;
            if (err?.response?.status === 409 && data?.code === 'CONFIRM_PUSH_REQUIRED') {
                setPushConfirm({
                    diff: data.diff || { count: 0, changes: [] },
                    assigneeCounts: data.assigneeCounts || { organizations: orgCount, users: userCount },
                });
            } else {
                enqueueSnackbar(data?.error || err?.message || 'Failed to save rate card', { variant: 'error' });
            }
        } finally {
            setSaving(false);
        }
    };

    const handlePublish = async () => {
        if (!card) return;
        setSaving(true);
        try {
            // Save current edits first, then publish
            await rateCardService.update(card.id, {
                name: card.name,
                code: card.code,
                currency: card.currency,
                pricingMode: card.pricingMode,
                notes: card.notes,
                sections: card.sections,
                version: card.version,
            });
            await rateCardService.publish(card.id);
            enqueueSnackbar(lang === 'ar' ? 'تم تفعيل بطاقة الأسعار فوراً' : 'Rate card published and live immediately', { variant: 'success' });
            await loadCard();
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err?.message || 'Failed to publish', { variant: 'error' });
        } finally {
            setSaving(false);
        }
    };

    const handleExportPdf = async () => {
        if (!card || exportingPdf) return;
        setExportingPdf(true);
        try {
            const { exportRateCardPdf } = await import('../../utils/rateCardPdf');
            exportRateCardPdf(card);
        } catch (err) {
            enqueueSnackbar(err?.message || 'Failed to export PDF', { variant: 'error' });
        } finally {
            setExportingPdf(false);
        }
    };

    const handleArchive = async () => {
        if (!card || archiving || saving) return;
        setArchiving(true);
        try {
            await rateCardService.archive(card.id);
            enqueueSnackbar(lang === 'ar' ? 'تمت أرشفة البطاقة' : 'Rate card archived', { variant: 'success' });
            await loadCard();
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || err?.message || 'Failed to archive', { variant: 'error' });
        } finally {
            setArchiving(false);
        }
    };

    const handleOpenRevisions = async () => {
        if (!card || loadingRevisions) return;
        setRevisionsOpen(true);
        setLoadingRevisions(true);
        try {
            const res = await rateCardService.listRevisions(card.id);
            setRevisions(res?.data || []);
        } catch (err) {
            enqueueSnackbar(err?.response?.data?.error || 'Failed to load revisions', { variant: 'error' });
        } finally {
            setLoadingRevisions(false);
        }
    };

    const handleRestoreRevision = async (revId, confirmPush = false) => {
        if (!card || restoringRevId) return;
        setRestoringRevId(revId);
        try {
            await rateCardService.restoreRevision(card.id, revId, confirmPush);
            setPushConfirm(null);
            setRevisionsOpen(false);
            enqueueSnackbar(lang === 'ar' ? 'تمت استعادة النسخة' : 'Revision restored', { variant: 'success' });
            await loadCard();
        } catch (err) {
            const data = err?.response?.data;
            if (err?.response?.status === 409 && data?.code === 'CONFIRM_PUSH_REQUIRED') {
                setPushConfirm({
                    diff: data.diff || { count: 0, changes: [] },
                    assigneeCounts: data.assigneeCounts || { organizations: orgCount, users: userCount },
                    restoreRevisionId: revId,
                });
            } else {
                enqueueSnackbar(data?.error || 'Failed to restore revision', { variant: 'error' });
            }
        } finally {
            setRestoringRevId(null);
        }
    };

    const handleAddSection = (presetKey) => {
        const carrierMeta = availableCarriers.find((c) => c.code === presetKey);
        const sharedColumns = sections[0]?.columns?.length
            ? sections[0].columns.map((c) => ({ ...c, countries: [...(c.countries || [])] }))
            : null;
        const preset = CARRIER_PRESETS[presetKey] || {
            carrierCode: presetKey,
            serviceCode: carrierMeta?.defaultServiceCode || '',
            title: carrierMeta?.name || presetKey,
            subtitle: '',
            appliesTo: `${carrierMeta?.name || presetKey} shipping`,
            columns: sharedColumns || [{ key: '1', label: 'Zone 1', sublabel: '', countries: [] }],
            rows: DEFAULT_WEIGHTS_HALF,
        };
        const newSection = {
            ...preset,
            columns: sharedColumns || preset.columns,
            id: `sec_${preset.carrierCode.toLowerCase()}_${Date.now().toString(36)}`,
            cells: {},
            costCells: {},
            overMaxPerKg: {},
        };
        const nextSections = [...sections, newSection];
        setCard((prev) => ({ ...prev, sections: nextSections }));
        setActiveSectionIdx(nextSections.length - 1);
        setAddSectionOpen(false);
    };

    const handleRemoveSection = (idx) => {
        if (sections.length <= 1) return;
        const nextSections = sections.filter((_, i) => i !== idx);
        setCard((prev) => ({ ...prev, sections: nextSections }));
        setActiveSectionIdx(Math.max(0, idx - 1));
    };

    const updateActiveSection = (patchOrFull, isPartial = false) => {
        setCard((prev) => {
            if (!prev) return prev;
            const nextSections = (prev.sections || []).map((s, idx) =>
                idx === activeSectionIdx ? (isPartial ? { ...s, ...patchOrFull } : patchOrFull) : s
            );
            return { ...prev, sections: nextSections };
        });
    };

    if (!canManage) {
        return (
            <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-6 flex items-center justify-center">
                <div className="max-w-md w-full rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 text-center space-y-3">
                    <h2 className="text-lg font-black text-slate-900 dark:text-slate-100">Access Restricted</h2>
                    <p className="text-xs text-slate-500">Rate card editing is restricted to Admin and Accounting roles.</p>
                    <Link to="/dashboard-v2" className="inline-flex px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold">Back</Link>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-4 sm:p-6">
            <div className="max-w-[1440px] mx-auto space-y-4">
                {fetchError && <ErrorBannerV2 message={fetchError} onRetry={loadCard} isRetrying={loading} />}

                {loading || !card ? (
                    <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-12 text-center">
                        <span className="loading loading-spinner loading-md text-primary" />
                    </div>
                ) : (
                    <>
                        {/* Top Bar */}
                        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 shadow-2xs space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <div className="flex items-center gap-3 min-w-0">
                                    <button
                                        type="button"
                                        onClick={() => navigate('/admin/rate-cards-v2')}
                                        className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                    >
                                        <span className="material-symbols-outlined text-base">arrow_back</span>
                                    </button>
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <span className={`px-2 py-0.5 rounded-lg text-[11px] font-black uppercase ${
                                                card.status === 'PUBLISHED'
                                                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                                    : card.status === 'ARCHIVED'
                                                        ? 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                                                        : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                                            }`}>
                                                {getRateCardStatusLabel(card.status, lang === 'ar')}
                                            </span>
                                            <span className="text-xs font-mono text-slate-500">v{card.version}</span>
                                            {canViewCostData && (
                                                <span className={`px-2 py-0.5 rounded-lg text-[10px] font-black uppercase ${
                                                    card.pricingMode === 'RATE_CARD_COST' || card.pricingMode === 'BASE_COST'
                                                        ? 'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800'
                                                        : 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800'
                                                }`}>
                                                    {getPricingBasisLabel(card.pricingMode, lang === 'ar')}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setAssignOpen(true)}
                                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                                    >
                                        <span className="material-symbols-outlined text-base text-primary">group</span>
                                        <span>{lang === 'ar' ? `المعينون (${orgCount} شركة / ${userCount} مستخدم)` : `Assign (${orgCount} orgs / ${userCount} users)`}</span>
                                    </button>

                                    <button
                                        type="button"
                                        disabled={loadingRevisions}
                                        onClick={handleOpenRevisions}
                                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                    >
                                        {loadingRevisions ? (
                                            <span className="loading loading-spinner loading-xs" aria-hidden="true" />
                                        ) : (
                                            <span className="material-symbols-outlined text-base">history</span>
                                        )}
                                        <span>{lang === 'ar' ? 'السجل' : 'History'}</span>
                                    </button>

                                    <button
                                        type="button"
                                        disabled={exportingPdf}
                                        onClick={handleExportPdf}
                                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                    >
                                        {exportingPdf ? (
                                            <span className="loading loading-spinner loading-xs text-rose-600" aria-hidden="true" />
                                        ) : (
                                            <span className="material-symbols-outlined text-base text-rose-600">picture_as_pdf</span>
                                        )}
                                        <span>
                                            {exportingPdf
                                                ? (lang === 'ar' ? 'جاري التصدير...' : 'Exporting PDF...')
                                                : (lang === 'ar' ? 'تصدير PDF' : 'Export PDF')}
                                        </span>
                                    </button>

                                    {!card.isSystem && card.status !== 'ARCHIVED' && (
                                        <button
                                            type="button"
                                            disabled={archiving || saving}
                                            onClick={handleArchive}
                                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                        >
                                            {archiving && (
                                                <span className="loading loading-spinner loading-xs" aria-hidden="true" />
                                            )}
                                            <span>
                                                {archiving
                                                    ? (lang === 'ar' ? 'جاري الأرشفة...' : 'Archiving...')
                                                    : (lang === 'ar' ? 'أرشفة' : 'Archive')}
                                            </span>
                                        </button>
                                    )}

                                    <button
                                        type="button"
                                        disabled={saving || archiving}
                                        onClick={() => handleSave(false)}
                                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-white text-xs font-bold shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                    >
                                        {saving ? (
                                            <span className="loading loading-spinner loading-xs" aria-hidden="true" />
                                        ) : (
                                            <span className="material-symbols-outlined text-base">save</span>
                                        )}
                                        <span>
                                            {saving
                                                ? (card.status === 'PUBLISHED'
                                                    ? (lang === 'ar' ? 'جاري النشر...' : 'Pushing...')
                                                    : (lang === 'ar' ? 'جاري الحفظ...' : 'Saving...'))
                                                : card.status === 'PUBLISHED'
                                                    ? (lang === 'ar' ? 'نشر التغييرات' : 'Push Changes')
                                                    : (lang === 'ar' ? 'حفظ المسودة' : 'Save Draft')}
                                        </span>
                                    </button>

                                    {card.status === 'DRAFT' && (
                                        <button
                                            type="button"
                                            disabled={saving || sections.length === 0}
                                            onClick={handlePublish}
                                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs cursor-pointer disabled:opacity-50"
                                        >
                                            <span className="material-symbols-outlined text-base">publish</span>
                                            <span>{lang === 'ar' ? 'اعتماد ونشر' : 'Publish'}</span>
                                        </button>
                                    )}
                                </div>
                            </div>

                            {/* Card Metadata */}
                            <div className={`grid grid-cols-1 ${canViewCostData ? 'sm:grid-cols-5' : 'sm:grid-cols-4'} gap-3 pt-3 border-t border-slate-100 dark:border-slate-800`}>
                                <div className="sm:col-span-2">
                                    <label className="block text-[11px] font-bold text-slate-500 mb-1">{lang === 'ar' ? 'اسم البطاقة' : 'Card Name'}</label>
                                    <input
                                        type="text"
                                        value={card.name || ''}
                                        onChange={(e) => setCard((p) => ({ ...p, name: e.target.value }))}
                                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] font-bold text-slate-500 mb-1">{lang === 'ar' ? 'الرمز' : 'Code'}</label>
                                    <input
                                        type="text"
                                        dir="ltr"
                                        disabled={card.isSystem}
                                        value={card.code || ''}
                                        onChange={(e) => setCard((p) => ({ ...p, code: e.target.value.toUpperCase() }))}
                                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono font-bold text-slate-900 dark:text-slate-100 disabled:opacity-60"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] font-bold text-slate-500 mb-1">{lang === 'ar' ? 'العملة' : 'Currency'}</label>
                                    <select
                                        value={card.currency || 'KWD'}
                                        onChange={(e) => setCard((p) => ({ ...p, currency: e.target.value }))}
                                        className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
                                    >
                                        <option value="KWD">KWD</option>
                                        <option value="USD">USD</option>
                                        <option value="SAR">SAR</option>
                                        <option value="AED">AED</option>
                                    </select>
                                </div>
                                {canViewCostData && (
                                    <div>
                                        <label className="block text-[11px] font-bold text-slate-500 mb-1">{lang === 'ar' ? 'وضع التسعير' : 'Pricing Mode'}</label>
                                        <select
                                            value={card.pricingMode === 'BASE_COST' ? 'RATE_CARD_COST' : (card.pricingMode || 'SELLING_PRICE')}
                                            onChange={(e) => setCard((p) => ({ ...p, pricingMode: e.target.value }))}
                                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100"
                                        >
                                            <option value="SELLING_PRICE">{lang === 'ar' ? 'تعريفة بيع ثابتة للعميل' : 'Fixed Client Tariff'}</option>
                                            <option value="RATE_CARD_COST">{lang === 'ar' ? 'تكلفة تعريفة الناقل + هامش' : 'Master Cost Tariff (+ Markup)'}</option>
                                        </select>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Section Tabs (like Excel sheets) */}
                        <div className="flex flex-wrap items-center gap-2">
                            {sections.map((sec, idx) => (
                                <div key={sec.id || idx} className="inline-flex items-center">
                                    <button
                                        type="button"
                                        onClick={() => setActiveSectionIdx(idx)}
                                        className={`px-4 py-2 rounded-t-xl text-xs font-bold border-b-2 cursor-pointer transition-colors ${
                                            idx === activeSectionIdx
                                                ? 'bg-white dark:bg-slate-900 text-primary border-primary shadow-2xs'
                                                : 'bg-slate-100 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-transparent hover:bg-white/60'
                                        }`}
                                    >
                                        {sec.title || availableCarriers.find((c) => c.code === sec.carrierCode)?.name || sec.carrierCode}
                                    </button>
                                </div>
                            ))}
                            <div className="relative">
                                <button
                                    type="button"
                                    onClick={() => setAddSectionOpen((v) => !v)}
                                    className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 text-xs font-bold text-primary hover:bg-primary/5 cursor-pointer"
                                >
                                    <span className="material-symbols-outlined text-sm">add</span>
                                    <span>{lang === 'ar' ? 'إضافة قسم' : 'Add Section'}</span>
                                </button>
                                {addSectionOpen && (
                                    <div className="absolute start-0 mt-1 w-56 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl z-20 p-1 space-y-0.5 max-h-64 overflow-y-auto">
                                        {availableCarriers.map((c) => (
                                            <button
                                                key={c.code}
                                                type="button"
                                                onClick={() => handleAddSection(c.code)}
                                                className="w-full text-start px-3 py-2 rounded-lg text-xs font-bold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                            >
                                                {c.name || c.code}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Active Section Editor */}
                        {activeSection ? (
                            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-4 shadow-2xs space-y-4">
                                <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
                                    <div>
                                        <label className="block text-[11px] font-bold text-slate-500 mb-1">{lang === 'ar' ? 'الناقل' : 'Carrier'}</label>
                                        <select
                                            value={activeSection.carrierCode}
                                            onChange={(e) => updateActiveSection({ carrierCode: e.target.value }, true)}
                                            className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold"
                                        >
                                            {availableCarriers.map((c) => (
                                                <option key={c.code} value={c.code}>{c.name || c.code}</option>
                                            ))}
                                            {!availableCarriers.some((c) => c.code === activeSection.carrierCode) && (
                                                <option value={activeSection.carrierCode}>{activeSection.carrierCode}</option>
                                            )}
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-[11px] font-bold text-slate-500 mb-1">{lang === 'ar' ? 'العنوان' : 'Title'}</label>
                                        <input
                                            type="text"
                                            value={activeSection.title || ''}
                                            onChange={(e) => updateActiveSection({ title: e.target.value }, true)}
                                            className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[11px] font-bold text-slate-500 mb-1">{lang === 'ar' ? 'العنوان الفرعي' : 'Subtitle'}</label>
                                        <input
                                            type="text"
                                            value={activeSection.subtitle || ''}
                                            onChange={(e) => updateActiveSection({ subtitle: e.target.value }, true)}
                                            placeholder="e.g. GCC, Iraq, Egypt & Jordan"
                                            className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                                        />
                                    </div>
                                    <div className="sm:col-span-2 flex items-end gap-2">
                                        <div className="flex-1">
                                            <label className="block text-[11px] font-bold text-slate-500 mb-1">{lang === 'ar' ? 'ملاحظة التذييل (Applies to)' : 'Applies to (PDF footer)'}</label>
                                            <input
                                                type="text"
                                                value={activeSection.appliesTo || ''}
                                                onChange={(e) => updateActiveSection({ appliesTo: e.target.value }, true)}
                                                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                                            />
                                        </div>
                                        {sections.length > 1 && (
                                            <button
                                                type="button"
                                                onClick={() => handleRemoveSection(activeSectionIdx)}
                                                className="px-2.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 text-xs font-bold cursor-pointer"
                                                title="Remove section"
                                            >
                                                <span className="material-symbols-outlined text-base">delete</span>
                                            </button>
                                        )}
                                    </div>
                                </div>

                                {(activeSection.columns || []).length > 0 && (
                                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 space-y-2">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                                                {lang === 'ar'
                                                    ? `سعر الكيلو الإضافي فوق الحد الأقصى (${card.currency || 'KWD'}/kg)`
                                                    : `Over-Max Weight Rate per Additional kg (${card.currency || 'KWD'}/kg)`}
                                            </span>
                                            <span className="text-[10px] text-slate-400">
                                                {lang === 'ar' ? 'يُطبق فوق أعلى وزن في الجدول' : 'Applied above max weight row'}
                                            </span>
                                        </div>
                                        <div className="flex flex-wrap gap-2" dir="ltr">
                                            {(activeSection.columns || []).map((col) => {
                                                const val = activeSection.overMaxPerKg?.[col.key] ?? '';
                                                return (
                                                    <label key={col.key} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px]">
                                                        <span className="font-bold text-slate-600 dark:text-slate-300">{col.label || col.key}:</span>
                                                        <input
                                                            type="number"
                                                            step="0.001"
                                                            min="0"
                                                            placeholder="0.000"
                                                            value={val}
                                                            onChange={(e) => {
                                                                const raw = e.target.value;
                                                                const nextOver = { ...(activeSection.overMaxPerKg || {}) };
                                                                if (raw === '') {
                                                                    delete nextOver[col.key];
                                                                } else {
                                                                    const n = Number(raw);
                                                                    if (Number.isFinite(n) && n >= 0) nextOver[col.key] = n;
                                                                }
                                                                updateActiveSection({ overMaxPerKg: nextOver }, true);
                                                            }}
                                                            className="w-20 font-mono text-xs bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none text-end"
                                                        />
                                                    </label>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}

                                <RateCardGridEditor
                                    section={activeSection}
                                    baselineSection={baselineSection}
                                    currency={card.currency}
                                    canViewCostData={canViewCostData}
                                    lang={lang}
                                    onChangeSection={(nextSec) => updateActiveSection(nextSec, false)}
                                    onApplyZonesToAllSections={(cols) => {
                                        setCard((prev) => ({
                                            ...prev,
                                            sections: (prev.sections || []).map((s) => ({
                                                ...s,
                                                columns: cols.map((c) => ({ ...c, countries: [...(c.countries || [])] })),
                                            })),
                                        }));
                                        enqueueSnackbar(lang === 'ar' ? 'تم تطبيق المناطق على جميع الأقسام' : 'Zones applied to all carrier sections', { variant: 'success' });
                                    }}
                                />
                            </div>
                        ) : (
                            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-10 text-center space-y-3">
                                <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                                    {lang === 'ar' ? 'لا توجد أقسام بعد. أضف أول ناقل للبدء.' : 'No carrier sections yet. Add your first carrier section to begin.'}
                                </p>
                                <div className="flex justify-center gap-2">
                                    <button type="button" onClick={() => handleAddSection('OTE')} className="px-3 py-1.5 rounded-xl bg-primary text-white text-xs font-bold cursor-pointer">+ Economy</button>
                                    <button type="button" onClick={() => handleAddSection('ARAMEX')} className="px-3 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold cursor-pointer">+ Aramex</button>
                                    <button type="button" onClick={() => handleAddSection('DGR')} className="px-3 py-1.5 rounded-xl bg-amber-500 text-slate-950 text-xs font-bold cursor-pointer">+ DHL</button>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </div>

            {/* Push Confirmation Popup (Ticket 07) */}
            {pushConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true">
                    <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4">
                        <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                            {lang === 'ar' ? 'تأكيد نشر التغييرات على بطاقة نشطة' : 'Push Changes Live?'}
                        </h3>
                        <p className="text-xs text-slate-600 dark:text-slate-300">
                            {lang === 'ar'
                                ? `هذه البطاقة مفعّلة حالياً لـ ${pushConfirm.assigneeCounts.organizations} شركة و ${pushConfirm.assigneeCounts.users} مستخدم. تم تعديل ${pushConfirm.diff.count} خلية. هل تريد النشر فوراً؟`
                                : `This card is live for ${pushConfirm.assigneeCounts.organizations} organization(s) and ${pushConfirm.assigneeCounts.users} user(s). ${pushConfirm.diff.count} cell(s) changed. Push changes now?`}
                        </p>
                        {pushConfirm.diff.changes?.length > 0 && (
                            <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
                                <table className="w-full text-xs font-mono" dir="ltr">
                                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                        <tr>
                                            <th className="px-2.5 py-1.5 text-start">Section</th>
                                            <th className="px-2.5 py-1.5">Layer</th>
                                            <th className="px-2.5 py-1.5">kg</th>
                                            <th className="px-2.5 py-1.5">Zone</th>
                                            <th className="px-2.5 py-1.5">Old</th>
                                            <th className="px-2.5 py-1.5">New</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                        {pushConfirm.diff.changes
                                            .filter((c) => canViewCostData || (c.field !== 'costCells' && !c.isCost))
                                            .slice(0, 50)
                                            .map((c, i) => {
                                                const isCostChange = c.field === 'costCells' || c.isCost;
                                                return (
                                                    <tr key={i}>
                                                        <td className="px-2.5 py-1 font-sans">{c.sectionTitle}</td>
                                                        <td className="px-2.5 py-1 text-center">
                                                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-sans font-bold ${
                                                                isCostChange
                                                                    ? 'bg-violet-100 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300'
                                                                    : 'bg-sky-100 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300'
                                                            }`}>
                                                                {isCostChange ? 'Cost' : 'Selling'}
                                                            </span>
                                                        </td>
                                                        <td className="px-2.5 py-1 text-center">{Number(c.weightKg).toFixed(1)}</td>
                                                        <td className="px-2.5 py-1 text-center">{c.columnLabel}</td>
                                                        <td className="px-2.5 py-1 text-center text-rose-600">{c.oldValue !== null && c.oldValue !== undefined ? Number(c.oldValue).toFixed(3) : '—'}</td>
                                                        <td className="px-2.5 py-1 text-center text-emerald-600 font-bold">{c.newValue !== null && c.newValue !== undefined ? Number(c.newValue).toFixed(3) : '—'}</td>
                                                    </tr>
                                                );
                                            })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <div className="flex justify-end gap-2">
                            <button
                                type="button"
                                disabled={saving || Boolean(restoringRevId)}
                                onClick={() => setPushConfirm(null)}
                                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 disabled:opacity-50 cursor-pointer"
                            >
                                {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                            </button>
                            <button
                                type="button"
                                disabled={saving || Boolean(restoringRevId)}
                                onClick={() =>
                                    pushConfirm.restoreRevisionId
                                        ? handleRestoreRevision(pushConfirm.restoreRevisionId, true)
                                        : handleSave(true)
                                }
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                            >
                                {(saving || Boolean(restoringRevId)) && (
                                    <span className="loading loading-spinner loading-xs" aria-hidden="true" />
                                )}
                                <span>
                                    {saving || Boolean(restoringRevId)
                                        ? (lang === 'ar' ? 'جاري النشر...' : 'Pushing live...')
                                        : (lang === 'ar' ? 'تأكيد ونشر فوراً' : 'Confirm & Push Live')}
                                </span>
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Revision History Modal */}
            {revisionsOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" role="dialog" aria-modal="true">
                    <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-5 space-y-4">
                        <div className="flex items-center justify-between">
                            <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                                {lang === 'ar' ? 'سجل التعديلات' : 'Revision History'}
                            </h3>
                            <button type="button" onClick={() => setRevisionsOpen(false)} className="p-1 text-slate-500 cursor-pointer">
                                <span className="material-symbols-outlined text-lg">close</span>
                            </button>
                        </div>
                        <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                            {loadingRevisions ? (
                                <div className="py-8 flex flex-col items-center justify-center gap-2">
                                    <span className="loading loading-spinner loading-sm text-primary" aria-hidden="true" />
                                    <span className="text-xs font-bold text-slate-500">
                                        {lang === 'ar' ? 'جاري تحميل السجل...' : 'Loading revision history...'}
                                    </span>
                                </div>
                            ) : revisions.length === 0 ? (
                                <p className="py-6 text-center text-xs text-slate-500">No published revisions yet.</p>
                            ) : (
                                revisions.map((rev) => (
                                    <div key={rev.id} className="py-3 flex items-center justify-between gap-3">
                                        <div>
                                            <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                                                v{rev.version} — {rev.summary || 'Snapshot'}
                                            </div>
                                            <div className="text-[11px] text-slate-500">
                                                {new Date(rev.createdAt).toLocaleString()}
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            disabled={Boolean(restoringRevId)}
                                            onClick={() => handleRestoreRevision(rev.id, false)}
                                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-primary/10 hover:text-primary text-xs font-bold disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                        >
                                            {restoringRevId === rev.id && (
                                                <span className="loading loading-spinner loading-xs" aria-hidden="true" />
                                            )}
                                            <span>
                                                {restoringRevId === rev.id
                                                    ? (lang === 'ar' ? 'جاري الاستعادة...' : 'Restoring...')
                                                    : (lang === 'ar' ? 'استعادة' : 'Restore')}
                                            </span>
                                        </button>
                                    </div>
                                ))
                            )}
                        </div>
                    </div>
                </div>
            )}

            <RateCardAssignmentsDrawer
                open={assignOpen}
                card={card}
                lang={lang}
                onClose={() => setAssignOpen(false)}
                onSaved={() => loadCard()}
            />
        </div>
    );
};

export default AdminRateCardEditorV2Page;
