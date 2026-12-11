const { getSystemSettings, updateSystemSettings } = require('../services/systemSettings.service');
const logger = require('../utils/logger');
const { handleControllerError } = require('../utils/controllerError');
const jwt = require('jsonwebtoken');
const { prisma } = require('../config/database');

/**
 * GET /api/settings/system
 * Retrieve public/general system settings (including carrier branding)
 */
exports.getSystemSettings = async (req, res) => {
    try {
        const rawSettings = getSystemSettings();
        let role = req.user?.role;
        if (!role && req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
            try {
                const token = req.headers.authorization.split(' ')[1];
                const decoded = jwt.verify(token, process.env.JWT_SECRET);
                const u = await prisma.user.findUnique({ where: { id: decoded.id }, select: { role: true } });
                role = u?.role;
            } catch (_) {}
        }
        const isSuperAdmin = role === 'admin';

        const sanitized = {
            carrierBranding: rawSettings.carrierBranding,
            weightDiscrepancy: rawSettings.weightDiscrepancy,
            carrierEnvironments: isSuperAdmin ? rawSettings.carrierEnvironments : undefined,
            phenixSync: isSuperAdmin ? rawSettings.phenixSync : undefined,
            whatsapp: {
                enabled: rawSettings.whatsapp?.enabled || false,
                provider: rawSettings.whatsapp?.provider || 'META'
            },
            fleet: isSuperAdmin ? (rawSettings.fleet || {
                enabled: true,
                mode: 'internal_only',
                paywallActive: false,
                requirePhotoPod: true,
                requireSignaturePod: true,
                autoAssignZone: true,
                codAutoReconciliation: true
            }) : undefined,
            fallbackPricing: rawSettings.fallbackPricing || {
                enabled: true,
                economyRateCardId: 'FALLBACK_ECONOMY_GCC',
                aramexRateCardId: 'FALLBACK_ARAMEX_GCC',
                dhlRateCardId: 'FALLBACK_DHL_EXPORT',
                triggerOnZeroRate: true,
                triggerOnCarrierError: true,
                applyMarkupToFallback: false
            }
        };

        if (isSuperAdmin) {
            sanitized.whatsapp.phoneNumberId = rawSettings.whatsapp?.phoneNumberId;
            sanitized.whatsapp.businessAccountId = rawSettings.whatsapp?.businessAccountId;
            sanitized.whatsapp.hasAccessToken = Boolean(rawSettings.whatsapp?.accessToken);
            sanitized.whatsapp.hasAppSecret = Boolean(rawSettings.whatsapp?.metaAppSecret);
        }

        res.status(200).json({
            success: true,
            data: sanitized
        });
    } catch (err) {
        return handleControllerError(res, err, 'Get system settings');
    }
};

/**
 * PATCH /api/settings/system
 * Update system settings (Superadmin only)
 */
exports.updateSystemSettings = async (req, res) => {
    try {
        const updates = req.body;
        const updated = updateSystemSettings(updates);
        if (updates?.phenixSync?.autoSyncEnabled) {
            const phenixSyncCron = require('../services/phenixSyncCron.service');
            setImmediate(() => {
                phenixSyncCron.checkAndRun({ force: true }).catch(() => {});
            });
        }
        res.status(200).json({
            success: true,
            data: updated,
            message: 'System settings updated successfully'
        });
    } catch (err) {
        return handleControllerError(res, err, 'Update system settings');
    }
};

const CARRIER_ENV_KEY_MAP = {
    OTE: 'OTE',
    OTE_UAE: 'OTE',
    LOGESTECHS: 'OTE',
    OTE_KW: 'OTE_KW',
    OTEKW: 'OTE_KW',
    LOGESTECHS_KW: 'OTE_KW',
    ARAMEX: 'ARAMEX',
    ARM: 'ARAMEX',
    DGR2: 'DGR2',
    DHL2: 'DGR2',
    SMSA: 'SMSA',
    FEDEX: 'FEDEX',
    DGR: 'DHL',
    DHL: 'DHL'
};

/**
 * POST /api/settings/system/test-carrier
 * Test carrier API connection (Superadmin & Staff only)
 */
exports.testCarrierConnection = async (req, res) => {
    const { carrierCode = 'DGR', environment: reqEnv } = req.body;
    const startTime = Date.now();
    try {
        const settings = getSystemSettings();
        const normalizedCode = String(carrierCode || '').toUpperCase();
        const envKey = CARRIER_ENV_KEY_MAP[normalizedCode] || 'DHL';
        const activeEnv = reqEnv
            || settings.carrierEnvironments?.[envKey]
            || (envKey === 'OTE_KW' ? 'production' : (envKey === 'OTE' ? 'test' : (settings.carrierEnvironments?.DHL || 'test')));

        const CarrierFactory = require('../services/CarrierFactory');
        const isTest = activeEnv === 'test';
        const adapter = CarrierFactory.getAdapter(carrierCode, { isTest, environment: activeEnv });

        let pingResult = { success: true, message: 'Connection healthy' };

        if (normalizedCode === 'DGR' || normalizedCode === 'DHL' || normalizedCode === 'DGR2' || normalizedCode === 'DHL2') {
            // Ping DHL rates
            const d = new Date();
            d.setDate(d.getDate() + 2);
            const plannedDate = `${d.toISOString().split('T')[0]}T10:00:00GMT+03:00`;
            const quotes = await adapter.getRates({
                sender: { postalCode: '00000', cityName: 'KUWAIT', countryCode: 'KW', streetLines: ['Shuwaikh'] },
                receiver: { postalCode: '00000', cityName: 'Dubai', countryCode: 'AE', streetLines: ['Business Bay'] },
                parcels: [{ weight: 1, length: 10, width: 10, height: 10 }],
                plannedShippingDateAndTime: plannedDate,
                currency: 'KWD'
            });
            pingResult = {
                success: true,
                message: `DHL connected successfully (${quotes.length} service options retrieved)`,
                sampleServices: quotes.map(q => q.serviceName || q.serviceCode)
            };
        } else if (['OTE', 'OTE_KW', 'LOGESTECHS', 'LOGESTECHS_KW'].includes(normalizedCode)) {
            pingResult = {
                success: true,
                message: `${normalizedCode === 'OTE_KW' ? 'OTE KW' : 'OTE UAE'} / LogesTechs client ready`
            };
        }

        const latencyMs = Date.now() - startTime;
        res.status(200).json({
            success: true,
            carrierCode,
            environment: activeEnv,
            latencyMs,
            ...pingResult
        });
    } catch (err) {
        const latencyMs = Date.now() - startTime;
        logger.error(`Carrier ${carrierCode} test connection failed:`, err.message);
        res.status(200).json({
            success: false,
            carrierCode,
            latencyMs,
            error: err.message || 'Carrier connection test failed'
        });
    }
};

/**
 * GET /api/settings/rate-cards
 * Retrieve available carrier contract rate cards
 */
exports.getRateCards = async (req, res) => {
    try {
        const RateCardService = require('../services/RateCardService');
        const carrierCode = req.query.carrierCode;
        const cards = RateCardService.listRateCards(carrierCode);
        return res.status(200).json({ success: true, data: cards });
    } catch (err) {
        return handleControllerError(res, err, 'Get rate cards');
    }
};

/**
 * GET /api/settings/rate-cards/sample-template
 * Download ready-to-use sample .xlsx template for rate cards
 */
exports.downloadSampleTemplate = async (req, res) => {
    try {
        const path = require('path');
        const fs = require('fs');
        const templatePath = path.join(__dirname, '../constants/rateCards/templates/rate_card_template_sample.xlsx');
        if (!fs.existsSync(templatePath)) {
            return res.status(404).json({ success: false, error: 'Sample template file not found' });
        }
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="target_rate_card_sample_template.xlsx"');
        const fileStream = fs.createReadStream(templatePath);
        fileStream.pipe(res);
    } catch (err) {
        return handleControllerError(res, err, 'Download sample template');
    }
};

/**
 * GET /api/settings/rate-cards/:id
 * Retrieve full rate card matrix and details
 */
exports.getRateCardDetails = async (req, res) => {
    try {
        const RateCardService = require('../services/RateCardService');
        const card = RateCardService.getRateCard(req.params.id);
        if (!card) {
            return res.status(404).json({ success: false, error: `Rate card '${req.params.id}' not found` });
        }
        return res.status(200).json({ success: true, data: card });
    } catch (err) {
        return handleControllerError(res, err, 'Get rate card details');
    }
};

/**
 * POST /api/settings/rate-cards/upload
 * Upload and parse Excel .xlsx rate card
 */
exports.uploadRateCard = async (req, res) => {
    try {
        const { id, name, carrierCode = 'DGR', currency = 'KWD', pricingMode = 'SELLING_PRICE', fileBase64 } = req.body || {};

        if (!id || !name || !fileBase64) {
            return res.status(400).json({
                success: false,
                error: 'Card ID, display name, and Excel file content (base64) are required.'
            });
        }

        const cleanId = String(id).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
        if (!cleanId) {
            return res.status(400).json({ success: false, error: 'Invalid card ID' });
        }

        const RateCardService = require('../services/RateCardService');
        const result = await RateCardService.importRateCardFromBase64({
            id: cleanId,
            name: String(name).trim(),
            carrierCode: String(carrierCode || 'DGR').trim().toUpperCase(),
            currency: String(currency || 'KWD').trim().toUpperCase(),
            pricingMode: pricingMode === 'BASE_COST' ? 'BASE_COST' : 'SELLING_PRICE',
            fileBase64
        });

        return res.status(201).json({
            success: true,
            data: result,
            message: `Rate card '${cleanId}' imported successfully!`
        });
    } catch (err) {
        logger.error('Error uploading rate card:', err);
        return res.status(500).json({ success: false, error: err.message || 'Failed to upload rate card' });
    }
};

/**
 * DELETE /api/settings/rate-cards/:id
 * Delete a custom rate card
 */
exports.deleteRateCard = async (req, res) => {
    try {
        const { id } = req.params;
        const RateCardService = require('../services/RateCardService');
        RateCardService.deleteRateCard(id);
        return res.status(200).json({
            success: true,
            message: `Rate card '${id}' deleted successfully`
        });
    } catch (err) {
        logger.error('Error deleting rate card:', err);
        return res.status(400).json({ success: false, error: err.message || 'Failed to delete rate card' });
    }
};

/**
 * GET /api/settings/system/diagnostics
 * View recent shipment & carrier diagnostic attempts (Staff & Admin)
 */
exports.getSystemDiagnostics = async (req, res) => {
    try {
        const diagnosticAttemptLog = require('../services/diagnosticAttemptLog.service');
        const { limit = 50, carrierCode, action, status, trackingNumber } = req.query;
        const attempts = await diagnosticAttemptLog.getRecentAttempts({
            limit,
            carrierCode,
            action,
            status,
            trackingNumber
        });
        return res.status(200).json({
            success: true,
            count: attempts.length,
            data: attempts
        });
    } catch (err) {
        return handleControllerError(res, err, 'Get system diagnostics');
    }
};

function handleWhatsAppSettingsError(res, err, context) {
    const status = err?.statusCode || err?.status;
    if (status === 409 || err?.code === 'VERSION_CONFLICT') {
        return res.status(409).json({
            success: false,
            error: err.message || 'Configuration version conflict',
            code: err.code || 'VERSION_CONFLICT',
            currentVersion: err.currentVersion
        });
    }
    if (status === 400) {
        return res.status(400).json({
            success: false,
            error: err.message || 'Invalid WhatsApp settings payload',
            code: err.code || 'VALIDATION_ERROR'
        });
    }
    return handleControllerError(res, err, context);
}

function extractActorMeta(req, body = {}) {
    return {
        actorId: req.user?.id ? String(req.user.id) : null,
        actorName: req.user?.name || req.user?.email || null,
        expectedVersion: body.expectedVersion !== undefined ? body.expectedVersion : body.config?.expectedVersion,
        changeSummary: body.changeSummary || body.config?.changeSummary || undefined
    };
}

function buildWhatsAppSettingsPayload(config) {
    const normalizedRules = config?.normalizedRules || config?.rules || [];
    return {
        success: true,
        config,
        version: config?.version || 1,
        rules: normalizedRules,
        normalizedRules,
        legacyConflicts: config?.legacyConflicts || [],
        operationalPolicies: {
            defaultLanguage: config?.defaultLanguage || 'en_US',
            repetitionConfig: config?.repetitionConfig || null,
            retentionDays: config?.retentionDays ?? 365,
            autoDeleteEnabled: Boolean(config?.autoDeleteEnabled),
            overdueQueueThresholdMinutes: config?.overdueQueueThresholdMinutes ?? 15,
            missingReceiptThresholdMinutes: config?.missingReceiptThresholdMinutes ?? 60,
            staffActionsPolicy: config?.staffActionsPolicy || null,
            authOtpPolicy: config?.authOtpPolicy || null,
            billingPolicy: config?.billingPolicy || null,
            supportPolicy: config?.supportPolicy || null
        },
        lastCheck: {
            checkedAt: config?.updatedAt || null,
            updatedById: config?.updatedById || null,
            version: config?.version || 1,
            envStatus: config?.envStatus || null
        }
    };
}

/**
 * GET /api/settings/whatsapp
 * Admin-only: retrieve WhatsApp configuration with masked secrets, version,
 * normalized rules, legacy conflicts, operational policies, and last check metadata.
 */
exports.getWhatsAppSettings = async (req, res) => {
    try {
        const whatsAppConfigService = require('../services/whatsAppConfig.service');
        const config = await whatsAppConfigService.getConfig({ internal: false });
        return res.status(200).json(buildWhatsAppSettingsPayload(config));
    } catch (err) {
        return handleWhatsAppSettingsError(res, err, 'Get WhatsApp settings');
    }
};

/**
 * PUT /api/settings/whatsapp
 * Admin-only: update WhatsApp configuration with optimistic concurrency (expectedVersion)
 * and redacted revision tracking.
 */
exports.updateWhatsAppSettings = async (req, res) => {
    try {
        const whatsAppConfigService = require('../services/whatsAppConfig.service');
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const actorMeta = extractActorMeta(req, body);

        const hasExplicitConfig = body.config && typeof body.config === 'object' && !Array.isArray(body.config);
        const flatKeys = Object.keys(body).filter(k => !['rules', 'expectedVersion', 'changeSummary', 'config'].includes(k));
        const configUpdates = hasExplicitConfig
            ? body.config
            : (flatKeys.length > 0 ? body : null);

        let updatedConfig = null;
        if (configUpdates) {
            updatedConfig = await whatsAppConfigService.updateConfig(configUpdates, actorMeta);
        }

        let updatedRules = null;
        if (Array.isArray(body.rules)) {
            const ruleMeta = {
                ...actorMeta,
                expectedVersion: updatedConfig ? updatedConfig.version : actorMeta.expectedVersion
            };
            updatedRules = await whatsAppConfigService.updateRules(body.rules, ruleMeta);
        }

        const freshConfig = await whatsAppConfigService.getConfig({ internal: false });
        const payload = buildWhatsAppSettingsPayload(freshConfig);
        if (updatedRules) {
            payload.rules = updatedRules;
            payload.normalizedRules = updatedRules;
        }
        return res.status(200).json(payload);
    } catch (err) {
        return handleWhatsAppSettingsError(res, err, 'Update WhatsApp settings');
    }
};

/**
 * PUT /api/settings/whatsapp/rules
 * Admin-only: validate template compatibility & variable mappings, resolve legacy alias
 * conflicts preserving disabled, update rules with optimistic concurrency, and record revision.
 */
exports.updateWhatsAppRules = async (req, res) => {
    try {
        const whatsAppConfigService = require('../services/whatsAppConfig.service');
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const rules = Array.isArray(req.body) ? req.body : body.rules;

        if (!Array.isArray(rules)) {
            return res.status(400).json({
                success: false,
                error: 'Rules payload must be an array.',
                code: 'INVALID_RULES_PAYLOAD'
            });
        }

        const actorMeta = extractActorMeta(req, body);
        const updatedRules = await whatsAppConfigService.updateRules(rules, actorMeta);
        const freshConfig = await whatsAppConfigService.getConfig({ internal: false });

        return res.status(200).json({
            success: true,
            version: freshConfig?.version || 1,
            rules: updatedRules,
            normalizedRules: updatedRules,
            legacyConflicts: freshConfig?.legacyConflicts || []
        });
    } catch (err) {
        return handleWhatsAppSettingsError(res, err, 'Update WhatsApp rules');
    }
};

/**
 * GET /api/settings/whatsapp/revisions
 * Admin-only: return WhatsApp configuration & rule change history.
 */
exports.getWhatsAppRevisions = async (req, res) => {
    try {
        const whatsAppConfigService = require('../services/whatsAppConfig.service');
        const limit = req.query?.limit ? parseInt(String(req.query.limit), 10) : 25;
        const revisions = await whatsAppConfigService.getConfigRevisions(limit);
        return res.status(200).json({
            success: true,
            count: revisions.length,
            revisions
        });
    } catch (err) {
        return handleWhatsAppSettingsError(res, err, 'Get WhatsApp revisions');
    }
};

/**
 * GET /api/settings/whatsapp/templates
 * Admin-only: return approved templates with status, language, body, buttons,
 * required variables, and workflow compatibility.
 */
exports.getWhatsAppTemplates = async (req, res) => {
    try {
        const whatsAppConfigService = require('../services/whatsAppConfig.service');
        const templates = await whatsAppConfigService.listApprovedTemplates();
        return res.status(200).json({
            success: true,
            count: templates.length,
            templates
        });
    } catch (err) {
        return handleWhatsAppSettingsError(res, err, 'Get WhatsApp templates');
    }
};

/**
 * POST /api/settings/whatsapp/validate-credentials
 * Admin-only: run read-only credential/sender check without sending any customer message.
 */
exports.validateWhatsAppCredentials = async (req, res) => {
    try {
        const whatsAppConfigService = require('../services/whatsAppConfig.service');
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const override = body.config && typeof body.config === 'object'
            ? body.config
            : (Object.keys(body).length > 0 ? body : null);

        const result = await whatsAppConfigService.validateCredentials(override);
        return res.status(200).json({
            success: true,
            ...result
        });
    } catch (err) {
        return handleWhatsAppSettingsError(res, err, 'Validate WhatsApp credentials');
    }
};

/**
 * POST /api/settings/whatsapp/preview-policy
 * Admin-only: evaluate effective policy preview for a selected shipment & event.
 */
exports.previewWhatsAppPolicy = async (req, res) => {
    try {
        const whatsappPolicyEngineService = require('../services/whatsappPolicyEngine.service');
        const {
            shipmentId = null,
            trackingNumber = null,
            organizationId = null,
            billingContext = null,
            eventType = 'shipment_created',
            recipientRole = 'sender',
            category = null,
            messageAction = null,
            language = null,
            templateName = null
        } = req.body || {};

        const preview = await whatsappPolicyEngineService.previewEffectivePolicy({
            shipmentId,
            trackingNumber,
            organizationId,
            billingContext,
            eventType,
            recipientRole,
            category,
            messageAction,
            language,
            templateName
        });

        return res.status(200).json({
            success: true,
            preview
        });
    } catch (err) {
        return handleWhatsAppSettingsError(res, err, 'Preview WhatsApp policy');
    }
};


