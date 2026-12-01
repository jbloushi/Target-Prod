/**
 * Canonical shipment financial & cost-layer resolution helper.
 * Single source of truth for separating sellingPrice, rateCardCost,
 * carrierQuotedCost, carrierBilledCost, variances, and signed margin.
 */

function toFiniteNumberOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
}

function roundFinancial(value, decimals = 4) {
    if (value === null || value === undefined) return null;
    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    const factor = 10 ** decimals;
    const rounded = Math.round((num + Number.EPSILON) * factor) / factor;
    return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Compute signed markup/margin without clamping negative margins to 0.
 * @param {number|string|object|null|undefined} sellingPrice
 * @param {number|string|object|null|undefined} costPrice
 * @param {number} [decimals=4]
 * @returns {number|null}
 */
function computeSignedMarkup(sellingPrice, costPrice, decimals = 4) {
    const sell = toFiniteNumberOrNull(sellingPrice);
    const cost = toFiniteNumberOrNull(costPrice);
    if (sell === null || cost === null) return null;
    return roundFinancial(sell - cost, decimals);
}

/**
 * Resolve legacy cost fallback for historical v1/v2 shipments where all
 * three layered cost columns are null. Never treats SELLING_PRICE snapshots
 * as wholesale cost.
 * @param {object} shipment
 * @returns {number|null}
 */
function legacyCostFallback(shipment) {
    if (!shipment || typeof shipment !== 'object') return null;
    const snapshot = shipment.pricingSnapshot && typeof shipment.pricingSnapshot === 'object'
        ? shipment.pricingSnapshot
        : null;

    const pricingMode = String(snapshot?.pricingMode || '').toUpperCase();
    const markupBasis = String(snapshot?.markupBasis || '').toUpperCase();
    if (pricingMode === 'SELLING_PRICE' || markupBasis === 'SELLING_PRICE') {
        return null;
    }

    return toFiniteNumberOrNull(shipment.costPrice)
        ?? toFiniteNumberOrNull(snapshot?.carrierRate)
        ?? null;
}

/**
 * Resolve canonical financial figures, variances, and signed gross margin
 * for a Shipment record.
 * @param {object|null|undefined} shipment
 * @returns {object}
 */
function resolveShipmentFinancials(shipment) {
    const s = shipment && typeof shipment === 'object' ? shipment : {};
    const snapshot = s.pricingSnapshot && typeof s.pricingSnapshot === 'object'
        ? s.pricingSnapshot
        : null;

    const sellingPrice = roundFinancial(
        toFiniteNumberOrNull(s.price)
        ?? toFiniteNumberOrNull(snapshot?.totalPrice)
        ?? 0
    );

    const rateCardCost = roundFinancial(
        toFiniteNumberOrNull(s.rateCardCost)
        ?? toFiniteNumberOrNull(snapshot?.rateCardCost)
    );
    const carrierQuotedCost = roundFinancial(
        toFiniteNumberOrNull(s.carrierQuotedCost)
        ?? toFiniteNumberOrNull(snapshot?.carrierQuotedCost)
    );
    const carrierBilledCost = roundFinancial(
        toFiniteNumberOrNull(s.carrierBilledCost)
        ?? toFiniteNumberOrNull(snapshot?.carrierBilledCost)
    );

    const hasLayeredCost =
        rateCardCost !== null || carrierQuotedCost !== null || carrierBilledCost !== null;

    const effectiveCost = roundFinancial(
        carrierBilledCost
        ?? carrierQuotedCost
        ?? rateCardCost
        ?? (hasLayeredCost ? null : legacyCostFallback(s))
    );

    const accruedCost = roundFinancial(carrierQuotedCost ?? rateCardCost ?? null);

    const quoteVariance = (carrierQuotedCost !== null && rateCardCost !== null)
        ? roundFinancial(carrierQuotedCost - rateCardCost)
        : null;
    const billingVariance = (carrierBilledCost !== null && accruedCost !== null)
        ? roundFinancial(carrierBilledCost - accruedCost)
        : null;
    const tariffVariance = (carrierBilledCost !== null && rateCardCost !== null)
        ? roundFinancial(carrierBilledCost - rateCardCost)
        : null;

    const markupAmount = computeSignedMarkup(sellingPrice, effectiveCost);
    const grossMargin = markupAmount;
    const marginPct = (grossMargin !== null && sellingPrice > 0)
        ? roundFinancial((grossMargin / sellingPrice) * 100, 2)
        : null;

    const derivedStatus = carrierBilledCost !== null
        ? 'RECONCILED'
        : carrierQuotedCost !== null
            ? 'QUOTED'
            : rateCardCost !== null
                ? 'ESTIMATED_TARIFF'
                : 'UNESTIMATED';

    return {
        sellingPrice,
        rateCardCost,
        carrierQuotedCost,
        carrierBilledCost,
        accruedCost,
        effectiveCost,
        quoteVariance,
        billingVariance,
        tariffVariance,
        markupAmount,
        grossMargin,
        marginPct,
        costStatus: s.costStatus || derivedStatus,
    };
}

module.exports = {
    toFiniteNumberOrNull,
    roundFinancial,
    computeSignedMarkup,
    legacyCostFallback,
    resolveShipmentFinancials,
};
