import React, { useState, useRef, useEffect, useMemo, useContext } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useThemeMode } from '../../context/ThemeContext';
import { useLanguage } from '../../context/LanguageContext';
import SupportChatContext from '../../context/SupportChatContext';
import { financeService } from '../../services/api';
import { getRoleLabel } from '../../utils/roleLabels';
import { CAPABILITIES, hasCapability, isUserRateSuppressed } from '../../utils/capabilities';
import PaywallModal from '../../components/PaywallModal';
import { setStoredUiVersion } from '../../utils/uiVersion';
import {
    PREVIEW_ROLE_OPTIONS,
    getPreviewRoleLabel,
    getPreviewLandingPath
} from '../../utils/rolePreview';

const V1_TO_V2_ROUTES = {
    '/dashboard': '/dashboard-v2',
    '/shipments': '/shipments-v2',
    '/shipment/new': '/shipment/new-v2',
    '/shipments/new': '/shipment/new-v2',
    '/create': '/shipment/new-v2',
    '/create-shipment': '/shipment/new-v2',
    '/finance': '/finance-v2',
    '/fleet/dispatch': '/fleet/dispatch-v2',
    '/driver/runs': '/driver/runs-v2',
    '/warehouse/scan': '/warehouse/scan-v2',
    '/driver/pickup': '/driver/pickup-v2',
    '/address-book': '/address-book-v2',
    '/support': '/support-v2',
    '/settings': '/settings-v2',
    '/analytics': '/analytics-v2',
    '/calendar': '/calendar-v2',
    '/warehouse': '/warehouse-v2',
    '/fleets': '/fleets-v2',
    '/drivers': '/drivers-v2',
    '/notifications': '/notifications-v2',
    '/forgot-password': '/forgot-password-v2',
    '/admin/users': '/admin/users-v2',
    '/admin/organizations': '/admin/organizations-v2',
    '/admin/rate-cards': '/admin/rate-cards-v2',
    '/admin/whatsapp-logs': '/admin/whatsapp-logs-v2',
    '/admin/phenix-audit': '/admin/phenix-audit-v2',
};

const V2_TO_V1_ROUTES = Object.entries(V1_TO_V2_ROUTES).reduce((acc, [v1, v2]) => {
    if (!acc[v2]) acc[v2] = v1;
    return acc;
}, {});

/**
 * Target Logistics Global — Master Top Navigation Bar
 * Replaces the legacy sidebar with a unified, high-speed top cockpit deck.
 * Supports dual-perspective viewports (Target Operations vs Client Organizations)
 * with full Kuwait Arabic (RTL) & English (LTR) responsiveness.
 */
const Header = () => {
    const {
        user,
        logout,
        isAuthenticated,
        isRealAdmin = false,
        isPreviewingRole = false,
        previewRole = null,
        setPreviewRole,
        clearPreviewRole
    } = useAuth() || {};
    const { isDark, toggleTheme } = useThemeMode();
    const { lang, toggleLanguage, t, isRTL } = useLanguage();
    const navigate = useNavigate();
    const location = useLocation();

    const [userMenuOpen, setUserMenuOpen] = useState(false);
    const [opsMenuOpen, setOpsMenuOpen] = useState(false);
    const [mgmtMenuOpen, setMgmtMenuOpen] = useState(false);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [paywallOpen, setPaywallOpen] = useState(false);
    const [financeSummary, setFinanceSummary] = useState(null);
    const [versionNotice, setVersionNotice] = useState(null);

    const headerRef = useRef(null);
    const userMenuRef = useRef(null);
    const opsMenuRef = useRef(null);
    const mgmtMenuRef = useRef(null);

    // Close dropdowns and mobile drawer on outside click or Escape key
    useEffect(() => {
        const handleClickOutside = (event) => {
            if (userMenuRef.current && !userMenuRef.current.contains(event.target)) {
                setUserMenuOpen(false);
            }
            if (opsMenuRef.current && !opsMenuRef.current.contains(event.target)) {
                setOpsMenuOpen(false);
            }
            if (mgmtMenuRef.current && !mgmtMenuRef.current.contains(event.target)) {
                setMgmtMenuOpen(false);
            }
            if (headerRef.current && !headerRef.current.contains(event.target)) {
                setMobileMenuOpen(false);
            }
        };
        const handleKeyDown = (event) => {
            if (event.key === 'Escape') {
                setMobileMenuOpen(false);
                setUserMenuOpen(false);
                setOpsMenuOpen(false);
                setMgmtMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, []);

    // Close mobile menu on route change
    useEffect(() => {
        setMobileMenuOpen(false);
        setUserMenuOpen(false);
        setOpsMenuOpen(false);
        setMgmtMenuOpen(false);
    }, [location.pathname]);

    // Auto-dismiss V1/V2 switch notification
    useEffect(() => {
        if (!versionNotice) return undefined;
        const timer = setTimeout(() => setVersionNotice(null), 3500);
        return () => clearTimeout(timer);
    }, [versionNotice]);

    // Role-based capabilities
    const userRole = user?.role || 'client';
    const isRateSuppressed = isUserRateSuppressed(user);
    const isStaff = ['admin', 'manager', 'accounting', 'staff'].includes(userRole);
    const isAdminOrOwnerOrAcct = ['admin', 'manager', 'accounting'].includes(userRole);
    const isDriver = userRole === 'driver';
    const isCompanyManager = userRole === 'org_manager';
    const canAccessSupport = isStaff || ['org_manager', 'org_agent'].includes(userRole);
    const canViewFinancialNav =
        !isRateSuppressed &&
        (hasCapability(userRole, CAPABILITIES.VIEW_FINANCE) ||
        hasCapability(userRole, CAPABILITIES.VIEW_INVOICES));
    const canCreateShipments = hasCapability(userRole, CAPABILITIES.CREATE_SHIPMENTS);
    const canAccessDashboard = !isDriver;
    const showBalanceBadge = canViewFinancialNav && (Boolean(user?.organizationId) || isAdminOrOwnerOrAcct);
    const isV2Route = location.pathname.includes('-v2') || location.pathname.includes('/v2');

    // Fetch finance balance for accounts
    useEffect(() => {
        if (!isAuthenticated || !user?.organizationId || isRateSuppressed) {
            setFinanceSummary(null);
            return;
        }
        financeService.getBalance()
            .then(res => setFinanceSummary(res.data))
            .catch(() => {});
    }, [isAuthenticated, user?.organizationId, isRateSuppressed]);

    // Resolve V1 <-> V2 target link based on current cockpit mode
    const navTo = (v1Path, search = '') => {
        const base = isV2Route ? (V1_TO_V2_ROUTES[v1Path] || v1Path) : v1Path;
        return `${base}${search}`;
    };

    const getModeToggleTarget = () => {
        const path = location.pathname;
        if (isV2Route) {
            if (path.startsWith('/shipment-v2/')) {
                return `${path.replace('/shipment-v2/', '/shipment/')}${location.search}`;
            }
            if (path.startsWith('/support-v2/')) {
                return `${path.replace('/support-v2/', '/support/')}${location.search}`;
            }
            return `${V2_TO_V1_ROUTES[path] || '/dashboard'}${location.search}`;
        }
        if (path.startsWith('/shipment/') && path !== '/shipment/new') {
            if (path.endsWith('/edit')) {
                const tn = path.replace('/shipment/', '').replace('/edit', '');
                return `/shipment-v2/${tn}/edit${location.search}`;
            }
            return `${path.replace('/shipment/', '/shipment-v2/')}${location.search}`;
        }
        if (path.startsWith('/support/')) {
            return `${path.replace('/support/', '/support-v2/')}${location.search}`;
        }
        return `${V1_TO_V2_ROUTES[path] || '/dashboard-v2'}${location.search}`;
    };

    const handleSwitchUiVersion = () => {
        const nextVersion = isV2Route ? 'v1' : 'v2';
        setStoredUiVersion(nextVersion);
        setVersionNotice(nextVersion);
        setUserMenuOpen(false);
        setMobileMenuOpen(false);
        navigate(getModeToggleTarget());
    };

    const handleSelectPreviewRole = (targetRole) => {
        setPreviewRole?.(targetRole);
        setUserMenuOpen(false);
        setMobileMenuOpen(false);
        navigate(getPreviewLandingPath(targetRole, location.pathname));
    };

    const handleExitRolePreview = () => {
        clearPreviewRole?.();
        setUserMenuOpen(false);
        setMobileMenuOpen(false);
        navigate(getPreviewLandingPath('admin', location.pathname));
    };

    const supportChat = useContext(SupportChatContext);
    const unreadSupportCount = supportChat?.unreadCount || 0;

    // Check if route is active
    const isActive = (path) => {
        if (path === '/dashboard') return location.pathname === '/dashboard' || location.pathname === '/dashboard-v2';
        return location.pathname.startsWith(path);
    };

    return (
        <header ref={headerRef} className="fixed top-0 inset-x-0 z-50 h-16 bg-base-100/90 dark:bg-slate-900/90 backdrop-blur-xl border-b border-base-200 dark:border-slate-800 transition-colors duration-200">
            <div className="max-w-[1800px] mx-auto h-full px-2.5 sm:px-5 lg:px-6 flex items-center justify-between gap-1.5 sm:gap-2">
                
                {/* ── Brand & Navigation Group ──────────────────────── */}
                <div className="flex items-center gap-1.5 sm:gap-2 xl:gap-3 min-w-0">
                    {/* Mobile Hamburger Button */}
                    {isAuthenticated && (
                        <button
                            type="button"
                            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                            className="lg:hidden btn btn-ghost btn-square btn-sm rounded-xl text-base-content shrink-0"
                            aria-label="Toggle navigation menu"
                        >
                            <span className="material-symbols-outlined text-2xl">
                                {mobileMenuOpen ? 'close' : 'menu'}
                            </span>
                        </button>
                    )}

                    {/* Target Logistics Brand Logo */}
                    <Link 
                        to={isAuthenticated ? (isDriver ? (isV2Route ? "/driver/pickup-v2" : "/driver/pickup") : (isV2Route ? "/dashboard-v2" : "/dashboard")) : "/"} 
                        className="flex items-center gap-1.5 group cursor-pointer shrink-0"
                    >
                        <img 
                            src="/images/target-logo.png" 
                            alt="Target Logistics" 
                            className="h-6 sm:h-8 w-auto object-contain dark:hidden group-hover:opacity-90 transition-opacity shrink-0" 
                        />
                        <img 
                            src="/images/target-logo-white.png" 
                            alt="Target Logistics" 
                            className="h-6 sm:h-8 w-auto object-contain hidden dark:block group-hover:opacity-90 transition-opacity shrink-0" 
                        />
                        <span className="hidden 2xl:inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-extrabold tracking-widest uppercase bg-primary/10 text-primary dark:bg-sky-500/15 dark:text-sky-400 whitespace-nowrap shrink-0">
                            {isStaff ? (isRTL ? 'إدارة الشبكة' : 'Ops') : isDriver ? (isRTL ? 'السائق' : 'Driver') : (isRTL ? 'حساب الشركات' : 'Portal')}
                        </span>
                    </Link>

                    {/* Desktop Navigation Links */}
                    {isAuthenticated && (
                        <nav className="hidden lg:flex items-center gap-0.5 xl:gap-1 min-w-0">
                            {/* Dashboard */}
                            {canAccessDashboard && (
                                <Link
                                    to={isV2Route ? "/dashboard-v2" : "/dashboard"}
                                    className={`px-2 py-1.5 rounded-xl text-[11.5px] xl:text-xs font-bold transition-all flex items-center gap-1 whitespace-nowrap shrink-0 ${
                                        isActive('/dashboard')
                                            ? 'bg-primary/10 text-primary dark:bg-sky-500/15 dark:text-sky-400 font-black shadow-xs'
                                            : 'text-base-content/70 hover:text-base-content hover:bg-base-200/60'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[16px]">speed</span>
                                    <span>{t('nav_dashboard', 'Dashboard')}</span>
                                </Link>
                            )}

                            {/* Shipments */}
                            {canAccessDashboard && (
                                <Link
                                    to={isV2Route ? "/shipments-v2" : "/shipments"}
                                    className={`px-2 py-1.5 rounded-xl text-[11.5px] xl:text-xs font-bold transition-all flex items-center gap-1 whitespace-nowrap shrink-0 ${
                                        isActive('/shipments')
                                            ? 'bg-primary/10 text-primary dark:bg-sky-500/15 dark:text-sky-400 font-black shadow-xs'
                                            : 'text-base-content/70 hover:text-base-content hover:bg-base-200/60'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[16px]">local_shipping</span>
                                    <span>{t('nav_shipments', 'Shipments')}</span>
                                </Link>
                            )}

                            {/* Support Center */}
                            {canAccessSupport && (
                                <Link
                                    to={isV2Route ? "/support-v2" : "/support"}
                                    data-testid="header-support-link"
                                    className={`px-2 py-1.5 rounded-xl text-[11.5px] xl:text-xs font-bold transition-all flex items-center gap-1 relative whitespace-nowrap shrink-0 ${
                                        isActive('/support')
                                            ? 'bg-primary/10 text-primary dark:bg-sky-500/15 dark:text-sky-400 font-black shadow-xs'
                                            : 'text-base-content/70 hover:text-base-content hover:bg-base-200/60'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[16px]">support_agent</span>
                                    <span>{isRTL ? 'مركز الدعم' : 'Support'}</span>
                                    {unreadSupportCount > 0 && (
                                        <span
                                            data-testid="header-support-unread-badge"
                                            className="badge badge-primary badge-xs font-mono font-bold px-1.5 min-w-[18px] h-4"
                                        >
                                            {unreadSupportCount > 99 ? '99+' : unreadSupportCount}
                                        </span>
                                    )}
                                </Link>
                            )}

                            {/* Operations Dropdown */}
                            <div className="relative shrink-0" ref={opsMenuRef}>
                                <button
                                    type="button"
                                    onClick={() => { setOpsMenuOpen(!opsMenuOpen); setMgmtMenuOpen(false); }}
                                    className={`px-2 py-1.5 rounded-xl text-[11.5px] xl:text-xs font-bold transition-all flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                                        isActive('/warehouse') || isActive('/driver') || isActive('/address-book') || isActive('/shipment/new')
                                            ? 'bg-primary/10 text-primary dark:bg-sky-500/15 dark:text-sky-400 font-black'
                                            : 'text-base-content/70 hover:text-base-content hover:bg-base-200/60'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[16px]">alt_route</span>
                                    <span>{isRTL ? 'العمليات' : 'Operations'}</span>
                                    <span className="material-symbols-outlined text-xs opacity-60">expand_more</span>
                                </button>

                                {opsMenuOpen && (
                                    <div className="absolute top-full mt-2 start-0 w-56 p-1.5 bg-base-100 border border-base-200 rounded-2xl shadow-xl z-50 animate-in fade-in slide-in-from-top-2 duration-150">
                                        {canCreateShipments && (
                                            <Link
                                                to={isV2Route ? "/shipment/new-v2" : "/shipment/new"}
                                                className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-base text-primary">add_circle</span>
                                                <span>{isRTL ? 'إنشاء شحنة جديدة' : 'New Consignment'}</span>
                                            </Link>
                                        )}

                                        {isStaff && (
                                            <Link
                                                to={navTo('/fleet/dispatch')}
                                                className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-base text-primary">local_shipping</span>
                                                <div>
                                                    <p>{isRTL ? 'برج مراقبة الأسطول' : 'Fleet Control Tower'}</p>
                                                    <p className="text-[10px] text-base-content/50 font-normal">{isRTL ? 'توزيع المناطق ورزم السائقين' : 'Zone Dispatch & PACI Clustering'}</p>
                                                </div>
                                            </Link>
                                        )}

                                        {(isStaff || isDriver) && (
                                            <Link
                                                to={navTo('/driver/runs')}
                                                className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-base text-success">pin_drop</span>
                                                <div>
                                                    <p>{isRTL ? 'كابينة السائق (إثبات التسليم)' : 'Driver Cockpit (POD)'}</p>
                                                    <p className="text-[10px] text-base-content/50 font-normal">{isRTL ? 'تتبع المحطات وتوقيع الزبون' : 'Active Run & Stop Sequencer'}</p>
                                                </div>
                                            </Link>
                                        )}

                                        {!isStaff && !isDriver && (
                                            <button
                                                type="button"
                                                onClick={() => { setOpsMenuOpen(false); setPaywallOpen(true); }}
                                                className="w-full flex items-center justify-between px-3 py-2 text-xs font-bold text-base-content hover:bg-amber-500/10 hover:text-amber-600 rounded-xl transition-colors text-start"
                                            >
                                                <div className="flex items-center gap-2.5">
                                                    <span className="material-symbols-outlined text-base text-amber-500">local_shipping</span>
                                                    <span>{isRTL ? 'إدارة الأسطول المتقدمة' : 'Fleet Management Pro'}</span>
                                                </div>
                                                <span className="badge badge-warning badge-xs font-bold uppercase text-[9px] px-1.5 py-0.5">PRO</span>
                                            </button>
                                        )}

                                        {(userRole === 'admin' || userRole === 'manager' || userRole === 'staff') && (
                                            <Link
                                                to={navTo('/warehouse/scan')}
                                                className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-base text-info">qr_code_scanner</span>
                                                <span>{isRTL ? 'ماسح المستودع' : 'Warehouse Scanner'}</span>
                                            </Link>
                                        )}

                                        {(isStaff || isDriver) && (
                                            <Link
                                                to={navTo('/driver/pickup')}
                                                className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-base text-warning">local_shipping</span>
                                                <span>{isRTL ? 'مسار السائق والاستلام' : 'Driver Pickups'}</span>
                                            </Link>
                                        )}

                                        {!isDriver && (
                                            <Link
                                                to={navTo('/address-book')}
                                                className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-base text-base-content/60">menu_book</span>
                                                <span>{isRTL ? 'دليل العناوين' : 'Address Book'}</span>
                                            </Link>
                                        )}
                                    </div>
                                )}
                            </div>

                            {/* Management Dropdown (Admin, Owner, Accounting, Org Manager) */}
                            {(isAdminOrOwnerOrAcct || isCompanyManager) && (
                                <div className="relative shrink-0" ref={mgmtMenuRef}>
                                    <button
                                        type="button"
                                        onClick={() => { setMgmtMenuOpen(!mgmtMenuOpen); setOpsMenuOpen(false); }}
                                        className={`px-2 py-1.5 rounded-xl text-[11.5px] xl:text-xs font-bold transition-all flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                                            isActive('/admin') || isActive('/api-docs')
                                                ? 'bg-primary/10 text-primary dark:bg-sky-500/15 dark:text-sky-400 font-black'
                                                : 'text-base-content/70 hover:text-base-content hover:bg-base-200/60'
                                        }`}
                                    >
                                        <span className="material-symbols-outlined text-[16px]">admin_panel_settings</span>
                                        <span>{isRTL ? 'الإدارة والشركات' : 'Management'}</span>
                                        <span className="material-symbols-outlined text-xs opacity-60">expand_more</span>
                                    </button>

                                    {mgmtMenuOpen && (
                                        <div className="absolute top-full mt-2 start-0 w-60 p-1.5 bg-base-100 border border-base-200 rounded-2xl shadow-xl z-50 animate-in fade-in slide-in-from-top-2 duration-150">
                                            {isAdminOrOwnerOrAcct && (
                                                <Link
                                                    to={navTo('/admin/organizations')}
                                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                                >
                                                    <span className="material-symbols-outlined text-base text-primary">corporate_fare</span>
                                                    <div>
                                                        <p>{isRTL ? 'المؤسسات وهوامش الربح' : 'Organizations & Markups'}</p>
                                                        <p className="text-[10px] text-base-content/50 font-normal">{isRTL ? 'تسعير النواقل والائتمان' : 'Pricing & Credit Limits'}</p>
                                                    </div>
                                                </Link>
                                            )}

                                            <Link
                                                to={navTo('/admin/users')}
                                                className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-base text-secondary">people</span>
                                                <div>
                                                    <p>{isRTL ? 'المستخدمون والصلاحيات' : 'Users & RBAC'}</p>
                                                    <p className="text-[10px] text-base-content/50 font-normal">{isRTL ? 'إدارة الأعضاء والوصول' : 'Roles & Permissions'}</p>
                                                </div>
                                            </Link>

                                            {isAdminOrOwnerOrAcct && (
                                                <Link
                                                    to={navTo('/admin/rate-cards')}
                                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                                >
                                                    <span className="material-symbols-outlined text-base text-indigo-500">price_check</span>
                                                    <div>
                                                        <p>{isRTL ? 'بطاقات التسعير والنواقل' : 'Carrier Rate Cards'}</p>
                                                        <p className="text-[10px] text-base-content/50 font-normal">{isRTL ? 'مصفوفات الأوزان والمناطق' : 'Zone & Weight Matrices'}</p>
                                                    </div>
                                                </Link>
                                            )}

                                            {isAdminOrOwnerOrAcct && (
                                                <Link
                                                    to={navTo('/admin/whatsapp-logs')}
                                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                                >
                                                    <span className="material-symbols-outlined text-base text-success">chat</span>
                                                    <div>
                                                        <p>{isRTL ? 'سجلات وإشعارات واتساب' : 'WhatsApp Delivery Logs'}</p>
                                                        <p className="text-[10px] text-base-content/50 font-normal">{isRTL ? 'تتبع رسائل العملاء' : 'Meta Cloud API Telemetry'}</p>
                                                    </div>
                                                </Link>
                                            )}

                                            {isAdminOrOwnerOrAcct && (
                                                <Link
                                                    to={navTo('/admin/phenix-audit')}
                                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                                >
                                                    <span className="material-symbols-outlined text-base text-warning">fact_check</span>
                                                    <div>
                                                        <p>{isRTL ? 'تدقيق شحنات فينيكس' : 'Phenix Consignment Audit'}</p>
                                                        <p className="text-[10px] text-base-content/50 font-normal">{isRTL ? 'فحص اكتمال بيانات ERP' : 'ERP Data Completeness & Health'}</p>
                                                    </div>
                                                </Link>
                                            )}

                                            <div className="my-1 border-t border-base-200" />

                                            <Link
                                                to="/api-docs"
                                                className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-primary/10 hover:text-primary rounded-xl transition-colors"
                                            >
                                                <span className="material-symbols-outlined text-base text-base-content/60">code</span>
                                                <span>{isRTL ? 'دليل الربط والمطورين (API)' : 'API Documentation'}</span>
                                            </Link>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Financials (Strictly gated to roles with VIEW_FINANCE or VIEW_INVOICES; hidden from staff & driver) */}
                            {canViewFinancialNav && (
                                <Link
                                    to={isV2Route ? "/finance-v2" : "/finance"}
                                    className={`px-2 py-1.5 rounded-xl text-[11.5px] xl:text-xs font-bold transition-all flex items-center gap-1 whitespace-nowrap shrink-0 ${
                                        isActive('/finance')
                                            ? 'bg-primary/10 text-primary dark:bg-sky-500/15 dark:text-sky-400 font-black shadow-xs'
                                            : 'text-base-content/70 hover:text-base-content hover:bg-base-200/60'
                                    }`}
                                >
                                    <span className="material-symbols-outlined text-[16px]">account_balance_wallet</span>
                                    <span>{t('nav_financials', 'Financials')}</span>
                                </Link>
                            )}
                        </nav>
                    )}
                </div>

                {/* ── Right Actions & Profile Hub ───────────────────── */}
                <div className="flex items-center gap-1 sm:gap-2 shrink-0">
                    {/* Quick "+ New Shipment" CTA Button */}
                    {isAuthenticated && canCreateShipments && (
                        <Link
                            to={isV2Route ? "/shipment/new-v2" : "/shipment/new"}
                            className="hidden sm:inline-flex btn btn-primary btn-sm rounded-xl font-bold gap-1 shadow-sm text-xs whitespace-nowrap shrink-0"
                        >
                            <span className="material-symbols-outlined text-base">add</span>
                            <span>{isRTL ? 'شحنة جديدة' : 'New Shipment'}</span>
                        </Link>
                    )}

                    {/* Financial Balance Badge (Actual cash balance only — never fallback to creditLimit) */}
                    {isAuthenticated && showBalanceBadge && (
                        <Link
                            to={isV2Route ? "/finance-v2" : "/finance"}
                            className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-primary/5 hover:bg-primary/10 border border-primary/15 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                            title={isRTL ? 'الرصيد المتاح' : 'Available Balance'}
                        >
                            <span className="material-symbols-outlined text-primary text-base shrink-0">payments</span>
                            <span className="text-xs font-extrabold text-primary font-mono tabular-nums whitespace-nowrap">
                                {parseFloat(financeSummary?.balance ?? user?.organization?.balance ?? 0).toFixed(3)} {isRTL ? 'د.ك' : 'KWD'}
                            </span>
                        </Link>
                    )}

                    {/* V1 / V2 Version Indicator & 1-Click Switch Pill */}
                    {isAuthenticated && (
                        <button
                            type="button"
                            onClick={handleSwitchUiVersion}
                            data-testid="header-ui-version-pill"
                            title={
                                isV2Route
                                    ? (isRTL ? 'أنت الآن على واجهة V2 — انقر للتبديل إلى V1 القياسية' : 'On V2 Cockpit — Click to switch to V1 Standard')
                                    : (isRTL ? 'أنت الآن على واجهة V1 — انقر للتبديل إلى مقصورة V2' : 'On V1 Standard — Click to switch to V2 Cockpit')
                            }
                            className={`inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-1 rounded-xl text-[11px] font-extrabold border transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                                isV2Route
                                    ? 'bg-primary/10 text-primary border-primary/25 hover:bg-primary/15 dark:bg-sky-500/15 dark:text-sky-400 dark:border-sky-500/30'
                                    : 'bg-amber-500/10 text-amber-700 border-amber-500/30 hover:bg-amber-500/20 dark:text-amber-300'
                            }`}
                        >
                            <span
                                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                    isV2Route ? 'bg-primary dark:bg-sky-400' : 'bg-amber-500'
                                }`}
                            />
                            <span>{isV2Route ? 'V2' : 'V1'}</span>
                            <span className="hidden xl:inline text-[10px] font-semibold opacity-75">
                                {isV2Route
                                    ? (isRTL ? '· تبديل إلى V1' : '· Switch to V1')
                                    : (isRTL ? '· تبديل إلى V2' : '· Switch to V2')}
                            </span>
                            <span className="material-symbols-outlined text-[14px] opacity-75 hidden sm:inline xl:hidden">
                                swap_horiz
                            </span>
                        </button>
                    )}

                    {/* Language Switcher */}
                    <button
                        type="button"
                        onClick={toggleLanguage}
                        className="btn btn-ghost btn-sm px-2 sm:px-2.5 rounded-xl font-extrabold text-xs flex items-center gap-1 border border-base-300/80 hover:bg-base-200 transition-colors whitespace-nowrap shrink-0"
                        title={lang === 'en' ? "التحويل للغة العربية" : "Switch to English"}
                    >
                        <span className="material-symbols-outlined text-sm text-primary hidden sm:inline">translate</span>
                        <span className="font-semibold">
                            <span className="hidden sm:inline">{lang === 'en' ? '🇰🇼 ' : '🇬🇧 '}</span>
                            {lang === 'en' ? 'عربي' : 'EN'}
                        </span>
                    </button>

                    {/* Dark/Light Theme Toggle */}
                    <button
                        type="button"
                        onClick={toggleTheme}
                        className="btn btn-ghost btn-square btn-sm rounded-xl text-base-content/70 hover:text-base-content border border-base-300/80 hover:bg-base-200 transition-colors shrink-0"
                        title={isDark ? "Light Mode" : "Dark Mode"}
                    >
                        <span className="material-symbols-outlined text-lg">
                            {isDark ? 'light_mode' : 'dark_mode'}
                        </span>
                    </button>

                    {/* User Profile Menu */}
                    {isAuthenticated ? (
                        <div className="relative shrink-0" ref={userMenuRef}>
                            <button
                                type="button"
                                data-testid="header-profile-menu-btn"
                                aria-expanded={userMenuOpen}
                                onClick={() => setUserMenuOpen(!userMenuOpen)}
                                className="flex items-center gap-1 p-1 rounded-xl hover:bg-base-200/80 transition-colors cursor-pointer border border-transparent hover:border-base-300 shrink-0"
                            >
                                <div className={`w-8 h-8 rounded-xl bg-gradient-to-br from-primary to-blue-700 flex items-center justify-center text-white text-xs font-black shadow-sm overflow-hidden shrink-0 ${isRealAdmin && isPreviewingRole ? 'ring-2 ring-amber-500/80' : ''}`}>
                                    {user?.avatar ? (
                                        <img src={user.avatar} alt="User" className="w-full h-full object-cover" />
                                    ) : (
                                        <span>{user?.name?.[0]?.toUpperCase() || 'U'}</span>
                                    )}
                                </div>
                                <span className="hidden sm:inline-block material-symbols-outlined text-base-content/60 text-sm shrink-0">
                                    expand_more
                                </span>
                            </button>

                            {/* User Profile Dropdown */}
                            {userMenuOpen && (
                                <div className="absolute top-full mt-2 end-0 w-64 sm:w-72 max-h-[calc(100dvh-5rem)] overflow-y-auto p-2 bg-base-100 border border-base-200 rounded-2xl shadow-2xl z-50 animate-in fade-in slide-in-from-top-2 duration-150">
                                    <div className="px-3 py-2.5 mb-1 bg-base-200/50 rounded-xl">
                                        <p className="text-xs font-black text-base-content truncate">{user?.name}</p>
                                        <p className="text-[11px] text-base-content/60 truncate">{user?.email}</p>
                                        <div className="mt-1.5 flex items-center gap-1.5">
                                            <span
                                                data-testid="profile-role-badge"
                                                className={`badge badge-xs font-bold uppercase text-[9px] px-2 py-1 ${
                                                    isRealAdmin && isPreviewingRole
                                                        ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200 border-amber-400/60'
                                                        : 'badge-primary'
                                                }`}
                                            >
                                                {isRealAdmin && isPreviewingRole
                                                    ? getPreviewRoleLabel(user?.role, isRTL)
                                                    : getRoleLabel(user?.role)}
                                            </span>
                                            {user?.organization?.name && (
                                                <span className="text-[10px] text-base-content/60 font-semibold truncate">
                                                    • {user.organization.name}
                                                </span>
                                            )}
                                        </div>
                                        {isRealAdmin && isPreviewingRole && (
                                            <p
                                                data-testid="profile-role-preview-subtitle"
                                                className="mt-1 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                                            >
                                                {isRTL ? 'معاينة · الحقيقي: المشرف العام' : 'Previewing · Real: Superadmin'}
                                            </p>
                                        )}
                                    </div>

                                    <Link
                                        to={getModeToggleTarget()}
                                        onClick={() => {
                                            const nextVersion = isV2Route ? 'v1' : 'v2';
                                            setStoredUiVersion(nextVersion);
                                            setVersionNotice(nextVersion);
                                            setUserMenuOpen(false);
                                        }}
                                        className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-primary hover:bg-primary/10 rounded-xl transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-base">
                                            {isV2Route ? 'swap_horiz' : 'rocket_launch'}
                                        </span>
                                        <span>
                                            {isV2Route
                                                ? (isRTL ? 'التبديل إلى واجهة V1 القياسية' : 'Switch to V1 Standard')
                                                : (isRTL ? 'التبديل إلى مقصورة V2 المحدثة' : 'Switch to V2 Cockpit')}
                                        </span>
                                    </Link>

                                    <Link
                                        to={navTo('/settings')}
                                        onClick={() => setUserMenuOpen(false)}
                                        className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-base-200 rounded-xl transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-base text-base-content/60">settings</span>
                                        <span>{isRTL ? 'إعدادات الحساب' : 'Account Settings'}</span>
                                    </Link>

                                    <Link
                                        to={navTo('/settings', '?tab=security')}
                                        onClick={() => setUserMenuOpen(false)}
                                        className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-base-200 rounded-xl transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-base text-warning">lock_reset</span>
                                        <span>{isRTL ? 'تغيير كلمة المرور' : 'Change Password'}</span>
                                    </Link>

                                    <Link
                                        to="/track"
                                        onClick={() => setUserMenuOpen(false)}
                                        className="flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-base-content hover:bg-base-200 rounded-xl transition-colors"
                                    >
                                        <span className="material-symbols-outlined text-base text-base-content/60">travel_explore</span>
                                        <span>{isRTL ? 'بوابة التتبع العامة' : 'Public Tracking Portal'}</span>
                                    </Link>

                                    {isRealAdmin && (
                                        <div
                                            data-testid="profile-role-preview-section"
                                            className="my-1.5 pt-1.5 border-t border-base-200 dark:border-slate-800"
                                        >
                                            <p className="px-3 py-1 text-[10px] font-black uppercase tracking-wider text-base-content/50 flex items-center gap-1.5 text-start">
                                                <span className="material-symbols-outlined text-xs text-amber-600 dark:text-amber-400" aria-hidden="true">
                                                    visibility
                                                </span>
                                                <span>{isRTL ? 'معاينة كدور' : 'View As Role'}</span>
                                            </p>
                                            <div className="mt-0.5 space-y-0.5">
                                                {PREVIEW_ROLE_OPTIONS.map((option) => {
                                                    const isSelected = isPreviewingRole && previewRole === option.role;
                                                    return (
                                                        <button
                                                            key={option.role}
                                                            type="button"
                                                            data-testid={`profile-role-preview-option-${option.role}`}
                                                            onClick={() => handleSelectPreviewRole(option.role)}
                                                            className={`w-full flex items-center justify-between gap-2 px-3 py-1.5 text-xs font-bold rounded-xl transition-colors text-start cursor-pointer ${
                                                                isSelected
                                                                    ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                                                                    : 'text-base-content hover:bg-base-200/80 dark:hover:bg-slate-800'
                                                            }`}
                                                        >
                                                            <span className="flex items-center gap-2 min-w-0">
                                                                <span className="material-symbols-outlined text-sm text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true">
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
                                                })}
                                            </div>
                                            {isPreviewingRole && (
                                                <button
                                                    type="button"
                                                    data-testid="profile-role-preview-exit-btn"
                                                    onClick={handleExitRolePreview}
                                                    className="mt-1.5 flex items-center justify-center gap-1.5 w-full px-3 py-1.5 text-xs font-extrabold rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-200 transition-colors cursor-pointer"
                                                >
                                                    <span className="material-symbols-outlined text-sm" aria-hidden="true">close</span>
                                                    <span>{isRTL ? 'العودة للمشرف' : 'Exit to Admin'}</span>
                                                </button>
                                            )}
                                        </div>
                                    )}

                                    <div className="my-1 border-t border-base-200" />

                                    <button
                                        type="button"
                                        onClick={() => { setUserMenuOpen(false); logout(); }}
                                        className="flex items-center gap-2.5 w-full px-3 py-2 text-xs font-bold text-error hover:bg-error/10 rounded-xl transition-colors text-start"
                                    >
                                        <span className="material-symbols-outlined text-base">logout</span>
                                        <span>{isRTL ? 'تسجيل الخروج' : 'Sign Out'}</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    ) : (
                        <Link
                            to="/login"
                            className="btn btn-primary btn-sm rounded-xl font-bold text-xs"
                        >
                            {isRTL ? 'تسجيل الدخول' : 'Sign In'}
                        </Link>
                    )}
                </div>
            </div>

            {/* ── Mobile Navigation Drawer Menu ──────────────────── */}
            {mobileMenuOpen && (
                <>
                    <div
                        className="fixed inset-0 top-16 z-40 bg-slate-950/35 backdrop-blur-[1px] lg:hidden"
                        onClick={() => setMobileMenuOpen(false)}
                        aria-hidden="true"
                    />
                    <div className="relative z-50 lg:hidden bg-base-100 border-b border-base-200 px-4 py-4 space-y-3 shadow-xl max-h-[80vh] overflow-y-auto">
                    <div className="grid grid-cols-2 gap-2">
                        {canAccessDashboard && (
                            <Link
                                to={isV2Route ? "/dashboard-v2" : "/dashboard"}
                                className={`p-3 rounded-xl flex items-center gap-2 text-xs font-bold border ${
                                    isActive('/dashboard') ? 'bg-primary/10 border-primary text-primary' : 'bg-base-200/50 border-base-200 text-base-content'
                                }`}
                            >
                                <span className="material-symbols-outlined text-lg">speed</span>
                                <span>{t('nav_dashboard', 'Dashboard')}</span>
                            </Link>
                        )}

                        {canAccessDashboard && (
                            <Link
                                to={isV2Route ? "/shipments-v2" : "/shipments"}
                                className={`p-3 rounded-xl flex items-center gap-2 text-xs font-bold border ${
                                    isActive('/shipments') ? 'bg-primary/10 border-primary text-primary' : 'bg-base-200/50 border-base-200 text-base-content'
                                }`}
                            >
                                <span className="material-symbols-outlined text-lg">local_shipping</span>
                                <span>{t('nav_shipments', 'Shipments')}</span>
                            </Link>
                        )}

                        {canCreateShipments && (
                            <Link
                                to={isV2Route ? "/shipment/new-v2" : "/shipment/new"}
                                className="p-3 rounded-xl flex items-center gap-2 text-xs font-bold bg-primary text-primary-content"
                            >
                                <span className="material-symbols-outlined text-lg">add_circle</span>
                                <span>{isRTL ? 'شحنة جديدة' : 'New Shipment'}</span>
                            </Link>
                        )}

                        {canViewFinancialNav && (
                            <Link
                                to={isV2Route ? "/finance-v2" : "/finance"}
                                className={`p-3 rounded-xl flex items-center gap-2 text-xs font-bold border ${
                                    isActive('/finance') ? 'bg-primary/10 border-primary text-primary' : 'bg-base-200/50 border-base-200 text-base-content'
                                }`}
                            >
                                <span className="material-symbols-outlined text-lg">account_balance_wallet</span>
                                <span>{t('nav_financials', 'Financials')}</span>
                            </Link>
                        )}

                        {canAccessSupport && (
                            <Link
                                to={navTo('/support')}
                                data-testid="mobile-support-link"
                                className={`p-3 rounded-xl flex items-center justify-between text-xs font-bold border ${
                                    isActive('/support') ? 'bg-primary/10 border-primary text-primary' : 'bg-base-200/50 border-base-200 text-base-content'
                                }`}
                            >
                                <div className="flex items-center gap-2">
                                    <span className="material-symbols-outlined text-lg">support_agent</span>
                                    <span>{isRTL ? 'مركز الدعم' : 'Support'}</span>
                                </div>
                                {unreadSupportCount > 0 && (
                                    <span className="badge badge-primary badge-xs font-mono font-bold" data-testid="mobile-support-unread-badge">
                                        {unreadSupportCount > 99 ? '99+' : unreadSupportCount}
                                    </span>
                                )}
                            </Link>
                        )}
                    </div>

                    {/* Operations Hub */}
                    <div className="pt-2 border-t border-base-200">
                        <p className="text-[10px] font-black uppercase tracking-wider text-base-content/50 mb-2">
                            {isRTL ? 'العمليات والميدان' : 'Field Operations'}
                        </p>
                        <div className="space-y-1">
                            {isStaff && (
                                <Link
                                    to={navTo('/fleet/dispatch')}
                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                >
                                    <span className="material-symbols-outlined text-base text-primary">local_shipping</span>
                                    <span>{isRTL ? 'برج مراقبة الأسطول' : 'Fleet Control Tower'}</span>
                                </Link>
                            )}
                            {(isStaff || isDriver) && (
                                <Link
                                    to={navTo('/driver/runs')}
                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                >
                                    <span className="material-symbols-outlined text-base text-success">pin_drop</span>
                                    <span>{isRTL ? 'كابينة السائق (POD)' : 'Driver Cockpit (POD)'}</span>
                                </Link>
                            )}
                            {!isStaff && !isDriver && (
                                <button
                                    type="button"
                                    onClick={() => { setMobileMenuOpen(false); setPaywallOpen(true); }}
                                    className="w-full flex items-center justify-between px-3 py-2 text-xs font-semibold rounded-lg hover:bg-amber-500/10 text-amber-600 text-start"
                                >
                                    <div className="flex items-center gap-2.5">
                                        <span className="material-symbols-outlined text-base text-amber-500">local_shipping</span>
                                        <span>{isRTL ? 'إدارة الأسطول المتقدمة' : 'Fleet Management Pro'}</span>
                                    </div>
                                    <span className="badge badge-warning badge-xs font-bold uppercase text-[9px]">PRO</span>
                                </button>
                            )}
                            {isStaff && (
                                <Link
                                    to={navTo('/warehouse/scan')}
                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                >
                                    <span className="material-symbols-outlined text-base text-info">qr_code_scanner</span>
                                    <span>{isRTL ? 'ماسح المستودع' : 'Warehouse Scanner'}</span>
                                </Link>
                            )}
                            {(isStaff || isDriver) && (
                                <Link
                                    to={navTo('/driver/pickup')}
                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                >
                                    <span className="material-symbols-outlined text-base text-warning">local_shipping</span>
                                    <span>{isRTL ? 'مسار السائق والاستلام' : 'Driver Pickups'}</span>
                                </Link>
                            )}
                            {!isDriver && (
                                <Link
                                    to={navTo('/address-book')}
                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                >
                                    <span className="material-symbols-outlined text-base text-base-content/60">menu_book</span>
                                    <span>{isRTL ? 'دليل العناوين' : 'Address Book'}</span>
                                </Link>
                            )}
                        </div>
                    </div>

                    {/* Management Section */}
                    {(isAdminOrOwnerOrAcct || isCompanyManager) && (
                        <div className="pt-2 border-t border-base-200">
                            <p className="text-[10px] font-black uppercase tracking-wider text-base-content/50 mb-2">
                                {isRTL ? 'الإدارة والحسابات' : 'Management & Governance'}
                            </p>
                            <div className="space-y-1">
                                {isAdminOrOwnerOrAcct && (
                                    <Link
                                        to={navTo('/admin/organizations')}
                                        className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                    >
                                        <span className="material-symbols-outlined text-base text-primary">corporate_fare</span>
                                        <span>{isRTL ? 'المؤسسات وهوامش الربح' : 'Organizations & Markups'}</span>
                                    </Link>
                                )}
                                <Link
                                    to={navTo('/admin/users')}
                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                >
                                    <span className="material-symbols-outlined text-base text-secondary">people</span>
                                    <span>{isRTL ? 'المستخدمون والصلاحيات' : 'Users & RBAC'}</span>
                                </Link>
                                {isAdminOrOwnerOrAcct && (
                                    <Link
                                        to={navTo('/admin/rate-cards')}
                                        className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                    >
                                        <span className="material-symbols-outlined text-base text-indigo-500">price_check</span>
                                        <span>{isRTL ? 'بطاقات التسعير والنواقل' : 'Carrier Rate Cards'}</span>
                                    </Link>
                                )}
                                {isAdminOrOwnerOrAcct && (
                                    <Link
                                        to={navTo('/admin/whatsapp-logs')}
                                        className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                    >
                                        <span className="material-symbols-outlined text-base text-success">chat</span>
                                        <span>{isRTL ? 'سجلات واتساب' : 'WhatsApp Delivery Logs'}</span>
                                    </Link>
                                )}
                                {isAdminOrOwnerOrAcct && (
                                    <Link
                                        to={navTo('/admin/phenix-audit')}
                                        className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                    >
                                        <span className="material-symbols-outlined text-base text-warning">fact_check</span>
                                        <span>{isRTL ? 'تدقيق شحنات فينيكس' : 'Phenix Consignment Audit'}</span>
                                    </Link>
                                )}
                                <Link
                                    to="/api-docs"
                                    className="flex items-center gap-2.5 px-3 py-2 text-xs font-semibold rounded-lg hover:bg-base-200 text-base-content"
                                >
                                    <span className="material-symbols-outlined text-base text-base-content/60">code</span>
                                    <span>{isRTL ? 'دليل الربط والمطورين (API)' : 'API Documentation'}</span>
                                </Link>
                            </div>
                        </div>
                    )}
                </div>
                </>
            )}

            {/* Paywall Upsell Modal */}
            <PaywallModal isOpen={paywallOpen} onClose={() => setPaywallOpen(false)} />

            {/* Non-intrusive V1/V2 Switch Notification */}
            {versionNotice && (
                <div
                    role="status"
                    data-testid="header-ui-version-notice"
                    className={`fixed ${isRealAdmin && isPreviewingRole ? 'top-[7rem]' : 'top-[4.25rem]'} end-4 z-50 flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-base-100/95 dark:bg-slate-900/95 backdrop-blur-md border border-base-300 dark:border-slate-700 shadow-lg text-xs font-bold text-base-content`}
                >
                    <span className={`w-2 h-2 rounded-full shrink-0 ${versionNotice === 'v2' ? 'bg-primary' : 'bg-amber-500'}`} />
                    <span>
                        {versionNotice === 'v2'
                            ? (isRTL ? 'تم التبديل إلى مقصورة V2' : 'Switched to V2 Cockpit')
                            : (isRTL ? 'تم التبديل إلى واجهة V1 القياسية' : 'Switched to V1 Standard')}
                    </span>
                    <button
                        type="button"
                        onClick={() => setVersionNotice(null)}
                        aria-label={isRTL ? 'إغلاق الإشعار' : 'Dismiss notification'}
                        className="btn btn-ghost btn-xs btn-circle text-base-content/50 hover:text-base-content"
                    >
                        <span className="material-symbols-outlined text-sm">close</span>
                    </button>
                </div>
            )}
        </header>
    );
};

export default Header;
