const axios = require('axios');
const universalTracking = require('../services/UniversalTrackingService');
const logger = require('../utils/logger');
const { isNegativeOrExceptionPhrase } = require('../constants/statusConstants');
const {
    aramexUsername,
    aramexPassword,
    aramexAccountNumber,
    aramexAccountPin,
    aramexAccountEntity,
    aramexAccountCountryCode,
    aramexApiUrl,
    aramexTestUsername,
    aramexTestPassword,
    aramexTestAccountNumber,
    aramexTestAccountPin,
    aramexTestAccountEntity,
    aramexTestAccountCountryCode,
    aramexTestApiUrl
} = require('../config/config');

const DEFAULT_LIVE_URL = 'https://ws.aramex.net/ShippingAPI.V2';
const DEFAULT_UAT_URL = 'https://ws.uat.aramex.net/ShippingAPI.V2';

class AramexAdapter {
    constructor(config = {}) {
        const isTest = config.isTest === true || config.environment === 'test' || config.environment === 'uat';
        this.config = { ...config, isTest, environment: isTest ? 'test' : 'production' };
        this.name = 'Aramex';
        this.code = 'ARAMEX';

        const pick = (cfgVal, envVal, fallback = '') => (cfgVal !== undefined ? cfgVal : (envVal || fallback));
        this.username = pick(config.username, isTest ? aramexTestUsername : aramexUsername, process.env.ARAMEX_USERNAME || '');
        this.password = pick(config.password, isTest ? aramexTestPassword : aramexPassword, process.env.ARAMEX_PASSWORD || '');
        this.accountNumber = pick(config.accountNumber, isTest ? aramexTestAccountNumber : aramexAccountNumber, process.env.ARAMEX_ACCOUNT_NUMBER || '');
        this.accountPin = pick(config.accountPin, isTest ? aramexTestAccountPin : aramexAccountPin, process.env.ARAMEX_ACCOUNT_PIN || '');
        this.accountEntity = pick(config.accountEntity, isTest ? aramexTestAccountEntity : aramexAccountEntity, process.env.ARAMEX_ACCOUNT_ENTITY || 'KWI');
        this.accountCountryCode = pick(config.accountCountryCode, isTest ? aramexTestAccountCountryCode : aramexAccountCountryCode, process.env.ARAMEX_ACCOUNT_COUNTRY_CODE || 'KW');
        this.baseUrl = String(
            config.baseUrl || (isTest ? (aramexTestApiUrl || DEFAULT_UAT_URL) : (aramexApiUrl || DEFAULT_LIVE_URL))
        ).replace(/\/+$/, '');
    }

    hasOfficialCredentials() {
        return Boolean(this.username && this.password && this.accountNumber && this.accountPin);
    }

    _buildClientInfo() {
        return {
            UserName: this.username || '',
            Password: this.password || '',
            Version: 'v1.0',
            AccountNumber: this.accountNumber || '',
            AccountPin: this.accountPin || '',
            AccountEntity: this.accountEntity || 'KWI',
            AccountCountryCode: this.accountCountryCode || 'KW'
        };
    }

    _toAramexAddress(addr = {}) {
        const lines = Array.isArray(addr.streetLines) ? addr.streetLines : [];
        return {
            Line1: addr.Line1 || addr.addressLine1 || addr.street1 || addr.line1 || lines[0] || addr.address || addr.formattedAddress || 'Address Line 1',
            Line2: addr.Line2 || addr.addressLine2 || addr.street2 || addr.line2 || lines[1] || '',
            Line3: '',
            City: addr.City || addr.city || 'Kuwait City',
            StateOrProvinceCode: addr.state || '',
            PostCode: addr.PostCode || addr.postalCode || addr.zip || '00000',
            CountryCode: String(addr.countryCode || addr.CountryCode || (addr.country && String(addr.country).length === 2 ? addr.country : '') || 'KW').trim().toUpperCase()
        };
    }

    _toAramexParty(party = {}, fallbackAccountNumber = null) {
        const contactName = party.contactPerson || party.name || party.fullName || party.company || 'Customer';
        const companyName = party.company || contactName;
        const phone = party.phone || party.phoneNumber || '+96500000000';
        const email = party.email || party.customer?.email || 'noreply@target-kw.com';

        const out = {
            Reference1: party.reference || '',
            Reference2: '',
            AccountNumber: fallbackAccountNumber || '',
            PartyAddress: this._toAramexAddress(party),
            Contact: {
                Department: '',
                PersonName: contactName,
                Title: '',
                CompanyName: companyName,
                PhoneNumber1: phone,
                PhoneNumber1Ext: '',
                PhoneNumber2: '',
                PhoneNumber2Ext: '',
                FaxNumber: '',
                CellPhone: phone,
                EmailAddress: email,
                Type: ''
            }
        };
        return out;
    }

    _extractWeightAndPieces(payload = {}) {
        const parcels = Array.isArray(payload.packages) && payload.packages.length > 0
            ? payload.packages
            : (Array.isArray(payload.parcels) && payload.parcels.length > 0 ? payload.parcels : []);

        const weight = parcels.length > 0
            ? parcels.reduce((sum, p) => sum + (Number(p?.weight?.value ?? p?.weight ?? 0) || 0), 0)
            : Number(payload?.weight || 1.5);

        const pieces = parcels.length > 0 ? parcels.length : Number(payload?.numberOfPieces || 1);
        const descriptions = parcels.map(p => p?.description || p?.contents || p?.name).filter(Boolean).join('; ');
        const declaredSum = parcels.reduce((sum, p) => sum + (Number(p?.declaredValue ?? p?.value ?? 0) || 0), 0);

        return {
            weight: weight > 0 ? Number(weight.toFixed(3)) : 1.5,
            pieces: pieces > 0 ? pieces : 1,
            description: payload?.description || payload?.contentDescription || descriptions || 'Commercial Merchandise',
            declaredValue: Number(
                payload?.declaredValue
                ?? payload?.customsValue
                ?? payload?.documents?.declaredValue
                ?? payload?.customsInvoice?.declaredValue
                ?? (declaredSum > 0 ? declaredSum : 10)
            )
        };
    }

    _extractAramexErrors(data) {
        const notifications = Array.isArray(data?.Notifications) ? data.Notifications : [];
        const shipmentErrors = Array.isArray(data?.Shipments)
            ? data.Shipments.flatMap(s => Array.isArray(s?.Notifications) ? s.Notifications : [])
            : [];
        const all = [...notifications, ...shipmentErrors].map(n => n?.Message || n?.Code).filter(Boolean);
        return all.join('; ') || 'Unknown Aramex API error';
    }

    async _logToCarrier(requestType, requestPayload, responsePayload, statusCode, durationMs, trackingNumber = null) {
        try {
            const { prisma } = require('../config/database');
            const sanitizedReq = JSON.parse(JSON.stringify(requestPayload || {}));
            if (sanitizedReq?.ClientInfo) {
                sanitizedReq.ClientInfo = { ...sanitizedReq.ClientInfo, Password: '[REDACTED]', AccountPin: '[REDACTED]' };
            }
            const sanitizedRes = JSON.parse(JSON.stringify(responsePayload || {}));
            if (Array.isArray(sanitizedRes?.Shipments)) {
                sanitizedRes.Shipments = sanitizedRes.Shipments.map(s => ({
                    ...s,
                    ShipmentLabel: s?.ShipmentLabel ? { ...s.ShipmentLabel, LabelFileContents: s.ShipmentLabel.LabelFileContents ? '[BASE64_REMOVED]' : undefined } : undefined
                }));
            }
            if (sanitizedRes?.ShipmentLabel?.LabelFileContents) {
                sanitizedRes.ShipmentLabel = { ...sanitizedRes.ShipmentLabel, LabelFileContents: '[BASE64_REMOVED]' };
            }
            await prisma.carrierLog.create({
                data: {
                    carrierCode: this.code,
                    requestType,
                    requestPayload: sanitizedReq,
                    responsePayload: sanitizedRes,
                    statusCode: Number(statusCode || 200),
                    durationMs: Number(durationMs || 0),
                    trackingNumber
                }
            });
        } catch (err) {
            logger.debug(`[AramexAdapter] CarrierLog skip: ${err.message}`);
        }
    }

    _resolveProductGroupAndType(origin = {}, destination = {}, payload = {}, serviceCode = null) {
        const isDomestic = Boolean(
            origin.CountryCode &&
            destination.CountryCode &&
            origin.CountryCode === destination.CountryCode
        );
        const isDocuments = payload.shipmentType === 'documents' || payload.isDocument === true;
        const requested = String(serviceCode || payload.serviceCode || '').trim().toUpperCase();
        const productGroup = isDomestic ? 'DOM' : 'EXP';

        let productType;
        if (isDomestic) {
            productType = 'OND';
        } else if (['PPX', 'EPX', 'PDX', 'PLX', 'GDX'].includes(requested)) {
            productType = requested;
        } else if (requested === 'P') {
            productType = isDocuments ? 'PDX' : 'PPX';
        } else {
            productType = isDocuments ? 'PDX' : 'PPX';
        }

        return { isDomestic, productGroup, productType };
    }

    _extractDangerousGoods(payload = {}) {
        const dg = payload.dangerousGoods || payload.origin?.dangerousGoods || {};
        const contains = Boolean(dg?.contains && (dg.code || dg.unCode || dg.properShippingName));
        if (!contains) {
            return { contains: false };
        }
        const rawCode = String(dg.code || dg.unCode || '').replace(/^UN|^ID/i, '').trim();
        return {
            contains: true,
            code: rawCode,
            unCode: rawCode ? `UN${rawCode}` : '',
            dgClass: String(dg.class || dg.dgClass || '').trim(),
            properShippingName: String(dg.properShippingName || dg.name || 'Dangerous Goods').trim(),
            packingGroup: String(dg.packingGroup || '').trim(),
            customDescription: String(dg.customDescription || dg.marks || '').trim()
        };
    }

    _extractAramexServices(payload = {}, dg = null) {
        const rawList = [
            ...(Array.isArray(payload.optionalServiceCodes) ? payload.optionalServiceCodes : []),
            ...(Array.isArray(payload.optionalServices) ? payload.optionalServices : []),
            ...(Array.isArray(payload.valueAddedServices) ? payload.valueAddedServices : []),
            ...(Array.isArray(payload.origin?.optionalServiceCodes) ? payload.origin.optionalServiceCodes : [])
        ];

        const SERVICE_CODE_MAP = {
            SIG: 'SIG',
            SD: 'SIG',
            DDP: 'DDP',
            DD: 'DDP',
            PRM: 'PRM',
            PRIO_AM: 'PRM',
            SA: 'SA',
            AA: 'AA',
            COD: 'CODS',
            CODS: 'CODS',
            II: 'INSR',
            INS: 'INSR',
            INSR: 'INSR',
            DGR: 'DGR',
            DG: 'DGR',
            DG_SUR: 'DGR'
        };

        const resolved = new Set();
        rawList.forEach((entry) => {
            const code = typeof entry === 'string'
                ? entry
                : (entry?.serviceCode || entry?.code || '');
            const normalized = String(code).trim().toUpperCase();
            if (!normalized) return;
            resolved.add(SERVICE_CODE_MAP[normalized] || normalized);
        });

        const effectiveDg = dg || this._extractDangerousGoods(payload);
        if (effectiveDg.contains) {
            resolved.add('DGR');
        }
        if (Number(payload.codAmount || 0) > 0) {
            resolved.add('CODS');
        }
        if (Number(payload.insuredValue || 0) > 0) {
            resolved.add('INSR');
        }

        return Array.from(resolved);
    }

    _formatGoodsDescription(baseDescription, dg = null) {
        const cleanBase = String(baseDescription || 'Commercial Merchandise').trim();
        if (!dg?.contains) return cleanBase;
        const parts = ['DGR', dg.unCode, dg.dgClass, dg.properShippingName].filter(Boolean);
        return `[${parts.join(' ')}] ${cleanBase}`.slice(0, 255);
    }

    getOptionalServicesCatalog(currency = 'KWD') {
        return [
            { serviceCode: 'SIG', serviceName: 'Direct Signature Required', totalPrice: 1.5, currency },
            { serviceCode: 'DDP', serviceName: 'Delivered Duty Paid (DDP)', totalPrice: 5.0, currency },
            { serviceCode: 'PRM', serviceName: 'Priority Morning Delivery (10:30 AM)', totalPrice: 3.0, currency },
            { serviceCode: 'SA', serviceName: 'Government ID Verification', totalPrice: 2.5, currency },
            { serviceCode: 'AA', serviceName: 'Saturday / Weekend Priority Delivery', totalPrice: 4.5, currency },
            { serviceCode: 'DGR', serviceName: 'IATA Dangerous Goods Handling (DGR)', totalPrice: 8.5, currency }
        ];
    }

    _buildOptionalServicesCatalog(currency = 'KWD') {
        return this.getOptionalServicesCatalog(currency);
    }

    _buildShipmentDetails({ payload = {}, weight, pieces, description, productGroup, productType, originCountryCode, currency, dg, aramexServices, declaredValue = 0, includeCustoms = false }) {
        const details = {
            Dimensions: {
                Length: Number(payload.length || 10),
                Width: Number(payload.width || 10),
                Height: Number(payload.height || 10),
                Unit: 'CM'
            },
            ActualWeight: { Unit: 'KG', Value: weight },
            ChargeableWeight: { Unit: 'KG', Value: weight },
            NumberOfPieces: pieces,
            ProductGroup: productGroup,
            ProductType: productType,
            PaymentType: 'P',
            PaymentOptions: '',
            DescriptionOfGoods: this._formatGoodsDescription(description, dg),
            GoodsOriginCountry: originCountryCode || 'KW'
        };
        if (includeCustoms) {
            details.CustomsValueAmount = {
                CurrencyCode: currency,
                Value: declaredValue > 0 ? declaredValue : 10
            };
        }
        if (aramexServices.length > 0) {
            details.Services = aramexServices.join(',');
        }
        if (Number(payload.codAmount || 0) > 0) {
            details.CashOnDeliveryAmount = {
                CurrencyCode: payload.codCurrency || currency,
                Value: Number(payload.codAmount)
            };
        }
        if (Number(payload.insuredValue || 0) > 0) {
            details.InsuranceAmount = {
                CurrencyCode: currency,
                Value: Number(payload.insuredValue)
            };
        }
        return details;
    }

    /**
     * Calculate shipping rates via Aramex RateCalculator API (falls back to estimate in dev when credentials are absent)
     */
    async getRates(payload = {}) {
        const origin = this._toAramexAddress(payload.sender || payload.origin || {});
        const destination = this._toAramexAddress(payload.receiver || payload.destination || {});
        const { weight, pieces, description } = this._extractWeightAndPieces(payload);
        const currency = payload?.currency || 'KWD';
        const dg = this._extractDangerousGoods(payload);
        const aramexServices = this._extractAramexServices(payload, dg);
        const { isDomestic, productGroup, productType } = this._resolveProductGroupAndType(origin, destination, payload);

        if (!this.hasOfficialCredentials()) {
            if (process.env.NODE_ENV === 'production' && !this.config.isTest) {
                throw new Error('Aramex API credentials (ARAMEX_USERNAME / ARAMEX_PASSWORD) are not configured.');
            }
            const baseRate = Number((11.000 + weight * 2.2).toFixed(3));
            const optionalServices = this._buildOptionalServicesCatalog(currency);
            return [
                {
                    serviceName: 'Aramex Priority Parcel Express (PPX)',
                    serviceCode: 'PPX',
                    carrierCode: 'ARAMEX',
                    totalPrice: baseRate,
                    currency,
                    deliveryDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
                    optionalServices
                },
                {
                    serviceName: 'Aramex Value Express (EPX)',
                    serviceCode: 'EPX',
                    carrierCode: 'ARAMEX',
                    totalPrice: Number((baseRate * 0.70).toFixed(3)),
                    currency,
                    deliveryDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
                    optionalServices
                }
            ];
        }

        const shipmentDetails = this._buildShipmentDetails({
            payload,
            weight,
            pieces,
            description,
            productGroup,
            productType,
            originCountryCode: origin.CountryCode,
            currency,
            dg,
            aramexServices
        });

        const requestBody = {
            ClientInfo: this._buildClientInfo(),
            OriginAddress: origin,
            DestinationAddress: destination,
            ShipmentDetails: shipmentDetails,
            PreferredCurrencyCode: currency
        };

        const startTime = Date.now();
        const url = `${this.baseUrl}/RateCalculator/Service_1_0.svc/json/CalculateRate`;
        const res = await axios.post(url, requestBody, {
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            timeout: 15000
        });
        this._logToCarrier('CalculateRate', requestBody, res.data, res.status, Date.now() - startTime).catch(() => {});

        if (res.data?.HasErrors) {
            throw new Error(`Aramex RateCalculator error: ${this._extractAramexErrors(res.data)}`);
        }

        const amount = Number(res.data?.TotalAmount?.Value ?? 0);
        const resCurrency = res.data?.TotalAmount?.CurrencyCode || currency;
        return [
            {
                serviceName: productType === 'EPX'
                    ? 'Aramex Value Express (EPX)'
                    : productType === 'PDX'
                    ? 'Aramex Priority Document Express (PDX)'
                    : (isDomestic ? 'Aramex Domestic Express (OND)' : 'Aramex Priority Parcel Express (PPX)'),
                serviceCode: productType,
                carrierCode: 'ARAMEX',
                totalPrice: Number(amount.toFixed(3)),
                currency: resCurrency,
                deliveryDate: new Date(Date.now() + (isDomestic ? 1 : 3) * 24 * 60 * 60 * 1000).toISOString(),
                optionalServices: this._buildOptionalServicesCatalog(resCurrency)
            }
        ];
    }

    async rate(payload) {
        return this.getRates(payload);
    }

    /**
     * Create shipment & retrieve official AWB label via Aramex Shipping API V2
     */
    async createShipment(payload = {}, serviceCode) {
        if (!this.hasOfficialCredentials()) {
            if (process.env.NODE_ENV === 'production' && process.env.ALLOW_MOCK_CARRIER_BOOKING !== 'true') {
                throw new Error('Live Aramex API booking credentials (ARAMEX_USERNAME / ARAMEX_PASSWORD) are not configured in production.');
            }
            const trackingNumber = `ARM${Math.floor(1000000000 + Math.random() * 9000000000)}`;
            return {
                success: true,
                trackingNumber,
                trackingId: trackingNumber,
                carrierShipmentId: trackingNumber,
                carrier: 'ARAMEX',
                labelUrl: `https://api.target-kw.com/labels/${trackingNumber}.pdf`,
                bookingReference: `REF-${Date.now()}`,
                timestamp: new Date().toISOString()
            };
        }

        const sender = payload.sender || payload.origin || {};
        const receiver = payload.receiver || payload.destination || {};
        const shipper = this._toAramexParty(sender, this.accountNumber);
        const consignee = this._toAramexParty(receiver);
        const { weight, pieces, description, declaredValue } = this._extractWeightAndPieces(payload);
        const dg = this._extractDangerousGoods(payload);
        const aramexServices = this._extractAramexServices(payload, dg);
        const { productGroup, productType } = this._resolveProductGroupAndType(
            shipper.PartyAddress,
            consignee.PartyAddress,
            payload,
            serviceCode
        );

        const nowMs = Date.now();
        const dueMs = nowMs + 3 * 24 * 60 * 60 * 1000;
        const currency = payload.currency || 'KWD';

        const details = this._buildShipmentDetails({
            payload,
            weight,
            pieces,
            description,
            productGroup,
            productType,
            originCountryCode: shipper.PartyAddress.CountryCode,
            currency,
            dg,
            aramexServices,
            declaredValue,
            includeCustoms: true
        });

        const requestBody = {
            ClientInfo: this._buildClientInfo(),
            Shipments: [
                {
                    Reference1: payload.trackingNumber || payload.reference || `TRG-${nowMs}`,
                    Reference2: '',
                    Reference3: '',
                    Shipper: shipper,
                    Consignee: consignee,
                    ShippingDateTime: `/Date(${nowMs})/`,
                    DueDate: `/Date(${dueMs})/`,
                    Comments: payload.specialInstructions || payload.instructions || '',
                    PickupLocation: 'Reception',
                    OperationsInstructions: '',
                    AccountingInstrcutions: '', // Intentional Aramex ShippingAPI.V2 schema spelling
                    Details: { Services: '', Items: [], ...details }
                }
            ],
            Transaction: {
                Reference1: payload.trackingNumber || `TX-${nowMs}`,
                Reference2: '',
                Reference3: '',
                Reference4: '',
                Reference5: ''
            },
            LabelInfo: {
                ReportID: 9201,
                ReportType: 'RPT'
            }
        };

        const startTime = Date.now();
        const url = `${this.baseUrl}/Shipping/Service_1_0.svc/json/CreateShipments`;
        let res;
        try {
            res = await axios.post(url, requestBody, {
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                timeout: 45000
            });
        } catch (httpErr) {
            this._logToCarrier(
                'CreateShipments',
                requestBody,
                httpErr.response?.data || { error: httpErr.message, code: httpErr.code || null, endpointUrl: url, isTest: this.config.isTest },
                httpErr.response?.status || 504,
                Date.now() - startTime,
                null
            ).catch(() => {});
            throw httpErr;
        }
        const created = Array.isArray(res.data?.Shipments) ? res.data.Shipments[0] : null;
        this._logToCarrier('CreateShipments', requestBody, res.data, res.status, Date.now() - startTime, created?.ID || null).catch(() => {});

        if (res.data?.HasErrors || created?.HasErrors || !created?.ID) {
            throw new Error(`Aramex CreateShipments error: ${this._extractAramexErrors(res.data)}`);
        }

        const awb = String(created.ID).trim();
        let labelUrl = await this._resolveLabelUrl(created.ShipmentLabel, awb);

        if (!labelUrl) {
            try {
                const docs = await this.getShipmentDocuments(awb, { productGroup });
                labelUrl = docs.labelUrl || null;
            } catch (labelErr) {
                logger.warn(`[AramexAdapter] PrintLabel fallback note for ${awb}: ${labelErr.message}`);
            }
        }

        return {
            success: true,
            trackingNumber: awb,
            trackingId: awb,
            carrierShipmentId: awb,
            carrier: 'ARAMEX',
            carrierCode: 'ARAMEX',
            serviceCode: productType,
            labelUrl,
            awbUrl: labelUrl,
            invoiceUrl: null,
            documents: labelUrl ? [{ type: 'label', format: 'pdf', url: labelUrl }] : [],
            rawResponse: res.data,
            timestamp: new Date().toISOString()
        };
    }

    async _resolveLabelUrl(shipmentLabel, awb = '') {
        if (!shipmentLabel) return null;
        const rawContents = shipmentLabel.LabelFileContents;
        if (Array.isArray(rawContents) && rawContents.length > 0) {
            return `data:application/pdf;base64,${Buffer.from(rawContents).toString('base64')}`;
        }
        if (typeof rawContents === 'string' && rawContents.trim().length > 0) {
            const rawB64 = rawContents.trim();
            return rawB64.startsWith('data:') ? rawB64 : `data:application/pdf;base64,${rawB64}`;
        }
        if (shipmentLabel.LabelURL) {
            const rawUrl = String(shipmentLabel.LabelURL).trim();
            try {
                const pdfRes = await axios.get(rawUrl, {
                    responseType: 'arraybuffer',
                    timeout: 15000
                });
                const buf = Buffer.from(pdfRes.data || '');
                if (buf.length > 100 && buf.subarray(0, 4).toString('ascii') === '%PDF') {
                    return `data:application/pdf;base64,${buf.toString('base64')}`;
                }
            } catch (dlErr) {
                logger.warn(`[AramexAdapter] LabelURL download fallback for ${awb || 'shipment'}: ${dlErr.message}`);
            }
            return rawUrl;
        }
        return null;
    }

    async book(payload) {
        return this.createShipment(payload);
    }

    /**
     * Retrieve official Aramex AWB PDF via Shipping/Service_1_0.svc/json/PrintLabel
     */
    async getShipmentDocuments(awb, options = {}) {
        if (!awb) throw new Error('Tracking number is required to retrieve Aramex documents');
        if (!this.hasOfficialCredentials()) {
            throw new Error('Aramex API credentials (ARAMEX_USERNAME / ARAMEX_PASSWORD) are not configured.');
        }

        const cleanAwb = String(awb).replace(/^(?:TRK|ARM|ARAMEX)-/i, '').trim();
        const requestBody = {
            ClientInfo: this._buildClientInfo(),
            ShipmentNumber: cleanAwb,
            ProductGroup: options.productGroup || 'EXP',
            OriginEntity: this.accountEntity || 'KWI',
            LabelInfo: {
                ReportID: 9201,
                ReportType: 'URL'
            }
        };

        const startTime = Date.now();
        const url = `${this.baseUrl}/Shipping/Service_1_0.svc/json/PrintLabel`;
        let res;
        try {
            res = await axios.post(url, requestBody, {
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                timeout: 30000
            });
        } catch (httpErr) {
            this._logToCarrier(
                'PrintLabel',
                requestBody,
                httpErr.response?.data || { error: httpErr.message, code: httpErr.code || null },
                httpErr.response?.status || 504,
                Date.now() - startTime,
                cleanAwb
            ).catch(() => {});
            throw httpErr;
        }
        this._logToCarrier('PrintLabel', requestBody, res.data, res.status, Date.now() - startTime, cleanAwb).catch(() => {});

        if (res.data?.HasErrors) {
            throw new Error(`Aramex PrintLabel error: ${this._extractAramexErrors(res.data)}`);
        }

        const labelUrl = await this._resolveLabelUrl(res.data?.ShipmentLabel, cleanAwb);

        return {
            labelUrl,
            awbUrl: labelUrl,
            invoiceUrl: null,
            documents: labelUrl ? [{ type: 'label', format: 'pdf', url: labelUrl }] : []
        };
    }

    async getLabel(ids = []) {
        const idList = Array.isArray(ids) ? ids : [ids];
        const awb = idList[0];
        if (!awb) throw new Error('Tracking number is required for getLabel');
        const docs = await this.getShipmentDocuments(awb);
        return docs.labelUrl || null;
    }

    /**
     * Track a shipment (Official API if credentials exist, else Universal Tracking Scraper)
     * @param {string} trackingNumber
     */
    async getTracking(trackingNumber) {
        if (this.hasOfficialCredentials()) {
            try {
                logger.info(`[AramexAdapter] Querying official Aramex Tracking API for ${trackingNumber}`);
                const officialResult = await this._fetchOfficialAramexTracking(trackingNumber);
                if (officialResult && officialResult.events && officialResult.events.length > 0) {
                    return officialResult;
                }
            } catch (err) {
                logger.warn(`[AramexAdapter] Official API failed, falling back to universal tracker: ${err.message}`);
            }
        }

        return universalTracking.getTracking('ARAMEX', trackingNumber);
    }

    async _fetchOfficialAramexTracking(awb) {
        const cleanAwb = String(awb || '').replace(/^TRK-/i, '').trim();
        const url = `${this.baseUrl}/Tracking/Service_1_0.svc/json/TrackShipments`;
        const payload = {
            ClientInfo: this._buildClientInfo(),
            GetLastTrackingUpdateOnly: false,
            Shipments: [cleanAwb]
        };

        const res = await axios.post(url, payload, {
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            timeout: 10000
        });

        if (res.data?.HasErrors) {
            const errMsgs = (res.data.Notifications || []).map(n => n.Message).join(', ');
            throw new Error(`Aramex Tracking API error: ${errMsgs || 'Unknown error'}`);
        }

        const trackingResults = res.data?.TrackingResults;
        if (!trackingResults || !Array.isArray(trackingResults) || trackingResults.length === 0) {
            return null;
        }

        const rawEvents = trackingResults[0]?.Value || [];
        if (!Array.isArray(rawEvents) || rawEvents.length === 0) {
            return null;
        }

        const events = rawEvents.map(evt => {
            const rawDate = evt.UpdateDateTime;
            let parsedDate = new Date();
            if (typeof rawDate === 'string' && rawDate.includes('/Date(')) {
                const match = rawDate.match(/\/Date\((\d+)([+-]\d+)?\)\//);
                if (match) parsedDate = new Date(parseInt(match[1], 10));
            } else if (rawDate) {
                parsedDate = new Date(rawDate);
            }

            const desc = evt.UpdateDescription || evt.Comments || 'Shipment update';
            const location = evt.UpdateLocation || 'Aramex Facility';
            const statusCode = this._mapAramexStatusCode(evt.UpdateCode, desc);

            return {
                timestamp: parsedDate.toISOString(),
                location,
                description: desc,
                statusCode
            };
        });

        return {
            status: events[events.length - 1]?.statusCode || 'in_transit',
            events
        };
    }

    _mapAramexStatusCode(code, desc = '') {
        const text = String(desc || '').toLowerCase();
        if (isNegativeOrExceptionPhrase(text)) return 'exception';
        if (text.includes('out for delivery') || text.includes('delivery champion') || text.includes('doorstep') || code === 'SH014' || code === 'SH041') return 'out_for_delivery';
        if (text.includes('delivered to') || text.includes('shipment delivered') || text === 'delivered' || (text.includes('delivered') && !text.includes('delivery champion')) || code === 'SH005' || code === 'SH006') return 'delivered';
        if (text.includes('collected') || text.includes('picked up') || code === 'SH001' || code === 'SH003') return 'picked_up';
        if (text.includes('arrived at') || text.includes('departed') || text.includes('in transit') || code === 'SH012' || code === 'SH016') return 'in_transit';
        return 'in_transit';
    }

    async track(trackingNumber) {
        return this.getTracking(trackingNumber);
    }
}

module.exports = AramexAdapter;
