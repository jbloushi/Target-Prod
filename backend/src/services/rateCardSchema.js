const crypto = require('crypto');

const round3 = (val) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return null;
    return Number(n.toFixed(3));
};

/**
 * Convert a legacy single-carrier JSON rate card into a V2 section object.
 * Preserves all brackets, countryZones, zoneLabels, and over30KgPerKgRate.
 */
function legacyCardToSection(card = {}) {
    const brackets = Array.isArray(card.brackets)
        ? [...card.brackets].sort((a, b) => Number(a.weight) - Number(b.weight))
        : [];

    const zoneKeys = Array.from(
        new Set(brackets.flatMap((b) => Object.keys(b.rates || {})))
    ).sort((a, b) => {
        const na = Number(a);
        const nb = Number(b);
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return a.localeCompare(b);
    });

    const countryZones = card.countryZones || {};
    const countriesByZone = {};
    for (const [country, zone] of Object.entries(countryZones)) {
        const zKey = String(zone);
        if (!countriesByZone[zKey]) countriesByZone[zKey] = [];
        countriesByZone[zKey].push(String(country).toUpperCase());
    }

    const columns = zoneKeys.map((key) => ({
        key: String(key),
        label: card.zoneLabels?.[key] || (/^\d+$/.test(key) ? `Zone ${key}` : String(key)),
        sublabel: card.zoneSublabels?.[key] || '',
        countries: countriesByZone[String(key)] || [],
    }));

    const rows = brackets.map((b) => Number(b.weight));
    const cells = {};
    for (const b of brackets) {
        const wKey = String(Number(b.weight));
        cells[wKey] = {};
        for (const key of zoneKeys) {
            if (b.rates?.[key] !== undefined && b.rates?.[key] !== null) {
                cells[wKey][key] = round3(b.rates[key]);
            }
        }
    }

    return {
        id: card.sectionId || `sec_${String(card.carrierCode || 'DGR').toLowerCase()}_${crypto.randomBytes(3).toString('hex')}`,
        carrierCode: String(card.carrierCode || 'DGR').trim().toUpperCase(),
        serviceCode: card.serviceCode ? String(card.serviceCode).trim().toUpperCase() : '',
        title: card.sectionTitle || card.name || String(card.carrierCode || 'DGR'),
        subtitle: card.subtitle || '',
        appliesTo: card.appliesTo || '',
        defaultZone: card.defaultZone !== undefined ? card.defaultZone : null,
        volumetricDivisor: card.volumetricDivisor || 5000,
        columns,
        rows,
        cells,
        costCells: card.costCells || {},
        overMaxPerKg: card.over30KgPerKgRate || {},
        overMaxCostPerKg: card.overMaxCostPerKg || {},
    };
}

/**
 * Convert a V2 RateCard + one of its sections into the legacy card shape
 * consumed by RateCardService.calculateRate() and PricingService.
 */
function sectionToLegacyCard(card = {}, section = {}) {
    const rows = Array.isArray(section.rows)
        ? [...section.rows].map(Number).filter(Number.isFinite).sort((a, b) => a - b)
        : [];
    const columns = Array.isArray(section.columns) ? section.columns : [];
    const cells = section.cells || {};
    const costCells = section.costCells || {};

    const countryZones = {};
    const zoneLabels = {};
    const zoneSublabels = {};
    for (const col of columns) {
        const key = String(col.key);
        zoneLabels[key] = col.label || key;
        if (col.sublabel) zoneSublabels[key] = col.sublabel;
        for (const c of col.countries || []) {
            countryZones[String(c).trim().toUpperCase()] = key;
        }
    }

    const brackets = rows.map((w) => {
        const wKey = String(w);
        const rowCells = cells[wKey] || cells[w.toFixed(1)] || {};
        const rowCostCells = costCells[wKey] || costCells[w.toFixed(1)] || {};
        const rates = {};
        const costRates = {};
        for (const col of columns) {
            const k = String(col.key);
            if (rowCells[k] !== undefined && rowCells[k] !== null && rowCells[k] !== '') {
                rates[k] = Number(rowCells[k]);
            }
            if (rowCostCells[k] !== undefined && rowCostCells[k] !== null && rowCostCells[k] !== '') {
                costRates[k] = Number(rowCostCells[k]);
            }
        }
        return Object.keys(costRates).length > 0
            ? { weight: w, rates, costRates }
            : { weight: w, rates };
    });

    const maxBracketWeight = rows.length > 0 ? rows[rows.length - 1] : 30.0;
    const weightStep = rows.length >= 2 ? Number((rows[1] - rows[0]).toFixed(3)) : 0.5;
    const pricingMode = card.pricingMode || 'SELLING_PRICE';

    return {
        id: card.code || card.id,
        dbId: card.id,
        name: card.name,
        carrierCode: String(section.carrierCode || 'DGR').toUpperCase(),
        serviceCode: section.serviceCode || undefined,
        currency: card.currency || 'KWD',
        pricingMode,
        isSellingPrice: pricingMode === 'SELLING_PRICE',
        maxBracketWeight,
        weightStep: weightStep > 0 ? weightStep : 0.5,
        volumetricDivisor: section.volumetricDivisor || 5000,
        defaultZone: section.defaultZone !== undefined ? section.defaultZone : undefined,
        countryZones,
        zoneLabels,
        zoneSublabels,
        brackets,
        over30KgPerKgRate: section.overMaxPerKg || {},
        overMaxCostPerKg: section.overMaxCostPerKg || {},
    };
}

/**
 * Validate and normalize an array of V2 sections.
 * Throws a descriptive Error on invalid structure or cell values.
 */
function validateSections(sections, { requireNonEmpty = false } = {}) {
    if (!Array.isArray(sections)) {
        throw new Error('Rate card sections must be an array.');
    }
    if (requireNonEmpty && sections.length === 0) {
        throw new Error('At least one carrier section is required.');
    }

    const seenSectionIds = new Set();
    return sections.map((sec, idx) => {
        if (!sec || typeof sec !== 'object') {
            throw new Error(`Section #${idx + 1} must be an object.`);
        }
        const carrierCode = String(sec.carrierCode || '').trim().toUpperCase();
        if (!carrierCode) {
            throw new Error(`Section #${idx + 1} is missing carrierCode.`);
        }
        const secId = String(sec.id || `sec_${carrierCode.toLowerCase()}_${idx + 1}`).trim();
        if (seenSectionIds.has(secId)) {
            throw new Error(`Duplicate section ID '${secId}'.`);
        }
        seenSectionIds.add(secId);

        const columns = Array.isArray(sec.columns) ? sec.columns : [];
        const seenColKeys = new Set();
        const seenCountries = new Set();
        const cleanColumns = columns.map((col, cIdx) => {
            const key = String(col?.key ?? '').trim();
            if (!key) {
                throw new Error(`Section '${sec.title || carrierCode}' column #${cIdx + 1} is missing key.`);
            }
            if (seenColKeys.has(key)) {
                throw new Error(`Duplicate zone key '${key}' in section '${sec.title || carrierCode}'.`);
            }
            seenColKeys.add(key);

            const countries = Array.isArray(col.countries)
                ? col.countries.map((c) => String(c).trim().toUpperCase()).filter(Boolean)
                : [];
            for (const country of countries) {
                if (seenCountries.has(country)) {
                    throw new Error(`Country '${country}' is assigned to multiple zones in section '${sec.title || carrierCode}'.`);
                }
                seenCountries.add(country);
            }

            return {
                key,
                label: String(col.label || key).trim(),
                sublabel: String(col.sublabel || '').trim(),
                countries,
            };
        });

        const rawRows = Array.isArray(sec.rows) ? sec.rows : [];
        const cleanRows = [];
        const seenWeights = new Set();
        let prevWeight = 0;
        for (const r of rawRows) {
            const w = Number(r);
            if (!Number.isFinite(w) || w <= 0) {
                throw new Error(`Invalid weight '${r}' in section '${sec.title || carrierCode}'.`);
            }
            const roundedW = Number(w.toFixed(3));
            if (seenWeights.has(roundedW)) {
                throw new Error(`Duplicate weight '${roundedW}' in section '${sec.title || carrierCode}'.`);
            }
            if (roundedW <= prevWeight) {
                throw new Error(`Weights must be strictly ascending in section '${sec.title || carrierCode}' (${roundedW} <= ${prevWeight}).`);
            }
            seenWeights.add(roundedW);
            prevWeight = roundedW;
            cleanRows.push(roundedW);
        }

        const normalizeCellMap = (rawMap, label) => {
            const out = {};
            if (!rawMap || typeof rawMap !== 'object') return out;
            for (const w of cleanRows) {
                const wKey = String(w);
                const rowObj = rawMap[wKey] || rawMap[w.toFixed(1)] || {};
                out[wKey] = {};
                for (const col of cleanColumns) {
                    const val = rowObj[col.key];
                    if (val === undefined || val === null || val === '') continue;
                    const num = Number(val);
                    if (!Number.isFinite(num) || num < 0) {
                        throw new Error(`Invalid ${label} '${val}' at ${w}kg / ${col.label} in section '${sec.title || carrierCode}'.`);
                    }
                    out[wKey][col.key] = Number(num.toFixed(3));
                }
            }
            return out;
        };

        const normalizeOverMaxMap = (rawMap, label) => {
            const out = {};
            if (!rawMap || typeof rawMap !== 'object') return out;
            for (const [k, v] of Object.entries(rawMap)) {
                if (v === undefined || v === null || v === '') continue;
                const num = Number(v);
                if (!Number.isFinite(num) || num < 0) {
                    throw new Error(`Invalid ${label} '${v}' for zone '${k}'.`);
                }
                out[String(k)] = Number(num.toFixed(3));
            }
            return out;
        };

        return {
            id: secId,
            carrierCode,
            serviceCode: sec.serviceCode ? String(sec.serviceCode).trim().toUpperCase() : '',
            title: String(sec.title || carrierCode).trim(),
            subtitle: String(sec.subtitle || '').trim(),
            appliesTo: String(sec.appliesTo || '').trim(),
            defaultZone: sec.defaultZone !== undefined && sec.defaultZone !== null ? sec.defaultZone : null,
            volumetricDivisor: Number(sec.volumetricDivisor) > 0 ? Number(sec.volumetricDivisor) : 5000,
            columns: cleanColumns,
            rows: cleanRows,
            cells: normalizeCellMap(sec.cells, 'price'),
            costCells: normalizeCellMap(sec.costCells, 'cost'),
            overMaxPerKg: normalizeOverMaxMap(sec.overMaxPerKg, 'over-max rate'),
            overMaxCostPerKg: normalizeOverMaxMap(sec.overMaxCostPerKg, 'over-max cost rate'),
        };
    });
}

/**
 * Compute cell-level differences between two normalized section arrays.
 */
function diffRateCardSections(oldSections = [], newSections = []) {
    const changes = [];
    const oldById = new Map((oldSections || []).map((s) => [s.id || s.carrierCode, s]));
    const newById = new Map((newSections || []).map((s) => [s.id || s.carrierCode, s]));

    const allKeys = new Set([...oldById.keys(), ...newById.keys()]);
    for (const secKey of allKeys) {
        const oldSec = oldById.get(secKey);
        const newSec = newById.get(secKey);
        const sectionTitle = newSec?.title || oldSec?.title || secKey;
        const carrierCode = newSec?.carrierCode || oldSec?.carrierCode || '';

        const colLabelMap = new Map();
        for (const col of oldSec?.columns || []) colLabelMap.set(col.key, col.label || col.key);
        for (const col of newSec?.columns || []) colLabelMap.set(col.key, col.label || col.key);

        const allWeights = Array.from(new Set([
            ...(oldSec?.rows || []),
            ...(newSec?.rows || []),
        ])).sort((a, b) => a - b);

        const allCols = Array.from(colLabelMap.keys());
        for (const w of allWeights) {
            const wKey = String(w);
            for (const cKey of allCols) {
                for (const field of ['cells', 'costCells']) {
                    const oldVal = oldSec?.[field]?.[wKey]?.[cKey] ?? null;
                    const newVal = newSec?.[field]?.[wKey]?.[cKey] ?? null;
                    if (oldVal !== newVal) {
                        changes.push({
                            sectionId: secKey,
                            sectionTitle,
                            carrierCode,
                            field,
                            weightKg: w,
                            columnKey: cKey,
                            columnLabel: colLabelMap.get(cKey) || cKey,
                            oldValue: oldVal,
                            newValue: newVal,
                        });
                    }
                }
            }
        }
    }

    return {
        count: changes.length,
        changes,
    };
}

module.exports = {
    legacyCardToSection,
    sectionToLegacyCard,
    validateSections,
    diffRateCardSections,
};
