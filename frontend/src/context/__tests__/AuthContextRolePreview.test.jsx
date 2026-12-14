import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, waitFor } from '@testing-library/react';
import api from '../../services/api';
import { AuthProvider, useAuth } from '../AuthContext';
import { CAPABILITIES } from '../../utils/capabilities';
import { UI_VERSION_STORAGE_KEY } from '../../utils/uiVersion';
import {
  ROLE_PREVIEW_STORAGE_KEY,
  PREVIEWABLE_ROLES,
  PREVIEW_ROLE_OPTIONS,
  isValidPreviewRole,
  getPreviewRoleLabel,
  getStoredPreviewRole,
  setStoredPreviewRole,
  clearStoredPreviewRole,
  getPreviewLandingPath,
} from '../../utils/rolePreview';

vi.mock('../../services/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

const renderAuthHook = () => {
  const stateRef = { current: null };
  const Probe = () => {
    stateRef.current = useAuth();
    return null;
  };
  const utils = render(
    <AuthProvider>
      <Probe />
    </AuthProvider>
  );
  return { stateRef, ...utils };
};

describe('rolePreview utility helpers', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  it('exposes the 7 supported preview roles and metadata options in order', () => {
    expect(ROLE_PREVIEW_STORAGE_KEY).toBe('target_admin_role_preview');
    expect(PREVIEWABLE_ROLES).toEqual([
      'accounting',
      'manager',
      'staff',
      'driver',
      'org_manager',
      'org_agent',
      'client',
    ]);
    expect(PREVIEW_ROLE_OPTIONS.map((opt) => opt.role)).toEqual(PREVIEWABLE_ROLES);
    expect(PREVIEW_ROLE_OPTIONS.filter((o) => o.group === 'platform').map((o) => o.role)).toEqual([
      'accounting',
      'manager',
      'staff',
      'driver',
    ]);
    expect(PREVIEW_ROLE_OPTIONS.filter((o) => o.group === 'organization').map((o) => o.role)).toEqual([
      'org_manager',
      'org_agent',
      'client',
    ]);
  });

  it('validates previewable roles strictly and rejects admin or unknown values', () => {
    for (const role of PREVIEWABLE_ROLES) {
      expect(isValidPreviewRole(role)).toBe(true);
    }
    expect(isValidPreviewRole('admin')).toBe(false);
    expect(isValidPreviewRole('gov_client')).toBe(false);
    expect(isValidPreviewRole('superadmin')).toBe(false);
    expect(isValidPreviewRole('')).toBe(false);
    expect(isValidPreviewRole(null)).toBe(false);
    expect(isValidPreviewRole(undefined)).toBe(false);
    expect(isValidPreviewRole(123)).toBe(false);
  });

  it('returns localized EN and AR role labels including admin', () => {
    expect(getPreviewRoleLabel('admin', false)).toBe('Superadmin');
    expect(getPreviewRoleLabel('admin', true)).toBe('المشرف العام');
    expect(getPreviewRoleLabel('accounting', false)).toBe('Target Accounting');
    expect(getPreviewRoleLabel('accounting', true)).toBe('المحاسبة');
    expect(getPreviewRoleLabel('driver', false)).toBe('Courier Driver');
    expect(getPreviewRoleLabel('driver', true)).toBe('مندوب التوصيل');
    expect(getPreviewRoleLabel('client', false)).toBe('Company Client');
    expect(getPreviewRoleLabel('client', true)).toBe('عميل');
    expect(getPreviewRoleLabel('custom_role', false)).toBe('custom_role');
    expect(getPreviewRoleLabel('', false)).toBe('');
  });

  it('performs sessionStorage CRUD and rejects invalid roles', () => {
    expect(getStoredPreviewRole()).toBeNull();

    expect(setStoredPreviewRole('manager')).toBe(true);
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBe('manager');
    expect(getStoredPreviewRole()).toBe('manager');

    // Reject invalid roles without corrupting existing storage
    expect(setStoredPreviewRole('admin')).toBe(false);
    expect(setStoredPreviewRole('bogus')).toBe(false);
    expect(setStoredPreviewRole(null)).toBe(false);
    expect(getStoredPreviewRole()).toBe('manager');

    // Manually poisoned sessionStorage returns null
    window.sessionStorage.setItem(ROLE_PREVIEW_STORAGE_KEY, 'admin');
    expect(getStoredPreviewRole()).toBeNull();

    clearStoredPreviewRole();
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBeNull();
  });

  it('resolves landing paths preserving V1/V2 UI version from pathname or stored version', () => {
    // V2 pathnames
    expect(getPreviewLandingPath('driver', '/dashboard-v2')).toBe('/driver/pickup-v2');
    expect(getPreviewLandingPath('client', '/admin/users-v2')).toBe('/dashboard-v2');
    expect(getPreviewLandingPath('admin', '/driver/pickup-v2')).toBe('/dashboard-v2');
    expect(getPreviewLandingPath('staff', '/v2/overview')).toBe('/dashboard-v2');

    // V1 pathnames
    expect(getPreviewLandingPath('driver', '/dashboard')).toBe('/driver/pickup');
    expect(getPreviewLandingPath('accounting', '/shipments')).toBe('/dashboard');
    expect(getPreviewLandingPath('admin', '/driver/pickup')).toBe('/dashboard');

    // Shared / empty pathnames use storedVersion
    expect(getPreviewLandingPath('driver', '/', 'v1')).toBe('/driver/pickup');
    expect(getPreviewLandingPath('driver', '/', 'v2')).toBe('/driver/pickup-v2');
    expect(getPreviewLandingPath('org_manager', '/api-docs', 'v1')).toBe('/dashboard');
    expect(getPreviewLandingPath('org_manager', '', 'v2')).toBe('/dashboard-v2');

    window.localStorage.setItem(UI_VERSION_STORAGE_KEY, 'v1');
    expect(getPreviewLandingPath('staff', '/api-docs')).toBe('/dashboard');
  });
});

describe('AuthContext role preview gate & lifecycle', () => {
  const adminUser = { id: 'u-admin', name: 'Super Admin', email: 'admin@target.kw', role: 'admin' };
  const clientUser = { id: 'u-client', name: 'Client One', email: 'client@org.kw', role: 'client' };

  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    api.post.mockResolvedValue({ data: {} });
  });

  it('allows real admin to set, switch, and exit preview roles while updating effective user & capabilities', async () => {
    api.get.mockResolvedValueOnce({ data: { data: adminUser } });

    const { stateRef } = renderAuthHook();
    await waitFor(() => expect(stateRef.current.loading).toBe(false));

    expect(stateRef.current.realUser).toEqual(adminUser);
    expect(stateRef.current.user).toEqual(adminUser);
    expect(stateRef.current.isRealAdmin).toBe(true);
    expect(stateRef.current.previewRole).toBeNull();
    expect(stateRef.current.isPreviewingRole).toBe(false);
    expect(stateRef.current.isAdmin).toBe(true);
    expect(stateRef.current.can(CAPABILITIES.MANAGE_SYSTEM_SETTINGS)).toBe(true);

    // Switch to accounting
    let ok;
    act(() => {
      ok = stateRef.current.setPreviewRole('accounting');
    });
    expect(ok).toBe(true);
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBe('accounting');
    expect(stateRef.current.realUser.role).toBe('admin');
    expect(stateRef.current.isRealAdmin).toBe(true);
    expect(stateRef.current.previewRole).toBe('accounting');
    expect(stateRef.current.isPreviewingRole).toBe(true);
    expect(stateRef.current.user.role).toBe('accounting');
    expect(stateRef.current.isAdmin).toBe(false);
    expect(stateRef.current.isAccounting).toBe(true);
    expect(stateRef.current.isAccountant).toBe(true);
    expect(stateRef.current.isStaff).toBe(true);
    expect(stateRef.current.isPlatform).toBe(true);
    expect(stateRef.current.isOrgRole).toBe(false);
    expect(stateRef.current.can(CAPABILITIES.VIEW_COST_DATA)).toBe(true);
    expect(stateRef.current.can(CAPABILITIES.MANAGE_SYSTEM_SETTINGS)).toBe(false);

    // Switch to org_manager
    act(() => {
      ok = stateRef.current.setPreviewRole('org_manager');
    });
    expect(ok).toBe(true);
    expect(stateRef.current.user.role).toBe('org_manager');
    expect(stateRef.current.realUser.role).toBe('admin');
    expect(stateRef.current.isRealAdmin).toBe(true);
    expect(stateRef.current.isStaff).toBe(false);
    expect(stateRef.current.isPlatform).toBe(false);
    expect(stateRef.current.isOrgRole).toBe(true);
    expect(stateRef.current.isAccountant).toBe(false);
    expect(stateRef.current.can(CAPABILITIES.MANAGE_ORG_USERS)).toBe(true);
    expect(stateRef.current.can(CAPABILITIES.VIEW_ALL_SHIPMENTS)).toBe(false);

    // Switch to driver
    act(() => {
      ok = stateRef.current.setPreviewRole('driver');
    });
    expect(ok).toBe(true);
    expect(stateRef.current.user.role).toBe('driver');
    expect(stateRef.current.isStaff).toBe(true);
    expect(stateRef.current.isPlatform).toBe(false);
    expect(stateRef.current.can(CAPABILITIES.DRIVER_OPS)).toBe(true);

    // Invalid role is rejected without losing active preview
    act(() => {
      ok = stateRef.current.setPreviewRole('not_a_role');
    });
    expect(ok).toBe(false);
    expect(stateRef.current.previewRole).toBe('driver');

    // Exit preview via setPreviewRole('admin')
    act(() => {
      ok = stateRef.current.setPreviewRole('admin');
    });
    expect(ok).toBe(true);
    expect(stateRef.current.previewRole).toBeNull();
    expect(stateRef.current.isPreviewingRole).toBe(false);
    expect(stateRef.current.user.role).toBe('admin');
    expect(stateRef.current.isAdmin).toBe(true);
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBeNull();

    // Enter again and exit via clearPreviewRole()
    act(() => {
      stateRef.current.setPreviewRole('staff');
    });
    expect(stateRef.current.previewRole).toBe('staff');
    act(() => {
      stateRef.current.clearPreviewRole();
    });
    expect(stateRef.current.previewRole).toBeNull();
    expect(stateRef.current.user.role).toBe('admin');
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBeNull();
  });

  it('persists active admin preview across remount via sessionStorage', async () => {
    api.get.mockResolvedValue({ data: { data: adminUser } });

    const first = renderAuthHook();
    await waitFor(() => expect(first.stateRef.current.loading).toBe(false));

    act(() => {
      first.stateRef.current.setPreviewRole('staff');
    });
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBe('staff');
    first.unmount();

    const second = renderAuthHook();
    await waitFor(() => expect(second.stateRef.current.loading).toBe(false));

    expect(second.stateRef.current.isRealAdmin).toBe(true);
    expect(second.stateRef.current.previewRole).toBe('staff');
    expect(second.stateRef.current.isPreviewingRole).toBe(true);
    expect(second.stateRef.current.user.role).toBe('staff');
    expect(second.stateRef.current.realUser.role).toBe('admin');
  });

  it('clears preview state and sessionStorage on logout, login, loginWithOtp, signup, and 401 refresh', async () => {
    api.get.mockResolvedValueOnce({ data: { data: adminUser } });

    const { stateRef } = renderAuthHook();
    await waitFor(() => expect(stateRef.current.loading).toBe(false));

    // 1. Logout clears preview
    act(() => {
      stateRef.current.setPreviewRole('manager');
    });
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBe('manager');

    act(() => {
      stateRef.current.logout();
    });
    expect(stateRef.current.user).toBeNull();
    expect(stateRef.current.realUser).toBeNull();
    expect(stateRef.current.previewRole).toBeNull();
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBeNull();

    // 2. Fresh login() clears any stale sessionStorage preview
    window.sessionStorage.setItem(ROLE_PREVIEW_STORAGE_KEY, 'client');
    api.post.mockResolvedValueOnce({ data: { data: { user: adminUser } } });
    await act(async () => {
      await stateRef.current.login('admin@target.kw', 'secret');
    });
    expect(stateRef.current.realUser).toEqual(adminUser);
    expect(stateRef.current.previewRole).toBeNull();
    expect(stateRef.current.user.role).toBe('admin');
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBeNull();

    // 3. loginWithOtp() clears active preview
    act(() => {
      stateRef.current.setPreviewRole('driver');
    });
    api.post.mockResolvedValueOnce({ data: { data: { user: adminUser } } });
    await act(async () => {
      await stateRef.current.loginWithOtp('+96500000000', '123456');
    });
    expect(stateRef.current.previewRole).toBeNull();
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBeNull();

    // 4. signup() clears active preview
    act(() => {
      stateRef.current.setPreviewRole('accounting');
    });
    api.post.mockResolvedValueOnce({ data: { data: { user: clientUser } } });
    await act(async () => {
      await stateRef.current.signup({ email: 'client@org.kw', password: 'pw' });
    });
    expect(stateRef.current.previewRole).toBeNull();
    expect(stateRef.current.user.role).toBe('client');
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBeNull();

    // 5. 401 on refreshUser() clears preview
    api.get.mockResolvedValueOnce({ data: { data: adminUser } });
    await act(async () => {
      await stateRef.current.refreshUser();
    });
    act(() => {
      stateRef.current.setPreviewRole('staff');
    });
    expect(stateRef.current.previewRole).toBe('staff');

    api.get.mockRejectedValueOnce({ response: { status: 401 } });
    await act(async () => {
      await stateRef.current.refreshUser();
    });
    expect(stateRef.current.user).toBeNull();
    expect(stateRef.current.previewRole).toBeNull();
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBeNull();
  });

  it('prevents non-admins from inheriting pre-seeded sessionStorage preview or calling setPreviewRole', async () => {
    window.sessionStorage.setItem(ROLE_PREVIEW_STORAGE_KEY, 'accounting');
    api.get.mockResolvedValueOnce({ data: { data: clientUser } });

    const { stateRef } = renderAuthHook();
    await waitFor(() => expect(stateRef.current.loading).toBe(false));

    expect(stateRef.current.isRealAdmin).toBe(false);
    expect(stateRef.current.isPreviewingRole).toBe(false);
    expect(stateRef.current.previewRole).toBeNull();
    expect(stateRef.current.user.role).toBe('client');
    expect(stateRef.current.isAccountant).toBe(false);
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBeNull();

    // Attempt to force setPreviewRole as non-admin
    window.sessionStorage.setItem(ROLE_PREVIEW_STORAGE_KEY, 'manager');
    let result;
    act(() => {
      result = stateRef.current.setPreviewRole('manager');
    });
    expect(result).toBe(false);
    expect(stateRef.current.previewRole).toBeNull();
    expect(stateRef.current.user.role).toBe('client');
    expect(window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY)).toBeNull();
  });

  it('does not churn idle-timeout window listeners when switching preview roles', async () => {
    api.get.mockResolvedValueOnce({ data: { data: adminUser } });
    const addListenerSpy = vi.spyOn(window, 'addEventListener');

    const { stateRef, unmount } = renderAuthHook();
    await waitFor(() => expect(stateRef.current.loading).toBe(false));

    const activityCallsBefore = addListenerSpy.mock.calls.filter(([evt]) =>
      ['click', 'keydown', 'mousemove', 'scroll', 'touchstart'].includes(evt)
    ).length;
    expect(activityCallsBefore).toBe(5);

    act(() => {
      stateRef.current.setPreviewRole('accounting');
    });
    act(() => {
      stateRef.current.setPreviewRole('driver');
    });
    act(() => {
      stateRef.current.clearPreviewRole();
    });

    const activityCallsAfter = addListenerSpy.mock.calls.filter(([evt]) =>
      ['click', 'keydown', 'mousemove', 'scroll', 'touchstart'].includes(evt)
    ).length;
    expect(activityCallsAfter).toBe(5);

    addListenerSpy.mockRestore();
    unmount();
  });
});
