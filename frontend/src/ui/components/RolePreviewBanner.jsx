import React, { useState, useRef, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import {
    PREVIEW_ROLE_OPTIONS,
    getPreviewRoleLabel,
    getPreviewLandingPath
} from '../../utils/rolePreview';

/**
 * Slim top amber indicator bar rendered only while a real admin is actively
 * previewing another role. Supports both in-Layout and standalone driver routes.
 */
const RolePreviewBanner = ({ variant = 'layout' }) => {
    const {
        isRealAdmin = false,
        isPreviewingRole = false,
        previewRole = null,
        setPreviewRole,
        clearPreviewRole
    } = useAuth() || {};
    const { isRTL = false } = useLanguage() || {};
    const navigate = useNavigate();
    const location = useLocation();

    const [switchOpen, setSwitchOpen] = useState(false);
    const popoverRef = useRef(null);

    useEffect(() => {
        setSwitchOpen(false);
    }, [location.pathname]);

    useEffect(() => {
        if (!switchOpen) return undefined;

        const handleClickOutside = (event) => {
            if (popoverRef.current && !popoverRef.current.contains(event.target)) {
                setSwitchOpen(false);
            }
        };
        const handleKeyDown = (event) => {
            if (event.key === 'Escape') {
                setSwitchOpen(false);
            }
        };

        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [switchOpen]);

    if (!isRealAdmin || !isPreviewingRole) {
        return null;
    }

    const positionClass = variant === 'standalone'
        ? 'sticky top-0 z-40 shrink-0'
        : 'mt-16 sticky top-16 z-40 shrink-0';

    const activeLabel = getPreviewRoleLabel(previewRole, isRTL);
    const platformOptions = PREVIEW_ROLE_OPTIONS.filter((opt) => opt.group === 'platform');
    const orgOptions = PREVIEW_ROLE_OPTIONS.filter((opt) => opt.group === 'organization');

    const handleSwitchRole = (targetRole) => {
        setPreviewRole?.(targetRole);
        setSwitchOpen(false);
        navigate(getPreviewLandingPath(targetRole, location.pathname));
    };

    const handleExitPreview = () => {
        clearPreviewRole?.();
        setSwitchOpen(false);
        navigate(getPreviewLandingPath('admin', location.pathname));
    };

    const renderOptionButton = (option) => {
        const isSelected = option.role === previewRole;
        return (
            <button
                key={option.role}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-testid={`role-preview-banner-option-${option.role}`}
                onClick={() => handleSwitchRole(option.role)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-colors text-start cursor-pointer ${
                    isSelected
                        ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                        : 'text-base-content hover:bg-base-200/70 dark:hover:bg-slate-800'
                }`}
            >
                <span className="flex items-center gap-2 min-w-0">
                    <span className="material-symbols-outlined text-base text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true">
                        {option.icon}
                    </span>
                    <span className="truncate">{isRTL ? option.labelAr : option.labelEn}</span>
                </span>
                {isSelected && (
                    <span className="material-symbols-outlined text-sm text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true">
                        check
                    </span>
                )}
            </button>
        );
    };

    return (
        <div
            role="status"
            data-testid="role-preview-banner"
            className={`${positionClass} min-h-[38px] py-1.5 px-3 sm:px-6 bg-amber-50/95 dark:bg-amber-950/90 border-b border-amber-300/80 dark:border-amber-700/70 text-amber-950 dark:text-amber-100 backdrop-blur-md`}
        >
            <div className="max-w-[1800px] mx-auto flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                    <span className="material-symbols-outlined text-base text-amber-700 dark:text-amber-300 shrink-0" aria-hidden="true">
                        visibility
                    </span>
                    <span className="font-semibold text-amber-900/80 dark:text-amber-200/80 whitespace-nowrap">
                        {isRTL ? 'معاينة بصلاحيات:' : 'Viewing as:'}
                    </span>
                    <span className="font-black text-amber-950 dark:text-amber-50 truncate" data-testid="role-preview-active-label">
                        {activeLabel}
                    </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                    <div className="relative" ref={popoverRef}>
                        <button
                            type="button"
                            data-testid="role-preview-switch-btn"
                            aria-haspopup="listbox"
                            aria-expanded={switchOpen}
                            onClick={() => setSwitchOpen((prev) => !prev)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-200/70 hover:bg-amber-300/80 dark:bg-amber-900/70 dark:hover:bg-amber-800/80 text-amber-950 dark:text-amber-100 border border-amber-400/60 dark:border-amber-600/60 transition-colors cursor-pointer"
                        >
                            <span>{isRTL ? 'تبديل' : 'Switch'}</span>
                            <span className="material-symbols-outlined text-sm leading-none" aria-hidden="true">
                                expand_more
                            </span>
                        </button>

                        {switchOpen && (
                            <div
                                role="listbox"
                                aria-label={isRTL ? 'اختر دور المعاينة' : 'Select preview role'}
                                data-testid="role-preview-switch-popover"
                                className="absolute top-full mt-1.5 end-0 w-60 max-h-[75dvh] overflow-y-auto p-1.5 bg-base-100 dark:bg-slate-900 border border-amber-300/80 dark:border-amber-700/70 rounded-xl shadow-xl z-50 text-base-content"
                            >
                                <p className="px-2 py-1 text-[10px] font-black uppercase tracking-wider text-base-content/50 text-start">
                                    {isRTL ? 'أدوار المنصة' : 'Target Platform'}
                                </p>
                                <div className="space-y-0.5">
                                    {platformOptions.map(renderOptionButton)}
                                </div>

                                <div className="my-1.5 border-t border-base-200 dark:border-slate-800" />

                                <p className="px-2 py-1 text-[10px] font-black uppercase tracking-wider text-base-content/50 text-start">
                                    {isRTL ? 'أدوار الشركات' : 'Client Organization'}
                                </p>
                                <div className="space-y-0.5">
                                    {orgOptions.map(renderOptionButton)}
                                </div>
                            </div>
                        )}
                    </div>

                    <button
                        type="button"
                        data-testid="role-preview-exit-btn"
                        onClick={handleExitPreview}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-amber-700 hover:bg-amber-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white transition-colors cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-sm leading-none" aria-hidden="true">
                            close
                        </span>
                        <span>{isRTL ? 'العودة للمشرف' : 'Exit to Admin'}</span>
                    </button>
                </div>
            </div>
        </div>
    );
};

export default RolePreviewBanner;
