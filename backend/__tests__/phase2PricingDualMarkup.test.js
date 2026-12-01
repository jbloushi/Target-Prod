const crypto = require('crypto');
const RateCardService = require('../src/services/RateCardService');
const PricingService = require('../src/services/pricing.service');
const {
    legacyCardToSection,
    sectionToLegacyCard,
    validateSections,
    diffRateCardSections,
} = require('../src/services/rateCardSchema');
const { resolveEffectiveCarrierPolicy } = require('../src/controllers/shipment.helpers');

describe('Phase 2 - Pricing Engine, costCells, Dual Markups & Snapshot v3', () => {
    const sellingWithCostCard = {
        id: 'card-selling-cost-1',
        code: 'SELLING_WITH_COST',
        name: 'Selling With Cost Card',
        currency: 'KWD',
        pricingMode: 'SELLING_PRICE',
        status: 'PUBLISHED',
        sections: validateSections([
            {
                id: 'sec-dgr',
                carrierCode: 'DGR',
                title: 'DHL',
                columns: [{ key: '6', label: 'Zone 6', countries: ['US'] }],
                rows: [1.0, 2.0],
                cells: { '1': { '6': 18.5 }, '2': { '6': 24.0 } },
                costCells: { '1': { '6': 12.0 }, '2': { '6': 16.0 } },
                overMaxPerKg: { '6': 5.0 },
                overMaxCostPerKg: { '6': 3.5 },
            },
        ]),
    };

    const rateCardCostCard = {
        id: 'card-cost-mode-1',
        code: 'COST_MODE_CARD',
        name: 'Rate Card Cost Mode',
        currency: 'KWD',
        pricingMode: 'RATE_CARD_COST',
        status: 'PUBLISHED',
        sections: validateSections([
            {
                id: 'sec-dgr-cost',
                carrierCode: 'DGR',
                title: 'DHL Cost',
                columns: [{ key: '6', label: 'Zone 6', countries: ['US'] }],
                rows: [1.0, 2.0],
                cells: { '1': { '6': 20.0 }, '2': { '6': 26.0 } },
                costCells: { '1': { '6': 10.0 }, '2': { '6': 14.0 } },
                overMaxPerKg: { '6': 5.0 },
                overMaxCostPerKg: { '6': 3.0 },
            },
        ]),
    };

    beforeEach(() => {
        RateCardService.v2CardsById.set(sellingWithCostCard.id, sellingWithCostCard);
        RateCardService.v2CardsByCode.set(sellingWithCostCard.code, sellingWithCostCard);
        RateCardService.v2CardsById.set(rateCardCostCard.id, rateCardCostCard);
        RateCardService.v2CardsByCode.set(rateCardCostCard.code, rateCardCostCard);
        RateCardService.orgAssignments.set('org-selling', sellingWithCostCard.id);
        RateCardService.orgAssignments.set('org-cost', rateCardCostCard.id);
    });

    afterEach(() => {
        RateCardService.v2CardsById.delete(sellingWithCostCard.id);
        RateCardService.v2CardsByCode.delete(sellingWithCostCard.code);
        RateCardService.v2CardsById.delete(rateCardCostCard.id);
        RateCardService.v2CardsByCode.delete(rateCardCostCard.code);
        RateCardService.orgAssignments.delete('org-selling');
        RateCardService.orgAssignments.delete('org-cost');
    });

    it('preserves costCells through sectionToLegacyCard and returns costRate from RateCardService.calculateRate', () => {
        const legacy = sectionToLegacyCard(sellingWithCostCard, sellingWithCostCard.sections[0]);
        expect(legacy.brackets[0].costRates).toEqual({ '6': 12.0 });
        expect(legacy.overMaxCostPerKg).toEqual({ '6': 3.5 });

        const calc = RateCardService.calculateRate({
            rateCardId: 'SELLING_WITH_COST',
            carrierCode: 'DGR',
            countryCode: 'US',
            weight: 1.0,
        });
        expect(calc.totalPrice).toBe(18.5);
        expect(calc.costRate).toBe(12.0);
        expect(calc.rateCardCost).toBe(12.0);
        expect(calc.isSellingPrice).toBe(true);

        const overCalc = RateCardService.calculateRate({
            rateCardId: 'SELLING_WITH_COST',
            carrierCode: 'DGR',
            countryCode: 'US',
            weight: 4.0,
        });
        expect(overCalc.totalPrice).toBe(34.0); // 24 + 2 * 5
        expect(overCalc.costRate).toBe(23.0);   // 16 + 2 * 3.5
    });

    it('emits cell-level diffs for both cells and costCells in diffRateCardSections', () => {
        const oldSec = validateSections([{
            id: 's1',
            carrierCode: 'DGR',
            title: 'DHL',
            columns: [{ key: '6', label: 'USA', countries: ['US'] }],
            rows: [1.0],
            cells: { '1': { '6': 18.5 } },
            costCells: { '1': { '6': 12.0 } },
        }]);
        const newSec = validateSections([{
            id: 's1',
            carrierCode: 'DGR',
            title: 'DHL',
            columns: [{ key: '6', label: 'USA', countries: ['US'] }],
            rows: [1.0],
            cells: { '1': { '6': 18.5 } },
            costCells: { '1': { '6': 13.25 } },
        }]);

        const diff = diffRateCardSections(oldSec, newSec);
        expect(diff.count).toBe(1);
        expect(diff.changes[0]).toMatchObject({
            field: 'costCells',
            weightKg: 1.0,
            oldValue: 12.0,
            newValue: 13.25,
        });
    });

    it('supports RATE_CARD_COST mode and BASE_COST alias in RateCardService', () => {
        expect(RateCardService.normalizePricingMode('RATE_CARD_COST')).toBe('RATE_CARD_COST');
        expect(RateCardService.normalizePricingMode('BASE_COST')).toBe('BASE_COST');
        expect(RateCardService.isCostPricingMode('RATE_CARD_COST')).toBe(true);
        expect(RateCardService.isCostPricingMode('BASE_COST')).toBe(true);

        const calc = RateCardService.calculateRate({
            rateCardId: 'COST_MODE_CARD',
            carrierCode: 'DGR',
            countryCode: 'US',
            weight: 1.0,
        });
        expect(calc.pricingMode).toBe('RATE_CARD_COST');
        expect(calc.isSellingPrice).toBe(false);
        expect(calc.totalPrice).toBe(10.0);
        expect(calc.costRate).toBe(10.0);
    });

    it('applies independent dual markups for RATE_CARD_COST vs CARRIER_RATE with legacy fallback', () => {
        const org = {
            id: 'org-dual',
            markup: {
                type: 'PERCENTAGE',
                percentageValue: 15,
                rateCardMarkup: { type: 'PERCENTAGE', percentageValue: 10, flatValue: 0 },
                carrierMarkup: { type: 'PERCENTAGE', percentageValue: 25, flatValue: 0 },
                carrierMarkupByCarrier: { DHL: { type: 'FLAT', flatValue: 4, percentageValue: 0 } },
            },
        };
        const user = { id: 'u1', organizationId: 'org-dual', organization: org };

        const rcRes = PricingService.resolveMarkup(user, org, 'DGR', { markupBasis: 'RATE_CARD_COST' });
        expect(rcRes.markupBasis).toBe('RATE_CARD_COST');
        expect(rcRes.markup.percentageValue).toBe(10);

        const liveRes = PricingService.resolveMarkup(user, org, 'DGR', { markupBasis: 'CARRIER_RATE' });
        expect(liveRes.markupBasis).toBe('CARRIER_RATE');
        expect(liveRes.markup.percentageValue).toBe(25);

        const dhlLiveRes = PricingService.resolveMarkup(user, org, 'DHL', { markupBasis: 'CARRIER_RATE' });
        expect(dhlLiveRes.markup.type).toBe('FLAT');
        expect(dhlLiveRes.markup.flatValue).toBe(4);

        const legacyOrg = { id: 'org-leg', markup: { type: 'PERCENTAGE', percentageValue: 12 } };
        const fallbackRes = PricingService.resolveMarkup({ id: 'u2' }, legacyOrg, 'DGR', { markupBasis: 'RATE_CARD_COST' });
        expect(fallbackRes.source).toBe('org_default');
        expect(fallbackRes.markup.percentageValue).toBe(12);
    });

    it('emits v3 snapshots with optionalServicesTotal signed inside HMAC and preserves v1/v2 validation', () => {
        const v3 = PricingService.createSnapshot(10.0, { type: 'PERCENTAGE', percentageValue: 20 }, 'KWD', 'rate_card_org_default', {
            markupBasis: 'RATE_CARD_COST',
            rateCardCost: 10.0,
            optionalServicesTotal: 1.5,
            pricingMode: 'RATE_CARD_COST',
        });

        expect(v3.rulesVersion).toBe('v3');
        expect(v3.markupBasis).toBe('RATE_CARD_COST');
        expect(v3.pricingBase).toBe(10.0);
        expect(v3.rateCardCost).toBe(10.0);
        expect(v3.markup).toBe(2.0);
        expect(v3.optionalServicesTotal).toBe(1.5);
        expect(v3.totalPrice).toBe(13.5);
        expect(PricingService.validateSnapshot(v3)).toBe(true);

        // Tampering with totalPrice must fail HMAC check
        expect(PricingService.validateSnapshot({ ...v3, totalPrice: 99.0 })).toBe(false);

        // Legacy v2 HMAC snapshot still validates
        const secret = process.env.PRICING_HMAC_SECRET || 'target-logistics-pricing-hmac-secret-2026';
        const v2Hash = crypto.createHmac('sha256', secret).update('10.000|2.000|0.000|12.000|KWD').digest('hex');
        const v2 = {
            rulesVersion: 'v2',
            carrierRate: 10.0,
            markup: 2.0,
            totalPrice: 12.0,
            currency: 'KWD',
            rateHash: v2Hash,
            expiresAt: new Date(Date.now() + 60000),
        };
        expect(PricingService.validateSnapshot(v2)).toBe(true);

        // Legacy v1 plain SHA-256 snapshot still validates
        const v1Hash = crypto.createHash('sha256').update('10.000-2.000-12.000-KWD').digest('hex');
        const v1 = {
            carrierRate: 10.0,
            markup: 2.0,
            totalPrice: 12.0,
            currency: 'KWD',
            rateHash: v1Hash,
            expiresAt: new Date(Date.now() + 60000),
        };
        expect(PricingService.validateSnapshot(v1)).toBe(true);
    });

    it('unifies quoteShipment across SELLING_PRICE, RATE_CARD_COST, and FIXED_FEE and aligns resolveEffectiveCarrierPolicy', () => {
        const sellingUser = { id: 'u-sell', organizationId: 'org-selling', organization: { id: 'org-selling', markup: { type: 'PERCENTAGE', percentageValue: 20 } } };
        const sellingQuote = PricingService.quoteShipment({
            user: sellingUser,
            organization: sellingUser.organization,
            carrierCode: 'DGR',
            countryCode: 'US',
            weight: 1.0,
        });
        expect(sellingQuote.markupBasis).toBe('SELLING_PRICE');
        expect(sellingQuote.snapshot.totalPrice).toBe(18.5);
        expect(sellingQuote.snapshot.markup).toBe(0);
        expect(sellingQuote.snapshot.rateCardCost).toBe(12.0);
        expect(sellingQuote.snapshot.carrierQuotedCost).toBeNull();

        const helperPolicy = resolveEffectiveCarrierPolicy({
            targetUser: sellingUser,
            carrierCode: 'DGR',
            availableCarrierCodes: ['DGR', 'ARAMEX'],
        });
        expect(helperPolicy.policySource).toBe('contract_rate_card');
        expect(helperPolicy.markup.flatValue).toBe(0);

        const costOrg = {
            id: 'org-cost',
            markup: {
                type: 'PERCENTAGE',
                percentageValue: 15,
                rateCardMarkup: { type: 'PERCENTAGE', percentageValue: 30 },
            },
        };
        const costUser = { id: 'u-cost', organizationId: 'org-cost', organization: costOrg };
        const costQuote = PricingService.quoteShipment({
            user: costUser,
            organization: costOrg,
            carrierCode: 'DGR',
            countryCode: 'US',
            weight: 1.0,
        });
        expect(costQuote.markupBasis).toBe('RATE_CARD_COST');
        expect(costQuote.pricingBase).toBe(10.0);
        expect(costQuote.rateCardCost).toBe(10.0);
        expect(costQuote.snapshot.markup).toBe(3.0);
        expect(costQuote.snapshot.totalPrice).toBe(13.0);

        const oteQuote = PricingService.quoteShipment({
            user: { id: 'u-ote' },
            organization: { id: 'org-ote', markup: { type: 'PERCENTAGE', percentageValue: 20 } },
            carrierCode: 'OTE_KW',
            countryCode: 'KW',
            weight: 2.0,
        });
        expect(oteQuote.markupBasis).toBe('FIXED_FEE');
        expect(oteQuote.snapshot.totalPrice).toBe(25);
        expect(oteQuote.snapshot.markup).toBe(0);
        expect(oteQuote.snapshot.carrierQuotedCost).toBeNull();
    });
});
