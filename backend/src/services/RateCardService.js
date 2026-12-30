const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const dhlZones = require('../constants/dhlZones.json');
const { prisma } = require('../config/database');
const {
    legacyCardToSection,
    sectionToLegacyCard,
    validateSections,
    diffRateCardSections,
} = require('./rateCardSchema');

const SYSTEM_CARD_CODES = new Set([
    '5535_AMANI',
    'DHL_5535_AMANI',
    'FALLBACK_ARAMEX_GCC',
    'FALLBACK_DHL_EXPORT',
    'FALLBACK_ECONOMY_GCC',
]);

function normalizePricingMode(mode) {
    const upper = String(mode || 'SELLING_PRICE').trim().toUpperCase();
    if (upper === 'RATE_CARD_COST') return 'RATE_CARD_COST';
    if (upper === 'BASE_COST') return 'BASE_COST';
    return 'SELLING_PRICE';
}

function isCostPricingMode(mode) {
    const upper = String(mode || '').trim().toUpperCase();
    return upper === 'RATE_CARD_COST' || upper === 'BASE_COST';
}

class RateCardService {
    constructor() {
        this.rateCards = new Map();
        this.v2CardsById = new Map();
        this.v2CardsByCode = new Map();
        this.userAssignments = new Map(); // userId -> rateCardId
        this.orgAssignments = new Map();  // organizationId -> rateCardId
        this._dbSynced = false;
        this.loadRateCards();
    }

    /**
     * Loads all rate card definitions from constants/rateCards
     */
    loadRateCards() {
        try {
            const rateCardsDir = path.join(__dirname, '../constants/rateCards');
            if (!fs.existsSync(rateCardsDir)) {
                return;
            }

            this.rateCards.clear();
            const files = fs.readdirSync(rateCardsDir).filter(f => f.endsWith('.json'));
            for (const file of files) {
                try {
                    const filePath = path.join(rateCardsDir, file);
                    const content = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
                    if (content?.id) {
                        this.rateCards.set(String(content.id).toUpperCase(), content);
                    }
                } catch (err) {
                    logger.error(`Failed to load rate card file ${file}:`, err.message);
                }
            }
            logger.info(`Loaded ${this.rateCards.size} rate cards into RateCardService`);
        } catch (error) {
            logger.error('Error initializing RateCardService rate cards:', error.message);
        }
    }

    /**
     * List all available rate cards, optionally filtered by carrier
     * @param {string} [carrierCode]
     * @returns {Array<Object>}
     */
    listRateCards(carrierCode) {
        const cards = Array.from(this.rateCards.values());
        if (!carrierCode) return cards.map(c => this._summarizeCard(c));
        const normalized = String(carrierCode).trim().toUpperCase();
        return cards
            .filter(c => String(c.carrierCode || '').toUpperCase() === normalized)
            .map(c => this._summarizeCard(c));
    }

    _summarizeCard(card) {
        const zones = card.brackets?.[0]?.rates ? Object.keys(card.brackets[0].rates).sort((a,b)=>Number(a)-Number(b)) : [];
        return {
            id: card.id,
            name: card.name,
            carrierCode: card.carrierCode,
            currency: card.currency || 'KWD',
            pricingMode: card.pricingMode || 'SELLING_PRICE',
            isSellingPrice: card.pricingMode === 'SELLING_PRICE',
            maxBracketWeight: card.maxBracketWeight || 30.0,
            weightStep: card.weightStep || 0.5,
            totalBrackets: Array.isArray(card.brackets) ? card.brackets.length : 0,
            zones,
            over30KgPerKgRate: card.over30KgPerKgRate || {}
        };
    }

    /**
     * Resolve Target's Master Carrier Wholesale Cost tariff for a carrier & corridor,
     * independent of how the customer is billed (SELLING_PRICE card, FIXED_FEE, etc.).
     * Prefers cards with pricingMode === 'RATE_CARD_COST' / 'BASE_COST' and code starting with 'MASTER_COST_'.
     */
    resolveMasterCost({ carrierCode, countryCode, weight, packages, volumetricDivisor }) {
        if (!carrierCode || !countryCode) return null;
        const normCarrier = String(carrierCode).trim().toUpperCase();
        const aliases = normCarrier === 'DGR2' ? ['DGR2', 'DGR', 'DHL']
            : normCarrier === 'DGR' ? ['DGR', 'DGR2', 'DHL']
            : normCarrier === 'DHL' ? ['DHL', 'DGR', 'DGR2']
            : [normCarrier];

        const candidates = [];
        for (const card of this.rateCards.values()) {
            const cardCarrier = String(card.carrierCode || '').trim().toUpperCase();
            if (!aliases.includes(cardCarrier)) continue;
            if (!isCostPricingMode(card.pricingMode)) continue;
            const codeUpper = String(card.id || card.code || '').toUpperCase();
            const v2Card = this.v2CardsByCode.get(codeUpper);
            if (v2Card && v2Card.status === 'ARCHIVED') continue;
            const score = (codeUpper.startsWith('MASTER_COST_') ? 100 : 0)
                + (cardCarrier === normCarrier ? 20 : 0)
                + (v2Card?.status === 'PUBLISHED' ? 10 : 0);
            candidates.push({ card, score });
        }

        candidates.sort((a, b) => b.score - a.score);
        for (const { card } of candidates) {
            try {
                const calc = this.calculateRate({
                    rateCardId: card.id,
                    carrierCode: card.carrierCode || normCarrier,
                    countryCode,
                    weight,
                    packages,
                    volumetricDivisor,
                });
                const costVal = calc.costRate ?? calc.rateCardCost ?? calc.totalPrice;
                if (costVal !== null && costVal !== undefined && Number.isFinite(Number(costVal))) {
                    return {
                        rateCardCost: Number(Number(costVal).toFixed(3)),
                        currency: calc.currency || card.currency || 'KWD',
                        masterCardId: card.id,
                        zone: calc.zone,
                    };
                }
            } catch {
                // Try next candidate if zone/weight bracket not covered
            }
        }
        return null;
    }

    /**
     * Import a new rate card from base64 Excel (.xlsx) file
     * Uses native Node.js XLSX parsing for maximum performance and zero dependency on Python/openpyxl.
     * @param {Object} options
     * @param {string} options.id - Unique ID e.g. '6000_KHALID'
     * @param {string} options.name - Display name e.g. '6000 - Khalid'
     * @param {string} [options.carrierCode='DGR']
     * @param {string} [options.currency='KWD']
     * @param {string} [options.pricingMode='SELLING_PRICE']
     * @param {string} options.fileBase64 - Base64 encoded Excel content
     * @returns {Promise<Object>} Created rate card summary
     */
    async importRateCardFromBase64({
        id,
        name,
        carrierCode = 'DGR',
        currency = 'KWD',
        pricingMode = 'SELLING_PRICE',
        fileBase64,
        returnFull = false,
        persistFile = true,
    }) {
        const cleanId = String(id || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
        if (!cleanId) throw new Error('Valid rate card ID is required.');
        if (!name) throw new Error('Rate card display name is required.');
        if (!fileBase64) throw new Error('Excel file base64 content is required.');

        // Strip data URI prefix if present
        const rawBase64 = fileBase64.replace(/^data:.*?;base64,/, '');
        const buffer = Buffer.from(rawBase64, 'base64');
        if (buffer.length < 50) {
            throw new Error('Invalid or empty file content.');
        }

        let rateCardData;

        try {
            const XLSX = require('xlsx');
            const workbook = XLSX.read(buffer, { type: 'buffer' });
            if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
                throw new Error('The uploaded Excel workbook contains no sheets.');
            }

            const sheetName = workbook.SheetNames[0];
            const ws = workbook.Sheets[sheetName];
            const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });
            if (!data || data.length < 2) {
                throw new Error('Excel sheet contains no rate data rows.');
            }

            // Headers in row 0
            const headers = (data[0] || []).map(h => String(h || '').trim());
            const zoneCols = {};
            headers.forEach((h, colIdx) => {
                if (colIdx === 0) return;
                const cleaned = h.replace(/[\s.]+/g, '').toUpperCase();
                if (cleaned.includes('ZONE')) {
                    const zoneNum = cleaned.replace('ZONE', '');
                    zoneCols[zoneNum] = colIdx;
                }
            });

            if (Object.keys(zoneCols).length === 0) {
                throw new Error('No Zone columns found. Header must include columns like "Zone 1", "Zone 2", ... up to "Zone 9".');
            }

            const brackets = [];
            for (let r = 1; r < data.length; r++) {
                const row = data[r];
                if (!row) continue;
                const rawWeight = row[0];
                if (rawWeight === null || rawWeight === undefined || rawWeight === '') continue;
                const weight = Number(rawWeight);
                if (isNaN(weight) || weight <= 0) continue;

                const rates = {};
                for (const [zoneNum, colIdx] of Object.entries(zoneCols)) {
                    const val = row[colIdx];
                    if (val !== null && val !== undefined && val !== '') {
                        const numVal = Number(val);
                        if (!isNaN(numVal)) {
                            rates[zoneNum] = Number(numVal.toFixed(4));
                        }
                    }
                }

                brackets.push({
                    weight: Number(weight.toFixed(2)),
                    rates
                });
            }

            if (brackets.length === 0) {
                throw new Error('No valid rate rows found in the uploaded Excel sheet.');
            }

            brackets.sort((a, b) => a.weight - b.weight);
            const maxWeight = brackets[brackets.length - 1].weight;
            const step = brackets.length > 1 ? Number((brackets[1].weight - brackets[0].weight).toFixed(2)) : 0.5;

            // Marginal excess rate over 30kg
            const over30KgPerKgRate = {};
            if (brackets.length >= 2) {
                const last = brackets[brackets.length - 1].rates;
                const secondLast = brackets[brackets.length - 2].rates;
                const wDiff = brackets[brackets.length - 1].weight - brackets[brackets.length - 2].weight;
                for (const zoneNum of Object.keys(zoneCols)) {
                    if (last[zoneNum] !== undefined && secondLast[zoneNum] !== undefined && wDiff > 0) {
                        const diff = last[zoneNum] - secondLast[zoneNum];
                        over30KgPerKgRate[zoneNum] = Number((diff / wDiff).toFixed(4));
                    }
                }
            }

            // Optional country->zone sheet (SMSA and other non-DHL carriers):
            // a sheet named like 'Countries'/'Zones' with columns: Country (ISO-2), Zone.
            const countryZones = {};
            const zoneSheetName = workbook.SheetNames.slice(1).find(n => /countr|zone/i.test(n));
            if (zoneSheetName) {
                const zoneRows = XLSX.utils.sheet_to_json(workbook.Sheets[zoneSheetName], { header: 1, defval: null });
                for (let r = 1; r < zoneRows.length; r++) {
                    const [country, zone] = zoneRows[r] || [];
                    const iso = String(country || '').trim().toUpperCase();
                    const z = Number(zone);
                    if (iso && Number.isFinite(z) && z > 0) countryZones[iso] = z;
                }
            }

            rateCardData = {
                id: cleanId,
                name: String(name).trim(),
                carrierCode: String(carrierCode || 'DGR').trim().toUpperCase(),
                currency: String(currency || 'KWD').trim().toUpperCase(),
                pricingMode: normalizePricingMode(pricingMode),
                maxBracketWeight: maxWeight,
                weightStep: step,
                brackets,
                over30KgPerKgRate,
                ...(Object.keys(countryZones).length ? { countryZones } : {}),
                createdAt: new Date().toISOString()
            };
        } catch (parseError) {
            logger.warn('Native XLSX parse failed or unavailable, falling back to python script:', parseError.message);
            rateCardData = await this._importWithPythonFallback({
                id: cleanId,
                name,
                carrierCode,
                currency,
                pricingMode,
                buffer
            });
        }

        if (!persistFile) {
            return returnFull ? rateCardData : this._summarizeCard(rateCardData);
        }

        // Save JSON directly to constants/rateCards
        const rateCardsDir = path.join(__dirname, '../constants/rateCards');
        if (!fs.existsSync(rateCardsDir)) {
            fs.mkdirSync(rateCardsDir, { recursive: true });
        }

        const filename = `${rateCardData.carrierCode.toLowerCase()}_${cleanId.toLowerCase()}.json`;
        const targetPath = path.join(rateCardsDir, filename);
        fs.writeFileSync(targetPath, JSON.stringify(rateCardData, null, 2), 'utf-8');

        // Reload cache
        this.loadRateCards();

        const card = this.rateCards.get(cleanId) || rateCardData;
        if (!card) {
            throw new Error(`Rate card '${cleanId}' was saved but could not be loaded into cache.`);
        }

        logger.info(`Rate card '${cleanId}' successfully imported and active at ${targetPath}`);
        return returnFull ? card : this._summarizeCard(card);
    }

    async _importWithPythonFallback({ id, name, carrierCode, currency, pricingMode, buffer }) {
        const { execFile } = require('child_process');
        const tempDir = path.resolve(__dirname, '../../uploads');
        if (!fs.existsSync(tempDir)) {
            fs.mkdirSync(tempDir, { recursive: true });
        }
        const tempFilePath = path.join(tempDir, `temp_rc_${Date.now()}_${id}.xlsx`);
        fs.writeFileSync(tempFilePath, buffer);

        const scriptPath = path.resolve(__dirname, '../../scripts/import-rate-card.py');
        const pythonCmd = process.platform === 'win32' ? 'python' : (process.env.PYTHON_BIN || 'python3');

        return new Promise((resolve, reject) => {
            execFile(
                pythonCmd,
                [
                    scriptPath,
                    '--file', tempFilePath,
                    '--id', id,
                    '--name', String(name).trim(),
                    '--carrier', String(carrierCode || 'DGR').trim().toUpperCase(),
                    '--currency', String(currency || 'KWD').trim().toUpperCase(),
                    '--mode', normalizePricingMode(pricingMode)
                ],
                (error, stdout, stderr) => {
                    try {
                        if (fs.existsSync(tempFilePath)) fs.unlinkSync(tempFilePath);
                    } catch (_) {}

                    if (error) {
                        return reject(new Error(stderr || error.message || 'Failed to process Excel rate card'));
                    }

                    const filename = `${String(carrierCode || 'DGR').toLowerCase()}_${id.toLowerCase()}.json`;
                    const savedPath = path.join(__dirname, '../constants/rateCards', filename);
                    if (fs.existsSync(savedPath)) {
                        try {
                            const content = JSON.parse(fs.readFileSync(savedPath, 'utf-8'));
                            return resolve(content);
                        } catch (_) {}
                    }
                    resolve({
                        id,
                        name,
                        carrierCode: String(carrierCode || 'DGR').toUpperCase(),
                        currency: String(currency || 'KWD').toUpperCase(),
                        pricingMode
                    });
                }
            );
        });
    }

    /**
     * Delete a rate card file
     * @param {string} rateCardId
     */
    deleteRateCard(rateCardId) {
        const cleanId = String(rateCardId || '').trim().toUpperCase();
        if (!cleanId) throw new Error('Rate card ID is required.');
        if (cleanId === '5535_AMANI' || cleanId === 'DHL_5535_AMANI') {
            throw new Error('Cannot delete default system rate card.');
        }

        const rateCardsDir = path.join(__dirname, '../constants/rateCards');
        if (!fs.existsSync(rateCardsDir)) return false;

        const files = fs.readdirSync(rateCardsDir).filter(f => f.endsWith('.json'));
        let deleted = false;
        for (const file of files) {
            const filePath = path.join(rateCardsDir, file);
            try {
                const content = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
                if (String(content?.id || '').toUpperCase() === cleanId) {
                    fs.unlinkSync(filePath);
                    deleted = true;
                    logger.info(`Deleted rate card file: ${filePath}`);
                    break;
                }
            } catch (_) {}
        }

        if (!deleted) {
            throw new Error(`Rate card '${cleanId}' not found.`);
        }

        this.loadRateCards();
        return true;
    }

    /**
     * Get a specific rate card by ID/code, optionally matching a specific carrierCode section
     * @param {string} rateCardId
     * @param {string} [carrierCode]
     * @returns {Object|null}
     */
    getRateCard(rateCardId, carrierCode = null) {
        if (!rateCardId) return null;
        const key = String(rateCardId).trim();
        const upperKey = key.toUpperCase();

        // Check V2 cache first (by UUID or uppercase code)
        const v2Card = this.v2CardsById.get(key) || this.v2CardsByCode.get(upperKey);
        if (v2Card) {
            const sections = Array.isArray(v2Card.sections) ? v2Card.sections : [];
            if (carrierCode) {
                const normCarrier = String(carrierCode).trim().toUpperCase();
                const matched = sections.find((s) => String(s.carrierCode || '').toUpperCase() === normCarrier);
                if (!matched) return null;
                return sectionToLegacyCard(v2Card, matched);
            }
            if (sections.length > 0) {
                return sectionToLegacyCard(v2Card, sections[0]);
            }
        }

        const legacy = this.rateCards.get(upperKey) || null;
        if (legacy && carrierCode) {
            const normCarrier = String(carrierCode).trim().toUpperCase();
            if (String(legacy.carrierCode || '').toUpperCase() !== normCarrier) {
                return null;
            }
        }
        return legacy;
    }

    /**
     * Synchronous lookup of the V2 RateCard assigned to a user or their organization.
     * User assignment completely overrides organization assignment.
     * @param {string} userId
     * @param {string} [organizationId]
     * @returns {Object|null} V2 RateCard object (with sections) or null
     */
    getAssignedCardForUser(userId, organizationId) {
        if (userId && this.userAssignments.has(userId)) {
            const cardId = this.userAssignments.get(userId);
            const card = this.v2CardsById.get(cardId);
            if (card && card.status === 'PUBLISHED') return card;
        }
        if (organizationId && this.orgAssignments.has(organizationId)) {
            const cardId = this.orgAssignments.get(organizationId);
            const card = this.v2CardsById.get(cardId);
            if (card && card.status === 'PUBLISHED') return card;
        }
        return null;
    }

    /**
     * Load all RateCard and RateCardAssignment rows from DB into the in-memory cache.
     */
    async syncFromDb() {
        if (!prisma?.rateCard) return;
        const [cards, assignments] = await Promise.all([
            prisma.rateCard.findMany({ orderBy: { createdAt: 'asc' } }),
            prisma.rateCardAssignment.findMany(),
        ]);

        this.v2CardsById.clear();
        this.v2CardsByCode.clear();
        this.userAssignments.clear();
        this.orgAssignments.clear();

        for (const card of cards) {
            this.v2CardsById.set(card.id, card);
            this.v2CardsByCode.set(String(card.code).toUpperCase(), card);
            const sections = Array.isArray(card.sections) ? card.sections : [];
            if (sections.length > 0) {
                this.rateCards.set(String(card.code).toUpperCase(), sectionToLegacyCard(card, sections[0]));
            }
        }

        for (const a of assignments) {
            if (a.userId) this.userAssignments.set(a.userId, a.rateCardId);
            if (a.organizationId) this.orgAssignments.set(a.organizationId, a.rateCardId);
        }

        this._dbSynced = true;
        logger.info(`Synced ${cards.length} rate cards and ${assignments.length} assignments from DB`);
    }

    /**
     * Idempotent migration: imports JSON rate cards from constants/rateCards and
     * per-user carrierConfig.pricingByCarrier.rateCardId assignments into DB.
     */
    async migrateLegacyToDb() {
        if (!prisma?.rateCard) return { importedCards: 0, migratedAssignments: 0 };

        let importedCards = 0;
        const rateCardsDir = path.join(__dirname, '../constants/rateCards');
        if (fs.existsSync(rateCardsDir)) {
            const files = fs.readdirSync(rateCardsDir).filter((f) => f.endsWith('.json'));
            for (const file of files) {
                try {
                    const content = JSON.parse(fs.readFileSync(path.join(rateCardsDir, file), 'utf-8'));
                    if (!content?.id) continue;
                    const code = String(content.id).trim().toUpperCase();
                    const existing = await prisma.rateCard.findUnique({ where: { code } });
                    if (!existing) {
                        const sections = validateSections([legacyCardToSection(content)]);
                        await prisma.rateCard.create({
                            data: {
                                code,
                                name: content.name || code,
                                currency: content.currency || 'KWD',
                                pricingMode: content.pricingMode || 'SELLING_PRICE',
                                status: 'PUBLISHED',
                                isSystem: SYSTEM_CARD_CODES.has(code),
                                version: 1,
                                sections,
                                publishedAt: new Date(),
                                revisions: {
                                    create: {
                                        version: 1,
                                        name: content.name || code,
                                        currency: content.currency || 'KWD',
                                        pricingMode: content.pricingMode || 'SELLING_PRICE',
                                        sections,
                                        summary: 'Initial import from legacy JSON rate card',
                                    },
                                },
                            },
                        });
                        importedCards += 1;
                    }
                } catch (err) {
                    logger.error(`Failed migrating legacy rate card ${file}:`, err.message);
                }
            }
        }

        let migratedAssignments = 0;
        const users = await prisma.user.findMany({
            select: { id: true, carrierConfig: true, agentPolicy: true },
        });
        for (const u of users) {
            const byCarrier = {
                ...(u.agentPolicy?.carrierPricing || {}),
                ...(u.carrierConfig?.pricingByCarrier || {}),
            };
            const firstWithCard = Object.values(byCarrier).find((p) => p?.rateCardId);
            if (!firstWithCard?.rateCardId) continue;

            const code = String(firstWithCard.rateCardId).trim().toUpperCase();
            const card = await prisma.rateCard.findUnique({ where: { code } });
            if (!card) continue;

            const existingAssign = await prisma.rateCardAssignment.findUnique({ where: { userId: u.id } });
            if (!existingAssign) {
                await prisma.rateCardAssignment.create({
                    data: { rateCardId: card.id, userId: u.id },
                });
                migratedAssignments += 1;
            }
        }

        await this.syncFromDb();
        return { importedCards, migratedAssignments };
    }

    async ensureInitialized() {
        try {
            if (!prisma?.rateCard) return;
            const count = await prisma.rateCard.count();
            if (count === 0) {
                await this.migrateLegacyToDb();
            } else {
                await this.syncFromDb();
            }
        } catch (err) {
            logger.warn(`RateCardService DB initialization skipped: ${err.message}`);
        }
    }

    /**
     * Set or clear the single RateCardAssignment for an organization or user.
     * Passing rateCardId = null/'' removes any existing assignment.
     */
    async setSingleTargetAssignment({ organizationId = null, userId = null, rateCardId = null, assignedById = null }) {
        if (!prisma?.rateCardAssignment) return null;
        const targetWhere = organizationId ? { organizationId } : { userId };
        if (!organizationId && !userId) return null;

        const cleanCardId = rateCardId ? String(rateCardId).trim() : '';
        if (!cleanCardId) {
            await prisma.rateCardAssignment.deleteMany({ where: targetWhere });
            await this.syncFromDb();
            return null;
        }

        const card = await prisma.rateCard.findFirst({
            where: { OR: [{ id: cleanCardId }, { code: cleanCardId.toUpperCase() }] },
        });
        if (!card) {
            throw new Error(`Rate card '${cleanCardId}' not found.`);
        }

        await prisma.$transaction(async (tx) => {
            await tx.rateCardAssignment.deleteMany({ where: targetWhere });
            await tx.rateCardAssignment.create({
                data: {
                    rateCardId: card.id,
                    ...(organizationId ? { organizationId } : { userId }),
                    assignedById,
                },
            });
        });
        await this.syncFromDb();
        return card;
    }

    /**
     * Helper to normalize 2-letter / 3-letter country codes or country names
     */
    normalizeCountryCode(countryInput) {
        if (!countryInput) return '';
        const clean = String(countryInput).trim().toUpperCase();
        const ISO_MAP = {
            'SA': 'SA', 'SAU': 'SA', 'KSA': 'SA', 'SAUDI ARABIA': 'SA', 'SAUDI': 'SA',
            'KW': 'KW', 'KWT': 'KW', 'KUWAIT': 'KW',
            'AE': 'AE', 'ARE': 'AE', 'UAE': 'AE', 'UNITED ARAB EMIRATES': 'AE',
            'BH': 'BH', 'BHR': 'BH', 'BAHRAIN': 'BH',
            'QA': 'QA', 'QAT': 'QA', 'QATAR': 'QA',
            'OM': 'OM', 'OMN': 'OM', 'OMAN': 'OM',
            'US': 'US', 'USA': 'US', 'UNITED STATES': 'US',
            'GB': 'GB', 'GBR': 'GB', 'UK': 'GB', 'UNITED KINGDOM': 'GB'
        };
        return ISO_MAP[clean] || clean;
    }

    /**
     * Resolve SMSA domestic/regional, GCC, and international zones
     * @param {string} countryInput
     * @param {Object} [options={}]
     * @returns {string|number}
     */
    resolveSmsaZone(countryInput, options = {}) {
        const iso = this.normalizeCountryCode(countryInput);
        const SAUDI_CODES = ['SA', 'SAU', 'KSA'];
        const GCC_CODES = ['KW', 'KWT', 'AE', 'ARE', 'BH', 'BHR', 'QA', 'QAT', 'OM', 'OMN'];

        const mode = options.mode || (options.numeric ? 'numeric' : (options.named ? 'named' : (options.short ? 'short' : 'named')));

        if (SAUDI_CODES.includes(iso)) {
            if (mode === 'numeric') return 1;
            if (mode === 'short') return 'SA';
            return 'ZONE_SA';
        }
        if (GCC_CODES.includes(iso)) {
            if (mode === 'numeric') return 1;
            if (mode === 'short') return 'GCC';
            return 'ZONE_GCC';
        }
        if (mode === 'numeric') return 2;
        if (mode === 'short') return 'INT';
        return 'ZONE_INT';
    }

    /**
     * Resolve destination country to carrier zone
     * @param {string} carrierCode - e.g. 'DGR' or 'DHL'
     * @param {string} countryInput - ISO-2 code (e.g. 'US', 'SA') or country name
     * @param {Object} [card=null] - Rate card definition (optional)
     * @returns {number|string|null} Zone number or zone code
     */
    resolveZone(carrierCode, countryInput, card = null) {
        const normalizedCarrier = String(carrierCode || card?.carrierCode || 'DGR').trim().toUpperCase();
        const input = String(countryInput || '').trim().toUpperCase();
        if (!input) return null;

        const iso = this.normalizeCountryCode(input);

        // 0. Card-level explicit country mapping takes highest precedence
        const cardZones = card?.countryZones || {};
        if (cardZones[input] !== undefined) {
            const val = cardZones[input];
            return Number.isFinite(Number(val)) ? Number(val) : val;
        }
        if (iso && cardZones[iso] !== undefined) {
            const val = cardZones[iso];
            return Number.isFinite(Number(val)) ? Number(val) : val;
        }

        if (normalizedCarrier === 'DGR' || normalizedCarrier === 'DHL') {
            // 1. Direct ISO code match
            if (dhlZones.codeToZone?.[input]) {
                return Number(dhlZones.codeToZone[input]);
            }

            // 2. Direct Country Name match
            if (dhlZones.nameToZone?.[input]) {
                return Number(dhlZones.nameToZone[input]);
            }

            // 3. Partial / case-insensitive search
            const nameEntries = Object.entries(dhlZones.nameToZone || {});
            const found = nameEntries.find(([name]) => name.includes(input) || input.includes(name));
            if (found) {
                return Number(found[1]);
            }

            // Default fallback for international destinations if unmapped: Zone 8 (Rest of the World)
            return 8;
        }

        // SMSA Carrier Zone Resolution
        if (normalizedCarrier === 'SMSA' || normalizedCarrier === 'SMSAEXPRESS') {
            const cardZones = card?.countryZones || {};
            const iso = this.normalizeCountryCode(input);

            // 1. Direct card country mapping (exact or normalized ISO)
            if (cardZones[input] !== undefined) {
                const val = cardZones[input];
                return Number.isFinite(Number(val)) ? Number(val) : val;
            }
            if (iso && cardZones[iso] !== undefined) {
                const val = cardZones[iso];
                return Number.isFinite(Number(val)) ? Number(val) : val;
            }

            // 2. Card defaultZone if specified
            if (card?.defaultZone !== undefined && card?.defaultZone !== null) {
                const defVal = card.defaultZone;
                return Number.isFinite(Number(defVal)) ? Number(defVal) : defVal;
            }

            // 3. Check if card rates are keyed by named zones ('ZONE_SA', 'ZONE_GCC', etc.) or short codes ('SA', 'GCC')
            const bracketRates = card?.brackets?.[0]?.rates || {};
            const rateKeys = Object.keys(bracketRates);
            const hasPrefixedZones = card?.namedZones === true || rateKeys.some(k => k.startsWith('ZONE_'));
            const hasShortZones = rateKeys.some(k => ['SA', 'GCC', 'INT'].includes(k));

            if (hasPrefixedZones) {
                return this.resolveSmsaZone(input, { mode: 'named' });
            }
            if (hasShortZones) {
                return this.resolveSmsaZone(input, { mode: 'short' });
            }

            // 4. Default fallback when no card / numeric default is needed
            // Default numeric zone: GCC & domestic = 1 (matching backward-compatibility tests), international = 2
            return this.resolveSmsaZone(input, { mode: 'numeric' });
        }

        if (card?.defaultZone !== undefined && card?.defaultZone !== null) {
            const defVal = card.defaultZone;
            return Number.isFinite(Number(defVal)) ? Number(defVal) : defVal;
        }

        return null;
    }

    /**
    /**
     * Calculate billable weight for a shipment:
     * Billable Weight = max(actual weight, (L x W x H) / volumetricDivisor)
     * @param {Object|Array} packagesOrShipment
     * @param {Object} [options={}]
     * @param {number} [options.volumetricDivisor=5000] - Standard 5000 for air express, 4000 for GCC road freight
     * @returns {Object} { billableWeight, actualWeight, volumetricWeight, volumetricDivisor }
     */
    calculateBillableWeight(packagesOrShipment, options = {}) {
        let packages = [];
        if (Array.isArray(packagesOrShipment)) {
            packages = packagesOrShipment;
        } else if (Array.isArray(packagesOrShipment?.packages)) {
            packages = packagesOrShipment.packages;
        } else if (packagesOrShipment?.weight !== undefined) {
            packages = [packagesOrShipment];
        }

        const rawDivisor = Number(options.volumetricDivisor || packagesOrShipment?.volumetricDivisor || 5000);
        const volumetricDivisor = Number.isFinite(rawDivisor) && rawDivisor > 0 ? rawDivisor : 5000;

        let totalActualWeight = 0;
        let totalVolumetricWeight = 0;
        let totalPieceBillableWeight = 0;

        for (const pkg of packages) {
            const actual = Number(pkg.weight?.value || pkg.weight || 0) || 0;
            totalActualWeight += actual;

            // Dimensions in cm
            const length = Number(pkg.dimensions?.length || pkg.length || 0) || 0;
            const width = Number(pkg.dimensions?.width || pkg.width || 0) || 0;
            const height = Number(pkg.dimensions?.height || pkg.height || 0) || 0;

            let volWeight = 0;
            if (length > 0 && width > 0 && height > 0) {
                volWeight = (length * width * height) / volumetricDivisor;
                totalVolumetricWeight += volWeight;
            }

            // IATA standard piece-by-piece billable weight: max(actual, volumetric) per parcel
            const pieceBillable = Math.max(actual, volWeight);
            totalPieceBillableWeight += pieceBillable;
        }

        // Fallback if weight wasn't specified: minimum 0.5 kg
        if (totalPieceBillableWeight <= 0 && totalActualWeight <= 0 && totalVolumetricWeight <= 0) {
            totalActualWeight = 0.5;
            totalPieceBillableWeight = 0.5;
        }

        const billableWeight = totalPieceBillableWeight > 0
            ? totalPieceBillableWeight
            : Math.max(totalActualWeight, totalVolumetricWeight);

        return {
            billableWeight: Number(billableWeight.toFixed(3)),
            actualWeight: Number(totalActualWeight.toFixed(3)),
            volumetricWeight: Number(totalVolumetricWeight.toFixed(3)),
            volumetricDivisor
        };
    }

    /**
     * Calculate rate for given rateCardId and shipment criteria
     * @param {Object} params
     * @param {string} params.rateCardId - e.g. '5535_AMANI'
     * @param {string} [params.carrierCode='DGR']
     * @param {string} params.countryCode - Destination country code/name
     * @param {number} [params.weight] - Optional explicit weight in kg
     * @param {Array} [params.packages] - Optional shipment packages
     * @param {number} [params.volumetricDivisor] - Optional volumetric divisor override (e.g. 5000 or 4000)
     * @param {Object} [params.surcharges] - Optional surcharge overrides ({ fuelSurchargePct, remoteAreaFee, dgFee })
     * @returns {Object} Pricing calculation result
     */
    calculateRate({ rateCardId, carrierCode = 'DGR', countryCode, weight, packages, volumetricDivisor, surcharges = {} }) {
        const card = this.getRateCard(rateCardId, carrierCode) || this.getRateCard(rateCardId);
        if (!card) {
            throw new Error(`Rate card '${rateCardId}' not found.`);
        }

        const zone = this.resolveZone(card.carrierCode || carrierCode, countryCode, card);
        if (!zone) {
            throw new Error(`Could not resolve shipping zone for country '${countryCode}'.`);
        }

        const effectiveDivisor = Number(volumetricDivisor || card.volumetricDivisor || 5000) || 5000;

        // Calculate weights
        let weights;
        if (packages && packages.length > 0) {
            weights = this.calculateBillableWeight(packages, { volumetricDivisor: effectiveDivisor });
        } else {
            const parsedWeight = Number(weight || 0.5);
            weights = {
                billableWeight: parsedWeight > 0 ? parsedWeight : 0.5,
                actualWeight: parsedWeight > 0 ? parsedWeight : 0.5,
                volumetricWeight: 0,
                volumetricDivisor: effectiveDivisor
            };
        }

        const billable = weights.billableWeight;
        const maxBracket = card.maxBracketWeight || 30.0;
        const step = card.weightStep || 0.5;
        const pricingMode = normalizePricingMode(card.pricingMode);
        const isCostMode = isCostPricingMode(pricingMode);
        let baseRate = 0;
        let rawCostRate = null;
        let excessWeight = 0;
        let excessPerKgRate = 0;

        if (billable <= maxBracket) {
            const EPSILON = 1e-6;
            const sortedBrackets = [...(card.brackets || [])].sort((a, b) => Number(a.weight) - Number(b.weight));
            // Pick the first bracket with weight >= billable (handles cards starting at 1.0 kg as well as 0.5 kg steps)
            const matchedBracket = sortedBrackets.find((b) => Number(b.weight) >= billable - EPSILON);
            const sellingCell = matchedBracket?.rates?.[String(zone)];
            const costCell = matchedBracket?.costRates?.[String(zone)];
            const primaryCell = isCostMode
                ? (costCell !== undefined && costCell !== null ? costCell : sellingCell)
                : sellingCell;

            if (!matchedBracket || primaryCell === undefined || primaryCell === null) {
                const normalizedRatio = (billable - EPSILON) / step;
                const bracketWeight = Math.min(maxBracket, Math.max(step, Number((Math.ceil(normalizedRatio) * step).toFixed(2))));
                throw new Error(`Rate tier not found for weight ${bracketWeight} kg in zone ${zone}.`);
            }
            baseRate = Number(primaryCell);
            if (isCostMode) {
                rawCostRate = baseRate;
            } else if (costCell !== undefined && costCell !== null) {
                rawCostRate = Number(costCell);
            }
        } else {
            // Above maxBracket: continue counting in the card's weight step (e.g. 0.5 kg)
            // using explicit overMaxPerKg or the marginal slope of the last two brackets.
            const sortedBrackets = [...(card.brackets || [])].sort((a, b) => Number(a.weight) - Number(b.weight));
            const bracketMax = sortedBrackets.find(b => Math.abs(b.weight - maxBracket) < 0.01) || sortedBrackets[sortedBrackets.length - 1];
            const prevBracket = sortedBrackets.length >= 2 ? sortedBrackets[sortedBrackets.length - 2] : null;
            const sellingAtMax = bracketMax?.rates?.[String(zone)];
            const costAtMax = bracketMax?.costRates?.[String(zone)];
            const primaryAtMax = isCostMode
                ? (costAtMax !== undefined && costAtMax !== null ? costAtMax : sellingAtMax)
                : sellingAtMax;

            if (!bracketMax || primaryAtMax === undefined || primaryAtMax === null) {
                throw new Error(`Base ${maxBracket}kg rate not found for zone ${zone}.`);
            }

            const wDiff = prevBracket ? Number((Number(bracketMax.weight) - Number(prevBracket.weight)).toFixed(3)) : 0;
            const effectiveStep = (wDiff > 0 ? wDiff : (step > 0 ? step : 0.5));
            const rawExcess = Number((billable - maxBracket).toFixed(3));
            const excessSteps = Math.max(1, Math.ceil((rawExcess - 1e-6) / effectiveStep));
            excessWeight = Number((excessSteps * effectiveStep).toFixed(3));

            const prevSelling = prevBracket?.rates?.[String(zone)];
            const prevCost = prevBracket?.costRates?.[String(zone)];
            const derivedSellingPerKg = (wDiff > 0 && sellingAtMax !== undefined && prevSelling !== undefined)
                ? Number(((Number(sellingAtMax) - Number(prevSelling)) / wDiff).toFixed(4))
                : 4.0;
            const derivedCostPerKg = (wDiff > 0 && costAtMax !== undefined && prevCost !== undefined)
                ? Number(((Number(costAtMax) - Number(prevCost)) / wDiff).toFixed(4))
                : derivedSellingPerKg;

            const explicitSellingPerKg = card.over30KgPerKgRate?.[String(zone)];
            const fallbackExcess = (explicitSellingPerKg !== undefined && explicitSellingPerKg !== null && Number.isFinite(Number(explicitSellingPerKg)))
                ? Number(explicitSellingPerKg)
                : derivedSellingPerKg;

            const explicitCostPerKg = card.overMaxCostPerKg?.[String(zone)];
            const resolvedCostPerKg = (explicitCostPerKg !== undefined && explicitCostPerKg !== null && Number.isFinite(Number(explicitCostPerKg)))
                ? Number(explicitCostPerKg)
                : (isCostMode ? (explicitSellingPerKg !== undefined ? Number(explicitSellingPerKg) : derivedCostPerKg) : derivedCostPerKg);

            excessPerKgRate = isCostMode ? resolvedCostPerKg : fallbackExcess;

            baseRate = Number(primaryAtMax) + (excessWeight * excessPerKgRate);
            if (isCostMode) {
                rawCostRate = baseRate;
            } else if (costAtMax !== undefined && costAtMax !== null) {
                rawCostRate = Number(costAtMax) + (excessWeight * resolvedCostPerKg);
            }
        }

        const cleanBaseRate = Number(baseRate.toFixed(3));
        const fuelPct = Number(surcharges?.fuelSurchargePct ?? card.fuelSurchargePct ?? 0) || 0;
        const fuelSurcharge = fuelPct > 0 ? Number(((cleanBaseRate * fuelPct) / 100).toFixed(3)) : 0;
        const remoteAreaFee = Number(Number(surcharges?.remoteAreaFee ?? card.remoteAreaFee ?? 0).toFixed(3)) || 0;
        const dgFee = Number(Number(surcharges?.dgFee ?? card.dgFee ?? 0).toFixed(3)) || 0;
        const surchargesTotal = Number((fuelSurcharge + remoteAreaFee + dgFee).toFixed(3));
        const finalRate = Number((cleanBaseRate + surchargesTotal).toFixed(3));

        let finalCostRate = null;
        if (rawCostRate !== null && Number.isFinite(rawCostRate)) {
            const cleanCostRate = Number(rawCostRate.toFixed(3));
            const costFuel = fuelPct > 0 ? Number(((cleanCostRate * fuelPct) / 100).toFixed(3)) : 0;
            finalCostRate = Number((cleanCostRate + costFuel + remoteAreaFee + dgFee).toFixed(3));
        }

        return {
            rateCardId: card.id,
            rateCardName: card.name,
            carrierCode: card.carrierCode,
            currency: card.currency || 'KWD',
            pricingMode,
            isSellingPrice: pricingMode === 'SELLING_PRICE',
            zone,
            actualWeight: weights.actualWeight,
            volumetricWeight: weights.volumetricWeight,
            billableWeight: weights.billableWeight,
            volumetricDivisor: effectiveDivisor,
            baseRate: cleanBaseRate,
            fuelSurcharge,
            remoteAreaFee,
            dgFee,
            surchargesTotal,
            rate: finalRate,
            totalPrice: finalRate,
            costRate: finalCostRate,
            rateCardCost: finalCostRate,
            excessWeight: excessWeight > 0 ? excessWeight : 0,
            excessPerKgRate: excessWeight > 0 ? excessPerKgRate : 0
        };
    }
}

const instance = new RateCardService();
instance.normalizePricingMode = normalizePricingMode;
instance.isCostPricingMode = isCostPricingMode;
module.exports = instance;
