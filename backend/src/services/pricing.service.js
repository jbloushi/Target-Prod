/**
 * Module: PricingService
 * Objective: Centralized financial logic for markup calculation, price validation, and secure snapshotting.
 * Linked Constitution Section: 6 (Financial Ledger & Pricing Model) & 11 (Risk Areas - Floating Point Math)
 */

const logger = require('../utils/logger');
const { Decimal } = require('decimal.js');
const crypto = require('crypto');
const { evaluate } = require('mathjs');

class PricingService {
    static resolveCarrierPricingPolicy(user, carrierCode, fallbackCurrency = 'KWD') {
        const normalizedCarrier = String(carrierCode || '').toUpperCase();

        // 1 & 2. DB-backed RateCardAssignment (User assignment overrides Organization assignment completely)
        try {
            const RateCardService = require('./RateCardService');
            const assignedCard = RateCardService.getAssignedCardForUser?.(user?.id, user?.organizationId);
            if (assignedCard) {
                const matchedSection = RateCardService.getRateCard(assignedCard.id, normalizedCarrier);
                if (matchedSection) {
                    return {
                        fixedFee: null,
                        currency: String(assignedCard.currency || fallbackCurrency || 'KWD').trim().toUpperCase().substring(0, 3),
                        rateCardId: String(assignedCard.code || assignedCard.id).trim().toUpperCase(),
                        pricingModel: 'RATE_CARD',
                    };
                }
                // Chosen card lacks this carrier path -> do not fall back to org or legacy; use standard/fallback
                const isOtePath = normalizedCarrier === 'OTE' || normalizedCarrier === 'OTE_KW';
                return {
                    fixedFee: isOtePath ? 25 : null,
                    currency: String(fallbackCurrency || 'KWD').trim().toUpperCase().substring(0, 3),
                    pricingModel: isOtePath ? 'FIXED_FEE' : 'STANDARD',
                };
            }
        } catch (_) {}

        // 3. Legacy per-user pricingByCarrier / agentPolicy.carrierPricing
        const carrierConfigPricing = user?.carrierConfig?.pricingByCarrier || {};
        const agentPolicyPricing = user?.agentPolicy?.carrierPricing || {};
        const byCarrier = {
            ...agentPolicyPricing,
            ...carrierConfigPricing
        };
        const carrierPolicy = byCarrier?.[normalizedCarrier] || {};

        const defaultPolicy = (normalizedCarrier === 'OTE' || normalizedCarrier === 'OTE_KW')
            ? { pricingModel: 'FIXED_FEE', fixedFee: 25, currency: 'KWD' }
            : { pricingModel: 'STANDARD', fixedFee: null, currency: fallbackCurrency || 'KWD' };

        const rateCardId = carrierPolicy.rateCardId ? String(carrierPolicy.rateCardId).trim().toUpperCase() : null;
        const pricingModel = carrierPolicy.pricingModel
            || (rateCardId ? 'RATE_CARD' : (carrierPolicy.fixedFee !== undefined && carrierPolicy.fixedFee !== null ? 'FIXED_FEE' : defaultPolicy.pricingModel));

        const hasFixedFee = carrierPolicy.fixedFee !== undefined && carrierPolicy.fixedFee !== null && carrierPolicy.fixedFee !== '';
        const parsedFixedFee = hasFixedFee ? Number(carrierPolicy.fixedFee) : NaN;
        const fixedFee = Number.isFinite(parsedFixedFee) && parsedFixedFee >= 0
            ? parsedFixedFee
            : defaultPolicy.fixedFee;

        const policyCurrency = String(carrierPolicy.currency || defaultPolicy.currency || fallbackCurrency || 'KWD')
            .trim()
            .toUpperCase()
            .substring(0, 3);

        const res = {
            fixedFee,
            currency: policyCurrency || 'KWD'
        };

        if (rateCardId) {
            res.rateCardId = rateCardId;
            res.pricingModel = 'RATE_CARD';
        } else if (carrierPolicy.pricingModel) {
            res.pricingModel = carrierPolicy.pricingModel;
        }

        return res;
    }

    static applyCarrierBasePricePolicy(basePrice, user, carrierCode, shipmentContext = {}) {
        const normalizedCarrier = String(carrierCode || '').toUpperCase();
        const normalizedBasePrice = Number(basePrice || 0);

        const policy = this.resolveCarrierPricingPolicy(user, normalizedCarrier);

        if (policy.pricingModel === 'RATE_CARD' && policy.rateCardId) {
            try {
                const RateCardService = require('./RateCardService');
                const countryCode = shipmentContext.countryCode
                    || shipmentContext.receiver?.countryCode
                    || shipmentContext.receiver?.country
                    || shipmentContext.destinationCountry;

                if (countryCode) {
                    const calculation = RateCardService.calculateRate({
                        rateCardId: policy.rateCardId,
                        carrierCode: normalizedCarrier,
                        countryCode,
                        weight: shipmentContext.weight,
                        packages: shipmentContext.packages
                    });
                    const cardCurrency = calculation.currency || 'KWD';
                    const targetCurrency = policy.currency || shipmentContext.currency || 'KWD';
                    let calculatedPrice = new Decimal(calculation.totalPrice || 0);

                    if (cardCurrency && targetCurrency && cardCurrency !== targetCurrency) {
                        const currencyRateService = require('./currencyRate.service');
                        calculatedPrice = currencyRateService.convert(calculatedPrice, cardCurrency, targetCurrency);
                    }

                    return Number(calculatedPrice.toFixed(3));
                }
            } catch (err) {
                logger.warn(`RateCard calculation failed for ${policy.rateCardId}: ${err.message}`);
            }
        }

        if (normalizedCarrier === 'OTE' || normalizedCarrier === 'OTE_KW') {
            if (policy.fixedFee !== null && policy.fixedFee !== undefined) {
                return Number(policy.fixedFee);
            }
        }

        // Check fallback rate card if base price is zero or invalid
        if (normalizedBasePrice <= 0) {
            const fallback = this.getFallbackRate({
                carrierCode: normalizedCarrier,
                serviceCode: shipmentContext.serviceCode,
                destinationCountry: shipmentContext.countryCode
                    || shipmentContext.receiver?.countryCode
                    || shipmentContext.receiver?.country
                    || shipmentContext.destinationCountry,
                weight: shipmentContext.weight,
                packages: shipmentContext.packages
            });
            if (fallback && fallback.totalPrice > 0) {
                return fallback.totalPrice;
            }
        }

        return normalizedBasePrice;
    }

    /**
     * Resolve fallback rate using configured system fallback rate cards
     * @param {Object} params
     * @param {string} params.carrierCode - Carrier code (DGR, OTE, ARAMEX, etc.)
     * @param {string} [params.serviceCode] - Service code (STD, P, EXP, etc.)
     * @param {string} params.destinationCountry - ISO-2 country code
     * @param {number} [params.weight] - Parcel weight in kg
     * @param {Array} [params.packages] - Parcel dimensions & weights
     * @returns {Object|null} Quoted fallback rate or null if not applicable
     */
    static getFallbackRate({ carrierCode, serviceCode, destinationCountry, weight, packages }) {
        try {
            const { getSystemSettings } = require('./systemSettings.service');
            const settings = getSystemSettings() || {};
            const fallbackCfg = settings.fallbackPricing || {};

            if (fallbackCfg.enabled === false) return null;

            const normalizedCarrier = String(carrierCode || '').trim().toUpperCase();
            const normalizedService = String(serviceCode || '').trim().toUpperCase();
            const country = String(destinationCountry || '').trim().toUpperCase();

            let targetCardId = null;
            let serviceName = null;
            let resolvedServiceCode = serviceCode;

            if (normalizedCarrier === 'ARAMEX' || normalizedService === 'EXP') {
                targetCardId = fallbackCfg.aramexRateCardId || 'FALLBACK_ARAMEX_GCC';
                serviceName = 'Aramex Shipping (Gulf GCC)';
                resolvedServiceCode = resolvedServiceCode || 'EXP';
            } else if (normalizedCarrier === 'SMSA' || normalizedCarrier === 'SMSAEXPRESS') {
                targetCardId = fallbackCfg.smsaRateCardId || fallbackCfg.economyRateCardId || 'FALLBACK_ECONOMY_GCC';
                serviceName = 'SMSA Express (GCC & Saudi)';
                resolvedServiceCode = resolvedServiceCode || 'DLV';
            } else if (normalizedCarrier === 'OTE' || normalizedCarrier === 'OTE_KW' || normalizedService === 'STD' || normalizedCarrier === 'ECONOMY') {
                targetCardId = fallbackCfg.economyRateCardId || 'FALLBACK_ECONOMY_GCC';
                serviceName = 'Economy Shipping (Gulf GCC)';
                resolvedServiceCode = resolvedServiceCode || 'STD';
            } else if (normalizedCarrier === 'DGR' || normalizedCarrier === 'DHL' || normalizedCarrier === 'DGR2' || normalizedCarrier === 'DHL2' || normalizedService === 'P') {
                targetCardId = fallbackCfg.dhlRateCardId || 'FALLBACK_DHL_EXPORT';
                serviceName = 'DHL Export Shipping (Fallback)';
                resolvedServiceCode = resolvedServiceCode || 'P';
            }

            if (!targetCardId) return null;

            const RateCardService = require('./RateCardService');
            const cardResult = RateCardService.calculateRate({
                rateCardId: targetCardId,
                carrierCode: normalizedCarrier,
                countryCode: country,
                weight,
                packages
            });

            if (!cardResult || cardResult.totalPrice == null) return null;

            return {
                serviceName: cardResult.rateCardName ? `${serviceName} (${cardResult.rateCardName})` : serviceName,
                serviceCode: resolvedServiceCode,
                carrier: normalizedCarrier || cardResult.carrierCode,
                totalPrice: Number(cardResult.totalPrice),
                currency: cardResult.currency || 'KWD',
                estimatedDelivery: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
                isFallback: true,
                rateCardId: targetCardId,
                rateCardResult: cardResult
            };
        } catch (err) {
            logger.warn(`Fallback rate calculation failed for ${carrierCode}/${serviceCode}: ${err.message}`);
            return null;
        }
    }

    static normalizeMarkupConfig(markup) {
        if (!markup || typeof markup !== 'object') return null;
        if (!markup.type) return null;
        if (markup.percentageValue === undefined && markup.flatValue === undefined && markup.value === undefined && !markup.formula) return null;

        // Reject negative markup values
        if (markup.percentageValue !== undefined) {
            const val = Number(markup.percentageValue);
            if (!Number.isFinite(val) || val < 0) return null;
        }
        if (markup.flatValue !== undefined) {
            const val = Number(markup.flatValue);
            if (!Number.isFinite(val) || val < 0) return null;
        }
        if (markup.value !== undefined) {
            const val = Number(markup.value);
            if (!Number.isFinite(val) || val < 0) return null;
        }

        // Validate minFloorPrice if provided
        if (markup.minFloorPrice !== undefined) {
            const floor = Number(markup.minFloorPrice);
            if (!Number.isFinite(floor) || floor < 0) return null;
        }

        return markup;
    }


    /**
     * Calculates the final price for a shipment by applying markup rules to the base carrier rate.
     * @param {number} basePrice - The wholesale rate returned by the carrier API.
     * @param {Object} markupConfig - Configuration object (type, percentageValue, flatValue, formula, minFloorPrice).
     * @param {string} [currency='KWD'] - Currency code for descriptive labels.
     * @returns {Object} { finalPrice, markupAmount, surchargeLabel, markupUsed }
     * @business_rule Supports PERCENTAGE, FLAT, COMBINED, and custom FORMULA markups. 
     * @business_rule Standardizes all financial outputs to 3 decimal places (KWD precision).
     */
    static calculateFinalPrice(basePrice, markupConfig, currency = 'KWD') {
        const base = new Decimal(basePrice || 0);
        let finalPrice = base;
        let surchargeLabel = '0%';

        // Default Fallback if config is missing
        const markup = markupConfig || { type: 'PERCENTAGE', percentageValue: 15, flatValue: 0 };

        try {
            let type = markup.type;
            // Legacy Support: Assume percentage if type is missing but values exist
            if (!type && (markup.value !== undefined || markup.percentageValue !== undefined)) {
                type = 'PERCENTAGE';
            }

            if (type === 'PERCENTAGE' || type === 'COMBINED') {
                const val = markup.percentageValue !== undefined ? markup.percentageValue : markup.value;
                const pct = new Decimal(Math.max(0, Number(val || 0)));
                finalPrice = finalPrice.plus(base.times(pct.dividedBy(100)));
                surchargeLabel = `${pct.toNumber()}%`;
            }

            if (type === 'FLAT' || type === 'COMBINED') {
                const val = markup.flatValue !== undefined ? markup.flatValue : markup.value;
                const flat = new Decimal(Math.max(0, Number(val || 0)));
                finalPrice = finalPrice.plus(flat);
                surchargeLabel += (surchargeLabel !== '0%' ? ` + ${flat.toNumber()} ${currency}` : `${flat.toNumber()} ${currency} Flat`);
            }

            // Cleanup label if it was combined
            if (surchargeLabel.startsWith('0% +')) surchargeLabel = surchargeLabel.replace('0% + ', '');

            // Custom Formula evaluation (sandboxed via mathjs — no access to process/require/fs)
            if (type === 'FORMULA' && markup.formula) {
                try {
                    // mathjs only evaluates mathematical expressions.
                    // It CANNOT access process, fs, require, or any Node globals.
                    const cleanFormula = markup.formula.replace(/base/g, String(base.toNumber()));
                    const calculated = evaluate(cleanFormula);
                    
                    if (typeof calculated !== 'number' || isNaN(calculated) || !isFinite(calculated)) {
                        throw new Error('Formula result must be a finite number');
                    }
                    finalPrice = new Decimal(Math.max(0, calculated));
                    surchargeLabel = 'Custom Formula';
                } catch (e) {
                    logger.error(`Markup Formula Execution Failed: ${markup.formula}`, e.message);
                    finalPrice = base.times(1.15); // Safety Fallback: 15%
                    surchargeLabel = 'Error (Fallback 15%)';
                }
            }
        } catch (error) {
            logger.error('Critical Pricing Calculation Error:', error);
            finalPrice = base.times(1.15);
            surchargeLabel = 'System Fallback';
        }

        // Enforce non-negative minimum floor price
        const rawFloor = Number(markup?.minFloorPrice ?? 0);
        const minFloorPrice = (Number.isFinite(rawFloor) && rawFloor >= 0) ? new Decimal(rawFloor) : new Decimal(0);
        if (finalPrice.lessThan(minFloorPrice)) {
            finalPrice = minFloorPrice;
        }
        if (finalPrice.lessThan(0)) {
            finalPrice = new Decimal(0);
        }

        return {
            finalPrice: Number(finalPrice.toFixed(3)),
            markupAmount: Number(Math.max(0, finalPrice.minus(base).toNumber()).toFixed(3)),
            surchargeLabel,
            markupUsed: markup
        };
    }

    /**
     * Validates a client-submitted price against the server-calculated price with a percentage tolerance.
     * @param {number} clientPrice - The price sent by the UI.
     * @param {number} serverPrice - The current price calculated by the backend.
     * @param {number} [tolerancePercent=0.5] - Allowable floating point drift.
     * @returns {boolean} True if price is within tolerance.
     * @business_rule Prevents "Price Injection" attacks where a user modifies the POST body to pay less.
     */
    static validatePrice(clientPrice, serverPrice, tolerancePercent = 0.5) {
        try {
            const client = new Decimal(clientPrice || 0);
            const server = new Decimal(serverPrice || 0);

            if (client.equals(server)) return true;

            const diff = client.minus(server).abs();
            const toleranceAmount = server.times(new Decimal(tolerancePercent).dividedBy(100));

            if (diff.greaterThan(toleranceAmount)) {
                logger.warn(`Price Validation Violation: Diff ${diff.toNumber()} exceeds tolerance ${toleranceAmount.toNumber()}`);
                return false;
            }

            return true;
        } catch (error) {
            logger.error('Price Validation Logic Error:', error);
            return false;
        }
    }

    /**
     * Resolves the effective markup by following the firm's precedence hierarchy.
     * @param {Object} user - The user requesting the shipment.
     * @param {Object} organization - The organization owning the shipment.
     * @param {string} carrierCode - The carrier code (DGR, FEDEX, etc).
     * @returns {Object} { markup, source }
     * @business_rule Hierarchy: 1. Agent-Carrier Override > 2. Agent Default > 3. Org-Carrier Override > 4. Org Default > 5. System Fallback (15%).
     */
    static _resolveLegacyMarkup(user, organization, carrierCode) {
        const normalizedCarrier = String(carrierCode || '').toUpperCase();

        // 1. Agent Carrier Override
        const agentCarrier = user?.agentPolicy?.markupByCarrier?.[normalizedCarrier] || user?.agentPolicy?.markupByCarrier?.[carrierCode];
        if (agentCarrier) {
            const m = this.normalizeMarkupConfig(agentCarrier);
            if (m) return { markup: m, source: 'agent_carrier' };
        }

        // 2. Agent Default
        if (user?.agentPolicy?.markupOverride) {
            const m = this.normalizeMarkupConfig(user.agentPolicy.markupOverride);
            if (m) return { markup: m, source: 'agent_default' };
        }

        // 3. User/Client Markup (Legacy/Direct)
        if (user?.markup) {
            const m = this.normalizeMarkupConfig(user.markup);
            if (m) return { markup: m, source: 'user_default' };
        }

        // 4. Org Carrier Override
        const orgCarrier = organization?.markup?.byCarrier?.[normalizedCarrier] || organization?.markup?.byCarrier?.[carrierCode];
        if (orgCarrier) {
            const m = this.normalizeMarkupConfig(orgCarrier);
            if (m) return { markup: m, source: 'org_carrier' };
        }

        // 5. Org Default (validated via normalizeMarkupConfig so malformed JSON falls back cleanly)
        if (organization?.markup) {
            const m = this.normalizeMarkupConfig(organization.markup);
            if (m) return { markup: m, source: 'org_default' };
        }

        // 6. System Default Fallback
        return {
            markup: { type: 'PERCENTAGE', percentageValue: 15, flatValue: 0 },
            source: 'platform_default'
        };
    }

    static _resolveScopedMarkup(user, organization, carrierCode, { byCarrierKey, defaultKey, sourcePrefix }) {
        const normalizedCarrier = String(carrierCode || '').toUpperCase();

        const userCarrierMap = user?.agentPolicy?.[byCarrierKey];
        const userCarrierCfg = userCarrierMap?.[normalizedCarrier] || userCarrierMap?.[carrierCode];
        if (userCarrierCfg) {
            const m = this.normalizeMarkupConfig(userCarrierCfg);
            if (m) return { markup: m, source: `${sourcePrefix}_agent_carrier` };
        }

        if (user?.agentPolicy?.[defaultKey]) {
            const m = this.normalizeMarkupConfig(user.agentPolicy[defaultKey]);
            if (m) return { markup: m, source: `${sourcePrefix}_agent_default` };
        }

        const orgCarrierMap = organization?.markup?.[byCarrierKey];
        const orgCarrierCfg = orgCarrierMap?.[normalizedCarrier] || orgCarrierMap?.[carrierCode];
        if (orgCarrierCfg) {
            const m = this.normalizeMarkupConfig(orgCarrierCfg);
            if (m) return { markup: m, source: `${sourcePrefix}_org_carrier` };
        }

        if (organization?.markup?.[defaultKey]) {
            const m = this.normalizeMarkupConfig(organization.markup[defaultKey]);
            if (m) return { markup: m, source: `${sourcePrefix}_org_default` };
        }

        return null;
    }

    static _resolveMarkupBasis(user, normalizedCarrier, context = {}) {
        if (context?.markupBasis) {
            return context.markupBasis;
        }
        if (context?.isFallback || context?.pricingMode === 'SELLING_PRICE' || context?.rateCardResult?.pricingMode === 'SELLING_PRICE') {
            return 'SELLING_PRICE';
        }
        const ctxMode = String(context?.pricingMode || context?.rateCardResult?.pricingMode || '').toUpperCase();
        if (ctxMode === 'RATE_CARD_COST' || ctxMode === 'BASE_COST') {
            return 'RATE_CARD_COST';
        }
        if (context?.pricingModel === 'FIXED_FEE') {
            return 'FIXED_FEE';
        }

        const carrierPricing = this.resolveCarrierPricingPolicy(user, normalizedCarrier);
        if (carrierPricing?.rateCardId || carrierPricing?.pricingModel === 'RATE_CARD') {
            try {
                const RateCardService = require('./RateCardService');
                const card = RateCardService.getRateCard(carrierPricing.rateCardId, normalizedCarrier)
                    || RateCardService.getRateCard(carrierPricing.rateCardId);
                if (card?.pricingMode === 'SELLING_PRICE' || card?.isSellingPrice) {
                    return 'SELLING_PRICE';
                }
                if (RateCardService.isCostPricingMode?.(card?.pricingMode)) {
                    return 'RATE_CARD_COST';
                }
            } catch (_) {}
        }

        if (carrierPricing?.pricingModel === 'FIXED_FEE') {
            return 'FIXED_FEE';
        }

        return 'CARRIER_RATE';
    }

    static resolveMarkup(user, organization, carrierCode, context = {}) {
        const normalizedCarrier = String(carrierCode || '').toUpperCase();
        const markupBasis = this._resolveMarkupBasis(user, normalizedCarrier, context);

        if (markupBasis === 'SELLING_PRICE') {
            return {
                markup: { type: 'FLAT', flatValue: 0, percentageValue: 0 },
                source: context?.isFallback ? 'fallback_selling_price' : 'contract_rate_card',
                markupBasis,
            };
        }

        if (markupBasis === 'FIXED_FEE') {
            return {
                markup: { type: 'FLAT', flatValue: 0, percentageValue: 0 },
                source: 'fixed_fee_policy',
                markupBasis,
            };
        }

        if (markupBasis === 'RATE_CARD_COST') {
            const scoped = this._resolveScopedMarkup(user, organization, carrierCode, {
                byCarrierKey: 'rateCardMarkupByCarrier',
                defaultKey: 'rateCardMarkup',
                sourcePrefix: 'rate_card',
            });
            if (scoped) return { ...scoped, markupBasis };
        }

        if (markupBasis === 'CARRIER_RATE') {
            const scoped = this._resolveScopedMarkup(user, organization, carrierCode, {
                byCarrierKey: 'carrierMarkupByCarrier',
                defaultKey: 'carrierMarkup',
                sourcePrefix: 'carrier',
            });
            if (scoped) return { ...scoped, markupBasis };
        }

        return {
            ...this._resolveLegacyMarkup(user, organization, carrierCode),
            markupBasis,
        };
    }

    /**
     * Resolve markup policy for an optional service (currently insurance II).
     * Hierarchy mirrors shipment markup where possible.
     */
    static resolveOptionalServiceMarkup(user, organization, carrierCode, serviceCode) {
        const normalizedCode = String(serviceCode || '').toUpperCase();
        if (!normalizedCode) return { markup: null, source: 'none' };

        const userPolicy = user?.agentPolicy?.optionalServiceMarkup || {};
        const orgPolicy = organization?.markup?.optionalServiceMarkup || {};

        // 1) User carrier+service override
        const userCarrier = userPolicy?.byCarrier?.[String(carrierCode || '').toUpperCase()];
        const userCarrierService = this.normalizeMarkupConfig(userCarrier?.[normalizedCode]);
        if (userCarrierService) return { markup: userCarrierService, source: 'agent_optional_carrier' };

        // 2) User service default
        const userService = this.normalizeMarkupConfig(userPolicy?.[normalizedCode] || userPolicy?.insurance);
        if (userService) return { markup: userService, source: 'agent_optional_default' };

        // 3) Organization carrier+service override
        const orgCarrier = orgPolicy?.byCarrier?.[String(carrierCode || '').toUpperCase()];
        const orgCarrierService = this.normalizeMarkupConfig(orgCarrier?.[normalizedCode]);
        if (orgCarrierService) return { markup: orgCarrierService, source: 'org_optional_carrier' };

        // 4) Organization service default
        const orgService = this.normalizeMarkupConfig(orgPolicy?.[normalizedCode] || orgPolicy?.insurance);
        if (orgService) return { markup: orgService, source: 'org_optional_default' };

        return { markup: null, source: 'none' };
    }

    /**
     * Creates an immutable, tamper-evident pricing snapshot for a shipment record.
     * @param {number} carrierRate - Wholesale rate from carrier.
     * @param {Object|number} markupInput - Markup config or raw percentage.
     * @param {string} [currency='KWD'] 
     * @param {string} [policySource='org_default']
     * @returns {Object} Secure PricingSnapshot object.
     * @business_rule Includes a SHA-256 'rateHash' to detect any manual database modifications to pricing after creation.
     */
    /**
     * Creates an immutable, tamper-evident pricing snapshot for a shipment record.
     * @param {number} carrierRate - Wholesale rate from carrier.
     * @param {Object|number} markupInput - Markup config or raw percentage.
     * @param {string} [currency='KWD'] 
     * @param {string} [policySource='org_default']
     * @param {Object} [extraMeta={}]
     * @returns {Object} Secure PricingSnapshot object.
     * @business_rule Includes an HMAC-SHA256 'rateHash' to detect any manual database modifications to pricing after creation.
     */
    static createSnapshot(carrierRate, markupInput, currency = 'KWD', policySource = 'org_default', extraMeta = {}) {
        let carrierDecimal = new Decimal(carrierRate || 0);
        const sourceCurrency = extraMeta?.sourceCurrency || extraMeta?.cardCurrency;
        if (sourceCurrency && currency && String(sourceCurrency).toUpperCase() !== String(currency).toUpperCase()) {
            const currencyRateService = require('./currencyRate.service');
            carrierDecimal = currencyRateService.convert(carrierDecimal, sourceCurrency, currency);
        }
        const pricingBase = Number(carrierDecimal.toFixed(3));
        const mConfig = typeof markupInput === 'number' ? { type: 'PERCENTAGE', percentageValue: markupInput } : markupInput;

        const { finalPrice, markupAmount } = this.calculateFinalPrice(pricingBase, mConfig, currency);

        const sMarkup = new Decimal(markupAmount);
        let sFinal = new Decimal(finalPrice);
        const optServicesDec = new Decimal(extraMeta?.optionalServicesTotal || 0);
        if (optServicesDec.greaterThan(0)) {
            sFinal = sFinal.plus(optServicesDec);
        }

        const minFloor = Number(extraMeta?.minFloorPrice ?? mConfig?.minFloorPrice ?? 0);
        if (Number.isFinite(minFloor) && minFloor > 0) {
            const floorDec = new Decimal(minFloor);
            if (sFinal.lessThan(floorDec)) {
                sFinal = floorDec;
            }
        }

        const metaMode = String(extraMeta?.pricingMode || '').toUpperCase();
        const markupBasis = extraMeta?.markupBasis
            || (metaMode === 'SELLING_PRICE' ? 'SELLING_PRICE'
                : (metaMode === 'RATE_CARD_COST' || metaMode === 'BASE_COST') ? 'RATE_CARD_COST'
                    : 'CARRIER_RATE');

        const rateCardCost = extraMeta?.rateCardCost !== undefined && extraMeta?.rateCardCost !== null
            ? this.normalizeAmount(extraMeta.rateCardCost)
            : null;
        const carrierQuotedCost = extraMeta?.carrierQuotedCost !== undefined && extraMeta?.carrierQuotedCost !== null
            ? this.normalizeAmount(extraMeta.carrierQuotedCost)
            : (markupBasis === 'CARRIER_RATE' ? pricingBase : null);

        const secret = process.env.PRICING_HMAC_SECRET || 'target-logistics-pricing-hmac-secret-2026';

        // Tamper detection HMAC hash (v3): binds pricingBase, markup, optional services, total, currency, and markupBasis
        const payload = `${carrierDecimal.toFixed(3)}|${sMarkup.toFixed(3)}|${optServicesDec.toFixed(3)}|${sFinal.toFixed(3)}|${currency}|${markupBasis}`;
        const rateHash = crypto
            .createHmac('sha256', secret)
            .update(payload)
            .digest('hex');

        const snapshot = {
            pricingBase,
            markupBasis,
            rateCardCost,
            carrierQuotedCost,
            carrierRate: carrierQuotedCost !== null ? carrierQuotedCost : pricingBase,
            markup: Number(sMarkup.toFixed(3)),
            totalPrice: Number(sFinal.toFixed(3)),
            currency: currency,
            rateHash: rateHash,
            policySource: policySource,
            expiresAt: new Date(Date.now() + 86400000), // Valid for 24h
            rulesVersion: 'v3'
        };

        if (optServicesDec.greaterThan(0)) {
            snapshot.optionalServicesTotal = Number(optServicesDec.toFixed(3));
        }

        if (extraMeta && typeof extraMeta === 'object') {
            if (extraMeta.rateCardId) snapshot.rateCardId = extraMeta.rateCardId;
            if (extraMeta.zone !== undefined) snapshot.zone = extraMeta.zone;
            if (extraMeta.billableWeight !== undefined) snapshot.billableWeight = extraMeta.billableWeight;
            if (extraMeta.actualWeight !== undefined) snapshot.actualWeight = extraMeta.actualWeight;
            if (extraMeta.volumetricWeight !== undefined) snapshot.volumetricWeight = extraMeta.volumetricWeight;
            if (extraMeta.pricingMode) snapshot.pricingMode = extraMeta.pricingMode;
            if (extraMeta.excessWeight !== undefined) snapshot.excessWeight = extraMeta.excessWeight;
            if (extraMeta.excessPerKgRate !== undefined) snapshot.excessPerKgRate = extraMeta.excessPerKgRate;
            if (extraMeta.optionalServices) snapshot.optionalServices = extraMeta.optionalServices;
            if (extraMeta.optionalServicesTotal !== undefined) snapshot.optionalServicesTotal = Number(optServicesDec.toFixed(3));
        }

        return snapshot;
    }

    /**
     * Checks if a pricing snapshot is still valid (not expired and untampered).
     * @param {Object} snapshot 
     * @returns {boolean}
     */
    static validateSnapshot(snapshot) {
        if (!snapshot || !snapshot.expiresAt) return false;
        if (new Date() >= new Date(snapshot.expiresAt)) return false;
        if (!snapshot.rateHash) return false;

        try {
            const baseVal = snapshot.rulesVersion === 'v3'
                ? (snapshot.pricingBase ?? snapshot.carrierRate ?? 0)
                : (snapshot.carrierRate ?? 0);
            const carrierDec = new Decimal(baseVal);
            const markupDec = new Decimal(snapshot.markup ?? 0);
            const totalDec = new Decimal(snapshot.totalPrice ?? 0);
            const optServicesDec = new Decimal(snapshot.optionalServicesTotal ?? 0);
            const currency = snapshot.currency || 'KWD';
            const secret = process.env.PRICING_HMAC_SECRET || 'target-logistics-pricing-hmac-secret-2026';

            // 0. v3 HMAC with markupBasis
            if (snapshot.rulesVersion === 'v3') {
                const basis = snapshot.markupBasis || 'CARRIER_RATE';
                const v3Payload = `${carrierDec.toFixed(3)}|${markupDec.toFixed(3)}|${optServicesDec.toFixed(3)}|${totalDec.toFixed(3)}|${currency}|${basis}`;
                const v3Hmac = crypto.createHmac('sha256', secret).update(v3Payload).digest('hex');
                if (this._safeCompare(snapshot.rateHash, v3Hmac)) {
                    return true;
                }
            }

            // 1. Primary HMAC with optional services (v2)
            const modernPayloadWithOpt = `${carrierDec.toFixed(3)}|${markupDec.toFixed(3)}|${optServicesDec.toFixed(3)}|${totalDec.toFixed(3)}|${currency}`;
            const modernHmacWithOpt = crypto.createHmac('sha256', secret).update(modernPayloadWithOpt).digest('hex');
            if (this._safeCompare(snapshot.rateHash, modernHmacWithOpt)) {
                return true;
            }

            // 2. Primary HMAC without optional services (or if opt services added after base hash)
            const baseTotalDec = totalDec.minus(optServicesDec);
            const modernPayloadBase = `${carrierDec.toFixed(3)}|${markupDec.toFixed(3)}|0.000|${baseTotalDec.toFixed(3)}|${currency}`;
            const modernHmacBase = crypto.createHmac('sha256', secret).update(modernPayloadBase).digest('hex');
            if (this._safeCompare(snapshot.rateHash, modernHmacBase)) {
                return true;
            }

            // 3. Alternative HMAC format: carrier|markup|total|currency
            const altPayload = `${carrierDec.toFixed(3)}|${markupDec.toFixed(3)}|${totalDec.toFixed(3)}|${currency}`;
            const altHmac = crypto.createHmac('sha256', secret).update(altPayload).digest('hex');
            if (this._safeCompare(snapshot.rateHash, altHmac)) {
                return true;
            }

            // 4. Backward compatibility: Legacy plain SHA-256 (${carrierRate}-${markup}-${totalPrice}-${currency})
            const legacyPayload = `${carrierDec.toFixed(3)}-${markupDec.toFixed(3)}-${totalDec.toFixed(3)}-${currency}`;
            const legacyHash = crypto.createHash('sha256').update(legacyPayload).digest('hex');
            if (this._safeCompare(snapshot.rateHash, legacyHash)) {
                return true;
            }

            // 5. Legacy plain SHA-256 on base price if optional services were added
            if (optServicesDec.greaterThan(0)) {
                const legacyBasePayload = `${carrierDec.toFixed(3)}-${markupDec.toFixed(3)}-${baseTotalDec.toFixed(3)}-${currency}`;
                const legacyBaseHash = crypto.createHash('sha256').update(legacyBasePayload).digest('hex');
                if (this._safeCompare(snapshot.rateHash, legacyBaseHash)) {
                    return true;
                }
            }

            return false;
        } catch (_) {
            return false;
        }
    }

    /**
     * Unified pricing orchestrator for web quotes, drafts, booking refresh, and public API.
     */
    static quoteShipment({
        user,
        organization,
        carrierCode,
        countryCode,
        destinationCountry,
        weight,
        packages,
        volumetricDivisor,
        serviceCode,
        liveCarrierRate = null,
        liveCarrierCurrency = null,
        optionalServices = null,
        optionalServicesTotal = 0,
        extraMeta = {},
    }) {
        const normalizedCarrier = String(carrierCode || '').toUpperCase();
        const destCountry = countryCode || destinationCountry;
        const policy = this.resolveCarrierPricingPolicy(user, normalizedCarrier, liveCarrierCurrency || 'KWD');
        const currency = policy.currency || liveCarrierCurrency || 'KWD';

        let carrierQuotedCost = (liveCarrierRate !== undefined && liveCarrierRate !== null && Number(liveCarrierRate) > 0)
            ? this.normalizeAmount(liveCarrierRate)
            : null;

        let rateCardResult = null;
        let rateCardCost = null;
        let pricingBase = 0;
        let markupBasis = 'CARRIER_RATE';
        let isFallback = false;

        if (policy.pricingModel === 'RATE_CARD' && policy.rateCardId && destCountry) {
            try {
                const RateCardService = require('./RateCardService');
                const calc = RateCardService.calculateRate({
                    rateCardId: policy.rateCardId,
                    carrierCode: normalizedCarrier,
                    countryCode: destCountry,
                    weight,
                    packages,
                    volumetricDivisor,
                });
                const cardCurrency = calc.currency || 'KWD';
                let baseDec = new Decimal(calc.totalPrice || 0);
                let costDec = calc.costRate !== null && calc.costRate !== undefined ? new Decimal(calc.costRate) : null;

                if (cardCurrency && currency && cardCurrency !== currency) {
                    const currencyRateService = require('./currencyRate.service');
                    baseDec = currencyRateService.convert(baseDec, cardCurrency, currency);
                    if (costDec !== null) {
                        costDec = currencyRateService.convert(costDec, cardCurrency, currency);
                    }
                }

                rateCardResult = calc;
                pricingBase = Number(baseDec.toFixed(3));
                rateCardCost = costDec !== null ? Number(costDec.toFixed(3)) : null;
                markupBasis = RateCardService.isCostPricingMode?.(calc.pricingMode) ? 'RATE_CARD_COST' : 'SELLING_PRICE';
            } catch (err) {
                logger.warn(`RateCard calculation failed in quoteShipment for ${policy.rateCardId}: ${err.message}`);
            }
        }

        if (!rateCardResult && (normalizedCarrier === 'OTE' || normalizedCarrier === 'OTE_KW' || policy.pricingModel === 'FIXED_FEE')) {
            pricingBase = Number(policy.fixedFee ?? 25);
            markupBasis = 'FIXED_FEE';
        } else if (!rateCardResult) {
            if (carrierQuotedCost !== null && carrierQuotedCost > 0) {
                pricingBase = carrierQuotedCost;
                markupBasis = 'CARRIER_RATE';
            } else if (destCountry) {
                const fallback = this.getFallbackRate({
                    carrierCode: normalizedCarrier,
                    serviceCode,
                    destinationCountry: destCountry,
                    weight,
                    packages,
                });
                if (fallback && fallback.totalPrice > 0) {
                    const RateCardService = require('./RateCardService');
                    rateCardResult = fallback;
                    pricingBase = fallback.totalPrice;
                    rateCardCost = fallback.costRate ?? null;
                    isFallback = true;
                    markupBasis = RateCardService.isCostPricingMode?.(fallback.pricingMode) ? 'RATE_CARD_COST' : 'SELLING_PRICE';
                }
            }
        }

        // Master Carrier Wholesale Cost fallback: if customer billing used SELLING_PRICE or FIXED_FEE
        // without embedded costCells, resolve wholesale cost from Target's Master Cost card.
        if (rateCardCost === null && destCountry) {
            try {
                const RateCardService = require('./RateCardService');
                if (typeof RateCardService.resolveMasterCost === 'function') {
                    const master = RateCardService.resolveMasterCost({
                        carrierCode: normalizedCarrier,
                        countryCode: destCountry,
                        weight,
                        packages,
                        volumetricDivisor,
                    });
                    if (master && master.rateCardCost !== null && master.rateCardCost !== undefined) {
                        let masterDec = new Decimal(master.rateCardCost);
                        if (master.currency && currency && master.currency !== currency) {
                            const currencyRateService = require('./currencyRate.service');
                            masterDec = currencyRateService.convert(masterDec, master.currency, currency);
                        }
                        rateCardCost = Number(masterDec.toFixed(3));
                    }
                }
            } catch (masterErr) {
                logger.warn(`Master carrier cost lookup warning for ${normalizedCarrier}: ${masterErr.message}`);
            }
        }

        // Include optional-service carrier cost in wholesale cost so add-ons don't skew margin
        if (Array.isArray(optionalServices) && optionalServices.length > 0) {
            const optCostTotal = optionalServices.reduce((sum, s) => {
                const c = Number(s?.carrierAmount ?? s?.totalPrice ?? 0);
                return sum + (Number.isFinite(c) && c > 0 ? c : 0);
            }, 0);
            if (optCostTotal > 0) {
                if (carrierQuotedCost !== null) {
                    carrierQuotedCost = Number((carrierQuotedCost + optCostTotal).toFixed(3));
                } else if (rateCardCost !== null) {
                    rateCardCost = Number((rateCardCost + optCostTotal).toFixed(3));
                }
            }
        }

        const { markup, source: policySource } = this.resolveMarkup(user, organization, normalizedCarrier, {
            markupBasis,
            isFallback,
            pricingMode: rateCardResult?.pricingMode,
            pricingModel: policy.pricingModel,
            rateCardResult,
        });

        const rateCardMeta = rateCardResult ? {
            rateCardId: rateCardResult.rateCardId,
            zone: rateCardResult.zone,
            billableWeight: rateCardResult.billableWeight,
            actualWeight: rateCardResult.actualWeight,
            volumetricWeight: rateCardResult.volumetricWeight,
            pricingMode: rateCardResult.pricingMode,
            excessWeight: rateCardResult.excessWeight,
            excessPerKgRate: rateCardResult.excessPerKgRate,
        } : {};

        const snapshot = this.createSnapshot(pricingBase, markup, currency, policySource, {
            ...rateCardMeta,
            ...extraMeta,
            markupBasis,
            rateCardCost,
            carrierQuotedCost,
            optionalServices,
            optionalServicesTotal,
        });

        return {
            policy,
            snapshot,
            markup,
            policySource,
            markupBasis,
            rateCardResult,
            pricingBase,
            rateCardCost,
            carrierQuotedCost,
            isFallback,
        };
    }

    /**
     * Constant-time string equality check to prevent timing attacks.
     * @param {string} a
     * @param {string} b
     * @returns {boolean}
     */
    static _safeCompare(a, b) {
        if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
        if (a.length !== b.length) return false;
        try {
            return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
        } catch (_) {
            return a === b;
        }
    }

    /**
     * Casts a value to a 3-decimal precision number safely.
     * @param {number|string} amount 
     * @returns {number}
     */
    static normalizeAmount(amount) {
        if (amount === null || amount === undefined) return 0;
        try {
            return Number(new Decimal(amount).toFixed(3));
        } catch (e) {
            return 0;
        }
    }
}

module.exports = PricingService;
