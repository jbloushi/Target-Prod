const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');

// Resolve relative to the backend installation, not the PM2/current working
// directory. PM2 cluster workers must read and write the same settings file.
const SETTINGS_FILE_PATH = process.env.SYSTEM_SETTINGS_FILE || path.resolve(__dirname, '../../data/system_settings.json');

const DEFAULT_SETTINGS = {
    carrierBranding: {
        INTERNAL: {
            name: 'Target Local Fleet',
            description: 'Same-day and next-day local courier delivery within Kuwait',
            badge: 'Local Fleet',
            active: true
        },
        DGR: {
            name: 'Target International Air (DGR)',
            description: 'Worldwide express air freight with dangerous goods certification',
            badge: 'Global Air',
            active: true
        },
        DGR2: {
            name: 'Target International Air (DHL)',
            description: 'DHL Express account for international air freight',
            badge: 'DHL Express',
            active: true
        },
        OTE: {
            name: 'Target GCC Express - UAE (OTE UAE)',
            description: 'Cross-border road & express distribution across GCC states (UAE account)',
            badge: 'OTE UAE',
            active: true
        },
        OTE_KW: {
            name: 'Target GCC Express - Kuwait (OTE KW)',
            description: 'Cross-border road & express distribution across GCC states (Kuwait account)',
            badge: 'OTE KW',
            active: true
        },
        SMSA: {
            name: 'Target KSA Express (SMSA)',
            description: 'Saudi Arabia domestic and cross-border e-commerce parcels',
            badge: 'KSA Express',
            active: true
        },
        ARAMEX: {
            name: 'Target Regional Express (Aramex)',
            description: 'Middle East regional parcels and express courier',
            badge: 'Regional',
            active: true
        }
    },
    weightDiscrepancy: {
        policy: 'auto_bill', // 'auto_bill' | 'require_approval'
        thresholdPercent: 10,
        notifyMerchantOnDiscrepancy: true
    },
    carrierEnvironments: {
        DHL: 'test', // 'test' | 'production'
        DGR2: 'test', // 'test' | 'production'
        OTE: 'test', // 'test' | 'production'
        OTE_KW: 'production', // 'test' | 'production'
        SMSA: 'test', // 'test' | 'production'
        ARAMEX: 'test' // 'test' | 'production'
    },
    whatsapp: {
        enabled: true,
        provider: 'CHATWOOT', // 'CHATWOOT' | 'META' | 'EVOLUTION' | 'MOCK'
        fallbackProvider: 'META',
        serviceUrl: process.env.WHATSAPP_SERVICE_URL || 'https://msg.target-kw.com',
        phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
        businessAccountId: process.env.WHATSAPP_WABA_ID || '',
        accessToken: process.env.WHATSAPP_ACCESS_TOKEN || '',
        webhookVerifyToken: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || '',
        metaAppId: process.env.WHATSAPP_META_APP_ID || '',
        metaAppSecret: process.env.WHATSAPP_META_APP_SECRET || '',
        evolutionUrl: process.env.WHATSAPP_EVOLUTION_URL || 'https://evo.mawthook.io',
        evolutionInstance: process.env.WHATSAPP_EVOLUTION_INSTANCE || '',
        evolutionApiKey: process.env.WHATSAPP_EVOLUTION_API_KEY || ''
    },
    phenixSync: {
        autoSyncEnabled: true,
        intervalMinutes: 15,
        carrier: 'ALL',
        daysBack: 3,
        sendWhatsApp: true,
        onlyComplete: true,
        lastAutoSyncAt: null,
        lastAutoSyncStatus: null,
        lastAutoSyncSummary: null
    },
    ottu: {
        enabled: true,
        domain: process.env.OTTU_DOMAIN || 'target.ottu.com',
        apiKey: process.env.OTTU_API_KEY || '',
        pgCodes: ['knet', 'apple-pay', 'mpgs'],
        mode: process.env.OTTU_MODE || 'production'
    },
    fleet: {
        enabled: true,
        mode: 'internal_only', // 'internal_only' | 'saas_monetized' | 'disabled'
        paywallActive: false, // Set to true to enforce paywall on non-admins
        requirePhotoPod: true,
        requireSignaturePod: true,
        autoAssignZone: true,
        codAutoReconciliation: true,
        maxActiveRunsPerDriver: 2
    },
    fallbackPricing: {
        enabled: true,
        economyRateCardId: 'FALLBACK_ECONOMY_GCC',
        aramexRateCardId: 'FALLBACK_ARAMEX_GCC',
        dhlRateCardId: 'FALLBACK_DHL_EXPORT',
        triggerOnZeroRate: true,
        triggerOnCarrierError: true,
        applyMarkupToFallback: false
    }
};

function ensureDataDir() {
    const dir = path.dirname(SETTINGS_FILE_PATH);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

let settingsCache = null;
let settingsCacheMtimeMs = null;

function mergeWithDefaults(parsed = {}) {
    return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        carrierBranding: {
            ...DEFAULT_SETTINGS.carrierBranding,
            ...(parsed.carrierBranding || {})
        },
        weightDiscrepancy: {
            ...DEFAULT_SETTINGS.weightDiscrepancy,
            ...(parsed.weightDiscrepancy || {})
        },
        carrierEnvironments: {
            ...DEFAULT_SETTINGS.carrierEnvironments,
            ...(parsed.carrierEnvironments || {})
        },
        whatsapp: {
            ...DEFAULT_SETTINGS.whatsapp,
            ...Object.fromEntries(
                Object.entries(parsed.whatsapp || {}).filter(([, val]) => val !== '' && val !== null && val !== undefined)
            )
        },
        phenixSync: {
            ...DEFAULT_SETTINGS.phenixSync,
            ...(parsed.phenixSync || {})
        },
        ottu: {
            ...DEFAULT_SETTINGS.ottu,
            ...(parsed.ottu || {})
        },
        fleet: {
            ...DEFAULT_SETTINGS.fleet,
            ...(parsed.fleet || {})
        },
        fallbackPricing: {
            ...DEFAULT_SETTINGS.fallbackPricing,
            ...(parsed.fallbackPricing || {})
        }
    };
}

function getSystemSettings() {
    try {
        if (settingsCache && settingsCacheMtimeMs !== null) {
            try {
                const stat = fs.statSync(SETTINGS_FILE_PATH);
                if (stat.mtimeMs === settingsCacheMtimeMs) {
                    return settingsCache;
                }
            } catch (statErr) {
                if (statErr.code !== 'ENOENT') throw statErr;
                settingsCache = null;
                settingsCacheMtimeMs = null;
            }
        }
        ensureDataDir();
        if (!fs.existsSync(SETTINGS_FILE_PATH)) {
            fs.writeFileSync(SETTINGS_FILE_PATH, JSON.stringify(DEFAULT_SETTINGS, null, 2), 'utf8');
            const stat = fs.statSync(SETTINGS_FILE_PATH);
            settingsCache = DEFAULT_SETTINGS;
            settingsCacheMtimeMs = stat.mtimeMs;
            return DEFAULT_SETTINGS;
        }
        const stat = fs.statSync(SETTINGS_FILE_PATH);
        const data = fs.readFileSync(SETTINGS_FILE_PATH, 'utf8');
        const parsed = JSON.parse(data);
        const merged = mergeWithDefaults(parsed);
        settingsCache = merged;
        settingsCacheMtimeMs = stat.mtimeMs;
        return merged;
    } catch (err) {
        logger.error('Error reading system settings file, using defaults:', err);
        return DEFAULT_SETTINGS;
    }
}

function invalidateSystemSettingsCache() {
    settingsCache = null;
    settingsCacheMtimeMs = null;
}

function updateSystemSettings(updates) {
    try {
        ensureDataDir();
        const current = getSystemSettings();
        const next = {
            ...current,
            ...updates,
            carrierBranding: {
                ...current.carrierBranding,
                ...(updates.carrierBranding || {})
            },
            weightDiscrepancy: {
                ...current.weightDiscrepancy,
                ...(updates.weightDiscrepancy || {})
            },
            carrierEnvironments: {
                ...current.carrierEnvironments,
                ...(updates.carrierEnvironments || {})
            },
            whatsapp: {
                ...current.whatsapp,
                ...(updates.whatsapp || {})
            },
            phenixSync: {
                ...current.phenixSync,
                ...(updates.phenixSync || {})
            },
            ottu: {
                ...current.ottu,
                ...(updates.ottu || {})
            },
            fleet: {
                ...current.fleet,
                ...(updates.fleet || {})
            },
            fallbackPricing: {
                ...(current.fallbackPricing || DEFAULT_SETTINGS.fallbackPricing),
                ...(updates.fallbackPricing || {})
            }
        };
        fs.writeFileSync(SETTINGS_FILE_PATH, JSON.stringify(next, null, 2), 'utf8');
        try {
            const stat = fs.statSync(SETTINGS_FILE_PATH);
            settingsCache = mergeWithDefaults(next);
            settingsCacheMtimeMs = stat.mtimeMs;
        } catch (_) {
            invalidateSystemSettingsCache();
        }
        logger.info('System settings successfully updated');
        return next;
    } catch (err) {
        logger.error('Error saving system settings file:', err);
        throw err;
    }
}

module.exports = {
    DEFAULT_SETTINGS,
    getSystemSettings,
    updateSystemSettings,
    invalidateSystemSettingsCache
};
