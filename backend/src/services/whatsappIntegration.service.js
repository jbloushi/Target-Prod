const axios = require('axios');
const crypto = require('crypto');
const config = require('../config/config');
const { prisma } = require('../config/database');
const { getSystemSettings } = require('./systemSettings.service');
const whatsAppConfigService = require('./whatsAppConfig.service');
const chatwootService = require('./chatwootNotificationService');
const logger = require('../utils/logger');
const { normalizeStatus } = require('../constants/statusConstants');
const whatsappPolicyEngine = require('./whatsappPolicyEngine.service');
const whatsappDispatch = require('./whatsappDispatch.service');
const whatsappFallbackApproval = require('./whatsappFallbackApproval.service');
const {
    maskPhone: redactMaskPhone,
    redactOtpPayload,
    sanitizeErrorMessage
} = require('../utils/whatsappRedaction.util');

function normalizePhone(phone, phoneCountryCode = '965') {
    if (!phone) return null;
    let s = String(phone).trim();
    if (!s) return null;

    const dialDigits = String(phoneCountryCode || '').replace(/\D/g, '');

    // If explicitly prefixed with + or 00, normalize directly
    if (s.startsWith('+') || s.startsWith('00')) {
        const clean = (s.startsWith('00') ? s.slice(2) : s.slice(1)).replace(/\D/g, '');
        if (!clean) return null;
        if (dialDigits && clean.startsWith(dialDigits)) {
            const rest = clean.slice(dialDigits.length).replace(/^0+/, '');
            return `+${dialDigits}${rest}`;
        }
        return clean.length >= 8 && clean.length <= 16 ? `+${clean}` : null;
    }

    let digits = s.replace(/\D/g, '');
    if (!digits) return null;

    // Auto-detect common full international country codes without leading '+' before prepending fallback dial code
    const KNOWN_COUNTRY_CODES = ['965', '966', '971', '974', '973', '968', '20'];
    for (const cc of KNOWN_COUNTRY_CODES) {
        if (digits.startsWith(cc) && digits.length >= cc.length + 7) {
            return `+${digits}`;
        }
    }

    if (dialDigits) {
        if (digits.startsWith(dialDigits) && digits.length >= dialDigits.length + 7) {
            return `+${digits}`;
        }
        const localDigits = (digits.startsWith('0') && dialDigits !== '1')
            ? digits.slice(1)
            : digits;
        const combined = `${dialDigits}${localDigits}`;
        if (combined.length >= 8 && combined.length <= 16) {
            return `+${combined}`;
        }
    }

    // Kuwait local 8-digit mobile numbers starting with 2, 5, 6, 9 (e.g. 97959567 -> +96597959567)
    if (digits.length === 8 && ['2', '5', '6', '9'].includes(digits[0])) {
        return `+965${digits}`;
    }

    // E.164 standard is 8 to 15 digits
    if (digits.length >= 8 && digits.length <= 16) {
        return `+${digits}`;
    }

    return null;
}

function maskPhoneForLog(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits.length < 4 ? '****' : `${'*'.repeat(digits.length - 4)}${digits.slice(-4)}`;
}

const DEV_SAFE_PHONE = '+201040957289';

function isDevMode() {
    return process.env.NODE_ENV !== 'production' || process.env.WHATSAPP_DEV_MODE === 'true';
}

function resolveRecipientPhone(phone, phoneCountryCode = '965') {
    const normalized = normalizePhone(phone, phoneCountryCode);
    if (isDevMode()) {
        logger.info(`[WhatsApp DEV Safe Routing] Intended recipient: ${maskPhoneForLog(normalized || phone)} -> Overriding dispatch to developer: ${maskPhoneForLog(DEV_SAFE_PHONE)}`);
        return DEV_SAFE_PHONE;
    }
    return normalized;
}

function getTemplateLanguage(templateName, userLang = 'en') {
    if (userLang === 'ar') return 'ar';
    if (templateName && templateName.startsWith('target_')) return 'en_US';
    if (templateName === 'otptargetlogin') return 'en_US';
    if (templateName === 'shipment_tracking_quick') return 'en_GB';
    if (templateName === 'shipment_confirmation_2' || templateName === 'hello_world') return 'en_US';
    return 'en';
}

const formatLegibleDate = (val) => {
    if (!val) return new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
};

function resolvePersonName(candidates, fallback = 'Customer') {
    for (const cand of candidates) {
        if (cand && typeof cand === 'string' && cand.trim().length > 0) {
            return cand.trim();
        }
    }
    return fallback;
}

/**
 * Resolve the most accurate invoice reference: Phenix ERP Bill/Receipt, Customs Invoice Number, or Tracking
 */
function resolveInvoiceDetail(shipment, displayTracking = '') {
    if (!shipment) return displayTracking || 'TRG-SHIPMENT';
    const docs = (typeof shipment.documents === 'object' && shipment.documents) ? shipment.documents : {};
    const cst = (typeof shipment.customsInvoice === 'object' && shipment.customsInvoice)
        ? shipment.customsInvoice
        : (typeof shipment.origin?.customsInvoice === 'object' ? shipment.origin.customsInvoice : {});

    // 1. Phenix ERP Official Bill ID & Receipt No
    const phenixBill = docs.phenixBillId || shipment.phenixBillId;
    const phenixReceipt = docs.phenixReceiptNo || shipment.phenixReceiptNo;
    if (phenixBill && phenixReceipt) {
        return `Bill #${phenixBill} (Receipt #${phenixReceipt})`;
    }
    if (phenixBill) {
        return `Bill #${phenixBill}`;
    }
    if (phenixReceipt) {
        return `Receipt #${phenixReceipt}`;
    }

    // 2. Customs / Commercial / Client Invoice Number provided at shipment creation
    const manualInv = docs.invoiceNumber || cst.invoiceNumber || docs.commercialInvoiceNumber || docs.customsInvoiceNumber || shipment.invoiceNumber;
    if (manualInv && String(manualInv).trim()) {
        const cleanInv = String(manualInv).trim();
        return cleanInv.toUpperCase().startsWith('INV') ? cleanInv : `INV-${cleanInv}`;
    }

    // 3. Fallback: Display Tracking / Waybill Number
    return displayTracking || shipment.trackingNumber || 'TRG-SHIPMENT';
}

/**
 * Check if a bill has already been sent via the Shipment-WhatsApp Microservice
 */
async function checkMicroserviceSent(billId, role = 'receiver') {
    if (!billId) return { sent: false };
    try {
        const settings = getSystemSettings()?.whatsapp || {};
        const serviceUrl = String(settings.serviceUrl || 'https://msg.target-kw.com').replace(/\/+$/, '');
        const res = await axios.get(`${serviceUrl}/api/send/check-sent`, {
            params: { billId, role },
            timeout: 5000
        });
        return res.data || { sent: false };
    } catch {
        return { sent: false };
    }
}

/**
 * Dispatch message via the Shipment-WhatsApp Microservice (https://msg.target-kw.com)
 */
async function sendViaShipmentWhatsappMicroservice({ serviceUrl = 'https://msg.target-kw.com', templateName, language, toPhone, variables = [], headerVariables = [], billId = null, trackingNumber = null, role = 'receiver', apiKey = null, buttonUrlParam = null }) {
    const cleanPhone = String(toPhone).replace(/\D/g, '');
    const cleanServiceUrl = String(serviceUrl || 'https://msg.target-kw.com').replace(/\/+$/, '');
    const url = `${cleanServiceUrl}/api/send`;

    const lang = language || getTemplateLanguage(templateName);
    const headers = {
        'Content-Type': 'application/json'
    };
    if (apiKey) {
        headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const effectiveBillId = billId || trackingNumber || undefined;

    const payload = {
        templateName,
        language: lang,
        headerVariables: headerVariables.map(v => v === null || v === undefined ? '' : String(v)),
        rows: [
            {
                to: cleanPhone,
                trackingNumber: trackingNumber || (headerVariables && headerVariables[0]) || billId || undefined,
                billId: effectiveBillId,
                variables: variables.map(v => v === null || v === undefined ? '' : String(v)),
                headerVariables: headerVariables.map(v => v === null || v === undefined ? '' : String(v)),
                header: (headerVariables && headerVariables.length > 0) ? String(headerVariables[0]) : undefined,
                role: role || undefined,
                buttonUrlParam: buttonUrlParam || undefined
            }
        ]
    };

    logger.info('[Shipment-WhatsApp Dispatch] Sending template', {
        templateName,
        language: lang,
        recipient: maskPhoneForLog(cleanPhone),
        rowCount: payload.rows.length
    });

    let response;
    try {
        response = await axios.post(url, payload, {
            headers,
            timeout: 18000,
            responseType: 'text'
        });
    } catch (httpErr) {
        const e = new Error(httpErr.message || 'WhatsApp microservice request failed');
        e.code = httpErr.code;
        e.status = httpErr.response?.status;
        throw e;
    }

    const rawData = response.data;
    let messageId = null;
    let status = 'sent';
    let errorMessage = null;

    if (typeof rawData === 'string') {
        const lines = rawData.split('\n');
        for (const line of lines) {
            if (line.startsWith('data:')) {
                try {
                    const parsed = JSON.parse(line.slice(5).trim());
                    if (parsed.messageId) messageId = parsed.messageId;
                    if (parsed.status === 'skipped') {
                        status = 'skipped';
                        errorMessage = parsed.message || parsed.error || 'Already sent previously';
                    }
                    if (parsed.status === 'failed') {
                        status = 'failed';
                        errorMessage = parsed.error || 'Microservice reported delivery failure';
                    }
                    if (parsed.status === 'sent') {
                        status = 'sent';
                    }
                } catch (_) {}
            }
        }
    } else if (typeof rawData === 'object' && rawData !== null) {
        messageId = rawData.messageId || rawData.id || null;
        if (rawData.status === 'skipped') {
            status = 'skipped';
            errorMessage = rawData.message || 'Already sent previously';
        } else if (rawData.status === 'failed' || rawData.error) {
            status = 'failed';
            errorMessage = rawData.error || rawData.message || 'Microservice reported delivery failure';
        }
    }

    if (status === 'skipped') {
        return {
            status: 'SKIPPED',
            alreadySent: true,
            message: errorMessage,
            messageId: messageId || `wamid.SKIPPED_${Date.now()}`,
            rawResponse: rawData,
            payload
        };
    }

    if (status === 'failed' && errorMessage) {
        const e = new Error(`WhatsApp microservice dispatch failed: ${errorMessage}`);
        e.payload = payload;
        e.rawResponse = rawData;
        throw e;
    }

    return {
        status: 'SENT',
        messageId: messageId || `wamid.SW_${Date.now()}`,
        rawResponse: rawData,
        payload
    };
}

/**
 * Resolve Evolution API credentials via config with settings fallback.
 */
function resolveEvolutionConfig(settings = {}) {
    const evoConfig = config.whatsapp?.evolution || config.evolution || {};
    const configUrl = config.whatsapp?.evolutionUrl ?? config.whatsappEvolutionUrl ?? evoConfig.url ?? evoConfig.baseUrl;
    const configInstance = config.whatsapp?.evolutionInstance ?? config.whatsappEvolutionInstance ?? evoConfig.instance ?? evoConfig.instanceName;
    const configApiKey = config.whatsapp?.evolutionApiKey ?? config.whatsappEvolutionApiKey ?? evoConfig.apiKey;

    const envUrl = configUrl !== undefined ? configUrl : process.env.WHATSAPP_EVOLUTION_URL;
    const envInstance = configInstance !== undefined ? configInstance : process.env.WHATSAPP_EVOLUTION_INSTANCE;
    const envApiKey = configApiKey !== undefined ? configApiKey : process.env.WHATSAPP_EVOLUTION_API_KEY;

    const baseUrl = String(
        settings.evolutionUrl
        || envUrl
        || (settings.provider === 'EVOLUTION' ? settings.serviceUrl : '')
        || 'https://evo.mawthook.io'
    ).replace(/\/+$/, '');
    const instanceName = String(
        settings.evolutionInstance
        || envInstance
        || (settings.provider === 'EVOLUTION' ? settings.phoneId : '')
        || ''
    ).trim();
    const apiKey = String(
        settings.evolutionApiKey
        || envApiKey
        || (settings.provider === 'EVOLUTION' ? settings.apiKey : '')
        || ''
    ).trim();
    return { baseUrl, instanceName, apiKey };
}

/**
 * Send a WhatsApp text message via Evolution API v2 (`POST /message/sendText/{instance}`).
 */
async function sendViaEvolutionApi({ settings = {}, toPhone, text }) {
    const { baseUrl, instanceName, apiKey } = resolveEvolutionConfig(settings);
    if (!instanceName || !apiKey) {
        throw new Error('Evolution API credentials missing (set WHATSAPP_EVOLUTION_INSTANCE and WHATSAPP_EVOLUTION_API_KEY in .env)');
    }

    const cleanDigits = String(toPhone || '').replace(/\D/g, '');
    const url = `${baseUrl}/message/sendText/${encodeURIComponent(instanceName)}`;
    const payload = {
        number: cleanDigits,
        text: String(text || '')
    };

    const res = await axios.post(url, payload, {
        headers: {
            apikey: apiKey,
            'Content-Type': 'application/json'
        },
        timeout: 15000
    });

    const wamid = res.data?.key?.id || res.data?.messageId || res.data?.id || `evo_${Date.now()}`;
    return {
        status: 'SENT',
        messageId: wamid,
        rawResponse: res.data,
        payload
    };
}

function buildEvolutionShipmentText({ context = {}, shipment = {}, customMessage = null, resolvedReceiverName, resolvedReceiverPhone }) {
    if (typeof customMessage === 'string' && customMessage.trim()) return customMessage;
    const tracking = shipment.dhlTrackingNumber || context.trackingNumber || shipment.trackingNumber || '-';
    const invoice = context.invoiceNumber || shipment.invoiceNumber || shipment.trackingNumber || '-';
    const dateDisplay = context.shipmentDateDisplay || formatLegibleDate(shipment.createdAt || context.updatedAt || new Date());
    const receiverName = resolvedReceiverName || shipment.destination?.contactPerson || shipment.destination?.name || '[receiver name]';
    const receiverPhone = resolvedReceiverPhone || shipment.destination?.phone || '[receiver telephone]';
    const trackingUrl = context.publicTrackingLink || `https://target-kw.com/track/${context.trackingNumber || shipment.trackingNumber}`;
    return (
        `📦 *Shipment: ${tracking}*\n` +
        `Thank you for choosing Target Logistics.\n\n` +
        `Invoice: ${invoice}\n` +
        `Date: ${dateDisplay}\n` +
        `Receiver Name: ${receiverName}\n` +
        `Receiver Tel: ${receiverPhone}\n\n` +
        `Track Order: ${trackingUrl}\n\n` +
        `Target Logistics\nwww.target-kw.com`
    );
}

function buildMicroserviceVariables({
    chosenTemplate,
    context,
    shipment,
    displayTracking,
    resolvedReceiverName,
    resolvedReceiverPhone,
    effectiveRecipientName,
    customMessage,
    estDeliveryFormatted,
    dateFormatted,
    fullUpdatedText,
    trackingUrl
}) {
    let variables = [];
    let headerVariables = [displayTracking];

    if (chosenTemplate === 'new_shipment_created' || chosenTemplate === 'target_shipment_created') {
        variables = [
            context.route || 'Kuwait City, KW → Destination',
            estDeliveryFormatted,
            context.currentStatus || 'Shipment In Transit',
            fullUpdatedText,
            trackingUrl
        ];
    } else if (chosenTemplate === 'shipment_confirmation_2') {
        const receiptNo = resolveInvoiceDetail(shipment, displayTracking);
        variables = [
            receiptNo,
            dateFormatted,
            resolvedReceiverName,
            resolvedReceiverPhone,
            trackingUrl
        ];
        headerVariables = [displayTracking];
    } else if (chosenTemplate === 'shipment_tracking_quick') {
        const receiptNo = resolveInvoiceDetail(shipment, displayTracking);
        variables = [
            displayTracking,
            dateFormatted,
            receiptNo,
            resolvedReceiverName,
            resolvedReceiverPhone,
            trackingUrl
        ];
        headerVariables = [displayTracking];
    } else if (chosenTemplate === 'target_shipment_out_for_delivery') {
        const destCity = shipment.destination?.city || context.destination?.city || 'Kuwait City';
        const destArea = shipment.destination?.area || context.destination?.area || '';
        const cityArea = destArea ? `${destCity}, ${destArea}` : destCity;
        const courier = shipment.assignedDriver?.name || shipment.carrierCode || 'Target Express Fleet #12';
        const deliveryWindow = estDeliveryFormatted || 'Today between 2:00 PM - 5:00 PM';

        variables = [
            resolvedReceiverName,
            displayTracking,
            cityArea,
            courier,
            deliveryWindow
        ];
        headerVariables = [displayTracking];
    } else if (chosenTemplate === 'target_shipment_delivered') {
        const deliveryTime = shipment.deliveredAt ? `${formatLegibleDate(shipment.deliveredAt)} AST` : `${dateFormatted} AST`;
        const signee = shipment.podRecipientName || 'Consignee Direct Signature';

        variables = [
            effectiveRecipientName,
            displayTracking,
            deliveryTime,
            signee,
            trackingUrl
        ];
        headerVariables = [displayTracking];
    } else if (chosenTemplate === 'target_customs_exception_hold') {
        const holdReason = customMessage?.reason || shipment.failureReason || 'Customs inspection hold at Kuwait Airport Cargo Terminal';
        const reqAction = customMessage?.action || 'Please provide Civil ID copy and commercial invoice';

        variables = [
            displayTracking,
            resolvedReceiverName,
            holdReason,
            reqAction,
            trackingUrl
        ];
        headerVariables = [displayTracking];
    } else if (chosenTemplate === 'payment_request_v1') {
        const payAmt = customMessage?.amount || context.amountDue || `${Number(shipment.remainingBalance || shipment.price || 0).toFixed(3)} ${shipment.currency || 'KWD'}`;
        const payUrl = customMessage?.paymentLink || context.publicPaymentLink || `https://target-kw.com/pay/${displayTracking}`;
        variables = [
            effectiveRecipientName,
            payAmt,
            payUrl,
            dateFormatted
        ];
        headerVariables = [displayTracking];
    } else if (chosenTemplate === 'location_request_v1') {
        const locUrl = customMessage?.locationUrl || `${trackingUrl}/location`;
        variables = [
            effectiveRecipientName,
            displayTracking,
            locUrl
        ];
        headerVariables = [displayTracking];
    } else if (chosenTemplate === 'return_portal_v1') {
        const retUrl = customMessage?.returnUrl || `https://target-kw.com/returns/${displayTracking}`;
        variables = [
            effectiveRecipientName,
            displayTracking,
            retUrl
        ];
        headerVariables = [displayTracking];
    } else if (chosenTemplate === 'customer_inquiry_start') {
        variables = [
            effectiveRecipientName,
            displayTracking,
            trackingUrl
        ];
        headerVariables = [displayTracking];
    } else {
        variables = [
            context.route || 'Kuwait City, KW → Destination',
            estDeliveryFormatted,
            context.currentStatus || 'Shipment In Transit',
            fullUpdatedText,
            trackingUrl
        ];
    }

    return { variables, headerVariables };
}

function buildMetaMessagePayload(toPhone, eventType, context, templateNameOverride = null) {
    const cleanPhone = String(toPhone).replace(/\D/g, '');
    
    const targetTemplateName = templateNameOverride || (
        eventType === 'payment_link_ready' ? 'payment_request_v1' :
        eventType === 'location_request' ? 'location_request_v1' :
        eventType === 'return_portal' ? 'return_portal_v1' :
        eventType === 'customer_engagement' ? 'customer_inquiry_start' :
        eventType === 'out_for_delivery' ? 'target_shipment_out_for_delivery' :
        eventType === 'delivered' ? 'target_shipment_delivered' :
        eventType === 'on_hold_customs_issue' ? 'target_customs_exception_hold' :
        eventType === 'shipment_created' || eventType === 'new_shipment_created' ? 'shipment_confirmation_2' :
        eventType === 'pickup_scheduled' ? 'pickup_alert_v1' :
        'new_shipment_created'
    );

    const estDeliveryFormatted = formatLegibleDate(context.estimatedDeliveryDate);
    const dateFormatted = targetTemplateName === 'shipment_confirmation_2'
        ? (context.shipmentDateDisplay || formatLegibleDate(context.shipment?.createdAt || context.updatedAt || new Date()))
        : (context.updatedAt ? formatLegibleDate(context.updatedAt) : formatLegibleDate(new Date()));
    const timeFormatted = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    const fullUpdatedText = `${dateFormatted} at ${timeFormatted}`;
    const trackingUrl = context.publicTrackingLink || `https://target-kw.com/track/${context.trackingNumber}`;
    const displayTracking = context.trackingNumber || 'TRG-SHIPMENT';

    let components = [];

    if (targetTemplateName === 'target_shipment_out_for_delivery') {
        const destCity = context.shipment?.destination?.city || context.destination?.city || 'Kuwait City';
        const destArea = context.shipment?.destination?.area || context.destination?.area || '';
        const cityArea = destArea ? `${destCity}, ${destArea}` : destCity;
        const courier = context.shipment?.assignedDriver?.name || context.courier || 'Target Express Fleet #12';
        const deliveryWindow = context.deliveryWindow || estDeliveryFormatted || 'Today between 2:00 PM - 5:00 PM';
        const token = context.locationToken || context.shipment?.locationToken || context.buttonUrlParam || '';

        components = [
            {
                type: 'header',
                parameters: [{ type: 'text', text: displayTracking }]
            },
            {
                type: 'body',
                parameters: [
                    { type: 'text', text: context.recipientName || 'Valued Customer' },
                    { type: 'text', text: displayTracking },
                    { type: 'text', text: cityArea },
                    { type: 'text', text: courier },
                    { type: 'text', text: deliveryWindow }
                ]
            }
        ];

        if (token) {
            components.push({
                type: 'button',
                sub_type: 'url',
                index: '0',
                parameters: [{ type: 'text', text: token }]
            });
        }
    } else if (targetTemplateName === 'target_shipment_delivered') {
        const deliveryTime = context.deliveryTimestamp || (context.shipment?.deliveredAt ? `${formatLegibleDate(context.shipment.deliveredAt)} AST` : `${dateFormatted} AST`);
        const signee = context.podRecipientName || context.signee || context.shipment?.podRecipientName || 'Consignee Direct Signature';

        components = [
            {
                type: 'header',
                parameters: [{ type: 'text', text: displayTracking }]
            },
            {
                type: 'body',
                parameters: [
                    { type: 'text', text: context.recipientName || 'Valued Customer' },
                    { type: 'text', text: displayTracking },
                    { type: 'text', text: deliveryTime },
                    { type: 'text', text: signee },
                    { type: 'text', text: trackingUrl }
                ]
            }
        ];
    } else if (targetTemplateName === 'target_customs_exception_hold') {
        const reason = context.customsReason || context.reason || context.shipment?.failureReason || 'Customs inspection hold at Kuwait Airport Cargo Terminal';
        const action = context.customsAction || context.action || 'Please provide Civil ID copy and commercial invoice';

        components = [
            {
                type: 'header',
                parameters: [{ type: 'text', text: displayTracking }]
            },
            {
                type: 'body',
                parameters: [
                    { type: 'text', text: displayTracking },
                    { type: 'text', text: context.recipientName || 'Valued Customer' },
                    { type: 'text', text: reason },
                    { type: 'text', text: action }
                ]
            }
        ];
    } else if (targetTemplateName === 'payment_request_v1') {
        const paymentLink = context.publicPaymentLink || context.paymentUrl || `https://target-kw.com/pay/${displayTracking}`;
        components = [
            {
                type: 'header',
                parameters: [{ type: 'text', text: displayTracking }]
            },
            {
                type: 'body',
                parameters: [
                    { type: 'text', text: context.recipientName || 'Valued Customer' },
                    { type: 'text', text: displayTracking },
                    { type: 'text', text: context.amountDue || '0.000 KWD' },
                    { type: 'text', text: dateFormatted }
                ]
            },
            {
                type: 'button',
                sub_type: 'url',
                index: '0',
                parameters: [{ type: 'text', text: paymentLink }]
            }
        ];
    } else if (targetTemplateName === 'location_request_v1') {
        components = [
            {
                type: 'header',
                parameters: [{ type: 'text', text: displayTracking }]
            },
            {
                type: 'body',
                parameters: [
                    { type: 'text', text: context.recipientName || 'Valued Consignee' },
                    { type: 'text', text: displayTracking },
                    { type: 'text', text: `${trackingUrl}/location` }
                ]
            }
        ];
    } else if (targetTemplateName === 'return_portal_v1') {
        components = [
            {
                type: 'header',
                parameters: [{ type: 'text', text: displayTracking }]
            },
            {
                type: 'body',
                parameters: [
                    { type: 'text', text: context.recipientName || 'Valued Customer' },
                    { type: 'text', text: displayTracking },
                    { type: 'text', text: `https://target-kw.com/returns/${displayTracking}` }
                ]
            }
        ];
    } else if (targetTemplateName === 'customer_inquiry_start') {
        components = [
            {
                type: 'header',
                parameters: [{ type: 'text', text: displayTracking }]
            },
            {
                type: 'body',
                parameters: [
                    { type: 'text', text: context.recipientName || 'Valued Customer' },
                    { type: 'text', text: displayTracking },
                    { type: 'text', text: trackingUrl }
                ]
            }
        ];
    } else if (targetTemplateName === 'shipment_confirmation_2') {
        const receiptNo = resolveInvoiceDetail(context.shipment || context, displayTracking);
        const resolvedRecv = context.receiverName || '[receiver name]';
        components = [
            {
                type: 'header',
                parameters: [{ type: 'text', text: displayTracking }]
            },
            {
                type: 'body',
                parameters: [
                    { type: 'text', text: receiptNo },
                    { type: 'text', text: dateFormatted },
                    { type: 'text', text: resolvedRecv },
                    { type: 'text', text: context.receiverPhone ? String(context.receiverPhone).replace(/\D/g, '') : '[receiver telephone]' },
                    { type: 'text', text: trackingUrl }
                ]
            }
        ];
    } else {
        components = [
            {
                type: 'header',
                parameters: [
                    { type: 'text', text: displayTracking }
                ]
            },
            {
                type: 'body',
                parameters: [
                    { type: 'text', text: context.route || 'Kuwait City, KW → Destination' },
                    { type: 'text', text: estDeliveryFormatted },
                    { type: 'text', text: context.currentStatus || 'Shipment Created' },
                    { type: 'text', text: fullUpdatedText },
                    { type: 'text', text: trackingUrl }
                ]
            }
        ];
    }

    return {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: cleanPhone,
        type: 'template',
        template: {
            name: targetTemplateName,
            language: { code: getTemplateLanguage(targetTemplateName) },
            components
        }
    };
}

class WhatsAppIntegrationService {
    /**
     * Send automatic or manual shipment event notification via WhatsApp
     */
    async sendNotification({
        shipment,
        recipientRole,
        recipientPhone,
        recipientCountryCode,
        recipientName,
        eventType,
        templateName,
        customMessage,
        force = false,
        existingLogId = null,
        bypassAgeGuard = false,
        provider: optionsProvider = null,
        isFallbackAttempt = false,
        fallbackReason: incomingFallbackReason = null,
        category = null,
        messageCategory = null,
        messageAction = null,
        language = null,
        isConfirmedResend = false,
        operatorReason = null,
        reason = null,
        confirmed = false,
        quietHoursExceptionRequested = false,
        hasQuietHoursBypassPermission = false,
        actorId = null,
        actorName = null,
        trigger = null,
        fallbackApprovalId = null,
        preEvaluatedPolicy = null
    }) {
        const role = recipientRole || 'customer';
        const rawRuleEvent = eventType || 'manual_trigger';
        const EVENT_ALIASES = {
            shipment_booked: 'shipment_created',
            booked: 'shipment_created',
            shipment_verified: 'verified_and_dispatched',
            return_requested: 'rto_in_transit',
            exception: 'delivery_attempt'
        };
        const ruleEvent = EVENT_ALIASES[String(rawRuleEvent).toLowerCase()] || rawRuleEvent;

        const customObj = (customMessage && typeof customMessage === 'object') ? customMessage : {};
        const policyDecision = preEvaluatedPolicy || await whatsappPolicyEngine.evaluatePolicy({
            shipment,
            shipmentId: shipment?.id || null,
            trackingNumber: shipment?.trackingNumber || null,
            organizationId: shipment?.organizationId || null,
            eventType: ruleEvent,
            recipientRole: role,
            recipientPhone: recipientPhone || null,
            recipientCountryCode: recipientCountryCode || '965',
            recipientName: recipientName || null,
            templateName: templateName || null,
            language: language || null,
            category: category || messageCategory || null,
            messageAction: messageAction || null,
            isConfirmedResend: Boolean(isConfirmedResend),
            operatorReason: operatorReason || reason || null,
            confirmed: confirmed === true,
            quietHoursExceptionRequested: quietHoursExceptionRequested === true,
            hasQuietHoursBypassPermission: hasQuietHoursBypassPermission === true,
            existingLogId: existingLogId || null,
            actorId: actorId || null,
            actorName: actorName || null,
            trigger: trigger || (existingLogId ? 'QUEUED_DRAIN' : 'AUTOMATIC'),
            provider: optionsProvider || null,
            paymentLink: customObj.paymentLink || null,
            locationUrl: customObj.locationUrl || null,
            amount: customObj.amount ?? null,
            customMessage: customMessage || null,
            force: Boolean(force)
        });

        if (!policyDecision.allowed) {
            const isDeferred = policyDecision.outcome === 'DEFER_QUIET_HOURS' || policyDecision.outcome === 'DEFER_LOOKUP_ERROR';
            return {
                allowed: false,
                status: isDeferred ? 'QUEUED' : 'SKIPPED',
                reason: policyDecision.reasonCode,
                reasonCode: policyDecision.reasonCode,
                policyDecision,
                logId: policyDecision.logId || null,
                decisionId: policyDecision.decisionId || null,
                alreadySent: policyDecision.outcome === 'BLOCK_DUPLICATE',
                queuedDueAt: policyDecision.queuedDueAt || null,
                message: policyDecision.reason
            };
        }

        const dbConfig = await whatsAppConfigService.getConfig({ internal: true }).catch(() => null);
        const sysSettings = getSystemSettings()?.whatsapp || {};
        const settings = {
            ...sysSettings,
            ...(dbConfig || {}),
            enabled: dbConfig?.enabled !== undefined ? dbConfig.enabled : (sysSettings.enabled ?? true)
        };
        const rawTargetPhone = policyDecision.deliveryRecipient?.phone || recipientPhone;
        const phone = resolveRecipientPhone(rawTargetPhone, recipientCountryCode || '965');

        if (!phone) {
            throw new Error('Recipient phone number is required and must be valid');
        }

        const normalizedRole = policyDecision.normalizedRole || whatsAppConfigService.normalizeRecipientRole(role) || role;
        const roleAliases = normalizedRole === 'sender'
            ? ['sender', 'shipper', 'merchant']
            : (normalizedRole === 'receiver' ? ['receiver', 'consignee', 'customer'] : [normalizedRole]);

        const rawProvider = optionsProvider || policyDecision.intendedProvider || settings.provider || 'CHATWOOT';
        const provider = String(rawProvider).toUpperCase();

        let chosenTemplate = templateName || policyDecision.templateName;
        if (!chosenTemplate) {
            const shipmentLifecycleEvents = new Set([
                'shipment_created',
                'pickup_scheduled',
                'received_at_hub',
                'verified_and_dispatched',
                'on_hold_customs_issue',
                'documents_needed',
                'delivery_attempt',
                'out_for_delivery',
                'delivered',
                'rto_in_transit',
                'returned',
                'shipment_created_backfill'
            ]);
            if (normalizedRole === 'sender' && shipmentLifecycleEvents.has(eventType)) {
                chosenTemplate = 'shipment_confirmation_2';
            } else if (eventType === 'out_for_delivery') {
                chosenTemplate = 'target_shipment_out_for_delivery';
            } else if (eventType === 'delivered') {
                chosenTemplate = 'target_shipment_delivered';
            } else if (eventType === 'on_hold_customs_issue') {
                chosenTemplate = 'target_customs_exception_hold';
            } else if (eventType === 'payment_link_ready') {
                chosenTemplate = 'payment_request_v1';
            } else {
                chosenTemplate = 'shipment_confirmation_2';
            }
        }

        // Token generation for out_for_delivery if missing or expired
        let buttonUrlParam = null;
        if (shipment && (chosenTemplate === 'target_shipment_out_for_delivery' || eventType === 'out_for_delivery')) {
            const isExpired = !shipment.locationTokenExpiresAt || new Date(shipment.locationTokenExpiresAt).getTime() < Date.now();
            if (!shipment.locationToken || isExpired) {
                const token = `loc_${crypto.randomBytes(32).toString('hex')}`;
                const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
                try {
                    if (shipment.id) {
                        await prisma.shipment.update({
                            where: { id: shipment.id },
                            data: {
                                locationToken: token,
                                locationTokenExpiresAt: expiresAt
                            }
                        });
                    }
                } catch (tokErr) {
                    logger.warn(`[WhatsApp] Failed to save locationToken on shipment: ${tokErr.message}`);
                }
                shipment.locationToken = token;
                shipment.locationTokenExpiresAt = expiresAt;
            }
            buttonUrlParam = `#${shipment.locationToken}`;
        }

        // Age guard for historical delivered shipments (without bypassing policy)
        if (!bypassAgeGuard && shipment && normalizeStatus(shipment?.status) === 'delivered' && !isConfirmedResend) {
            const shipmentDateRaw = shipment?.documents?.rawDate || shipment?.createdAt;
            if (shipmentDateRaw) {
                let sDate = new Date(shipmentDateRaw);
                if (typeof shipmentDateRaw === 'string' && /^\d{1,2}\/\d{1,2}\/\d{4}/.test(shipmentDateRaw)) {
                    const m = shipmentDateRaw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
                    if (m) sDate = new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1])));
                }
                if (!Number.isNaN(sDate.getTime())) {
                    const ageHours = (Date.now() - sDate.getTime()) / (1000 * 60 * 60);
                    if (ageHours > 36) {
                        logger.info(`[WhatsApp Age Guard] Skipped outbound notification for historical shipment ${shipment.trackingNumber} (Age: ${Math.round(ageHours)}h > 36h ceiling)`);
                        if (existingLogId) {
                            await prisma.shipmentNotificationLog.update({
                                where: { id: existingLogId },
                                data: {
                                    status: 'SKIPPED',
                                    errorMessage: 'HISTORICAL_SHIPMENT_DELIVERED',
                                    sentAt: null
                                }
                            });
                        }
                        return {
                            status: 'SKIPPED',
                            reason: 'HISTORICAL_SHIPMENT',
                            message: `Outbound notification skipped because shipment was created >36 hours ago (${formatLegibleDate(sDate)}).`
                        };
                    }
                }
            }
        }

        // Local DB dedup scoped by notificationKey / (shipmentId, eventType, normalizedRole) — NEVER blocks distinct milestone events
        if (!isConfirmedResend && !isFallbackAttempt && shipment) {
            const dupCheck = policyDecision.notificationKey
                ? await whatsappDispatch.hasDuplicateAcceptedSend({
                    notificationKey: policyDecision.notificationKey,
                    dedupeKey: policyDecision.dedupeKey || null,
                    excludeLogId: existingLogId || null
                })
                : { duplicate: false };

            if (dupCheck.duplicate && dupCheck.existingLog) {
                return {
                    status: 'SKIPPED',
                    logId: dupCheck.existingLog.id,
                    alreadySent: true,
                    sentAt: dupCheck.existingLog.sentAt,
                    message: `Notification was already sent for ${shipment.trackingNumber} (${ruleEvent} -> ${normalizedRole}).`
                };
            }

            if (!policyDecision.notificationKey && typeof prisma?.shipmentNotificationLog?.findFirst === 'function') {
                const existingLog = await prisma.shipmentNotificationLog.findFirst({
                    where: {
                        shipmentId: shipment.id,
                        eventType: ruleEvent,
                        recipientRole: { in: roleAliases },
                        status: { in: ['SENT', 'DELIVERED', 'READ', 'SUBMITTED', 'ACCEPTED', 'submitted', 'sent', 'accepted', 'delivered', 'read'] },
                        ...(existingLogId ? { id: { not: existingLogId } } : {})
                    },
                    orderBy: { sentAt: 'desc' }
                });
                if (existingLog) {
                    return {
                        status: 'SKIPPED',
                        logId: existingLog.id,
                        alreadySent: true,
                        sentAt: existingLog.sentAt,
                        message: `Notification was already sent for ${shipment.trackingNumber} (${ruleEvent} -> ${normalizedRole}).`
                    };
                }
            }
        }

        const parties = whatsappPolicyEngine.resolveShipmentParties(shipment);
        const resolvedSenderName = parties.shipper.name || (normalizedRole === 'sender' ? (recipientName || 'Shipper') : 'Shipper');
        const resolvedSenderPhone = parties.shipper.phone || (normalizedRole === 'sender' ? phone : '');

        const explicitReceiverName = parties.receiver.name || '[receiver name]';
        const explicitReceiverPhone = parties.receiver.phone ? parties.receiver.phone.replace(/\D/g, '') : null;
        const resolvedReceiverName = chosenTemplate === 'shipment_confirmation_2'
            ? explicitReceiverName
            : (parties.receiver.name || (normalizedRole === 'receiver' ? (recipientName || 'Valued Customer') : 'Valued Customer'));
        const resolvedReceiverPhone = chosenTemplate === 'shipment_confirmation_2'
            ? (explicitReceiverPhone || '[receiver telephone]')
            : (parties.receiver.phone || (normalizedRole === 'receiver' ? phone : ''));
        const context = shipment ? chatwootService.buildShipmentNotificationContext(shipment) : {};
        context.receiverName = resolvedReceiverName;
        context.receiverPhone = resolvedReceiverPhone;

        const effectiveRecipientName = (normalizedRole === 'sender') ? resolvedSenderName : resolvedReceiverName;
        const maskedPhone = redactMaskPhone(phone);
        const intendedSenderObj = {
            senderId: policyDecision.intendedSender?.senderId || null,
            senderPhone: policyDecision.intendedSender?.senderPhoneMasked || null,
            inboxId: policyDecision.intendedSender?.inboxId || null
        };

        // Initial DB log creation or update existing log — NEVER set sentAt on QUEUED/PENDING
        let log;
        const baseLogData = {
            recipientName: effectiveRecipientName,
            recipientPhone: maskedPhone,
            provider: rawProvider,
            templateName: chosenTemplate,
            messageCategory: policyDecision.messageCategory || 'SHIPMENT_LIFECYCLE',
            notificationKey: policyDecision.notificationKey || null,
            dedupeKey: policyDecision.dedupeKey || null,
            configVersion: policyDecision.configVersion || null,
            ruleVersion: policyDecision.ruleVersion || null,
            intendedProvider: provider,
            intendedSenderId: intendedSenderObj.senderId,
            intendedSenderPhone: intendedSenderObj.senderPhone,
            intendedInboxId: intendedSenderObj.inboxId,
            operatorReason: operatorReason || reason || null,
            initiatedById: actorId || null,
            initiatedByName: actorName || null,
            status: 'QUEUED',
            errorMessage: null,
            sentAt: null
        };

        if (existingLogId) {
            log = await prisma.shipmentNotificationLog.update({
                where: { id: existingLogId },
                data: baseLogData
            });
        } else {
            log = await prisma.shipmentNotificationLog.create({
                data: {
                    shipmentId: shipment?.id || null,
                    trackingNumber: shipment?.trackingNumber || null,
                    eventType: ruleEvent,
                    recipientRole: normalizedRole,
                    ...baseLogData
                }
            });
        }

        if (settings.enabled === false) {
            await prisma.shipmentNotificationLog.update({
                where: { id: log.id },
                data: {
                    status: 'SKIPPED',
                    errorMessage: 'WhatsApp service is disabled in system settings',
                    sentAt: null
                }
            });
            return { status: 'SKIPPED', logId: log.id, message: 'WhatsApp disabled in settings' };
        }

        const SUPPORTED_FALLBACK_PROVIDERS = new Set(['EVOLUTION', 'SHIPMENT_WHATSAPP', 'META', 'CHATWOOT']);
        const rawFallbackProvider = settings.fallbackProvider
            ? String(settings.fallbackProvider).trim().toUpperCase()
            : '';
        const normalizedFallbackProvider = rawFallbackProvider === 'TARGET_MSG'
            ? 'SHIPMENT_WHATSAPP'
            : rawFallbackProvider;
        const canFallbackTo = (
            !isFallbackAttempt
            && normalizedFallbackProvider
            && normalizedFallbackProvider !== 'NONE'
            && SUPPORTED_FALLBACK_PROVIDERS.has(normalizedFallbackProvider)
            && normalizedFallbackProvider !== provider
            && !(provider === 'TARGET_MSG' && normalizedFallbackProvider === 'SHIPMENT_WHATSAPP')
            && chosenTemplate !== 'shipment_confirmation_2'
        ) ? normalizedFallbackProvider : null;

        // NEVER perform silent automatic provider failover. Create a PENDING operator approval task instead.
        const requestFallbackApproval = async (primaryError, attempt = null) => {
            if (!canFallbackTo) return null;
            const cleanReason = sanitizeErrorMessage(
                `${provider} dispatch failed (${primaryError?.response?.status || primaryError?.code || primaryError?.message || 'unknown error'})`
            );
            try {
                return await whatsappFallbackApproval.createPendingFallback({
                    notificationLogId: log.id,
                    previousAttemptId: attempt?.id || null,
                    previousAttemptEvidence: redactOtpPayload({
                        provider,
                        httpStatus: primaryError?.response?.status || primaryError?.status || null,
                        errorCode: primaryError?.code || null,
                        error: sanitizeErrorMessage(primaryError),
                        response: primaryError?.response?.data || primaryError?.rawResponse || null
                    }),
                    requestedProvider: canFallbackTo,
                    requestReason: cleanReason,
                    requestedById: actorId || null,
                    requestedByName: actorName || null
                });
            } catch (fbErr) {
                logger.warn(`[WhatsApp Fallback Approval] Failed to create pending fallback task: ${sanitizeErrorMessage(fbErr)}`);
                return null;
            }
        };

        // Evolution's /sendText API cannot carry the approved Meta template payload.
        if (provider === 'EVOLUTION' && chosenTemplate === 'shipment_confirmation_2') {
            const templateError = new Error('Evolution text dispatch cannot send the required approved template shipment_confirmation_2');
            await prisma.shipmentNotificationLog.update({
                where: { id: log.id },
                data: {
                    status: 'FAILED',
                    errorMessage: templateError.message,
                    responseJson: { reason: 'TEMPLATE_UNSUPPORTED_BY_PROVIDER', provider },
                    sentAt: null
                }
            });
            await requestFallbackApproval(templateError, null);
            throw templateError;
        }

        // 1. Explicit Shipment-WhatsApp Microservice Dispatch (msg.target-kw.com)
        if (provider === 'SHIPMENT_WHATSAPP' || provider === 'TARGET_MSG') {
            const serviceUrl = settings.serviceUrl || 'https://msg.target-kw.com';
            const estDeliveryFormatted = formatLegibleDate(context.estimatedDeliveryDate);
            const dateFormatted = chosenTemplate === 'shipment_confirmation_2'
                ? (context.shipmentDateDisplay || formatLegibleDate(shipment.createdAt || context.updatedAt || new Date()))
                : (context.updatedAt ? formatLegibleDate(context.updatedAt) : formatLegibleDate(new Date()));
            const timeFormatted = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
            const fullUpdatedText = `${dateFormatted} at ${timeFormatted}`;
            const trackingUrl = context.publicTrackingLink || `https://target-kw.com/track/${context.trackingNumber}`;
            const displayTracking = shipment.dhlTrackingNumber || context.trackingNumber || shipment.trackingNumber;

            const { variables, headerVariables } = buildMicroserviceVariables({
                chosenTemplate,
                context,
                shipment,
                displayTracking,
                resolvedReceiverName,
                resolvedReceiverPhone,
                effectiveRecipientName,
                customMessage,
                estDeliveryFormatted,
                dateFormatted,
                fullUpdatedText,
                trackingUrl
            });

            const attempt = await whatsappDispatch.beginDispatchAttempt({
                notificationLogId: log.id,
                provider: 'SHIPMENT_WHATSAPP',
                intendedSender: intendedSenderObj,
                templateName: chosenTemplate,
                language: getTemplateLanguage(chosenTemplate),
                recipientPhone: phone,
                fallbackApprovalId,
                requestJson: { templateName: chosenTemplate, variables, headerVariables }
            }).catch(() => null);

            try {
                const billId = shipment.documents?.phenixBillId || null;
                let result;
                try {
                    result = await sendViaShipmentWhatsappMicroservice({
                        serviceUrl,
                        templateName: chosenTemplate,
                        language: getTemplateLanguage(chosenTemplate),
                        toPhone: phone,
                        variables,
                        headerVariables,
                        billId,
                        trackingNumber: shipment.trackingNumber,
                        role: recipientRole || 'receiver',
                        apiKey: settings.apiKey || null,
                        buttonUrlParam
                    });
                } catch (primaryMicroErr) {
                    if (/132001|Template name does not exist/i.test(primaryMicroErr.message) && chosenTemplate !== 'shipment_confirmation_2') {
                        const fallbackMicroTemplate = 'shipment_confirmation_2';
                        logger.warn(`[Shipment-WhatsApp] Template ${chosenTemplate} not found in WABA (#132001); retrying with ${fallbackMicroTemplate} [en_US]`);
                        const fbVars = buildMicroserviceVariables({
                            chosenTemplate: fallbackMicroTemplate,
                            context,
                            shipment,
                            displayTracking,
                            resolvedReceiverName,
                            resolvedReceiverPhone,
                            effectiveRecipientName,
                            customMessage,
                            estDeliveryFormatted,
                            dateFormatted,
                            fullUpdatedText,
                            trackingUrl
                        });
                        chosenTemplate = fallbackMicroTemplate;
                        result = await sendViaShipmentWhatsappMicroservice({
                            serviceUrl,
                            templateName: fallbackMicroTemplate,
                            language: 'en_US',
                            toPhone: phone,
                            variables: fbVars.variables,
                            headerVariables: fbVars.headerVariables,
                            billId,
                            trackingNumber: shipment.trackingNumber,
                            role: recipientRole || 'receiver',
                            apiKey: settings.apiKey || null,
                            buttonUrlParam
                        });
                    } else {
                        throw primaryMicroErr;
                    }
                }

                const wasSkipped = result.status === 'SKIPPED';
                const enrichedPayload = redactOtpPayload({
                    ...result.payload,
                    auditMetadata: {
                        recipientParty: normalizedRole === 'sender' ? 'SENDER (Shipper)' : 'RECEIVER (Consignee)',
                        recipientToPhone: maskedPhone,
                        sender: { name: resolvedSenderName, phone: redactMaskPhone(resolvedSenderPhone) },
                        consignee: { name: resolvedReceiverName, phone: redactMaskPhone(resolvedReceiverPhone), destination: shipment.destination?.city || shipment.destination?.countryCode || 'Destination' },
                        carrierCode: shipment.carrierCode,
                        carrierAwb: displayTracking,
                        trackingUrl
                    }
                });

                await whatsappDispatch.completeDispatchAttempt({
                    attemptId: attempt?.id || null,
                    notificationLogId: log.id,
                    status: wasSkipped ? 'SKIPPED' : 'ACCEPTED',
                    providerMessageId: wasSkipped ? null : (result.messageId ? String(result.messageId) : null),
                    responseJson: result.rawResponse,
                    errorMessage: wasSkipped ? result.message : null
                });

                const updated = await prisma.shipmentNotificationLog.update({
                    where: { id: log.id },
                    data: {
                        provider: 'SHIPMENT_WHATSAPP',
                        isFallback: Boolean(isFallbackAttempt),
                        fallbackReason: isFallbackAttempt ? (incomingFallbackReason || null) : null,
                        payloadJson: enrichedPayload
                    }
                });

                return {
                    status: wasSkipped ? 'SKIPPED' : 'SENT',
                    logId: updated.id,
                    ...(!wasSkipped ? { externalMessageId: result.messageId } : { reason: result.message }),
                    provider: 'SHIPMENT_WHATSAPP',
                    isFallback: Boolean(isFallbackAttempt),
                    ...(isFallbackAttempt && incomingFallbackReason ? { fallbackReason: incomingFallbackReason } : {})
                };
            } catch (err) {
                const cleanErr = sanitizeErrorMessage(err);
                logger.error(`[Shipment-WhatsApp Dispatch Error] ${cleanErr}`);
                await whatsappDispatch.completeDispatchAttempt({
                    attemptId: attempt?.id || null,
                    notificationLogId: log.id,
                    status: 'FAILED',
                    httpStatus: Number.isInteger(err.response?.status) ? err.response.status : null,
                    errorCode: err.code ? String(err.code) : null,
                    responseJson: err.rawResponse || { error: cleanErr },
                    errorMessage: cleanErr
                }).catch(() => {});
                await prisma.shipmentNotificationLog.update({
                    where: { id: log.id },
                    data: {
                        payloadJson: redactOtpPayload(err.payload || { templateName: chosenTemplate, variables, headerVariables })
                    }
                }).catch(() => {});
                await requestFallbackApproval(err, attempt);
                throw err;
            }
        }

        // 2. Primary Chatwoot Outbound Dispatch
        if (provider === 'CHATWOOT' || (!['MOCK', 'META', 'EVOLUTION'].includes(provider))) {
            const attempt = await whatsappDispatch.beginDispatchAttempt({
                notificationLogId: log.id,
                provider: 'CHATWOOT',
                intendedSender: intendedSenderObj,
                templateName: chosenTemplate,
                language: getTemplateLanguage(chosenTemplate),
                recipientPhone: phone,
                fallbackApprovalId,
                requestJson: { templateName: chosenTemplate, eventType: ruleEvent, recipientRole: normalizedRole }
            }).catch(() => null);

            try {
                const chatwootResult = await chatwootService.dispatchSingleNotification({
                    shipment,
                    eventType: ruleEvent,
                    recipientRole: normalizedRole,
                    recipientPhone: phone,
                    recipientName: effectiveRecipientName,
                    templateName: chosenTemplate,
                    customMessage,
                    buttonUrlParam,
                    logId: null
                });

                await whatsappDispatch.completeDispatchAttempt({
                    attemptId: attempt?.id || null,
                    notificationLogId: log.id,
                    status: 'SUBMITTED',
                    confirmedSender: {
                        inboxId: chatwootResult.chatwootInboxId || null
                    },
                    chatwootMessageId: chatwootResult.chatwootMessageId || chatwootResult.messageId || null,
                    chatwootSourceId: chatwootResult.chatwootSourceId || null,
                    chatwootConversationId: chatwootResult.chatwootConversationId || null,
                    responseJson: chatwootResult.response || null
                });

                await prisma.shipmentNotificationLog.update({
                    where: { id: log.id },
                    data: {
                        provider: 'chatwoot',
                        isFallback: Boolean(isFallbackAttempt),
                        fallbackReason: isFallbackAttempt ? (incomingFallbackReason || null) : null,
                        chatwootAccountId: chatwootResult.chatwootAccountId || null,
                        chatwootInboxId: chatwootResult.chatwootInboxId || null,
                        chatwootContactId: chatwootResult.chatwootContactId || null,
                        payloadJson: redactOtpPayload(chatwootResult.payload || null)
                    }
                }).catch(() => {});

                return {
                    status: 'SENT',
                    logId: log.id,
                    externalMessageId: chatwootResult.messageId,
                    provider: 'chatwoot',
                    isFallback: Boolean(isFallbackAttempt)
                };
            } catch (chatwootErr) {
                const cleanErr = sanitizeErrorMessage(chatwootErr);
                await whatsappDispatch.completeDispatchAttempt({
                    attemptId: attempt?.id || null,
                    notificationLogId: log.id,
                    status: 'FAILED',
                    httpStatus: Number.isInteger(chatwootErr.response?.status) ? chatwootErr.response.status : null,
                    errorCode: chatwootErr.code ? String(chatwootErr.code) : null,
                    responseJson: chatwootErr.response?.data || { error: cleanErr, code: chatwootErr.code },
                    errorMessage: cleanErr
                }).catch(() => {});
                await requestFallbackApproval(chatwootErr, attempt);
                throw chatwootErr;
            }
        }

        // 3. Mock Provider for Local/Sandbox Unit Tests
        if (provider === 'MOCK') {
            const mockWamid = `wamid.MOCK_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
            logger.info(`[WhatsApp MOCK] Sent ${ruleEvent} to ${maskedPhone} with ID ${mockWamid}`);

            const attempt = await whatsappDispatch.beginDispatchAttempt({
                notificationLogId: log.id,
                provider: 'MOCK',
                intendedSender: intendedSenderObj,
                templateName: chosenTemplate,
                recipientPhone: phone,
                fallbackApprovalId,
                requestJson: redactOtpPayload({ customMessage, context })
            }).catch(() => null);

            await whatsappDispatch.completeDispatchAttempt({
                attemptId: attempt?.id || null,
                notificationLogId: log.id,
                status: 'ACCEPTED',
                providerMessageId: mockWamid,
                responseJson: { mock: true, wamid: mockWamid, timestamp: new Date().toISOString() }
            });

            const updated = await prisma.shipmentNotificationLog.update({
                where: { id: log.id },
                data: {
                    provider: 'MOCK',
                    payloadJson: redactOtpPayload({ customMessage, context })
                }
            });
            return { status: 'SENT', logId: updated.id, externalMessageId: mockWamid, provider: 'MOCK' };
        }

        // 3b. Evolution API Dispatch (evo.mawthook.io)
        if (provider === 'EVOLUTION') {
            const evoText = buildEvolutionShipmentText({
                context,
                shipment,
                customMessage,
                resolvedReceiverName,
                resolvedReceiverPhone
            });
            const attempt = await whatsappDispatch.beginDispatchAttempt({
                notificationLogId: log.id,
                provider: 'EVOLUTION',
                intendedSender: intendedSenderObj,
                templateName: chosenTemplate,
                recipientPhone: phone,
                fallbackApprovalId,
                requestJson: redactOtpPayload({ text: evoText })
            }).catch(() => null);

            try {
                const result = await sendViaEvolutionApi({ settings, toPhone: phone, text: evoText });

                await whatsappDispatch.completeDispatchAttempt({
                    attemptId: attempt?.id || null,
                    notificationLogId: log.id,
                    status: 'ACCEPTED',
                    providerMessageId: result.messageId ? String(result.messageId) : null,
                    responseJson: result.rawResponse
                });

                const updated = await prisma.shipmentNotificationLog.update({
                    where: { id: log.id },
                    data: {
                        provider: 'EVOLUTION',
                        isFallback: Boolean(isFallbackAttempt),
                        fallbackReason: isFallbackAttempt ? (incomingFallbackReason || null) : null,
                        payloadJson: redactOtpPayload(result.payload)
                    }
                });

                return {
                    status: 'SENT',
                    logId: updated.id,
                    externalMessageId: result.messageId,
                    provider: 'EVOLUTION',
                    isFallback: Boolean(isFallbackAttempt),
                    ...(isFallbackAttempt && incomingFallbackReason ? { fallbackReason: incomingFallbackReason } : {})
                };
            } catch (evoErr) {
                const cleanErr = sanitizeErrorMessage(evoErr.response?.data?.message || evoErr.message);
                const errorData = evoErr.response?.data || { message: cleanErr };
                logger.error('[WhatsApp Evolution API Error]', { error: cleanErr });
                await whatsappDispatch.completeDispatchAttempt({
                    attemptId: attempt?.id || null,
                    notificationLogId: log.id,
                    status: 'FAILED',
                    httpStatus: Number.isInteger(evoErr.response?.status) ? evoErr.response.status : null,
                    errorCode: evoErr.code ? String(evoErr.code) : null,
                    responseJson: errorData,
                    errorMessage: cleanErr
                }).catch(() => {});
                await requestFallbackApproval(evoErr, attempt);
                throw new Error(`Evolution API request failed: ${cleanErr}`);
            }
        }

        // 4. Direct Meta WhatsApp Business API Cloud Endpoint
        const url = `https://graph.facebook.com/v19.0/${settings.phoneNumberId}/messages`;
        const payload = buildMetaMessagePayload(phone, ruleEvent, context, chosenTemplate);
        const attempt = await whatsappDispatch.beginDispatchAttempt({
            notificationLogId: log.id,
            provider: 'META',
            intendedSender: {
                ...intendedSenderObj,
                senderId: settings.phoneNumberId ? String(settings.phoneNumberId) : intendedSenderObj.senderId
            },
            templateName: chosenTemplate,
            language: getTemplateLanguage(chosenTemplate),
            recipientPhone: phone,
            fallbackApprovalId,
            requestJson: redactOtpPayload(payload)
        }).catch(() => null);

        try {
            logger.info('[WhatsApp Meta API Request] Sending message', { templateName: chosenTemplate, recipient: maskedPhone });

            const res = await axios.post(url, payload, {
                headers: {
                    Authorization: `Bearer ${settings.accessToken}`,
                    'Content-Type': 'application/json'
                },
                timeout: 12000
            });

            const wamid = res.data?.messages?.[0]?.id || null;

            await whatsappDispatch.completeDispatchAttempt({
                attemptId: attempt?.id || null,
                notificationLogId: log.id,
                status: 'ACCEPTED',
                confirmedSender: {
                    senderId: settings.phoneNumberId ? String(settings.phoneNumberId) : null
                },
                providerMessageId: wamid ? String(wamid) : null,
                responseJson: res.data
            });

            const updated = await prisma.shipmentNotificationLog.update({
                where: { id: log.id },
                data: {
                    provider: 'META',
                    isFallback: Boolean(isFallbackAttempt),
                    fallbackReason: isFallbackAttempt ? (incomingFallbackReason || null) : null,
                    payloadJson: redactOtpPayload(payload)
                }
            });

            return {
                status: 'SENT',
                logId: updated.id,
                externalMessageId: wamid,
                provider: 'META',
                isFallback: Boolean(isFallbackAttempt),
                ...(isFallbackAttempt && incomingFallbackReason ? { fallbackReason: incomingFallbackReason } : {})
            };
        } catch (err) {
            const cleanErr = sanitizeErrorMessage(err.response?.data?.error?.message || err.message);
            const errorData = err.response?.data || { message: cleanErr };
            logger.error(`[WhatsApp Meta API Error] ${cleanErr}`);
            await whatsappDispatch.completeDispatchAttempt({
                attemptId: attempt?.id || null,
                notificationLogId: log.id,
                status: 'FAILED',
                httpStatus: Number.isInteger(err.response?.status) ? err.response.status : null,
                errorCode: err.code ? String(err.code) : null,
                responseJson: errorData,
                errorMessage: cleanErr
            }).catch(() => {});
            await requestFallbackApproval(err, attempt);

            throw new Error(`Meta WhatsApp API request failed: ${cleanErr}`);
        }
    }

    normalizePhone(phone, countryCode = '965') {
        return normalizePhone(phone, countryCode);
    }

    async checkMicroserviceSent(billId, role = 'receiver') {
        return await checkMicroserviceSent(billId, role);
    }

    /**
     * Send direct text message or template via configured provider
     */
    async sendDirectTextMessage({ toPhone, messageText, recipientName, metadata = {} }) {
        const settings = getSystemSettings()?.whatsapp || {};
        const phone = resolveRecipientPhone(toPhone, metadata.countryCode || '965');

        if (!phone) {
            throw new Error('Recipient phone number is required and must be valid');
        }

        const provider = settings.provider || 'SHIPMENT_WHATSAPP';
        const cleanPhone = String(phone).replace(/\D/g, '');

        if (!settings.enabled) {
            logger.warn(`[WhatsApp] Service disabled in system settings. Message to ${phone} skipped.`);
            return { status: 'SKIPPED', message: 'WhatsApp disabled in settings', phone };
        }

        if (provider === 'SHIPMENT_WHATSAPP' || provider === 'TARGET_MSG') {
            const serviceUrl = settings.serviceUrl || 'https://msg.target-kw.com';
            const tmpl = metadata.templateName || 'shipment_tracking_quick';
            const vars = metadata.variables || [
                'TRG-DIRECT',
                formatLegibleDate(new Date()),
                'TRG-DIRECT',
                recipientName || 'Valued Customer',
                cleanPhone,
                'https://target-kw.com'
            ];
            return await sendViaShipmentWhatsappMicroservice({
                serviceUrl,
                templateName: tmpl,
                language: getTemplateLanguage(tmpl),
                toPhone: cleanPhone,
                variables: vars,
                apiKey: settings.apiKey || null
            });
        }

        if (provider === 'EVOLUTION') {
            const result = await sendViaEvolutionApi({ settings, toPhone: cleanPhone, text: messageText });
            return { status: 'SENT', externalMessageId: result.messageId, provider: 'EVOLUTION', phone, response: result.rawResponse };
        }

        if (provider === 'MOCK' || !settings.accessToken || !settings.phoneNumberId) {
            const mockWamid = `wamid.MOCK_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
            logger.info(`[WhatsApp MOCK] Text message sent to ${phone} (ID: ${mockWamid}):\n${messageText}`);
            return { status: 'SENT', externalMessageId: mockWamid, provider: 'MOCK', phone };
        }

        if (provider === 'META') {
            const url = `https://graph.facebook.com/v19.0/${settings.phoneNumberId}/messages`;
            const payload = {
                messaging_product: 'whatsapp',
                recipient_type: 'individual',
                to: cleanPhone,
                type: 'text',
                text: {
                    preview_url: true,
                    body: messageText
                }
            };

            logger.info(`[WhatsApp Meta API] Dispatching text message to ${maskPhoneForLog(cleanPhone)} (DEV Mode: ${isDevMode() ? 'YES' : 'NO'})`);
            try {
                const res = await axios.post(url, payload, {
                    headers: {
                        Authorization: `Bearer ${settings.accessToken}`,
                        'Content-Type': 'application/json'
                    },
                    timeout: 12000
                });
                const wamid = res.data?.messages?.[0]?.id || null;
                logger.info(`[WhatsApp Meta API] Message sent to ${maskPhoneForLog(cleanPhone)}. Message ID: ${wamid}`);
                return { status: 'SENT', externalMessageId: wamid, provider: 'META', phone, response: res.data };
            } catch (err) {
                const errorData = err.response?.data || { message: err.message };
                logger.error(`[WhatsApp Meta API Error] ${err.message}`, errorData);
                throw new Error(`Meta WhatsApp API failed: ${err.response?.data?.error?.message || err.message}`);
            }
        }

        return { status: 'FAILED', message: `Unsupported WhatsApp provider: ${provider}` };
    }

    /**
     * Fetch all available approved message templates from the Shipment-WhatsApp Microservice
     */
    async getMetaTemplates() {
        const settings = getSystemSettings()?.whatsapp || {};
        const serviceUrl = (settings.serviceUrl || 'https://msg.target-kw.com').replace(/\/+$/, '');

        try {
            const url = `${serviceUrl}/api/templates`;
            const response = await axios.get(url, { timeout: 8000 });
            return (response.data?.templates || []).map(t => ({
                id: t.name,
                name: t.name,
                status: t.status,
                category: t.category,
                language: t.language,
                variableCount: t.variableCount,
                bodyText: t.bodyText,
                isApproved: t.status === 'APPROVED'
            }));
        } catch (err) {
            logger.error(`[WhatsApp Microservice Get Templates Error] ${err.message}`);
            
            // Secondary fallback to direct Meta Cloud API if tokens present
            const businessAccountId = settings.businessAccountId || settings.wabaId;
            if (settings.accessToken && businessAccountId) {
                try {
                    const metaUrl = `https://graph.facebook.com/v19.0/${businessAccountId}/message_templates`;
                    const res = await axios.get(metaUrl, {
                        headers: { Authorization: `Bearer ${settings.accessToken}` },
                        timeout: 8000
                    });
                    return (res.data?.data || []).map(t => ({
                        id: t.id,
                        name: t.name,
                        status: t.status,
                        category: t.category,
                        language: t.language,
                        components: t.components,
                        isApproved: t.status === 'APPROVED'
                    }));
                } catch (metaErr) {
                    logger.error(`[WhatsApp Meta API Get Templates Error] ${metaErr.message}`);
                }
            }
            return [];
        }
    }

    /**
     * Send Account Statement summary via WhatsApp using approved template 'account_statement_v1'
     */
    async sendStatementNotification({
        organization,
        recipientPhone,
        recipientName = null,
        summary = {},
        currency = 'KWD',
        templateName = null,
        customDate = null,
        actorId = null,
        actorName = null,
        operatorReason = null,
        confirmed = false,
        quietHoursExceptionRequested = false,
        hasQuietHoursBypassPermission = false,
        trigger = 'MANUAL'
    }) {
        const rawPhone = recipientPhone || organization?.billingWhatsappNumber || organization?.members?.[0]?.phone;
        const normalizedTarget = normalizePhone(rawPhone, '965');
        const phone = resolveRecipientPhone(rawPhone, '965');
        if (!phone) {
            throw new Error('No valid WhatsApp phone number found for organization');
        }

        const orgName = organization?.name || 'Valued Partner';
        const cur = currency || organization?.currency || 'KWD';
        const netBal = Number(summary.netBalance !== undefined && summary.netBalance !== null ? summary.netBalance : 0).toFixed(3);
        const today = customDate || new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
        const contactName = recipientName || organization?.billingContactName || organization?.members?.find(m => m.role === 'org_manager')?.name || organization?.members?.[0]?.name || orgName;
        const chosenTemplate = templateName || 'account_statement_v1';

        const policyDecision = await whatsappPolicyEngine.evaluatePolicy({
            category: 'BILLING',
            eventType: 'account_statement',
            recipientRole: 'billing',
            recipientPhone: rawPhone,
            recipientName: contactName,
            organization,
            organizationId: organization?.id || null,
            templateName: chosenTemplate,
            billingContext: {
                phone: rawPhone,
                contactName,
                organizationName: orgName,
                orgName,
                period: today,
                amount: `${netBal} ${cur}`,
                netBalance: netBal,
                currency: cur,
                asOfDate: today
            },
            operatorReason,
            confirmed: confirmed === true,
            quietHoursExceptionRequested: quietHoursExceptionRequested === true,
            hasQuietHoursBypassPermission: hasQuietHoursBypassPermission === true,
            actorId,
            actorName,
            trigger: trigger || 'MANUAL'
        });

        if (!policyDecision.allowed) {
            const isDeferred = policyDecision.outcome === 'DEFER_QUIET_HOURS' || policyDecision.outcome === 'DEFER_LOOKUP_ERROR';
            return {
                allowed: false,
                status: isDeferred ? 'QUEUED' : 'SKIPPED',
                reason: policyDecision.reasonCode,
                reasonCode: policyDecision.reasonCode,
                policyDecision,
                logId: policyDecision.logId || null,
                decisionId: policyDecision.decisionId || null,
                queuedDueAt: policyDecision.queuedDueAt || null,
                message: policyDecision.reason
            };
        }

        const cleanPhone = String(phone).replace(/\D/g, '');
        const dbConfig = await whatsAppConfigService.getConfig({ internal: true }).catch(() => null);
        const sysSettings = getSystemSettings()?.whatsapp || {};
        const settings = { ...sysSettings, ...(dbConfig || {}) };
        const provider = String(policyDecision.intendedProvider || settings.provider || 'SHIPMENT_WHATSAPP').toUpperCase();

        // Microservice Dispatch
        if (provider === 'SHIPMENT_WHATSAPP' || provider === 'TARGET_MSG') {
            const serviceUrl = settings.serviceUrl || 'https://msg.target-kw.com';
            const variables = [
                contactName,
                orgName,
                `${netBal} ${cur}`,
                today
            ];

            return await sendViaShipmentWhatsappMicroservice({
                serviceUrl,
                templateName: chosenTemplate,
                language: getTemplateLanguage(chosenTemplate),
                toPhone: cleanPhone,
                variables,
                apiKey: settings.apiKey || null
            });
        }

        // Direct Text Message Fallback for other providers
        const devNotice = isDevMode() 
            ? `🧪 *[DEVELOPMENT TEST - ROUTED TO DEVELOPER]*\n👤 *Intended Recipient:* ${orgName} (${normalizedTarget})\n━━━━━━━━━━━━━━━━━━━━\n`
            : '';

        const creditLim = Number(summary.creditLimit || organization?.creditLimit || 0).toFixed(3);
        const unapplied = Number(summary.unappliedBalance || organization?.unappliedBalance || 0).toFixed(3);

        const messageText = 
`${devNotice}📋 *TARGET LOGISTICS - KINETIC ACCOUNT STATEMENT*
━━━━━━━━━━━━━━━━━━━━
🏢 *Account:* ${orgName}
📅 *As of:* ${today}

💰 *Current Outstanding:* ${netBal} ${cur}
💳 *Credit Limit:* ${creditLim} ${cur}
💵 *Unapplied Balance:* ${unapplied} ${cur}

━━━━━━━━━━━━━━━━━━━━
To review full statement ledger or reconcile invoices, please visit the Target Logistics Portal.
For remittance assistance, reply directly to this message or contact accounting@target-kw.com.

*Target Logistics Services W.L.L.*
www.target-kw.com | +965 6965 6563`;

        return await this.sendDirectTextMessage({
            toPhone: phone,
            messageText,
            recipientName: organization?.billingContactName || orgName,
            metadata: { organizationId: organization?.id, type: 'STATEMENT' }
        });
    }

    /**
     * Send Invoice notification via WhatsApp using approved template 'invoice_notification_v1'
     */
    async sendInvoiceNotification({
        invoice,
        organization,
        recipientPhone,
        recipientName = null,
        templateName = null,
        actorId = null,
        actorName = null,
        operatorReason = null,
        confirmed = false,
        quietHoursExceptionRequested = false,
        hasQuietHoursBypassPermission = false,
        trigger = 'MANUAL'
    }) {
        const rawPhone = recipientPhone || organization?.billingWhatsappNumber || organization?.members?.[0]?.phone;
        const normalizedTarget = normalizePhone(rawPhone, '965');
        const phone = resolveRecipientPhone(rawPhone, '965');
        if (!phone) {
            throw new Error('No valid WhatsApp phone number found for this invoice');
        }

        const orgName = organization?.name || 'Valued Client';
        const invNum = invoice.invoiceNumber;
        const total = Number(invoice.total || 0).toFixed(3);
        const cur = invoice.currency || 'KWD';
        const dueDate = invoice.dueDate ? formatLegibleDate(invoice.dueDate) : 'Due upon receipt';
        const contactName = recipientName || organization?.billingContactName || organization?.members?.find(m => m.role === 'org_manager')?.name || organization?.members?.[0]?.name || orgName;
        const chosenTemplate = templateName || 'invoice_notification_v1';

        const policyDecision = await whatsappPolicyEngine.evaluatePolicy({
            category: 'BILLING',
            eventType: 'invoice_notification',
            recipientRole: 'billing',
            recipientPhone: rawPhone,
            recipientName: contactName,
            organization,
            organizationId: organization?.id || null,
            invoiceId: invoice?.id || null,
            templateName: chosenTemplate,
            billingContext: {
                phone: rawPhone,
                contactName,
                organizationName: orgName,
                orgName,
                invoiceNumber: invNum,
                amount: `${total} ${cur}`,
                totalAmount: `${total} ${cur}`,
                dueDate
            },
            operatorReason,
            confirmed: confirmed === true,
            quietHoursExceptionRequested: quietHoursExceptionRequested === true,
            hasQuietHoursBypassPermission: hasQuietHoursBypassPermission === true,
            actorId,
            actorName,
            trigger: trigger || 'MANUAL'
        });

        if (!policyDecision.allowed) {
            const isDeferred = policyDecision.outcome === 'DEFER_QUIET_HOURS' || policyDecision.outcome === 'DEFER_LOOKUP_ERROR';
            return {
                allowed: false,
                status: isDeferred ? 'QUEUED' : 'SKIPPED',
                reason: policyDecision.reasonCode,
                reasonCode: policyDecision.reasonCode,
                policyDecision,
                logId: policyDecision.logId || null,
                decisionId: policyDecision.decisionId || null,
                queuedDueAt: policyDecision.queuedDueAt || null,
                message: policyDecision.reason
            };
        }

        const cleanPhone = String(phone).replace(/\D/g, '');
        const dbConfig = await whatsAppConfigService.getConfig({ internal: true }).catch(() => null);
        const sysSettings = getSystemSettings()?.whatsapp || {};
        const settings = { ...sysSettings, ...(dbConfig || {}) };
        const provider = String(policyDecision.intendedProvider || settings.provider || 'SHIPMENT_WHATSAPP').toUpperCase();

        // Microservice Dispatch
        if (provider === 'SHIPMENT_WHATSAPP' || provider === 'TARGET_MSG') {
            const serviceUrl = settings.serviceUrl || 'https://msg.target-kw.com';
            const variables = [
                contactName,
                invNum,
                `${total} ${cur}`,
                dueDate
            ];

            return await sendViaShipmentWhatsappMicroservice({
                serviceUrl,
                templateName: chosenTemplate,
                language: getTemplateLanguage(chosenTemplate),
                toPhone: cleanPhone,
                variables,
                apiKey: settings.apiKey || null
            });
        }

        const devNotice = isDevMode() 
            ? `🧪 *[DEVELOPMENT TEST - ROUTED TO DEVELOPER]*\n👤 *Intended Recipient:* ${orgName} (${normalizedTarget})\n━━━━━━━━━━━━━━━━━━━━\n`
            : '';

        const pStart = invoice.periodStart ? new Date(invoice.periodStart).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '-';
        const pEnd = invoice.periodEnd ? new Date(invoice.periodEnd).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '-';
        const itemsCount = invoice.lines?.length || 0;

        const messageText = 
`${devNotice}🧾 *TARGET LOGISTICS - INVOICE NOTIFICATION*
━━━━━━━━━━━━━━━━━━━━
📄 *Invoice #:* ${invNum}
🏢 *Billed To:* ${orgName}
📅 *Billing Period:* ${pStart} - ${pEnd}
📦 *Shipments Billed:* ${itemsCount} items
💰 *Total Due:* ${total} ${cur}
⏳ *Payment Due Date:* ${dueDate}
📊 *Status:* ${(invoice.status || 'draft').toUpperCase()}

━━━━━━━━━━━━━━━━━━━━
Please quote invoice number *${invNum}* with your bank remittance or K-Net payment reference.
To download your PDF invoice, log in to your dashboard.

*Target Logistics Services W.L.L.*
www.target-kw.com | +965 6965 6563`;

        return await this.sendDirectTextMessage({
            toPhone: phone,
            messageText,
            recipientName: organization?.billingContactName || orgName,
            metadata: { invoiceId: invoice.id, organizationId: organization?.id, type: 'INVOICE' }
        });
    }

    /**
     * Send Authentication OTP Code via WhatsApp using approved template 'otptargetlogin'
     */
    async sendAuthOtp({ phone, name, otp, phoneCountryCode = '965' }) {
        if (!phone || !otp) return null;
        const resolvedPhone = resolveRecipientPhone(phone, phoneCountryCode);
        if (!resolvedPhone) {
            logger.warn(`[WhatsApp OTP] Invalid phone number ending ${maskPhoneForLog(phone).slice(-4)}`);
            return null;
        }

        const policyDecision = await whatsappPolicyEngine.evaluatePolicy({
            category: 'AUTH_OTP',
            eventType: 'auth_otp',
            recipientRole: 'auth',
            recipientPhone: phone,
            recipientCountryCode: phoneCountryCode || '965',
            recipientName: name || 'User',
            templateName: 'otptargetlogin',
            language: 'en_US',
            otp,
            trigger: 'AUTH_OTP'
        });

        if (!policyDecision.allowed) {
            return {
                status: 'SKIPPED',
                reason: policyDecision.reasonCode,
                logId: policyDecision.logId || null,
                decisionId: policyDecision.decisionId || null,
                message: policyDecision.reason
            };
        }

        const cleanPhone = String(resolvedPhone).replace(/\D/g, '');
        const dbConfig = await whatsAppConfigService.getConfig({ internal: true }).catch(() => null);
        const sysWhatsapp = getSystemSettings()?.whatsapp || {};
        const settings = {
            ...sysWhatsapp,
            ...(dbConfig || {})
        };
        const provider = String(policyDecision.intendedProvider || settings.provider || 'CHATWOOT').trim().toUpperCase();
        const fallbackProvider = String(settings.fallbackProvider || 'META').trim().toUpperCase();
        const templateName = policyDecision.templateName || 'otptargetlogin';
        const langCode = policyDecision.templateLanguage || 'en_US';

        logger.info(`[WhatsApp OTP Dispatch] Template: ${templateName} [${langCode}] Target: ${maskPhoneForLog(cleanPhone)} Provider: ${provider}`);

        let otpLog = null;
        if (typeof prisma?.shipmentNotificationLog?.create === 'function') {
            otpLog = await prisma.shipmentNotificationLog.create({
                data: {
                    shipmentId: null,
                    trackingNumber: null,
                    messageCategory: 'AUTH_OTP',
                    eventType: 'auth_otp',
                    recipientRole: 'auth',
                    recipientName: name || 'User',
                    recipientPhone: redactMaskPhone(resolvedPhone),
                    provider,
                    templateName,
                    notificationKey: policyDecision.notificationKey || null,
                    dedupeKey: policyDecision.dedupeKey || null,
                    configVersion: policyDecision.configVersion || null,
                    ruleVersion: policyDecision.ruleVersion || null,
                    intendedProvider: provider,
                    intendedSenderId: policyDecision.intendedSender?.senderId || null,
                    intendedSenderPhone: policyDecision.intendedSender?.senderPhoneMasked || null,
                    intendedInboxId: policyDecision.intendedSender?.inboxId || null,
                    status: 'QUEUED',
                    sentAt: null
                }
            }).catch(() => null);
        }

        const recordOtpOutcome = async (resultObj, usedProvider) => {
            if (!otpLog?.id || !resultObj) return;
            const isChatwoot = usedProvider === 'CHATWOOT';
            await whatsappDispatch.completeDispatchAttempt({
                notificationLogId: otpLog.id,
                status: isChatwoot ? 'SUBMITTED' : 'ACCEPTED',
                confirmedSender: {
                    inboxId: resultObj.chatwootInboxId || policyDecision.intendedSender?.inboxId || null
                },
                providerMessageId: !isChatwoot ? (resultObj.externalMessageId || resultObj.messageId || null) : null,
                chatwootMessageId: isChatwoot ? (resultObj.chatwootMessageId || resultObj.messageId || null) : null,
                chatwootConversationId: resultObj.conversation?.id ? String(resultObj.conversation.id) : null,
                responseJson: redactOtpPayload({ provider: usedProvider, templateName, status: resultObj.status })
            }).catch(() => {});
        };

        const ACCOUNT_OR_PHONE_META_ERROR_REGEX = /\b(131031|131042|131026|131056|141006)\b/;
        const failedPhoneNumberIds = new Set();
        let chatwootAttempted = false;
        let metaAttempted = false;
        let microserviceAttempted = false;

        const isCleanSecret = (val) => typeof val === 'string' && val.trim().length > 0 && !val.includes('••••') && !val.includes('[redacted]');
        const isNumericPhoneId = (val) => typeof val === 'string' && /^\d{6,25}$/.test(val.trim());

        const attemptChatwootOtp = async () => {
            if (chatwootAttempted) return null;
            chatwootAttempted = true;
            try {
                const result = await chatwootService.sendDirectOtp({ phone: resolvedPhone, name, otp });
                const statusLower = String(result?.status || '').toLowerCase();
                if (!result || statusLower === 'failed' || result?.content_attributes?.external_error) {
                    const extErr = result?.content_attributes?.external_error || 'Chatwoot OTP status reported failed';
                    const err = new Error(`Chatwoot OTP dispatch failed: ${extErr}`);
                    err.externalError = extErr;
                    throw err;
                }
                return { ...result, status: 'SUBMITTED', provider: 'CHATWOOT', templateName };
            } catch (inboxErr) {
                const combinedErrText = `${inboxErr.externalError || ''} ${inboxErr.message || ''}`;
                if (ACCOUNT_OR_PHONE_META_ERROR_REGEX.test(combinedErrText)) {
                    const errPhoneId = inboxErr.phoneNumberId
                        || (typeof chatwootService.getInboxMetaConfig === 'function'
                            ? (await chatwootService.getInboxMetaConfig().catch(() => null))?.phoneNumberId
                            : null);
                    if (errPhoneId) {
                        failedPhoneNumberIds.add(String(errPhoneId).trim());
                    }
                }
                logger.warn(`[WhatsApp OTP Inbox Template Error] ${inboxErr.message}`);
                return null;
            }
        };

        const attemptDirectMetaOtp = async () => {
            if (metaAttempted) return null;
            metaAttempted = true;

            const inboxMetaCfg = typeof chatwootService.getInboxMetaConfig === 'function'
                ? await chatwootService.getInboxMetaConfig().catch(() => null)
                : null;
            const allInboxMetaCfgs = typeof chatwootService.getAllInboxMetaConfigs === 'function'
                ? await chatwootService.getAllInboxMetaConfigs().catch(() => [])
                : (inboxMetaCfg ? [inboxMetaCfg] : []);

            const rawCandidates = [];
            const pushCandidate = (phoneIdVal, tokenVal, sourceLabel) => {
                if (!phoneIdVal || !isCleanSecret(tokenVal)) return;
                const pid = String(phoneIdVal).trim();
                const tok = String(tokenVal).trim();
                if (!pid || !tok || pid.includes('••••')) return;
                rawCandidates.push({ phoneNumberId: pid, accessToken: tok, source: sourceLabel });
            };

            // 1. Explicit WHATSAPP_FALLBACK_* env / config credentials
            const envFallbackPhoneId = process.env.WHATSAPP_FALLBACK_PHONE_NUMBER_ID
                || config.whatsapp?.fallbackPhoneNumberId
                || sysWhatsapp.fallbackPhoneNumberId;
            const envFallbackToken = process.env.WHATSAPP_FALLBACK_ACCESS_TOKEN
                || config.whatsapp?.fallbackAccessToken
                || sysWhatsapp.fallbackAccessToken;
            if (envFallbackPhoneId) {
                pushCandidate(envFallbackPhoneId, envFallbackToken, 'WHATSAPP_FALLBACK');
                if (inboxMetaCfg?.apiKey) pushCandidate(envFallbackPhoneId, inboxMetaCfg.apiKey, 'WHATSAPP_FALLBACK+INBOX_TOKEN');
                if (dbConfig?.apiKey && /^EAA/i.test(String(dbConfig.apiKey).trim())) {
                    pushCandidate(envFallbackPhoneId, dbConfig.apiKey, 'WHATSAPP_FALLBACK+DB_TOKEN');
                }
                pushCandidate(envFallbackPhoneId, sysWhatsapp.accessToken, 'WHATSAPP_FALLBACK+SYS_TOKEN');
            }

            // 2. WhatsAppConfig DB (phoneId + apiKey / System User token)
            const dbPhoneId = dbConfig?.phoneId && isNumericPhoneId(String(dbConfig.phoneId))
                ? String(dbConfig.phoneId).trim()
                : null;
            const dbApiKey = dbConfig?.apiKey && isCleanSecret(String(dbConfig.apiKey))
                ? String(dbConfig.apiKey).trim()
                : null;
            if (dbPhoneId) {
                if (dbApiKey && (/^EAA/i.test(dbApiKey) || provider === 'META' || fallbackProvider === 'META')) {
                    pushCandidate(dbPhoneId, dbApiKey, 'WHATSAPP_CONFIG');
                }
                if (inboxMetaCfg?.apiKey) pushCandidate(dbPhoneId, inboxMetaCfg.apiKey, 'WHATSAPP_CONFIG+INBOX_TOKEN');
                pushCandidate(dbPhoneId, envFallbackToken, 'WHATSAPP_CONFIG+FALLBACK_TOKEN');
                pushCandidate(dbPhoneId, sysWhatsapp.accessToken, 'WHATSAPP_CONFIG+SYS_TOKEN');
            }

            // 3. systemSettings.whatsapp / settings (phoneNumberId + accessToken)
            const sysPhoneId = settings.phoneNumberId || sysWhatsapp.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID;
            const sysAccessToken = settings.accessToken || sysWhatsapp.accessToken || process.env.WHATSAPP_ACCESS_TOKEN;
            if (sysPhoneId) {
                pushCandidate(sysPhoneId, sysAccessToken, 'SYSTEM_SETTINGS');
                if (inboxMetaCfg?.apiKey) pushCandidate(sysPhoneId, inboxMetaCfg.apiKey, 'SYSTEM_SETTINGS+INBOX_TOKEN');
                if (dbApiKey && /^EAA/i.test(dbApiKey)) pushCandidate(sysPhoneId, dbApiKey, 'SYSTEM_SETTINGS+DB_TOKEN');
            }

            // 4. Chatwoot Inbox provider_config (configured inbox first, then any additional WhatsApp Cloud inboxes e.g. Inbox 2)
            for (const cfg of allInboxMetaCfgs) {
                if (cfg?.phoneNumberId && cfg?.apiKey) {
                    pushCandidate(cfg.phoneNumberId, cfg.apiKey, 'CHATWOOT_INBOX_META');
                }
            }

            const seenPairs = new Set();
            const metaCandidates = [];
            for (const cand of rawCandidates) {
                if (failedPhoneNumberIds.has(cand.phoneNumberId)) continue;
                const pairKey = `${cand.phoneNumberId}::${cand.accessToken}`;
                if (seenPairs.has(pairKey)) continue;
                seenPairs.add(pairKey);
                metaCandidates.push(cand);
            }

            if (metaCandidates.length === 0) return null;

            const candidateComponentSets = [
                // Set 1 (Primary - formerly Set #4): Body positional + URL Button index '0'
                [
                    {
                        type: 'body',
                        parameters: [{ type: 'text', text: String(otp) }]
                    },
                    {
                        type: 'button',
                        sub_type: 'url',
                        index: '0',
                        parameters: [{ type: 'text', text: String(otp) }]
                    }
                ],
                // Set 2: Body + Copy Code Button (Meta coupon_code variant)
                [
                    {
                        type: 'body',
                        parameters: [{ type: 'text', text: String(otp) }]
                    },
                    {
                        type: 'button',
                        sub_type: 'copy_code',
                        index: '0',
                        parameters: [{ type: 'coupon_code', coupon_code: String(otp) }]
                    }
                ],
                // Set 3: Standard Body Parameter (Positional)
                [
                    {
                        type: 'body',
                        parameters: [{ type: 'text', text: String(otp) }]
                    }
                ],
                // Set 4: Body Parameter (Named 'code')
                [
                    {
                        type: 'body',
                        parameters: [{ type: 'text', parameter_name: 'code', text: String(otp) }]
                    }
                ],
                // Set 5: Pure Copy Code Button without body param
                [
                    {
                        type: 'button',
                        sub_type: 'copy_code',
                        index: '0',
                        parameters: [{ type: 'coupon_code', coupon_code: String(otp) }]
                    }
                ]
            ];

            for (const cand of metaCandidates) {
                if (failedPhoneNumberIds.has(cand.phoneNumberId)) continue;
                const url = `https://graph.facebook.com/v21.0/${cand.phoneNumberId}/messages`;

                for (let i = 0; i < candidateComponentSets.length; i++) {
                    const components = candidateComponentSets[i];
                    const payload = {
                        messaging_product: 'whatsapp',
                        recipient_type: 'individual',
                        to: cleanPhone,
                        type: 'template',
                        template: {
                            name: templateName,
                            language: { code: langCode },
                            components
                        }
                    };

                    try {
                        const res = await axios.post(url, payload, {
                            headers: {
                                Authorization: `Bearer ${cand.accessToken}`,
                                'Content-Type': 'application/json'
                            },
                            timeout: 12000
                        });

                        const wamid = res.data?.messages?.[0]?.id || null;
                        logger.info(`[WhatsApp Meta API OTP Sent] Template '${templateName}' sent to ${maskPhoneForLog(cleanPhone)} (Payload Set ${i + 1}, source=${cand.source}). WAMID: ${wamid}`);
                        return { status: 'SENT', externalMessageId: wamid, provider: 'META', templateName };
                    } catch (metaErr) {
                        const httpStatus = metaErr.response?.status || metaErr.status || 0;
                        const metaErrObj = metaErr.response?.data?.error || {};
                        const metaCode = Number(metaErrObj.code || 0);
                        const errorDetail = metaErrObj.message || metaErr.message || '';
                        logger.warn(`[WhatsApp Meta API OTP Candidate ${i + 1} Failed] (source=${cand.source}, status=${httpStatus || 'ERR'}, code=${metaCode || 'N/A'}) ${errorDetail}`);

                        if (
                            [131031, 131042, 131026, 131056, 141006, 100].includes(metaCode) ||
                            ACCOUNT_OR_PHONE_META_ERROR_REGEX.test(errorDetail)
                        ) {
                            failedPhoneNumberIds.add(cand.phoneNumberId);
                        }

                        const isNonTemplateError =
                            [190, 131031, 131042, 131026, 131056, 141006, 100, 10, 200, 803, 132001].includes(metaCode) ||
                            /\b(190|131031|131042|131026|131056|141006|100)\b/.test(errorDetail) ||
                            httpStatus === 401 ||
                            httpStatus === 403 ||
                            (httpStatus >= 500 && httpStatus < 600) ||
                            ['ETIMEDOUT', 'ECONNABORTED', 'ECONNREFUSED', 'ENOTFOUND', 'ENETUNREACH'].includes(metaErr.code) ||
                            /timeout|Business Account locked|Invalid OAuth|Unsupported post request/i.test(errorDetail);

                        if (isNonTemplateError) {
                            break;
                        }
                    }
                }
            }
            return null;
        };

        const attemptMicroserviceOtp = async () => {
            if (microserviceAttempted) return null;
            microserviceAttempted = true;
            const serviceUrl = settings.serviceUrl || 'https://msg.target-kw.com';
            try {
                const res = await sendViaShipmentWhatsappMicroservice({
                    serviceUrl,
                    templateName,
                    language: langCode,
                    toPhone: cleanPhone,
                    variables: [String(otp)],
                    buttonUrlParam: String(otp),
                    apiKey: settings.apiKey || null
                });
                const resStatusUpper = String(res?.status || '').toUpperCase();
                if (!res || ['SKIPPED', 'FAILED'].includes(resStatusUpper)) {
                    logger.warn(`[WhatsApp OTP Microservice Non-Sent] Status=${resStatusUpper || 'EMPTY'}`);
                    return null;
                }
                logger.info(`[WhatsApp OTP Sent via Microservice] Message ID: ${res.messageId}`);
                return { ...res, provider: 'SHIPMENT_WHATSAPP', templateName };
            } catch (microErr) {
                logger.warn(`[WhatsApp OTP Microservice Error] ${microErr.message}`);
                return null;
            }
        };

        // 1. Primary provider dispatch
        if (provider === 'CHATWOOT') {
            const cwRes = await attemptChatwootOtp();
            if (cwRes) { await recordOtpOutcome(cwRes, 'CHATWOOT'); return cwRes; }
        } else if (provider === 'META') {
            const metaRes = await attemptDirectMetaOtp();
            if (metaRes) { await recordOtpOutcome(metaRes, 'META'); return metaRes; }
        } else if (provider === 'SHIPMENT_WHATSAPP' || provider === 'TARGET_MSG') {
            const microRes = await attemptMicroserviceOtp();
            if (microRes) { await recordOtpOutcome(microRes, 'SHIPMENT_WHATSAPP'); return microRes; }
        }

        // 2. Fallback chain across remaining template-capable providers
        if (fallbackProvider === 'CHATWOOT') {
            const cwFb = await attemptChatwootOtp();
            if (cwFb) { await recordOtpOutcome(cwFb, 'CHATWOOT'); return cwFb; }
        }

        const metaFb = await attemptDirectMetaOtp();
        if (metaFb) { await recordOtpOutcome(metaFb, 'META'); return metaFb; }

        if (!chatwootAttempted) {
            const cwRemaining = await attemptChatwootOtp();
            if (cwRemaining) { await recordOtpOutcome(cwRemaining, 'CHATWOOT'); return cwRemaining; }
        }

        const shouldTryMicroservice = [provider, fallbackProvider].some(
            candidate => candidate === 'SHIPMENT_WHATSAPP' || candidate === 'TARGET_MSG'
        );
        if (shouldTryMicroservice) {
            const microFb = await attemptMicroserviceOtp();
            if (microFb) { await recordOtpOutcome(microFb, 'SHIPMENT_WHATSAPP'); return microFb; }
        }

        if (otpLog?.id) {
            await whatsappDispatch.completeDispatchAttempt({
                notificationLogId: otpLog.id,
                status: 'FAILED',
                errorMessage: `Unable to send required WhatsApp authentication template '${templateName}'`
            }).catch(() => {});
        }

        // Evolution /sendText and free-text Chatwoot/direct sends are not approved OTP templates.
        throw new Error(`Unable to send required WhatsApp authentication template '${templateName}' with the configured template-capable provider`);
    }

    /**
     * Dispatch Pay-by-Link Request via WhatsApp API using Meta template 'payment_request_v1'
     */
    async sendPaymentLinkNotification({
        shipment,
        recipientPhone,
        recipientRole = 'sender',
        recipientName = null,
        paymentLink,
        amount,
        currency = 'KWD',
        operatorReason = null,
        actorId = null,
        actorName = null,
        confirmed = false,
        quietHoursExceptionRequested = false,
        hasQuietHoursBypassPermission = false,
        trigger = 'MANUAL_STAFF'
    }) {
        const formattedAmount = `${Number(amount || 0).toFixed(3)} ${currency}`;
        return await this.sendNotification({
            shipment,
            recipientRole,
            recipientPhone,
            recipientName,
            eventType: 'payment_link_ready',
            templateName: 'payment_request_v1',
            category: 'STAFF_ACTION',
            messageAction: 'manual_payment_request',
            operatorReason,
            actorId,
            actorName,
            confirmed,
            quietHoursExceptionRequested,
            hasQuietHoursBypassPermission,
            trigger: trigger || 'MANUAL_STAFF',
            customMessage: {
                paymentLink,
                amount: formattedAmount
            }
        });
    }

    /**
     * Request Location Pin from Consignee via WhatsApp API using Meta template 'location_request_v1'
     */
    async sendLocationRequestNotification({
        shipment,
        recipientPhone = null,
        recipientName = null,
        locationUrl = null,
        operatorReason = null,
        actorId = null,
        actorName = null,
        confirmed = false,
        quietHoursExceptionRequested = false,
        hasQuietHoursBypassPermission = false
    }) {
        const baseUrl = config.publicTrackingBaseUrl || config.frontendUrl || 'https://target-kw.com';
        const url = locationUrl || `${String(baseUrl).replace(/\/+$/, '')}/track/${encodeURIComponent(shipment.trackingNumber)}/location`;
        const receiver = whatsappPolicyEngine.resolveShipmentParties(shipment).receiver;
        const phone = recipientPhone || receiver.phone || shipment.destination?.phone;
        const name = recipientName || receiver.name || shipment.destination?.contactPerson || shipment.destination?.name;

        return await this.sendNotification({
            shipment,
            recipientRole: 'receiver',
            recipientPhone: phone,
            recipientName: name,
            eventType: 'location_request',
            templateName: 'location_request_v1',
            category: 'STAFF_ACTION',
            messageAction: 'location_request',
            operatorReason,
            actorId,
            actorName,
            confirmed,
            quietHoursExceptionRequested,
            hasQuietHoursBypassPermission,
            trigger: 'MANUAL',
            customMessage: {
                locationUrl: url
            }
        });
    }

    /**
     * Send Reverse Return & Paperwork Portal link to Consignee via WhatsApp API using Meta template 'return_portal_v1'
     */
    async sendReturnPortalNotification({
        shipment,
        recipientPhone = null,
        recipientName = null,
        returnUrl = null,
        operatorReason = null,
        actorId = null,
        actorName = null,
        confirmed = false,
        quietHoursExceptionRequested = false,
        hasQuietHoursBypassPermission = false
    }) {
        const baseUrl = config.publicTrackingBaseUrl || config.frontendUrl || 'https://target-kw.com';
        const url = returnUrl || `${String(baseUrl).replace(/\/+$/, '')}/returns/${encodeURIComponent(shipment.trackingNumber)}`;
        const receiver = whatsappPolicyEngine.resolveShipmentParties(shipment).receiver;
        const phone = recipientPhone || receiver.phone || shipment.destination?.phone;
        const name = recipientName || receiver.name || shipment.destination?.contactPerson || shipment.destination?.name;

        return await this.sendNotification({
            shipment,
            recipientRole: 'receiver',
            recipientPhone: phone,
            recipientName: name,
            eventType: 'return_portal',
            templateName: 'return_portal_v1',
            category: 'STAFF_ACTION',
            messageAction: 'return_portal',
            operatorReason,
            actorId,
            actorName,
            confirmed,
            quietHoursExceptionRequested,
            hasQuietHoursBypassPermission,
            trigger: 'MANUAL',
            customMessage: {
                returnUrl: url
            }
        });
    }

    /**
     * Initiate or restart a 24-hour customer conversation session via WhatsApp API using Meta template 'customer_inquiry_start'
     */
    async sendCustomerEngagementNotification({
        shipment,
        recipientPhone = null,
        recipientName = null,
        operatorReason = null,
        actorId = null,
        actorName = null,
        confirmed = false,
        quietHoursExceptionRequested = false,
        hasQuietHoursBypassPermission = false
    }) {
        const receiver = whatsappPolicyEngine.resolveShipmentParties(shipment).receiver;
        const phone = recipientPhone || receiver.phone || shipment.destination?.phone;
        const name = recipientName || receiver.name || shipment.destination?.contactPerson || shipment.destination?.name;

        return await this.sendNotification({
            shipment,
            recipientRole: 'receiver',
            recipientPhone: phone,
            recipientName: name,
            eventType: 'customer_engagement',
            templateName: 'customer_inquiry_start',
            category: 'SUPPORT',
            operatorReason,
            actorId,
            actorName,
            confirmed,
            quietHoursExceptionRequested,
            hasQuietHoursBypassPermission,
            trigger: 'MANUAL'
        });
    }
}

WhatsAppIntegrationService.prototype.buildMetaMessagePayload = buildMetaMessagePayload;
WhatsAppIntegrationService.prototype.sendViaShipmentWhatsappMicroservice = sendViaShipmentWhatsappMicroservice;

const serviceInstance = new WhatsAppIntegrationService();
serviceInstance.buildMetaMessagePayload = buildMetaMessagePayload;
serviceInstance.sendViaShipmentWhatsappMicroservice = sendViaShipmentWhatsappMicroservice;

module.exports = serviceInstance;
module.exports.sendViaShipmentWhatsappMicroservice = sendViaShipmentWhatsappMicroservice;
module.exports.buildMetaMessagePayload = buildMetaMessagePayload;
module.exports.resolveRecipientPhone = resolveRecipientPhone;
module.exports.isDevMode = isDevMode;
module.exports.DEV_SAFE_PHONE = DEV_SAFE_PHONE;
