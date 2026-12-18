const axios = require('axios');
const { prisma } = require('../config/database');
const config = require('../config/config');
const logger = require('../utils/logger');
const { STATUS_LABELS } = require('../constants/statusConstants');
const whatsappPolicyEngine = require('./whatsappPolicyEngine.service');
const whatsappDispatch = require('./whatsappDispatch.service');
const whatsappFallbackApproval = require('./whatsappFallbackApproval.service');
const {
    maskPhone: redactMaskPhone,
    redactOtpPayload,
    sanitizeErrorMessage
} = require('../utils/whatsappRedaction.util');
const {
    normalizeE164Phone,
    hashNormalizedPhone,
    phonesMatch,
    normalizePartyRole
} = require('../utils/phoneNormalization.util');

const PROVIDER = 'chatwoot';

const LIFECYCLE_EVENT_ALIASES = {
    shipment_booked: 'shipment_created',
    booked: 'shipment_created',
    shipment_verified: 'verified_and_dispatched',
    return_requested: 'rto_in_transit',
    exception: 'delivery_attempt'
};

function canonicalizeLifecycleEventType(eventType) {
    const clean = String(eventType || '').trim();
    if (!clean) return clean;
    const lower = clean.toLowerCase();
    return LIFECYCLE_EVENT_ALIASES[lower] || clean;
}

const EVENT_TARGETS = {
    shipment_created: ['sender'],
    shipment_booked: ['sender'],
    pickup_scheduled: ['sender'],
    received_at_hub: ['sender'],
    verified_and_dispatched: ['sender'],
    shipment_verified: ['sender'],
    payment_link_ready: ['sender'],
    payment_confirmed: ['sender'],
    on_hold_customs_issue: ['sender'],
    documents_needed: ['sender'],
    delivery_attempt: ['sender'],
    exception: ['sender'],
    out_for_delivery: ['sender'],
    delivered: ['sender'],
    rto_in_transit: ['sender'],
    return_requested: ['sender'],
    returned: ['sender']
};

const SHIPMENT_CONFIRMATION_EVENTS = new Set([
    'shipment_created',
    'shipment_booked',
    'new_shipment_created',
    'pickup_scheduled',
    'received_at_hub',
    'verified_and_dispatched',
    'shipment_verified',
    'on_hold_customs_issue',
    'documents_needed',
    'delivery_attempt',
    'exception',
    'out_for_delivery',
    'delivered',
    'rto_in_transit',
    'return_requested',
    'returned',
    'shipment_created_backfill'
]);

function selectNotificationTemplate(eventType, recipientRole, requestedTemplate = null) {
    if (recipientRole === 'sender' && SHIPMENT_CONFIRMATION_EVENTS.has(eventType)) {
        return 'shipment_confirmation_2';
    }
    return requestedTemplate || null;
}

const DEFAULT_EVENT_CONTENT = {
    shipment_created: 'Shipment Created',
    pickup_scheduled: 'Driver Scheduled for Pickup',
    received_at_hub: 'Received at Target Logistics Hub',
    verified_and_dispatched: 'Hub Verified & Dispatched to Carrier',
    payment_link_ready: 'Payment Request & Checkout Link',
    payment_confirmed: 'Payment Received & Verified',
    on_hold_customs_issue: 'On Hold / Customs Issue',
    documents_needed: 'Documents Needed',
    delivery_attempt: 'Delivery Attempt',
    out_for_delivery: 'Out for Delivery',
    delivered: 'Shipment Successfully Delivered',
    rto_in_transit: 'Return to Shipper (RTO) in Transit',
    returned: 'Parcel Returned to Shipper'
};

const CANONICAL_EVENT_TEMPLATES = {
    shipment_created: 'target_shipment_created',
    new_shipment_created: 'target_shipment_created',
    pickup_scheduled: 'target_pickup_scheduled',
    received_at_hub: 'target_received_at_hub',
    verified_and_dispatched: 'target_verified_dispatched',
    out_for_delivery: 'target_shipment_out_for_delivery',
    delivery_attempt: 'target_delivery_attempt',
    delivered: 'target_shipment_delivered',
    on_hold_customs_issue: 'target_customs_exception_hold',
    documents_needed: 'target_documents_needed',
    payment_link_ready: 'payment_request_v1',
    payment_confirmed: 'target_payment_confirmed',
    rto_in_transit: 'target_rto_in_transit',
    returned: 'target_shipment_returned',
    location_request: 'location_request_v1',
    customer_engagement: 'customer_inquiry_start',
    return_portal: 'return_portal_v1',
    auth_otp: 'otptargetlogin'
};

const APPROVED_META_TEMPLATES = new Set([
    ...Object.values(CANONICAL_EVENT_TEMPLATES || {}),
    'shipment_confirmation_2',
    'new_shipment_created',
    'pickup_alert_v1',
    'target_customs_hold',
    'target_out_for_delivery',
    'shipment_tracking_quick',
    'account_statement_v1',
    'invoice_notification_v1',
    'hello_world'
]);

function getTemplateLanguage(templateName, userLang = 'en') {
    if (userLang === 'ar') return 'ar';
    if (templateName && templateName.startsWith('target_')) return 'en_US';
    if (templateName === 'otptargetlogin') return 'en_US';
    if (templateName === 'shipment_tracking_quick') return 'en_GB';
    if (templateName === 'shipment_confirmation_2' || templateName === 'hello_world') return 'en_US';
    return 'en';
}

function formatProcessedParams(params) {
    if (!params) return {};
    if (typeof params === 'object' && !Array.isArray(params)) {
        return params;
    }
    const bodyHash = {};
    if (Array.isArray(params)) {
        params.forEach((val, idx) => {
            bodyHash[String(idx + 1)] = String(val ?? '');
        });
    }
    return {
        body: bodyHash,
        ...bodyHash
    };
}

const IS_PLACEHOLDER_TOKEN_REGEX = /^(replace-with|your[_-]?token|your_real|example|token|placeholder|changeme)/i;

function isPlaceholderToken(token) {
    if (!token || typeof token !== 'string') return true;
    const trimmed = token.trim();
    if (!trimmed) return true;
    return IS_PLACEHOLDER_TOKEN_REGEX.test(trimmed);
}

let cachedDbCredentials = {
    token: null,
    inboxId: null,
    expectedSenderInboxId: null,
    expectedSenderId: null,
    expectedSenderPhone: null,
    accountId: null,
    baseUrl: null,
    dbEnabled: null,
    expiresAt: 0
};

let cachedInboxTemplates = {
    inboxId: null,
    templates: null,
    cachedAt: null,
    expiresAt: 0
};

let cachedInboxMetaConfig = {
    inboxId: null,
    config: null,
    expiresAt: 0
};

function extractInboxMetaConfig(inbox) {
    const pc = inbox?.provider_config || {};
    const phoneNumberId = pc.phone_number_id || inbox?.phone_number_id || null;
    const businessAccountId = pc.business_account_id || inbox?.business_account_id || null;
    const apiKey = pc.api_key || pc.access_token || null;
    if (!phoneNumberId && !businessAccountId && !apiKey) return null;
    return {
        phoneNumberId: phoneNumberId ? String(phoneNumberId).trim() : null,
        businessAccountId: businessAccountId ? String(businessAccountId).trim() : null,
        apiKey: apiKey ? String(apiKey).trim() : null
    };
}

function resolveShipmentInvoiceReference(shipment, trackingNumber) {
    const documents = shipment?.documents && typeof shipment.documents === 'object' ? shipment.documents : {};
    const customsInvoice = shipment?.customsInvoice && typeof shipment.customsInvoice === 'object'
        ? shipment.customsInvoice
        : (shipment?.origin?.customsInvoice && typeof shipment.origin.customsInvoice === 'object'
            ? shipment.origin.customsInvoice
            : {});
    const billId = documents.phenixBillId || shipment?.phenixBillId;
    const receiptNo = documents.phenixReceiptNo || shipment?.phenixReceiptNo;

    if (billId && receiptNo) return `Bill #${billId} (Receipt #${receiptNo})`;
    if (billId) return `Bill #${billId}`;
    if (receiptNo) return `Receipt #${receiptNo}`;

    const invoice = documents.invoiceNumber || customsInvoice.invoiceNumber ||
        documents.commercialInvoiceNumber || documents.customsInvoiceNumber || shipment?.invoiceNumber;
    return invoice && String(invoice).trim() ? String(invoice).trim() : String(trackingNumber || 'TRG-SHIPMENT');
}

function buildApprovedTemplateContent(templateName, context, templateParams) {
    if (templateName !== 'shipment_confirmation_2') return null;
    const [invoice, date, receiverName, receiverPhone, trackingLink] = templateParams.parameters;
    return [
        'Thank you for choosing us.',
        '',
        `Invoice: ${invoice}`,
        `Date: ${date}`,
        '',
        `Receiver Name: ${receiverName}`,
        `Receiver Tel: ${receiverPhone}`,
        '',
        `Track Order: ${trackingLink}`,
        '',
        'Target Logistics',
        'www.target-kw.com | www.instagram.com/u_target'
    ].join('\n');
}

function countTemplatePlaceholders(text) {
    if (!text || typeof text !== 'string') return 0;
    const matches = text.match(/\{\{\s*(\d+)\s*\}\}/g);
    if (!matches || matches.length === 0) return 0;
    let maxIdx = 0;
    for (const m of matches) {
        const num = Number(m.replace(/[^\d]/g, ''));
        if (Number.isFinite(num) && num > maxIdx) maxIdx = num;
    }
    return maxIdx;
}

function extractPlaceholderIndices(text) {
    if (!text || typeof text !== 'string') return [];
    const indices = new Set();
    const regex = /\{\{\s*(\d+)\s*\}\}/g;
    let match;
    while ((match = regex.exec(text)) !== null) {
        const num = Number(match[1]);
        if (Number.isFinite(num) && num > 0) indices.add(num);
    }
    return Array.from(indices).sort((a, b) => a - b);
}

const HINT_DEFAULT_LABELS = {
    contact: 'Contact Name',
    tracking: 'Tracking Number',
    amount: 'Amount Due',
    paymentUrl: 'Payment Link',
    locationUrl: 'Location Link',
    trackingUrl: 'Tracking Link',
    destination: 'Destination / Route',
    date: 'Date / Time',
    text: 'Value'
};

const HINT_DEFAULT_KEYS = {
    contact: 'recipientName',
    tracking: 'trackingNumber',
    amount: 'amountDue',
    paymentUrl: 'paymentUrl',
    locationUrl: 'locationUrl',
    trackingUrl: 'trackingUrl',
    destination: 'destination',
    date: 'date',
    text: 'text'
};

function inferFieldHintFromText(text, index, slotKind = 'body', templateName = '', catalogSlot = null) {
    if (slotKind === 'button') {
        const combined = `${text || ''} ${templateName || ''}`.toLowerCase();
        if (/pay|payment|checkout/.test(combined)) return 'paymentUrl';
        if (/location|pin|gps|map/.test(combined)) return 'locationUrl';
        if (/track|receipt|return/.test(combined)) return 'trackingUrl';
        if (catalogSlot?.defaultSource === 'shipment.locationUrl') return 'locationUrl';
        if (catalogSlot?.defaultSource === 'shipment.publicPaymentLink') return 'paymentUrl';
        return 'trackingUrl';
    }

    const tokenRegex = new RegExp(`\\{\\{\\s*${index}\\s*\\}\\}`);
    const lines = String(text || '').split(/\r?\n/);
    const matchingLine = lines.find(line => tokenRegex.test(line)) || '';
    const lineLower = matchingLine.toLowerCase();
    const tplLower = String(templateName || '').toLowerCase();

    if (slotKind === 'header') {
        if (/amount|kwd|due|cod/.test(lineLower)) return 'amount';
        if (/hello|hi|dear|name|customer/.test(lineLower)) return 'contact';
        if (/date|time|window/.test(lineLower)) return 'date';
        if (/destination|city|route/.test(lineLower)) return 'destination';
        return 'tracking';
    }

    // Check explicit URL/link intents first so "Track Order: {{5}}" or "Payment link: {{4}}" don't get misclassified as plain tracking
    if (/\/pay\/|(payment|pay|checkout)\s*(link|url)/.test(lineLower)) return 'paymentUrl';
    if (/\/location|(location|pin|gps|map)\s*(link|url)/.test(lineLower)) return 'locationUrl';
    if (/\/track\/|track\s*order|(track|tracking)\s*(link|url)/.test(lineLower)) return 'trackingUrl';
    if (/https?:\/\/\S*$/.test(lineLower.split(tokenRegex)[0] || '')) {
        if (/pay/.test(lineLower)) return 'paymentUrl';
        if (/location/.test(lineLower)) return 'locationUrl';
        return 'trackingUrl';
    }

    if (/(amount|kwd|cod|due|balance|price|fee|settled|total)/.test(lineLower)) return 'amount';
    if (/(tracking|shipment|parcel|order|awb|pickup\s*ref|invoice|bill|reference|رقم التتبع)/.test(lineLower)) return 'tracking';
    if (/(hello|hi|dear|customer|consignee|recipient|shipper|name|received\s*by|signee|customer\s*care|agent|team|مرحباً|عزيزي)/.test(lineLower)) return 'contact';
    if (/(destination|city|area|address|route|facility|location|خط السير)/.test(lineLower)) return 'destination';
    if (/(date|time|window|deadline|timestamp|delivered|arrival|eta|estimated|scheduled|valid\s*until|موعد)/.test(lineLower)) return 'date';

    // Secondary inference from catalog defaultSource if live line was ambiguous
    const src = String(catalogSlot?.defaultSource || '');
    if (src === 'shipment.publicPaymentLink') return 'paymentUrl';
    if (src === 'shipment.locationUrl') return 'locationUrl';
    if (src === 'shipment.publicTrackingLink') return 'trackingUrl';
    if (src === 'shipment.amountDue' || src === 'shipment.amountSettled' || src === 'billing.amount') return 'amount';
    if (src === 'shipment.trackingNumber' || src === 'shipment.invoiceReference' || src === 'shipment.pickupReference' || src === 'shipment.carrierAwb') return 'tracking';
    if (src.endsWith('.name') || src === 'support.teamName' || src === 'shipment.driverName' || src === 'shipment.podRecipientName') return 'contact';
    if (src === 'shipment.route' || src === 'shipment.destinationCity' || src === 'shipment.deliveryLocation' || src === 'receiver.cityArea' || src === 'shipment.pickupAddress') return 'destination';
    if (src.includes('Date') || src.includes('Window') || src.includes('Timestamp') || src.includes('Delivery') || src.includes('Deadline') || src.includes('Arrival')) return 'date';
    if (/location/.test(tplLower) && /link|url/.test(String(text || '').toLowerCase())) return 'locationUrl';

    return 'text';
}

function inferTemplateFieldMeta(text, index, slotKind, templateName, catalogSlot = null) {
    const hint = inferFieldHintFromText(text, index, slotKind, templateName, catalogSlot);
    const key = catalogSlot?.key || `${HINT_DEFAULT_KEYS[hint] || 'field'}_${index}`;
    const label = catalogSlot?.label || `${HINT_DEFAULT_LABELS[hint] || 'Field'} (${index})`;
    return {
        index,
        key,
        label,
        placeholder: `{{${index}}}`,
        hint
    };
}

function normalizeInboxTemplate(tpl, catalogContract = null) {
    if (!tpl || !tpl.name) return null;
    const components = Array.isArray(tpl.components) ? tpl.components : [];
    const headerComp = components.find(c => String(c?.type || '').toUpperCase() === 'HEADER');
    const bodyComp = components.find(c => String(c?.type || '').toUpperCase() === 'BODY');
    const footerComp = components.find(c => String(c?.type || '').toUpperCase() === 'FOOTER');
    const buttonsComp = components.find(c => String(c?.type || '').toUpperCase() === 'BUTTONS');

    const headerFormat = String(headerComp?.format || 'TEXT').toUpperCase();
    const headerText = (headerComp && headerFormat === 'TEXT' && typeof headerComp.text === 'string')
        ? headerComp.text
        : (typeof tpl.headerText === 'string' ? tpl.headerText : null);
    const bodyText = (bodyComp && typeof bodyComp.text === 'string')
        ? bodyComp.text
        : (typeof tpl.bodyText === 'string' ? tpl.bodyText : (typeof tpl.body === 'string' ? tpl.body : ''));
    const footerText = (footerComp && typeof footerComp.text === 'string')
        ? footerComp.text
        : (typeof tpl.footerText === 'string' ? tpl.footerText : null);

    const catalogHeaderSlots = Array.isArray(catalogContract?.headerVariables) ? catalogContract.headerVariables : [];
    const catalogBodySlots = Array.isArray(catalogContract?.requiredVariables) ? catalogContract.requiredVariables : [];
    const catalogButtons = Array.isArray(catalogContract?.buttons) ? catalogContract.buttons : [];

    const headerIndices = extractPlaceholderIndices(headerText);
    const headerFields = headerIndices.map(idx => {
        const catSlot = catalogHeaderSlots.length === headerIndices.length
            ? catalogHeaderSlots.find(v => Number(v.index) === idx)
            : null;
        return inferTemplateFieldMeta(headerText, idx, 'header', tpl.name, catSlot);
    });

    const bodyIndices = extractPlaceholderIndices(bodyText);
    const bodyFields = bodyIndices.map(idx => {
        const catSlot = catalogBodySlots.length === bodyIndices.length
            ? catalogBodySlots.find(v => Number(v.index) === idx)
            : null;
        return inferTemplateFieldMeta(bodyText, idx, 'body', tpl.name, catSlot);
    });

    const buttonFields = [];
    const rawButtons = Array.isArray(buttonsComp?.buttons) ? buttonsComp.buttons : [];
    rawButtons.forEach((btn, btnIdx) => {
        if (String(btn?.type || '').toUpperCase() === 'URL' && typeof btn.url === 'string' && /\{\{\s*\d+\s*\}\}/.test(btn.url)) {
            const catBtn = catalogButtons[btnIdx] || catalogButtons.find(b => String(b?.type || '').toUpperCase() === 'URL') || null;
            const hint = inferFieldHintFromText(`${btn.url} ${btn.text || ''}`, 1, 'button', tpl.name, catBtn);
            buttonFields.push({
                index: 1,
                buttonIndex: btnIdx,
                subType: 'url',
                text: btn.text || 'Open Link',
                url: btn.url,
                key: HINT_DEFAULT_KEYS[hint] || `button_${btnIdx + 1}`,
                label: btn.text ? `${btn.text} URL` : (HINT_DEFAULT_LABELS[hint] || 'Button URL'),
                hint
            });
        }
    });

    return {
        name: String(tpl.name),
        language: String(tpl.language || 'en_US'),
        category: String(tpl.category || 'UTILITY').toUpperCase(),
        status: String(tpl.status || 'APPROVED').toUpperCase(),
        headerText,
        bodyText,
        footerText,
        headerFields,
        bodyFields,
        buttonFields,
        components
    };
}

function normalizeCatalogTemplate(catalogTpl) {
    if (!catalogTpl || !catalogTpl.name) return null;
    const lang = Array.isArray(catalogTpl.languages) && catalogTpl.languages.length > 0
        ? catalogTpl.languages[0]
        : 'en_US';
    const bodyText = catalogTpl.body?.[lang] || catalogTpl.body?.en_US || Object.values(catalogTpl.body || {})[0] || '';
    const hasHeader = Array.isArray(catalogTpl.headerVariables) && catalogTpl.headerVariables.length > 0;
    const headerText = hasHeader ? (catalogTpl.headerText || '{{1}}') : null;
    const components = [];
    if (headerText) {
        components.push({ type: 'HEADER', format: 'TEXT', text: headerText });
    }
    components.push({ type: 'BODY', text: bodyText });
    if (Array.isArray(catalogTpl.buttons) && catalogTpl.buttons.length > 0) {
        components.push({
            type: 'BUTTONS',
            buttons: catalogTpl.buttons.map(b => ({ ...b }))
        });
    }
    return normalizeInboxTemplate({
        name: catalogTpl.name,
        language: lang,
        category: catalogTpl.category || 'UTILITY',
        status: catalogTpl.status || 'APPROVED',
        components
    }, catalogTpl);
}

function renderNormalizedTemplateContent(normalizedTemplate, processedParams = {}) {
    if (!normalizedTemplate) return '';
    const parts = [];
    const substitute = (text, map) => {
        if (!text) return '';
        let out = String(text);
        if (map && typeof map === 'object') {
            for (const [k, v] of Object.entries(map)) {
                out = out.replace(new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, 'g'), String(v ?? ''));
            }
        }
        return out;
    };

    if (normalizedTemplate.headerText) {
        parts.push(substitute(normalizedTemplate.headerText, processedParams.header));
    }
    if (normalizedTemplate.bodyText) {
        parts.push(substitute(normalizedTemplate.bodyText, processedParams.body));
    }
    if (normalizedTemplate.footerText) {
        parts.push(normalizedTemplate.footerText);
    }
    return parts.filter(Boolean).join('\n\n').trim() || `[Meta Template: ${normalizedTemplate.name}]`;
}

function adaptTemplateParamsToInboxSchema(templateName, inboxTemplate, {
    headerValue = null,
    bodyValues = [],
    defaultBodyCount = null,
    buttonUrlValue = null,
    includeDefaultButton = false,
    defaultLanguage = 'en_US',
    defaultCategory = 'UTILITY'
}) {
    const language = inboxTemplate?.language || defaultLanguage;
    const category = inboxTemplate?.category || defaultCategory;
    const components = Array.isArray(inboxTemplate?.components) ? inboxTemplate.components : null;

    const processedParams = {};
    let bodyCount = defaultBodyCount || bodyValues.length;

    if (components) {
        const headerComp = components.find((c) => String(c?.type || '').toUpperCase() === 'HEADER');
        if (headerComp && String(headerComp.format || 'TEXT').toUpperCase() === 'TEXT' && countTemplatePlaceholders(headerComp.text) > 0 && headerValue) {
            processedParams.header = { '1': String(headerValue) };
        }

        const bodyComp = components.find((c) => String(c?.type || '').toUpperCase() === 'BODY');
        const schemaBodyCount = bodyComp ? countTemplatePlaceholders(bodyComp.text) : 0;
        if (schemaBodyCount > 0) {
            bodyCount = schemaBodyCount;
        } else if (bodyComp) {
            bodyCount = 0;
        }

        const buttonsComp = components.find((c) => String(c?.type || '').toUpperCase() === 'BUTTONS');
        const dynamicButtons = [];
        if (buttonsComp && Array.isArray(buttonsComp.buttons)) {
            buttonsComp.buttons.forEach((btn) => {
                if (String(btn?.type || '').toUpperCase() === 'URL' && typeof btn.url === 'string' && /\{\{\s*1\s*\}\}/.test(btn.url)) {
                    const prefix = btn.url.split(/\{\{\s*1\s*\}\}/)[0] || '';
                    let param = String(buttonUrlValue || '');
                    if (prefix && param.startsWith(prefix)) {
                        param = param.slice(prefix.length);
                    }
                    dynamicButtons.push({ type: 'url', parameter: param });
                }
            });
        }
        if (dynamicButtons.length > 0) {
            processedParams.buttons = dynamicButtons;
        }
    } else {
        if (headerValue) {
            processedParams.header = { '1': String(headerValue) };
        }
        if (includeDefaultButton && buttonUrlValue) {
            processedParams.buttons = [{ type: 'url', parameter: String(buttonUrlValue) }];
        }
    }

    const finalBodyValues = [];
    if (bodyCount > 0) {
        const bodyObj = {};
        for (let i = 0; i < bodyCount; i += 1) {
            const val = bodyValues[i] !== undefined && bodyValues[i] !== null ? String(bodyValues[i]) : '';
            bodyObj[String(i + 1)] = val;
            finalBodyValues.push(val);
        }
        processedParams.body = bodyObj;
    }

    return {
        name: templateName,
        category,
        language,
        processed_params: processedParams,
        parameters: finalBodyValues
    };
}

function buildSyncedTemplatePayload(templateName, eventType, context, target, customMessage = null, inboxTemplate = null) {
    const routeLine = [context.origin, context.destination].filter(Boolean).join(' \u2192 ') || 'Kuwait City, KW \u2192 Destination';
    const estDelivery = context.estimatedDeliveryDisplay || 'Scheduled';
    const statusLabel = DEFAULT_EVENT_CONTENT[eventType] || context.currentStatus || eventType || 'Shipment Update';
    const updatedAt = context.currentStatusDatetimeDisplay || formatDisplayDate(new Date(), true);
    const trackingLink = context.publicTrackingLink || `https://target-kw.com/track/${context.trackingNumber}`;
    const displayTracking = String(context.trackingNumber || 'TRG-SHIPMENT');

    if (templateName === 'payment_request_v1') {
        const recipientName = target?.name || context.recipientName || 'Valued Customer';
        const amountDue = customMessage?.amount || context.amountDue || '0.000 KWD';
        const paymentLink = customMessage?.paymentLink || context.publicPaymentLink || `https://target-kw.com/pay/${encodeURIComponent(displayTracking)}`;
        return adaptTemplateParamsToInboxSchema('payment_request_v1', inboxTemplate, {
            headerValue: null,
            bodyValues: [recipientName, displayTracking, amountDue, paymentLink],
            defaultBodyCount: 4,
            buttonUrlValue: paymentLink,
            includeDefaultButton: false,
            defaultLanguage: 'en',
            defaultCategory: 'UTILITY'
        });
    }

    if (templateName === 'location_request_v1') {
        const recipientName = target?.name || context.recipientName || 'Valued Consignee';
        const locationUrl = customMessage?.locationUrl || context.locationUrl || `${trackingLink}/location`;
        return adaptTemplateParamsToInboxSchema('location_request_v1', inboxTemplate, {
            headerValue: displayTracking,
            bodyValues: [recipientName, displayTracking, locationUrl],
            defaultBodyCount: 3,
            buttonUrlValue: locationUrl,
            includeDefaultButton: false,
            defaultLanguage: 'en_US',
            defaultCategory: 'UTILITY'
        });
    }

    if (templateName === 'return_portal_v1') {
        const recipientName = target?.name || context.recipientName || 'Valued Customer';
        const returnUrl = customMessage?.returnUrl || context.returnUrl || `https://target-kw.com/returns/${encodeURIComponent(displayTracking)}`;
        return adaptTemplateParamsToInboxSchema('return_portal_v1', inboxTemplate, {
            headerValue: displayTracking,
            bodyValues: [recipientName, displayTracking, returnUrl],
            defaultBodyCount: 3,
            buttonUrlValue: returnUrl,
            includeDefaultButton: false,
            defaultLanguage: 'en_US',
            defaultCategory: 'UTILITY'
        });
    }

    if (templateName === 'shipment_confirmation_2') {
        const dateOnly = context.shipmentDateDisplay || formatDisplayDate(context.currentStatusDatetime || new Date(), false) || formatDisplayDate(new Date(), false);
        const receiverName = context.receiverName || '[receiver name]';
        const receiverPhone = context.receiverPhone
            ? String(context.receiverPhone).replace(/\D/g, '')
            : '[receiver telephone]';
        const invoiceRef = customMessage?.invoiceNumber || context.invoiceReference || displayTracking;
        return {
            name: 'shipment_confirmation_2',
            category: 'UTILITY',
            language: 'en_US',
            processed_params: {
                header: { '1': displayTracking },
                body: {
                    '1': String(invoiceRef),
                    '2': String(dateOnly),
                    '3': String(receiverName),
                    '4': String(receiverPhone),
                    '5': String(trackingLink)
                }
            },
            parameters: [
                String(invoiceRef),
                String(dateOnly),
                String(receiverName),
                String(receiverPhone),
                String(trackingLink)
            ]
        };
    }

    if (templateName === 'shipment_tracking_quick') {
        const dateOnly = formatDisplayDate(context.currentStatusDatetime || new Date(), false) || formatDisplayDate(new Date(), false);
        const receiverName = target?.name || 'Valued Customer';
        const receiverPhone = String(target?.phone || '').replace(/\D/g, '') || '96500000000';
        const invoiceRef = customMessage?.invoiceNumber || displayTracking;
        return {
            name: 'shipment_tracking_quick',
            category: 'UTILITY',
            language: 'en_GB',
            processed_params: {
                body: {
                    '1': String(invoiceRef),
                    '2': String(dateOnly),
                    '3': displayTracking,
                    '4': String(receiverName),
                    '5': String(receiverPhone),
                    '6': String(trackingLink)
                }
            },
            parameters: [
                String(invoiceRef),
                String(dateOnly),
                displayTracking,
                String(receiverName),
                String(receiverPhone),
                String(trackingLink)
            ]
        };
    }

    // Default to new_shipment_created structure (1 header + 5 body variables)
    const effectiveLink = (eventType === 'payment_link_ready' && context.publicPaymentLink)
        ? context.publicPaymentLink
        : trackingLink;
    const effectiveStatus = (eventType === 'payment_link_ready' && context.amountDue)
        ? `${statusLabel} (${context.amountDue})`
        : statusLabel;

    return {
        name: 'new_shipment_created',
        category: 'UTILITY',
        language: 'en',
        processed_params: {
            header: { '1': displayTracking },
            body: {
                '1': String(routeLine),
                '2': String(estDelivery),
                '3': String(effectiveStatus),
                '4': String(updatedAt),
                '5': String(effectiveLink)
            }
        },
        parameters: [
            String(routeLine),
            String(estDelivery),
            String(effectiveStatus),
            String(updatedAt),
            String(effectiveLink)
        ]
    };
}

function getChatwootConfig() {
    const chatwoot = config.chatwoot || {};
    const rawBaseUrl = trimTrailingSlash(cachedDbCredentials.baseUrl || chatwoot.baseUrl);
    const baseUrl = (!rawBaseUrl || rawBaseUrl.includes('chatwoot.example.com'))
        ? 'https://inbox.mawthook.io'
        : rawBaseUrl;
    const rawToken = !isPlaceholderToken(cachedDbCredentials.token)
        ? cachedDbCredentials.token
        : (!isPlaceholderToken(chatwoot.apiAccessToken)
            ? chatwoot.apiAccessToken
            : (cachedDbCredentials.token || chatwoot.apiAccessToken));
    let accountId = String(cachedDbCredentials.accountId || chatwoot.accountId || '1').trim() || '1';
    // Bind strictly to expectedSenderInboxId / chatwootInboxId / env inboxId; NEVER fall back to locked Inbox '1'.
    const rawInboxId = cachedDbCredentials.expectedSenderInboxId
        || cachedDbCredentials.inboxId
        || chatwoot.inboxId
        || '';
    let inboxId = String(rawInboxId).trim() || null;
    // On inbox.mawthook.io, both WhatsApp channels live under Account 1 (Inbox 1 and Inbox 2).
    // If an admin entered Account 2 in the UI intending the second WhatsApp channel, map to Account 1 / Inbox 2.
    if (baseUrl.includes('inbox.mawthook.io') && accountId === '2' && inboxId === '1') {
        accountId = '1';
        inboxId = '2';
    }
    const enabled = cachedDbCredentials.dbEnabled === false ? false : (chatwoot.enabled === true);
    return {
        enabled,
        baseUrl,
        accountId,
        inboxId,
        expectedSenderId: cachedDbCredentials.expectedSenderId || null,
        expectedSenderPhone: cachedDbCredentials.expectedSenderPhone || null,
        apiAccessToken: rawToken,
        allowPlainTextFallback: chatwoot.allowPlainTextFallback !== false,
        templateConfig: chatwoot.templateConfig || {}
    };
}

function trimTrailingSlash(value) {
    return value ? String(value).replace(/\/+$/, '') : value;
}

function normalizePhone(phone, dialCode = null) {
    return normalizeE164Phone(phone, dialCode || '965');
}

function maskPhone(phone, dialCode = null) {
    const normalized = normalizePhone(phone, dialCode);
    if (!normalized || normalized.length <= 6) return '***';
    return `${normalized.slice(0, 3)}***${normalized.slice(-3)}`;
}

function compactObject(obj) {
    return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined && value !== null && value !== ''));
}

function slugify(text) {
    if (!text) return '';
    return String(text)
        .toLowerCase()
        .trim()
        .replace(/[^\w\s-]/g, '')
        .replace(/[\s_-]+/g, '_')
        .replace(/^-+|-+$/g, '');
}

function resolveUpgradedRole(existingRole, incomingRole) {
    const validRoles = ['sender', 'receiver', 'both'];
    const existing = existingRole ? String(existingRole).toLowerCase().trim() : '';
    const incoming = incomingRole ? String(incomingRole).toLowerCase().trim() : '';

    if (existing === 'both' || incoming === 'both') return 'both';
    if (
        (existing === 'sender' && incoming === 'receiver') ||
        (existing === 'receiver' && incoming === 'sender')
    ) {
        return 'both';
    }

    const isExistingValid = validRoles.includes(existing);
    const isIncomingValid = validRoles.includes(incoming);

    if (isExistingValid && isIncomingValid) {
        return existing;
    }
    if (!isExistingValid && isIncomingValid) {
        return incoming;
    }
    if (isExistingValid && !isIncomingValid) {
        return existing;
    }
    return 'receiver';
}

function getPersonFromShipment(shipment, role) {
    const normalizedRole = String(role || '').toLowerCase();
    const isSender = normalizedRole === 'sender' || normalizedRole === 'shipper' || normalizedRole === 'merchant';
    const parties = whatsappPolicyEngine.resolveShipmentParties(shipment);
    const party = isSender ? parties.shipper : parties.receiver;
    const source = isSender
        ? (shipment?.origin || shipment?.customer || {})
        : (shipment?.destination || {});
    return {
        role,
        name: party.name || null,
        email: source.email || (isSender ? (shipment?.customer?.email || shipment?.user?.email) : null),
        countryCode: party.countryCode || source.phoneCountryCode || null,
        phone: party.phone || null,
        raw: source
    };
}

function formatDateTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toISOString();
}

function formatDisplayDate(value, includeTime = false) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';

    const options = includeTime
        ? { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }
        : { day: 'numeric', month: 'long', year: 'numeric' };

    return new Intl.DateTimeFormat('en-GB', options)
        .format(date)
        .replace(',', '')
        .replace(/\b(am|pm)\b/g, (value) => value.toUpperCase());
}

function locationLabel(location) {
    if (!location) return '';
    const city = location.city;
    const country = location.countryCode || location.country;
    if (city && country) return `${city}, ${country}`;

    return [
        location.city,
        location.state,
        location.countryCode || location.country,
    ].filter(Boolean).join(', ') || location.formattedAddress || '';
}

function buildPublicTrackingLink(trackingNumber) {
    const baseUrl = trimTrailingSlash(config.publicTrackingBaseUrl || config.frontendUrl);
    return `${baseUrl}/track/${encodeURIComponent(trackingNumber)}`;
}

function buildPublicPaymentLink(trackingNumber) {
    const baseUrl = trimTrailingSlash(config.publicTrackingBaseUrl || config.frontendUrl);
    return `${baseUrl}/pay/${encodeURIComponent(trackingNumber)}`;
}

function buildSupportWhatsappLink(trackingNumber) {
    const phone = String(config.supportWhatsappPhone || '').replace(/\D/g, '');
    if (!phone) return '';
    const text = encodeURIComponent(`Hi, I want to ask about my shipment ${trackingNumber}`);
    return `https://wa.me/${phone}?text=${text}`;
}

function latestStatusEntry(shipment) {
    const history = Array.isArray(shipment.history) ? shipment.history : [];
    return history.length ? history[history.length - 1] : null;
}

function buildShipmentNotificationContext(shipment) {
    const latest = latestStatusEntry(shipment);
    const status = shipment.status || latest?.status || 'unknown';
    const carrierCode = shipment.carrierCode || 'DGR';
    const carrierName = carrierCode === 'DGR' ? 'DHL' : carrierCode;
    const statusDatetime = latest?.timestamp || shipment.updatedAt || shipment.createdAt;

    const price = Number(shipment.remainingBalance || shipment.price || 0);
    const currency = shipment.currency || 'KWD';
    const formattedAmount = `${price.toFixed(3)} ${currency}`;

    const codNum = Number(shipment.codAmount || 0);
    const codCurrency = shipment.codCurrency || currency;
    const codFormatted = `${codNum.toFixed(3)} ${codCurrency}`;
    const parties = whatsappPolicyEngine.resolveShipmentParties(shipment);
    const receiverName = parties.receiver.name || '';
    const receiverPhone = parties.receiver.phone || '';

    return {
        shipmentId: shipment.id,
        trackingNumber: shipment.trackingNumber,
        invoiceReference: resolveShipmentInvoiceReference(shipment, shipment.trackingNumber),
        shipmentDateDisplay: formatDisplayDate(shipment.createdAt || statusDatetime, false),
        receiverName,
        receiverPhone,
        carrierCode,
        carrierName,
        carrierDisplayName: carrierCode === 'DGR' || carrierCode === 'DHL' ? 'DHL Express' : carrierName,
        origin: locationLabel(shipment.origin),
        destination: locationLabel(shipment.destination),
        estimatedDeliveryDate: formatDateTime(shipment.estimatedDelivery),
        estimatedDeliveryDisplay: formatDisplayDate(shipment.estimatedDelivery),
        currentStatus: STATUS_LABELS[status] || String(status).replace(/_/g, ' '),
        currentStatusRaw: status,
        currentStatusDatetime: formatDateTime(statusDatetime),
        currentStatusDatetimeDisplay: formatDisplayDate(statusDatetime, true),
        publicTrackingLink: buildPublicTrackingLink(shipment.trackingNumber),
        publicPaymentLink: buildPublicPaymentLink(shipment.trackingNumber),
        amountDue: formattedAmount,
        codAmount: codFormatted,
        codAmountRaw: codNum,
        codStatus: shipment.codStatus || null,
        currency,
        isPaid: Boolean(shipment.paid),
        organization: shipment.organization || null,
        organizationId: shipment.organizationId || shipment.organization?.id || null,
        organizationName: shipment.organization?.name || null,
        supportWhatsappLink: buildSupportWhatsappLink(shipment.trackingNumber),
        supportInstruction: 'Reply to this WhatsApp message for shipment support.',
        latestDescription: latest?.description || ''
    };
}

function getNotificationTargets(eventType, shipment, recipientRole = null) {
    const roles = recipientRole ? [recipientRole] : (EVENT_TARGETS[eventType] || []);
    return roles
        .map(role => getPersonFromShipment(shipment, role))
        .filter(target => target.phone);
}

function mapStatusToNotificationEvent(status, description = '') {
    const normalizedStatus = String(status || '').toLowerCase().trim();
    const text = String(description || '').toLowerCase();

    if (normalizedStatus === 'booked' || normalizedStatus === 'shipment_booked') return 'shipment_created';
    if (normalizedStatus === 'received_at_hub') return 'received_at_hub';
    if (normalizedStatus === 'verified' || normalizedStatus === 'shipment_verified') return 'verified_and_dispatched';
    if (normalizedStatus === 'out_for_delivery') return 'out_for_delivery';
    if (normalizedStatus === 'delivered') return 'delivered';
    if (normalizedStatus === 'rto_in_transit' || normalizedStatus === 'return_requested') return 'rto_in_transit';
    if (normalizedStatus === 'returned') return 'returned';
    if (normalizedStatus === 'ready_for_pickup') return 'pickup_scheduled';
    if (normalizedStatus === 'exception' && /customs|clearance|hold/.test(text)) return 'on_hold_customs_issue';
    if (normalizedStatus === 'exception' && /document|invoice|paperwork|kyc/.test(text)) return 'documents_needed';
    if (normalizedStatus === 'exception' && /attempt|unavailable|no answer|failed delivery/.test(text)) return 'delivery_attempt';
    if (normalizedStatus === 'exception') return 'delivery_attempt';
    return null;
}

function buildTemplateParameters(context, target) {
    return [
        context.trackingNumber,
        `${context.carrierName} / ${context.carrierCode}`,
        `${context.origin} \u2192 ${context.destination}`,
        context.estimatedDeliveryDisplay || 'Not available',
        context.currentStatus,
        context.currentStatusDatetimeDisplay || formatDisplayDate(new Date(), true),
        context.publicTrackingLink,
        context.publicPaymentLink || context.publicTrackingLink,
        target.name || '',
        context.amountDue || ''
    ];
}

function buildPlainContent(eventType, context, target) {
    const statusLabel = DEFAULT_EVENT_CONTENT[eventType] || context.currentStatus || eventType;
    const routeLine = `${context.origin} \u2192 ${context.destination}`;
    const updatedAt = context.currentStatusDatetimeDisplay || formatDisplayDate(new Date(), true);

    if (eventType === 'payment_link_ready') {
        return [
            '*Target Logistics - Payment Request*',
            '',
            `*Tracking Number:* _${context.trackingNumber}_`,
            `*Amount Due:* *${context.amountDue}*`,
            `*Carrier / Route:* ${context.carrierDisplayName || context.carrierName} (${routeLine})`,
            '',
            '*Secure Pay-by-Link (K-Net / Card / Apple Pay):*',
            context.publicPaymentLink,
            '',
            'Please complete your settlement via the link above to dispatch your shipment.',
            '',
            '*Support:*',
            context.supportWhatsappLink || 'Reply to this WhatsApp message for assistance.'
        ].join('\n');
    }

    if (eventType === 'payment_confirmed') {
        return [
            '*Target Logistics - Payment Confirmed*',
            '',
            `*Tracking Number:* _${context.trackingNumber}_`,
            `*Amount Paid:* *${context.amountDue}*`,
            `*Status:* Payment received & verified online.`,
            `*Route:* ${routeLine}`,
            '',
            '*Live Tracking:*',
            context.publicTrackingLink,
            '',
            '*Support:*',
            context.supportWhatsappLink || 'Reply to this WhatsApp message for assistance.'
        ].join('\n');
    }

    return [
        '*Shipment Update*',
        '',
        `*Tracking Number:* _${context.trackingNumber}_`,
        `*Carrier:* ${context.carrierDisplayName || context.carrierName}`,
        '',
        '*Route:*',
        routeLine,
        '',
        '*Estimated Delivery:*',
        context.estimatedDeliveryDisplay || 'Not available',
        '',
        '*Current Status*',
        statusLabel,
        `*Updated:* ${updatedAt}`,
        '',
        '*Track Your Shipment:*',
        context.publicTrackingLink,
        '',
        '*Support:*',
        context.supportWhatsappLink || 'Reply to this WhatsApp message for assistance.'
    ].join('\n');
}

function getTemplateConfig(eventType, target) {
    const templates = getChatwootConfig().templateConfig || {};
    return templates[`${eventType}:${target.role}`] || templates[eventType] || null;
}

function buildMessagePayload(eventType, context, target, customTemplateName = null) {
    const template = getTemplateConfig(eventType, target);
    const content = buildPlainContent(eventType, context, target);
    const resolvedTemplateName = customTemplateName || template?.name || CANONICAL_EVENT_TEMPLATES[eventType] || null;

    if (resolvedTemplateName) {
        return {
            payload: compactObject({
                message_type: 'outgoing',
                private: false,
                content,
                template_params: {
                    name: resolvedTemplateName,
                    category: template?.category || (resolvedTemplateName === 'otptargetlogin' ? 'AUTHENTICATION' : 'UTILITY'),
                    language: template?.language || getTemplateLanguage(resolvedTemplateName),
                    processed_params: formatProcessedParams(template?.processed_params || buildTemplateParameters(context, target)),
                    parameters: template?.parameters || buildTemplateParameters(context, target)
                }
            }),
            templateName: resolvedTemplateName
        };
    }

    if (!getChatwootConfig().allowPlainTextFallback) {
        return { payload: null, templateName: null };
    }

    return {
        payload: {
            message_type: 'outgoing',
            private: false,
            content
        },
        templateName: null
    };
}

function sanitizeForLog(value) {
    if (!value || typeof value !== 'object') return value;
    const json = JSON.parse(JSON.stringify(value));
    const scrub = (obj) => {
        if (!obj || typeof obj !== 'object') return;
        Object.keys(obj).forEach((key) => {
            if (/token|secret|password|authorization|api_access|api_key|apikey/i.test(key)) {
                obj[key] = '[redacted]';
            } else if (/phone/i.test(key) && typeof obj[key] === 'string') {
                obj[key] = maskPhone(obj[key]);
            } else {
                scrub(obj[key]);
            }
        });
    };
    scrub(json);
    return json;
}

class ChatwootNotificationService {
    constructor() {
        this.client = null;
    }

    resetClient() {
        this.client = null;
        cachedDbCredentials = {
            token: null,
            inboxId: null,
            expectedSenderInboxId: null,
            expectedSenderId: null,
            expectedSenderPhone: null,
            accountId: null,
            baseUrl: null,
            dbEnabled: null,
            expiresAt: 0
        };
        cachedInboxTemplates = {
            inboxId: null,
            templates: null,
            cachedAt: null,
            expiresAt: 0
        };
        cachedInboxMetaConfig = {
            inboxId: null,
            config: null,
            allConfigs: null,
            expiresAt: 0
        };
    }

    async getInboxTemplates(options = {}) {
        const forceRefresh = typeof options === 'boolean' ? options : Boolean(options?.forceRefresh);
        if ((!process.env.JEST_WORKER_ID && process.env.NODE_ENV !== 'test') || isPlaceholderToken(config.chatwoot?.apiAccessToken)) {
            await this.refreshDbCredentialsIfNeeded();
        }
        const cw = getChatwootConfig();
        if (
            !forceRefresh &&
            cachedInboxTemplates.expiresAt > Date.now() &&
            cachedInboxTemplates.inboxId === String(cw.inboxId) &&
            Array.isArray(cachedInboxTemplates.templates)
        ) {
            return cachedInboxTemplates.templates;
        }
        try {
            const res = await this.request('get', `/api/v1/accounts/${cw.accountId}/inboxes`);
            const inboxes = res?.payload || res?.data?.payload || (Array.isArray(res) ? res : []);
            if (Array.isArray(inboxes) && inboxes.length > 0) {
                const exactInbox = inboxes.find(i => String(i.id) === String(cw.inboxId));
                const inbox = exactInbox || (!inboxes.some(i => i?.id !== undefined) ? inboxes[0] : null);
                if (inbox) {
                    const metaCfg = extractInboxMetaConfig(inbox);
                    const allMetaCfgs = inboxes
                        .slice()
                        .sort((a, b) => (String(a?.id) === String(cw.inboxId) ? -1 : String(b?.id) === String(cw.inboxId) ? 1 : Number(b?.id || 0) - Number(a?.id || 0)))
                        .map(i => extractInboxMetaConfig(i))
                        .filter(Boolean);
                    if (metaCfg) {
                        cachedInboxMetaConfig = {
                            inboxId: String(cw.inboxId),
                            config: metaCfg,
                            allConfigs: allMetaCfgs,
                            expiresAt: Date.now() + 5 * 60 * 1000
                        };
                    }
                    if (Array.isArray(inbox.message_templates) && inbox.message_templates.length > 0) {
                        const approved = inbox.message_templates.filter(t => String(t.status || 'APPROVED').toUpperCase() === 'APPROVED');
                        cachedInboxTemplates = {
                            inboxId: String(cw.inboxId),
                            templates: approved,
                            cachedAt: new Date().toISOString(),
                            expiresAt: Date.now() + 5 * 60 * 1000
                        };
                        return approved;
                    }
                }
            }
        } catch (_) {}
        return null;
    }

    getInboxTemplatesMeta() {
        const cw = getChatwootConfig();
        return {
            inboxId: cachedInboxTemplates.inboxId || (cw.inboxId ? String(cw.inboxId) : null),
            cachedAt: cachedInboxTemplates.cachedAt || null
        };
    }

    async getInboxMetaConfig() {
        if ((!process.env.JEST_WORKER_ID && process.env.NODE_ENV !== 'test') || isPlaceholderToken(config.chatwoot?.apiAccessToken)) {
            await this.refreshDbCredentialsIfNeeded();
        }
        const cw = getChatwootConfig();
        if (
            cachedInboxMetaConfig.expiresAt > Date.now() &&
            cachedInboxMetaConfig.inboxId === String(cw.inboxId) &&
            cachedInboxMetaConfig.config !== null
        ) {
            return cachedInboxMetaConfig.config;
        }
        try {
            const res = await this.request('get', `/api/v1/accounts/${cw.accountId}/inboxes`);
            const inboxes = res?.payload || res?.data?.payload || (Array.isArray(res) ? res : []);
            if (Array.isArray(inboxes) && inboxes.length > 0) {
                const inbox = inboxes.find(i => String(i.id) === String(cw.inboxId))
                    || (!inboxes.some(i => i?.id !== undefined) ? inboxes[0] : null);
                const allMetaCfgs = inboxes
                    .slice()
                    .sort((a, b) => (String(a?.id) === String(cw.inboxId) ? -1 : String(b?.id) === String(cw.inboxId) ? 1 : Number(b?.id || 0) - Number(a?.id || 0)))
                    .map(i => extractInboxMetaConfig(i))
                    .filter(Boolean);
                if (inbox) {
                    const metaCfg = extractInboxMetaConfig(inbox);
                    cachedInboxMetaConfig = {
                        inboxId: String(cw.inboxId),
                        config: metaCfg,
                        allConfigs: allMetaCfgs,
                        expiresAt: Date.now() + 5 * 60 * 1000
                    };
                    if (Array.isArray(inbox.message_templates) && inbox.message_templates.length > 0) {
                        const approved = inbox.message_templates.filter(t => String(t.status || 'APPROVED').toUpperCase() === 'APPROVED');
                        cachedInboxTemplates = {
                            inboxId: String(cw.inboxId),
                            templates: approved,
                            expiresAt: Date.now() + 5 * 60 * 1000
                        };
                    }
                    return metaCfg;
                }
            }
        } catch (_) {}
        return null;
    }

    async getAllInboxMetaConfigs() {
        await this.getInboxMetaConfig();
        if (Array.isArray(cachedInboxMetaConfig.allConfigs) && cachedInboxMetaConfig.allConfigs.length > 0) {
            return cachedInboxMetaConfig.allConfigs;
        }
        return cachedInboxMetaConfig.config ? [cachedInboxMetaConfig.config] : [];
    }

    async refreshDbCredentialsIfNeeded() {
        if (cachedDbCredentials.expiresAt > Date.now() && (cachedDbCredentials.token || cachedDbCredentials.inboxId || cachedDbCredentials.accountId)) {
            return cachedDbCredentials;
        }
        try {
            const dbCfg = await prisma.whatsAppConfig?.findFirst?.().catch(() => null);
            let resolvedToken = (dbCfg?.chatwootApiToken && !isPlaceholderToken(dbCfg.chatwootApiToken))
                ? dbCfg.chatwootApiToken.trim()
                : null;

            if (!resolvedToken && typeof prisma.user?.findMany === 'function') {
                const fieldEncryption = require('../utils/fieldEncryption');
                const usersWithTokens = await prisma.user.findMany({
                    where: { chatwootAccessToken: { not: null } },
                    select: { chatwootAccessToken: true, role: true },
                    take: 10
                }).catch(() => []);

                if (Array.isArray(usersWithTokens)) {
                    const sortedUsers = [...usersWithTokens].sort((a, b) => (a.role === 'admin' ? -1 : b.role === 'admin' ? 1 : 0));
                    for (const u of sortedUsers) {
                        if (!u?.chatwootAccessToken) continue;
                        try {
                            const envelope = typeof u.chatwootAccessToken === 'string'
                                ? JSON.parse(u.chatwootAccessToken)
                                : u.chatwootAccessToken;
                            const dec = fieldEncryption.decrypt(envelope);
                            if (dec && !isPlaceholderToken(dec)) {
                                resolvedToken = dec.trim();
                                break;
                            }
                        } catch (_) {}
                    }
                }
            }

            const prevToken = cachedDbCredentials.token;
            cachedDbCredentials = {
                token: resolvedToken,
                inboxId: dbCfg?.chatwootInboxId ? String(dbCfg.chatwootInboxId).trim() : cachedDbCredentials.inboxId || null,
                expectedSenderInboxId: dbCfg?.expectedSenderInboxId ? String(dbCfg.expectedSenderInboxId).trim() : cachedDbCredentials.expectedSenderInboxId || null,
                expectedSenderId: dbCfg?.expectedSenderId ? String(dbCfg.expectedSenderId).trim() : cachedDbCredentials.expectedSenderId || null,
                expectedSenderPhone: dbCfg?.expectedSenderPhone ? String(dbCfg.expectedSenderPhone).trim() : cachedDbCredentials.expectedSenderPhone || null,
                accountId: dbCfg?.chatwootAccountId ? String(dbCfg.chatwootAccountId).trim() : cachedDbCredentials.accountId || null,
                baseUrl: dbCfg?.chatwootBaseUrl ? String(dbCfg.chatwootBaseUrl).trim() : cachedDbCredentials.baseUrl || null,
                dbEnabled: typeof dbCfg?.enabled === 'boolean' ? dbCfg.enabled : cachedDbCredentials.dbEnabled,
                expiresAt: Date.now() + 30 * 1000
            };

            if (resolvedToken && resolvedToken !== prevToken && this.client?.defaults?.headers) {
                this.client.defaults.headers.api_access_token = resolvedToken;
                this.client.defaults.headers['api-access-token'] = resolvedToken;
            }
        } catch (_) {}
        return cachedDbCredentials;
    }

    getClient() {
        const cw = getChatwootConfig();
        const baseUrl = cw.baseUrl || 'https://inbox.mawthook.io';
        const token = cw.apiAccessToken || 'token';

        if (!this.client || this.client.defaults?.baseURL !== baseUrl) {
            this.client = axios.create({
                baseURL: baseUrl,
                timeout: 15000,
                headers: {
                    api_access_token: token,
                    'api-access-token': token,
                    'Content-Type': 'application/json'
                }
            });
        } else if (this.client?.defaults?.headers && token && token !== 'token') {
            this.client.defaults.headers.api_access_token = token;
            this.client.defaults.headers['api-access-token'] = token;
        }

        return this.client;
    }

    isConfigured() {
        const cw = getChatwootConfig();
        return Boolean(
            cw.enabled &&
            cw.baseUrl &&
            cw.accountId &&
            cw.inboxId &&
            cw.apiAccessToken &&
            !isPlaceholderToken(cw.apiAccessToken)
        );
    }

    async createLog({ shipment, eventType, target, status = 'pending', errorMessage = null, force = false, existingLogId = null, extraData = {} }) {
        const cw = getChatwootConfig();
        const data = {
            shipmentId: shipment.id,
            trackingNumber: shipment.trackingNumber,
            eventType,
            recipientRole: target.role,
            recipientName: target.name || null,
            recipientPhone: maskPhone(target.phone),
            provider: PROVIDER,
            chatwootAccountId: cw.accountId || null,
            chatwootInboxId: cw.inboxId || null,
            status,
            errorMessage: errorMessage ? sanitizeErrorMessage(errorMessage) : null,
            ...extraData
        };

        if (existingLogId) {
            const queuedLog = await prisma.shipmentNotificationLog.findFirst({
                where: {
                    id: existingLogId,
                    shipmentId: shipment.id,
                    eventType,
                    recipientRole: { in: target.role === 'sender' ? ['sender', 'shipper', 'merchant'] : [target.role] }
                }
            });
            if (!queuedLog) throw new Error(`Queued notification log ${existingLogId} no longer matches its shipment and recipient`);
            return prisma.shipmentNotificationLog.update({
                where: { id: existingLogId },
                data: { ...data, payloadJson: null, responseJson: null, sentAt: null }
            });
        }

        const existing = await prisma.shipmentNotificationLog.findFirst({
            where: {
                shipmentId: shipment.id,
                eventType,
                recipientRole: target.role
            },
            orderBy: { updatedAt: 'desc' }
        });

        if (existing?.id) {
            const existingStatusUpper = String(existing.status || '').toUpperCase();
            const alreadySentEarlier = ['SENT', 'DELIVERED', 'READ', 'SUBMITTED'].includes(existingStatusUpper);
            if (!force && alreadySentEarlier) {
                logger.info(`[chatwoot] skipped duplicate (already sent earlier) ${eventType} ${shipment.trackingNumber} ${target.role} ${maskPhone(target.phone)}`);
                return null;
            }
            return prisma.shipmentNotificationLog.update({
                where: { id: existing.id },
                data: { ...data, payloadJson: null, responseJson: null, sentAt: null }
            });
        }

        try {
            return await prisma.shipmentNotificationLog.create({ data });
        } catch (error) {
            if (error.code === 'P2002') {
                const concurrent = await prisma.shipmentNotificationLog.findFirst({
                    where: {
                        shipmentId: shipment.id,
                        eventType,
                        recipientRole: target.role
                    },
                    orderBy: { updatedAt: 'desc' }
                });
                const concurrentStatusUpper = String(concurrent?.status || '').toUpperCase();
                if (!force && ['SENT', 'DELIVERED', 'READ', 'SUBMITTED'].includes(concurrentStatusUpper)) {
                    logger.info(`[chatwoot] skipped duplicate ${eventType} ${shipment.trackingNumber} ${target.role} ${maskPhone(target.phone)}`);
                    return null;
                }
                if (concurrent?.id) {
                    return prisma.shipmentNotificationLog.update({
                        where: { id: concurrent.id },
                        data: { ...data, payloadJson: null, responseJson: null, sentAt: null }
                    });
                }
                return null;
            }
            throw error;
        }
    }

    async updateLog(logId, data) {
        if (!logId) return null;
        return prisma.shipmentNotificationLog.update({
            where: { id: logId },
            data: sanitizeForLog(data)
        });
    }

    async request(method, path, body = undefined, query = undefined, headers = undefined) {
        if (!headers?.api_access_token && ((!process.env.JEST_WORKER_ID && process.env.NODE_ENV !== 'test') || isPlaceholderToken(config.chatwoot?.apiAccessToken))) {
            await this.refreshDbCredentialsIfNeeded();
        }
        const client = this.getClient();
        if (!client) {
            throw new Error('Chatwoot client is not initialized or configured');
        }
        const response = await client.request({ method, url: path, data: body, params: query, headers });
        return response.data;
    }

    resolveUpgradedRole(existingRole, incomingRole) {
        return resolveUpgradedRole(existingRole, incomingRole);
    }

    slugify(text) {
        return slugify(text);
    }

    normalizePhone(phone, dialCode = null) {
        return normalizePhone(phone, dialCode);
    }

    maskPhone(phone, dialCode = null) {
        return maskPhone(phone, dialCode);
    }

    buildShipmentNotificationContext(shipment) {
        return buildShipmentNotificationContext(shipment);
    }

    buildPlainContent(eventType, context, target) {
        return buildPlainContent(eventType, context, target);
    }

    async getOrCreateChatwootOrganization(organizationOrId, organizationName = null) {
        if (!organizationOrId) return null;

        let orgId = typeof organizationOrId === 'object' ? organizationOrId.id : organizationOrId;
        let orgName = typeof organizationOrId === 'object' ? organizationOrId.name : organizationName;
        let cachedCwId = typeof organizationOrId === 'object' ? organizationOrId.chatwootOrganizationId : null;

        // 1. If we already have cachedCwId on object, return immediately
        if (cachedCwId) {
            return {
                id: cachedCwId,
                name: orgName
            };
        }

        // 2. Check local database
        let dbOrg = null;
        if (orgId) {
            try {
                dbOrg = await prisma.organization.findUnique({
                    where: { id: orgId },
                    select: { id: true, name: true, chatwootOrganizationId: true }
                });
                if (dbOrg?.chatwootOrganizationId) {
                    if (typeof organizationOrId === 'object') {
                        organizationOrId.chatwootOrganizationId = dbOrg.chatwootOrganizationId;
                    }
                    return {
                        id: dbOrg.chatwootOrganizationId,
                        name: dbOrg.name || orgName
                    };
                }
                if (dbOrg?.name && !orgName) {
                    orgName = dbOrg.name;
                }
            } catch (err) {
                logger.debug(`[chatwoot] organization db lookup error for ${orgId}: ${err.message}`);
            }
        }

        const effectiveName = orgName || `Organization ${orgId}`;
        const cw = getChatwootConfig();

        let chatwootOrgId = null;

        // 3. Query / create in Chatwoot API
        try {
            const orgPayload = {
                name: effectiveName,
                company_name: effectiveName
            };
            const res = await this.request('post', `/api/v1/accounts/${cw.accountId}/organizations`, orgPayload);
            chatwootOrgId = res?.id || res?.payload?.id || res?.data?.id || null;
        } catch (apiErr) {
            // Graceful fallback for Chatwoot instances where /organizations is named /companies or unavailable
            if (apiErr.response?.status === 404 || apiErr.message?.includes('404')) {
                try {
                    const compRes = await this.request('post', `/api/v1/accounts/${cw.accountId}/companies`, { name: effectiveName });
                    chatwootOrgId = compRes?.id || compRes?.payload?.id || compRes?.data?.id || null;
                } catch {
                    chatwootOrgId = `org_${slugify(effectiveName)}`;
                }
            } else {
                chatwootOrgId = `org_${slugify(effectiveName)}`;
            }
        }

        if (!chatwootOrgId) {
            chatwootOrgId = `org_${slugify(effectiveName)}`;
        }

        // 4. Persist to MySQL database to guarantee all organization members reuse this exact record
        if (orgId) {
            try {
                await prisma.organization.update({
                    where: { id: orgId },
                    data: { chatwootOrganizationId: String(chatwootOrgId) }
                });
                if (typeof organizationOrId === 'object') {
                    organizationOrId.chatwootOrganizationId = String(chatwootOrgId);
                }
            } catch (dbErr) {
                logger.warn(`[chatwoot] failed to cache chatwootOrganizationId on organization ${orgId}: ${dbErr.message}`);
            }
        }

        return { id: String(chatwootOrgId), name: effectiveName };
    }

    buildConversationLabels({ role, organization, shipment, eventType, context }) {
        const labels = new Set();

        // 1. Role label
        const normalizedRole = String(role || '').toLowerCase();
        if (normalizedRole === 'both') {
            labels.add('role_both');
        } else if (normalizedRole === 'sender') {
            labels.add('sender');
        } else {
            labels.add('receiver');
        }

        // 2. Organization label
        const orgName = organization?.name || context?.organizationName || context?.organization?.name;
        if (orgName) {
            labels.add(`org_${slugify(orgName)}`);
        }

        // 3. Operational state labels
        const status = context?.currentStatusRaw || shipment?.status;
        const codAmount = Number(shipment?.codAmountRaw ?? shipment?.codAmount ?? context?.codAmountRaw ?? 0);
        const codStatus = shipment?.codStatus ?? context?.codStatus;
        const isPaid = Boolean(shipment?.paid ?? context?.isPaid);
        const remainingBal = Number(shipment?.remainingBalance ?? 0);

        if (eventType === 'on_hold_customs_issue' || (status === 'exception' && /customs|clearance/i.test(context?.latestDescription || ''))) {
            labels.add('customs_hold');
        }

        if (codAmount > 0 && codStatus !== 'collected') {
            labels.add('cod_due');
        }

        if (eventType === 'out_for_delivery' || status === 'out_for_delivery') {
            labels.add('out_for_delivery');
        }

        if (eventType === 'delivered' || status === 'delivered') {
            labels.add('delivered');
        }

        if (eventType === 'payment_link_ready' || (!isPaid && remainingBal > 0)) {
            labels.add('payment_pending');
        }

        return Array.from(labels);
    }

    async applyConversationLabels(conversationId, labels) {
        if (!conversationId || !Array.isArray(labels) || labels.length === 0) return null;
        const cw = getChatwootConfig();
        try {
            return await this.request('post', `/api/v1/accounts/${cw.accountId}/conversations/${conversationId}/labels`, { labels });
        } catch (err) {
            logger.warn(`[chatwoot] failed to apply labels [${labels.join(',')}] to conversation ${conversationId}: ${err.message}`);
            return null;
        }
    }

    async syncConversationLabels(conversationId, labels) {
        return this.applyConversationLabels(conversationId, labels);
    }

    async findOrCreateContact(target, context = {}) {
        const cw = getChatwootConfig();
        const query = target.phone;
        const cleanDigits = String(target.phone || '').replace(/\D/g, '');
        let found = null;

        try {
            const result = await this.request('get', `/api/v1/accounts/${cw.accountId}/contacts/search`, undefined, { q: query });
            const contacts = result?.payload || result?.data || result || [];
            found = Array.isArray(contacts)
                ? contacts.find(contact => phonesMatch(contact.phone_number || contact.phoneNumber, target.phone)) || null
                : null;
        } catch (error) {
            logger.debug(`[chatwoot] contact search failed ${maskPhone(target.phone)}: ${error.response?.status || error.message}`);
        }

        // If not found with original query, search with clean digits
        if (!found && cleanDigits && cleanDigits !== query) {
            try {
                const result = await this.request('get', `/api/v1/accounts/${cw.accountId}/contacts/search`, undefined, { q: cleanDigits });
                const contacts = result?.payload || result?.data || result || [];
                found = Array.isArray(contacts)
                    ? contacts.find(contact => phonesMatch(contact.phone_number || contact.phoneNumber, target.phone)) || null
                    : null;
            } catch (_) {}
        }

        // Resolve Organization mapping if available
        let chatwootOrgId = null;
        const orgCandidate = context.organization || context.organizationId;
        if (orgCandidate) {
            let org = context.organization;
            if (!org && context.organizationId) {
                org = await prisma.organization.findUnique({ where: { id: context.organizationId } }).catch(() => null);
            }
            if (org) {
                const cwOrg = await this.getOrCreateChatwootOrganization(org);
                chatwootOrgId = cwOrg?.id ? String(cwOrg.id) : null;
            }
        }

        if (found?.id) {
            if (context.isAuthOtp) {
                return found;
            }
            const existingAttrs = found.custom_attributes || {};
            const existingRole = existingAttrs.role || existingAttrs.recipient_role;
            const upgradedRole = resolveUpgradedRole(existingRole, target.role);

            const needsRoleUpgrade = upgradedRole !== existingRole;
            const needsOrgLink = chatwootOrgId && String(existingAttrs.organization_id) !== String(chatwootOrgId);

            if (needsRoleUpgrade || needsOrgLink) {
                const updatedCustomAttrs = {
                    ...existingAttrs,
                    role: upgradedRole,
                    recipient_role: upgradedRole,
                    ...(chatwootOrgId ? {
                        organization_id: chatwootOrgId,
                        organization_name: context.organizationName || context.organization?.name || existingAttrs.organization_name
                    } : {})
                };

                try {
                    const updatePayload = {
                        custom_attributes: updatedCustomAttrs,
                        ...(chatwootOrgId ? { organization_id: Number(chatwootOrgId) || chatwootOrgId } : {})
                    };
                    const updated = await this.request('put', `/api/v1/accounts/${cw.accountId}/contacts/${found.id}`, updatePayload);
                    const candidate = updated?.payload?.contact || updated?.payload || updated;
                    if (candidate && (candidate.id || candidate.contact?.id)) {
                        found = candidate.contact || candidate;
                    }
                    found.custom_attributes = updatedCustomAttrs;
                    if (chatwootOrgId) {
                        found.organization_id = Number(chatwootOrgId) || chatwootOrgId;
                    }
                    logger.info(`[chatwoot] contact updated id=${found.id} role=${upgradedRole} org=${chatwootOrgId}`);
                } catch (updateErr) {
                    logger.warn(`[chatwoot] contact attribute update failed for ${found.id}: ${updateErr.message}`);
                    found.custom_attributes = updatedCustomAttrs;
                }
            } else {
                found.custom_attributes = {
                    ...existingAttrs,
                    role: existingRole || target.role || 'receiver',
                    recipient_role: existingRole || target.role || 'receiver'
                };
            }

            return found;
        }

        const initialRole = target.role || 'receiver';
        const payload = {
            inbox_id: Number(cw.inboxId),
            name: target.name || target.phone,
            phone_number: target.phone,
            email: target.email || undefined,
            ...(chatwootOrgId ? { organization_id: Number(chatwootOrgId) || chatwootOrgId } : {}),
            custom_attributes: compactObject({
                shipment_tracking_number: context.isAuthOtp ? undefined : context.trackingNumber,
                shipment_id: context.shipmentId,
                role: initialRole,
                recipient_role: initialRole,
                carrier_code: context.carrierCode,
                ...(chatwootOrgId ? {
                    organization_id: chatwootOrgId,
                    organization_name: context.organizationName || context.organization?.name || undefined
                } : {})
            })
        };

        let created;
        try {
            created = await this.request('post', `/api/v1/accounts/${cw.accountId}/contacts`, payload);
        } catch (createErr) {
            const errMsg = createErr.response?.data?.message || createErr.message || '';
            const isEmailConflict = /email has already been taken/i.test(errMsg);
            const isPhoneConflict = /phone number has already been taken/i.test(errMsg) || /phone_number/i.test(JSON.stringify(createErr.response?.data || ''));

            // If phone conflict, resolve the existing contact directly from Chatwoot using strict E.164 match
            if (isPhoneConflict) {
                logger.warn(`[chatwoot] contact phone number already exists for ${maskPhone(target.phone)}: ${errMsg}. Resolving existing contact.`);
                const searchQueries = [cleanDigits, target.phone].filter(Boolean);
                for (const q of searchQueries) {
                    try {
                        const searchRes = await this.request('get', `/api/v1/accounts/${cw.accountId}/contacts/search`, undefined, { q });
                        const foundList = searchRes?.payload || searchRes?.data || searchRes || [];
                        if (Array.isArray(foundList) && foundList.length > 0) {
                            const matched = foundList.find(c => phonesMatch(c.phone_number || c.phoneNumber, target.phone));
                            if (matched?.id) {
                                logger.info(`[chatwoot] resolved existing contact on phone conflict: ${matched.id} for ${maskPhone(target.phone)}`);
                                return matched;
                            }
                        }
                    } catch (_) {}
                }
            }

            if (isEmailConflict || createErr.response?.status === 422) {
                logger.warn(`[chatwoot] contact creation duplicate email conflict for ${target.email}: ${errMsg}. Retrying without email.`);
                const retryPayload = { ...payload };
                delete retryPayload.email;
                try {
                    created = await this.request('post', `/api/v1/accounts/${cw.accountId}/contacts`, retryPayload);
                } catch (retryErr) {
                    const retryErrMsg = retryErr.response?.data?.message || retryErr.message || '';
                    if (/phone number has already been taken/i.test(retryErrMsg)) {
                        const searchQueries = [cleanDigits, target.phone].filter(Boolean);
                        for (const q of searchQueries) {
                            try {
                                const searchRes = await this.request('get', `/api/v1/accounts/${cw.accountId}/contacts/search`, undefined, { q });
                                const foundList = searchRes?.payload || searchRes?.data || searchRes || [];
                                if (Array.isArray(foundList) && foundList.length > 0) {
                                    const matched = foundList.find(c => phonesMatch(c.phone_number || c.phoneNumber, target.phone));
                                    if (matched?.id) return matched;
                                }
                            } catch (_) {}
                        }
                    }
                    if (target.email) {
                        try {
                            const emailSearch = await this.request('get', `/api/v1/accounts/${cw.accountId}/contacts/search`, undefined, { q: target.email });
                            const emailContacts = emailSearch?.payload || emailSearch?.data || emailSearch || [];
                            if (Array.isArray(emailContacts) && emailContacts.length > 0) {
                                const matched = emailContacts.find(c => phonesMatch(c.phone_number || c.phoneNumber, target.phone));
                                if (matched?.id) return matched;
                            }
                        } catch (_) {}
                    }
                    throw retryErr;
                }
            } else {
                throw createErr;
            }
        }
        const contact = created?.payload?.contact || created?.payload || created;
        if (contact && !contact.custom_attributes) {
            contact.custom_attributes = payload.custom_attributes;
        }
        if (contact && chatwootOrgId && !contact.organization_id) {
            contact.organization_id = Number(chatwootOrgId) || chatwootOrgId;
        }
        logger.info(`[chatwoot] contact created ${contact?.id || 'unknown'} ${maskPhone(target.phone)} role=${initialRole}`);
        return contact;
    }

    async findOrCreateConversation(contact, target, context = {}) {
        const cw = getChatwootConfig();
        const contactId = contact?.id || contact?.contact?.id;
        if (!contactId) throw new Error('Chatwoot contact id missing');

        const phoneDigits = String(target?.phone || contact?.phone_number || '').replace(/\D/g, '');
        const sourceId = phoneDigits || `contact:${contactId}:whatsapp`;
        const inboxes = contact.contact_inboxes || contact.contactInboxes || [];
        const inbox = Array.isArray(inboxes)
            ? inboxes.find(item => String(item.inbox?.id || item.inbox_id) === String(cw.inboxId) && item.source_id === phoneDigits) ||
              inboxes.find(item => String(item.inbox?.id || item.inbox_id) === String(cw.inboxId)) ||
              (!inboxes.some(item => (item?.inbox?.id ?? item?.inbox_id) !== undefined) ? inboxes[0] : null)
            : null;

        let conversation = null;

        // 1. Fetch contact's conversations directly from Chatwoot API
        try {
            const result = await this.request('get', `/api/v1/accounts/${cw.accountId}/contacts/${contactId}/conversations`);
            const allConversations = result?.payload || result?.data || result || [];
            const conversations = Array.isArray(allConversations)
                ? allConversations.filter(conv => {
                    const convInboxId = conv?.inbox_id ?? conv?.inbox?.id;
                    return convInboxId !== undefined && convInboxId !== null && String(convInboxId) === String(cw.inboxId);
                })
                : [];
            if (conversations.length > 0) {
                const rankConversation = (conv) => {
                    const isMatchingInbox = String(conv.inbox_id || conv.inbox?.id) === String(cw.inboxId);
                    const isOpen = !['resolved', 'closed'].includes(conv.status);
                    const canReply = conv.can_reply === true;
                    return (isMatchingInbox ? 100 : 0) + (canReply ? 50 : 0) + (isOpen ? 20 : 0);
                };

                const sorted = conversations.slice().sort((a, b) => {
                    const rankDiff = rankConversation(b) - rankConversation(a);
                    if (rankDiff !== 0) return rankDiff;
                    const actDiff = (Number(b.last_activity_at) || 0) - (Number(a.last_activity_at) || 0);
                    if (actDiff !== 0) return actDiff;
                    return (Number(b.id) || 0) - (Number(a.id) || 0);
                });

                conversation = sorted[0];

                // If there are duplicate open conversations in the same inbox (e.g. an older outbound-only
                // thread with can_reply: false alongside an active customer reply thread with can_reply: true),
                // resolve the stale duplicate threads so agents and automation share a single open conversation.
                if (conversation?.id && conversation.can_reply === true) {
                    const staleOpenDuplicates = sorted.slice(1).filter(conv =>
                        String(conv.inbox_id || conv.inbox?.id) === String(cw.inboxId) &&
                        !['resolved', 'closed'].includes(conv.status) &&
                        conv.can_reply === false &&
                        String(conv.id) !== String(conversation.id)
                    );
                    for (const staleConv of staleOpenDuplicates) {
                        this.request('post', `/api/v1/accounts/${cw.accountId}/conversations/${staleConv.id}/toggle_status`, { status: 'resolved' })
                            .then(() => logger.info(`[chatwoot] resolved duplicate stale conversation ${staleConv.id} in favor of active conversation ${conversation.id}`))
                            .catch(err => logger.debug(`[chatwoot] could not resolve duplicate conversation ${staleConv.id}: ${err.message}`));
                    }
                }
            }
        } catch (error) {
            logger.debug(`[chatwoot] conversation search failed ${maskPhone(target.phone)}: ${error.response?.status || error.message}`);
        }

        // 2. Check local database logs as secondary lookup
        if (!conversation?.id) {
            const existingLogConversation = await prisma.shipmentNotificationLog.findFirst({
                where: {
                    provider: PROVIDER,
                    chatwootContactId: String(contactId),
                    chatwootInboxId: String(cw.inboxId),
                    chatwootConversationId: { not: null }
                },
                orderBy: { updatedAt: 'desc' },
                select: { chatwootConversationId: true }
            });
            if (existingLogConversation?.chatwootConversationId) {
                conversation = { id: existingLogConversation.chatwootConversationId };
            }
        }

        const currentRole = contact.custom_attributes?.role || contact.custom_attributes?.recipient_role || target.role;

        const activeAttributes = {
            shipment_tracking_number: context.trackingNumber,
            shipment_id: context.shipmentId,
            active_status: context.currentStatusRaw || context.currentStatus,
            cod_amount: context.codAmount || '0.000 KWD',
            carrier_code: context.carrierCode,
            recipient_role: currentRole
        };

        const labels = this.buildConversationLabels({
            role: currentRole,
            organization: context.organization,
            shipment: context,
            eventType: context.eventType,
            context
        });

        // 3. If existing conversation found, reopen if resolved and update active attributes
        if (conversation?.id) {
            logger.info(`[chatwoot] conversation reused ${conversation.id} ${maskPhone(target.phone)}`);

            // Reopen if resolved or closed or snoozed
            if (['resolved', 'closed', 'snoozed'].includes(conversation.status)) {
                try {
                    await this.request('post', `/api/v1/accounts/${cw.accountId}/conversations/${conversation.id}/toggle_status`, { status: 'open' });
                    conversation.status = 'open';
                    logger.info(`[chatwoot] reopened resolved conversation ${conversation.id}`);
                } catch (statusErr) {
                    logger.warn(`[chatwoot] failed to reopen conversation ${conversation.id}: ${statusErr.message}`);
                }
            }

            if (context.isAuthOtp) {
                return conversation;
            }

            // Update active shipment custom attributes
            try {
                const res = await this.request('post', `/api/v1/accounts/${cw.accountId}/conversations/${conversation.id}/custom_attributes`, {
                    custom_attributes: activeAttributes
                });
                if (res?.payload?.custom_attributes || res?.custom_attributes) {
                    conversation.custom_attributes = res?.payload?.custom_attributes || res?.custom_attributes;
                } else {
                    conversation.custom_attributes = { ...conversation.custom_attributes, ...activeAttributes };
                }
            } catch (attrErr) {
                logger.warn(`[chatwoot] failed to update conversation attributes ${conversation.id}: ${attrErr.message}`);
                conversation.custom_attributes = { ...conversation.custom_attributes, ...activeAttributes };
            }

            // Apply labels
            const labelRes = await this.applyConversationLabels(conversation.id, labels);
            if (labelRes?.payload) {
                conversation.labels = labelRes.payload;
            } else if (labelRes?.labels) {
                conversation.labels = labelRes.labels;
            } else {
                conversation.labels = Array.from(new Set([...(conversation.labels || []), ...labels]));
            }

            return conversation;
        }

        // 4. Create new conversation under distributed WhatsAppQueueLease lock to prevent duplicate creation races
        const normalizedTargetPhone = normalizeE164Phone(target?.phone || contact?.phone_number);
        const phoneHash = hashNormalizedPhone(normalizedTargetPhone);
        const lockKey = (cw.inboxId && phoneHash) ? `cw_conv:${cw.inboxId}:${phoneHash}` : null;
        const ownerId = whatsappDispatch.generateOwnerId ? whatsappDispatch.generateOwnerId('cw_conv') : `cw_conv:${process.pid}:${Date.now()}`;
        let leaseAcquired = false;

        if (lockKey && typeof whatsappDispatch.acquireQueueLease === 'function') {
            try {
                const lease = await whatsappDispatch.acquireQueueLease({
                    lockKey,
                    ownerId,
                    ttlMs: 15000,
                    metadata: { contactId: String(contactId), inboxId: String(cw.inboxId) }
                });
                leaseAcquired = Boolean(lease?.acquired && !lease?.unavailable);
            } catch (leaseErr) {
                logger.warn(`[chatwoot] failed to acquire conversation lease ${lockKey}: ${leaseErr.message}`);
            }
        }

        try {
            // Double-check under lock in case a concurrent worker just created the conversation
            if (leaseAcquired) {
                try {
                    const recheckRes = await this.request('get', `/api/v1/accounts/${cw.accountId}/contacts/${contactId}/conversations`);
                    const recheckAll = recheckRes?.payload || recheckRes?.data || recheckRes || [];
                    const recheckMatches = Array.isArray(recheckAll)
                        ? recheckAll.filter(conv => {
                            const convInboxId = conv?.inbox_id ?? conv?.inbox?.id;
                            return convInboxId !== undefined && convInboxId !== null && String(convInboxId) === String(cw.inboxId);
                        })
                        : [];
                    if (recheckMatches.length > 0) {
                        conversation = recheckMatches[0];
                    }
                } catch (_) {}
            }

            if (!conversation?.id) {
                const payload = compactObject({
                    source_id: inbox?.source_id || sourceId,
                    inbox_id: Number(cw.inboxId),
                    contact_id: Number(contactId),
                    status: 'open',
                    custom_attributes: context.isAuthOtp ? undefined : activeAttributes
                });

                const created = await this.request('post', `/api/v1/accounts/${cw.accountId}/conversations`, payload);
                conversation = created?.payload || created;
                logger.info(`[chatwoot] conversation created ${conversation?.id || 'unknown'} ${maskPhone(target.phone)}`);

                // Apply labels to newly created conversation
                if (conversation?.id && !context.isAuthOtp) {
                    const labelRes = await this.applyConversationLabels(conversation.id, labels);
                    if (labelRes?.payload) {
                        conversation.labels = labelRes.payload;
                    } else if (labelRes?.labels) {
                        conversation.labels = labelRes.labels;
                    } else {
                        conversation.labels = labels;
                    }
                }
            }
        } finally {
            if (leaseAcquired && typeof whatsappDispatch.releaseQueueLease === 'function') {
                await whatsappDispatch.releaseQueueLease({ lockKey, ownerId }).catch(() => {});
            }
        }

        return conversation;
    }

    async checkCustomer24hWindow(conversationId, options = {}) {
        const channelType = options.channelType;
        if (channelType && !/whatsapp/i.test(String(channelType))) {
            return {
                inside24hWindow: true,
                lastIncomingMessage: null,
                lastIncomingTimestamp: null,
                expiresAt: null,
                remainingSeconds: null,
                reason: 'NO_WINDOW_RESTRICTION'
            };
        }

        const cw = getChatwootConfig();
        const now = options.now instanceof Date ? options.now : (options.now ? new Date(options.now) : new Date());
        let messages = options.messages || null;
        const isIncomingMsg = (m) => m && (m.message_type === 0 || m.message_type === 'incoming');

        if (!messages && conversationId) {
            const collected = [];
            try {
                const maxPages = 5;
                let beforeId = null;

                for (let page = 1; page <= maxPages; page++) {
                    const query = beforeId ? { before: beforeId } : undefined;
                    const res = await this.request(
                        'get',
                        `/api/v1/accounts/${cw.accountId}/conversations/${conversationId}/messages`,
                        undefined,
                        query,
                        options.requestHeaders
                    );
                    const pageMessages = res?.payload || res?.data || res || [];
                    if (!Array.isArray(pageMessages) || pageMessages.length === 0) {
                        break;
                    }
                    collected.push(...pageMessages);

                    if (pageMessages.some(isIncomingMsg)) {
                        break;
                    }

                    const numericIds = pageMessages
                        .map(m => Number(m?.id))
                        .filter(id => Number.isFinite(id) && id > 0);
                    if (numericIds.length === 0) {
                        break;
                    }
                    const oldestId = Math.min(...numericIds);
                    if (!oldestId || oldestId === beforeId) {
                        break;
                    }
                    beforeId = oldestId;
                }
                messages = collected;
            } catch (err) {
                logger.warn(`[chatwoot 24h window] Failed to fetch messages for conversation ${conversationId}: ${err.message}`);
                messages = collected;
            }
        }

        if (!Array.isArray(messages) || messages.length === 0) {
            return {
                inside24hWindow: false,
                lastIncomingMessage: null,
                lastIncomingTimestamp: null,
                expiresAt: null,
                remainingSeconds: 0,
                reason: 'NO_INCOMING_MESSAGES'
            };
        }

        // Filter for incoming customer messages: message_type === 0 or 'incoming'
        const incomingMessages = messages.filter(isIncomingMsg);

        if (incomingMessages.length === 0) {
            return {
                inside24hWindow: false,
                lastIncomingMessage: null,
                lastIncomingTimestamp: null,
                expiresAt: null,
                remainingSeconds: 0,
                reason: 'NO_INCOMING_MESSAGES'
            };
        }

        // Find latest incoming message
        const getTime = (val) => {
            if (!val) return 0;
            if (typeof val === 'number') {
                return val < 1e12 ? val * 1000 : val;
            }
            return new Date(val).getTime();
        };

        const sorted = incomingMessages.slice().sort((a, b) => getTime(b.created_at) - getTime(a.created_at));
        const latest = sorted[0];
        const latestTime = getTime(latest.created_at);
        const elapsedMs = now.getTime() - latestTime;
        const windowMs = 24 * 60 * 60 * 1000;
        const CLOCK_DRIFT_TOLERANCE_MS = 5000; const inside24hWindow = elapsedMs >= -CLOCK_DRIFT_TOLERANCE_MS && elapsedMs <= windowMs;
        const expiresAt = new Date(latestTime + windowMs);
        const remainingSeconds = inside24hWindow
            ? Math.max(0, Math.min(86400, Math.round((windowMs - elapsedMs) / 1000)))
            : 0;

        return {
            inside24hWindow,
            lastIncomingMessage: latest,
            lastIncomingTimestamp: new Date(latestTime),
            expiresAt,
            remainingSeconds,
            reason: inside24hWindow ? 'INSIDE_WINDOW' : 'OUTSIDE_24H_WINDOW'
        };
    }

    async linkShipmentConversation({
        shipmentId,
        trackingNumber,
        partyRole,
        accountId = null,
        inboxId = null,
        contactId = null,
        conversationId,
        normalizedPhone = null,
        recipientName = null,
        lastMessageAt = undefined
    } = {}) {
        const canonicalRole = normalizePartyRole(partyRole);
        const cw = getChatwootConfig();
        const activeAccountId = String(accountId || cw.accountId || '1');
        const activeInboxId = inboxId !== null && inboxId !== undefined ? String(inboxId) : (cw.inboxId ? String(cw.inboxId) : null);

        if (!shipmentId || !canonicalRole || !activeInboxId || !conversationId) {
            return null;
        }
        if (!prisma?.shipmentConversationLink?.upsert) {
            return null;
        }

        const normPhone = normalizeE164Phone(normalizedPhone);
        const phoneHash = hashNormalizedPhone(normPhone || normalizedPhone) || '';
        const phoneMasked = redactMaskPhone(normPhone || normalizedPhone);
        const cleanContactId = contactId !== undefined && contactId !== null ? String(contactId) : null;
        const cleanName = recipientName ? String(recipientName).trim().slice(0, 191) : null;
        const msgDate = lastMessageAt ? new Date(lastMessageAt) : undefined;

        try {
            return await prisma.shipmentConversationLink.upsert({
                where: {
                    shipmentId_partyRole_chatwootInboxId: {
                        shipmentId: String(shipmentId),
                        partyRole: canonicalRole,
                        chatwootInboxId: activeInboxId
                    }
                },
                create: {
                    shipmentId: String(shipmentId),
                    trackingNumber: String(trackingNumber || ''),
                    partyRole: canonicalRole,
                    chatwootAccountId: activeAccountId,
                    chatwootInboxId: activeInboxId,
                    chatwootContactId: cleanContactId,
                    chatwootConversationId: String(conversationId),
                    recipientPhoneHash: phoneHash,
                    recipientPhoneMasked: phoneMasked,
                    recipientName: cleanName,
                    ...(msgDate ? { lastMessageAt: msgDate } : {})
                },
                update: {
                    ...(trackingNumber ? { trackingNumber: String(trackingNumber) } : {}),
                    chatwootAccountId: activeAccountId,
                    ...(cleanContactId ? { chatwootContactId: cleanContactId } : {}),
                    chatwootConversationId: String(conversationId),
                    ...(phoneHash ? { recipientPhoneHash: phoneHash } : {}),
                    ...(phoneMasked ? { recipientPhoneMasked: phoneMasked } : {}),
                    ...(cleanName ? { recipientName: cleanName } : {}),
                    ...(msgDate ? { lastMessageAt: msgDate } : {})
                }
            });
        } catch (err) {
            logger.warn(`[chatwoot] linkShipmentConversation failed for shipment=${shipmentId} role=${canonicalRole}: ${err.message}`);
            return null;
        }
    }

    _filterConversationsByInbox(conversations, activeInboxId) {
        if (!Array.isArray(conversations) || !activeInboxId) return [];
        return conversations.filter(conv => {
            const convInboxId = conv?.inbox_id ?? conv?.inbox?.id;
            return convInboxId !== undefined && convInboxId !== null && String(convInboxId) === String(activeInboxId);
        });
    }

    _sortConversationsByRank(conversations) {
        const rankConversation = (conv) => {
            const isOpen = !['resolved', 'closed'].includes(conv.status);
            const canReply = conv.can_reply === true;
            return (canReply ? 50 : 0) + (isOpen ? 20 : 0);
        };

        return conversations.slice().sort((a, b) => {
            const rankDiff = rankConversation(b) - rankConversation(a);
            if (rankDiff !== 0) return rankDiff;
            const actDiff = (Number(b.last_activity_at) || 0) - (Number(a.last_activity_at) || 0);
            if (actDiff !== 0) return actDiff;
            return (Number(b.id) || 0) - (Number(a.id) || 0);
        });
    }

    _pickBestConversation(conversations, activeInboxId) {
        const filtered = this._filterConversationsByInbox(conversations, activeInboxId);
        if (filtered.length === 0) return null;
        return this._sortConversationsByRank(filtered)[0];
    }

    _pickBestLegacyConversation(conversations, activeInboxId) {
        if (!Array.isArray(conversations) || !activeInboxId) return null;
        const legacy = conversations.filter(conv => {
            const convInboxId = conv?.inbox_id ?? conv?.inbox?.id;
            return convInboxId !== undefined && convInboxId !== null && String(convInboxId) !== String(activeInboxId);
        });
        if (legacy.length === 0) return null;
        return this._sortConversationsByRank(legacy)[0];
    }

    async _findContactReadOnly(phone, activeAccountId, requestHeaders = undefined) {
        if (!phone) return null;
        const cleanDigits = String(phone).replace(/\D/g, '');
        const queries = [phone, cleanDigits].filter((q, idx, arr) => Boolean(q) && arr.indexOf(q) === idx);

        for (const q of queries) {
            try {
                const res = await this.request(
                    'get',
                    `/api/v1/accounts/${activeAccountId}/contacts/search`,
                    undefined,
                    { q },
                    requestHeaders
                );
                const contacts = res?.payload || res?.data || res || [];
                if (Array.isArray(contacts)) {
                    const matched = contacts.find(c => phonesMatch(c.phone_number || c.phoneNumber, phone));
                    if (matched?.id) return matched;
                }
            } catch (err) {
                if (err?.response?.status === 401 || err?.response?.status === 403) {
                    throw err;
                }
                logger.debug(`[chatwoot] read-only contact search failed ${maskPhone(phone)}: ${err.response?.status || err.message}`);
            }
        }
        return null;
    }

    async resolveCanonicalConversationForParty({
        shipment,
        role,
        createIfMissing = false,
        requestHeaders = undefined,
        accountId = null,
        inboxId = null
    } = {}) {
        await this.refreshDbCredentialsIfNeeded();
        const cw = getChatwootConfig();
        const activeAccountId = String(accountId || cw.accountId || '1');
        const activeInboxId = inboxId !== null && inboxId !== undefined
            ? String(inboxId)
            : (cw.inboxId ? String(cw.inboxId) : null);

        const partyRole = role ? normalizePartyRole(role) : 'sender';
        if (!partyRole) {
            const err = new Error(`Invalid party role: ${role}`);
            err.code = 'INVALID_PARTY_ROLE';
            err.status = 400;
            throw err;
        }

        const resolvedParties = whatsappPolicyEngine.resolveShipmentParties(shipment);
        const rawParty = partyRole === 'sender' ? resolvedParties.shipper : resolvedParties.receiver;
        const partyPhone = rawParty?.phone ? normalizeE164Phone(rawParty.phone, rawParty.countryCode || '965') : null;
        const phoneHash = partyPhone ? hashNormalizedPhone(partyPhone) : null;
        const phoneMasked = partyPhone ? redactMaskPhone(partyPhone) : null;
        const partyName = rawParty?.name || null;

        const party = {
            role: partyRole,
            name: partyName,
            phone: partyPhone,
            phoneMasked,
            phoneHash,
            hasPhone: Boolean(partyPhone)
        };

        const emptyResult = (contact = null, legacyConversation = null) => ({
            partyRole,
            exists: false,
            created: false,
            accountId: activeAccountId,
            inboxId: activeInboxId,
            conversationId: null,
            conversation: null,
            legacyConversation: legacyConversation || null,
            legacyConversationId: legacyConversation?.id ? String(legacyConversation.id) : null,
            contactId: contact?.id ? String(contact.id) : null,
            contact: contact || null,
            party,
            windowStatus: null,
            link: null
        });

        if (!activeInboxId || !partyPhone) {
            if (createIfMissing && !activeInboxId) {
                const err = new Error('Active Chatwoot WhatsApp inbox is not configured');
                err.code = 'INBOX_NOT_CONFIGURED';
                err.status = 500;
                throw err;
            }
            if (createIfMissing && !partyPhone) {
                const err = new Error(`No valid phone number for shipment ${partyRole}`);
                err.code = 'MISSING_PARTY_PHONE';
                err.status = 400;
                throw err;
            }
            return emptyResult(null);
        }

        const buildResolvedResult = async ({ conversation, contact, link = null, created = false }) => {
            const convInboxId = conversation?.inbox_id ?? conversation?.inbox?.id;
            if (!conversation?.id || convInboxId === undefined || convInboxId === null || String(convInboxId) !== String(activeInboxId)) {
                return null;
            }
            const resolvedContactId = contact?.id
                ? String(contact.id)
                : (link?.chatwootContactId || (conversation.meta?.sender?.id ? String(conversation.meta.sender.id) : null));
            const resolvedContact = contact || conversation.meta?.sender || null;
            const persistedLink = link || (shipment?.id
                ? await this.linkShipmentConversation({
                    shipmentId: shipment.id,
                    trackingNumber: shipment.trackingNumber,
                    partyRole,
                    accountId: activeAccountId,
                    inboxId: activeInboxId,
                    contactId: resolvedContactId,
                    conversationId: String(conversation.id),
                    normalizedPhone: partyPhone,
                    recipientName: partyName,
                    lastMessageAt: conversation.last_activity_at
                        ? new Date(typeof conversation.last_activity_at === 'number' && conversation.last_activity_at < 1e12 ? conversation.last_activity_at * 1000 : conversation.last_activity_at)
                        : undefined
                })
                : null);

            const channelType = conversation.meta?.channel || conversation.channel || null;
            const windowStatus = created
                ? {
                    inside24hWindow: false,
                    lastIncomingMessage: null,
                    lastIncomingTimestamp: null,
                    expiresAt: null,
                    remainingSeconds: 0,
                    reason: 'NO_INCOMING_MESSAGES'
                }
                : await this.checkCustomer24hWindow(conversation.id, { channelType, requestHeaders });

            return {
                partyRole,
                exists: true,
                created,
                accountId: activeAccountId,
                inboxId: activeInboxId,
                conversationId: String(conversation.id),
                conversation,
                contactId: resolvedContactId,
                contact: resolvedContact,
                party,
                windowStatus,
                link: persistedLink
            };
        };

        const verifyConversationById = async (conversationId) => {
            if (!conversationId) return null;
            try {
                const res = await this.request(
                    'get',
                    `/api/v1/accounts/${activeAccountId}/conversations/${conversationId}`,
                    undefined,
                    undefined,
                    requestHeaders
                );
                const conv = res?.payload || res?.data || res;
                const convInboxId = conv?.inbox_id ?? conv?.inbox?.id;
                if (conv?.id && convInboxId !== undefined && convInboxId !== null && String(convInboxId) === String(activeInboxId)) {
                    return conv;
                }
                return null;
            } catch (err) {
                if (err?.response?.status === 401 || err?.response?.status === 403) {
                    throw err;
                }
                return null;
            }
        };

        // 0. Check ShipmentNotificationLog for this shipment & partyRole (authoritative for existing shipments & repairs drifted links)
        if ((shipment?.id || shipment?.trackingNumber) && prisma?.shipmentNotificationLog?.findFirst) {
            const roleAliases = partyRole === 'sender'
                ? ['sender', 'shipper', 'merchant']
                : ['receiver', 'consignee', 'customer'];
            const orConditions = [
                ...(shipment?.id ? [{ shipmentId: String(shipment.id) }] : []),
                ...(shipment?.trackingNumber ? [{ trackingNumber: String(shipment.trackingNumber) }] : [])
            ];
            if (orConditions.length > 0) {
                try {
                    const latestLogged = await prisma.shipmentNotificationLog.findFirst({
                        where: {
                            OR: orConditions,
                            recipientRole: { in: roleAliases },
                            chatwootConversationId: { not: null }
                        },
                        orderBy: { updatedAt: 'desc' }
                    });
                    if (latestLogged?.chatwootConversationId) {
                        const conv = await verifyConversationById(latestLogged.chatwootConversationId);
                        if (conv) {
                            const resolved = await buildResolvedResult({
                                conversation: conv,
                                contact: conv.meta?.sender || null,
                                created: false
                            });
                            if (resolved) return resolved;
                        }
                    }
                } catch (err) {
                    if (err?.response?.status === 401 || err?.response?.status === 403) throw err;
                }
            }
        }

        // 1. Check ShipmentConversationLink for (shipmentId, partyRole, activeInboxId)
        if (shipment?.id && prisma?.shipmentConversationLink?.findUnique) {
            try {
                const existingLink = await prisma.shipmentConversationLink.findUnique({
                    where: {
                        shipmentId_partyRole_chatwootInboxId: {
                            shipmentId: String(shipment.id),
                            partyRole,
                            chatwootInboxId: activeInboxId
                        }
                    }
                });
                if (existingLink?.chatwootConversationId && (!existingLink.recipientPhoneHash || existingLink.recipientPhoneHash === phoneHash)) {
                    const conv = await verifyConversationById(existingLink.chatwootConversationId);
                    if (conv) {
                        const resolved = await buildResolvedResult({ conversation: conv, contact: conv.meta?.sender || null, link: existingLink, created: false });
                        if (resolved) return resolved;
                    }
                }
            } catch (err) {
                if (err?.response?.status === 401 || err?.response?.status === 403) throw err;
            }
        }

        // 2. Check ShipmentConversationLink by (recipientPhoneHash, activeInboxId) across shipments
        if (phoneHash && prisma?.shipmentConversationLink?.findFirst) {
            try {
                const phoneLink = await prisma.shipmentConversationLink.findFirst({
                    where: {
                        recipientPhoneHash: phoneHash,
                        chatwootInboxId: activeInboxId
                    },
                    orderBy: { updatedAt: 'desc' }
                });
                if (phoneLink?.chatwootConversationId) {
                    const conv = await verifyConversationById(phoneLink.chatwootConversationId);
                    if (conv) {
                        const resolved = await buildResolvedResult({ conversation: conv, contact: conv.meta?.sender || null, created: false });
                        if (resolved) return resolved;
                    }
                }
            } catch (err) {
                if (err?.response?.status === 401 || err?.response?.status === 403) throw err;
            }
        }

        // 3. Read-only lookup of Chatwoot contact & conversations strictly on activeInboxId
        const lookupContactAndConversation = async () => {
            const contact = await this._findContactReadOnly(partyPhone, activeAccountId, requestHeaders);
            if (!contact?.id) return { contact: null, conversation: null, legacyConversation: null };

            try {
                const convRes = await this.request(
                    'get',
                    `/api/v1/accounts/${activeAccountId}/contacts/${contact.id}/conversations`,
                    undefined,
                    undefined,
                    requestHeaders
                );
                const allConvs = convRes?.payload || convRes?.data || convRes || [];
                const bestConv = this._pickBestConversation(allConvs, activeInboxId);
                const legacyConv = (!bestConv && !createIfMissing)
                    ? this._pickBestLegacyConversation(allConvs, activeInboxId)
                    : null;
                return { contact, conversation: bestConv, legacyConversation: legacyConv };
            } catch (err) {
                if (err?.response?.status === 401 || err?.response?.status === 403) throw err;
                return { contact, conversation: null, legacyConversation: null };
            }
        };

        const initial = await lookupContactAndConversation();
        if (initial.conversation) {
            const resolved = await buildResolvedResult({ conversation: initial.conversation, contact: initial.contact, created: false });
            if (resolved) return resolved;
        }

        // Read-only mode stops here without mutating Chatwoot
        if (!createIfMissing) {
            return emptyResult(initial.contact, initial.legacyConversation);
        }

        // 4. Create under WhatsAppQueueLease lock (`cw_conv:<inboxId>:<phoneHash>`, 15s TTL)
        const lockKey = `cw_conv:${activeInboxId}:${phoneHash}`;
        const ownerId = whatsappDispatch.generateOwnerId ? whatsappDispatch.generateOwnerId('cw_conv') : `cw_conv:${process.pid}:${Date.now()}`;
        let leaseAcquired = false;

        if (typeof whatsappDispatch.acquireQueueLease === 'function') {
            try {
                const lease = await whatsappDispatch.acquireQueueLease({
                    lockKey,
                    ownerId,
                    ttlMs: 15000,
                    metadata: { shipmentId: shipment?.id || null, partyRole, inboxId: activeInboxId }
                });
                leaseAcquired = Boolean(lease?.acquired && !lease?.unavailable);
            } catch (leaseErr) {
                logger.warn(`[chatwoot] canonical conversation lease error ${lockKey}: ${leaseErr.message}`);
            }
        }

        try {
            // Re-check inside lock
            const recheck = await lookupContactAndConversation();
            if (recheck.conversation) {
                const resolved = await buildResolvedResult({ conversation: recheck.conversation, contact: recheck.contact, created: false });
                if (resolved) return resolved;
            }

            let contact = recheck.contact;
            if (!contact?.id) {
                const contactPayload = {
                    inbox_id: Number(activeInboxId),
                    name: partyName || partyPhone,
                    phone_number: partyPhone,
                    custom_attributes: compactObject({
                        shipment_tracking_number: shipment?.trackingNumber,
                        shipment_id: shipment?.id,
                        role: partyRole,
                        recipient_role: partyRole
                    })
                };
                const createdContactRes = await this.request(
                    'post',
                    `/api/v1/accounts/${activeAccountId}/contacts`,
                    contactPayload,
                    undefined,
                    requestHeaders
                );
                contact = createdContactRes?.payload?.contact || createdContactRes?.payload || createdContactRes;
            }

            if (!contact?.id) {
                throw new Error('Failed to resolve or create Chatwoot contact');
            }

            const cleanDigits = partyPhone.replace(/\D/g, '');
            const inboxes = contact.contact_inboxes || contact.contactInboxes || [];
            const matchingInbox = Array.isArray(inboxes)
                ? inboxes.find(item => String(item.inbox?.id || item.inbox_id) === String(activeInboxId))
                : null;

            const convPayload = compactObject({
                source_id: matchingInbox?.source_id || cleanDigits || `contact:${contact.id}:whatsapp`,
                inbox_id: Number(activeInboxId),
                contact_id: Number(contact.id),
                status: 'open',
                custom_attributes: compactObject({
                    shipment_tracking_number: shipment?.trackingNumber,
                    shipment_id: shipment?.id,
                    recipient_role: partyRole
                })
            });

            const createdConvRes = await this.request(
                'post',
                `/api/v1/accounts/${activeAccountId}/conversations`,
                convPayload,
                undefined,
                requestHeaders
            );
            const createdConv = createdConvRes?.payload || createdConvRes;
            if (createdConv && createdConv.inbox_id === undefined && createdConv.inbox?.id === undefined) {
                createdConv.inbox_id = Number(activeInboxId);
            }

            const resolved = await buildResolvedResult({ conversation: createdConv, contact, created: true });
            if (resolved) return resolved;

            return emptyResult(contact);
        } finally {
            if (leaseAcquired && typeof whatsappDispatch.releaseQueueLease === 'function') {
                await whatsappDispatch.releaseQueueLease({ lockKey, ownerId }).catch(() => {});
            }
        }
    }

    async resolveShipmentPartySummaries({ shipment, requestHeaders = undefined } = {}) {
        await this.refreshDbCredentialsIfNeeded();
        const cw = getChatwootConfig();
        const accountId = String(cw.accountId || '1');
        const activeInboxId = cw.inboxId ? String(cw.inboxId) : null;

        const [senderRes, receiverRes] = await Promise.all([
            this.resolveCanonicalConversationForParty({
                shipment,
                role: 'sender',
                createIfMissing: false,
                requestHeaders,
                accountId,
                inboxId: activeInboxId
            }),
            this.resolveCanonicalConversationForParty({
                shipment,
                role: 'receiver',
                createIfMissing: false,
                requestHeaders,
                accountId,
                inboxId: activeInboxId
            })
        ]);

        const toSummary = (res) => {
            const rawLastActivity = res.conversation?.last_activity_at;
            let lastMessageAt = res.link?.lastMessageAt || null;
            if (rawLastActivity) {
                const ms = typeof rawLastActivity === 'number' && rawLastActivity < 1e12
                    ? rawLastActivity * 1000
                    : new Date(rawLastActivity).getTime();
                if (Number.isFinite(ms) && ms > 0) {
                    lastMessageAt = new Date(ms);
                }
            }
            const legacyConvInboxId = res.legacyConversation?.inbox_id ?? res.legacyConversation?.inbox?.id;
            return {
                role: res.partyRole,
                name: res.party.name,
                phone: res.party.phone,
                phoneMasked: res.party.phoneMasked,
                hasPhone: res.party.hasPhone,
                exists: res.exists,
                conversationId: res.conversationId,
                legacyConversationId: res.legacyConversationId || null,
                legacyInboxId: legacyConvInboxId !== undefined && legacyConvInboxId !== null ? String(legacyConvInboxId) : null,
                contactId: res.contactId,
                inboxId: res.inboxId,
                unreadCount: Number(res.conversation?.unread_count ?? 0),
                status: res.conversation?.status || null,
                lastMessageAt
            };
        };

        const senderSummary = toSummary(senderRes);
        const receiverSummary = toSummary(receiverRes);
        const sameContact = Boolean(
            senderRes.party.phone &&
            receiverRes.party.phone &&
            phonesMatch(senderRes.party.phone, receiverRes.party.phone)
        );
        const defaultRole = (!senderSummary.exists && receiverSummary.exists) ? 'receiver' : 'sender';

        return {
            defaultRole,
            sameContact,
            accountId,
            activeInboxId,
            parties: {
                sender: senderSummary,
                receiver: receiverSummary
            }
        };
    }

    async sendMessage(conversationId, payload, options = {}) {
        const cw = getChatwootConfig();
        const hasTemplateName = Boolean(payload?.template_params?.name || payload?.templateName);
        const isTemplateOption = options.isTemplate === true || options.isTemplate === 'true';
        const isTemplate = hasTemplateName || isTemplateOption;

        if (isTemplateOption && !hasTemplateName) {
            throw new Error('Template dispatch requires a named template payload');
        }

        // Internal notes stay in Inbox and do not use the WhatsApp reply window.
        if (!isTemplate && payload?.private !== true && !options.skipWindowCheck) {
            const windowStatus = await this.checkCustomer24hWindow(conversationId, options);
            if (!windowStatus.inside24hWindow) {
                const err = new Error('Free-text messages are prohibited outside the 24-hour customer service window. An approved Meta template is required.');
                err.code = 'OUTSIDE_24H_WINDOW';
                err.status = 400;
                err.windowStatus = windowStatus;
                throw err;
            }
        }

        // Support per-agent token override
        let headers = undefined;
        if (options.userAccessToken) {
            headers = { api_access_token: options.userAccessToken };
            if (!process.env.JEST_WORKER_ID && process.env.NODE_ENV !== 'test') {
                headers['api-access-token'] = options.userAccessToken;
            }
        } else if (isPlaceholderToken(config.chatwoot?.apiAccessToken)) {
            await this.refreshDbCredentialsIfNeeded();
        }

        const client = this.getClient();
        const response = await client.request({
            method: 'post',
            url: `/api/v1/accounts/${cw.accountId}/conversations/${conversationId}/messages`,
            data: payload,
            headers
        });

        logger.info(`[chatwoot] message submitted conversation=${conversationId}`);
        return response.data;
    }

    async resolveEffectiveTemplatePayload({ eventType, context, target, chosenTemplate, customMessage }) {
        const syncedTemplates = await this.getInboxTemplates();
        let effectiveTemplateName = chosenTemplate;

        if (effectiveTemplateName === 'shipment_confirmation_2' && !Array.isArray(syncedTemplates)) {
            throw new Error('Unable to verify approved Chatwoot template shipment_confirmation_2 for the configured inbox');
        }

        if (Array.isArray(syncedTemplates)) {
            const existsInInbox = syncedTemplates.some(t => t.name === effectiveTemplateName);
            if (!existsInInbox) {
                if (effectiveTemplateName === 'shipment_confirmation_2') {
                    throw new Error('Required approved Chatwoot template shipment_confirmation_2 is not available in the configured inbox');
                } else if (syncedTemplates.some(t => t.name === 'new_shipment_created')) {
                    effectiveTemplateName = 'new_shipment_created';
                } else if (syncedTemplates.some(t => t.name === 'shipment_confirmation_2')) {
                    effectiveTemplateName = 'shipment_confirmation_2';
                }
            }
        }

        const matchedInboxTemplate = Array.isArray(syncedTemplates)
            ? (syncedTemplates.find(t => t.name === effectiveTemplateName && String(t.language || '').toLowerCase() === 'en_us')
                || syncedTemplates.find(t => t.name === effectiveTemplateName))
            : null;

        if (
            effectiveTemplateName === 'new_shipment_created' ||
            effectiveTemplateName === 'shipment_confirmation_2' ||
            effectiveTemplateName === 'shipment_tracking_quick' ||
            effectiveTemplateName === 'payment_request_v1' ||
            effectiveTemplateName === 'location_request_v1' ||
            effectiveTemplateName === 'return_portal_v1'
        ) {
            const syncedParams = buildSyncedTemplatePayload(effectiveTemplateName, eventType, context, target, customMessage, matchedInboxTemplate);
            return {
                templateName: syncedParams.name,
                payload: {
                    message_type: 'outgoing',
                    private: false,
                    content: buildApprovedTemplateContent(effectiveTemplateName, context, syncedParams) || buildPlainContent(eventType, context, target),
                    template_params: syncedParams
                }
            };
        }

        const { payload } = buildMessagePayload(eventType, context, target, effectiveTemplateName);
        if (payload) {
            return { templateName: effectiveTemplateName, payload };
        }

        return {
            templateName: effectiveTemplateName,
            payload: {
                message_type: 'outgoing',
                private: false,
                content: buildPlainContent(eventType, context, target),
                template_params: {
                    name: effectiveTemplateName,
                    category: effectiveTemplateName === 'otptargetlogin' ? 'AUTHENTICATION' : 'UTILITY',
                    language: getTemplateLanguage(effectiveTemplateName),
                    processed_params: formatProcessedParams(buildTemplateParameters(context, target)),
                    parameters: buildTemplateParameters(context, target)
                }
            }
        };
    }

    async dispatchSingleNotification({
        shipment,
        eventType,
        recipientRole,
        recipientPhone,
        recipientName,
        templateName,
        customMessage,
        buttonUrlParam,
        logId
    }) {
        const context = buildShipmentNotificationContext(shipment);
        const target = {
            role: recipientRole || 'receiver',
            phone: recipientPhone,
            name: recipientName
        };

        if (!this.isConfigured()) {
            throw new Error('Chatwoot configuration incomplete');
        }
        const chosenTemplate = templateName || CANONICAL_EVENT_TEMPLATES[eventType] || 'target_shipment_delivered';
        const contact = await this.findOrCreateContact(target, context);
        const conversation = await this.findOrCreateConversation(contact, target, context);

        const { payload: effectivePayload, templateName: effectiveTemplateName } = await this.resolveEffectiveTemplatePayload({
            eventType,
            context,
            target,
            chosenTemplate,
            customMessage
        });

        // Attach button parameters if dynamic URL button (e.g. locationToken)
        if (buttonUrlParam && effectivePayload?.template_params) {
            effectivePayload.template_params.button_params = [{ type: 'url', index: '0', parameter: buttonUrlParam }];
        }

        const messageResponse = await this.sendMessage(conversation.id, effectivePayload, { isTemplate: true });
        const cw = getChatwootConfig();
        const cwMsgId = messageResponse?.id ? String(messageResponse.id) : null;
        const cwSourceId = messageResponse?.source_id ? String(messageResponse.source_id) : null;

        if (shipment?.id && conversation?.id && cw.inboxId) {
            await this.linkShipmentConversation({
                shipmentId: shipment.id,
                trackingNumber: shipment.trackingNumber,
                partyRole: target.role,
                accountId: cw.accountId,
                inboxId: cw.inboxId,
                contactId: contact?.id ? String(contact.id) : null,
                conversationId: String(conversation.id),
                normalizedPhone: recipientPhone,
                recipientName,
                lastMessageAt: new Date()
            }).catch(() => null);
        }

        if (logId) {
            await prisma.shipmentNotificationLog.update({
                where: { id: logId },
                data: {
                    status: 'SUBMITTED',
                    provider: 'chatwoot',
                    isFallback: false,
                    fallbackReason: null,
                    chatwootAccountId: cw.accountId ? String(cw.accountId) : null,
                    chatwootInboxId: cw.inboxId ? String(cw.inboxId) : null,
                    confirmedInboxId: cw.inboxId ? String(cw.inboxId) : null,
                    chatwootContactId: contact?.id ? String(contact.id) : null,
                    chatwootConversationId: conversation?.id ? String(conversation.id) : null,
                    chatwootMessageId: cwMsgId,
                    chatwootSourceId: cwSourceId,
                    templateName: effectiveTemplateName || chosenTemplate,
                    payloadJson: redactOtpPayload(effectivePayload),
                    responseJson: redactOtpPayload(messageResponse),
                    sentAt: new Date(),
                    acceptedAt: new Date(),
                    receiptState: 'ACCEPTED'
                }
            });
        }

        return {
            messageId: cwMsgId || `cw_${Date.now()}`,
            chatwootMessageId: cwMsgId,
            chatwootSourceId: cwSourceId,
            chatwootAccountId: cw.accountId ? String(cw.accountId) : null,
            chatwootInboxId: cw.inboxId ? String(cw.inboxId) : null,
            chatwootContactId: contact?.id ? String(contact.id) : null,
            chatwootConversationId: conversation?.id ? String(conversation.id) : null,
            payload: redactOtpPayload(effectivePayload),
            contact,
            conversation,
            response: messageResponse
        };
    }

    async sendDirectOtp({ phone, name, otp, pollDelaysMs = undefined }) {
        if (!phone || !otp) {
            throw new Error('Inbox template dispatch requires a phone number and OTP');
        }
        await this.refreshDbCredentialsIfNeeded();
        if (!this.isConfigured()) {
            throw new Error('Inbox template dispatch configuration incomplete');
        }

        const templates = await this.getInboxTemplates();
        const otpTemplate = Array.isArray(templates)
            ? (templates.find(t => t.name === 'otptargetlogin' && String(t.language || '').toLowerCase() === 'en_us')
                || templates.find(t => t.name === 'otptargetlogin'))
            : null;
        if (!otpTemplate) {
            throw new Error('Approved Inbox authentication template otptargetlogin is unavailable');
        }

        const normalizedTargetPhone = normalizePhone(phone, '965');
        if (!normalizedTargetPhone) {
            throw new Error('Inbox template dispatch requires a valid phone number');
        }
        const target = { role: 'auth', name: name || 'User', phone: normalizedTargetPhone };
        const contact = await this.findOrCreateContact(target, { isAuthOtp: true });
        const conversation = await this.findOrCreateConversation(contact, target, { isAuthOtp: true });
        const messagePayload = {
            message_type: 'outgoing',
            private: false,
            content: 'Your Target Logistics login verification code.',
            template_params: {
                name: 'otptargetlogin',
                category: 'AUTHENTICATION',
                language: otpTemplate.language || 'en_US',
                // Authentication Copy Code buttons require the code as a URL-button
                // parameter in the Meta send API; Chatwoot reads it from this array.
                processed_params: {
                    body: { '1': String(otp) },
                    buttons: [{ type: 'url', parameter: String(otp) }]
                },
                parameters: [String(otp)]
            }
        };

        const messageResponse = await this.sendMessage(conversation.id, messagePayload, { isTemplate: true });

        const buildDeliveryError = async (msg) => {
            const metaCfg = cachedInboxMetaConfig.config || await this.getInboxMetaConfig().catch(() => null);
            const externalError = msg?.content_attributes?.external_error || msg?.external_error || null;
            const errText = externalError || 'Message marked failed in Chatwoot';
            const deliveryErr = new Error(`Chatwoot WhatsApp delivery failed: ${errText}`);
            deliveryErr.externalError = externalError || errText;
            if (msg?.id !== undefined && msg?.id !== null) {
                deliveryErr.chatwootMessageId = String(msg.id);
            }
            deliveryErr.phoneNumberId = metaCfg?.phoneNumberId || null;
            return deliveryErr;
        };

        if (
            String(messageResponse?.status || '').toLowerCase() === 'failed' ||
            messageResponse?.content_attributes?.external_error
        ) {
            throw await buildDeliveryError(messageResponse);
        }

        if (messageResponse?.id && conversation?.id) {
            const cw = getChatwootConfig();
            const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);
            const delays = Array.isArray(pollDelaysMs) ? pollDelaysMs : (isTestEnv ? [0] : [1500, 1500]);

            for (const delayMs of delays) {
                if (delayMs > 0) {
                    await new Promise(resolve => setTimeout(resolve, delayMs));
                }
                let messagesList = null;
                try {
                    const messagesRes = await this.request('get', `/api/v1/accounts/${cw.accountId}/conversations/${conversation.id}/messages`);
                    messagesList = messagesRes?.payload
                        || messagesRes?.data?.payload
                        || (Array.isArray(messagesRes?.data) ? messagesRes.data : (Array.isArray(messagesRes) ? messagesRes : []));
                } catch (pollErr) {
                    logger.debug(`[chatwoot] post-send OTP status poll failed: ${pollErr.message}`);
                    break;
                }

                if (!Array.isArray(messagesList) || messagesList.length === 0) {
                    break;
                }

                const matchedMsg = messagesList.find(m => String(m?.id) === String(messageResponse.id));
                if (!matchedMsg) {
                    break;
                }

                const msgStatus = String(matchedMsg.status || '').toLowerCase();
                const externalError = matchedMsg.content_attributes?.external_error || matchedMsg.external_error || null;
                if (msgStatus === 'failed' || externalError) {
                    throw await buildDeliveryError(matchedMsg);
                }
                if (msgStatus === 'delivered' || msgStatus === 'read') {
                    return { ...messageResponse, status: msgStatus };
                }
            }
        }

        return messageResponse;
    }

    async buildShipmentNotificationPreview(eventType, shipment, recipientRole = null, requestedTemplate = null) {
        const context = buildShipmentNotificationContext(shipment);
        let targets = getNotificationTargets(eventType, shipment);

        if (recipientRole) {
            const target = getPersonFromShipment(shipment, recipientRole);
            targets = target.phone ? [target] : [];
        }

        return Promise.all(targets.map(async (target) => {
            const selectedTemplate = selectNotificationTemplate(eventType, target.role, requestedTemplate);
            let { payload, templateName } = buildMessagePayload(eventType, context, target, selectedTemplate);
            let previewError = null;
            if (templateName) {
                try {
                    const resolved = await this.resolveEffectiveTemplatePayload({
                        eventType,
                        context,
                        target,
                        chosenTemplate: templateName
                    });
                    payload = resolved.payload;
                    templateName = resolved.templateName || templateName;
                } catch (error) {
                    previewError = error.message;
                    payload = null;
                }
            }
            return {
                eventType,
                recipientRole: target.role,
                recipientName: target.name || null,
                recipientPhone: maskPhone(target.phone),
                templateName,
                content: payload?.content || null,
                templateParams: payload?.template_params || null,
                canSend: Boolean(payload && target.phone && !previewError),
                previewError,
                fallbackAllowed: getChatwootConfig().allowPlainTextFallback
            };
        }));
    }

    async sendShipmentNotification(eventType, shipment, options = {}) {
        const effectiveEventType = canonicalizeLifecycleEventType(eventType);
        const whatsAppConfigService = require('./whatsAppConfig.service');
        const { getSystemSettings } = require('./systemSettings.service');

        if (isPlaceholderToken(config.chatwoot?.apiAccessToken)) {
            await this.refreshDbCredentialsIfNeeded();
        }

        const dbConfig = await whatsAppConfigService.getConfig({ internal: true }).catch(() => null);
        const systemSettings = dbConfig || getSystemSettings()?.whatsapp || {};

        const requestedRoles = options.recipientRole
            ? [options.recipientRole]
            : (EVENT_TARGETS[effectiveEventType] || EVENT_TARGETS[eventType] || []);

        if (requestedRoles.length === 0) {
            return { skipped: true, reason: 'no_targets', results: [] };
        }

        const candidates = requestedRoles.map(role => {
            const person = getPersonFromShipment(shipment, role);
            if (options.recipientPhone && !person.phone) {
                person.phone = normalizePhone(options.recipientPhone, person.countryCode);
            }
            if (options.recipientName && !person.name) {
                person.name = options.recipientName;
            }
            return person;
        });

        const context = buildShipmentNotificationContext(shipment);
        const cwPre = getChatwootConfig();
        const requireBoundSender = !cwPre.inboxId;

        const allowedEntries = [];
        const skippedResults = [];

        for (const target of candidates) {
            const policyDecision = await whatsappPolicyEngine.evaluatePolicy({
                shipment,
                shipmentId: shipment?.id || null,
                trackingNumber: shipment?.trackingNumber || null,
                eventType: effectiveEventType,
                recipientRole: target.role,
                recipientPhone: options.recipientPhone || target.phone || null,
                recipientCountryCode: target.countryCode || '965',
                recipientName: options.recipientName || target.name || null,
                templateName: options.templateName || null,
                language: options.language || null,
                category: options.category || options.messageCategory || null,
                messageAction: options.messageAction || null,
                isConfirmedResend: Boolean(options.isConfirmedResend),
                operatorReason: options.operatorReason || options.reason || null,
                confirmed: options.confirmed === true,
                quietHoursExceptionRequested: options.quietHoursExceptionRequested === true,
                hasQuietHoursBypassPermission: options.hasQuietHoursBypassPermission === true,
                existingLogId: options.existingLogId || null,
                actorId: options.actorId || null,
                actorName: options.actorName || null,
                trigger: options.trigger || (options.existingLogId ? 'QUEUED_DRAIN' : 'AUTOMATIC'),
                requireBoundSender,
                force: Boolean(options.force)
            });

            if (!policyDecision.allowed) {
                const isDeferred = policyDecision.outcome === 'DEFER_QUIET_HOURS' || policyDecision.outcome === 'DEFER_LOOKUP_ERROR';
                skippedResults.push({
                    target: target.role,
                    status: isDeferred ? 'QUEUED' : 'SKIPPED',
                    reason: policyDecision.reasonCode,
                    reasonMessage: policyDecision.reason,
                    logId: policyDecision.logId || null,
                    decisionId: policyDecision.decisionId || null,
                    queuedDueAt: policyDecision.queuedDueAt || null
                });
                continue;
            }

            allowedEntries.push({ target, policyDecision });
        }

        if (allowedEntries.length === 0) {
            const firstReasonCode = skippedResults[0]?.reason || 'policy_blocked';
            const mappedReason = firstReasonCode === 'EVENT_RULE_DISABLED'
                ? 'event_rule_disabled'
                : (firstReasonCode === 'ORG_WHATSAPP_DISABLED' ? 'organization_disabled' : firstReasonCode);
            return {
                skipped: true,
                reason: mappedReason,
                results: skippedResults
            };
        }

        const results = [...skippedResults];

        // Resolve configured fallback provider (for operator approval creation only; NEVER silent auto-failover)
        const rawFallbackProvider = systemSettings.fallbackProvider === undefined || systemSettings.fallbackProvider === null || systemSettings.fallbackProvider === ''
            ? 'NONE'
            : systemSettings.fallbackProvider;
        const normalizedFallback = String(rawFallbackProvider).trim().toUpperCase();
        const resolvedFallbackProvider = normalizedFallback === 'TARGET_MSG'
            ? 'SHIPMENT_WHATSAPP'
            : normalizedFallback;
        const SUPPORTED_FALLBACK_PROVIDERS = new Set(['META', 'EVOLUTION', 'SHIPMENT_WHATSAPP', 'CHATWOOT']);
        const fallbackProvider = SUPPORTED_FALLBACK_PROVIDERS.has(resolvedFallbackProvider)
            ? resolvedFallbackProvider
            : null;

        for (const { target, policyDecision } of allowedEntries) {
            const activeProvider = policyDecision.intendedProvider || systemSettings.provider || 'CHATWOOT';
            const selectedTemplate = policyDecision.templateName
                || selectNotificationTemplate(effectiveEventType, target.role, options.templateName);

            // Non-Chatwoot providers delegate to whatsappIntegration with pre-evaluated policy
            if (activeProvider === 'SHIPMENT_WHATSAPP' || activeProvider === 'TARGET_MSG' || activeProvider === 'META' || activeProvider === 'EVOLUTION' || activeProvider === 'MOCK') {
                const whatsappIntegration = require('./whatsappIntegration.service');
                try {
                    const res = await whatsappIntegration.sendNotification({
                        shipment,
                        recipientRole: target.role,
                        recipientPhone: policyDecision.deliveryRecipient?.phone || target.phone,
                        recipientCountryCode: target.countryCode,
                        recipientName: policyDecision.deliveryRecipient?.name || target.name,
                        eventType: options.fallbackEventType || effectiveEventType,
                        templateName: selectedTemplate,
                        language: policyDecision.templateLanguage || options.language || 'en_US',
                        provider: activeProvider,
                        existingLogId: options.existingLogId || null,
                        operatorReason: options.operatorReason || options.reason || null,
                        actorId: options.actorId || null,
                        actorName: options.actorName || null,
                        preEvaluatedPolicy: policyDecision
                    });
                    results.push({
                        target: target.role,
                        status: res.status || 'SUBMITTED',
                        externalMessageId: res.externalMessageId || null,
                        logId: res.logId || null
                    });
                } catch (err) {
                    const cleanErr = sanitizeErrorMessage(err);
                    logger.error(`[WhatsApp ${activeProvider}] dispatch error: ${cleanErr}`);
                    results.push({ target: target.role, status: 'FAILED', error: cleanErr });
                }
                continue;
            }

            // CHATWOOT dispatch path
            const cw = getChatwootConfig();
            const extraData = {
                messageCategory: policyDecision.messageCategory || 'SHIPMENT_LIFECYCLE',
                notificationKey: policyDecision.notificationKey || null,
                dedupeKey: policyDecision.dedupeKey || null,
                configVersion: policyDecision.configVersion || null,
                ruleVersion: policyDecision.ruleVersion || null,
                intendedSenderId: policyDecision.intendedSender?.senderId || cw.expectedSenderId || null,
                intendedSenderPhone: policyDecision.intendedSender?.senderPhoneMasked || null,
                intendedInboxId: cw.inboxId || policyDecision.intendedSender?.inboxId || null,
                operatorReason: options.operatorReason || options.reason || null,
                initiatedById: options.actorId || null,
                initiatedByName: options.actorName || null
            };

            const log = await this.createLog({
                shipment,
                eventType: effectiveEventType,
                target,
                status: 'PENDING',
                force: Boolean(options.isConfirmedResend),
                existingLogId: options.existingLogId || null,
                extraData
            });

            if (!log) {
                results.push({ target: target.role, status: 'SKIPPED', reason: 'already_sent' });
                continue;
            }

            const requiresApprovedConfirmation = selectedTemplate === 'shipment_confirmation_2';
            const canRequestFallbackApproval = Boolean(
                fallbackProvider &&
                fallbackProvider !== 'CHATWOOT' &&
                !options.disableProviderFallback &&
                !requiresApprovedConfirmation
            );

            if (!cw.enabled || !this.isConfigured()) {
                const reasonText = !cw.enabled ? 'Chatwoot disabled' : 'Chatwoot configuration incomplete (or inbox unbound)';
                await this.updateLog(log.id, {
                    status: 'FAILED',
                    templateName: selectedTemplate,
                    errorMessage: reasonText,
                    sentAt: null
                }).catch(error => logger.warn(`[chatwoot] failed to update config skip log: ${error.message}`));

                let fallbackApproval = null;
                if (canRequestFallbackApproval) {
                    fallbackApproval = await whatsappFallbackApproval.createPendingFallback({
                        notificationLogId: log.id,
                        previousAttemptEvidence: {
                            provider: 'CHATWOOT',
                            error: reasonText,
                            intendedInboxId: cw.inboxId || null
                        },
                        requestedProvider: fallbackProvider,
                        requestReason: reasonText,
                        requestedById: options.actorId || null,
                        requestedByName: options.actorName || null
                    }).catch(fbErr => {
                        logger.warn(`[chatwoot] failed to create pending fallback approval: ${fbErr.message}`);
                        return null;
                    });
                }

                results.push({
                    target: target.role,
                    status: 'FAILED',
                    reason: !cw.enabled ? 'disabled' : 'not_configured',
                    error: reasonText,
                    logId: log.id,
                    fallbackApprovalRequired: Boolean(fallbackApproval),
                    fallbackApprovalId: fallbackApproval?.id || null
                });
                continue;
            }

            const initialBuild = buildMessagePayload(effectiveEventType, context, target, selectedTemplate);
            let payload = initialBuild.payload;
            let templateName = initialBuild.templateName;

            if (!payload) {
                logger.info(`[chatwoot] skipped disabled plain fallback ${effectiveEventType} ${target.role}`);
                await this.updateLog(log.id, {
                    status: 'SKIPPED',
                    templateName,
                    payloadJson: { reason: 'template_missing_plain_fallback_disabled' },
                    errorMessage: 'Template config missing and plain-text fallback disabled',
                    sentAt: null
                });
                results.push({ target: target.role, status: 'SKIPPED', reason: 'template_missing', logId: log.id });
                continue;
            }

            if (templateName) {
                try {
                    const resolved = await this.resolveEffectiveTemplatePayload({
                        eventType: effectiveEventType,
                        context,
                        target,
                        chosenTemplate: templateName
                    });
                    if (resolved?.payload) {
                        payload = resolved.payload;
                        templateName = resolved.templateName || templateName;
                    }
                } catch (error) {
                    const message = sanitizeErrorMessage(error.response?.data?.message || error.message);
                    await this.updateLog(log.id, {
                        status: 'FAILED',
                        templateName,
                        errorMessage: message,
                        payloadJson: { reason: 'approved_template_unavailable' },
                        sentAt: null
                    });
                    results.push({ target: target.role, status: 'FAILED', reason: 'approved_template_unavailable', error: message, logId: log.id });
                    continue;
                }
            }

            const redactedPayload = redactOtpPayload(payload);
            const attempt = await whatsappDispatch.beginDispatchAttempt({
                notificationLogId: log.id,
                provider: 'CHATWOOT',
                intendedSender: {
                    senderId: policyDecision.intendedSender?.senderId || cw.expectedSenderId || null,
                    senderPhone: policyDecision.intendedSender?.senderPhoneMasked || cw.expectedSenderPhone || null,
                    inboxId: cw.inboxId
                },
                templateName,
                language: policyDecision.templateLanguage || getTemplateLanguage(templateName),
                recipientPhone: target.phone,
                requestJson: redactedPayload
            }).catch(err => {
                logger.warn(`[chatwoot] beginDispatchAttempt failed: ${err.message}`);
                return null;
            });

            try {
                const contact = await this.findOrCreateContact(target, context);
                const conversation = await this.findOrCreateConversation(contact, target, context);
                const messageResponse = await this.sendMessage(conversation.id, payload, { isTemplate: Boolean(templateName) });

                await whatsappDispatch.completeDispatchAttempt({
                    attemptId: attempt?.id || null,
                    notificationLogId: log.id,
                    status: 'SUBMITTED',
                    confirmedSender: {
                        inboxId: cw.inboxId ? String(cw.inboxId) : null
                    },
                    chatwootMessageId: messageResponse?.id ? String(messageResponse.id) : null,
                    chatwootSourceId: messageResponse?.source_id ? String(messageResponse.source_id) : null,
                    chatwootConversationId: conversation?.id ? String(conversation.id) : null,
                    responseJson: {
                        contact,
                        conversation,
                        message: messageResponse
                    }
                });

                await this.updateLog(log.id, {
                    chatwootContactId: contact?.id ? String(contact.id) : null,
                    templateName,
                    payloadJson: redactedPayload,
                    errorMessage: null
                }).catch(() => {});

                if (shipment?.id && conversation?.id && cw.inboxId) {
                    await this.linkShipmentConversation({
                        shipmentId: shipment.id,
                        trackingNumber: shipment.trackingNumber,
                        partyRole: target.role,
                        accountId: cw.accountId,
                        inboxId: cw.inboxId,
                        contactId: contact?.id ? String(contact.id) : null,
                        conversationId: String(conversation.id),
                        normalizedPhone: target.phone,
                        recipientName: target.name,
                        lastMessageAt: new Date()
                    }).catch(() => null);
                }

                results.push({
                    target: target.role,
                    status: 'SUBMITTED',
                    logId: log.id,
                    chatwootMessageId: messageResponse?.id ? String(messageResponse.id) : null
                });
            } catch (error) {
                const response = error.response?.data;
                const rawMessage = response?.message || response?.error || error.message;
                const cleanMessage = sanitizeErrorMessage(rawMessage);
                logger.error(`[chatwoot] message failed ${effectiveEventType} ${shipment?.trackingNumber} ${target.role} ${maskPhone(target.phone)}: ${cleanMessage}`);

                await whatsappDispatch.completeDispatchAttempt({
                    attemptId: attempt?.id || null,
                    notificationLogId: log.id,
                    status: 'FAILED',
                    confirmedSender: {
                        inboxId: cw.inboxId ? String(cw.inboxId) : null
                    },
                    httpStatus: Number.isInteger(error.response?.status) ? error.response.status : null,
                    errorCode: error.code ? String(error.code) : null,
                    responseJson: response || { message: cleanMessage },
                    errorMessage: cleanMessage
                }).catch(updateError => logger.error(`[chatwoot] failed to complete failed dispatch attempt: ${updateError.message}`));

                await this.updateLog(log.id, {
                    templateName,
                    payloadJson: redactedPayload
                }).catch(() => {});

                let fallbackApproval = null;
                if (canRequestFallbackApproval) {
                    fallbackApproval = await whatsappFallbackApproval.createPendingFallback({
                        notificationLogId: log.id,
                        previousAttemptId: attempt?.id || null,
                        previousAttemptEvidence: {
                            provider: 'CHATWOOT',
                            httpStatus: error.response?.status || null,
                            errorCode: error.code || null,
                            error: cleanMessage,
                            intendedInboxId: cw.inboxId || null,
                            response: response ? redactOtpPayload(response) : null
                        },
                        requestedProvider: fallbackProvider,
                        requestReason: `Primary CHATWOOT dispatch failed: ${cleanMessage}`,
                        requestedById: options.actorId || null,
                        requestedByName: options.actorName || null
                    }).catch(fbErr => {
                        logger.warn(`[chatwoot] failed to create pending fallback approval: ${fbErr.message}`);
                        return null;
                    });
                }

                results.push({
                    target: target.role,
                    status: 'FAILED',
                    error: cleanMessage,
                    logId: log.id,
                    fallbackApprovalRequired: Boolean(fallbackApproval),
                    fallbackApprovalId: fallbackApproval?.id || null
                });
            }
        }

        return { skipped: false, results };
    }

    /**
     * Processes a queued notification from the durable job queue
     */
    async processQueuedNotification(payload) {
        const { eventType, shipmentId, trackingNumber, shipment: directShipment, options = {} } = payload;
        const { force: _ignoredForce, ...safeOptions } = options || {};
        let shipment = null;
        if (shipmentId || trackingNumber) {
            shipment = await prisma.shipment.findUnique({
                where: shipmentId ? { id: shipmentId } : { trackingNumber },
                include: { user: true, organization: true }
            });
        }
        if (!shipment) {
            shipment = directShipment;
        }
        if (!shipment) {
            logger.warn(`[chatwoot] Shipment not found for queued notification (${shipmentId || trackingNumber})`);
            return { skipped: true, reason: 'shipment_not_found' };
        }
        return await this.sendShipmentNotification(eventType, shipment, {
            ...safeOptions,
            trigger: safeOptions.trigger || 'QUEUED_DRAIN'
        });
    }

    /**
     * Enqueues and triggers an operational WhatsApp notification immediately
     */
    triggerShipmentNotification(eventType, shipment, options = {}) {
        // Immediate dispatch in next tick for real-time customer messaging
        setImmediate(async () => {
            try {
                await this.sendShipmentNotification(eventType, shipment, options);
            } catch (err) {
                logger.error(`[chatwoot] Immediate notification failed for ${shipment?.trackingNumber}: ${err.message}`);
                // Fallback to durable queue on failure
                try {
                    const jobQueue = require('./queue/jobQueue');
                    await jobQueue.enqueue('chatwoot_notify', {
                        eventType,
                        shipmentId: shipment?.id,
                        trackingNumber: shipment?.trackingNumber,
                        options
                    }, { maxRetries: 3, backoffMs: 10000 });
                } catch (qErr) {
                    logger.error(`[chatwoot] Failed to enqueue fallback: ${qErr.message}`);
                }
            }
        });
    }
}

const service = new ChatwootNotificationService();
service.CANONICAL_EVENT_TEMPLATES = CANONICAL_EVENT_TEMPLATES;
service.APPROVED_META_TEMPLATES = APPROVED_META_TEMPLATES;
service.normalizeInboxTemplate = normalizeInboxTemplate;
service.normalizeCatalogTemplate = normalizeCatalogTemplate;
service.renderNormalizedTemplateContent = renderNormalizedTemplateContent;
service.getTemplateLanguage = getTemplateLanguage;
service.checkCustomer24hWindow = service.checkCustomer24hWindow.bind(service);
service.dispatchSingleNotification = service.dispatchSingleNotification.bind(service);
service.getChatwootConfig = getChatwootConfig;
service.linkShipmentConversation = service.linkShipmentConversation.bind(service);
service.resolveCanonicalConversationForParty = service.resolveCanonicalConversationForParty.bind(service);
service.resolveShipmentPartySummaries = service.resolveShipmentPartySummaries.bind(service);

module.exports = service;
module.exports.CANONICAL_EVENT_TEMPLATES = CANONICAL_EVENT_TEMPLATES;
module.exports.APPROVED_META_TEMPLATES = APPROVED_META_TEMPLATES;
module.exports.normalizeInboxTemplate = normalizeInboxTemplate;
module.exports.normalizeCatalogTemplate = normalizeCatalogTemplate;
module.exports.renderNormalizedTemplateContent = renderNormalizedTemplateContent;
module.exports.getTemplateLanguage = getTemplateLanguage;
module.exports.getChatwootConfig = getChatwootConfig;
module.exports.buildShipmentNotificationContext = buildShipmentNotificationContext;
module.exports.buildPlainContent = buildPlainContent;
module.exports.buildMessagePayload = buildMessagePayload;
module.exports.getNotificationTargets = getNotificationTargets;
module.exports.isShipmentConfirmationEvent = eventType => SHIPMENT_CONFIRMATION_EVENTS.has(eventType);
module.exports.mapStatusToNotificationEvent = mapStatusToNotificationEvent;
module.exports.maskPhone = maskPhone;
module.exports.normalizePhone = normalizePhone;
module.exports.resolveUpgradedRole = resolveUpgradedRole;
module.exports.slugify = slugify;
module.exports.linkShipmentConversation = service.linkShipmentConversation;
module.exports.resolveCanonicalConversationForParty = service.resolveCanonicalConversationForParty;
module.exports.resolveShipmentPartySummaries = service.resolveShipmentPartySummaries;


