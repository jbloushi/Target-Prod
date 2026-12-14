import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Header from '../Header';
import RolePreviewBanner from '../RolePreviewBanner';
import Layout from '../../../components/layout/Layout';
import AppRoutes from '../../../routes';
import { useAuth } from '../../../context/AuthContext';
import { useLanguage } from '../../../context/LanguageContext';
import { useThemeMode } from '../../../context/ThemeContext';
import SupportChatContext from '../../../context/SupportChatContext';
import { PREVIEW_ROLE_OPTIONS } from '../../../utils/rolePreview';

vi.mock('../../../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../../../context/LanguageContext', () => ({
  useLanguage: vi.fn(),
}));

vi.mock('../../../context/ThemeContext', () => ({
  useThemeMode: vi.fn(),
}));

vi.mock('../../../services/api', () => ({
  financeService: {
    getBalance: vi.fn().mockResolvedValue({ data: { balance: 0 } }),
  },
}));

vi.mock('../../../pages/v2/DriverPickupV2Page', () => ({
  default: () => <div data-testid="mock-driver-pickup-v2">Driver Pickup V2</div>,
}));

const createAuthState = (overrides = {}) => ({
  user: {
    id: 'u-admin',
    name: 'Admin User',
    email: 'admin@target.kw',
    role: 'admin',
  },
  realUser: {
    id: 'u-admin',
    name: 'Admin User',
    email: 'admin@target.kw',
    role: 'admin',
  },
  isAuthenticated: true,
  loading: false,
  isRealAdmin: true,
  isPreviewingRole: false,
  previewRole: null,
  setPreviewRole: vi.fn().mockReturnValue(true),
  clearPreviewRole: vi.fn(),
  logout: vi.fn(),
  ...overrides,
});

const renderHeader = (initialEntry = '/dashboard-v2', authOverrides = {}) => {
  const authValue = createAuthState(authOverrides);
  useAuth.mockReturnValue(authValue);

  const utils = render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <SupportChatContext.Provider value={{ unreadCount: 0 }}>
        <Header />
        <RolePreviewBanner variant="layout" />
        <Routes>
          <Route path="/dashboard" element={<div data-testid="route-dashboard-v1">Dashboard V1</div>} />
          <Route path="/dashboard-v2" element={<div data-testid="route-dashboard-v2">Dashboard V2</div>} />
          <Route path="/admin/users-v2" element={<div data-testid="route-admin-users-v2">Admin Users V2</div>} />
          <Route path="/driver/pickup" element={<div data-testid="route-driver-pickup-v1">Driver Pickup V1</div>} />
          <Route path="/driver/pickup-v2" element={<div data-testid="route-driver-pickup-v2">Driver Pickup V2</div>} />
        </Routes>
      </SupportChatContext.Provider>
    </MemoryRouter>
  );

  return { ...utils, authValue };
};

describe('Admin "View As Role" UI Switcher & Banner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    useLanguage.mockReturnValue({
      lang: 'en',
      isRTL: false,
      t: (key, fallback) => fallback || key,
      toggleLanguage: vi.fn(),
    });
    useThemeMode.mockReturnValue({
      isDark: false,
      toggleTheme: vi.fn(),
    });
  });

  it('hides View As Role controls and banner for non-admin users', () => {
    renderHeader('/dashboard-v2', {
      user: { id: 'u-staff', name: 'Ops Staff', email: 'ops@target.kw', role: 'staff' },
      realUser: { id: 'u-staff', name: 'Ops Staff', email: 'ops@target.kw', role: 'staff' },
      isRealAdmin: false,
      isPreviewingRole: false,
      previewRole: null,
    });

    expect(screen.queryByTestId('role-preview-banner')).toBeNull();

    fireEvent.click(screen.getByTestId('header-profile-menu-btn'));
    expect(screen.queryByTestId('profile-role-preview-section')).toBeNull();
    expect(screen.queryByTestId('profile-role-preview-option-driver')).toBeNull();
  });

  it('renders zero banner when admin is idle and lists all 7 preview roles in Profile dropdown', () => {
    renderHeader('/dashboard-v2');

    expect(screen.queryByTestId('role-preview-banner')).toBeNull();
    expect(screen.queryByTestId('role-preview-switch-btn')).toBeNull();

    fireEvent.click(screen.getByTestId('header-profile-menu-btn'));
    const section = screen.getByTestId('profile-role-preview-section');
    expect(section).toBeInTheDocument();
    expect(section).toHaveTextContent('View As Role');

    for (const option of PREVIEW_ROLE_OPTIONS) {
      expect(screen.getByTestId(`profile-role-preview-option-${option.role}`)).toHaveTextContent(
        option.labelEn
      );
    }
    expect(screen.queryByTestId('profile-role-preview-exit-btn')).toBeNull();
  });

  it('switches to driver on /dashboard-v2 and navigates to /driver/pickup-v2', () => {
    const { authValue } = renderHeader('/dashboard-v2');

    fireEvent.click(screen.getByTestId('header-profile-menu-btn'));
    fireEvent.click(screen.getByTestId('profile-role-preview-option-driver'));

    expect(authValue.setPreviewRole).toHaveBeenCalledWith('driver');
    expect(screen.getByTestId('route-driver-pickup-v2')).toBeInTheDocument();
    expect(screen.queryByTestId('profile-role-preview-section')).toBeNull();
  });

  it('switches to driver on V1 /dashboard and navigates to /driver/pickup', () => {
    const { authValue } = renderHeader('/dashboard');

    fireEvent.click(screen.getByTestId('header-profile-menu-btn'));
    fireEvent.click(screen.getByTestId('profile-role-preview-option-driver'));

    expect(authValue.setPreviewRole).toHaveBeenCalledWith('driver');
    expect(screen.getByTestId('route-driver-pickup-v1')).toBeInTheDocument();
  });

  it('switches to client from /admin/users-v2 and navigates to /dashboard-v2', () => {
    const { authValue } = renderHeader('/admin/users-v2');

    fireEvent.click(screen.getByTestId('header-profile-menu-btn'));
    fireEvent.click(screen.getByTestId('profile-role-preview-option-client'));

    expect(authValue.setPreviewRole).toHaveBeenCalledWith('client');
    expect(screen.getByTestId('route-dashboard-v2')).toBeInTheDocument();
  });

  it('renders active amber profile badge, subtitle, and offset V1/V2 toast while previewing', () => {
    renderHeader('/dashboard-v2', {
      user: { id: 'u-admin', name: 'Admin User', email: 'admin@target.kw', role: 'accounting' },
      isRealAdmin: true,
      isPreviewingRole: true,
      previewRole: 'accounting',
    });

    fireEvent.click(screen.getByTestId('header-profile-menu-btn'));
    expect(screen.getByTestId('profile-role-badge')).toHaveTextContent('Target Accounting');
    expect(screen.getByTestId('profile-role-preview-subtitle')).toHaveTextContent(
      'Previewing · Real: Superadmin'
    );
    expect(screen.getByTestId('profile-role-preview-exit-btn')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('header-ui-version-pill'));
    const toast = screen.getByTestId('header-ui-version-notice');
    expect(toast.className).toContain('top-[7rem]');
  });

  it('renders RolePreviewBanner only when isRealAdmin && isPreviewingRole, switches via popover, dismisses on Escape/outside-click, and exits to admin', () => {
    const setPreviewRole = vi.fn().mockReturnValue(true);
    const clearPreviewRole = vi.fn();

    useAuth.mockReturnValue(
      createAuthState({
        user: { id: 'u-admin', name: 'Admin User', email: 'admin@target.kw', role: 'staff' },
        isRealAdmin: true,
        isPreviewingRole: false,
        previewRole: 'staff',
      })
    );

    const { rerender } = render(
      <MemoryRouter initialEntries={['/dashboard-v2']}>
        <RolePreviewBanner variant="layout" />
        <Routes>
          <Route path="/dashboard-v2" element={<div data-testid="banner-dashboard-v2">V2</div>} />
          <Route path="/driver/pickup-v2" element={<div data-testid="banner-driver-v2">Driver V2</div>} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.queryByTestId('role-preview-banner')).toBeNull();

    useAuth.mockReturnValue(
      createAuthState({
        user: { id: 'u-admin', name: 'Admin User', email: 'admin@target.kw', role: 'staff' },
        isRealAdmin: true,
        isPreviewingRole: true,
        previewRole: 'staff',
        setPreviewRole,
        clearPreviewRole,
      })
    );

    rerender(
      <MemoryRouter initialEntries={['/dashboard-v2']}>
        <RolePreviewBanner variant="layout" />
        <Routes>
          <Route path="/dashboard-v2" element={<div data-testid="banner-dashboard-v2">V2</div>} />
          <Route path="/driver/pickup-v2" element={<div data-testid="banner-driver-v2">Driver V2</div>} />
        </Routes>
      </MemoryRouter>
    );

    const banner = screen.getByTestId('role-preview-banner');
    expect(banner).toHaveTextContent('Viewing as:');
    expect(screen.getByTestId('role-preview-active-label')).toHaveTextContent('Target Ops Staff');
    expect(banner.className).toContain('mt-16');

    // Open Switch popover and dismiss via Escape
    fireEvent.click(screen.getByTestId('role-preview-switch-btn'));
    expect(screen.getByTestId('role-preview-switch-popover')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('role-preview-switch-popover')).toBeNull();

    // Re-open Switch popover and dismiss via outside click
    fireEvent.click(screen.getByTestId('role-preview-switch-btn'));
    expect(screen.getByTestId('role-preview-switch-popover')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('role-preview-switch-popover')).toBeNull();

    // Open Switch popover and switch to driver
    fireEvent.click(screen.getByTestId('role-preview-switch-btn'));
    fireEvent.click(screen.getByTestId('role-preview-banner-option-driver'));
    expect(setPreviewRole).toHaveBeenCalledWith('driver');
    expect(screen.getByTestId('banner-driver-v2')).toBeInTheDocument();

    // Exit to Admin from driver route -> /dashboard-v2
    fireEvent.click(screen.getByTestId('role-preview-exit-btn'));
    expect(clearPreviewRole).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('banner-dashboard-v2')).toBeInTheDocument();
  });

  it('renders Arabic RTL copy in RolePreviewBanner and Header profile dropdown', () => {
    useLanguage.mockReturnValue({
      lang: 'ar',
      isRTL: true,
      t: (key, fallback) => fallback || key,
      toggleLanguage: vi.fn(),
    });

    renderHeader('/dashboard-v2', {
      user: { id: 'u-admin', name: 'Admin User', email: 'admin@target.kw', role: 'driver' },
      isRealAdmin: true,
      isPreviewingRole: true,
      previewRole: 'driver',
    });

    const banner = screen.getByTestId('role-preview-banner');
    expect(banner).toHaveTextContent('معاينة بصلاحيات:');
    expect(screen.getByTestId('role-preview-active-label')).toHaveTextContent('مندوب التوصيل');
    expect(screen.getByTestId('role-preview-switch-btn')).toHaveTextContent('تبديل');
    expect(screen.getByTestId('role-preview-exit-btn')).toHaveTextContent('العودة للمشرف');

    fireEvent.click(screen.getByTestId('header-profile-menu-btn'));
    expect(screen.getByTestId('profile-role-preview-subtitle')).toHaveTextContent(
      'معاينة · الحقيقي: المشرف العام'
    );
    expect(screen.getByTestId('profile-role-preview-section')).toHaveTextContent('معاينة كدور');
    expect(screen.getByTestId('profile-role-preview-exit-btn')).toHaveTextContent('العودة للمشرف');
  });

  it('maintains h-dvh overflow-hidden on /support-v2 and switches main from pt-16 to pt-0 while previewing', () => {
    useAuth.mockReturnValue(
      createAuthState({
        isRealAdmin: true,
        isPreviewingRole: false,
        previewRole: null,
      })
    );

    const { container, rerender } = render(
      <MemoryRouter initialEntries={['/support-v2']}>
        <SupportChatContext.Provider value={{ unreadCount: 0 }}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/support-v2" element={<div data-testid="support-v2-body">Support V2</div>} />
            </Route>
          </Routes>
        </SupportChatContext.Provider>
      </MemoryRouter>
    );

    const rootIdle = container.firstChild;
    const mainIdle = container.querySelector('main');
    expect(rootIdle.className).toContain('h-dvh');
    expect(rootIdle.className).toContain('overflow-hidden');
    expect(mainIdle.className).toContain('pt-16');
    expect(screen.queryByTestId('role-preview-banner')).toBeNull();

    useAuth.mockReturnValue(
      createAuthState({
        user: { id: 'u-admin', name: 'Admin User', email: 'admin@target.kw', role: 'staff' },
        isRealAdmin: true,
        isPreviewingRole: true,
        previewRole: 'staff',
      })
    );

    rerender(
      <MemoryRouter initialEntries={['/support-v2']}>
        <SupportChatContext.Provider value={{ unreadCount: 0 }}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/support-v2" element={<div data-testid="support-v2-body">Support V2</div>} />
            </Route>
          </Routes>
        </SupportChatContext.Provider>
      </MemoryRouter>
    );

    const rootPreview = container.firstChild;
    const mainPreview = container.querySelector('main');
    expect(rootPreview.className).toContain('h-dvh');
    expect(rootPreview.className).toContain('overflow-hidden');
    expect(mainPreview.className).toContain('pt-0');
    expect(mainPreview.className).not.toContain('pt-16');
    expect(screen.getByTestId('role-preview-banner')).toBeInTheDocument();
  });

  it('renders standalone RolePreviewBanner on standalone /driver/pickup-v2 route', async () => {
    useAuth.mockReturnValue(
      createAuthState({
        user: { id: 'u-admin', name: 'Admin User', email: 'admin@target.kw', role: 'driver' },
        isRealAdmin: true,
        isPreviewingRole: true,
        previewRole: 'driver',
      })
    );

    render(
      <MemoryRouter initialEntries={['/driver/pickup-v2']}>
        <AppRoutes />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTestId('mock-driver-pickup-v2')).toBeInTheDocument();
    });

    const banner = screen.getByTestId('role-preview-banner');
    expect(banner).toBeInTheDocument();
    expect(banner.className).toContain('sticky top-0');
    expect(banner.className).not.toContain('mt-16');
  });
});
