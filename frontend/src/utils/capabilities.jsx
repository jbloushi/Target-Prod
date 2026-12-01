/**
 * Frontend RBAC Capabilities
 * 
 * Mirror of backend/src/middleware/rbac.policy.js
 * Keep in sync with the backend!
 */

export const CAPABILITIES = Object.freeze({
    MANAGE_USERS: 'MANAGE_USERS',
    MANAGE_ORGS: 'MANAGE_ORGS',
    MANAGE_PRICING: 'MANAGE_PRICING',
    MANAGE_RATE_CARDS: 'MANAGE_RATE_CARDS',
    DELETE_RATE_CARDS: 'DELETE_RATE_CARDS',
    MANAGE_CARRIERS: 'MANAGE_CARRIERS',
    VIEW_COST_DATA: 'VIEW_COST_DATA',
    MANAGE_SYSTEM_SETTINGS: 'MANAGE_SYSTEM_SETTINGS',
    VIEW_FINANCE: 'VIEW_FINANCE',
    VIEW_INVOICES: 'VIEW_INVOICES',
    MANAGE_PAYMENTS: 'MANAGE_PAYMENTS',
    REVERSE_PAYMENTS: 'REVERSE_PAYMENTS',
    VIEW_ALL_SHIPMENTS: 'VIEW_ALL_SHIPMENTS',
    APPROVE_SHIPMENTS: 'APPROVE_SHIPMENTS',
    BOOK_CARRIERS: 'BOOK_CARRIERS',
    VIEW_DOCUMENTS: 'VIEW_DOCUMENTS',
    UPDATE_SHIPMENT_LOCATION: 'UPDATE_SHIPMENT_LOCATION',
    MANAGE_SHIPMENT_CHECKPOINTS: 'MANAGE_SHIPMENT_CHECKPOINTS',
    CREATE_SHIPMENTS: 'CREATE_SHIPMENTS',
    VIEW_OWN_SHIPMENTS: 'VIEW_OWN_SHIPMENTS',
    GENERATE_API_KEY: 'GENERATE_API_KEY',
    MANAGE_ORG_USERS: 'MANAGE_ORG_USERS',
    DRIVER_OPS: 'DRIVER_OPS',
    MANAGE_FLEET: 'MANAGE_FLEET',
    VIEW_FLEET: 'VIEW_FLEET',
});

const ROLE_CAPABILITIES = Object.freeze({
    admin: [
        CAPABILITIES.MANAGE_USERS,
        CAPABILITIES.MANAGE_ORGS,
        CAPABILITIES.MANAGE_PRICING,
        CAPABILITIES.MANAGE_RATE_CARDS,
        CAPABILITIES.DELETE_RATE_CARDS,
        CAPABILITIES.MANAGE_CARRIERS,
        CAPABILITIES.VIEW_COST_DATA,
        CAPABILITIES.MANAGE_SYSTEM_SETTINGS,
        CAPABILITIES.VIEW_FINANCE,
        CAPABILITIES.VIEW_INVOICES,
        CAPABILITIES.MANAGE_PAYMENTS,
        CAPABILITIES.REVERSE_PAYMENTS,
        CAPABILITIES.VIEW_ALL_SHIPMENTS,
        CAPABILITIES.APPROVE_SHIPMENTS,
        CAPABILITIES.BOOK_CARRIERS,
        CAPABILITIES.VIEW_DOCUMENTS,
        CAPABILITIES.UPDATE_SHIPMENT_LOCATION,
        CAPABILITIES.MANAGE_SHIPMENT_CHECKPOINTS,
        CAPABILITIES.CREATE_SHIPMENTS,
        CAPABILITIES.VIEW_OWN_SHIPMENTS,
        CAPABILITIES.GENERATE_API_KEY,
        CAPABILITIES.MANAGE_FLEET,
        CAPABILITIES.VIEW_FLEET,
    ],
    accounting: [
        CAPABILITIES.MANAGE_USERS,
        CAPABILITIES.MANAGE_ORGS,
        CAPABILITIES.MANAGE_PRICING,
        CAPABILITIES.MANAGE_RATE_CARDS,
        CAPABILITIES.MANAGE_CARRIERS,
        CAPABILITIES.VIEW_COST_DATA,
        CAPABILITIES.VIEW_FINANCE,
        CAPABILITIES.VIEW_INVOICES,
        CAPABILITIES.MANAGE_PAYMENTS,
        CAPABILITIES.REVERSE_PAYMENTS,
        CAPABILITIES.VIEW_ALL_SHIPMENTS,
        CAPABILITIES.APPROVE_SHIPMENTS,
        CAPABILITIES.BOOK_CARRIERS,
        CAPABILITIES.VIEW_DOCUMENTS,
        CAPABILITIES.UPDATE_SHIPMENT_LOCATION,
        CAPABILITIES.MANAGE_SHIPMENT_CHECKPOINTS,
        CAPABILITIES.CREATE_SHIPMENTS,
        CAPABILITIES.VIEW_OWN_SHIPMENTS,
        CAPABILITIES.GENERATE_API_KEY,
        CAPABILITIES.VIEW_FLEET,
    ],
    manager: [
        CAPABILITIES.MANAGE_USERS,
        CAPABILITIES.MANAGE_ORGS,
        CAPABILITIES.MANAGE_PRICING,
        CAPABILITIES.MANAGE_CARRIERS,
        CAPABILITIES.VIEW_FINANCE,
        CAPABILITIES.VIEW_INVOICES,
        CAPABILITIES.VIEW_ALL_SHIPMENTS,
        CAPABILITIES.APPROVE_SHIPMENTS,
        CAPABILITIES.BOOK_CARRIERS,
        CAPABILITIES.VIEW_DOCUMENTS,
        CAPABILITIES.UPDATE_SHIPMENT_LOCATION,
        CAPABILITIES.MANAGE_SHIPMENT_CHECKPOINTS,
        CAPABILITIES.CREATE_SHIPMENTS,
        CAPABILITIES.VIEW_OWN_SHIPMENTS,
        CAPABILITIES.GENERATE_API_KEY,
        CAPABILITIES.MANAGE_FLEET,
        CAPABILITIES.VIEW_FLEET,
    ],
    staff: [
        CAPABILITIES.MANAGE_USERS,
        CAPABILITIES.MANAGE_ORGS,
        CAPABILITIES.MANAGE_PRICING,
        CAPABILITIES.MANAGE_CARRIERS,
        CAPABILITIES.VIEW_ALL_SHIPMENTS,
        CAPABILITIES.APPROVE_SHIPMENTS,
        CAPABILITIES.BOOK_CARRIERS,
        CAPABILITIES.VIEW_DOCUMENTS,
        CAPABILITIES.UPDATE_SHIPMENT_LOCATION,
        CAPABILITIES.MANAGE_SHIPMENT_CHECKPOINTS,
        CAPABILITIES.CREATE_SHIPMENTS,
        CAPABILITIES.VIEW_OWN_SHIPMENTS,
        CAPABILITIES.GENERATE_API_KEY,
        CAPABILITIES.MANAGE_FLEET,
        CAPABILITIES.VIEW_FLEET,
    ],
    driver: [
        CAPABILITIES.DRIVER_OPS,
        CAPABILITIES.VIEW_OWN_SHIPMENTS,
        CAPABILITIES.VIEW_FLEET,
    ],
    org_manager: [
        CAPABILITIES.CREATE_SHIPMENTS,
        CAPABILITIES.VIEW_OWN_SHIPMENTS,
        CAPABILITIES.GENERATE_API_KEY,
        CAPABILITIES.VIEW_INVOICES,
        CAPABILITIES.MANAGE_ORG_USERS,
    ],
    org_agent: [
        CAPABILITIES.CREATE_SHIPMENTS,
        CAPABILITIES.VIEW_OWN_SHIPMENTS,
        CAPABILITIES.GENERATE_API_KEY,
        CAPABILITIES.VIEW_INVOICES,
    ],
    client: [
        CAPABILITIES.CREATE_SHIPMENTS,
        CAPABILITIES.VIEW_OWN_SHIPMENTS,
        CAPABILITIES.GENERATE_API_KEY,
        CAPABILITIES.VIEW_INVOICES,
    ],
    gov_client: [
        CAPABILITIES.CREATE_SHIPMENTS,
        CAPABILITIES.BOOK_CARRIERS,
        CAPABILITIES.VIEW_OWN_SHIPMENTS,
        CAPABILITIES.VIEW_DOCUMENTS,
        CAPABILITIES.GENERATE_API_KEY,
    ],
});

export const PLATFORM_ROLES = Object.freeze(['admin', 'accounting', 'manager', 'staff']);
export const ORG_ROLES = Object.freeze(['org_manager', 'org_agent', 'client', 'gov_client']);

/**
 * Check if an organization has shipment rate suppression enabled.
 * @param {object|null} org
 * @returns {boolean}
 */
export function isOrganizationRateSuppressed(org) {
    if (!org || typeof org !== 'object') return false;
    if (String(org.type || '').trim().toUpperCase() === 'GOVERNMENT') return true;
    if (org.suppressRates === true || org.hideRates === true) return true;
    if (org.allowedCarriers && typeof org.allowedCarriers === 'object' && !Array.isArray(org.allowedCarriers)) {
        if (org.allowedCarriers.suppressRates === true || org.allowedCarriers.hideRates === true) return true;
    }
    if (org.markup && typeof org.markup === 'object') {
        if (org.markup.suppressRates === true || org.markup.hideRates === true) return true;
    }
    return false;
}

/**
 * Check if a user must have all shipment rates and billing figures suppressed.
 * Platform roles are never suppressed.
 * @param {object|null} user
 * @param {object|null} [org]
 * @returns {boolean}
 */
export function isUserRateSuppressed(user, org = null) {
    if (!user) return false;
    const role = String(user.role || '').trim().toLowerCase();
    if (isPlatformRole(role)) return false;
    if (role === 'gov_client') return true;
    return isOrganizationRateSuppressed(org || user.organization);
}

/**
 * Check if a role is a platform-level role (can see all orgs).
 * @param {string} role
 * @returns {boolean}
 */
export function isPlatformRole(role) {
    return PLATFORM_ROLES.includes(role);
}

/**
 * Check if a role is org-scoped.
 * @param {string} role
 * @returns {boolean}
 */
export function isOrgRole(role) {
    return ORG_ROLES.includes(role);
}

/**
 * Get capabilities for a role
 * @param {string} role
 * @returns {string[]}
 */
export function getCapabilitiesForRole(role) {
    return ROLE_CAPABILITIES[role] || [];
}

/**
 * Check if a role has a specific capability
 * @param {string} role
 * @param {string} capability
 * @returns {boolean}
 */
export function hasCapability(role, capability) {
    const caps = ROLE_CAPABILITIES[role];
    if (!caps) return false;
    return caps.includes(capability);
}
