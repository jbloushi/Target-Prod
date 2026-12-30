const RateCardService = require('../src/services/RateCardService');
const {
    legacyCardToSection,
    sectionToLegacyCard,
    validateSections,
    diffRateCardSections,
} = require('../src/services/rateCardSchema');

describe('Ticket 01 - Rate card schema conversion, validation, and quote parity', () => {
    const sampleCards = [
        { code: '5535_AMANI', carrier: 'DGR', country: 'US', weight: 3.0 },
        { code: '5535_AMANI', carrier: 'DGR', country: 'SA', weight: 1.5 },
        { code: 'FALLBACK_ARAMEX_GCC', carrier: 'ARAMEX', country: 'AE', weight: 2.0 },
        { code: 'FALLBACK_DHL_EXPORT', carrier: 'DGR', country: 'GB', weight: 5.0 },
        { code: 'FALLBACK_ECONOMY_GCC', carrier: 'OTE', country: 'KW', weight: 1.0 },
    ];

    it('preserves identical quotes after converting legacy JSON cards to V2 sections and back', () => {
        for (const sample of sampleCards) {
            const legacy = RateCardService.getRateCard(sample.code);
            expect(legacy).toBeTruthy();

            const before = RateCardService.calculateRate({
                rateCardId: sample.code,
                carrierCode: sample.carrier,
                countryCode: sample.country,
                weight: sample.weight,
            });

            const section = legacyCardToSection(legacy);
            const validated = validateSections([section], { requireNonEmpty: true });
            const roundTripped = sectionToLegacyCard({ code: legacy.id, name: legacy.name, currency: legacy.currency, pricingMode: legacy.pricingMode }, validated[0]);

            RateCardService.rateCards.set(`TEST_${sample.code}`, roundTripped);
            const after = RateCardService.calculateRate({
                rateCardId: `TEST_${sample.code}`,
                carrierCode: sample.carrier,
                countryCode: sample.country,
                weight: sample.weight,
            });
            RateCardService.rateCards.delete(`TEST_${sample.code}`);

            expect(after.baseRate).toBe(before.baseRate);
            expect(after.totalPrice).toBe(before.totalPrice);
            expect(after.zone).toBe(before.zone);
        }
    });

    it('validates ascending weights, unique zone keys, and country uniqueness per section', () => {
        expect(() => validateSections([{
            carrierCode: 'DGR',
            columns: [{ key: '1', label: 'GCC', countries: ['SA'] }],
            rows: [2.0, 1.0],
            cells: {},
        }])).toThrow(/strictly ascending/i);

        expect(() => validateSections([{
            carrierCode: 'DGR',
            columns: [
                { key: '1', label: 'GCC', countries: ['SA'] },
                { key: '2', label: 'Iraq', countries: ['SA'] },
            ],
            rows: [1.0],
            cells: {},
        }])).toThrow(/multiple zones/i);

        expect(() => validateSections([{
            carrierCode: 'DGR',
            columns: [{ key: '1', label: 'GCC', countries: ['SA'] }],
            rows: [1.0],
            cells: { '1': { '1': -5 } },
        }])).toThrow(/Invalid price/i);
    });

    it('computes exact cell-level diffs between sections', () => {
        const oldSec = validateSections([{
            id: 'sec1',
            carrierCode: 'ARAMEX',
            title: 'Aramex',
            columns: [{ key: 'GCC', label: 'GCC', countries: ['SA'] }],
            rows: [0.5, 1.0],
            cells: { '0.5': { GCC: 4.5 }, '1': { GCC: 5.5 } },
        }]);
        const newSec = validateSections([{
            id: 'sec1',
            carrierCode: 'ARAMEX',
            title: 'Aramex',
            columns: [{ key: 'GCC', label: 'GCC', countries: ['SA'] }],
            rows: [0.5, 1.0],
            cells: { '0.5': { GCC: 4.75 }, '1': { GCC: 5.5 } },
        }]);

        const diff = diffRateCardSections(oldSec, newSec);
        expect(diff.count).toBe(1);
        expect(diff.changes[0]).toMatchObject({
            sectionTitle: 'Aramex',
            weightKg: 0.5,
            columnLabel: 'GCC',
            oldValue: 4.5,
            newValue: 4.75,
        });
    });

    it('resolves DHL cards starting at 1.0 kg when shipment weight is 0.5 kg', () => {
        const dhlPerfume = sectionToLegacyCard(
            { code: 'PERFUME_TEST', name: 'Perfumes' },
            validateSections([{
                id: 'dhl',
                carrierCode: 'DGR',
                title: 'DHL',
                columns: [
                    { key: '4', label: 'Zone 4', sublabel: 'Europe', countries: ['GB'] },
                    { key: '6', label: 'Zone 6', sublabel: 'USA', countries: ['US'] },
                ],
                rows: [1.0, 1.5, 2.0],
                cells: {
                    '1': { '4': 10.5, '6': 12.5 },
                    '1.5': { '4': 12.5, '6': 15.75 },
                    '2': { '4': 16.5, '6': 18.25 },
                },
            }])[0]
        );
        RateCardService.rateCards.set('PERFUME_TEST', dhlPerfume);
        const res = RateCardService.calculateRate({
            rateCardId: 'PERFUME_TEST',
            carrierCode: 'DGR',
            countryCode: 'US',
            weight: 0.5,
        });
        RateCardService.rateCards.delete('PERFUME_TEST');
        expect(res.baseRate).toBe(12.5);
    });

    it('preserves brackets, cells, and countryZones when importing Excel for V2 rate cards', async () => {
        const XLSX = require('xlsx');
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
            ['Weight (kg)', 'Zone 1'],
            [0.5, 4.75],
            [1.0, 5.75],
            [1.5, 6.75],
        ]), 'Rates');
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
            ['Country', 'Zone'],
            ['KW', 1],
            ['SA', 1],
            ['AE', 1],
        ]), 'Countries');

        const base64 = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }).toString('base64');
        const parsed = await RateCardService.importRateCardFromBase64({
            id: 'TEST_ARAMEX_IMPORT',
            name: 'Test Aramex Import',
            carrierCode: 'ARAMEX',
            currency: 'KWD',
            pricingMode: 'SELLING_PRICE',
            fileBase64: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${base64}`,
            returnFull: true,
            persistFile: false,
        });

        const sections = validateSections([legacyCardToSection(parsed)], { requireNonEmpty: true });
        expect(sections).toHaveLength(1);
        expect(sections[0].carrierCode).toBe('ARAMEX');
        expect(sections[0].rows).toEqual([0.5, 1, 1.5]);
        expect(sections[0].columns).toHaveLength(1);
        expect(sections[0].columns[0].countries).toEqual(['KW', 'SA', 'AE']);
        expect(sections[0].cells['0.5']['1']).toBe(4.75);
        expect(sections[0].cells['1']['1']).toBe(5.75);
        expect(sections[0].cells['1.5']['1']).toBe(6.75);
    });

    it('extrapolates weights above maxBracket in card weight steps using overMaxPerKg or last-two-row slope', () => {
        const aramexCard = sectionToLegacyCard(
            { code: 'TEST_OVERMAX_ARAMEX', name: 'Test Overmax Aramex', currency: 'KWD', pricingMode: 'SELLING_PRICE' },
            validateSections([{
                id: 'aramex',
                carrierCode: 'ARAMEX',
                title: 'Aramex GCC',
                columns: [{ key: '1', label: 'GCC', countries: ['KW', 'SA', 'AE', 'BH', 'OM', 'QA'] }],
                rows: [9.0, 9.5, 10.0],
                cells: { '9': { '1': 21.75 }, '9.5': { '1': 22.75 }, '10': { '1': 23.75 } },
                overMaxPerKg: {},
            }])[0]
        );
        RateCardService.rateCards.set('TEST_OVERMAX_ARAMEX', aramexCard);
        try {
            const at10_5 = RateCardService.calculateRate({ rateCardId: 'TEST_OVERMAX_ARAMEX', carrierCode: 'ARAMEX', countryCode: 'AE', weight: 10.5 });
            const at11_0 = RateCardService.calculateRate({ rateCardId: 'TEST_OVERMAX_ARAMEX', carrierCode: 'ARAMEX', countryCode: 'AE', weight: 11.0 });
            const at12_3 = RateCardService.calculateRate({ rateCardId: 'TEST_OVERMAX_ARAMEX', carrierCode: 'ARAMEX', countryCode: 'AE', weight: 12.3 });
            expect(at10_5.totalPrice).toBe(24.75);
            expect(at11_0.totalPrice).toBe(25.75);
            expect(at12_3.totalPrice).toBe(28.75);
        } finally {
            RateCardService.rateCards.delete('TEST_OVERMAX_ARAMEX');
        }
    });
});
