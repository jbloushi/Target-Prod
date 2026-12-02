/**
 * Idempotent Demo Seed Script for 3PL Mawthook (https://3pl.mawthook.io)
 * Seeds demo organizations, users across roles, Master Cost & Client Rate Cards,
 * and sample DHL Test-API shipments + AR/AP/GL-ready records.
 *
 * Usage: node src/scripts/seedDemo.js
 */
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { prisma } = require('../config/database');
const logger = require('../utils/logger');

const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Demo@2026!';

async function main() {
    console.log('🚀 Seeding 3PL Mawthook Demo Data...');
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);

    // 1. Demo Organizations
    const commercialOrg = await prisma.organization.upsert({
        where: { name: 'Mawthook Retail Trading Co.' },
        update: {
            type: 'BUSINESS',
            currency: 'KWD',
            creditLimit: 5000,
            markup: {
                rateCardMarkup: { type: 'PERCENTAGE', percentageValue: 18, flatValue: 0 },
                carrierMarkup: { type: 'PERCENTAGE', percentageValue: 20, flatValue: 0 },
            },
            allowedCarriers: ['DGR', 'DGR2'],
            active: true,
        },
        create: {
            name: 'Mawthook Retail Trading Co.',
            type: 'BUSINESS',
            taxId: 'KW-TRD-88421',
            currency: 'KWD',
            balance: 142.5,
            creditLimit: 5000,
            markup: {
                rateCardMarkup: { type: 'PERCENTAGE', percentageValue: 18, flatValue: 0 },
                carrierMarkup: { type: 'PERCENTAGE', percentageValue: 20, flatValue: 0 },
            },
            allowedCarriers: ['DGR', 'DGR2'],
            billingContactName: 'Nasser Al-Mansoor',
            billingEmail: 'client@3pl.mawthook.io',
            active: true,
        },
    });

    const govOrg = await prisma.organization.upsert({
        where: { name: 'Kuwait Ministry Demo' },
        update: {
            type: 'GOVERNMENT',
            currency: 'KWD',
            allowedCarriers: ['DGR', 'DGR2'],
            markup: { suppressRates: true, hideRates: true },
            active: true,
        },
        create: {
            name: 'Kuwait Ministry Demo',
            type: 'GOVERNMENT',
            currency: 'KWD',
            allowedCarriers: ['DGR', 'DGR2'],
            markup: { suppressRates: true, hideRates: true },
            active: true,
        },
    });

    // 2. Demo Users (one per key role)
    const demoUsersSpec = [
        {
            email: 'admin@3pl.mawthook.io',
            name: 'Demo Platform Admin',
            role: 'admin',
            organizationId: null,
        },
        {
            email: 'accounting@3pl.mawthook.io',
            name: 'Demo Chief Accountant',
            role: 'accounting',
            organizationId: null,
        },
        {
            email: 'staff@3pl.mawthook.io',
            name: 'Demo Operations Staff',
            role: 'staff',
            organizationId: null,
        },
        {
            email: 'client@3pl.mawthook.io',
            name: 'Nasser Al-Mansoor (Client)',
            role: 'client',
            organizationId: commercialOrg.id,
        },
        {
            email: 'gov@3pl.mawthook.io',
            name: 'Ministry Logistics Officer',
            role: 'gov_client',
            organizationId: govOrg.id,
        },
    ];

    const usersByEmail = {};
    for (const u of demoUsersSpec) {
        const saved = await prisma.user.upsert({
            where: { email: u.email },
            update: {
                name: u.name,
                role: u.role,
                organizationId: u.organizationId,
                password: passwordHash,
                active: true,
                carrierConfig: { allowedCarriers: ['DGR', 'DGR2'] },
            },
            create: {
                email: u.email,
                name: u.name,
                role: u.role,
                organizationId: u.organizationId,
                password: passwordHash,
                active: true,
                carrierConfig: { allowedCarriers: ['DGR', 'DGR2'] },
            },
        });
        usersByEmail[u.email] = saved;
    }

    // 3. Master Carrier Cost & Client Rate Cards (DHL)
    const demoBrackets = [
        { weight: 0.5, cells: { '1': 4.5, '2': 6.0, '3': 8.5, '4': 10.5 }, costCells: { '1': 3.2, '2': 4.4, '3': 6.4, '4': 8.0 } },
        { weight: 1.0, cells: { '1': 6.0, '2': 8.0, '3': 11.0, '4': 13.5 }, costCells: { '1': 4.4, '2': 6.0, '3': 8.4, '4': 10.4 } },
        { weight: 2.0, cells: { '1': 8.5, '2': 11.5, '3': 15.5, '4': 19.0 }, costCells: { '1': 6.3, '2': 8.6, '3': 11.8, '4': 14.5 } },
        { weight: 5.0, cells: { '1': 14.0, '2': 19.0, '3': 26.0, '4': 32.0 }, costCells: { '1': 10.5, '2': 14.2, '3': 19.5, '4': 24.5 } },
        { weight: 10.0, cells: { '1': 24.0, '2': 32.0, '3': 44.0, '4': 54.0 }, costCells: { '1': 18.0, '2': 24.0, '3': 33.0, '4': 41.0 } },
    ];

    await prisma.rateCard.upsert({
        where: { code: 'MASTER_COST_DGR' },
        update: {
            name: 'Master DHL Wholesale Cost Tariff',
            pricingMode: 'RATE_CARD_COST',
            status: 'PUBLISHED',
            currency: 'KWD',
            isSystem: true,
            publishedAt: new Date(),
        },
        create: {
            code: 'MASTER_COST_DGR',
            name: 'Master DHL Wholesale Cost Tariff',
            pricingMode: 'RATE_CARD_COST',
            status: 'PUBLISHED',
            currency: 'KWD',
            isSystem: true,
            version: 1,
            publishedAt: new Date(),
            sections: [
                {
                    id: 'sec-dgr-master',
                    carrierCode: 'DGR',
                    serviceCode: 'P',
                    title: 'DHL Express Worldwide (Wholesale)',
                    currency: 'KWD',
                    maxBracketWeight: 30,
                    weightStep: 0.5,
                    volumetricDivisor: 5000,
                    fuelSurchargePct: 0,
                    columns: [
                        { key: '1', label: 'Zone 1 (GCC)', countries: ['AE', 'SA', 'BH', 'OM', 'QA'] },
                        { key: '2', label: 'Zone 2 (MENA)', countries: ['JO', 'EG', 'LB'] },
                        { key: '3', label: 'Zone 3 (Europe)', countries: ['GB', 'DE', 'FR'] },
                        { key: '4', label: 'Zone 4 (Americas)', countries: ['US', 'CA'] },
                    ],
                    rows: demoBrackets,
                    overMaxPerKg: { '1': 2.0, '2': 2.8, '3': 3.5, '4': 4.5 },
                },
            ],
        },
    });

    // 4. Sample Demo Shipments (DHL Test API)
    const clientUser = usersByEmail['client@3pl.mawthook.io'];
    const govUser = usersByEmail['gov@3pl.mawthook.io'];
    const now = new Date();
    const daysAgo = (d) => new Date(now.getTime() - d * 86400000);

    const demoShipments = [
        {
            trackingNumber: 'DEMO-DHL-1001',
            dhlTrackingNumber: '4829103841',
            userId: clientUser.id,
            organizationId: commercialOrg.id,
            carrierCode: 'DGR',
            serviceCode: 'P',
            serviceType: 'Express Worldwide',
            status: 'delivered',
            isTest: true,
            currency: 'KWD',
            price: 42.5,
            rateCardCost: 31.0,
            carrierQuotedCost: 32.5,
            carrierBilledCost: 33.2,
            costPrice: 33.2,
            markupAmount: 9.3,
            costStatus: 'RECONCILED',
            paid: true,
            totalPaid: 42.5,
            remainingBalance: 0,
            origin: { name: 'Mawthook Hub', company: 'Mawthook Retail Trading Co.', city: 'Kuwait City', countryCode: 'KW', country: 'Kuwait', phone: '+96550001001', streetLines: ['Shuwaikh Industrial Area'] },
            destination: { name: 'Omar Al-Harbi', company: 'Gulf Tech LLC', city: 'Dubai', countryCode: 'AE', country: 'United Arab Emirates', phone: '+971501234567', streetLines: ['Business Bay Tower 2'] },
            packages: [{ weight: 3.5, length: 30, width: 25, height: 20, description: 'Electronics & Accessories', declaredValue: 180 }],
            createdAt: daysAgo(5),
        },
        {
            trackingNumber: 'DEMO-DHL-1002',
            dhlTrackingNumber: '4829103842',
            userId: clientUser.id,
            organizationId: commercialOrg.id,
            carrierCode: 'DGR',
            serviceCode: 'P',
            serviceType: 'Express Worldwide',
            status: 'in_transit',
            isTest: true,
            currency: 'KWD',
            price: 68.0,
            rateCardCost: 49.0,
            carrierQuotedCost: 51.5,
            costPrice: 51.5,
            markupAmount: 16.5,
            costStatus: 'QUOTED',
            paid: false,
            totalPaid: 0,
            remainingBalance: 68.0,
            origin: { name: 'Mawthook Hub', company: 'Mawthook Retail Trading Co.', city: 'Kuwait City', countryCode: 'KW', country: 'Kuwait', phone: '+96550001001', streetLines: ['Shuwaikh Industrial Area'] },
            destination: { name: 'Sarah Jenkins', company: 'London Imports Ltd', city: 'London', countryCode: 'GB', country: 'United Kingdom', phone: '+447700900123', streetLines: ['22 Baker Street'] },
            packages: [{ weight: 6.0, length: 40, width: 30, height: 25, description: 'Commercial Samples', declaredValue: 250 }],
            createdAt: daysAgo(2),
        },
        {
            trackingNumber: 'DEMO-DHL-1003',
            userId: clientUser.id,
            organizationId: commercialOrg.id,
            carrierCode: 'DGR',
            serviceCode: 'P',
            serviceType: 'Express Worldwide',
            status: 'pending_approval',
            isTest: true,
            currency: 'KWD',
            price: 74.5,
            rateCardCost: 55.0,
            costPrice: 55.0,
            markupAmount: 19.5,
            costStatus: 'ESTIMATED_TARIFF',
            paid: false,
            totalPaid: 0,
            remainingBalance: 74.5,
            origin: { name: 'Mawthook Hub', company: 'Mawthook Retail Trading Co.', city: 'Kuwait City', countryCode: 'KW', country: 'Kuwait', phone: '+96550001001', streetLines: ['Shuwaikh Industrial Area'] },
            destination: { name: 'Faisal Al-Qahtani', company: 'Riyadh Logistics', city: 'Riyadh', countryCode: 'SA', country: 'Saudi Arabia', phone: '+966501112233', streetLines: ['Olaya Main St'] },
            packages: [{ weight: 8.5, length: 45, width: 35, height: 30, description: 'Apparel & Textiles', declaredValue: 320 }],
            createdAt: daysAgo(1),
        },
        {
            trackingNumber: 'DEMO-GOV-1004',
            dhlTrackingNumber: '4829103844',
            userId: govUser.id,
            organizationId: govOrg.id,
            carrierCode: 'DGR',
            serviceCode: 'P',
            serviceType: 'Diplomatic / Contracted Document',
            status: 'in_transit',
            isTest: true,
            currency: 'KWD',
            price: 18.5,
            rateCardCost: 12.0,
            carrierQuotedCost: 12.5,
            costPrice: 12.5,
            markupAmount: 6.0,
            costStatus: 'QUOTED',
            paid: true,
            totalPaid: 18.5,
            remainingBalance: 0,
            origin: { name: 'Ministry Dispatch', company: 'Kuwait Ministry Demo', city: 'Kuwait City', countryCode: 'KW', country: 'Kuwait', phone: '+96550002002', streetLines: ['Ministries Complex'] },
            destination: { name: 'Consulate Office', company: 'Kuwait Embassy', city: 'Cairo', countryCode: 'EG', country: 'Egypt', phone: '+201001234567', streetLines: ['Zamalek District'] },
            packages: [{ weight: 1.0, length: 32, width: 24, height: 4, description: 'Official Sealed Documents', declaredValue: 10 }],
            createdAt: daysAgo(1),
        },
    ];

    for (const s of demoShipments) {
        await prisma.shipment.upsert({
            where: { trackingNumber: s.trackingNumber },
            update: {
                status: s.status,
                price: s.price,
                rateCardCost: s.rateCardCost,
                carrierQuotedCost: s.carrierQuotedCost ?? null,
                carrierBilledCost: s.carrierBilledCost ?? null,
                costPrice: s.costPrice,
                markupAmount: s.markupAmount,
                costStatus: s.costStatus,
            },
            create: {
                ...s,
                pricingSnapshot: {
                    isTest: true,
                    environment: 'test',
                    currency: 'KWD',
                    totalPrice: s.price,
                    rateCardCost: s.rateCardCost,
                    carrierQuotedCost: s.carrierQuotedCost ?? null,
                    carrierBilledCost: s.carrierBilledCost ?? null,
                    markupBasis: 'RATE_CARD_COST',
                },
            },
        });
    }

    // 5. Demo Invoice for Commercial Org
    await prisma.invoice.upsert({
        where: { invoiceNumber: 'INV-DEMO-2026-001' },
        update: {},
        create: {
            invoiceNumber: 'INV-DEMO-2026-001',
            organizationId: commercialOrg.id,
            periodStart: daysAgo(30),
            periodEnd: now,
            subtotal: 142.5,
            vat: 0,
            total: 142.5,
            currency: 'KWD',
            status: 'issued',
            dueDate: new Date(now.getTime() + 14 * 86400000),
            notes: '3PL Mawthook Demo Billing Statement',
            createdById: usersByEmail['accounting@3pl.mawthook.io'].id,
        },
    });

    console.log('\n✅ 3PL Mawthook Demo Seed Complete!');
    console.log('   Demo Accounts (Password: ' + DEMO_PASSWORD + '):');
    for (const u of demoUsersSpec) {
        console.log(`   - [${u.role}] ${u.email}`);
    }
}

main()
    .catch((err) => {
        logger.error('seedDemo failed:', err);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
