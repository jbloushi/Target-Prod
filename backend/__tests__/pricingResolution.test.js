const RateCardService = require('../src/services/RateCardService');
const PricingService = require('../src/services/pricing.service');
const { validateSections } = require('../src/services/rateCardSchema');

describe('Ticket 03 - Pricing resolution via assignments', () => {
    const orgCard = {
        id: 'card-org-1',
        code: 'ORG_CARD_1',
        name: 'Org Standard Card',
        currency: 'KWD',
        pricingMode: 'SELLING_PRICE',
        status: 'PUBLISHED',
        sections: validateSections([
            {
                id: 'sec-dgr',
                carrierCode: 'DGR',
                title: 'DHL',
                columns: [{ key: '6', label: 'Zone 6', sublabel: 'USA', countries: ['US'] }],
                rows: [0.5, 1.0],
                cells: { '0.5': { '6': 11.0 }, '1': { '6': 14.0 } },
            },
            {
                id: 'sec-aramex',
                carrierCode: 'ARAMEX',
                title: 'Aramex',
                columns: [{ key: 'GCC', label: 'GCC', countries: ['AE'] }],
                rows: [0.5, 1.0],
                cells: { '0.5': { GCC: 4.5 }, '1': { GCC: 5.5 } },
            },
        ]),
    };

    const userCard = {
        id: 'card-user-1',
        code: 'USER_CARD_1',
        name: 'User Custom Perfumes Card',
        currency: 'KWD',
        pricingMode: 'SELLING_PRICE',
        status: 'PUBLISHED',
        sections: validateSections([
            {
                id: 'sec-dgr-user',
                carrierCode: 'DGR',
                title: 'DHL Perfumes',
                columns: [{ key: '6', label: 'Zone 6', sublabel: 'USA', countries: ['US'] }],
                rows: [1.0, 1.5],
                cells: { '1': { '6': 12.5 }, '1.5': { '6': 15.75 } },
            },
        ]),
    };

    beforeEach(() => {
        RateCardService.v2CardsById.set(orgCard.id, orgCard);
        RateCardService.v2CardsByCode.set(orgCard.code, orgCard);
        RateCardService.v2CardsById.set(userCard.id, userCard);
        RateCardService.v2CardsByCode.set(userCard.code, userCard);
        RateCardService.orgAssignments.set('org-1', orgCard.id);
        RateCardService.userAssignments.set('user-override', userCard.id);
    });

    afterEach(() => {
        RateCardService.v2CardsById.delete(orgCard.id);
        RateCardService.v2CardsByCode.delete(orgCard.code);
        RateCardService.v2CardsById.delete(userCard.id);
        RateCardService.v2CardsByCode.delete(userCard.code);
        RateCardService.orgAssignments.delete('org-1');
        RateCardService.userAssignments.delete('user-override');
    });

    it('uses organization card when user has no direct assignment', () => {
        const user = { id: 'user-regular', organizationId: 'org-1' };
        const policy = PricingService.resolveCarrierPricingPolicy(user, 'ARAMEX');
        expect(policy.pricingModel).toBe('RATE_CARD');
        expect(policy.rateCardId).toBe('ORG_CARD_1');

        const price = PricingService.applyCarrierBasePricePolicy(0, user, 'ARAMEX', {
            countryCode: 'AE',
            weight: 0.5,
        });
        expect(price).toBe(4.5);
    });

    it('user card replaces organization card completely (missing carrier goes to fallback, never org card)', () => {
        const user = { id: 'user-override', organizationId: 'org-1' };

        // DGR is on user's card (starts at 1.0 kg -> 0.5 kg resolves to 12.5)
        const dgrPolicy = PricingService.resolveCarrierPricingPolicy(user, 'DGR');
        expect(dgrPolicy.rateCardId).toBe('USER_CARD_1');
        const dgrPrice = PricingService.applyCarrierBasePricePolicy(0, user, 'DGR', {
            countryCode: 'US',
            weight: 0.5,
        });
        expect(dgrPrice).toBe(12.5);

        // ARAMEX is NOT on user's card -> must NOT use ORG_CARD_1 (4.500), falls back to FALLBACK_ARAMEX_GCC (4.750)
        const aramexPolicy = PricingService.resolveCarrierPricingPolicy(user, 'ARAMEX');
        expect(aramexPolicy.pricingModel).toBe('STANDARD');
        expect(aramexPolicy.rateCardId).toBeUndefined();
        const aramexPrice = PricingService.applyCarrierBasePricePolicy(0, user, 'ARAMEX', {
            countryCode: 'AE',
            weight: 0.5,
        });
        expect(aramexPrice).toBe(4.75);
    });

    it('applies price updates immediately to new quotes without affecting prior snapshots', () => {
        const user = { id: 'user-regular', organizationId: 'org-1' };
        const bookedSnapshot = PricingService.applyCarrierBasePricePolicy(0, user, 'ARAMEX', {
            countryCode: 'AE',
            weight: 0.5,
        });
        expect(bookedSnapshot).toBe(4.5);

        // Simulate immediate push of updated price in cache
        const updatedOrgCard = {
            ...orgCard,
            sections: validateSections([
                ...orgCard.sections.filter((s) => s.carrierCode !== 'ARAMEX'),
                {
                    id: 'sec-aramex',
                    carrierCode: 'ARAMEX',
                    title: 'Aramex',
                    columns: [{ key: 'GCC', label: 'GCC', countries: ['AE'] }],
                    rows: [0.5, 1.0],
                    cells: { '0.5': { GCC: 4.9 }, '1': { GCC: 5.9 } },
                },
            ]),
        };
        RateCardService.v2CardsById.set(orgCard.id, updatedOrgCard);
        RateCardService.v2CardsByCode.set(orgCard.code, updatedOrgCard);

        const newQuote = PricingService.applyCarrierBasePricePolicy(0, user, 'ARAMEX', {
            countryCode: 'AE',
            weight: 0.5,
        });
        expect(newQuote).toBe(4.9);
        expect(bookedSnapshot).toBe(4.5);
    });
});
