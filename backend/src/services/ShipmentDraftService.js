const { prisma } = require('../config/database');
const PricingService = require('./pricing.service');
const CarrierFactory = require('./CarrierFactory');
const logger = require('../utils/logger');
const { generateUniqueCarrierTrackingNumber } = require('../utils/shipmentUtils');
const { SHIPMENT_STATUSES, INTERNAL_SHIPMENT_STATUSES } = require('../constants/statusConstants');
const {
    getAssignedShippingAccess,
    assertRequestedAccessAllowed,
    shouldEnforceAssignedAccess
} = require('./shippingAccess.service');
const { canCreateShipmentForUser } = require('../middleware/authorize.middleware');
const { hasCapability, isUserRateSuppressed } = require('../middleware/rbac.policy');
const { validateMinimumShipmentFields, buildValidationError } = require('./carrierMinimumValidation.service');
const diagnosticAttemptLog = require('./diagnosticAttemptLog.service');

const OTE_DEFAULT_COD_AMOUNT = 25;
const OTE_DEFAULT_COD_CURRENCY = 'AED';

const defaultServiceCodeForCarrier = (carrierCode) => {
    const metadata = CarrierFactory.getCarrierMetadata(carrierCode);
    return metadata?.defaultServiceCode || 'P';
};

const buildInternalPricingSnapshot = (currency = 'KWD') => ({
    carrierRate: 0,
    markup: 0,
    totalPrice: 0,
    currency,
    billingCurrency: currency,
    policySource: 'manual',
    rulesVersion: 'manual-pricing-scaffold',
    rateType: 'INTERNAL',
    requiresManualPricing: true,
    internallyManaged: true,
    expiresAt: new Date(Date.now() + 86400000)
});

const buildManualPricingSnapshot = (currency = 'KWD') => ({
    carrierRate: 0,
    markup: 0,
    totalPrice: 0,
    currency,
    billingCurrency: currency,
    policySource: 'manual',
    rulesVersion: 'manual-pricing-scaffold',
    rateType: 'MANUAL',
    requiresManualPricing: true,
    internallyManaged: false,
    expiresAt: new Date(Date.now() + 86400000)
});

class ShipmentDraftService {

    /**
     * Creates a Shipment Draft with Pricing Snapshot.
     * @param {Object} data - Raw shipment data from controller
     * @param {Object} user - The requesting user (logged in user)
     * @returns {Object} Created Shipment
     */
    async createDraft(data, user) {
        const startTime = Date.now();
        // Enforce role capability: drivers and unauthorized roles cannot create shipments
        if (user?.role && !hasCapability(user.role, 'CREATE_SHIPMENTS')) {
            const error = new Error('Not authorized to create shipments');
            error.statusCode = 403;
            throw error;
        }

        // 1. Determine Target User (The paying entity/owner)
        const targetUserId = data.userId || user?.id;

        // Fetch target user with organization details via Prisma
        const targetUser = await prisma.user.findUnique({
            where: { id: targetUserId },
            include: { organization: true }
        });
        
        if (!targetUser) throw new Error('Target user not found');
        if (targetUserId !== user.id && !canCreateShipmentForUser({ user }, targetUser)) {
            const error = new Error('Not authorized to create shipments for this user');
            error.statusCode = 403;
            throw error;
        }

        // 2. Sanitize & Normalize Data
        const cleanData = this.sanitizePayload(data);
        cleanData.isTest = data.isTest === true || data.environment === 'test';
        cleanData.environment = cleanData.isTest ? 'test' : (data.environment || 'production');

        const assignedAccess = getAssignedShippingAccess(targetUser);
        const enforceAssignedAccess = shouldEnforceAssignedAccess(user, targetUser);

        if (enforceAssignedAccess) {
            assertRequestedAccessAllowed(assignedAccess, {
                carrierCode: cleanData.carrierCode,
                serviceCode: cleanData.serviceCode
            });
            if (cleanData.carrierCode !== 'INTERNAL') {
                cleanData.carrierCode = assignedAccess.carrierCode;
                cleanData.serviceCode = assignedAccess.serviceCode;
            }
            cleanData.internallyManaged = cleanData.carrierCode === 'INTERNAL' || assignedAccess.carrierCode === 'INTERNAL';
        }

        const carrierCode = String(cleanData.carrierCode || assignedAccess.carrierCode || '').toUpperCase();
        const carrierCapabilities = CarrierFactory.getCarrierCapabilities(carrierCode) || {};
        const isInternalShipment = carrierCode === 'INTERNAL';
        const isInternalManaged = cleanData.internallyManaged === true || isInternalShipment;

        if (data.status !== 'DRAFT' && data.isDraft !== true) {
            const validation = validateMinimumShipmentFields({
                ...cleanData,
                sender: cleanData.origin,
                receiver: cleanData.destination,
                carrierCode
            }, { carrierCode });

            if (!validation.valid) {
                diagnosticAttemptLog.recordAttempt({
                    carrierCode,
                    action: 'DRAFT_CREATE',
                    status: 'VALIDATION_ERROR',
                    durationMs: Date.now() - startTime,
                    message: validation.errors[0]?.message || 'Validation failed',
                    organizationId: cleanData.organizationId || targetUser.organizationId || null,
                    details: { errors: validation.errors }
                });
                throw buildValidationError(validation);
            }
        }

        // 3. Rate Shopping & Pricing Snapshot
        const serviceCode = isInternalShipment ? null : (cleanData.serviceCode || defaultServiceCodeForCarrier(carrierCode));
        logger.debug(`ShipmentDraftService: Creating draft for user ${targetUserId}, service ${serviceCode}`);
        const rawOptionalCodes = carrierCode === 'ARAMEX'
            ? (cleanData.optionalServiceCodes || cleanData.valueAddedServices || cleanData.origin?.optionalServiceCodes || [])
            : (cleanData.optionalServiceCodes || []);
        const normalizedOptionalCodes = Array.isArray(rawOptionalCodes)
            ? rawOptionalCodes.map(code => String(code).trim().toUpperCase()).filter(Boolean)
            : [];
        if (carrierCode === 'ARAMEX' && cleanData.dangerousGoods?.contains && !normalizedOptionalCodes.includes('DGR')) {
            normalizedOptionalCodes.push('DGR');
        }
        if (carrierCode === 'ARAMEX') {
            cleanData.optionalServiceCodes = normalizedOptionalCodes;
        }
        const selectedOptionalCodes = new Set(normalizedOptionalCodes);
        if (selectedOptionalCodes.has('II') && Number(cleanData.insuredValue || 0) <= 0) {
            throw new Error('Insurance service (II) requires insuredValue > 0.');
        }

        let snapshot;
        const needsCarrier = !isInternalShipment && carrierCode !== 'MANUAL' && carrierCapabilities.supportsRating && serviceCode;

        const isPlatformStaff = ['admin', 'staff', 'accounting'].includes(String(user?.role || '').toLowerCase());

        if (isInternalShipment) {
            snapshot = buildInternalPricingSnapshot(data.currency || 'KWD');
        } else if (carrierCode === 'MANUAL') {
            snapshot = buildManualPricingSnapshot(data.currency || 'KWD');
        } else if (needsCarrier) {
            try {
                snapshot = await this.getSecurePricing(cleanData, targetUser);
            } catch (err) {
                logger.warn(`ShipmentDraftService: Live pricing failed, falling back to manual snapshot: ${err.message}`);
                const { markup, source } = PricingService.resolveMarkup(targetUser, targetUser.organization, cleanData.carrierCode || 'DGR');
                const fallbackBase = isPlatformStaff ? (data.costPrice || data.price || 15.0) : 15.0;
                snapshot = PricingService.createSnapshot(
                    fallbackBase,
                    markup,
                    data.currency || 'KWD',
                    source
                );
                if (isPlatformStaff && (data.price || data.totalPrice)) {
                    snapshot = PricingService.createSnapshot(
                        Number(data.price || data.totalPrice),
                        { type: 'FLAT', flatValue: 0 },
                        data.currency || 'KWD',
                        'staff_manual_override'
                    );
                }
            }
        } else {
            // Fallback for locally managed shipments / other carriers
            const { markup, source } = PricingService.resolveMarkup(targetUser, targetUser.organization, cleanData.carrierCode || 'DGR');
            const baseCost = isPlatformStaff ? (data.costPrice || data.price || data.totalPrice || 0) : 0;
            snapshot = PricingService.createSnapshot(
                baseCost,
                markup,
                data.currency || 'KWD',
                source
            );
            // Override total if provided manually by trusted platform staff only
            if (isPlatformStaff && (data.price || data.totalPrice)) {
                snapshot = PricingService.createSnapshot(
                    Number(data.price || data.totalPrice),
                    { type: 'FLAT', flatValue: 0 },
                    data.currency || 'KWD',
                    'staff_manual_override'
                );
            }
        }

        if (snapshot && typeof snapshot === 'object') {
            snapshot.isTest = cleanData.isTest;
            snapshot.environment = cleanData.environment;
        }

        // Helper to generate tracking number
        const trackingNumber = data.trackingNumber || await generateUniqueCarrierTrackingNumber(
            prisma,
            carrierCode
        );
        const estimatedDelivery = data.estimatedDelivery || new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
        const org = targetUser.organization;
        const orgId = cleanData.organizationId || targetUser.organizationId || null;
        const draftPrice = Number(snapshot?.totalPrice || 0);

        const creditLimit = Number(org?.creditLimit ?? targetUser.creditLimit ?? 0);
        const outstandingBalance = Math.max(0, Number(org?.balance || 0));
        const unappliedCash = Number(org?.unappliedBalance || 0);
        const availableCredit = Number((creditLimit - outstandingBalance + unappliedCash).toFixed(3));
        const isPrepaid = creditLimit === 0 || (org?.creditLimit == null && targetUser.creditLimit == null);
        const hasSufficientCredit = isPrepaid
            ? (unappliedCash >= draftPrice && availableCredit >= draftPrice)
            : (availableCredit >= draftPrice);

        const hasCreditAccount = Number(targetUser.creditLimit || 0) > 0 ||
                                 Number(targetUser.organization?.creditLimit || 0) > 0 ||
                                 targetUser.organization?.type === 'CREDIT' ||
                                 targetUser.paymentMethod === 'CREDIT';
        const isRateSuppressed = isUserRateSuppressed(targetUser, targetUser.organization) || isUserRateSuppressed(user, targetUser.organization);
        const defaultInitialStatus = (isInternalShipment || carrierCode === 'MANUAL')
            ? 'draft'
            : (isRateSuppressed ? 'pending' : (hasCreditAccount && hasSufficientCredit ? 'ready_for_pickup' : 'pending'));
        const requestedStatus = cleanData.status || defaultInitialStatus;

        // Block bookings that exceed available credit for non-bypass roles (F4)
        if (!isPlatformStaff && !isRateSuppressed && !cleanData.isTest && orgId && (requestedStatus === 'ready_for_pickup' || requestedStatus === 'booked' || cleanData.status === 'ready_for_pickup')) {
            if (draftPrice > 0 && !hasSufficientCredit) {
                throw new Error('Insufficient available credit to finalize booking.');
            }
        }
        const isOteShipment = ['OTE', 'OTE_KW', 'LOGESTECHS', 'LOGESTECHS_KW'].includes(carrierCode);
        const requestedCodAmount = Number(cleanData.codAmount ?? data.codAmount ?? 0);
        const hasRequestedCod = Number.isFinite(requestedCodAmount) && requestedCodAmount > 0;
        const codAmount = hasRequestedCod
            ? requestedCodAmount
            : (isOteShipment ? OTE_DEFAULT_COD_AMOUNT : null);
        const codCurrency = hasRequestedCod
            ? String(cleanData.codCurrency || data.codCurrency || cleanData.currency || snapshot?.billingCurrency || snapshot?.currency || 'KWD').trim().toUpperCase()
            : (isOteShipment ? OTE_DEFAULT_COD_CURRENCY : null);
        const codStatus = hasRequestedCod
            ? 'PENDING'
            : (isOteShipment ? 'pending' : null);
        if (!SHIPMENT_STATUSES.includes(requestedStatus)) {
            throw new Error(`Invalid shipment status '${requestedStatus}'`);
        }
        if (isInternalShipment && !INTERNAL_SHIPMENT_STATUSES.includes(requestedStatus)) {
            throw new Error(`Invalid internal shipment status '${requestedStatus}'`);
        }

        // 4. Create Shipment in MySQL
        const shipment = await prisma.shipment.create({
            data: {
                trackingNumber,
                status: requestedStatus,
                serviceCode,
                carrierCode: isInternalShipment ? 'INTERNAL' : (carrierCode || 'DGR'),
                
                // Address & Customer Info (JSON)
                origin: { 
                    ...cleanData.origin, 
                    customer: cleanData.customer,
                    packagingType: cleanData.packagingType || 'user',
                    incoterm: cleanData.incoterm || 'DAP',
                    shipperAccount: cleanData.shipperAccount,
                    payerOfVat: cleanData.payerOfVat || 'receiver',
                    gstPaid: cleanData.gstPaid || false,
                    palletCount: cleanData.palletCount || 0,
                    packageMarks: cleanData.packageMarks || '',
                    ...(carrierCode === 'ARAMEX' ? { optionalServiceCodes: normalizedOptionalCodes } : {}),
                    dangerousGoods: cleanData.dangerousGoods ? {
                        ...cleanData.dangerousGoods,
                        contains: Boolean(cleanData.dangerousGoods.contains && (cleanData.dangerousGoods.code || cleanData.dangerousGoods.unCode))
                    } : { contains: false },
                },
                destination: cleanData.destination,
                currentLocation: cleanData.origin,
                
                // Content Info (JSON)
                items: cleanData.items,
                parcels: cleanData.parcels || [],
                
                // Financials (Test/Sandbox shipments are excluded from financial counts)
                price: cleanData.isTest ? 0 : snapshot.totalPrice,
                costPrice: cleanData.isTest ? 0 : snapshot.carrierRate,
                markupAmount: cleanData.isTest ? 0 : snapshot.markup, // Mapped to markupAmount natively
                currency: snapshot.billingCurrency || snapshot.currency || cleanData.currency || 'KWD',
                pricingSnapshot: snapshot,
                paid: false,
                totalPaid: 0,
                remainingBalance: cleanData.isTest ? 0 : (snapshot.totalPrice || 0),
                codAmount,
                codCurrency,
                codStatus,
                
                // Relations
                userId: targetUserId,
                createdOnBehalfOfUserId: targetUserId !== user.id ? targetUserId : null,
                organizationId: cleanData.organizationId || targetUser.organizationId || null,

                // Metadata
                shipmentType: cleanData.shipmentType,
                estimatedDelivery: estimatedDelivery ? new Date(estimatedDelivery) : null,
                
                // Arrays (JSON)
                history: [
                    {
                        status: requestedStatus,
                        description: requestedStatus === 'ready_for_pickup'
                            ? 'Shipment created and scheduled for courier pickup'
                            : (isInternalShipment ? 'Shipment Created' : 'Shipment draft created'),
                        source: 'platform',
                        timestamp: new Date(),
                        location: cleanData.origin
                    }
                ],
                bookingAttempts: [],
                documents: cleanData.customsInvoice || cleanData.documents ? {
                    invoiceNumber: cleanData.customsInvoice?.invoiceNumber || cleanData.invoiceNumber || '',
                    declaredValue: cleanData.customsInvoice?.declaredValue || 0,
                    notes: cleanData.customsInvoice?.notes || '',
                    phenixBillId: cleanData.phenixBillId || cleanData.documents?.phenixBillId || null,
                    phenixReceiptNo: cleanData.phenixReceiptNo || cleanData.documents?.phenixReceiptNo || null,
                    ...(typeof cleanData.documents === 'object' && !Array.isArray(cleanData.documents) ? cleanData.documents : {})
                } : {}
            }
        });

        logger.debug(`ShipmentDraftService: Draft created with Tracking ${trackingNumber}, Org: ${targetUser.organizationId}`);

        diagnosticAttemptLog.recordAttempt({
            trackingNumber: shipment.trackingNumber,
            carrierCode: shipment.carrierCode,
            action: 'DRAFT_CREATE',
            status: 'SUCCESS',
            durationMs: Date.now() - startTime,
            message: 'Shipment draft created',
            organizationId: shipment.organizationId,
            details: { status: shipment.status, serviceCode: shipment.serviceCode }
        });

        return shipment;
    }

    /**
     * Fetches fresh rates from carrier and creates a pricing snapshot.
     */
    async getSecurePricing(data, user) {
        const carrierCode = data.carrierCode || 'DGR';
        const serviceCode = data.serviceCode || defaultServiceCodeForCarrier(carrierCode);
        const isTest = data.isTest === true || data.environment === 'test';
        const environment = isTest ? 'test' : (data.environment || 'production');

        const carrierPricingPolicy = PricingService.resolveCarrierPricingPolicy(user, carrierCode, data.currency || 'KWD');
        let quote;
        let rateCardResult = null;

        if (carrierPricingPolicy.pricingModel === 'RATE_CARD' && carrierPricingPolicy.rateCardId) {
            try {
                const RateCardService = require('./RateCardService');
                const countryCode = data.receiver?.countryCode || data.receiver?.country;
                if (countryCode) {
                    rateCardResult = RateCardService.calculateRate({
                        rateCardId: carrierPricingPolicy.rateCardId,
                        carrierCode,
                        countryCode,
                        weight: data.weight,
                        packages: data.packages
                    });
                    const aramexOptionalServices = carrierCode === 'ARAMEX'
                        ? CarrierFactory.getAdapter('ARAMEX').getOptionalServicesCatalog(rateCardResult.currency || 'KWD')
                        : [];
                    quote = {
                        serviceName: (carrierCode === 'DGR' || carrierCode === 'DGR2') ? 'Express Worldwide' : 'Express Service',
                        serviceCode: serviceCode || (carrierCode === 'ARAMEX' ? 'PPX' : 'P'),
                        carrierCode,
                        totalPrice: rateCardResult.totalPrice,
                        currency: rateCardResult.currency || 'KWD',
                        deliveryDate: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
                        optionalServices: aramexOptionalServices
                    };
                }
            } catch (err) {
                logger.warn(`RateCard rating fallback for ${carrierPricingPolicy.rateCardId}: ${err.message}`);
            }
        }

        if (!quote) {
            const rateStart = Date.now();
            // 1. Call Carrier
            const carrier = CarrierFactory.getAdapter(carrierCode, { isTest, environment });
            const quotes = await carrier.getRates({ ...data, isTest, environment });

            // 2. Find selected service
            quote = quotes.find(q => q.serviceCode === serviceCode);
            if (!quote) {
                quote = quotes.find(q => String(q.serviceCode).toUpperCase() === String(serviceCode).toUpperCase()) || quotes[0];
            }
            if (!quote) {
                diagnosticAttemptLog.recordAttempt({
                    carrierCode,
                    action: 'RATE_QUOTE',
                    status: 'FAILED',
                    durationMs: Date.now() - rateStart,
                    message: `Service ${serviceCode} not available from ${carrierCode}`,
                    organizationId: user?.organizationId || null,
                    details: { serviceCode }
                });
                throw new Error(`Service ${serviceCode} not available from ${carrierCode}`);
            }
            diagnosticAttemptLog.recordAttempt({
                carrierCode,
                action: 'RATE_QUOTE',
                status: 'SUCCESS',
                durationMs: Date.now() - rateStart,
                message: `Fetched quote for ${serviceCode}`,
                organizationId: user?.organizationId || null,
                details: { serviceCode: quote.serviceCode, totalPrice: quote.totalPrice, currency: quote.currency }
            });
        }

        if (quote.requiresManualPricing) {
            return buildManualPricingSnapshot(quote.currency || data.currency || 'KWD');
        }

        const resolvedPolicy = PricingService.resolveCarrierPricingPolicy(user, carrierCode, quote.currency || data.currency || 'KWD');
        const quoteCurrency = resolvedPolicy.currency || quote.currency || 'KWD';
        const rawOptionalInput = carrierCode === 'ARAMEX'
            ? (data.optionalServiceCodes || data.valueAddedServices || data.origin?.optionalServiceCodes || [])
            : (data.optionalServiceCodes || []);
        const selectedOptionalCodes = new Set(
            (Array.isArray(rawOptionalInput) ? rawOptionalInput : [])
                .map(code => String(code).trim().toUpperCase())
                .filter(Boolean)
        );
        if (carrierCode === 'ARAMEX' && data.dangerousGoods?.contains) {
            selectedOptionalCodes.add('DGR');
        }

        const optionalServices = (quote.optionalServices || [])
            .filter(service => selectedOptionalCodes.has(service.serviceCode))
            .map(service => {
                const carrierAmount = Number(PricingService.normalizeAmount(service.totalPrice || 0).toFixed(3));
                const currency = service.currency || quoteCurrency || 'KWD';
                const { markup: optionalMarkup, source: optionalMarkupSource } =
                    PricingService.resolveOptionalServiceMarkup(user, user.organization, carrierCode, service.serviceCode);

                if (!optionalMarkup) {
                    return {
                        serviceCode: service.serviceCode,
                        serviceName: service.serviceName,
                        totalPrice: carrierAmount,
                        carrierAmount,
                        markupAmount: 0,
                        currency
                    };
                }

                const optionalCalc = PricingService.calculateFinalPrice(carrierAmount, optionalMarkup, currency);
                return {
                    serviceCode: service.serviceCode,
                    serviceName: service.serviceName,
                    totalPrice: Number(optionalCalc.finalPrice.toFixed(3)),
                    carrierAmount,
                    markupAmount: Number(optionalCalc.markupAmount.toFixed(3)),
                    markupPolicySource: optionalMarkupSource,
                    currency
                };
            });

        const { Decimal } = require('decimal.js');
        const optionalServicesTotal = optionalServices.reduce((sum, service) => {
            return sum.plus(new Decimal(service.totalPrice || 0));
        }, new Decimal(0));
        const optServicesTotalNum = Number(optionalServicesTotal.toFixed(3));

        // 3. Unified Pricing Orchestrator (signs optionalServicesTotal inside HMAC before returning)
        const { snapshot } = PricingService.quoteShipment({
            user,
            organization: user.organization,
            carrierCode,
            countryCode: data.receiver?.countryCode || data.receiver?.country,
            weight: data.weight,
            packages: data.packages,
            serviceCode,
            liveCarrierRate: rateCardResult ? null : quote.totalPrice,
            liveCarrierCurrency: quote.currency,
            optionalServices,
            optionalServicesTotal: optServicesTotalNum,
        });

        snapshot.billingCurrency = quoteCurrency || 'KWD';
        snapshot.declaredCurrency = data.currency || quoteCurrency || 'KWD';
        snapshot.estimatedShipmentCost = Number(new Decimal(snapshot.totalPrice).minus(optionalServicesTotal).toFixed(3));

        return snapshot;
    }

    /**
     * Sanitizes address and normalizes payload structure.
     */
    sanitizePayload(data) {
        const { sender, receiver, origin: legacyOrigin, destination: legacyDestination, items: legacyItems, parcels } = data;

        const sanitizeAddress = (addr) => {
            if (!addr) return null;
            const clean = { ...addr };
            if (clean.latitude === null) delete clean.latitude;
            if (clean.longitude === null) delete clean.longitude;
            if (clean.phone && clean.phoneCountryCode) {
                const rawPh = String(clean.phone).trim();
                const dialDigits = String(clean.phoneCountryCode).replace(/\D/g, '');
                if (rawPh && dialDigits) {
                    if (!rawPh.startsWith('+') && !rawPh.startsWith('00')) {
                        let phDigits = rawPh.replace(/\D/g, '');
                        if (phDigits) {
                            if (phDigits.startsWith(dialDigits) && phDigits.length >= dialDigits.length + 7) {
                                clean.phone = `+${phDigits}`;
                            } else {
                                if (phDigits.startsWith('0') && dialDigits !== '1') phDigits = phDigits.slice(1);
                                clean.phone = `+${dialDigits}${phDigits}`;
                            }
                        }
                    } else {
                        const normalized = rawPh.startsWith('00') ? `+${rawPh.slice(2)}` : rawPh;
                        const allDigits = normalized.slice(1).replace(/\D/g, '');
                        if (allDigits && allDigits.startsWith(dialDigits)) {
                            const rest = allDigits.slice(dialDigits.length).replace(/^0+/, '');
                            clean.phone = `+${dialDigits}${rest}`;
                        }
                    }
                }
            }

            if (!clean.formattedAddress && (clean.streetLines?.length || clean.city)) {
                const parts = [
                    ...(clean.streetLines || []),
                    clean.city,
                    clean.state,
                    clean.postalCode,
                    clean.country || clean.countryCode
                ].filter(Boolean);
                clean.formattedAddress = parts.join(', ');
            }
            return clean;
        };

        let origin = sanitizeAddress(sender || legacyOrigin);
        let destination = sanitizeAddress(receiver || legacyDestination);

        if (!origin || !origin.formattedAddress) {
            if (data.status === 'DRAFT' || data.isDraft === true) {
                origin = origin || {};
                origin.formattedAddress = origin.formattedAddress || origin.city || 'Kuwait City, Kuwait';
                origin.contactPerson = origin.contactPerson || origin.name || 'Draft Shipper';
                origin.name = origin.name || origin.contactPerson;
                origin.phone = origin.phone || '+96500000000';
            } else {
                const err = new Error('Sender address is required');
                err.statusCode = 400;
                err.isValidationError = true;
                err.field = 'sender_addr1';
                err.errors = [{ field: 'sender_addr1', step: 1, message: 'Sender address is required' }];
                throw err;
            }
        }
        if (!destination || !destination.formattedAddress) {
            if (data.status === 'DRAFT' || data.isDraft === true) {
                destination = destination || {};
                destination.formattedAddress = destination.formattedAddress || destination.city || 'Draft Destination';
                destination.contactPerson = destination.contactPerson || destination.name || 'Draft Consignee';
                destination.name = destination.name || destination.contactPerson;
                destination.phone = destination.phone || '+96500000000';
            } else {
                const err = new Error('Receiver address is required');
                err.statusCode = 400;
                err.isValidationError = true;
                err.field = 'receiver_addr1';
                err.errors = [{ field: 'receiver_addr1', step: 2, message: 'Receiver address is required' }];
                throw err;
            }
        }

        const customer = data.customer || {
            name: origin.contactPerson || origin.name || 'Draft Shipper',
            email: origin.email || 'draft@target.com',
            phone: origin.phone || '+96500000000'
        };

        if (!customer.name || !customer.email) {
            if (!origin.contactPerson && data.status !== 'DRAFT') throw new Error('Customer/Sender details required');
        }

        // Map and normalize items
        const rawItems = (legacyItems && legacyItems.length > 0) ? legacyItems : parcels;
        const currency = data.currency || 'KWD';
        const fallbackHsCode = data.hsCode || data.customsInvoice?.hsCode || '85171200';
        const fallbackInboundHs = data.inboundHsCode || data.customsInvoice?.inboundHsCode || fallbackHsCode;
        const fallbackOutboundHs = data.outboundHsCode || data.customsInvoice?.outboundHsCode || fallbackHsCode;
        const fallbackDeclaredVal = Number(data.customsInvoice?.declaredValue || data.declaredValue || 0);

        const items = (rawItems || []).map(item => {
            const itemHs = item.hsCode || fallbackHsCode;
            return {
                ...item,
                hsCode: itemHs,
                inboundHsCode: item.inboundHsCode || item.importHsCode || fallbackInboundHs || itemHs,
                outboundHsCode: item.outboundHsCode || item.exportHsCode || fallbackOutboundHs || itemHs,
                ...(rawItems.length === 1 && fallbackDeclaredVal > 0 && !item.value && !item.declaredValue && !item.price
                    ? { value: fallbackDeclaredVal, declaredValue: fallbackDeclaredVal }
                    : {}),
                currency: item.currency || data.customsInvoice?.currency || currency
            };
        });

        return {
            ...data,
            origin,
            destination,
            customer,
            items,
            shipmentType: this.normalizeShipmentType(data.shipmentType),
            packagingType: data.packagingType || 'user',
            incoterm: data.incoterm || 'DAP',
            currency
        };
    }

    normalizeShipmentType(shipmentType) {
        const value = String(shipmentType || 'package').toLowerCase();

        if (['documents', 'document', 'document_express'].includes(value)) {
            return 'documents';
        }

        if (['package', 'standard_package', 'standard'].includes(value)) {
            return 'package';
        }

        if (value === 'manual') {
            return 'package';
        }

        throw new Error('Shipment type must be Standard Package or Document Express');
    }
}

module.exports = new ShipmentDraftService();
