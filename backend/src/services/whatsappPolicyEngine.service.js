const crypto = require('crypto');
const { prisma } = require('../config/database');
const config = require('../config/config');
const whatsAppConfigService = require('./whatsAppConfig.service');
const { recordPolicyDecision } = require('./whatsappDecisionLog.service');
const {
    maskPhone,
    redactSecrets,
    redactOtpPayload,
    sanitizeErrorMessage
} = require('../utils/whatsappRedaction.util');

const KNOWN_COUNTRY_CODES = ['965', '966', '971', '974', '973', '968', '20'];

const STAFF_ACTION_EVENT_TO_POLICY_KEY = {
    manual_payment_request: 'payment_link',
    payment_link: 'payment_link',
    payment_request: 'payment_link',
    location_request: 'location_request',
    manual_location_request: 'location_request',
    return_portal: 'return_link',
    return_portal_request: 'return_link',
    return_link: 'return_link',
    confirmed_resend: 'confirmed_resend',
    resend: 'confirmed_resend',
    resend_update: 'confirmed_resend',
    customer_engagement: 'customer_engagement',
    reopen_session: 'customer_engagement',
    customer_inquiry: 'customer_engagement'
};

const STAFF_POLICY_KEY_TO_RULE_EVENT = {
    payment_link: 'manual_payment_request',
    location_request: 'location_request',
    return_link: 'return_portal',
    confirmed_resend: 'confirmed_resend',
    customer_engagement: 'customer_engagement'
};

const OTP_EVENTS = new Set([
    'auth_otp',
    'auth_otp_login',
    'receiver_location_otp',
    'login_otp'
]);

const BILLING_EVENTS = new Set([
    'billing_statement',
    'account_statement',
    'billing_invoice',
    'invoice_notification'
]);

const SUPPORT_EVENTS = new Set([
    'support_reply',
    'support_template',
    'support_internal_note'
]);

function normalizeE164Phone(phone, countryCode = '965') {
    if (!phone) return null;
    const str = String(phone).trim();
    if (!str || str.includes('*') || str.includes('•')) return null;

    const dialDigits = String(countryCode || '965').replace(/\D/g, '');

    if (str.startsWith('+') || str.startsWith('00')) {
        const clean = (str.startsWith('00') ? str.slice(2) : str.slice(1)).replace(/\D/g, '');
        if (clean.length >= 8 && clean.length <= 15) {
            return `+${clean}`;
        }
        return null;
    }

    const digits = str.replace(/\D/g, '');
    if (!digits) return null;

    for (const cc of KNOWN_COUNTRY_CODES) {
        if (digits.startsWith(cc) && digits.length >= cc.length + 7 && digits.length <= 15) {
            return `+${digits}`;
        }
    }

    if (digits.length === 8 && ['2', '5', '6', '9'].includes(digits[0])) {
        return `+965${digits}`;
    }

    if (dialDigits) {
        const local = (digits.startsWith('0') && dialDigits !== '1') ? digits.slice(1) : digits;
        const combined = `${dialDigits}${local}`;
        if (combined.length >= 8 && combined.length <= 15) {
            return `+${combined}`;
        }
    }

    if (digits.length >= 8 && digits.length <= 15) {
        return `+${digits}`;
    }

    return null;
}

function firstNonEmptyString(candidates, fallback = '') {
    for (const item of candidates) {
        if (typeof item === 'string' && item.trim().length > 0) {
            return item.trim();
        }
    }
    return fallback;
}

function formatDateEnGb(val, includeTime = false) {
    if (!val) return '';
    const d = val instanceof Date ? val : new Date(val);
    if (Number.isNaN(d.getTime())) return String(val);

    const opts = includeTime
        ? { timeZone: 'Asia/Kuwait', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }
        : { timeZone: 'Asia/Kuwait', day: 'numeric', month: 'long', year: 'numeric' };

    return new Intl.DateTimeFormat('en-GB', opts)
        .format(d)
        .replace(',', '')
        .replace(/\b(am|pm)\b/g, m => m.toUpperCase());
}

function resolveInvoiceRef(shipment) {
    if (!shipment) return '';
    const docs = (shipment.documents && typeof shipment.documents === 'object') ? shipment.documents : {};
    const customs = (shipment.customsInvoice && typeof shipment.customsInvoice === 'object')
        ? shipment.customsInvoice
        : ((shipment.origin?.customsInvoice && typeof shipment.origin.customsInvoice === 'object')
            ? shipment.origin.customsInvoice
            : {});

    const billId = docs.phenixBillId || shipment.phenixBillId;
    const receiptNo = docs.phenixReceiptNo || shipment.phenixReceiptNo;
    if (billId && receiptNo) return `Bill #${billId} (Receipt #${receiptNo})`;
    if (billId) return `Bill #${billId}`;
    if (receiptNo) return `Receipt #${receiptNo}`;

    const inv = docs.invoiceNumber || customs.invoiceNumber || docs.commercialInvoiceNumber || docs.customsInvoiceNumber || shipment.invoiceNumber;
    if (inv && String(inv).trim()) return String(inv).trim();

    return String(shipment.trackingNumber || '').trim();
}

function formatLocationLabel(loc) {
    if (!loc || typeof loc !== 'object') return '';
    const parts = [loc.city, loc.area || loc.state, loc.countryCode || loc.country].filter(Boolean);
    return parts.join(', ') || loc.formattedAddress || loc.address || '';
}

/**
 * Resolve shipment parties strictly separately from delivery recipient:
 * - `shipper`: ONLY from `shipment.origin`, explicit sender/merchant doc fields, or shipper user/org.
 * - `receiver`: ONLY from `shipment.destination` and explicit receiver doc fields (NEVER `customer`, `user`, or `organization`).
 *
 * @param {Object|null} shipment
 * @returns {{ shipper: { name: string, phone: string|null, countryCode: string|null }, receiver: { name: string, phone: string|null, countryCode: string|null } }}
 */
function resolveShipmentParties(shipment) {
    if (!shipment || typeof shipment !== 'object') {
        return {
            shipper: { name: '', phone: null, countryCode: null },
            receiver: { name: '', phone: null, countryCode: null }
        };
    }

    const origin = (shipment.origin && typeof shipment.origin === 'object') ? shipment.origin : {};
    const destination = (shipment.destination && typeof shipment.destination === 'object') ? shipment.destination : {};
    const docs = (shipment.documents && typeof shipment.documents === 'object') ? shipment.documents : {};

    const shipperName = firstNonEmptyString([
        origin.contactPerson,
        origin.name,
        origin.companyName,
        origin.company,
        docs.senderName,
        docs.merchantName,
        shipment.organization?.name,
        shipment.user?.name,
        shipment.customer?.name
    ], '');

    const shipperCountryCode = origin.phoneCountryCode || docs.senderPhoneCountryCode || '965';
    const shipperPhone = normalizeE164Phone(
        origin.phone || docs.senderPhone || shipment.shipperPhone || shipment.organization?.billingWhatsappNumber || shipment.organization?.phone || shipment.user?.phone || shipment.customer?.phone || null,
        shipperCountryCode
    );

    // STRICT SEPARATION: Receiver fields MUST NEVER fall back to shipper, customer, user, or organization.
    const receiverName = firstNonEmptyString([
        destination.contactPerson,
        destination.consigneeName,
        docs.receiverName,
        destination.name,
        destination.companyName,
        destination.company
    ], '');

    const receiverCountryCode = destination.phoneCountryCode || docs.receiverPhoneCountryCode || '965';
    const receiverPhone = normalizeE164Phone(
        destination.phone || docs.receiverPhone || shipment.consigneePhone || null,
        receiverCountryCode
    );

    return {
        shipper: {
            name: shipperName,
            phone: shipperPhone,
            countryCode: shipperCountryCode
        },
        receiver: {
            name: receiverName,
            phone: receiverPhone,
            countryCode: receiverCountryCode
        }
    };
}

function inferMessageCategory(ctx) {
    if (ctx.category || ctx.messageCategory) {
        return String(ctx.category || ctx.messageCategory).trim().toUpperCase();
    }
    const ev = String(ctx.eventType || '').trim().toLowerCase();
    const act = String(ctx.messageAction || '').trim().toLowerCase();
    const tpl = String(ctx.templateName || '').trim().toLowerCase();

    if (OTP_EVENTS.has(ev) || tpl === 'otptargetlogin' || act === 'otp') {
        return 'AUTH_OTP';
    }
    if (BILLING_EVENTS.has(ev) || tpl === 'account_statement_v1' || tpl === 'invoice_notification_v1') {
        return 'BILLING';
    }
    if (SUPPORT_EVENTS.has(ev) || act === 'support_reply' || act === 'internal_note') {
        return 'SUPPORT';
    }
    if (STAFF_ACTION_EVENT_TO_POLICY_KEY[ev] || STAFF_ACTION_EVENT_TO_POLICY_KEY[act] || ctx.trigger === 'MANUAL_STAFF' || ctx.isConfirmedResend) {
        return 'STAFF_ACTION';
    }
    return 'SHIPMENT_LIFECYCLE';
}

/**
 * Build the semantic source dictionary for template variable resolution.
 * Delivery recipient (`recipient.*`), shipper party (`shipper.*`), and receiver party (`receiver.*`)
 * are strictly isolated.
 */
function buildSemanticSourceMap({ shipment, org = null, parties, deliveryRecipient, ctx, now }) {
    const baseUrl = String(config.publicTrackingBaseUrl || config.frontendUrl || 'https://target-kw.com').replace(/\/+$/, '');
    const trackingNumber = String(shipment?.trackingNumber || ctx.trackingNumber || '').trim();
    const carrierCode = String(shipment?.carrierCode || 'DGR').trim();
    const carrierName = carrierCode === 'DGR' ? 'DHL Express' : carrierCode;
    const originLabel = formatLocationLabel(shipment?.origin);
    const destLabel = formatLocationLabel(shipment?.destination);
    const route = [originLabel, destLabel].filter(Boolean).join(' → ') || (destLabel ? `Kuwait → ${destLabel}` : '');

    const currency = shipment?.currency || ctx.currency || 'KWD';
    const customMsg = (ctx.customMessage && typeof ctx.customMessage === 'object') ? ctx.customMessage : {};
    const effectivePaymentLink = ctx.paymentLink || customMsg.paymentLink || null;
    const effectiveLocationUrl = ctx.locationUrl || customMsg.locationUrl || null;
    const rawAmountInput = ctx.amount ?? customMsg.amount;
    let amountDue = '';
    if (rawAmountInput !== undefined && rawAmountInput !== null && String(rawAmountInput).trim() !== '') {
        const numericDue = Number(rawAmountInput);
        if (Number.isFinite(numericDue)) {
            amountDue = `${numericDue.toFixed(3)} ${currency}`;
        } else {
            const trimmedAmt = String(rawAmountInput).trim();
            amountDue = Number.isFinite(parseFloat(trimmedAmt)) ? trimmedAmt : '';
        }
    } else {
        const fallbackDue = Number(shipment?.remainingBalance ?? shipment?.price ?? 0);
        amountDue = Number.isFinite(fallbackDue) ? `${fallbackDue.toFixed(3)} ${currency}` : '';
    }

    const rawSettled = ctx.amountSettled !== undefined && ctx.amountSettled !== null
        ? Number(ctx.amountSettled)
        : Number(shipment?.totalPaid ?? shipment?.price ?? 0);
    const amountSettled = Number.isFinite(rawSettled) ? `${rawSettled.toFixed(3)} ${currency}` : '';

    const receiverPhoneDigits = parties.receiver.phone
        ? parties.receiver.phone.replace(/\D/g, '')
        : '';

    const billing = ctx.billingContext || {};

    return {
        'shipment.trackingNumber': trackingNumber,
        'shipment.invoiceReference': ctx.invoiceNumber || resolveInvoiceRef(shipment) || trackingNumber,
        'shipment.createdDate': formatDateEnGb(shipment?.createdAt || now, false),
        'shipment.route': route,
        'shipment.estimatedDelivery': shipment?.estimatedDelivery ? formatDateEnGb(shipment.estimatedDelivery, false) : 'Scheduled',
        'shipment.status': String(shipment?.status || ctx.eventType || '').replace(/_/g, ' '),
        'shipment.updatedAt': formatDateEnGb(shipment?.updatedAt || now, true),
        'shipment.publicTrackingLink': trackingNumber ? `${baseUrl}/track/${encodeURIComponent(trackingNumber)}` : '',
        'shipment.publicPaymentLink': effectivePaymentLink || (trackingNumber ? `${baseUrl}/pay/${encodeURIComponent(trackingNumber)}` : ''),
        'shipment.amountDue': amountDue,
        'shipment.amountSettled': amountSettled,
        'shipment.paymentReference': String(ctx.paymentReference || trackingNumber || ''),
        'shipment.issueDate': formatDateEnGb(now, false),
        'shipment.carrierName': carrierName,
        'shipment.carrierAwb': String(shipment?.dhlTrackingNumber || shipment?.carrierShipmentId || trackingNumber || ''),
        'shipment.destinationCity': shipment?.destination?.city || destLabel || '',
        'shipment.facilityName': String(ctx.facilityName || 'Kuwait Central Hub'),
        'shipment.pickupReference': String(ctx.pickupReference || trackingNumber || ''),
        'shipment.pickupWindow': String(ctx.pickupWindow || '09:00 AM - 05:00 PM'),
        'shipment.driverName': String(ctx.driverName || shipment?.assignedDriver?.name || 'Target Courier'),
        'shipment.pickupAddress': originLabel || 'Origin Address',
        'shipment.deliveryWindow': String(ctx.deliveryWindow || 'Today'),
        'shipment.deliveredTimestamp': formatDateEnGb(shipment?.deliveredAt || shipment?.podTimestamp || now, true),
        'shipment.podRecipientName': String(shipment?.podRecipientName || parties.receiver.name || 'Recipient'),
        'shipment.deliveryLocation': destLabel || 'Destination',
        'shipment.attemptTimestamp': formatDateEnGb(now, true),
        'shipment.failureReason': String(shipment?.failureReason || ctx.failureReason || 'Recipient unavailable'),
        'shipment.holdReason': String(ctx.holdReason || 'Customs inspection'),
        'shipment.actionRequired': String(ctx.actionRequired || 'Provide clearance details'),
        'shipment.documentsList': String(ctx.documentsList || 'Commercial Invoice / ID'),
        'shipment.deadline': String(ctx.deadline || 'Within 48 hours'),
        'shipment.returnReason': String(ctx.returnReason || shipment?.failureReason || 'Return initiated'),
        'shipment.expectedReturnArrival': String(ctx.expectedReturnArrival || 'Scheduled'),
        'shipment.handoverTimestamp': formatDateEnGb(now, true),
        'shipment.handedTo': String(ctx.handedTo || parties.shipper.name || 'Origin'),
        'shipment.returnValidityWindow': String(ctx.returnValidityWindow || '7 days'),
        'shipment.locationUrl': String(effectiveLocationUrl || (trackingNumber ? `${baseUrl}/location/${encodeURIComponent(trackingNumber)}` : '')),

        'shipper.name': parties.shipper.name,
        'shipper.phone': parties.shipper.phone ? parties.shipper.phone.replace(/\D/g, '') : '',

        'receiver.name': parties.receiver.name,
        'receiver.phone': receiverPhoneDigits,
        'receiver.cityArea': destLabel,

        'recipient.name': deliveryRecipient.name || (deliveryRecipient.normalizedRole === 'sender' ? parties.shipper.name : parties.receiver.name) || 'Valued Customer',
        'recipient.phone': deliveryRecipient.phone ? deliveryRecipient.phone.replace(/\D/g, '') : '',

        'support.teamName': String(ctx.supportTeam || ctx.actorName || 'Customer Support'),

        'billing.contactName': String(billing.contactName || org?.billingContactName || deliveryRecipient.name || 'Billing Contact'),
        'billing.organizationName': String(billing.organizationName || billing.orgName || org?.name || shipment?.organization?.name || deliveryRecipient.name || ''),
        'billing.invoiceNumber': String(billing.invoiceNumber || ctx.invoiceNumber || ''),
        'billing.period': String(billing.period || billing.asOfDate || ''),
        'billing.amount': String(
            billing.amount ||
            billing.totalAmount ||
            (billing.netBalance !== undefined && billing.netBalance !== null ? `${billing.netBalance} ${billing.currency || currency}` : '') ||
            ctx.amount ||
            ''
        ),
        'billing.documentUrl': String(billing.documentUrl || ''),

        'auth.otpCode': ctx.otp !== undefined && ctx.otp !== null ? String(ctx.otp).trim() : ''
    };
}

/**
 * Resolve and strictly validate required template variables according to the approved
 * template contract and rule variableMappings.
 */
function resolveAndValidateTemplateVariables({ templateContract, rule, sourceMap, language, ctx }) {
    if (!templateContract) {
        return {
            valid: false,
            errorReason: 'Selected template has no approved contract.',
            missingVariables: ['templateContract']
        };
    }

    const customMappings = (rule?.variableMappings && typeof rule.variableMappings === 'object' && !Array.isArray(rule.variableMappings))
        ? ((rule.variableMappings.body && typeof rule.variableMappings.body === 'object') ? rule.variableMappings.body : rule.variableMappings)
        : {};
    const customHeaderMappings = (rule?.variableMappings?.header && typeof rule.variableMappings.header === 'object')
        ? rule.variableMappings.header
        : {};

    const missingVariables = [];
    const headerResolved = [];
    const bodyResolved = [];
    const buttonResolved = [];

    for (const hVar of templateContract.headerVariables || []) {
        const slotKey = String(hVar.index);
        const sourceKey = customHeaderMappings[slotKey] || customHeaderMappings[hVar.key] || hVar.defaultSource;
        let value = sourceMap[sourceKey];
        if ((value === undefined || value === null || String(value).trim() === '') && hVar.allowExplicitPlaceholder) {
            value = hVar.allowExplicitPlaceholder;
        }
        const strVal = value !== undefined && value !== null ? String(value).trim() : '';
        if (hVar.required && !strVal) {
            missingVariables.push(`header.{{${slotKey}}} (${hVar.key} <- ${sourceKey})`);
        }
        headerResolved.push({
            index: hVar.index,
            key: hVar.key,
            source: sourceKey,
            value: strVal
        });
    }

    for (const bVar of templateContract.requiredVariables || []) {
        const slotKey = String(bVar.index);
        const sourceKey = customMappings[slotKey] || customMappings[bVar.key] || bVar.defaultSource;

        if (!whatsAppConfigService.ALLOWED_VARIABLE_SOURCES.has(sourceKey)) {
            missingVariables.push(`body.{{${slotKey}}} (invalid source '${sourceKey}')`);
            continue;
        }

        if (Array.isArray(bVar.forbiddenSourcePrefixes) && bVar.forbiddenSourcePrefixes.some(pref => sourceKey.startsWith(pref))) {
            missingVariables.push(`body.{{${slotKey}}} (party conflation '${sourceKey}' forbidden for ${bVar.key})`);
            continue;
        }

        let value = sourceMap[sourceKey];
        if ((value === undefined || value === null || String(value).trim() === '') && bVar.allowExplicitPlaceholder) {
            value = bVar.allowExplicitPlaceholder;
        }

        const strVal = value !== undefined && value !== null ? String(value).trim() : '';

        if (sourceKey === 'auth.otpCode') {
            if (!/^\d{4,8}$/.test(strVal) && !ctx.dryRun) {
                missingVariables.push(`body.{{${slotKey}}} (valid 4-8 digit OTP required)`);
            }
        } else if (bVar.required && !strVal) {
            missingVariables.push(`body.{{${slotKey}}} (${bVar.key} <- ${sourceKey})`);
        }

        bodyResolved.push({
            index: bVar.index,
            key: bVar.key,
            source: sourceKey,
            value: sourceKey === 'auth.otpCode' ? '[REDACTED_OTP]' : strVal,
            dispatchValue: strVal
        });
    }

    for (const [idx, btn] of (templateContract.buttons || []).entries()) {
        if (btn.type === 'COPY_CODE') {
            buttonResolved.push({
                index: idx + 1,
                type: 'COPY_CODE',
                value: '[REDACTED_OTP]',
                dispatchValue: sourceMap['auth.otpCode'] || ''
            });
        } else if (btn.defaultSource) {
            const btnVal = String(sourceMap[btn.defaultSource] || '').trim();
            if (!btnVal) {
                missingVariables.push(`button[${idx}] (${btn.defaultSource})`);
            }
            buttonResolved.push({
                index: idx + 1,
                type: btn.type,
                source: btn.defaultSource,
                value: redactSecrets(btnVal),
                dispatchValue: btnVal
            });
        }
    }

    if (missingVariables.length > 0) {
        return {
            valid: false,
            errorReason: `Missing or invalid required template variables for '${templateContract.name}': ${missingVariables.join(', ')}`,
            missingVariables,
            headerResolved,
            bodyResolved: bodyResolved.map(({ dispatchValue, ...rest }) => rest),
            buttonResolved: buttonResolved.map(({ dispatchValue, ...rest }) => rest)
        };
    }

    const bodyTemplateText = templateContract.body?.[language]
        || templateContract.body?.en_US
        || '';
    let renderedPreview = bodyTemplateText;
    for (const item of bodyResolved) {
        const safeDisplayVal = item.source.endsWith('.phone') && item.value && !item.value.startsWith('[')
            ? (maskPhone(item.value) || '****')
            : item.value;
        renderedPreview = renderedPreview.replace(new RegExp(`\\{\\{${item.index}\\}\\}`, 'g'), safeDisplayVal);
    }
    renderedPreview = redactOtpPayload(renderedPreview);

    return {
        valid: true,
        missingVariables: [],
        headerResolved,
        bodyResolved: bodyResolved.map(({ dispatchValue, ...rest }) => rest),
        buttonResolved: buttonResolved.map(({ dispatchValue, ...rest }) => rest),
        dispatchParameters: {
            header: headerResolved.map(h => h.value),
            body: bodyResolved.map(b => b.dispatchValue),
            buttons: buttonResolved.map(b => b.dispatchValue)
        },
        renderedPreview
    };
}

function extractIndexedPlaceholders(text) {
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

function buildLiveTemplateContract(liveTpl) {
    if (!liveTpl || !liveTpl.name) return null;
    const components = Array.isArray(liveTpl.components) ? liveTpl.components : [];
    const headerComp = components.find(c => String(c?.type || '').toUpperCase() === 'HEADER');
    const bodyComp = components.find(c => String(c?.type || '').toUpperCase() === 'BODY');
    const footerComp = components.find(c => String(c?.type || '').toUpperCase() === 'FOOTER');
    const buttonsComp = components.find(c => String(c?.type || '').toUpperCase() === 'BUTTONS');

    const headerText = typeof liveTpl.headerText === 'string'
        ? liveTpl.headerText
        : (headerComp && String(headerComp.format || 'TEXT').toUpperCase() === 'TEXT' ? (headerComp.text || null) : null);
    const bodyText = typeof liveTpl.bodyText === 'string'
        ? liveTpl.bodyText
        : (bodyComp?.text || '');
    const footerText = typeof liveTpl.footerText === 'string'
        ? liveTpl.footerText
        : (footerComp?.text || null);

    const headerVariables = Array.isArray(liveTpl.headerFields)
        ? liveTpl.headerFields.map(f => ({
            index: Number(f.index),
            key: f.key || `header_${f.index}`,
            label: f.label || `Header {{${f.index}}}`,
            required: true
        }))
        : extractIndexedPlaceholders(headerText).map(idx => ({
            index: idx,
            key: `header_${idx}`,
            label: `Header {{${idx}}}`,
            required: true
        }));

    const requiredVariables = Array.isArray(liveTpl.bodyFields)
        ? liveTpl.bodyFields.map(f => ({
            index: Number(f.index),
            key: f.key || `body_${f.index}`,
            label: f.label || `Body {{${f.index}}}`,
            required: true
        }))
        : extractIndexedPlaceholders(bodyText).map(idx => ({
            index: idx,
            key: `body_${idx}`,
            label: `Body {{${idx}}}`,
            required: true
        }));

    const buttons = Array.isArray(liveTpl.buttonFields)
        ? liveTpl.buttonFields.map(b => ({
            index: Number(b.index || 1),
            buttonIndex: Number(b.buttonIndex || 0),
            type: 'URL',
            subType: b.subType || 'url',
            url: b.url || '{{1}}',
            text: b.text || 'Open Link',
            key: b.key || 'button_url'
        }))
        : (Array.isArray(buttonsComp?.buttons)
            ? buttonsComp.buttons
                .filter(btn => String(btn?.type || '').toUpperCase() === 'URL' && /\{\{\s*\d+\s*\}\}/.test(String(btn.url || '')))
                .map((btn, idx) => ({
                    index: 1,
                    buttonIndex: idx,
                    type: 'URL',
                    subType: 'url',
                    url: btn.url,
                    text: btn.text || 'Open Link',
                    key: `button_${idx + 1}`
                }))
            : []);

    const lang = String(liveTpl.language || 'en_US');
    return {
        name: String(liveTpl.name),
        status: String(liveTpl.status || 'APPROVED').toUpperCase(),
        category: String(liveTpl.category || 'UTILITY').toUpperCase(),
        languages: Array.isArray(liveTpl.languages) && liveTpl.languages.length > 0 ? liveTpl.languages : [lang],
        headerVariables,
        requiredVariables,
        buttons,
        headerText,
        body: { [lang]: bodyText },
        footerText,
        isLiveInboxTemplate: true
    };
}

function readSlotMapValue(slotSource, slotIndex) {
    if (!slotSource) return '';
    if (Array.isArray(slotSource)) {
        const val = slotSource[slotIndex - 1];
        return val !== undefined && val !== null ? String(val).trim() : '';
    }
    if (typeof slotSource === 'object') {
        const val = slotSource[String(slotIndex)] ?? slotSource[slotIndex];
        return val !== undefined && val !== null ? String(val).trim() : '';
    }
    return '';
}

function resolveSupportOperatorTemplateVariables({ templateContract, ctx, language }) {
    const rawParams = ctx.templateParams;
    const headerSlots = Array.isArray(templateContract.headerVariables) ? templateContract.headerVariables : [];
    const bodySlots = Array.isArray(templateContract.requiredVariables) ? templateContract.requiredVariables : [];
    const dynamicButtons = (templateContract.buttons || []).filter(btn =>
        String(btn?.type || '').toUpperCase() === 'URL' && /\{\{\s*\d+\s*\}\}/.test(String(btn?.url || ''))
    );

    const isArrayParams = Array.isArray(rawParams);
    const hasStructuredKeys = Boolean(
        rawParams &&
        typeof rawParams === 'object' &&
        !isArrayParams &&
        (rawParams.header !== undefined || rawParams.body !== undefined || rawParams.buttons !== undefined)
    );

    const headerMap = {};
    const bodyMap = {};
    const buttonValues = [];

    if (isArrayParams) {
        let cursor = 0;
        if (templateContract.isLiveInboxTemplate || rawParams.length >= headerSlots.length + bodySlots.length) {
            for (const hVar of headerSlots) {
                headerMap[String(hVar.index)] = rawParams[cursor] !== undefined && rawParams[cursor] !== null
                    ? String(rawParams[cursor]).trim()
                    : '';
                cursor += 1;
            }
            for (const bVar of bodySlots) {
                bodyMap[String(bVar.index)] = rawParams[cursor] !== undefined && rawParams[cursor] !== null
                    ? String(rawParams[cursor]).trim()
                    : '';
                cursor += 1;
            }
            for (let i = 0; i < dynamicButtons.length; i += 1) {
                buttonValues.push(rawParams[cursor] !== undefined && rawParams[cursor] !== null ? String(rawParams[cursor]).trim() : '');
                cursor += 1;
            }
        } else {
            // Legacy flat array without live schema: validate non-empty provided entries
            rawParams.forEach((val, idx) => {
                bodyMap[String(idx + 1)] = val !== undefined && val !== null ? String(val).trim() : '';
            });
            if (rawParams.length === 0 && (headerSlots.length + bodySlots.length) > 0) {
                return {
                    valid: false,
                    errorReason: `Missing required template variables for '${templateContract.name}'.`,
                    missingVariables: ['templateParams'],
                    headerResolved: [],
                    bodyResolved: [],
                    buttonResolved: []
                };
            }
            const emptyIdx = rawParams.findIndex(val => val === null || val === undefined || String(val).trim() === '');
            if (emptyIdx !== -1) {
                return {
                    valid: false,
                    errorReason: `Empty template parameter at position ${emptyIdx + 1} for '${templateContract.name}'.`,
                    missingVariables: [`param[${emptyIdx + 1}]`],
                    headerResolved: [],
                    bodyResolved: [],
                    buttonResolved: []
                };
            }
            const renderedPreview = redactOtpPayload(
                templateContract.body?.[language] || templateContract.body?.en_US || Object.values(templateContract.body || {})[0] || ''
            );
            return {
                valid: true,
                missingVariables: [],
                headerResolved: [],
                bodyResolved: rawParams.map((val, idx) => ({
                    index: idx + 1,
                    key: `param_${idx + 1}`,
                    source: 'operator',
                    value: redactOtpPayload(redactSecrets(String(val).trim()))
                })),
                buttonResolved: [],
                dispatchParameters: {
                    header: [],
                    body: rawParams.map(v => String(v ?? '').trim()),
                    buttons: []
                },
                renderedPreview
            };
        }
    } else if (rawParams && typeof rawParams === 'object') {
        const hSource = ctx.headerParams || (hasStructuredKeys ? rawParams.header : null);
        const bSource = hasStructuredKeys ? rawParams.body : rawParams;
        const btnSource = ctx.buttonParams || (hasStructuredKeys ? rawParams.buttons : null);

        for (const hVar of headerSlots) {
            headerMap[String(hVar.index)] = readSlotMapValue(hSource, hVar.index);
        }
        for (const bVar of bodySlots) {
            bodyMap[String(bVar.index)] = readSlotMapValue(bSource, bVar.index);
        }
        if (Array.isArray(btnSource)) {
            dynamicButtons.forEach((_, idx) => {
                const entry = btnSource[idx];
                const val = (entry && typeof entry === 'object') ? (entry.parameter ?? entry.value ?? '') : entry;
                buttonValues.push(val !== undefined && val !== null ? String(val).trim() : '');
            });
        } else if (btnSource && typeof btnSource === 'object') {
            dynamicButtons.forEach((b, idx) => {
                const val = btnSource[String(idx + 1)] ?? btnSource[String(b.index || 1)] ?? btnSource.parameter ?? '';
                buttonValues.push(val !== undefined && val !== null ? String(val).trim() : '');
            });
        }
    }

    const missingVariables = [];
    const headerResolved = headerSlots.map(hVar => {
        const val = headerMap[String(hVar.index)] || '';
        if (!val) missingVariables.push(`header.{{${hVar.index}}}`);
        return {
            index: hVar.index,
            key: hVar.key || `header_${hVar.index}`,
            source: 'operator',
            value: redactOtpPayload(redactSecrets(val)),
            dispatchValue: val
        };
    });

    const bodyResolved = bodySlots.map(bVar => {
        const val = bodyMap[String(bVar.index)] || '';
        if (!val) missingVariables.push(`body.{{${bVar.index}}}`);
        return {
            index: bVar.index,
            key: bVar.key || `body_${bVar.index}`,
            source: 'operator',
            value: redactOtpPayload(redactSecrets(val)),
            dispatchValue: val
        };
    });

    const buttonResolved = dynamicButtons.map((btn, idx) => {
        const val = buttonValues[idx] || '';
        if (!val) missingVariables.push(`button[${idx}]`);
        return {
            index: idx + 1,
            type: 'URL',
            source: 'operator',
            value: redactOtpPayload(redactSecrets(val)),
            dispatchValue: val
        };
    });

    if (missingVariables.length > 0) {
        return {
            valid: false,
            errorReason: `Missing or invalid required template variables for '${templateContract.name}': ${missingVariables.join(', ')}`,
            missingVariables,
            headerResolved: headerResolved.map(({ dispatchValue, ...rest }) => rest),
            bodyResolved: bodyResolved.map(({ dispatchValue, ...rest }) => rest),
            buttonResolved: buttonResolved.map(({ dispatchValue, ...rest }) => rest)
        };
    }

    let renderedPreview = templateContract.body?.[language]
        || templateContract.body?.en_US
        || Object.values(templateContract.body || {})[0]
        || '';
    for (const item of bodyResolved) {
        renderedPreview = renderedPreview.replace(new RegExp(`\\{\\{\\s*${item.index}\\s*\\}\\}`, 'g'), item.value);
    }
    renderedPreview = redactOtpPayload(renderedPreview);

    return {
        valid: true,
        missingVariables: [],
        headerResolved: headerResolved.map(({ dispatchValue, ...rest }) => rest),
        bodyResolved: bodyResolved.map(({ dispatchValue, ...rest }) => rest),
        buttonResolved: buttonResolved.map(({ dispatchValue, ...rest }) => rest),
        dispatchParameters: {
            header: headerResolved.map(h => h.dispatchValue),
            body: bodyResolved.map(b => b.dispatchValue),
            buttons: buttonResolved.map(b => b.dispatchValue)
        },
        renderedPreview
    };
}

function computeTransitionSignature(shipment, eventType, ctx) {
    if (ctx.transitionKey) return String(ctx.transitionKey).trim();
    if (ctx.trackingEventId) return String(ctx.trackingEventId).trim();

    const history = Array.isArray(shipment?.history) ? shipment.history : [];
    if (history.length > 0) {
        const latest = history[history.length - 1];
        const rawSig = `${history.length}:${latest?.status || shipment?.status || eventType}:${latest?.timestamp || ''}`;
        return crypto.createHash('sha1').update(rawSig).digest('hex').slice(0, 12);
    }

    return String(shipment?.status || eventType || 'init').toLowerCase();
}

function computeNotificationAndDedupeKeys({ category, shipment, ctx, eventType, normalizedRole, deliveryPhone, repetitionMode, now }) {
    const shipKey = shipment?.id || shipment?.trackingNumber || ctx.shipmentId || ctx.trackingNumber || null;

    let notificationKey;
    if (category === 'AUTH_OTP') {
        const phoneHash = crypto.createHash('sha256').update(String(deliveryPhone || 'unknown')).digest('hex').slice(0, 12);
        notificationKey = `otp:${phoneHash}:${eventType}`;
    } else if (category === 'BILLING') {
        const billTarget = ctx.invoiceId || ctx.billingContext?.invoiceNumber || ctx.organizationId || shipment?.organizationId || 'billing';
        notificationKey = `billing:${billTarget}:${eventType}:${normalizedRole}`;
    } else if (category === 'SUPPORT') {
        const convTarget = ctx.conversationId || shipKey || 'support';
        notificationKey = `support:${convTarget}:${eventType}:${normalizedRole}`;
    } else {
        notificationKey = `ship:${shipKey || 'detached'}:${eventType}:${normalizedRole}`;
    }

    let dedupeKey;
    if (category === 'AUTH_OTP') {
        dedupeKey = `${notificationKey}:${ctx.otpRequestId || now.getTime()}`;
    } else if (ctx.isConfirmedResend || ctx.messageAction === 'confirmed_resend' || eventType === 'confirmed_resend') {
        dedupeKey = `${notificationKey}:resend:${ctx.resendId || now.getTime()}`;
    } else if (repetitionMode === 'ONCE_PER_SHIPMENT') {
        dedupeKey = `${notificationKey}:once`;
    } else {
        const transitionSig = computeTransitionSignature(shipment, eventType, ctx);
        dedupeKey = `${notificationKey}:tx:${transitionSig}`;
    }

    return { notificationKey, dedupeKey };
}

class WhatsAppPolicyEngineService {
    /**
     * Evaluate unified effective WhatsApp policy before EVERY outbound send, queued
     * drain, job retry, manual staff action, auth OTP, billing notice, or support message.
     *
     * Invariants:
     * - Generic `force: true` NEVER bypasses global disable, disabled rules, missing rules,
     *   missing/invalid template variables, or automated quiet hours.
     * - Missing rules fail closed (`BLOCK_MISSING_RULE`).
     * - DB lookup errors fail closed (`DEFER_LOOKUP_ERROR`), never throwing or sending.
     * - Enforces 22:00–08:00 `Asia/Kuwait` quiet hours uniformly across ALL providers
     *   (OTPs bypass immediately; staff quiet-hours exceptions require permission + reason + confirmation).
     * - Strictly separates delivery recipient from shipper/receiver party data.
     * - Binds intended sender identity without silently falling back to locked Inbox `1`.
     *
     * @param {Object} ctx
     * @returns {Promise<Object>}
     */
    async evaluatePolicy(ctx = {}) {
        const now = ctx.now instanceof Date ? ctx.now : (ctx.now ? new Date(ctx.now) : new Date());
        const dryRun = Boolean(ctx.dryRun || ctx.recordDecision === false);
        const isForced = Boolean(ctx.force);
        const trigger = String(ctx.trigger || (dryRun ? 'PREVIEW' : 'AUTOMATIC'));
        const requestedRole = String(ctx.recipientRole || '').trim() || 'sender';
        const category = inferMessageCategory(ctx);
        const eventType = String(ctx.eventType || ctx.messageAction || 'unknown').trim();
        const normalizedRole = whatsAppConfigService.normalizeRecipientRole(requestedRole) || requestedRole;
        const staffActionKey = category === 'STAFF_ACTION'
            ? (
                STAFF_ACTION_EVENT_TO_POLICY_KEY[String(ctx.messageAction || '').trim().toLowerCase()] ||
                STAFF_ACTION_EVENT_TO_POLICY_KEY[String(eventType || '').trim().toLowerCase()] ||
                null
            )
            : null;
        const canonicalStaffRuleEvent = staffActionKey ? (STAFF_POLICY_KEY_TO_RULE_EVENT[staffActionKey] || null) : null;

        let appWaConfig;
        let effectiveRule = null;
        let shipment = ctx.shipment || null;
        let org = shipment?.organization || ctx.organization || null;

        // 1. Safe DB Configuration & Rule Lookup (Fail-Closed -> DEFER_LOOKUP_ERROR on throw)
        try {
            appWaConfig = await whatsAppConfigService.getConfig({ internal: true });

            if (!shipment && (ctx.shipmentId || ctx.trackingNumber) && typeof prisma?.shipment?.findFirst === 'function') {
                const lookupWhere = ctx.shipmentId && ctx.trackingNumber
                    ? { OR: [{ id: ctx.shipmentId }, { trackingNumber: ctx.trackingNumber }] }
                    : (ctx.shipmentId ? { id: ctx.shipmentId } : { trackingNumber: ctx.trackingNumber });
                shipment = await prisma.shipment.findFirst({
                    where: lookupWhere,
                    include: { organization: true, user: true }
                });
                if (shipment?.organization && !org) {
                    org = shipment.organization;
                }
            }

            const targetOrgId = shipment?.organizationId || ctx.organizationId || null;
            if (!org && targetOrgId && typeof prisma?.organization?.findUnique === 'function') {
                org = await prisma.organization.findUnique({
                    where: { id: targetOrgId },
                    select: {
                        id: true,
                        name: true,
                        billingContactName: true,
                        billingWhatsappNumber: true,
                        type: true,
                        allowedCarriers: true,
                        markup: true
                    }
                });
            }

            if (category === 'STAFF_ACTION') {
                if (canonicalStaffRuleEvent) {
                    effectiveRule = await whatsAppConfigService.getEffectiveRule(canonicalStaffRuleEvent, normalizedRole);
                    if (!effectiveRule && eventType && eventType !== canonicalStaffRuleEvent) {
                        const directRule = await whatsAppConfigService.getEffectiveRule(eventType, normalizedRole);
                        if (directRule && String(directRule.category || '').trim().toUpperCase() !== 'SHIPMENT_LIFECYCLE') {
                            effectiveRule = directRule;
                        }
                    }
                } else {
                    effectiveRule = await whatsAppConfigService.getEffectiveRule(eventType, normalizedRole);
                    if (!effectiveRule && ctx.isConfirmedResend) {
                        effectiveRule = await whatsAppConfigService.getEffectiveRule('confirmed_resend', normalizedRole);
                    }
                }
            } else {
                // SHIPMENT_LIFECYCLE or optional override rule row in DB for OTP/BILLING/SUPPORT
                effectiveRule = await whatsAppConfigService.getEffectiveRule(eventType, normalizedRole);
            }
        } catch (lookupErr) {
            const deferDueAt = new Date(now.getTime() + 5 * 60 * 1000);
            const reasonMsg = `Configuration or rule database lookup failed; deferring message safely: ${sanitizeErrorMessage(lookupErr)}`;
            let logged = { logId: ctx.existingLogId || null, decisionId: null };
            if (!dryRun) {
                logged = await recordPolicyDecision({
                    shipment,
                    shipmentId: ctx.shipmentId || shipment?.id || null,
                    trackingNumber: ctx.trackingNumber || shipment?.trackingNumber || null,
                    existingLogId: ctx.existingLogId || null,
                    messageCategory: category,
                    eventType,
                    requestedRole,
                    normalizedRole,
                    recipientPhone: ctx.recipientPhone || null,
                    outcome: 'DEFER_LOOKUP_ERROR',
                    reasonCode: 'POLICY_LOOKUP_ERROR',
                    reasonMessage: reasonMsg,
                    isForced,
                    operatorReason: ctx.operatorReason || null,
                    queuedDueAt: deferDueAt,
                    actorId: ctx.actorId || null,
                    actorName: ctx.actorName || null,
                    trigger
                });
            }

            return {
                allowed: false,
                outcome: 'DEFER_LOOKUP_ERROR',
                decision: dryRun ? 'BLOCKED' : 'DEFERRED',
                status: 'QUEUED',
                reasonCode: 'POLICY_LOOKUP_ERROR',
                reason: reasonMsg,
                queuedDueAt: deferDueAt,
                logId: logged.logId,
                decisionId: logged.decisionId
            };
        }

        const configVersion = Number(appWaConfig?.version) || 1;
        const ruleVersion = effectiveRule?.ruleVersion ? Number(effectiveRule.ruleVersion) : null;

        // Resolve parties & delivery recipient upfront (masked in decisions/previews)
        const parties = resolveShipmentParties(shipment);
        let resolvedRecipientPhone = null;
        let resolvedRecipientName = ctx.recipientName || '';

        if (ctx.recipientPhone) {
            resolvedRecipientPhone = normalizeE164Phone(ctx.recipientPhone, ctx.recipientCountryCode || '965');
        } else if (normalizedRole === 'sender') {
            resolvedRecipientPhone = parties.shipper.phone;
            resolvedRecipientName = resolvedRecipientName || parties.shipper.name;
        } else if (normalizedRole === 'receiver') {
            resolvedRecipientPhone = parties.receiver.phone;
            resolvedRecipientName = resolvedRecipientName || parties.receiver.name;
        } else if (category === 'BILLING') {
            resolvedRecipientPhone = normalizeE164Phone(ctx.billingContext?.phone || org?.billingWhatsappNumber || org?.phone || null, '965');
            resolvedRecipientName = resolvedRecipientName || ctx.billingContext?.contactName || org?.billingContactName || org?.name || '';
        }

        if (!resolvedRecipientName) {
            resolvedRecipientName = normalizedRole === 'sender'
                ? parties.shipper.name
                : (normalizedRole === 'receiver' ? parties.receiver.name : '');
        }

        // Bind intended sender identity WITHOUT silently falling back to locked Inbox '1'
        const intendedProvider = String(
            ctx.provider || effectiveRule?.senderRoute || appWaConfig?.provider || 'CHATWOOT'
        ).trim().toUpperCase();
        const intendedInboxId = appWaConfig?.expectedSenderInboxId
            ? String(appWaConfig.expectedSenderInboxId).trim()
            : (appWaConfig?.chatwootInboxId ? String(appWaConfig.chatwootInboxId).trim() : null);
        const intendedSenderId = appWaConfig?.expectedSenderId
            ? String(appWaConfig.expectedSenderId).trim()
            : (appWaConfig?.phoneId && !String(appWaConfig.phoneId).includes('••••') ? String(appWaConfig.phoneId).trim() : null);
        const intendedSenderPhone = appWaConfig?.expectedSenderPhone
            ? String(appWaConfig.expectedSenderPhone).trim()
            : null;

        const finishBlockOrDefer = async ({
            outcome,
            decisionLabel,
            status,
            reasonCode,
            reason,
            templateName = null,
            templateLanguage = null,
            notificationKey = null,
            dedupeKey = null,
            queuedDueAt = null,
            extra = {}
        }) => {
            let logged = { logId: ctx.existingLogId || null, decisionId: null };
            if (!dryRun) {
                logged = await recordPolicyDecision({
                    shipment,
                    shipmentId: ctx.shipmentId || shipment?.id || null,
                    trackingNumber: ctx.trackingNumber || shipment?.trackingNumber || null,
                    existingLogId: ctx.existingLogId || null,
                    messageCategory: category,
                    eventType,
                    requestedRole,
                    normalizedRole,
                    recipientName: resolvedRecipientName || null,
                    recipientPhone: resolvedRecipientPhone || ctx.recipientPhone || null,
                    notificationKey,
                    dedupeKey,
                    outcome,
                    reasonCode,
                    reasonMessage: reason,
                    isForced,
                    operatorReason: ctx.operatorReason || null,
                    configVersion,
                    ruleVersion,
                    templateName,
                    templateLanguage,
                    intendedProvider,
                    intendedSenderId,
                    intendedSenderPhone,
                    intendedInboxId,
                    queuedDueAt,
                    actorId: ctx.actorId || null,
                    actorName: ctx.actorName || null,
                    trigger,
                    metadata: extra.metadata || null
                });
            }

            return {
                allowed: false,
                outcome,
                decision: decisionLabel,
                status,
                reasonCode,
                reason,
                configVersion,
                ruleVersion,
                messageCategory: category,
                eventType,
                requestedRole,
                normalizedRole,
                deliveryRecipient: {
                    role: requestedRole,
                    normalizedRole,
                    name: resolvedRecipientName || null,
                    phoneMasked: maskPhone(resolvedRecipientPhone || ctx.recipientPhone)
                },
                parties: {
                    shipper: { name: parties.shipper.name || null, phoneMasked: maskPhone(parties.shipper.phone) },
                    receiver: { name: parties.receiver.name || null, phoneMasked: maskPhone(parties.receiver.phone) }
                },
                intendedProvider,
                intendedSender: {
                    provider: intendedProvider,
                    senderId: intendedSenderId,
                    senderPhoneMasked: maskPhone(intendedSenderPhone),
                    inboxId: intendedInboxId
                },
                templateName,
                templateLanguage,
                notificationKey,
                dedupeKey,
                queuedDueAt,
                logId: logged.logId,
                decisionId: logged.decisionId,
                ...extra
            };
        };

        // 2. Global Master Switch Check (`force: true` NEVER bypasses)
        if (!appWaConfig || appWaConfig.enabled === false) {
            return finishBlockOrDefer({
                outcome: 'BLOCK_DISABLED',
                decisionLabel: 'BLOCKED',
                status: 'SKIPPED',
                reasonCode: 'GLOBAL_WHATSAPP_DISABLED',
                reason: 'WhatsApp messaging is globally disabled in system configuration.'
            });
        }

        // 3. Sender Binding Integrity Check (Never silently fall back to locked Inbox '1')
        if (
            intendedProvider === 'CHATWOOT' &&
            appWaConfig.expectedSenderInboxId &&
            appWaConfig.chatwootInboxId &&
            String(appWaConfig.expectedSenderInboxId).trim() !== String(appWaConfig.chatwootInboxId).trim()
        ) {
            return finishBlockOrDefer({
                outcome: 'BLOCK_DISABLED',
                decisionLabel: 'BLOCKED',
                status: 'SKIPPED',
                reasonCode: 'SENDER_INBOX_MISMATCH',
                reason: `Configured Chatwoot Inbox (${appWaConfig.chatwootInboxId}) does not match expected bound sender Inbox (${appWaConfig.expectedSenderInboxId}).`
            });
        }

        if (ctx.requireBoundSender && intendedProvider === 'CHATWOOT' && !intendedInboxId) {
            return finishBlockOrDefer({
                outcome: 'BLOCK_DISABLED',
                decisionLabel: 'BLOCKED',
                status: 'SKIPPED',
                reasonCode: 'MISSING_BOUND_SENDER',
                reason: 'Chatwoot sender Inbox ID is not bound; refusing to fall back to Inbox 1.'
            });
        }

        // 4. Category & Rule Enforcement (`force: true` NEVER bypasses disabled or missing rules)
        let selectedTemplateName = ctx.templateName ? String(ctx.templateName).trim() : null;
        let selectedLanguage = ctx.language ? String(ctx.language).trim() : null;
        let requiresOperatorReason = false;
        let repetitionMode = appWaConfig.repetitionConfig?.mode || 'PER_TRANSITION';

        if (category === 'AUTH_OTP') {
            const otpPolicy = appWaConfig.authOtpPolicy || {};
            if (otpPolicy.enabled === false || (effectiveRule && !effectiveRule.enabled)) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_DISABLED',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'EVENT_RULE_DISABLED',
                    reason: 'Authentication OTP WhatsApp policy is disabled.'
                });
            }
            selectedTemplateName = selectedTemplateName || effectiveRule?.templateName || otpPolicy.templateName || 'otptargetlogin';
            selectedLanguage = selectedLanguage || effectiveRule?.language || otpPolicy.language || 'en_US';
        } else if (category === 'BILLING') {
            const billingPolicy = appWaConfig.billingPolicy || {};
            if (billingPolicy.enabled === false || (effectiveRule && !effectiveRule.enabled)) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_DISABLED',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'EVENT_RULE_DISABLED',
                    reason: 'Billing WhatsApp notification policy is disabled.'
                });
            }
            const isInvoice = eventType.includes('invoice');
            selectedTemplateName = selectedTemplateName
                || effectiveRule?.templateName
                || (isInvoice ? billingPolicy.invoiceTemplateName : billingPolicy.statementTemplateName)
                || 'account_statement_v1';
            selectedLanguage = selectedLanguage || effectiveRule?.language || billingPolicy.language || appWaConfig.defaultLanguage || 'en_US';
            repetitionMode = 'PER_TRANSITION';
        } else if (category === 'SUPPORT') {
            const supportPolicy = appWaConfig.supportPolicy || {};
            if (ctx.isInternalNote || ctx.private === true) {
                if (supportPolicy.allowInternalNotesAnytime === false) {
                    return finishBlockOrDefer({
                        outcome: 'BLOCK_DISABLED',
                        decisionLabel: 'BLOCKED',
                        status: 'SKIPPED',
                        reasonCode: 'SUPPORT_NOTES_DISABLED',
                        reason: 'Internal Inbox notes are disabled by support policy.'
                    });
                }
            } else if (supportPolicy.enabled === false || (effectiveRule && !effectiveRule.enabled)) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_DISABLED',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'EVENT_RULE_DISABLED',
                    reason: 'Support WhatsApp reply policy is disabled.'
                });
            }
            selectedTemplateName = selectedTemplateName || effectiveRule?.templateName || supportPolicy.inquiryTemplateName || 'customer_inquiry_start';
            selectedLanguage = selectedLanguage || effectiveRule?.language || supportPolicy.language || appWaConfig.defaultLanguage || 'en_US';
        } else if (category === 'STAFF_ACTION') {
            const actionKey = staffActionKey
                || STAFF_ACTION_EVENT_TO_POLICY_KEY[String(ctx.messageAction || eventType).toLowerCase()]
                || (ctx.isConfirmedResend ? 'confirmed_resend' : null);
            const primaryActionPolicy = actionKey ? appWaConfig.staffActionsPolicy?.[actionKey] : null;
            const aliasActionPolicy = (canonicalStaffRuleEvent && canonicalStaffRuleEvent !== actionKey)
                ? appWaConfig.staffActionsPolicy?.[canonicalStaffRuleEvent]
                : null;
            const actionPolicy = (aliasActionPolicy && primaryActionPolicy)
                ? {
                    ...primaryActionPolicy,
                    ...aliasActionPolicy,
                    enabled: primaryActionPolicy.enabled !== false && aliasActionPolicy.enabled !== false
                }
                : (aliasActionPolicy || primaryActionPolicy);

            if (!effectiveRule && !actionPolicy) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_MISSING_RULE',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'EVENT_RULE_MISSING',
                    reason: `No WhatsApp staff-action rule exists for event '${eventType}' and role '${normalizedRole}'.`
                });
            }

            if (effectiveRule && !effectiveRule.enabled) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_DISABLED',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'EVENT_RULE_DISABLED',
                    reason: `Staff action rule '${effectiveRule.eventType || eventType}' -> '${normalizedRole}' is disabled.`,
                    extra: { legacyConflict: effectiveRule.legacyConflict || null }
                });
            }

            if (actionPolicy && actionPolicy.enabled === false) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_DISABLED',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'EVENT_RULE_DISABLED',
                    reason: `Staff action '${actionKey || canonicalStaffRuleEvent || eventType}' is disabled in WhatsApp settings.`
                });
            }

            if (!effectiveRule && actionPolicy) {
                if (Array.isArray(actionPolicy.allowedRoles) && actionPolicy.allowedRoles.length > 0) {
                    const allowedNormalized = actionPolicy.allowedRoles
                        .map(r => whatsAppConfigService.normalizeRecipientRole(r))
                        .filter(Boolean);
                    if (allowedNormalized.length > 0 && !allowedNormalized.includes(normalizedRole)) {
                        return finishBlockOrDefer({
                            outcome: 'BLOCK_DISABLED',
                            decisionLabel: 'BLOCKED',
                            status: 'SKIPPED',
                            reasonCode: 'EVENT_RULE_DISABLED',
                            reason: `Staff action '${actionKey}' is only enabled for recipient roles [${allowedNormalized.join(', ')}], not '${normalizedRole}'.`
                        });
                    }
                } else if (actionPolicy.recipientRole && whatsAppConfigService.normalizeRecipientRole(actionPolicy.recipientRole) !== normalizedRole) {
                    return finishBlockOrDefer({
                        outcome: 'BLOCK_DISABLED',
                        decisionLabel: 'BLOCKED',
                        status: 'SKIPPED',
                        reasonCode: 'EVENT_RULE_DISABLED',
                        reason: `Staff action '${actionKey}' is only enabled for recipient role '${actionPolicy.recipientRole}', not '${normalizedRole}'.`
                    });
                }
            }

            // If this is a confirmed_resend of a specific lifecycle event, also verify the underlying rule or resend policy
            requiresOperatorReason = Boolean(
                effectiveRule?.requiresReason ||
                actionPolicy?.requiresReason ||
                actionKey === 'confirmed_resend' ||
                ctx.isConfirmedResend
            );

            selectedTemplateName = selectedTemplateName || effectiveRule?.templateName || actionPolicy?.templateName || 'shipment_confirmation_2';
            selectedLanguage = selectedLanguage || effectiveRule?.language || actionPolicy?.language || appWaConfig.defaultLanguage || 'en_US';
            repetitionMode = effectiveRule?.repetitionConfig?.mode || 'PER_TRANSITION';
        } else {
            // SHIPMENT_LIFECYCLE (strict fail-closed on missing or disabled rule, even with force: true)
            if (!effectiveRule) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_MISSING_RULE',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'EVENT_RULE_MISSING',
                    reason: `No saved WhatsApp rule exists for event '${eventType}' and recipient role '${normalizedRole}'. Missing rules fail closed.`
                });
            }

            if (!effectiveRule.enabled) {
                const conflictNote = effectiveRule.legacyConflict?.hasDisagreement
                    ? ' (Legacy duplicate alias conflict resolved by preserving disabled state.)'
                    : '';
                return finishBlockOrDefer({
                    outcome: 'BLOCK_DISABLED',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'EVENT_RULE_DISABLED',
                    reason: `WhatsApp rule '${eventType}' -> '${normalizedRole}' is disabled.${conflictNote}`,
                    templateName: effectiveRule.templateName || null,
                    templateLanguage: effectiveRule.language || null,
                    extra: { legacyConflict: effectiveRule.legacyConflict || null }
                });
            }

            requiresOperatorReason = Boolean(effectiveRule.requiresReason);
            selectedTemplateName = effectiveRule.templateName || selectedTemplateName || 'shipment_confirmation_2';
            selectedLanguage = effectiveRule.language || selectedLanguage || appWaConfig.defaultLanguage || 'en_US';
            repetitionMode = effectiveRule.repetitionConfig?.mode || appWaConfig.repetitionConfig?.mode || 'PER_TRANSITION';
        }

        // 5. Organization Policy Check (when associated with an organization)
        if (org) {
            try {
                const { isOrganizationWhatsappEnabled } = require('../middleware/rbac.policy');
                if (typeof isOrganizationWhatsappEnabled === 'function' && !isOrganizationWhatsappEnabled(org)) {
                    return finishBlockOrDefer({
                        outcome: 'BLOCK_ORG_DISABLED',
                        decisionLabel: 'BLOCKED',
                        status: 'SKIPPED',
                        reasonCode: 'ORG_WHATSAPP_DISABLED',
                        reason: `Organization '${org.name || org.id}' has WhatsApp notifications disabled.`,
                        templateName: selectedTemplateName,
                        templateLanguage: selectedLanguage
                    });
                }
            } catch (_) {}
        }

        // 6. Mandatory Operator Reason Check (for resends or reason-gated actions)
        if (requiresOperatorReason && !dryRun) {
            const cleanReason = String(ctx.operatorReason || ctx.reason || '').trim();
            if (!cleanReason) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_DISABLED',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'OPERATOR_REASON_REQUIRED',
                    reason: `Action '${eventType}' requires an explicit operator reason.`,
                    templateName: selectedTemplateName,
                    templateLanguage: selectedLanguage
                });
            }
        }

        // 7. Validate Delivery Recipient & Semantic Template Variables
        if (!ctx.isInternalNote && ctx.private !== true && !(category === 'SUPPORT' && ctx.conversationId && !ctx.recipientPhone)) {
            if (!resolvedRecipientPhone) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_INVALID_VARS',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'MISSING_RECIPIENT_PHONE',
                    reason: `Missing or invalid WhatsApp phone number for delivery recipient role '${normalizedRole}'.`,
                    templateName: selectedTemplateName,
                    templateLanguage: selectedLanguage
                });
            }
        }

        let resolvedTemplateInfo = null;
        const isFreeTextSupportReply = category === 'SUPPORT' && (ctx.isFreeText === true || ctx.isInternalNote === true || ctx.private === true);

        if (!isFreeTextSupportReply) {
            if (category === 'SUPPORT' && selectedTemplateName === 'otptargetlogin') {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_INVALID_VARS',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'AUTH_TEMPLATE_FORBIDDEN',
                    reason: 'Authentication OTP templates cannot be sent from Support Chat.',
                    templateName: selectedTemplateName,
                    templateLanguage: selectedLanguage
                });
            }

            let templateContract = null;
            if (category === 'SUPPORT' && eventType === 'support_template' && ctx.liveInboxTemplate) {
                const liveStatus = String(ctx.liveInboxTemplate.status || 'APPROVED').toUpperCase();
                if (liveStatus === 'APPROVED' && ctx.liveInboxTemplate.name !== 'otptargetlogin') {
                    templateContract = buildLiveTemplateContract(ctx.liveInboxTemplate);
                }
            }
            if (!templateContract) {
                templateContract = whatsAppConfigService.getTemplateContract(selectedTemplateName);
            }

            if (!templateContract || templateContract.status !== 'APPROVED') {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_INVALID_VARS',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'UNAPPROVED_TEMPLATE',
                    reason: `Template '${selectedTemplateName}' is not approved or missing from catalog.`,
                    templateName: selectedTemplateName,
                    templateLanguage: selectedLanguage
                });
            }

            if (Array.isArray(templateContract.languages) && selectedLanguage && !templateContract.languages.includes(selectedLanguage)) {
                if (category === 'SUPPORT') {
                    const lowerLang = selectedLanguage.toLowerCase();
                    const matchedLang = templateContract.languages.find(l => l.toLowerCase() === lowerLang)
                        || (lowerLang === 'en'
                            ? (templateContract.languages.find(l => l === 'en_US')
                                || templateContract.languages.find(l => l === 'en_GB')
                                || templateContract.languages.find(l => l.toLowerCase().startsWith('en_')))
                            : null);
                    if (matchedLang) {
                        selectedLanguage = matchedLang;
                    }
                }
            }

            if (Array.isArray(templateContract.languages) && selectedLanguage && !templateContract.languages.includes(selectedLanguage)) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_INVALID_VARS',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'UNSUPPORTED_TEMPLATE_LANGUAGE',
                    reason: `Template '${selectedTemplateName}' is not approved for language '${selectedLanguage}'.`,
                    templateName: selectedTemplateName,
                    templateLanguage: selectedLanguage
                });
            }

            const sourceMap = buildSemanticSourceMap({
                shipment,
                org,
                parties,
                deliveryRecipient: {
                    normalizedRole,
                    name: resolvedRecipientName,
                    phone: resolvedRecipientPhone
                },
                ctx,
                now
            });

            const hasOperatorTemplateParams = category === 'SUPPORT'
                && eventType === 'support_template'
                && ctx.templateParams !== undefined
                && ctx.templateParams !== null;

            const varResolution = hasOperatorTemplateParams
                ? resolveSupportOperatorTemplateVariables({
                    templateContract,
                    ctx,
                    language: selectedLanguage
                })
                : resolveAndValidateTemplateVariables({
                    templateContract,
                    rule: effectiveRule,
                    sourceMap,
                    language: selectedLanguage,
                    ctx: { ...ctx, dryRun }
                });

            if (!varResolution.valid) {
                return finishBlockOrDefer({
                    outcome: 'BLOCK_INVALID_VARS',
                    decisionLabel: 'BLOCKED',
                    status: 'SKIPPED',
                    reasonCode: 'INVALID_TEMPLATE_VARIABLES',
                    reason: varResolution.errorReason,
                    templateName: selectedTemplateName,
                    templateLanguage: selectedLanguage,
                    extra: {
                        missingVariables: varResolution.missingVariables,
                        resolvedVariables: {
                            header: varResolution.headerResolved,
                            body: varResolution.bodyResolved,
                            buttons: varResolution.buttonResolved
                        }
                    }
                });
            }

            resolvedTemplateInfo = {
                name: templateContract.name,
                language: selectedLanguage,
                status: templateContract.status,
                category: templateContract.category,
                headerVariables: varResolution.headerResolved,
                bodyVariables: varResolution.bodyResolved,
                buttonVariables: varResolution.buttonResolved,
                dispatchParameters: dryRun ? undefined : varResolution.dispatchParameters,
                renderedPreview: varResolution.renderedPreview
            };
        }

        // 8. Repetition & Deduplication Check (`ONCE_PER_SHIPMENT` vs `PER_TRANSITION`)
        const { notificationKey, dedupeKey } = computeNotificationAndDedupeKeys({
            category,
            shipment,
            ctx,
            eventType,
            normalizedRole,
            deliveryPhone: resolvedRecipientPhone,
            repetitionMode,
            now
        });

        const isExplicitResend = Boolean(
            (ctx.isConfirmedResend || ctx.messageAction === 'confirmed_resend' || eventType === 'confirmed_resend') &&
            String(ctx.operatorReason || ctx.reason || '').trim()
        );

        if (
            category !== 'AUTH_OTP' &&
            !isExplicitResend &&
            !isFreeTextSupportReply &&
            (shipment?.id || shipment?.trackingNumber || ctx.shipmentId || ctx.trackingNumber) &&
            typeof prisma?.shipmentNotificationLog?.findFirst === 'function'
        ) {
            try {
                const roleAliases = normalizedRole === 'sender'
                    ? ['sender', 'shipper', 'merchant']
                    : (normalizedRole === 'receiver' ? ['receiver', 'consignee', 'customer'] : [normalizedRole]);

                const shipFilter = (shipment?.id || ctx.shipmentId)
                    ? { shipmentId: shipment?.id || ctx.shipmentId }
                    : { trackingNumber: shipment?.trackingNumber || ctx.trackingNumber };

                const duplicateWhere = repetitionMode === 'ONCE_PER_SHIPMENT'
                    ? {
                        ...shipFilter,
                        eventType,
                        recipientRole: { in: roleAliases },
                        status: { in: ['SENT', 'sent', 'SUBMITTED', 'submitted', 'ACCEPTED', 'accepted', 'DELIVERED', 'delivered', 'READ', 'read'] },
                        ...(ctx.existingLogId ? { id: { not: ctx.existingLogId } } : {})
                    }
                    : {
                        dedupeKey,
                        status: { in: ['SENT', 'sent', 'SUBMITTED', 'submitted', 'ACCEPTED', 'accepted', 'DELIVERED', 'delivered', 'READ', 'read'] },
                        ...(ctx.existingLogId ? { id: { not: ctx.existingLogId } } : {})
                    };

                const existingSent = await prisma.shipmentNotificationLog.findFirst({
                    where: duplicateWhere
                });

                if (existingSent) {
                    return finishBlockOrDefer({
                        outcome: 'BLOCK_DUPLICATE',
                        decisionLabel: 'BLOCKED',
                        status: 'SKIPPED',
                        reasonCode: 'DUPLICATE_NOTIFICATION',
                        reason: `Duplicate suppressed (${repetitionMode}): event '${eventType}' for '${normalizedRole}' already dispatched (log ${existingSent.id}).`,
                        templateName: selectedTemplateName,
                        templateLanguage: selectedLanguage,
                        notificationKey,
                        dedupeKey,
                        extra: { duplicateOfLogId: existingSent.id }
                    });
                }
            } catch (dedupeErr) {
                const deferDueAt = new Date(now.getTime() + 5 * 60 * 1000);
                return finishBlockOrDefer({
                    outcome: 'DEFER_LOOKUP_ERROR',
                    decisionLabel: dryRun ? 'BLOCKED' : 'DEFERRED',
                    status: 'QUEUED',
                    reasonCode: 'POLICY_LOOKUP_ERROR',
                    reason: `Deduplication lookup failed; deferring safely: ${sanitizeErrorMessage(dedupeErr)}`,
                    templateName: selectedTemplateName,
                    templateLanguage: selectedLanguage,
                    notificationKey,
                    dedupeKey,
                    queuedDueAt: deferDueAt
                });
            }
        }

        // 9. Quiet Hours Enforcement (10 PM–8 AM `Asia/Kuwait` uniformly across ALL providers)
        const quietCfg = category === 'BILLING'
            ? {
                quietHoursEnabled: appWaConfig.billingPolicy?.quietHoursEnabled !== false,
                quietHoursStart: appWaConfig.billingPolicy?.quietHoursStart || appWaConfig.quietHoursStart || '22:00',
                quietHoursEnd: appWaConfig.billingPolicy?.quietHoursEnd || appWaConfig.quietHoursEnd || '08:00',
                quietHoursTimezone: appWaConfig.billingPolicy?.quietHoursTimezone || appWaConfig.quietHoursTimezone || 'Asia/Kuwait'
            }
            : appWaConfig;

        const quietHoursActive = whatsAppConfigService.isQuietHoursKuwait(now, quietCfg);
        let quietHoursBypassed = false;
        let quietHoursBypassReason = null;

        if (quietHoursActive) {
            if (category === 'AUTH_OTP' && appWaConfig.authOtpPolicy?.bypassQuietHours !== false) {
                quietHoursBypassed = true;
                quietHoursBypassReason = 'AUTH_OTP_IMMEDIATE_BYPASS';
            } else if (ctx.isInternalNote === true || ctx.private === true) {
                quietHoursBypassed = true;
                quietHoursBypassReason = 'INTERNAL_INBOX_NOTE';
            } else if (category === 'SUPPORT' && isFreeTextSupportReply && appWaConfig.supportPolicy?.quietHoursAppliesToTemplates !== false) {
                quietHoursBypassed = true;
                quietHoursBypassReason = 'ACTIVE_24H_SUPPORT_CONVERSATION';
            } else if (category !== 'AUTH_OTP' && (ctx.quietHoursExceptionRequested === true || ctx.bypassQuietHours === true)) {
                const exceptionPolicy = appWaConfig.staffActionsPolicy?.quiet_hours_exception || {};
                const hasPerm = ctx.hasQuietHoursBypassPermission === true;
                const cleanReason = String(ctx.operatorReason || ctx.reason || '').trim();
                const isConfirmed = ctx.confirmed === true;

                if (exceptionPolicy.enabled !== false && hasPerm && cleanReason.length > 0 && isConfirmed) {
                    quietHoursBypassed = true;
                    quietHoursBypassReason = 'STAFF_CONFIRMED_QUIET_HOURS_EXCEPTION';
                } else {
                    const missingParts = [];
                    if (exceptionPolicy.enabled === false) missingParts.push('quiet-hours exceptions disabled in policy');
                    if (!hasPerm) missingParts.push('explicit quiet-hours bypass permission required');
                    if (!cleanReason) missingParts.push('operator reason required');
                    if (!isConfirmed) missingParts.push('explicit operator confirmation required');

                    return finishBlockOrDefer({
                        outcome: 'BLOCK_DISABLED',
                        decisionLabel: 'BLOCKED',
                        status: 'SKIPPED',
                        reasonCode: 'QUIET_HOURS_EXCEPTION_DENIED',
                        reason: `Staff quiet-hours exception rejected: ${missingParts.join(', ')}.`,
                        templateName: selectedTemplateName,
                        templateLanguage: selectedLanguage,
                        notificationKey,
                        dedupeKey
                    });
                }
            } else if (effectiveRule?.allowQuietHoursBypass === true) {
                quietHoursBypassed = true;
                quietHoursBypassReason = 'RULE_QUIET_HOURS_BYPASS';
            } else if (
                (eventType === 'out_for_delivery' || eventType === 'delivered') &&
                appWaConfig.allowDeliveryQuietHours === true
            ) {
                quietHoursBypassed = true;
                quietHoursBypassReason = 'DELIVERY_QUIET_HOURS_ALLOWED';
            } else {
                const queuedDueAt = whatsAppConfigService.getNextQuietHoursEndKuwait(now, quietCfg);
                return finishBlockOrDefer({
                    outcome: 'DEFER_QUIET_HOURS',
                    decisionLabel: 'WAIT_QUIET_HOURS',
                    status: 'QUEUED',
                    reasonCode: 'QUIET_HOURS_SUPPRESSED',
                    reason: `Deferred during Kuwait quiet hours (${quietCfg.quietHoursStart || '22:00'}–${quietCfg.quietHoursEnd || '08:00'} ${quietCfg.quietHoursTimezone || 'Asia/Kuwait'}); scheduled for ${queuedDueAt.toISOString()}.`,
                    templateName: selectedTemplateName,
                    templateLanguage: selectedLanguage,
                    notificationKey,
                    dedupeKey,
                    queuedDueAt,
                    extra: {
                        template: resolvedTemplateInfo
                            ? {
                                name: resolvedTemplateInfo.name,
                                language: resolvedTemplateInfo.language,
                                status: resolvedTemplateInfo.status,
                                category: resolvedTemplateInfo.category
                            }
                            : null,
                        resolvedVariables: resolvedTemplateInfo
                            ? {
                                header: resolvedTemplateInfo.headerVariables,
                                body: resolvedTemplateInfo.bodyVariables,
                                buttons: resolvedTemplateInfo.buttonVariables
                            }
                            : null,
                        renderedPreview: resolvedTemplateInfo?.renderedPreview || null,
                        quietHours: {
                            active: true,
                            bypassed: false,
                            window: `${quietCfg.quietHoursStart || '22:00'}-${quietCfg.quietHoursEnd || '08:00'}`,
                            timezone: quietCfg.quietHoursTimezone || 'Asia/Kuwait',
                            queuedDueAt
                        }
                    }
                });
            }
        }

        // 10. ALLOW Decision
        let decisionId = null;
        if (!dryRun) {
            const logged = await recordPolicyDecision(
                {
                    shipment,
                    shipmentId: ctx.shipmentId || shipment?.id || null,
                    trackingNumber: ctx.trackingNumber || shipment?.trackingNumber || null,
                    existingLogId: ctx.existingLogId || null,
                    messageCategory: category,
                    eventType,
                    requestedRole,
                    normalizedRole,
                    recipientName: resolvedRecipientName || null,
                    recipientPhone: resolvedRecipientPhone,
                    notificationKey,
                    dedupeKey,
                    outcome: 'ALLOW',
                    reasonCode: 'POLICY_ALLOWED',
                    reasonMessage: quietHoursBypassed
                        ? `Allowed (${quietHoursBypassReason}).`
                        : `Allowed by active '${category}' policy rule.`,
                    isForced,
                    operatorReason: ctx.operatorReason || ctx.reason || null,
                    configVersion,
                    ruleVersion,
                    templateName: selectedTemplateName,
                    templateLanguage: selectedLanguage,
                    intendedProvider,
                    intendedSenderId,
                    intendedSenderPhone,
                    intendedInboxId,
                    actorId: ctx.actorId || null,
                    actorName: ctx.actorName || null,
                    trigger
                },
                { persistNotificationLog: false }
            );
            decisionId = logged.decisionId;
        }

        return {
            allowed: true,
            outcome: 'ALLOW',
            decision: 'SEND',
            status: 'ALLOWED',
            reasonCode: 'POLICY_ALLOWED',
            reason: quietHoursBypassed
                ? `Allowed for immediate dispatch (${quietHoursBypassReason}).`
                : `Allowed by active WhatsApp '${category}' policy (${eventType} -> ${normalizedRole}).`,
            configVersion,
            ruleVersion,
            messageCategory: category,
            eventType,
            requestedRole,
            normalizedRole,
            deliveryRecipient: {
                role: requestedRole,
                normalizedRole,
                name: resolvedRecipientName || null,
                phone: dryRun ? undefined : resolvedRecipientPhone,
                phoneMasked: maskPhone(resolvedRecipientPhone)
            },
            parties: {
                shipper: {
                    name: parties.shipper.name || null,
                    phoneMasked: maskPhone(parties.shipper.phone)
                },
                receiver: {
                    name: parties.receiver.name || null,
                    phoneMasked: maskPhone(parties.receiver.phone)
                }
            },
            intendedProvider,
            intendedSender: {
                provider: intendedProvider,
                senderId: intendedSenderId,
                senderPhoneMasked: maskPhone(intendedSenderPhone),
                inboxId: intendedInboxId
            },
            templateName: selectedTemplateName,
            templateLanguage: selectedLanguage,
            template: resolvedTemplateInfo,
            resolvedVariables: resolvedTemplateInfo
                ? {
                    header: resolvedTemplateInfo.headerVariables,
                    body: resolvedTemplateInfo.bodyVariables,
                    buttons: resolvedTemplateInfo.buttonVariables
                }
                : null,
            renderedPreview: resolvedTemplateInfo?.renderedPreview || null,
            quietHours: {
                active: quietHoursActive,
                bypassed: quietHoursBypassed,
                bypassReason: quietHoursBypassReason,
                window: `${quietCfg.quietHoursStart || '22:00'}-${quietCfg.quietHoursEnd || '08:00'}`,
                timezone: quietCfg.quietHoursTimezone || 'Asia/Kuwait',
                queuedDueAt: null
            },
            repetition: {
                mode: repetitionMode,
                notificationKey,
                dedupeKey
            },
            notificationKey,
            dedupeKey,
            legacyConflict: effectiveRule?.legacyConflict || null,
            decisionId
        };
    }

    /**
     * Read-only preview of the effective policy for a selected shipment and workflow.
     * Never writes to the database and never exposes unmasked phones, secrets, or OTPs.
     *
     * @param {Object} params
     * @returns {Promise<Object>}
     */
    async previewEffectivePolicy({
        shipmentId = null,
        trackingNumber = null,
        shipment: providedShipment = null,
        organizationId = null,
        billingContext = null,
        eventType = 'shipment_created',
        recipientRole = 'sender',
        category = null,
        messageAction = null,
        language = null,
        templateName = null,
        now = new Date()
    } = {}) {
        let shipment = providedShipment || null;

        if (!shipment && (shipmentId || trackingNumber) && typeof prisma?.shipment?.findFirst === 'function') {
            try {
                const where = shipmentId && trackingNumber
                    ? { OR: [{ id: shipmentId }, { trackingNumber }] }
                    : (shipmentId ? { id: shipmentId } : { trackingNumber });
                shipment = await prisma.shipment.findFirst({
                    where,
                    include: { organization: true, user: true }
                });
            } catch (err) {
                return {
                    decision: 'BLOCKED',
                    outcome: 'DEFER_LOOKUP_ERROR',
                    reasonCode: 'SHIPMENT_LOOKUP_ERROR',
                    reason: `Unable to load shipment for preview: ${sanitizeErrorMessage(err)}`,
                    readOnly: true
                };
            }
        }

        const effectiveCategory = inferMessageCategory({ category, eventType, messageAction, templateName });
        if ((effectiveCategory === 'SHIPMENT_LIFECYCLE' || effectiveCategory === 'STAFF_ACTION') && !shipment) {
            return {
                decision: 'BLOCKED',
                outcome: 'BLOCK_INVALID_VARS',
                reasonCode: 'SHIPMENT_NOT_FOUND',
                reason: 'Selected shipment was not found.',
                readOnly: true
            };
        }

        const evaluation = await this.evaluatePolicy({
            shipment,
            shipmentId,
            trackingNumber,
            organizationId,
            billingContext,
            eventType,
            recipientRole,
            category: effectiveCategory,
            messageAction,
            language,
            templateName,
            now,
            dryRun: true,
            trigger: 'PREVIEW'
        });

        let previewDecision = 'BLOCKED';
        if (evaluation.outcome === 'ALLOW') {
            previewDecision = 'SEND';
        } else if (evaluation.outcome === 'DEFER_QUIET_HOURS') {
            previewDecision = 'WAIT_QUIET_HOURS';
        }

        return redactOtpPayload({
            readOnly: true,
            decision: previewDecision,
            outcome: evaluation.outcome,
            reasonCode: evaluation.reasonCode,
            reason: evaluation.reason,
            eventType: evaluation.eventType,
            category: evaluation.messageCategory,
            deliveryRecipient: {
                role: evaluation.requestedRole,
                normalizedRole: evaluation.normalizedRole,
                name: evaluation.deliveryRecipient?.name || null,
                phoneMasked: evaluation.deliveryRecipient?.phoneMasked || null
            },
            parties: evaluation.parties || null,
            sender: evaluation.intendedSender || {
                provider: evaluation.intendedProvider || null,
                senderId: null,
                senderPhoneMasked: null,
                inboxId: null
            },
            template: {
                name: evaluation.templateName || null,
                language: evaluation.templateLanguage || null,
                status: evaluation.template?.status || null,
                category: evaluation.template?.category || null
            },
            resolvedVariables: evaluation.resolvedVariables || null,
            renderedPreview: evaluation.renderedPreview || null,
            quietHours: evaluation.quietHours || {
                active: evaluation.outcome === 'DEFER_QUIET_HOURS',
                queuedDueAt: evaluation.queuedDueAt || null,
                timezone: 'Asia/Kuwait',
                window: '22:00-08:00'
            },
            repetition: evaluation.repetition || {
                notificationKey: evaluation.notificationKey || null,
                dedupeKey: evaluation.dedupeKey || null
            },
            versions: {
                configVersion: evaluation.configVersion || null,
                ruleVersion: evaluation.ruleVersion || null
            },
            legacyConflict: evaluation.legacyConflict || null
        });
    }
}

const policyEngine = new WhatsAppPolicyEngineService();
policyEngine.resolveShipmentParties = resolveShipmentParties;
policyEngine.normalizeE164Phone = normalizeE164Phone;

module.exports = policyEngine;
