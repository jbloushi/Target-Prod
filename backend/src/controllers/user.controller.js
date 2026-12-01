const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const { handleControllerError } = require('../utils/controllerError');
const { hashPassword } = require('../utils/security');
const { normalizeShippingAccess } = require('../services/shippingAccess.service');
const { canCreateShipmentForUser } = require('../middleware/authorize.middleware');
const { isPlatformRole, isCompanyManagerRole, isUserRateSuppressed, redactUserFinancials } = require('../middleware/rbac.policy');
const fieldEncryption = require('../utils/fieldEncryption');

const MASKED_TOKEN_PLACEHOLDER = '••••••••';
const isMaskedToken = (val) => typeof val === 'string' && (val.includes('••••') || val.includes('[redacted]'));

const normalizeCarrierPricing = (carrierConfig = {}) => {
    const pricingByCarrier = carrierConfig?.pricingByCarrier || {};
    const normalized = {};

    Object.entries(pricingByCarrier).forEach(([carrierCode, policy]) => {
        if (!policy || typeof policy !== 'object') return;
        const normalizedCarrier = String(carrierCode || '').toUpperCase();
        if (!normalizedCarrier) return;

        const fixedFee = Number(policy.fixedFee);
        const rateCardId = policy.rateCardId ? String(policy.rateCardId).trim().toUpperCase() : null;
        const pricingModel = policy.pricingModel || (rateCardId ? 'RATE_CARD' : (Number.isFinite(fixedFee) && fixedFee >= 0 ? 'FIXED_FEE' : 'STANDARD'));

        normalized[normalizedCarrier] = {
            ...policy,
            pricingModel,
            rateCardId,
            fixedFee: Number.isFinite(fixedFee) && fixedFee >= 0 ? fixedFee : null,
            currency: String(policy.currency || 'KWD').trim().toUpperCase().substring(0, 3)
        };
    });

    return normalized;
};

const buildAgentPolicy = (existingPolicy = {}, { markup, shippingAccess, optionalServiceMarkup, carrierConfig } = {}) => {
    const nextPolicy = { ...(existingPolicy || {}) };

    if (markup !== undefined) {
        nextPolicy.markupOverride = markup;
    }

    if (shippingAccess !== undefined) {
        const normalizedAccess = normalizeShippingAccess(shippingAccess);
        nextPolicy.shippingAccess = normalizedAccess;
        nextPolicy.allowedCarriers = [normalizedAccess.carrierCode];
        nextPolicy.serviceCode = normalizedAccess.serviceCode;
    }

    if (optionalServiceMarkup !== undefined) {
        nextPolicy.optionalServiceMarkup = {
            ...(nextPolicy.optionalServiceMarkup || {}),
            ...(optionalServiceMarkup || {})
        };
    }

    if (carrierConfig !== undefined) {
        nextPolicy.carrierPricing = {
            ...(nextPolicy.carrierPricing || {}),
            ...normalizeCarrierPricing(carrierConfig)
        };
    }

    return nextPolicy;
};

const SCOPED_INTERNAL_ROLES = ['staff', 'driver'];
const CLIENT_SCOPE_ROLES = ['org_manager', 'org_agent', 'client', 'gov_client'];

const isOrgUserManager = (user) => isCompanyManagerRole(user?.role);

const assertOrgUserManagementAllowed = (req, res, { targetOrgId, targetRole, existingUser } = {}) => {
    if (!isOrgUserManager(req.user)) return true;

    if (!req.user.organizationId) {
        res.status(403).json({ success: false, error: 'Organization manager is not linked to an organization' });
        return false;
    }

    if (targetRole === 'gov_client' || existingUser?.role === 'gov_client') {
        res.status(403).json({ success: false, error: 'Only platform administrators can create or manage government client accounts' });
        return false;
    }

    if (existingUser && existingUser.organizationId !== req.user.organizationId) {
        res.status(403).json({ success: false, error: 'Cannot manage users outside your organization' });
        return false;
    }

    if (existingUser && !CLIENT_SCOPE_ROLES.includes(existingUser.role)) {
        res.status(403).json({ success: false, error: 'Cannot manage platform users' });
        return false;
    }

    if (targetOrgId !== undefined && targetOrgId !== null && targetOrgId !== req.user.organizationId) {
        res.status(403).json({ success: false, error: 'Cannot assign users outside your organization' });
        return false;
    }

    if (targetRole !== undefined && !CLIENT_SCOPE_ROLES.includes(targetRole)) {
        res.status(403).json({ success: false, error: 'Cannot assign platform roles' });
        return false;
    }

    return true;
};

const accessScopeSelect = {
    id: true,
    userId: true,
    scopeType: true,
    organizationId: true,
    clientUserId: true,
    canCreateOnBehalf: true,
    canViewShipments: true,
    active: true,
    organization: { select: { id: true, name: true } },
    clientUser: { select: { id: true, name: true, email: true, organizationId: true } }
};

const normalizeAccessScopes = (scopes = [], userId) => scopes.map(scope => {
    const normalized = {
        userId,
        scopeType: scope.scopeType,
        organizationId: null,
        clientUserId: null,
        canCreateOnBehalf: Boolean(scope.canCreateOnBehalf),
        canViewShipments: scope.canViewShipments !== false,
        active: true
    };

    if (scope.scopeType === 'CLIENT_USER') {
        normalized.clientUserId = scope.clientUserId;
    }

    if (scope.scopeType === 'COMPANY_ALL_USERS') {
        normalized.organizationId = scope.organizationId;
    }

    return normalized;
});

const validateAccessScopes = async (scopes = []) => {
    if (!Array.isArray(scopes)) {
        return 'Scopes must be an array';
    }

    const clientUserIds = [];
    const organizationIds = [];

    for (const scope of scopes) {
        if (!['CLIENT_USER', 'COMPANY_ALL_USERS'].includes(scope.scopeType)) {
            return 'Invalid scope type';
        }

        if (scope.scopeType === 'CLIENT_USER') {
            if (!scope.clientUserId) return 'clientUserId is required for CLIENT_USER scope';
            clientUserIds.push(scope.clientUserId);
        }

        if (scope.scopeType === 'COMPANY_ALL_USERS') {
            if (!scope.organizationId) return 'organizationId is required for COMPANY_ALL_USERS scope';
            organizationIds.push(scope.organizationId);
        }
    }

    if (clientUserIds.length) {
        const clients = await prisma.user.findMany({
            where: {
                id: { in: [...new Set(clientUserIds)] },
                role: { in: CLIENT_SCOPE_ROLES }
            },
            select: { id: true }
        });
        if (clients.length !== new Set(clientUserIds).size) {
            return 'One or more selected client users are invalid';
        }
    }

    if (organizationIds.length) {
        const organizations = await prisma.organization.findMany({
            where: { id: { in: [...new Set(organizationIds)] } },
            select: { id: true }
        });
        if (organizations.length !== new Set(organizationIds).size) {
            return 'One or more selected companies are invalid';
        }
    }

    return null;
};

/**
 * Get users by role (e.g., 'client')
 * @route GET /api/users
 * @access Private (Staff/Admin)
 */
exports.getUsers = async (req, res) => {
    try {
        const { role } = req.query;
        const where = {};

        if (isOrgUserManager(req.user)) {
            where.organizationId = req.user.organizationId;
            where.role = { in: CLIENT_SCOPE_ROLES };
        }

        if (role) {
            // 'org' is a virtual filter for all organization-scoped roles
            if (role === 'org') {
                where.role = { in: ['org_manager', 'org_agent', 'client', 'gov_client'] };
            } else {
                where.role = role;
            }
        }

        if (isOrgUserManager(req.user)) {
            if (role && role !== 'org' && !CLIENT_SCOPE_ROLES.includes(role)) {
                where.role = { in: [] };
            } else if (role === 'org' || !role) {
                where.role = { in: CLIENT_SCOPE_ROLES };
            }
        }

        const isAdmin = req.user?.role === 'admin';
        const users = await prisma.user.findMany({
            where,
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                role: true,
                organizationId: true,
                carrierConfig: true,
                agentPolicy: true,
                creditLimit: true,
                ...(isAdmin ? {
                    chatwootUserId: true,
                    chatwootEmail: true,
                    chatwootAccessToken: true
                } : {}),
                organization: {
                    select: {
                        id: true,
                        name: true,
                        addresses: true,
                        markup: true,
                        creditLimit: true,
                        rateCardAssignment: {
                            select: {
                                rateCardId: true,
                                rateCard: { select: { id: true, code: true, name: true, status: true } }
                            }
                        }
                    }
                },
                rateCardAssignment: {
                    select: {
                        rateCardId: true,
                        rateCard: { select: { id: true, code: true, name: true, status: true } }
                    }
                },
                addresses: true,
                active: true,
                createdAt: true,
                accessScopes: {
                    where: { active: true },
                    select: accessScopeSelect
                }
            },
            orderBy: {
                name: 'asc'
            }
        });

        const mappedUsers = users.map(u => {
            const mapped = {
                ...u,
                markup: u.agentPolicy?.markupOverride || { type: 'PERCENTAGE', percentageValue: 15, flatValue: 0 },
                optionalServiceMarkup: u.agentPolicy?.optionalServiceMarkup || {},
                creditLimit: u.organization?.creditLimit !== undefined ? u.organization.creditLimit : (u.creditLimit || 0)
            };
            if (isAdmin) {
                mapped.chatwootAccessToken = u.chatwootAccessToken ? MASKED_TOKEN_PLACEHOLDER : null;
            } else {
                delete mapped.chatwootUserId;
                delete mapped.chatwootEmail;
                delete mapped.chatwootAccessToken;
            }
            return mapped;
        });

        res.status(200).json({
            success: true,
            count: mappedUsers.length,
            data: mappedUsers
        });
    } catch (error) {
        logger.error('Error fetching users:', error);
        res.status(500).json({
            success: false,
            error: 'Server Error'
        });
    }
};

exports.getAssignableClients = async (req, res) => {
    try {
        const where = { role: { in: CLIENT_SCOPE_ROLES }, active: true };

        if (isCompanyManagerRole(req.user.role) && req.user.organizationId) {
            where.organizationId = req.user.organizationId;
        }

        const users = await prisma.user.findMany({
            where,
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                role: true,
                organizationId: true,
                carrierConfig: true,
                agentPolicy: true,
                creditLimit: true,
                organization: {
                    select: {
                        id: true,
                        name: true
                    }
                },
                active: true
            },
            orderBy: { name: 'asc' }
        });

        const assignableUsers = isPlatformRole(req.user.role) || isCompanyManagerRole(req.user.role)
            ? users
            : users.filter(clientUser => canCreateShipmentForUser(req, clientUser));

        res.status(200).json({
            success: true,
            count: assignableUsers.length,
            data: assignableUsers
        });
    } catch (error) {
        return handleControllerError(res, error, 'Assignable client retrieval');
    }
};

exports.getAccessScopes = async (req, res) => {
    try {
        const scopes = await prisma.userAccessScope.findMany({
            where: { userId: req.params.id, active: true },
            select: accessScopeSelect,
            orderBy: [{ scopeType: 'asc' }, { createdAt: 'asc' }]
        });

        res.status(200).json({ success: true, data: scopes });
    } catch (error) {
        return handleControllerError(res, error, 'User access scope retrieval');
    }
};

exports.replaceAccessScopes = async (req, res) => {
    try {
        const userId = req.params.id;
        const targetUser = await prisma.user.findUnique({
            where: { id: userId },
            select: { id: true, role: true }
        });

        if (!targetUser) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        if (!SCOPED_INTERNAL_ROLES.includes(targetUser.role)) {
            return res.status(400).json({ success: false, error: 'Access scopes can only be assigned to staff or drivers' });
        }

        const scopes = req.body.scopes || [];
        const validationError = await validateAccessScopes(scopes);
        if (validationError) {
            return res.status(400).json({ success: false, error: validationError });
        }

        const normalizedScopes = normalizeAccessScopes(scopes, userId);

        await prisma.$transaction(async (tx) => {
            await tx.userAccessScope.deleteMany({ where: { userId } });
            if (normalizedScopes.length) {
                await tx.userAccessScope.createMany({ data: normalizedScopes });
            }
        });

        const updatedScopes = await prisma.userAccessScope.findMany({
            where: { userId, active: true },
            select: accessScopeSelect,
            orderBy: [{ scopeType: 'asc' }, { createdAt: 'asc' }]
        });

        res.status(200).json({ success: true, data: updatedScopes });
    } catch (error) {
        return handleControllerError(res, error, 'User access scope update');
    }
};

/**
 * Get user by ID
 * @route GET /api/users/:id
 * @access Private
 */
exports.getUserById = async (req, res) => {
    try {
        const { id } = req.params;
        const isAdmin = req.user?.role === 'admin';

        const user = await prisma.user.findUnique({
            where: { id },
            select: {
                id: true,
                name: true,
                email: true,
                phone: true,
                role: true,
                organizationId: true,
                carrierConfig: true,
                agentPolicy: true,
                creditLimit: true,
                ...(isAdmin ? {
                    chatwootUserId: true,
                    chatwootEmail: true,
                    chatwootAccessToken: true
                } : {}),
                organization: {
                    select: {
                        id: true,
                        name: true,
                        addresses: true,
                        markup: true,
                        creditLimit: true,
                        rateCardAssignment: {
                            select: {
                                rateCardId: true,
                                rateCard: { select: { id: true, code: true, name: true, status: true } }
                            }
                        }
                    }
                },
                rateCardAssignment: {
                    select: {
                        rateCardId: true,
                        rateCard: { select: { id: true, code: true, name: true, status: true } }
                    }
                },
                addresses: true,
                active: true,
                createdAt: true,
                accessScopes: {
                    where: { active: true },
                    select: accessScopeSelect
                }
            }
        });

        if (!user) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        if (isOrgUserManager(req.user)) {
            if (user.organizationId !== req.user.organizationId || !CLIENT_SCOPE_ROLES.includes(user.role)) {
                return res.status(403).json({ success: false, error: 'Access denied' });
            }
        }

        const mappedUser = {
            ...user,
            markup: user.agentPolicy?.markupOverride || { type: 'PERCENTAGE', percentageValue: 15, flatValue: 0 },
            optionalServiceMarkup: user.agentPolicy?.optionalServiceMarkup || {},
            creditLimit: user.organization?.creditLimit !== undefined ? user.organization.creditLimit : (user.creditLimit || 0)
        };
        delete mappedUser.password;
        delete mappedUser.apiKeyHash;

        if (isAdmin) {
            mappedUser.chatwootAccessToken = user.chatwootAccessToken ? MASKED_TOKEN_PLACEHOLDER : null;
        } else {
            delete mappedUser.chatwootUserId;
            delete mappedUser.chatwootEmail;
            delete mappedUser.chatwootAccessToken;
        }

        res.status(200).json({
            success: true,
            data: mappedUser
        });
    } catch (error) {
        return handleControllerError(res, error, 'User retrieval');
    }
};

/**
 * Create user (Admin)
 * @route POST /api/users
 * @access Private (Admin)
 */
exports.createUser = async (req, res) => {
    try {
        let {
            name,
            email,
            phone,
            role = 'org_agent',
            password,
            organizationId,
            organization,
            carrierConfig,
            markup,
            optionalServiceMarkup,
            creditLimit,
            shippingAccess,
            chatwootUserId,
            chatwootEmail,
            chatwootAccessToken
        } = req.body;

        if (!name || !email || !password) {
            return res.status(400).json({ success: false, error: 'Name, email, and password are required' });
        }

        if (password.length < 8) {
            return res.status(400).json({ success: false, error: 'Password must be at least 8 characters' });
        }

        const isAdmin = ['admin', 'superadmin'].includes(req.user?.role);
        if (!isAdmin && ['admin', 'superadmin'].includes(role)) {
            return res.status(403).json({
                success: false,
                error: 'Only administrators can create admin accounts'
            });
        }
        if (role === 'gov_client' && !isPlatformRole(req.user?.role)) {
            return res.status(403).json({
                success: false,
                error: 'Only platform administrators can create or assign government client accounts'
            });
        }
        if (!isAdmin && chatwootAccessToken !== undefined) {
            return res.status(403).json({
                success: false,
                error: 'Only administrators can configure Chatwoot access tokens'
            });
        }

        const targetOrgId = isOrgUserManager(req.user)
            ? req.user.organizationId
            : (organizationId || organization || null);
        if (!assertOrgUserManagementAllowed(req, res, { targetOrgId, targetRole: role })) return;
        if (role === 'gov_client' && !targetOrgId) {
            return res.status(400).json({
                success: false,
                error: 'Government client accounts must be linked to an organization'
            });
        }

        if (isOrgUserManager(req.user)) {
            carrierConfig = undefined;
            markup = undefined;
            optionalServiceMarkup = undefined;
            creditLimit = undefined;
            shippingAccess = undefined;
        }

        const sanitizedChatwootUserId = isAdmin && chatwootUserId !== undefined
            ? (chatwootUserId ? String(chatwootUserId).trim() : null)
            : undefined;
        const sanitizedChatwootEmail = isAdmin && chatwootEmail !== undefined
            ? (chatwootEmail ? String(chatwootEmail).trim().toLowerCase() : null)
            : undefined;

        let encryptedChatwootAccessToken = undefined;
        if (isAdmin && chatwootAccessToken !== undefined) {
            if (chatwootAccessToken && !isMaskedToken(chatwootAccessToken)) {
                const trimmed = String(chatwootAccessToken).trim();
                if (trimmed) {
                    const envelope = fieldEncryption.encrypt(trimmed);
                    encryptedChatwootAccessToken = JSON.stringify(envelope);
                } else {
                    encryptedChatwootAccessToken = null;
                }
            } else if (chatwootAccessToken === null || chatwootAccessToken === '') {
                encryptedChatwootAccessToken = null;
            }
        }

        const hashedPassword = await hashPassword(password);
        const normalizedShippingAccess = normalizeShippingAccess(shippingAccess || {
            carrierCode: carrierConfig?.preferredCarrier || 'DGR',
            serviceCode: carrierConfig?.serviceCode || 'P'
        });

        const createData = {
            name,
            email: email.toLowerCase(),
            phone: phone || null,
            role,
            password: hashedPassword,
            carrierConfig: {
                ...(carrierConfig || {}),
                preferredCarrier: normalizedShippingAccess.carrierCode,
                serviceCode: normalizedShippingAccess.serviceCode
            },
            agentPolicy: buildAgentPolicy({}, { markup, shippingAccess: normalizedShippingAccess, optionalServiceMarkup, carrierConfig }),
            creditLimit: creditLimit !== undefined ? Number(creditLimit) : undefined,
            ...(targetOrgId ? { organization: { connect: { id: targetOrgId } } } : {})
        };

        if (sanitizedChatwootUserId !== undefined) {
            createData.chatwootUserId = sanitizedChatwootUserId;
        }
        if (sanitizedChatwootEmail !== undefined) {
            createData.chatwootEmail = sanitizedChatwootEmail;
        }
        if (encryptedChatwootAccessToken !== undefined) {
            createData.chatwootAccessToken = encryptedChatwootAccessToken;
        }

        const user = await prisma.user.create({
            data: createData
        });

        const responseUser = { ...user };
        delete responseUser.password;
        delete responseUser.apiKeyHash;
        if (isAdmin) {
            responseUser.chatwootAccessToken = user.chatwootAccessToken ? MASKED_TOKEN_PLACEHOLDER : null;
        } else {
            delete responseUser.chatwootUserId;
            delete responseUser.chatwootEmail;
            delete responseUser.chatwootAccessToken;
        }

        res.status(201).json({ success: true, data: responseUser });
    } catch (error) {
        return handleControllerError(res, error, 'User creation');
    }
};

/**
 * Get current user profile
 * @route GET /api/users/me
 * @access Private
 */
exports.getMe = async (req, res) => {
    try {
        const user = await prisma.user.findUnique({
            where: { id: req.user.id },
            include: { organization: true }
        });

        if (!user) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        const isAdmin = req.user?.role === 'admin';
        const mappedUser = {
            ...user,
            hasChatwootToken: Boolean(user.chatwootAccessToken),
            markup: user.agentPolicy?.markupOverride || { type: 'PERCENTAGE', percentageValue: 15, flatValue: 0 },
            optionalServiceMarkup: user.agentPolicy?.optionalServiceMarkup || {},
            creditLimit: user.organization?.creditLimit !== undefined ? user.organization.creditLimit : (user.creditLimit || 0)
        };
        delete mappedUser.password;
        delete mappedUser.apiKeyHash;

        if (isAdmin) {
            mappedUser.chatwootAccessToken = user.chatwootAccessToken ? MASKED_TOKEN_PLACEHOLDER : null;
        } else {
            delete mappedUser.chatwootUserId;
            delete mappedUser.chatwootEmail;
            delete mappedUser.chatwootAccessToken;
        }

        if (isUserRateSuppressed(user, user.organization)) {
            redactUserFinancials(mappedUser);
        }

        res.status(200).json({
            success: true,
            data: mappedUser
        });
    } catch (error) {
        return handleControllerError(res, error, 'User profile retrieval');
    }
};

/**
 * Update current user profile
 * @route PATCH /api/users/profile
 * @access Private
 */
exports.updateProfile = async (req, res) => {
    try {
        const { name, phone, addresses, carrierConfig, company } = req.body;
        const updateData = {};

        if (name !== undefined) updateData.name = String(name).trim();
        if (addresses !== undefined) updateData.addresses = addresses;
        if (company !== undefined || (carrierConfig !== undefined && ['admin', 'superadmin'].includes(req.user?.role))) {
            const existingCarrierConfig = (req.user?.carrierConfig && typeof req.user.carrierConfig === 'object') ? req.user.carrierConfig : {};
            updateData.carrierConfig = {
                ...existingCarrierConfig,
                ...(['admin', 'superadmin'].includes(req.user?.role) && carrierConfig ? carrierConfig : {}),
                ...(company !== undefined ? { company: String(company).trim() } : {})
            };
        }

        if (phone !== undefined) {
            const cleanPhone = phone ? String(phone).trim() : null;
            if (cleanPhone) {
                const duplicate = await prisma.user.findFirst({
                    where: {
                        phone: cleanPhone,
                        id: { not: req.user.id }
                    }
                });
                if (duplicate) {
                    return res.status(409).json({
                        success: false,
                        error: 'This phone number is already registered to another user account.'
                    });
                }
                updateData.phone = cleanPhone;
            } else {
                updateData.phone = null;
            }
        }

        const user = await prisma.user.update({
            where: { id: req.user.id },
            data: updateData,
            select: {
                id: true, name: true, email: true, phone: true,
                role: true, organizationId: true, addresses: true,
                carrierConfig: true, active: true, updatedAt: true
            }
        });

        res.status(200).json({
            success: true,
            data: user
        });
    } catch (error) {
        return handleControllerError(res, error, 'Profile update');
    }
};

/**
 * Update user (Admin)
 * @route PATCH /api/users/:id
 * @access Private (Admin)
 */
exports.updateUser = async (req, res) => {
    try {
        const userId = req.params.id;
        let { name, email, phone, role, active, organizationId, organization, carrierConfig, markup, optionalServiceMarkup, creditLimit, shippingAccess, chatwootUserId, chatwootEmail, chatwootAccessToken } = req.body;
        if (shippingAccess === undefined && req.body?.agentPolicy?.shippingAccess !== undefined) {
            shippingAccess = req.body.agentPolicy.shippingAccess;
        }

        const isAdmin = ['admin', 'superadmin'].includes(req.user?.role);
        if (!isAdmin && ['admin', 'superadmin'].includes(role)) {
            return res.status(403).json({
                success: false,
                error: 'Only administrators can create admin accounts'
            });
        }
        if (!isAdmin && chatwootAccessToken !== undefined) {
            return res.status(403).json({
                success: false,
                error: 'Only administrators can configure Chatwoot access tokens'
            });
        }

        const targetOrgId = isOrgUserManager(req.user)
            ? req.user.organizationId
            : (organizationId || organization);

        const updateData = {};
        if (name !== undefined) updateData.name = name;
        if (email !== undefined) updateData.email = email.toLowerCase();
        if (phone !== undefined) updateData.phone = phone;
        if (role !== undefined) updateData.role = role;
        if (active !== undefined && !isOrgUserManager(req.user)) updateData.active = Boolean(active);
        if (req.body.password && String(req.body.password).trim().length >= 8) {
            updateData.password = await hashPassword(String(req.body.password).trim());
        }

        if (isAdmin) {
            if (chatwootUserId !== undefined) {
                updateData.chatwootUserId = chatwootUserId ? String(chatwootUserId).trim() : null;
            }
            if (chatwootEmail !== undefined) {
                updateData.chatwootEmail = chatwootEmail ? String(chatwootEmail).trim().toLowerCase() : null;
            }
            if (chatwootAccessToken !== undefined) {
                if (isMaskedToken(chatwootAccessToken)) {
                    // Partial update: preserve existing token in database without overwriting
                } else if (chatwootAccessToken === null || String(chatwootAccessToken).trim() === '') {
                    updateData.chatwootAccessToken = null;
                } else {
                    const trimmed = String(chatwootAccessToken).trim();
                    const envelope = fieldEncryption.encrypt(trimmed);
                    updateData.chatwootAccessToken = JSON.stringify(envelope);
                }
            }
        }

        const existingUser = await prisma.user.findUnique({ where: { id: userId }, include: { organization: true } });
        if (!existingUser) throw new Error("User not found");
        if ((role === 'gov_client' || existingUser.role === 'gov_client') && !isPlatformRole(req.user?.role)) {
            return res.status(403).json({
                success: false,
                error: 'Only platform administrators can create or manage government client accounts'
            });
        }
        if (!assertOrgUserManagementAllowed(req, res, { targetOrgId, targetRole: role, existingUser })) return;
        const effectiveRole = role !== undefined ? role : existingUser.role;
        const effectiveOrgId = targetOrgId !== undefined ? targetOrgId : existingUser.organizationId;
        if (effectiveRole === 'gov_client' && !effectiveOrgId) {
            return res.status(400).json({
                success: false,
                error: 'Government client accounts must be linked to an organization'
            });
        }

        if (isOrgUserManager(req.user)) {
            carrierConfig = undefined;
            markup = undefined;
            optionalServiceMarkup = undefined;
            creditLimit = undefined;
            shippingAccess = undefined;
        }

        if (targetOrgId !== undefined) {
            if (targetOrgId) {
                updateData.organization = { connect: { id: targetOrgId } };
            } else {
                updateData.organization = { disconnect: true };
            }
        }
        
        let normalizedShippingAccess = null;
        if (shippingAccess !== undefined) {
            normalizedShippingAccess = normalizeShippingAccess(shippingAccess);
        }

        if (carrierConfig !== undefined || normalizedShippingAccess) {
            updateData.carrierConfig = {
                ...(existingUser.carrierConfig || {}),
                ...(carrierConfig || {}),
                ...(normalizedShippingAccess ? {
                    preferredCarrier: normalizedShippingAccess.carrierCode,
                    serviceCode: normalizedShippingAccess.serviceCode
                } : {})
            };
        }

        if (markup !== undefined || optionalServiceMarkup !== undefined || normalizedShippingAccess || carrierConfig !== undefined) {
            updateData.agentPolicy = buildAgentPolicy(existingUser.agentPolicy, {
                markup,
                optionalServiceMarkup,
                shippingAccess: normalizedShippingAccess || undefined,
                carrierConfig
            });
        }

        const user = await prisma.user.update({
            where: { id: userId },
            data: updateData
        });

        if (req.body.rateCardId !== undefined) {
            const { hasCapability, CAPABILITIES } = require('../middleware/rbac.policy');
            if (hasCapability(req.user?.role, CAPABILITIES.MANAGE_RATE_CARDS)) {
                const RateCardService = require('../services/RateCardService');
                await RateCardService.setSingleTargetAssignment({
                    userId: user.id,
                    rateCardId: req.body.rateCardId || null,
                    assignedById: req.user?.id || null
                });
            }
        }

        if (creditLimit !== undefined && !isOrgUserManager(req.user)) {
            const activeOrgId = targetOrgId !== undefined ? targetOrgId : existingUser.organizationId;
            if (activeOrgId) {
                await prisma.organization.update({
                    where: { id: activeOrgId },
                    data: { creditLimit: Number(creditLimit) }
                });
            } else {
                // Solo user credit limit
                await prisma.user.update({
                    where: { id: userId },
                    data: { creditLimit: Number(creditLimit) }
                });
            }
        }

        const responseUser = { ...user };
        delete responseUser.password;
        delete responseUser.apiKeyHash;
        if (isAdmin) {
            responseUser.chatwootAccessToken = user.chatwootAccessToken ? MASKED_TOKEN_PLACEHOLDER : null;
        } else {
            delete responseUser.chatwootUserId;
            delete responseUser.chatwootEmail;
            delete responseUser.chatwootAccessToken;
        }

        res.status(200).json({
            success: true,
            data: responseUser
        });
    } catch (error) {
        return handleControllerError(res, error, 'User update');
    }
};

/**
 * Delete user (Admin)
 * @route DELETE /api/users/:id
 * @access Private (Admin)
 */
exports.deleteUser = async (req, res) => {
    try {
        const id = req.params.id;

        if (!['admin', 'superadmin'].includes(req.user.role)) {
            return res.status(403).json({ success: false, error: 'Only administrators can delete user accounts' });
        }

        if (req.user.id === id) {
            return res.status(400).json({ success: false, error: 'Cannot delete your own user' });
        }

        const existingUser = await prisma.user.findUnique({
            where: { id },
            include: {
                _count: {
                    select: {
                        shipments: true,
                        pickupRequests: true,
                        accessScopes: true
                    }
                }
            }
        });

        if (!existingUser) {
            return res.status(404).json({ success: false, error: 'User not found' });
        }

        if (isOrgUserManager(req.user)) {
            if (!assertOrgUserManagementAllowed(req, res, { existingUser })) return;
        }

        logger.info(`User ${req.user.id} initiated deletion of user ${id} (${existingUser.email}) with records:`, existingUser._count);

        await prisma.$transaction(async (tx) => {
            // 1. Delete user access scopes (both where user is grantee or client user)
            await tx.userAccessScope.deleteMany({
                where: {
                    OR: [
                        { userId: id },
                        { clientUserId: id }
                    ]
                }
            });

            // 2. Clear user references in system audit logs
            await tx.systemAuditLog.updateMany({
                where: { userId: id },
                data: { userId: null }
            });

            // 3. Clear staff/driver assignments on shipments
            await tx.shipment.updateMany({
                where: { assignedStaffId: id },
                data: { assignedStaffId: null }
            });
            await tx.shipment.updateMany({
                where: { assignedDriverId: id },
                data: { assignedDriverId: null }
            });
            await tx.shipment.updateMany({
                where: { createdOnBehalfOfUserId: id },
                data: { createdOnBehalfOfUserId: null }
            });

            // 4. Clear driver assignments on pickup requests
            await tx.pickupRequest.updateMany({
                where: { assignedDriverId: id },
                data: { assignedDriverId: null }
            });

            // 5. Clear creator/sender references on financial logs
            await tx.invoice.updateMany({
                where: { createdById: id },
                data: { createdById: null }
            });
            await tx.invoiceDeliveryLog.updateMany({
                where: { sentById: id },
                data: { sentById: null }
            });
            await tx.payment.updateMany({
                where: { createdById: id },
                data: { createdById: null }
            });
            await tx.paymentAllocation.updateMany({
                where: { createdBy: id },
                data: { createdBy: null }
            });
            await tx.journalEntry.updateMany({
                where: { createdById: id },
                data: { createdById: null }
            });

            // 6. Handle shipments OWNED by this user (Shipment.userId === id)
            const userShipments = await tx.shipment.findMany({
                where: { userId: id },
                select: { id: true }
            });
            const shipmentIds = userShipments.map(s => s.id);

            if (shipmentIds.length > 0) {
                // Delete payment allocations on these shipments
                await tx.paymentAllocation.deleteMany({
                    where: { shipmentId: { in: shipmentIds } }
                });

                // Delete invoice lines on these shipments
                await tx.invoiceLine.deleteMany({
                    where: { shipmentId: { in: shipmentIds } }
                });

                // Unlink journal entry lines from these shipments
                await tx.journalEntryLine.updateMany({
                    where: { shipmentId: { in: shipmentIds } },
                    data: { shipmentId: null }
                });

                // Unlink bill lines from these shipments
                await tx.billLine.updateMany({
                    where: { shipmentId: { in: shipmentIds } },
                    data: { shipmentId: null }
                });

                // Delete notification logs on these shipments
                await tx.shipmentNotificationLog.deleteMany({
                    where: { shipmentId: { in: shipmentIds } }
                });

                // Delete pickup requests for these shipments
                await tx.pickupRequest.deleteMany({
                    where: { shipmentId: { in: shipmentIds } }
                });

                // Delete audit logs for these shipments
                await tx.shipmentAuditLog.deleteMany({
                    where: { shipmentId: { in: shipmentIds } }
                });

                // Delete the shipments themselves
                await tx.shipment.deleteMany({
                    where: { id: { in: shipmentIds } }
                });
            }

            // 7. Delete pickup requests created by this user
            await tx.pickupRequest.deleteMany({
                where: { userId: id }
            });

            // 8. Finally delete the user
            await tx.user.delete({
                where: { id }
            });
        });

        logger.info(`User ${id} (${existingUser.email}) and related records deleted successfully by ${req.user.id}`);

        res.status(200).json({ success: true, message: 'User and associated records deleted successfully' });
    } catch (error) {
        logger.error('Error deleting user:', error);
        return handleControllerError(res, error, 'User deletion');
    }
};

/**
 * Decrypt a user's stored Chatwoot personal access token.
 * Used by outbound chat services to attribute agent replies.
 * @param {string|object|null} storedToken - JSON string envelope from User.chatwootAccessToken
 * @returns {string|null} Decrypted plaintext token, or null if empty or invalid
 */
exports.decryptChatwootToken = (storedToken) => {
    if (!storedToken) return null;
    try {
        const envelope = typeof storedToken === 'string' ? JSON.parse(storedToken) : storedToken;
        return fieldEncryption.decrypt(envelope);
    } catch (err) {
        logger.error('[userController] Failed to decrypt Chatwoot access token:', err.message);
        return null;
    }
};

