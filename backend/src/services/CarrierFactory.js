const DgrAdapter = require('../adapters/DgrAdapter');
const FedexAdapter = require('../adapters/FedexAdapter');
const AramexAdapter = require('../adapters/AramexAdapter');
const LogesTechsAdapter = require('../adapters/LogesTechsAdapter');
const InternalAdapter = require('../adapters/InternalAdapter');
const SmsaAdapter = require('../adapters/SmsaAdapter');

const INTERNAL_CAPABILITIES = InternalAdapter.capabilities;

const EXTERNAL_CAPABILITIES = (code) => ({
    code,
    supportsBooking: true,
    supportsRating: true,
    supportsTracking: true,
    supportsCancellation: false,
    supportsLabelGeneration: true,
    supportsExternalApi: true,
    supportsConversionTarget: ['DGR', 'DGR2', 'OTE', 'OTE_KW', 'FEDEX', 'ARAMEX', 'SMSA'].includes(String(code || '').toUpperCase())
});

const CARRIER_REGISTRY = [
    {
        code: 'INTERNAL',
        name: 'Internal',
        active: true,
        trackingPrefix: 'TGR',
        defaultServiceCode: 'STD',
        capabilities: {
            ...INTERNAL_CAPABILITIES,
            supportsConversionTarget: false
        }
    },
    {
        code: 'DGR',
        name: 'DGR',
        active: true,
        trackingPrefix: 'DGR',
        defaultServiceCode: 'P',
        capabilities: EXTERNAL_CAPABILITIES('DGR')
    },
    {
        code: 'DGR2',
        name: 'DHL',
        active: true,
        trackingPrefix: 'DGR2',
        defaultServiceCode: 'P',
        capabilities: EXTERNAL_CAPABILITIES('DGR2')
    },
    {
        code: 'FEDEX',
        name: 'FedEx Express',
        active: true,
        trackingPrefix: 'FED',
        defaultServiceCode: 'FEDEX_INTERNATIONAL_PRIORITY',
        capabilities: EXTERNAL_CAPABILITIES('FEDEX')
    },
    {
        code: 'ARAMEX',
        name: 'Aramex',
        active: true,
        trackingPrefix: 'ARA',
        defaultServiceCode: 'PPX',
        capabilities: EXTERNAL_CAPABILITIES('ARAMEX')
    },
    {
        code: 'SMSA',
        name: 'SMSA Express',
        active: true,
        trackingPrefix: 'SMSA',
        defaultServiceCode: 'DLV',
        capabilities: { ...EXTERNAL_CAPABILITIES('SMSA') }
    },
    {
        code: 'OTE',
        name: 'OTE UAE',
        active: true,
        trackingPrefix: 'TRG',
        defaultServiceCode: 'STD',
        capabilities: EXTERNAL_CAPABILITIES('OTE')
    },
    {
        code: 'OTE_KW',
        name: 'OTE KW',
        active: true,
        trackingPrefix: 'TRG',
        defaultServiceCode: 'STD',
        capabilities: EXTERNAL_CAPABILITIES('OTE_KW')
    },
    {
        code: 'UPS',
        name: 'UPS',
        active: false,
        trackingPrefix: 'UPS',
        defaultServiceCode: null,
        capabilities: {
            code: 'UPS',
            supportsBooking: false,
            supportsRating: false,
            supportsTracking: false,
            supportsCancellation: false,
            supportsLabelGeneration: false,
            supportsExternalApi: true,
            supportsConversionTarget: false
        }
    }
];

const normalizeCarrierCode = (carrierCode) => {
    const code = String(carrierCode || 'DGR').toUpperCase();
    if (code === 'DHL') return 'DGR';
    if (code === 'DHL2' || code === 'DHL_2' || code === 'DGR_2') return 'DGR2';
    if (code === 'FDX') return 'FEDEX';
    if (code === 'ARM') return 'ARAMEX';
    if (code === 'LOGESTECHS' || code === 'OTE_UAE') return 'OTE';
    if (code === 'LOGESTECHS_KW' || code === 'OTEKW') return 'OTE_KW';
    if (code === 'SMSA' || code === 'SMSAEXPRESS' || code === 'SMSA_EXPRESS') return 'SMSA';
    if (code === 'MAN' || code === 'MANUAL') return 'INTERNAL';
    return code;
};

/**
 * Factory class to get the appropriate carrier adapter
 */
class CarrierFactory {
    static normalizeCarrierCode(carrierCode) {
        return normalizeCarrierCode(carrierCode);
    }

    /**
     * List of carriers that have active implementations.
     */
    static getAvailableCarriers() {
        let branding = {};
        try {
            const { getSystemSettings } = require('./systemSettings.service');
            branding = getSystemSettings()?.carrierBranding || {};
        } catch {
            // fallback gracefully to hardcoded names
        }

        return CARRIER_REGISTRY.map((carrier) => {
            const custom = branding[carrier.code];
            return {
                ...carrier,
                name: custom?.name || carrier.name,
                description: custom?.description || carrier.description,
                badge: custom?.badge || null,
                active: custom?.active !== undefined ? custom.active : carrier.active,
                capabilities: { ...carrier.capabilities }
            };
        });
    }

    static getCarrierMetadata(carrierCode) {
        const normalizedCode = normalizeCarrierCode(carrierCode);
        const metadata = CARRIER_REGISTRY.find((carrier) => carrier.code === normalizedCode);
        if (!metadata) return null;
        return {
            ...metadata,
            capabilities: { ...metadata.capabilities }
        };
    }

    static getCarrierCapabilities(carrierCode) {
        return this.getCarrierMetadata(carrierCode)?.capabilities || null;
    }

    /**
     * Get a carrier adapter instance
     * @param {string} carrierCode - 'DGR', 'ARAMEX', 'FEDEX', 'UPS' (Case insensitive)
     * @param {Object} config - Optional configuration overrides
     * @returns {Object} Carrier Adapter Instance
     */
    static getAdapter(carrierCode, config = {}) {
        const code = normalizeCarrierCode(carrierCode);
        const isTestExplicit = config.isTest === true || config.environment === 'test';
        const isProductionExplicit = config.isTest === false || config.environment === 'production';
        
        let resolvedEnv = isTestExplicit ? 'test' : 'production';
        if (!isTestExplicit && !isProductionExplicit) {
            try {
                const { getSystemSettings } = require('./systemSettings.service');
                const carrierEnvs = getSystemSettings()?.carrierEnvironments;
                const envForCarrier = code === 'OTE_KW'
                    ? (carrierEnvs?.OTE_KW || 'production')
                    : (code === 'OTE' || code === 'LOGESTECHS')
                        ? carrierEnvs?.OTE
                        : (code === 'SMSA'
                            ? (carrierEnvs?.SMSA || carrierEnvs?.DHL)
                            : (code === 'ARAMEX'
                                ? (carrierEnvs?.ARAMEX || carrierEnvs?.DHL)
                                : (code === 'DGR2' ? (carrierEnvs?.DGR2 || carrierEnvs?.DHL) : carrierEnvs?.DHL)));
                if (envForCarrier) resolvedEnv = envForCarrier;
            } catch {
                // fallback to production
            }
        }

        const isTest = resolvedEnv === 'test';
        const environment = resolvedEnv;
        const resolvedConfig = { isTest, environment, ...config };

        switch (code) {
            case 'INTERNAL':
                return new InternalAdapter(resolvedConfig);

            case 'DGR':
                return new DgrAdapter(resolvedConfig);

            case 'DGR2': {
                const {
                    dhl2ApiKey,
                    dhl2ApiSecret,
                    dhl2AccountNumber,
                    dhl2ApiUrl,
                    dhl2TestApiKey,
                    dhl2TestApiSecret,
                    dhl2TestAccountNumber,
                    dhl2TestApiUrl
                } = require('../config/config');
                return new DgrAdapter({
                    ...resolvedConfig,
                    carrierCode: 'DGR2',
                    apiKey: resolvedConfig.apiKey || (isTest ? dhl2TestApiKey : dhl2ApiKey),
                    apiSecret: resolvedConfig.apiSecret || (isTest ? dhl2TestApiSecret : dhl2ApiSecret),
                    accountNumber: resolvedConfig.accountNumber || (isTest ? dhl2TestAccountNumber : dhl2AccountNumber),
                    baseUrl: resolvedConfig.baseUrl || (isTest ? dhl2TestApiUrl : dhl2ApiUrl)
                });
            }

            case 'ARAMEX':
                return new AramexAdapter(resolvedConfig);

            case 'SMSA':
                return new SmsaAdapter(resolvedConfig);

            case 'OTE':
                return new LogesTechsAdapter({ ...resolvedConfig, carrierCode: 'OTE', name: 'OTE UAE' });

            case 'OTE_KW': {
                const { logesTechsKwCompanyId } = require('../config/config');
                return new LogesTechsAdapter({
                    ...resolvedConfig,
                    carrierCode: 'OTE_KW',
                    name: 'OTE KW',
                    companyId: resolvedConfig.companyId || logesTechsKwCompanyId
                });
            }

            case 'FEDEX':
                return new FedexAdapter(resolvedConfig);

            case 'UPS':
                throw new Error('UPS integration not yet implemented');

            default:
                throw new Error(`Carrier '${carrierCode}' not supported`);
        }
    }
}

module.exports = CarrierFactory;
