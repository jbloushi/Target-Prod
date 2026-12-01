import React, { useEffect, useMemo, useState } from 'react';
import { useSnackbar } from 'notistack';
import { organizationService, rateCardService, userService } from '../../../services/api';

export default function RateCardAssignmentsDrawer({
    open,
    card,
    lang = 'en',
    onClose,
    onSaved,
}) {
    const { enqueueSnackbar } = useSnackbar();
    const [loadingTargets, setLoadingTargets] = useState(false);
    const [saving, setSaving] = useState(false);
    const [orgs, setOrgs] = useState([]);
    const [users, setUsers] = useState([]);
    const [orgSearch, setOrgSearch] = useState('');
    const [userSearch, setUserSearch] = useState('');
    const [selectedOrgIds, setSelectedOrgIds] = useState([]);
    const [selectedUserIds, setSelectedUserIds] = useState([]);
    const [conflicts, setConflicts] = useState(null);

    useEffect(() => {
        if (!open || !card) return;
        const currentOrgs = (card.assignments || []).filter((a) => a.organizationId).map((a) => a.organizationId);
        const currentUsers = (card.assignments || []).filter((a) => a.userId).map((a) => a.userId);
        setSelectedOrgIds(currentOrgs);
        setSelectedUserIds(currentUsers);
        setConflicts(null);

        setLoadingTargets(true);
        Promise.all([
            organizationService.getOrganizations().catch(() => ({ data: [] })),
            userService.getUsers().catch(() => ({ data: [] })),
        ])
            .then(([orgRes, userRes]) => {
                setOrgs(orgRes?.data || []);
                setUsers(userRes?.data || []);
            })
            .finally(() => setLoadingTargets(false));
    }, [open, card]);

    const filteredOrgs = useMemo(() => {
        const q = orgSearch.trim().toLowerCase();
        return orgs.filter((o) => !q || o.name?.toLowerCase().includes(q));
    }, [orgSearch, orgs]);

    const filteredUsers = useMemo(() => {
        const q = userSearch.trim().toLowerCase();
        return users.filter(
            (u) => !q || u.name?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q)
        );
    }, [userSearch, users]);

    const toggleOrg = (id) => {
        setSelectedOrgIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    };

    const toggleUser = (id) => {
        setSelectedUserIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    };

    const handleSave = async (confirmReplace = false) => {
        if (!card) return;
        setSaving(true);
        try {
            const res = await rateCardService.setAssignments(card.id, {
                organizationIds: selectedOrgIds,
                userIds: selectedUserIds,
                confirmReplace,
            });
            setConflicts(null);
            enqueueSnackbar(lang === 'ar' ? 'تم تحديث التعيينات بنجاح' : 'Assignments updated', { variant: 'success' });
            onSaved?.(res?.data);
            onClose();
        } catch (err) {
            const data = err?.response?.data;
            if (err?.response?.status === 409 && data?.code === 'ASSIGNMENT_CONFLICT') {
                setConflicts(data.conflicts || []);
            } else {
                enqueueSnackbar(data?.error || err?.message || 'Failed to save assignments', { variant: 'error' });
            }
        } finally {
            setSaving(false);
        }
    };

    if (!open || !card) return null;

    return (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/60" role="dialog" aria-modal="true">
            <div className="w-full max-w-lg h-full bg-white dark:bg-slate-900 border-s border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <div>
                        <h3 className="text-base font-black text-slate-900 dark:text-slate-100">
                            {lang === 'ar' ? 'تعيين بطاقة الأسعار' : 'Assign Rate Card'}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400" dir="ltr">
                            {card.code} • {card.name}
                        </p>
                    </div>
                    <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                        <span className="material-symbols-outlined text-lg">close</span>
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto p-5 space-y-5">
                    {conflicts && conflicts.length > 0 && (
                        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-3">
                            <div className="text-xs font-black text-amber-900 dark:text-amber-200">
                                {lang === 'ar'
                                    ? `استبدال البطاقة الحالية بـ "${card.name}"؟`
                                    : `Replace existing rate card with "${card.name}"?`}
                            </div>
                            <ul className="text-xs text-amber-800 dark:text-amber-300 space-y-1 list-disc ps-4">
                                {conflicts.map((c) => (
                                    <li key={`${c.type}-${c.targetId}`}>
                                        <strong>{c.targetName}</strong> ({c.type}) — {lang === 'ar' ? 'الحالية:' : 'currently:'} {c.existingCardName} ({c.existingCardCode})
                                    </li>
                                ))}
                            </ul>
                            <div className="flex justify-end gap-2">
                                <button type="button" onClick={() => setConflicts(null)} className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                                    {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                                </button>
                                <button type="button" disabled={saving} onClick={() => handleSave(true)} className="px-3 py-1.5 rounded-xl bg-amber-600 text-white text-xs font-bold cursor-pointer">
                                    {lang === 'ar' ? 'تأكيد الاستبدال' : 'Confirm Replace'}
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Organizations */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <label className="text-xs font-black uppercase text-slate-700 dark:text-slate-200">
                                {lang === 'ar' ? `الشركات (${selectedOrgIds.length})` : `Organizations (${selectedOrgIds.length})`}
                            </label>
                        </div>
                        <input
                            type="text"
                            value={orgSearch}
                            onChange={(e) => setOrgSearch(e.target.value)}
                            placeholder={lang === 'ar' ? 'بحث عن شركة...' : 'Search organizations...'}
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
                        />
                        <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                            {loadingTargets ? (
                                <div className="p-3 text-xs text-slate-500">Loading...</div>
                            ) : filteredOrgs.length === 0 ? (
                                <div className="p-3 text-xs text-slate-500">{lang === 'ar' ? 'لا توجد نتائج' : 'No organizations'}</div>
                            ) : (
                                filteredOrgs.map((org) => {
                                    const checked = selectedOrgIds.includes(org.id);
                                    const otherCard = org.rateCardAssignment?.rateCard;
                                    return (
                                        <label key={org.id} className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer text-xs">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <input type="checkbox" checked={checked} onChange={() => toggleOrg(org.id)} className="rounded text-primary" />
                                                <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">{org.name}</span>
                                            </div>
                                            {otherCard && otherCard.id !== card.id && (
                                                <span className="text-[10px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 shrink-0" dir="ltr">
                                                    {otherCard.code}
                                                </span>
                                            )}
                                        </label>
                                    );
                                })
                            )}
                        </div>
                    </div>

                    {/* Users */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <label className="text-xs font-black uppercase text-slate-700 dark:text-slate-200">
                                {lang === 'ar' ? `المستخدمون (${selectedUserIds.length})` : `Users (${selectedUserIds.length})`}
                            </label>
                            <span className="text-[11px] text-slate-500">
                                {lang === 'ar' ? 'بطاقة المستخدم تستبدل بطاقة الشركة' : 'User card overrides org card'}
                            </span>
                        </div>
                        <input
                            type="text"
                            value={userSearch}
                            onChange={(e) => setUserSearch(e.target.value)}
                            placeholder={lang === 'ar' ? 'بحث بالاسم أو البريد...' : 'Search users by name or email...'}
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100"
                        />
                        <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                            {loadingTargets ? (
                                <div className="p-3 text-xs text-slate-500">Loading...</div>
                            ) : filteredUsers.length === 0 ? (
                                <div className="p-3 text-xs text-slate-500">{lang === 'ar' ? 'لا توجد نتائج' : 'No users'}</div>
                            ) : (
                                filteredUsers.map((u) => {
                                    const checked = selectedUserIds.includes(u.id);
                                    const otherCard = u.rateCardAssignment?.rateCard;
                                    return (
                                        <label key={u.id} className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer text-xs">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <input type="checkbox" checked={checked} onChange={() => toggleUser(u.id)} className="rounded text-primary" />
                                                <div className="min-w-0">
                                                    <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">{u.name}</div>
                                                    <div className="text-[11px] text-slate-500 truncate">{u.email}</div>
                                                </div>
                                            </div>
                                            {otherCard && otherCard.id !== card.id && (
                                                <span className="text-[10px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 shrink-0" dir="ltr">
                                                    {otherCard.code}
                                                </span>
                                            )}
                                        </label>
                                    );
                                })
                            )}
                        </div>
                    </div>
                </div>

                <div className="px-5 py-4 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2">
                    <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                        {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                    </button>
                    <button type="button" disabled={saving} onClick={() => handleSave(false)} className="px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-white text-xs font-bold cursor-pointer disabled:opacity-50">
                        {saving ? '...' : (lang === 'ar' ? 'حفظ التعيينات' : 'Save Assignments')}
                    </button>
                </div>
            </div>
        </div>
    );
}
