const { prisma } = require('../config/database');
const logger = require('../utils/logger');
const financeLedgerService = require('./financeLedger.service');

class CarrierReconciliationService {
    /**
     * Process and match parsed carrier invoice rows against Target-Prod shipments and CARRIER_PAYABLE records.
     * @param {Array<{trackingNumber: string, billedAmount: number, billedWeight?: number, currency?: string, notes?: string}>} records
     * @param {string} carrier - e.g. 'DHL', 'LOGESTECHS', 'OTE', 'DGR', 'OTHER'
     */
    async reconcileInvoiceRows(records, carrier = 'GENERIC') {
        if (!Array.isArray(records) || records.length === 0) {
            throw new Error('No invoice records provided for reconciliation');
        }

        const trackingNumbers = records
            .map(r => (r.trackingNumber || r.carrierShipmentId || r.waybillNumber || r.awb || '').trim())
            .filter(Boolean);

        if (trackingNumbers.length === 0) {
            throw new Error('No valid tracking numbers found in invoice records');
        }

        // Fetch matching shipments from database
        const shipments = await prisma.shipment.findMany({
            where: {
                OR: [
                    { trackingNumber: { in: trackingNumbers } },
                    { dhlTrackingNumber: { in: trackingNumbers } },
                    { carrierShipmentId: { in: trackingNumbers } }
                ]
            },
            include: {
                organization: {
                    select: { id: true, name: true }
                }
            }
        });

        const shipmentMap = new Map();
        for (const s of shipments) {
            if (s.trackingNumber) shipmentMap.set(s.trackingNumber.toLowerCase(), s);
            if (s.dhlTrackingNumber) shipmentMap.set(s.dhlTrackingNumber.toLowerCase(), s);
            if (s.carrierShipmentId) shipmentMap.set(s.carrierShipmentId.toLowerCase(), s);
        }

        // Fetch existing CARRIER_PAYABLE ledger entries for these shipments
        const shipmentIds = shipments.map(s => s.id);
        const payableEntries = await prisma.organizationLedger.findMany({
            where: {
                sourceRepo: 'Shipment',
                sourceId: { in: shipmentIds },
                category: 'CARRIER_PAYABLE'
            }
        });

        const ledgerMap = new Map();
        for (const l of payableEntries) {
            if (l.sourceId) ledgerMap.set(l.sourceId, l);
        }

        let totalBilled = 0;
        let totalExpected = 0;
        let matchedCount = 0;
        let discrepancyCount = 0;
        let unmatchedCount = 0;

        const results = [];

        for (const record of records) {
            const rawAwb = (record.trackingNumber || record.carrierShipmentId || record.waybillNumber || record.awb || '').trim();
            const billedAmount = parseFloat(record.billedAmount || record.amount || 0);
            const billedWeight = record.billedWeight ? parseFloat(record.billedWeight) : null;
            const currency = record.currency || 'KWD';

            totalBilled += billedAmount;

            const shipment = shipmentMap.get(rawAwb.toLowerCase());

            if (!shipment) {
                unmatchedCount++;
                results.push({
                    trackingNumber: rawAwb,
                    carrier,
                    status: 'UNMATCHED',
                    billedAmount,
                    expectedAmount: 0,
                    deltaAmount: billedAmount,
                    billedWeight,
                    recordedWeight: null,
                    currency,
                    shipmentId: null,
                    organizationName: null,
                    reason: 'Tracking number not found in internal system'
                });
                continue;
            }

            matchedCount++;
            const payable = ledgerMap.get(shipment.id);
            // Default expected wholesale carrier cost (never conflate SELLING_PRICE snapshot as cost)
            const fallbackExpected = shipment.carrierQuotedCost
                ?? shipment.rateCardCost
                ?? (shipment.pricingSnapshot?.pricingMode !== 'SELLING_PRICE'
                    ? (shipment.costPrice ?? shipment.pricingSnapshot?.carrierRate ?? 0)
                    : 0);
            const expectedAmount = payable ? parseFloat(payable.amount) : (parseFloat(fallbackExpected) || 0);
            const recordedWeight = Array.isArray(shipment.parcels) && shipment.parcels[0]?.weight
                ? parseFloat(shipment.parcels[0].weight)
                : null;
            const deltaAmount = Number((billedAmount - expectedAmount).toFixed(4));
            
            totalExpected += expectedAmount;

            let status = 'MATCHED_EXACT';
            let reason = 'Wholesale cost matches recorded carrier payable';

            if (Math.abs(deltaAmount) > 0.001) {
                status = deltaAmount > 0 ? 'SURCHARGE_DISCREPANCY' : 'CREDIT_DISCREPANCY';
                reason = deltaAmount > 0 
                    ? `Carrier billed ${deltaAmount.toFixed(3)} ${currency} above expected cost`
                    : `Carrier billed ${Math.abs(deltaAmount).toFixed(3)} ${currency} below expected cost`;
                discrepancyCount++;
            }

            results.push({
                trackingNumber: rawAwb,
                internalTracking: shipment.trackingNumber,
                carrierTrackingNumber: shipment.dhlTrackingNumber || shipment.carrierShipmentId,
                carrier: shipment.carrierCode || carrier,
                status,
                billedAmount,
                expectedAmount,
                deltaAmount,
                billedWeight,
                recordedWeight,
                currency: payable?.currency || currency,
                shipmentId: shipment.id,
                organizationId: shipment.organizationId,
                organizationName: shipment.organization?.name || 'Unknown',
                reason
            });
        }

        return {
            summary: {
                carrier,
                totalRecords: records.length,
                matchedCount,
                unmatchedCount,
                discrepancyCount,
                totalBilled: Number(totalBilled.toFixed(4)),
                totalExpected: Number(totalExpected.toFixed(4)),
                totalVariance: Number((totalBilled - totalExpected).toFixed(4)),
                reconciledAt: new Date().toISOString()
            },
            items: results
        };
    }

    /**
     * Post corrective ledger entries for reconciliation discrepancies
     * @param {Array<{shipmentId: string, organizationId: string, deltaAmount: number, currency: string, reason: string}>} adjustments
     * @param {string} userId
     */
    async postAdjustments(adjustments, userId) {
        if (!Array.isArray(adjustments) || adjustments.length === 0) {
            throw new Error('No adjustments provided to post');
        }

        const posted = [];

        await prisma.$transaction(async (tx) => {
            for (const adj of adjustments) {
                if (!adj.shipmentId || !adj.deltaAmount || Math.abs(adj.deltaAmount) <= 0.0001) {
                    continue;
                }

                const delta = parseFloat(adj.deltaAmount);
                const absDelta = Math.abs(delta);
                const currency = adj.currency || 'KWD';
                const description = `Carrier Invoice Reconciliation Adjustment: ${adj.reason || 'Cost discrepancy'}`;
                const entryType = delta > 0 ? 'CREDIT' : 'DEBIT';

                const reconSourceId = `${adj.shipmentId}_ADJ_${posted.length + 1}_${Date.now()}`;
                // Post to platform-level CARRIER_PAYABLE (organizationId = null so client merchant balance is never mutated)
                const entry = await financeLedgerService.createLedgerEntry(
                    null,
                    {
                        sourceRepo: 'CarrierReconciliation',
                        sourceId: reconSourceId,
                        amount: absDelta,
                        currency,
                        entryType,
                        category: 'CARRIER_PAYABLE',
                        description,
                        reference: adj.shipmentId,
                        createdBy: userId,
                        metadata: {
                            adjustmentDelta: delta,
                            reason: adj.reason,
                            customerOrganizationId: adj.organizationId || null,
                            accountType: 'LIABILITY_AP'
                        }
                    },
                    tx
                );

                // Write carrierBilledCost, costStatus = 'RECONCILED', preserve rateCardCost/carrierQuotedCost, allow signed markupAmount
                let baseCost = 0;
                let shipmentCarrierCode = adj.carrierCode || 'DHL';
                try {
                    if (tx?.shipment?.findUnique) {
                        const existingShipment = await tx.shipment.findUnique({
                            where: { id: adj.shipmentId },
                            select: {
                                price: true,
                                costPrice: true,
                                rateCardCost: true,
                                carrierQuotedCost: true,
                                costStatus: true,
                                carrierCode: true,
                                pricingSnapshot: true,
                                trackingNumber: true
                            }
                        });
                        if (existingShipment) {
                            shipmentCarrierCode = existingShipment.carrierCode || shipmentCarrierCode;
                            let ledgerAccrued2015 = 0;
                            if (typeof tx.journalEntryLine?.findMany === 'function') {
                                const glLines = await tx.journalEntryLine.findMany({
                                    where: { shipmentId: adj.shipmentId, account: { code: '2015' } },
                                    select: { credit: true, debit: true }
                                });
                                ledgerAccrued2015 = glLines.reduce(
                                    (s, l) => s + Number(l.credit || 0) - Number(l.debit || 0),
                                    0
                                );
                            }
                            const isUnestimated = existingShipment.costStatus === 'UNESTIMATED';
                            const rawBase = ledgerAccrued2015 > 0.0001
                                ? ledgerAccrued2015
                                : (isUnestimated
                                    ? 0
                                    : (existingShipment.carrierQuotedCost ?? existingShipment.rateCardCost ?? (
                                        existingShipment.pricingSnapshot?.pricingMode !== 'SELLING_PRICE'
                                            ? (existingShipment.costPrice ?? existingShipment.pricingSnapshot?.carrierRate ?? 0)
                                            : 0
                                    )));
                            baseCost = Number(rawBase || 0);
                            const billedCost = adj.billedAmount != null
                                ? Math.max(0, Number(Number(adj.billedAmount).toFixed(4)))
                                : Math.max(0, Number((baseCost + delta).toFixed(4)));
                            const sellPrice = Number(existingShipment.price ?? existingShipment.pricingSnapshot?.totalPrice ?? 0);
                            const signedMarkup = Number((sellPrice - billedCost).toFixed(4));
                            await tx.shipment.update({
                                where: { id: adj.shipmentId },
                                data: {
                                    carrierBilledCost: billedCost,
                                    costPrice: billedCost,
                                    markupAmount: signedMarkup,
                                    costStatus: 'RECONCILED'
                                }
                            });
                        }
                    }
                } catch (costErr) {
                    logger.warn(`[CarrierReconciliation] Could not update shipment costPrice/markupAmount for ${adj.shipmentId}: ${costErr.message}`);
                }

                // Post balanced Double-Entry General Ledger variance (Account 5090 Carrier Cost Variance vs Account 2010 Carrier AP)
                try {
                    const generalLedgerService = require('./generalLedger.service');
                    if (typeof generalLedgerService.postJournalEntry === 'function') {
                        const varianceAccountCode = baseCost > 0
                            ? '5090'
                            : (typeof generalLedgerService.resolveCarrierCogsAccountCode === 'function'
                                ? generalLedgerService.resolveCarrierCogsAccountCode(shipmentCarrierCode)
                                : '5010');
                        await generalLedgerService.postJournalEntry({
                            entryNumber: `JE-RECON-${Date.now().toString().slice(-6)}-${posted.length + 1}`,
                            date: new Date(),
                            reference: adj.shipmentId,
                            sourceType: 'CARRIER_RECONCILIATION',
                            sourceId: reconSourceId,
                            notes: description,
                            createdById: userId,
                            lines: [
                                {
                                    accountCode: varianceAccountCode,
                                    organizationId: null,
                                    shipmentId: adj.shipmentId,
                                    debit: delta > 0 ? absDelta : 0,
                                    credit: delta < 0 ? absDelta : 0,
                                    currency,
                                    memo: description
                                },
                                {
                                    accountCode: '2010', // Carrier Accounts Payable
                                    organizationId: null,
                                    shipmentId: adj.shipmentId,
                                    debit: delta < 0 ? absDelta : 0,
                                    credit: delta > 0 ? absDelta : 0,
                                    currency,
                                    memo: description
                                }
                            ]
                        }, tx);
                    }
                } catch (glErr) {
                    logger.warn(`[CarrierReconciliation] GL variance entry skipped for ${adj.shipmentId}: ${glErr.message}`);
                }

                posted.push(entry);
            }
        });

        logger.info(`[CarrierReconciliation] Successfully posted ${posted.length} adjustment entries.`);
        return { success: true, count: posted.length, entries: posted };
    }
}

module.exports = new CarrierReconciliationService();
