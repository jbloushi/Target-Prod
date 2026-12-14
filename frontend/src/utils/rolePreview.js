import { getDefaultLandingPath, getStoredUiVersion } from './uiVersion';

export const ROLE_PREVIEW_STORAGE_KEY = 'target_admin_role_preview';

export const PREVIEWABLE_ROLES = Object.freeze([
  'accounting',
  'manager',
  'staff',
  'driver',
  'org_manager',
  'org_agent',
  'client',
]);

export const PREVIEW_ROLE_OPTIONS = Object.freeze([
  Object.freeze({
    role: 'accounting',
    group: 'platform',
    icon: 'account_balance',
    labelEn: 'Target Accounting',
    labelAr: 'المحاسبة',
  }),
  Object.freeze({
    role: 'manager',
    group: 'platform',
    icon: 'manage_accounts',
    labelEn: 'Target Owner',
    labelAr: 'مدير الإدارة',
  }),
  Object.freeze({
    role: 'staff',
    group: 'platform',
    icon: 'support_agent',
    labelEn: 'Target Ops Staff',
    labelAr: 'موظف العمليات',
  }),
  Object.freeze({
    role: 'driver',
    group: 'platform',
    icon: 'local_shipping',
    labelEn: 'Courier Driver',
    labelAr: 'مندوب التوصيل',
  }),
  Object.freeze({
    role: 'org_manager',
    group: 'organization',
    icon: 'corporate_fare',
    labelEn: 'Company Manager',
    labelAr: 'مدير الشركة',
  }),
  Object.freeze({
    role: 'org_agent',
    group: 'organization',
    icon: 'badge',
    labelEn: 'Company Agent',
    labelAr: 'وكيل الشركة',
  }),
  Object.freeze({
    role: 'client',
    group: 'organization',
    icon: 'person',
    labelEn: 'Company Client',
    labelAr: 'عميل',
  }),
]);

const ADMIN_ROLE_LABELS = Object.freeze({
  labelEn: 'Superadmin',
  labelAr: 'المشرف العام',
});

/**
 * Check whether a role identifier is one of the supported admin preview roles.
 * @param {unknown} role
 * @returns {boolean}
 */
export const isValidPreviewRole = (role) =>
  typeof role === 'string' && PREVIEWABLE_ROLES.includes(role);

/**
 * Return the localized display label for a preview role (or 'admin').
 * @param {string} role
 * @param {boolean} [isRTL=false]
 * @returns {string}
 */
export const getPreviewRoleLabel = (role, isRTL = false) => {
  if (role === 'admin') {
    return isRTL ? ADMIN_ROLE_LABELS.labelAr : ADMIN_ROLE_LABELS.labelEn;
  }
  const match = PREVIEW_ROLE_OPTIONS.find((opt) => opt.role === role);
  if (match) {
    return isRTL ? match.labelAr : match.labelEn;
  }
  return role ? String(role) : '';
};

/**
 * Read the active admin role preview from sessionStorage.
 * Returns null if unset, invalid, or storage is unavailable.
 * @returns {string|null}
 */
export const getStoredPreviewRole = () => {
  try {
    const stored = window.sessionStorage.getItem(ROLE_PREVIEW_STORAGE_KEY);
    return isValidPreviewRole(stored) ? stored : null;
  } catch {
    return null;
  }
};

/**
 * Persist a validated preview role to sessionStorage.
 * Rejects invalid roles without mutating storage.
 * @param {string} role
 * @returns {boolean}
 */
export const setStoredPreviewRole = (role) => {
  if (!isValidPreviewRole(role)) {
    return false;
  }
  try {
    window.sessionStorage.setItem(ROLE_PREVIEW_STORAGE_KEY, role);
    return true;
  } catch {
    return false;
  }
};

/**
 * Remove any persisted preview role from sessionStorage.
 */
export const clearStoredPreviewRole = () => {
  try {
    window.sessionStorage.removeItem(ROLE_PREVIEW_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
};

/**
 * Resolve the landing route when switching to or exiting a preview role,
 * preserving the active V1/V2 UI version from the current pathname (or stored preference).
 * @param {string} role
 * @param {string} [pathname='']
 * @param {'v1'|'v2'} [storedVersion=getStoredUiVersion()]
 * @returns {string}
 */
export const getPreviewLandingPath = (
  role,
  pathname = '',
  storedVersion = getStoredUiVersion()
) => {
  const safePath = typeof pathname === 'string' ? pathname.split('?')[0] : '';
  const normalizedStored = storedVersion === 'v1' ? 'v1' : 'v2';

  let version;
  if (safePath.includes('-v2') || safePath.includes('/v2')) {
    version = 'v2';
  } else if (!safePath || safePath === '/' || safePath === '/api-docs') {
    version = normalizedStored;
  } else {
    version = 'v1';
  }

  return getDefaultLandingPath(role, version);
};
