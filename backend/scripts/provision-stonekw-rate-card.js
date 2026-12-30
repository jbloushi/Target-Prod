#!/usr/bin/env node
/**
 * Idempotent provisioning script for STONEKW (35105@target.local):
 *   1. Creates (or updates) and publishes the V2 multi-section Export Rate Card
 *      (Economy Gulf GCC, Aramex Gulf GCC, DHL Shipping Export Zones 1/4/6).
 *   2. Assigns the published V2 Rate Card to user 35105@target.local
 *      (and optionally to their organization with --assign-org).
 *   3. Assigns ARAMEX shipping access to user 35105@target.local
 *      (carrierConfig + agentPolicy.shippingAccess + agentPolicy.allowedCarriers).
 *   4. Verifies RateCardService quoting and shippingAccess resolution.
 *
 * Usage:
 *   node backend/scripts/provision-stonekw-rate-card.js --dry-run
 *   node backend/scripts/provision-stonekw-rate-card.js
 *   node backend/scripts/provision-stonekw-rate-card.js --email 35105@target.local --assign-org
 *   node backend/scripts/provision-stonekw-rate-card.js --service PPX
 */

const { prisma } = require('../src/config/database');
const RateCardService = require('../src/services/RateCardService');
const {
    validateSections,
    diffRateCardSections,
} = require('../src/services/rateCardSchema');
const {
    normalizeShippingAccess,
    getAssignedShippingAccess,
} = require('../src/services/shippingAccess.service');

const DEFAULTS = {
    email: '35105@target.local',
    code: 'STONEKW_EXPORT',
    name: 'STONEKW - Export Rate Card',
    currency: 'KWD',
    pricingMode: 'SELLING_PRICE',
    serviceCode: null, // null => Any Available Aramex Service (P, PPX, EPX, PDX, OND)
    assignOrg: false,
    dryRun: false,
};

function parseArgs(argv) {
    const opts = { ...DEFAULTS };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--dry-run') {
            opts.dryRun = true;
        } else if (arg === '--assign-org') {
            opts.assignOrg = true;
        } else if (arg === '--email' && argv[i + 1]) {
            opts.email = String(argv[++i]).trim();
        } else if (arg === '--code' && argv[i + 1]) {
            opts.code = String(argv[++i]).trim().toUpperCase();
        } else if (arg === '--name' && argv[i + 1]) {
            opts.name = String(argv[++i]).trim();
        } else if (arg === '--service' && argv[i + 1]) {
            opts.serviceCode = String(argv[++i]).trim().toUpperCase();
        } else if (arg === '--help' || arg === '-h') {
            console.log(`
Usage: node backend/scripts/provision-stonekw-rate-card.js [options]

Options:
  --dry-run              Validate and print planned changes without modifying the database
  --email <email>        Target user email (default: ${DEFAULTS.email})
  --code <code>          V2 RateCard code (default: ${DEFAULTS.code})
  --name <name>          V2 RateCard display name (default: "${DEFAULTS.name}")
  --service <code>       Optional Aramex service code (e.g. PPX, EPX, PDX, OND, P). Default: any
  --assign-org           Also assign the rate card to the user's organization
  -h, --help             Show this help message
`);
            process.exit(0);
        }
    }
    return opts;
}

const WEIGHT_ROWS = [
    0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5,
    5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10,
];

function buildStonekwSections() {
    const economyRates = {
        '0.5': { '1': 3.250 },
        '1': { '1': 3.750 },
        '1.5': { '1': 4.250 },
        '2': { '1': 4.750 },
        '2.5': { '1': 5.250 },
        '3': { '1': 5.750 },
        '3.5': { '1': 6.250 },
        '4': { '1': 6.750 },
        '4.5': { '1': 7.250 },
        '5': { '1': 7.750 },
        '5.5': { '1': 8.250 },
        '6': { '1': 8.750 },
        '6.5': { '1': 9.250 },
        '7': { '1': 9.750 },
        '7.5': { '1': 10.250 },
        '8': { '1': 10.750 },
        '8.5': { '1': 11.250 },
        '9': { '1': 11.750 },
        '9.5': { '1': 12.250 },
        '10': { '1': 12.750 },
    };

    const aramexRates = {
        '0.5': { '1': 4.750 },
        '1': { '1': 5.750 },
        '1.5': { '1': 6.750 },
        '2': { '1': 7.750 },
        '2.5': { '1': 8.750 },
        '3': { '1': 9.750 },
        '3.5': { '1': 10.750 },
        '4': { '1': 11.750 },
        '4.5': { '1': 12.750 },
        '5': { '1': 13.750 },
        '5.5': { '1': 14.750 },
        '6': { '1': 15.750 },
        '6.5': { '1': 16.750 },
        '7': { '1': 17.750 },
        '7.5': { '1': 18.750 },
        '8': { '1': 19.750 },
        '8.5': { '1': 20.750 },
        '9': { '1': 21.750 },
        '9.5': { '1': 22.750 },
        '10': { '1': 23.750 },
    };

    const dhlRates = {
        '0.5': { '1': 5.750, '4': 8.500, '6': 9.500 },
        '1': { '1': 7.500, '4': 10.500, '6': 12.500 },
        '1.5': { '1': 9.250, '4': 12.500, '6': 15.750 },
        '2': { '1': 11.000, '4': 16.500, '6': 18.250 },
        '2.5': { '1': 12.750, '4': 19.000, '6': 20.000 },
        '3': { '1': 14.500, '4': 21.500, '6': 22.000 },
        '3.5': { '1': 16.250, '4': 23.500, '6': 24.000 },
        '4': { '1': 18.000, '4': 25.500, '6': 26.000 },
        '4.5': { '1': 19.750, '4': 27.500, '6': 28.000 },
        '5': { '1': 21.500, '4': 29.500, '6': 30.000 },
        '5.5': { '1': 23.250, '4': 31.500, '6': 32.000 },
        '6': { '1': 25.000, '4': 33.500, '6': 34.000 },
        '6.5': { '1': 26.750, '4': 35.500, '6': 36.500 },
        '7': { '1': 28.500, '4': 37.500, '6': 38.500 },
        '7.5': { '1': 30.250, '4': 39.500, '6': 40.500 },
        '8': { '1': 32.000, '4': 41.500, '6': 42.500 },
        '8.5': { '1': 33.750, '4': 43.500, '6': 45.000 },
        '9': { '1': 35.500, '4': 45.500, '6': 47.000 },
        '9.5': { '1': 37.250, '4': 47.500, '6': 49.000 },
        '10': { '1': 39.000, '4': 49.500, '6': 51.000 },
    };

    const rawSections = [
        {
            id: 'sec_stonekw_economy_gcc',
            carrierCode: 'OTE',
            serviceCode: 'STD',
            title: 'Economy | Gulf (GCC)',
            subtitle: 'Economy Shipping',
            appliesTo: 'Economy shipping to GCC countries',
            defaultZone: '1',
            volumetricDivisor: 5000,
            columns: [
                {
                    key: '1',
                    label: 'Economy Shipping',
                    sublabel: 'Gulf (GCC)',
                    countries: ['KW', 'SA', 'QA', 'AE', 'BH', 'OM'],
                },
            ],
            rows: WEIGHT_ROWS,
            cells: economyRates,
            costCells: {},
            overMaxPerKg: {},
            overMaxCostPerKg: {},
        },
        {
            id: 'sec_stonekw_aramex_gcc',
            carrierCode: 'ARAMEX',
            serviceCode: '',
            title: 'Aramex | Gulf (GCC)',
            subtitle: 'Aramex Shipping',
            appliesTo: 'Aramex shipping to GCC countries',
            defaultZone: '1',
            volumetricDivisor: 5000,
            columns: [
                {
                    key: '1',
                    label: 'Aramex Shipping',
                    sublabel: 'Gulf (GCC)',
                    countries: ['KW', 'SA', 'QA', 'AE', 'BH', 'OM'],
                },
            ],
            rows: WEIGHT_ROWS,
            cells: aramexRates,
            costCells: {},
            overMaxPerKg: {},
            overMaxCostPerKg: {},
        },
        {
            id: 'sec_stonekw_dhl_export',
            carrierCode: 'DGR',
            serviceCode: 'P',
            title: 'DHL | Shipping Export',
            subtitle: 'Zones 1, 4, 6',
            appliesTo: 'DHL shipping by destination zone: Zone 1 (Gulf: Saudi Arabia, Qatar, UAE, Bahrain, Oman), Zone 4 (Europe) and Zone 6 (USA)',
            defaultZone: null,
            volumetricDivisor: 5000,
            columns: [
                {
                    key: '1',
                    label: 'Zone 1',
                    sublabel: 'Saudi, Qatar, UAE, Bahrain, Oman',
                    countries: ['SA', 'QA', 'AE', 'BH', 'OM'],
                },
                {
                    key: '4',
                    label: 'Zone 4',
                    sublabel: 'Europe',
                    countries: [],
                },
                {
                    key: '6',
                    label: 'Zone 6',
                    sublabel: 'USA',
                    countries: ['US', 'USA'],
                },
            ],
            rows: WEIGHT_ROWS,
            cells: dhlRates,
            costCells: {},
            overMaxPerKg: {},
            overMaxCostPerKg: {},
        },
    ];

    return validateSections(rawSections, { requireNonEmpty: true });
}

function buildUpdatedUserCarrierFields(existingUser, serviceCode) {
    const normalizedAccess = normalizeShippingAccess({
        carrierCode: 'ARAMEX',
        serviceCode: serviceCode || null,
    });

    const nextCarrierConfig = {
        ...(existingUser.carrierConfig || {}),
        preferredCarrier: normalizedAccess.carrierCode,
        serviceCode: normalizedAccess.serviceCode,
    };

    const nextAgentPolicy = {
        ...(existingUser.agentPolicy || {}),
        shippingAccess: normalizedAccess,
        allowedCarriers: [normalizedAccess.carrierCode],
        serviceCode: normalizedAccess.serviceCode,
    };

    return { normalizedAccess, nextCarrierConfig, nextAgentPolicy };
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const sections = buildStonekwSections();

    console.log('=== STONEKW Rate Card & Aramex Provisioning ===');
    console.log(`Mode: ${opts.dryRun ? 'DRY RUN (no DB writes)' : 'LIVE APPLY'}`);
    console.log(`Target user email: ${opts.email}`);
    console.log(`Rate card: ${opts.code} ("${opts.name}", ${opts.currency}, ${opts.pricingMode})`);
    console.log(`Sections validated: ${sections.map((s) => `${s.carrierCode} (${s.rows.length} weights x ${s.columns.length} zones)`).join(', ')}`);

    // 1. Locate target user
    const user = await prisma.user.findUnique({
        where: { email: opts.email },
        include: {
            organization: {
                select: { id: true, name: true, rateCardAssignment: true },
            },
            rateCardAssignment: true,
        },
    });

    if (!user) {
        console.error(`\n[ERROR] User '${opts.email}' was not found in the database.`);
        console.error('Ensure you are running this script against the target environment where 35105@target.local exists.');
        process.exitCode = 1;
        return;
    }

    console.log(`\nFound user: ${user.name} (${user.email}, role=${user.role}, id=${user.id})`);
    if (user.organization) {
        console.log(`Organization: ${user.organization.name} (id=${user.organization.id})`);
    } else {
        console.log('Organization: none (solo user)');
    }

    // 2. Check existing RateCard
    const existingCard = await prisma.rateCard.findUnique({
        where: { code: opts.code },
    });

    let cardAction = 'CREATE_AND_PUBLISH';
    let sectionDiffCount = 0;
    if (existingCard) {
        const diff = diffRateCardSections(existingCard.sections || [], sections);
        sectionDiffCount = diff.count;
        const metadataChanged = (
            existingCard.name !== opts.name
            || existingCard.currency !== opts.currency
            || existingCard.pricingMode !== opts.pricingMode
            || existingCard.status !== 'PUBLISHED'
        );
        if (sectionDiffCount === 0 && !metadataChanged) {
            cardAction = 'UNCHANGED';
        } else {
            cardAction = 'UPDATE_AND_PUBLISH';
        }
    }

    // 3. Check user shippingAccess diff
    const currentAccess = getAssignedShippingAccess(user);
    const {
        normalizedAccess,
        nextCarrierConfig,
        nextAgentPolicy,
    } = buildUpdatedUserCarrierFields(user, opts.serviceCode);

    const userCarrierNeedsUpdate = (
        currentAccess.mode !== normalizedAccess.mode
        || currentAccess.carrierCode !== normalizedAccess.carrierCode
        || (currentAccess.serviceCode || null) !== (normalizedAccess.serviceCode || null)
        || user.carrierConfig?.preferredCarrier !== normalizedAccess.carrierCode
        || !Array.isArray(user.agentPolicy?.allowedCarriers)
        || user.agentPolicy.allowedCarriers.length !== 1
        || user.agentPolicy.allowedCarriers[0] !== normalizedAccess.carrierCode
    );

    const userAssignmentNeedsUpdate = !existingCard
        || user.rateCardAssignment?.rateCardId !== existingCard.id;

    const orgAssignmentNeedsUpdate = Boolean(
        opts.assignOrg
        && user.organization
        && (!existingCard || user.organization.rateCardAssignment?.rateCardId !== existingCard.id)
    );

    console.log('\nPlanned actions:');
    console.log(`  - RateCard (${opts.code}): ${cardAction}${existingCard ? ` (existing id=${existingCard.id}, v${existingCard.version}, status=${existingCard.status}, cellDiffs=${sectionDiffCount})` : ''}`);
    console.log(`  - User RateCardAssignment (${user.email}): ${userAssignmentNeedsUpdate ? 'ASSIGN' : 'UNCHANGED'}`);
    if (opts.assignOrg && user.organization) {
        console.log(`  - Org RateCardAssignment (${user.organization.name}): ${orgAssignmentNeedsUpdate ? 'ASSIGN' : 'UNCHANGED'}`);
    }
    console.log(`  - User Shipping Access (${user.email}): ${userCarrierNeedsUpdate ? `UPDATE (${currentAccess.carrierCode}/${currentAccess.serviceCode || 'ANY'} -> ${normalizedAccess.carrierCode}/${normalizedAccess.serviceCode || 'ANY'})` : 'UNCHANGED (already ARAMEX)'}`);

    if (opts.dryRun) {
        console.log('\n[DRY RUN] No database changes were written.');
        return;
    }

    // 4. Apply RateCard create/update + publish + revision
    const now = new Date();
    const notes = 'STONEKW Export Rate Card (Economy GCC, Aramex GCC, DHL Export Zones 1/4/6 - 0.5 to 10.0 kg, KWD)';
    let rateCard = existingCard;

    if (cardAction === 'CREATE_AND_PUBLISH') {
        rateCard = await prisma.$transaction(async (tx) => {
            const created = await tx.rateCard.create({
                data: {
                    code: opts.code,
                    name: opts.name,
                    currency: opts.currency,
                    pricingMode: opts.pricingMode,
                    status: 'PUBLISHED',
                    isSystem: false,
                    version: 1,
                    notes,
                    sections,
                    publishedAt: now,
                    revisions: {
                        create: {
                            version: 1,
                            name: opts.name,
                            currency: opts.currency,
                            pricingMode: opts.pricingMode,
                            notes,
                            sections,
                            summary: 'Initial publish from STONEKW PDF Export Rate Card',
                        },
                    },
                },
            });

            await tx.systemAuditLog.create({
                data: {
                    action: 'PUBLISH_RATE_CARD',
                    resource: 'RateCard',
                    resourceId: created.id,
                    newValues: {
                        code: created.code,
                        name: created.name,
                        version: 1,
                        status: 'PUBLISHED',
                        source: 'provision-stonekw-rate-card.js',
                    },
                },
            });

            return created;
        });
        console.log(`\n[OK] Created and published RateCard ${rateCard.code} (id=${rateCard.id}, v${rateCard.version})`);
    } else if (cardAction === 'UPDATE_AND_PUBLISH') {
        const nextVersion = existingCard.version + 1;
        rateCard = await prisma.$transaction(async (tx) => {
            const updated = await tx.rateCard.update({
                where: { id: existingCard.id },
                data: {
                    name: opts.name,
                    currency: opts.currency,
                    pricingMode: opts.pricingMode,
                    status: 'PUBLISHED',
                    version: nextVersion,
                    notes,
                    sections,
                    publishedAt: existingCard.publishedAt || now,
                },
            });

            await tx.rateCardRevision.create({
                data: {
                    rateCardId: updated.id,
                    version: nextVersion,
                    name: updated.name,
                    currency: updated.currency,
                    pricingMode: updated.pricingMode,
                    notes: updated.notes,
                    sections,
                    summary: `Updated & published via provision-stonekw-rate-card.js (${sectionDiffCount} cell changes)`,
                },
            });

            await tx.systemAuditLog.create({
                data: {
                    action: 'UPDATE_RATE_CARD',
                    resource: 'RateCard',
                    resourceId: updated.id,
                    oldValues: {
                        version: existingCard.version,
                        status: existingCard.status,
                    },
                    newValues: {
                        code: updated.code,
                        version: nextVersion,
                        status: 'PUBLISHED',
                        cellDiffCount: sectionDiffCount,
                        source: 'provision-stonekw-rate-card.js',
                    },
                },
            });

            return updated;
        });
        console.log(`\n[OK] Updated and published RateCard ${rateCard.code} (id=${rateCard.id}, v${rateCard.version})`);
    } else {
        console.log(`\n[OK] RateCard ${rateCard.code} (id=${rateCard.id}, v${rateCard.version}) is already up to date and PUBLISHED.`);
    }

    // 5. Assign RateCard to user (and optionally org)
    if (user.rateCardAssignment?.rateCardId !== rateCard.id) {
        await RateCardService.setSingleTargetAssignment({
            userId: user.id,
            rateCardId: rateCard.id,
        });
        console.log(`[OK] Assigned RateCard ${rateCard.code} to user ${user.email}`);
    } else {
        console.log(`[OK] User ${user.email} is already assigned to RateCard ${rateCard.code}`);
    }

    if (opts.assignOrg && user.organization) {
        if (user.organization.rateCardAssignment?.rateCardId !== rateCard.id) {
            await RateCardService.setSingleTargetAssignment({
                organizationId: user.organization.id,
                rateCardId: rateCard.id,
            });
            console.log(`[OK] Assigned RateCard ${rateCard.code} to organization ${user.organization.name}`);
        } else {
            console.log(`[OK] Organization ${user.organization.name} is already assigned to RateCard ${rateCard.code}`);
        }
    }

    // 6. Assign Aramex shipping access to user
    let updatedUser = user;
    if (userCarrierNeedsUpdate) {
        updatedUser = await prisma.user.update({
            where: { id: user.id },
            data: {
                carrierConfig: nextCarrierConfig,
                agentPolicy: nextAgentPolicy,
            },
            include: { organization: true },
        });

        await prisma.systemAuditLog.create({
            data: {
                action: 'UPDATE_USER_SHIPPING_ACCESS',
                resource: 'User',
                resourceId: user.id,
                oldValues: { shippingAccess: currentAccess },
                newValues: {
                    email: user.email,
                    shippingAccess: normalizedAccess,
                    source: 'provision-stonekw-rate-card.js',
                },
            },
        });
        console.log(`[OK] Assigned ARAMEX shipping access to ${user.email} (service=${normalizedAccess.serviceCode || 'Any Available Service'})`);
    } else {
        console.log(`[OK] User ${user.email} already has ARAMEX shipping access.`);
    }

    // 7. Verification against RateCardService & shippingAccess
    await RateCardService.syncFromDb();
    const resolvedCard = RateCardService.getAssignedCardForUser(user.id, user.organizationId);
    const resolvedAccess = getAssignedShippingAccess(updatedUser);

    console.log('\n=== Post-Apply Verification ===');
    console.log(`Assigned V2 card: ${resolvedCard?.code} (${resolvedCard?.status}, v${resolvedCard?.version})`);
    console.log(`Assigned shipping access: carrier=${resolvedAccess.carrierCode}, mode=${resolvedAccess.mode}, service=${resolvedAccess.serviceCode || 'ANY'} (${resolvedAccess.serviceName})`);

    const checks = [
        { label: 'Economy GCC 0.5kg SA', carrierCode: 'OTE', countryCode: 'SA', weight: 0.5, expected: 3.250 },
        { label: 'Economy GCC 10.0kg AE', carrierCode: 'OTE', countryCode: 'AE', weight: 10.0, expected: 12.750 },
        { label: 'Aramex GCC 0.5kg SA', carrierCode: 'ARAMEX', countryCode: 'SA', weight: 0.5, expected: 4.750 },
        { label: 'Aramex GCC 5.0kg QA', carrierCode: 'ARAMEX', countryCode: 'QA', weight: 5.0, expected: 13.750 },
        { label: 'Aramex GCC 10.0kg OM', carrierCode: 'ARAMEX', countryCode: 'OM', weight: 10.0, expected: 23.750 },
        { label: 'DHL Zone 1 1.0kg BH', carrierCode: 'DGR', countryCode: 'BH', weight: 1.0, expected: 7.500 },
        { label: 'DHL Zone 4 2.0kg GB', carrierCode: 'DGR', countryCode: 'GB', weight: 2.0, expected: 16.500 },
        { label: 'DHL Zone 6 1.5kg US', carrierCode: 'DGR', countryCode: 'US', weight: 1.5, expected: 15.750 },
        { label: 'DHL Zone 6 10.0kg US', carrierCode: 'DGR', countryCode: 'US', weight: 10.0, expected: 51.000 },
    ];

    for (const c of checks) {
        const res = RateCardService.calculateRate({
            rateCardId: rateCard.id,
            carrierCode: c.carrierCode,
            countryCode: c.countryCode,
            weight: c.weight,
        });
        const pass = Math.abs(res.totalPrice - c.expected) < 0.001;
        console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${c.label}: got ${res.totalPrice.toFixed(3)} KWD (expected ${c.expected.toFixed(3)} KWD, zone=${res.zone})`);
        if (!pass) {
            throw new Error(`Verification mismatch for ${c.label}: got ${res.totalPrice}, expected ${c.expected}`);
        }
    }

    console.log('\n[NOTE] If the backend server is already running (PM2/Docker), restart or reload it so its in-memory RateCardService cache picks up the new card & assignment.');
}

main()
    .catch((err) => {
        console.error('\n[FATAL]', err);
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
