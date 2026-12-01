/**
 * RBAC Policy — Single Source of Truth
 * 
 * Maps roles → capabilities. All authorization decisions flow through here.
 * Keep this file in sync with frontend/src/utils/capabilities.jsx
 */

const CAPABILITIES = Object.freeze({
    // Admin-only
    MANAGE_USERS: 'MANAGE_USERS',
    MANAGE_ORGS: 'MANAGE_ORGS',
    MANAGE_PRICING: 'MANAGE_PRICING',
    MANAGE_RATE_CARDS: 'MANAGE_RATE_CARDS',
    DELETE_RATE_CARDS: 'DELETE_RATE_CARDS',
    MANAGE_CARRIERS: 'MANAGE_CARRIERS',
    VIEW_COST_DATA: 'VIEW_COST_DATA',
    MANAGE_SYSTEM_SETTINGS: 'MANAGE_SYSTEM_SETTINGS',

    // Finance
    VIEW_FINANCE: 'VIEW_FINANCE',
    VIEW_INVOICES: 'VIEW_INVOICES',
    MANAGE_PAYMENTS: 'MANAGE_PAYMENTS',
    REVERSE_PAYMENTS: 'REVERSE_PAYMENTS',

    // Platform operations
    VIEW_ALL_SHIPMENTS: 'VIEW_ALL_SHIPMENTS',
    APPROVE_SHIPMENTS: 'APPROVE_SHIPMENTS',
    BOOK_CARRIERS: 'BOOK_CARRIERS',
    VIEW_DOCUMENTS: 'VIEW_DOCUMENTS',
    UPDATE_SHIPMENT_LOCATION: 'UPDATE_SHIPMENT_LOCATION',
    MANAGE_SHIPMENT_CHECKPOINTS: 'MANAGE_SHIPMENT_CHECKPOINTS',

    // Shared
    CREATE_SHIPMENTS: 'CREATE_SHIPMENTS',
    VIEW_OWN_SHIPMENTS: 'VIEW_OWN_SHIPMENTS',
    GENERATE_API_KEY: 'GENERATE_API_KEY',
    MANAGE_ORG_USERS: 'MANAGE_ORG_USERS',

    // Driver
    DRIVER_OPS: 'DRIVER_OPS',

    // Fleet Operations
    MANAGE_FLEET: 'MANAGE_FLEET',
    VIEW_FLEET: 'VIEW_FLEET',
});

/**
 * Role → Capabilities mapping
 * Platform-wide roles: admin, accounting, manager
 * Assignment-scoped roles: staff, driver
 * Organization roles: org_manager, org_agent, client
 * Legacy: client (treated as org_agent)
 */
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

/**
 * Roles that can see data across all organizations (platform-level visibility).
 */
const PLATFORM_ROLES = Object.freeze(['admin', 'accounting', 'manager', 'staff']);

/**
 * Roles scoped to their own organization's data.
 */
const ORG_ROLES = Object.freeze(['org_manager', 'org_agent', 'client', 'gov_client']);

/**
 * Organization/client company roles with company-wide shipment visibility.
 */
const COMPANY_MANAGER_ROLES = Object.freeze(['org_manager']);

/**
 * Check if a role has a specific capability.
 * @param {string} role 
 * @param {string} capability 
 * @returns {boolean}
 */
function hasCapability(role, capability) {
    const caps = ROLE_CAPABILITIES[role];
    if (!caps) return false;
    return caps.includes(capability);
}

/**
 * Get all capabilities for a role.
 * @param {string} role 
 * @returns {string[]}
 */
function getCapabilities(role) {
    return ROLE_CAPABILITIES[role] || [];
}

/**
 * Check if a role is a platform-level role (can see all orgs).
 * @param {string} role 
 * @returns {boolean}
 */
function isPlatformRole(role) {
    return PLATFORM_ROLES.includes(role);
}

/**
 * Check if a role is org-scoped.
 * @param {string} role 
 * @returns {boolean}
 */
function isOrgRole(role) {
    return ORG_ROLES.includes(role);
}

/**
 * Check whether an organization has shipment rate suppression enabled.
 * @param {object|null} org
 * @returns {boolean}
 */
function isOrganizationRateSuppressed(org) {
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
 * Check whether automated WhatsApp notifications are enabled for an organization.
 * Defaults to true for all existing organizations unless explicitly disabled.
 * @param {object|null} org
 * @returns {boolean}
 */
function isOrganizationWhatsappEnabled(org) {
    if (!org || typeof org !== 'object') return true;
    if (org.enableWhatsappNotifications === false) return false;
    if (org.allowedCarriers && typeof org.allowedCarriers === 'object' && !Array.isArray(org.allowedCarriers)) {
        if (org.allowedCarriers.enableWhatsappNotifications === false) return false;
    }
    if (org.markup && typeof org.markup === 'object') {
        if (org.markup.enableWhatsappNotifications === false) return false;
    }
    return true;
}

/**
 * Check whether a user must have all shipment rates and billing figures suppressed.
 * Platform roles are never suppressed.
 * @param {object|null} user
 * @param {object|null} [org]
 * @returns {boolean}
 */
function isUserRateSuppressed(user, org = null) {
    if (!user) return false;
    const role = String(user.role || '').trim().toLowerCase();
    if (isPlatformRole(role)) return false;
    if (role === 'gov_client') return true;
    return isOrganizationRateSuppressed(org || user.organization);
}

/**
 * Redacts all rate, charge, cost, margin, and billing receipt fields from a shipment object in-place.
 * Preserves operational fields, customs declared values, AWB, and Commercial Customs Invoice.
 * @param {object} shipment
 * @returns {object}
 */
function redactShipmentRates(shipment) {
    if (!shipment || typeof shipment !== 'object') return shipment;

    shipment.price = null;
    shipment.costPrice = null;
    shipment.rateCardCost = null;
    shipment.carrierQuotedCost = null;
    shipment.carrierBilledCost = null;
    shipment.costStatus = null;
    shipment.estimatedCost = null;
    shipment.actualCost = null;
    shipment.markup = null;
    shipment.markupAmount = null;
    shipment.totalCharge = null;
    shipment.totalPaid = null;
    shipment.remainingBalance = null;
    shipment.paid = null;
    shipment.financeHold = null;
    shipment.paymentBreakdown = null;
    shipment.codAmount = null;
    shipment.codCollectedAmount = null;

    if (shipment.pricingSnapshot && typeof shipment.pricingSnapshot === 'object') {
        shipment.pricingSnapshot = {
            isTest: Boolean(shipment.pricingSnapshot.isTest),
            environment: shipment.pricingSnapshot.environment || (shipment.pricingSnapshot.isTest ? 'test' : 'production'),
            ...(shipment.pricingSnapshot.carrierWeight !== undefined ? { carrierWeight: shipment.pricingSnapshot.carrierWeight } : {}),
            ...(shipment.pricingSnapshot.carrierPieces !== undefined ? { carrierPieces: shipment.pricingSnapshot.carrierPieces } : {}),
            totalPrice: null,
            carrierRate: null,
            rateCardCost: null,
            carrierQuotedCost: null,
            carrierBilledCost: null,
            markupBasis: null,
            pricingBase: null,
            markup: null,
            baseRate: null,
            optionalServices: [],
            optionalServicesTotal: null
        };
    }

    if (shipment.organization && typeof shipment.organization === 'object') {
        shipment.organization = redactOrganizationFinancials(shipment.organization);
    }

    if (Array.isArray(shipment.documents)) {
        shipment.documents = shipment.documents.filter(doc => {
            const type = String(doc?.type || '').toLowerCase();
            return type !== 'target_shipment_receipt' && type !== 'internal_cost_receipt' && type !== 'receipt';
        });
    } else if (shipment.documents && typeof shipment.documents === 'object') {
        shipment.documents = { ...shipment.documents };
        delete shipment.documents.receiptUrl;
        delete shipment.documents.target_shipment_receipt;
        delete shipment.documents.targetShipmentReceipt;
        delete shipment.documents.targetShipmentReceiptUrl;
        delete shipment.documents.internalCostReceipt;
        delete shipment.documents.internalCostReceiptUrl;
        if (Array.isArray(shipment.documents.files)) {
            shipment.documents.files = shipment.documents.files.filter(doc => {
                const type = String(doc?.type || '').toLowerCase();
                return type !== 'target_shipment_receipt' && type !== 'internal_cost_receipt' && type !== 'receipt';
            });
        }
    }

    return shipment;
}

/**
 * Redacts financial balance, credit limit, and markup fields from an organization object.
 * @param {object} org
 * @returns {object}
 */
function redactOrganizationFinancials(org) {
    if (!org || typeof org !== 'object') return org;
    const clone = { ...org };
    clone.balance = null;
    clone.creditLimit = null;
    clone.unappliedBalance = null;
    clone.markup = null;
    return clone;
}

/**
 * Redacts financial, credit limit, and pricing policy fields from a user profile object.
 * @param {object} userObj
 * @returns {object}
 */
function redactUserFinancials(userObj) {
    if (!userObj || typeof userObj !== 'object') return userObj;
    userObj.creditLimit = null;
    userObj.markup = null;
    userObj.optionalServiceMarkup = null;
    if (userObj.agentPolicy && typeof userObj.agentPolicy === 'object') {
        userObj.agentPolicy = { ...userObj.agentPolicy };
        delete userObj.agentPolicy.markupOverride;
        delete userObj.agentPolicy.optionalServiceMarkup;
        delete userObj.agentPolicy.carrierPricing;
    }
    if (userObj.carrierConfig && typeof userObj.carrierConfig === 'object') {
        userObj.carrierConfig = { ...userObj.carrierConfig };
        delete userObj.carrierConfig.pricingByCarrier;
    }
    if (userObj.organization && typeof userObj.organization === 'object') {
        userObj.organization = redactOrganizationFinancials(userObj.organization);
    }
    return userObj;
}

/**
 * Strips wholesale cost, margin, and internal cost-layer fields from a shipment
 * object for callers lacking VIEW_COST_DATA (preserving customer selling price).
 * @param {object} shipment
 * @param {{ deleteFields?: boolean }} [options]
 * @returns {object}
 */
function redactShipmentCostData(shipment, { deleteFields = false } = {}) {
    if (!shipment || typeof shipment !== 'object') return shipment;

    const topLevelFields = [
        'costPrice',
        'rateCardCost',
        'carrierQuotedCost',
        'carrierBilledCost',
        'costStatus',
        'markupAmount',
    ];
    if (deleteFields) {
        delete shipment.markup;
        for (const field of topLevelFields) delete shipment[field];
    } else {
        for (const field of topLevelFields) shipment[field] = null;
    }

    if (shipment.pricingSnapshot && typeof shipment.pricingSnapshot === 'object') {
        shipment.pricingSnapshot = { ...shipment.pricingSnapshot };
        const snapshotFields = [
            'carrierRate',
            'rateCardCost',
            'carrierQuotedCost',
            'carrierBilledCost',
            'markupBasis',
            'pricingBase',
            'markup',
        ];
        if (deleteFields) {
            for (const field of snapshotFields) delete shipment.pricingSnapshot[field];
            delete shipment.pricingSnapshot.baseRate;
        } else {
            for (const field of snapshotFields) shipment.pricingSnapshot[field] = null;
            if (shipment.pricingSnapshot.baseRate !== undefined) {
                shipment.pricingSnapshot.baseRate = null;
            }
        }
    }

    return shipment;
}

module.exports = {
    CAPABILITIES,
    ROLE_CAPABILITIES,
    PLATFORM_ROLES,
    ORG_ROLES,
    COMPANY_MANAGER_ROLES,
    hasCapability,
    getCapabilities,
    isPlatformRole,
    isOrgRole,
    isCompanyManagerRole: (role) => COMPANY_MANAGER_ROLES.includes(role),
    isOrganizationRateSuppressed,
    isOrganizationWhatsappEnabled,
    isUserRateSuppressed,
    redactShipmentRates,
    redactShipmentCostData,
    redactOrganizationFinancials,
    redactUserFinancials,
};
