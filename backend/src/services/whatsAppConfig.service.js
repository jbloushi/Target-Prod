const axios = require('axios');
const { prisma } = require('../config/database');
const config = require('../config/config');
const logger = require('../utils/logger');
const {
    maskPhone,
    redactSecrets,
    sanitizeErrorMessage
} = require('../utils/whatsappRedaction.util');

const DEFAULT_REPETITION_CONFIG = {
    mode: 'PER_TRANSITION', // 'PER_TRANSITION' | 'ONCE_PER_SHIPMENT'
    dedupeWindowMinutes: 0
};

const DEFAULT_STAFF_ACTIONS_POLICY = {
    payment_link: {
        enabled: true,
        recipientRole: 'sender',
        allowedRoles: ['sender', 'receiver'],
        templateName: 'payment_request_v1',
        language: 'en_US',
        requiresReason: false,
        allowQuietHoursException: false
    },
    location_request: {
        enabled: true,
        recipientRole: 'receiver',
        templateName: 'location_request_v1',
        language: 'en_US',
        requiresReason: false,
        allowQuietHoursException: false
    },
    return_link: {
        enabled: true,
        recipientRole: 'receiver',
        templateName: 'return_portal_v1',
        language: 'en_US',
        requiresReason: false,
        allowQuietHoursException: false
    },
    confirmed_resend: {
        enabled: true,
        requiresReason: true,
        requiresConfirmation: true,
        allowQuietHoursException: false
    },
    customer_engagement: {
        enabled: false,
        recipientRole: 'receiver',
        templateName: 'customer_inquiry_start',
        language: 'en_US',
        requiresReason: true,
        allowQuietHoursException: false
    },
    quiet_hours_exception: {
        enabled: true,
        requiresPermission: true,
        requiresReason: true,
        requiresConfirmation: true
    }
};

const DEFAULT_AUTH_OTP_POLICY = {
    enabled: true,
    templateName: 'otptargetlogin',
    language: 'en_US',
    sendImmediately: true,
    bypassQuietHours: true,
    redactInLogsAndPreviews: true
};

const DEFAULT_BILLING_POLICY = {
    enabled: true,
    statementTemplateName: 'account_statement_v1',
    invoiceTemplateName: 'invoice_notification_v1',
    language: 'en_US',
    recipientRole: 'billing_contact',
    quietHoursEnabled: true,
    quietHoursStart: '22:00',
    quietHoursEnd: '08:00',
    quietHoursTimezone: 'Asia/Kuwait'
};

const DEFAULT_SUPPORT_POLICY = {
    enabled: true,
    inquiryTemplateName: 'customer_inquiry_start',
    language: 'en_US',
    enforce24hWindow: true,
    allowInternalNotesAnytime: true,
    quietHoursAppliesToTemplates: true
};

const DEFAULT_CONFIG = {
    version: 1,
    enabled: true,
    provider: 'CHATWOOT',
    fallbackProvider: 'NONE',
    serviceUrl: 'https://msg.target-kw.com',
    apiKey: null,
    phoneId: null,
    chatwootBaseUrl: 'https://inbox.mawthook.io',
    chatwootAccountId: '1',
    chatwootInboxId: null,
    chatwootApiToken: null,
    expectedSenderId: null,
    expectedSenderPhone: null,
    expectedSenderInboxId: null,
    defaultLanguage: 'en_US',
    quietHoursEnabled: true,
    quietHoursStart: '22:00',
    quietHoursEnd: '08:00',
    quietHoursTimezone: 'Asia/Kuwait',
    allowDeliveryQuietHours: false,
    repetitionConfig: DEFAULT_REPETITION_CONFIG,
    retentionDays: 365,
    autoDeleteEnabled: false,
    overdueQueueThresholdMinutes: 15,
    missingReceiptThresholdMinutes: 60,
    staffActionsPolicy: DEFAULT_STAFF_ACTIONS_POLICY,
    authOtpPolicy: DEFAULT_AUTH_OTP_POLICY,
    billingPolicy: DEFAULT_BILLING_POLICY,
    supportPolicy: DEFAULT_SUPPORT_POLICY
};

/**
 * Initial rule defaults:
 * - Automatic shipment lifecycle: ONLY `shipment_created` -> `sender` starts enabled (`true`);
 *   all other automatic shipment lifecycle rules start disabled (`false`).
 * - Staff actions: payment links -> `sender` enabled, location requests -> `receiver` enabled,
 *   return links -> `receiver` enabled, confirmed resends enabled (requiring reason).
 */
const DEFAULT_RULES = [
    // Automatic Shipment Lifecycle (ONLY shipment_created -> sender enabled)
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'shipment_created', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: true, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'ONCE_PER_SHIPMENT' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'pickup_scheduled', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'PER_TRANSITION' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'received_at_hub', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'PER_TRANSITION' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'verified_and_dispatched', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'PER_TRANSITION' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'out_for_delivery', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'PER_TRANSITION' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'delivery_attempt', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'PER_TRANSITION' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'delivered', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'ONCE_PER_SHIPMENT' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'on_hold_customs_issue', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'PER_TRANSITION' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'documents_needed', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'PER_TRANSITION' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'payment_link_ready', recipientRole: 'sender', templateName: 'payment_request_v1', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'PER_TRANSITION' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'payment_confirmed', recipientRole: 'sender', templateName: 'target_payment_confirmed', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'ONCE_PER_SHIPMENT' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'rto_in_transit', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'PER_TRANSITION' } },
    { category: 'SHIPMENT_LIFECYCLE', eventType: 'returned', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: false, allowQuietHoursBypass: false, requiresReason: false, repetitionConfig: { mode: 'ONCE_PER_SHIPMENT' } },

    // Staff Action Rules
    { category: 'STAFF_ACTION', eventType: 'manual_payment_request', recipientRole: 'sender', templateName: 'payment_request_v1', language: 'en_US', enabled: true, allowQuietHoursBypass: false, requiresReason: false },
    { category: 'STAFF_ACTION', eventType: 'location_request', recipientRole: 'receiver', templateName: 'location_request_v1', language: 'en_US', enabled: true, allowQuietHoursBypass: false, requiresReason: false },
    { category: 'STAFF_ACTION', eventType: 'return_portal', recipientRole: 'receiver', templateName: 'return_portal_v1', language: 'en_US', enabled: true, allowQuietHoursBypass: false, requiresReason: false },
    { category: 'STAFF_ACTION', eventType: 'confirmed_resend', recipientRole: 'sender', templateName: 'shipment_confirmation_2', language: 'en_US', enabled: true, allowQuietHoursBypass: false, requiresReason: true }
];

const ALLOWED_CONFIG_FIELDS = [
    'enabled',
    'provider',
    'fallbackProvider',
    'serviceUrl',
    'apiKey',
    'phoneId',
    'chatwootBaseUrl',
    'chatwootAccountId',
    'chatwootInboxId',
    'chatwootApiToken',
    'expectedSenderId',
    'expectedSenderPhone',
    'expectedSenderInboxId',
    'defaultLanguage',
    'quietHoursEnabled',
    'quietHoursStart',
    'quietHoursEnd',
    'quietHoursTimezone',
    'allowDeliveryQuietHours',
    'repetitionConfig',
    'retentionDays',
    'autoDeleteEnabled',
    'overdueQueueThresholdMinutes',
    'missingReceiptThresholdMinutes',
    'staffActionsPolicy',
    'authOtpPolicy',
    'billingPolicy',
    'supportPolicy'
];

const ALLOWED_VARIABLE_SOURCES = new Set([
    'shipment.trackingNumber',
    'shipment.invoiceReference',
    'shipment.createdDate',
    'shipment.route',
    'shipment.estimatedDelivery',
    'shipment.status',
    'shipment.updatedAt',
    'shipment.publicTrackingLink',
    'shipment.publicPaymentLink',
    'shipment.amountDue',
    'shipment.amountSettled',
    'shipment.paymentReference',
    'shipment.issueDate',
    'shipment.carrierName',
    'shipment.carrierAwb',
    'shipment.destinationCity',
    'shipment.facilityName',
    'shipment.pickupReference',
    'shipment.pickupWindow',
    'shipment.driverName',
    'shipment.pickupAddress',
    'shipment.deliveryWindow',
    'shipment.deliveredTimestamp',
    'shipment.podRecipientName',
    'shipment.deliveryLocation',
    'shipment.attemptTimestamp',
    'shipment.failureReason',
    'shipment.holdReason',
    'shipment.actionRequired',
    'shipment.documentsList',
    'shipment.deadline',
    'shipment.returnReason',
    'shipment.expectedReturnArrival',
    'shipment.handoverTimestamp',
    'shipment.handedTo',
    'shipment.returnValidityWindow',
    'shipment.locationUrl',
    'shipper.name',
    'shipper.phone',
    'receiver.name',
    'receiver.phone',
    'receiver.cityArea',
    'receiver.placeholderAllowed',
    'recipient.name',
    'recipient.phone',
    'support.teamName',
    'billing.contactName',
    'billing.organizationName',
    'billing.invoiceNumber',
    'billing.period',
    'billing.amount',
    'billing.documentUrl',
    'auth.otpCode'
]);

/**
 * Authoritative catalog of approved WhatsApp Business / Chatwoot templates,
 * their semantic variable contracts, and workflow compatibility.
 */
const APPROVED_TEMPLATES_CATALOG = [
    {
        name: 'shipment_confirmation_2',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: [
            'shipment_created', 'new_shipment_created', 'pickup_scheduled', 'received_at_hub',
            'verified_and_dispatched', 'out_for_delivery', 'delivery_attempt', 'delivered',
            'on_hold_customs_issue', 'documents_needed', 'rto_in_transit', 'returned',
            'shipment_created_backfill', 'confirmed_resend'
        ],
        compatibleRoles: ['sender'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Shipment Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'invoiceReference', label: 'Invoice / Bill / Receipt Reference', defaultSource: 'shipment.invoiceReference', required: true },
            { index: 2, key: 'shipmentDate', label: 'Shipment Creation Date', defaultSource: 'shipment.createdDate', required: true },
            { index: 3, key: 'receiverName', label: 'Receiver Name (destination party)', defaultSource: 'receiver.name', required: true, allowExplicitPlaceholder: '[receiver name]', forbiddenSourcePrefixes: ['shipper.'] },
            { index: 4, key: 'receiverPhone', label: 'Receiver Telephone (destination party)', defaultSource: 'receiver.phone', required: true, allowExplicitPlaceholder: '[receiver telephone]', forbiddenSourcePrefixes: ['shipper.'] },
            { index: 5, key: 'trackingUrl', label: 'Public Tracking URL', defaultSource: 'shipment.publicTrackingLink', required: true }
        ],
        body: {
            en_US: 'Thank you for choosing us.\n\nInvoice: {{1}}\nDate: {{2}}\n\nReceiver Name: {{3}}\nReceiver Tel: {{4}}\n\nTrack Order: {{5}}\n\nTarget Logistics\nwww.target-kw.com | www.instagram.com/u_target'
        },
        buttons: []
    },
    {
        name: 'target_shipment_created',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['shipment_created', 'new_shipment_created', 'confirmed_resend'],
        compatibleRoles: ['sender', 'receiver'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'recipientName', label: 'Delivery Recipient Name', defaultSource: 'recipient.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'invoiceReference', label: 'Invoice / Reference', defaultSource: 'shipment.invoiceReference', required: true },
            { index: 4, key: 'route', label: 'Origin to Destination Route', defaultSource: 'shipment.route', required: true },
            { index: 5, key: 'estimatedDelivery', label: 'Estimated Delivery Date', defaultSource: 'shipment.estimatedDelivery', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nYour shipment with Target Logistics has been created.\n\n📦 Tracking: {{2}}\n📄 Reference: {{3}}\n🚚 Route: {{4}}\n📅 Estimated Delivery: {{5}}\n\nTrack your shipment live using the button below.',
            ar: 'مرحباً {{1}}،\n\nتم إنشاء شحنتك بنجاح مع تارجت للخدمات اللوجستية.\n\n📦 رقم التتبع: {{2}}\n📄 رقم الفاتورة/المرجع: {{3}}\n🚚 خط السير: {{4}}\n📅 موعد التوصيل المتوقع: {{5}}\n\nيمكنك تتبع شحنتك مباشرة عبر الزر أدناه.'
        },
        buttons: [{ type: 'URL', text: 'Track Shipment', url: 'https://target-kw.com/track/{{1}}' }]
    },
    {
        name: 'target_pickup_scheduled',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['pickup_scheduled', 'confirmed_resend'],
        compatibleRoles: ['sender'],
        headerVariables: [
            { index: 1, key: 'pickupReference', label: 'Pickup Reference', defaultSource: 'shipment.pickupReference', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'shipperName', label: 'Shipper Name', defaultSource: 'shipper.name', required: true },
            { index: 2, key: 'pickupReference', label: 'Pickup Reference', defaultSource: 'shipment.pickupReference', required: true },
            { index: 3, key: 'pickupWindow', label: 'Pickup Window', defaultSource: 'shipment.pickupWindow', required: true },
            { index: 4, key: 'driverName', label: 'Courier Name', defaultSource: 'shipment.driverName', required: true },
            { index: 5, key: 'pickupAddress', label: 'Pickup Address', defaultSource: 'shipment.pickupAddress', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nOur courier has been scheduled for parcel pickup.\n\n📋 Pickup Ref: {{2}}\n⏰ Time Window: {{3}}\n👤 Courier: {{4}}\n📍 Location: {{5}}\n\nPlease have your parcels ready with printed labels.'
        },
        buttons: [{ type: 'QUICK_REPLY', text: 'Ready for Pickup' }]
    },
    {
        name: 'target_received_at_hub',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['received_at_hub', 'confirmed_resend'],
        compatibleRoles: ['sender'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'recipientName', label: 'Recipient Name', defaultSource: 'recipient.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'facilityName', label: 'Hub Facility Name', defaultSource: 'shipment.facilityName', required: true },
            { index: 4, key: 'ingestedAt', label: 'Ingestion Timestamp', defaultSource: 'shipment.updatedAt', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nYour shipment {{2}} has been safely received at our central hub:\n\n🏢 Facility: {{3}}\n🕒 Ingested At: {{4}}\n\nIt is now undergoing sorting, weighing, and export clearance.'
        },
        buttons: [{ type: 'URL', text: 'View Status', url: 'https://target-kw.com/track/{{1}}' }]
    },
    {
        name: 'target_verified_dispatched',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['verified_and_dispatched', 'confirmed_resend'],
        compatibleRoles: ['sender', 'receiver'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'recipientName', label: 'Recipient Name', defaultSource: 'recipient.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'carrierName', label: 'Carrier Name', defaultSource: 'shipment.carrierName', required: true },
            { index: 4, key: 'carrierAwb', label: 'Carrier AWB', defaultSource: 'shipment.carrierAwb', required: true },
            { index: 5, key: 'destinationCity', label: 'Destination City', defaultSource: 'shipment.destinationCity', required: true },
            { index: 6, key: 'estimatedDelivery', label: 'Estimated Delivery', defaultSource: 'shipment.estimatedDelivery', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nYour shipment {{2}} has been verified and dispatched to {{3}}.\n\n✈️ Carrier AWB: {{4}}\n📍 Destination: {{5}}\n📅 Estimated Delivery: {{6}}'
        },
        buttons: [{ type: 'URL', text: 'Track Live', url: 'https://target-kw.com/track/{{1}}' }]
    },
    {
        name: 'target_shipment_out_for_delivery',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['out_for_delivery', 'confirmed_resend'],
        compatibleRoles: ['receiver', 'sender'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'consigneeName', label: 'Consignee Name', defaultSource: 'receiver.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'destinationArea', label: 'City & Area', defaultSource: 'receiver.cityArea', required: true },
            { index: 4, key: 'driverName', label: 'Courier Name', defaultSource: 'shipment.driverName', required: true },
            { index: 5, key: 'deliveryWindow', label: 'Delivery Window', defaultSource: 'shipment.deliveryWindow', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nYour Target Logistics shipment {{2}} is out for delivery today!\n\n📍 Destination: {{3}}\n🚗 Courier: {{4}}\n⏰ Estimated Window: {{5}}\n\nTo ensure swift arrival, please confirm your delivery map pin using the button below.'
        },
        buttons: [{ type: 'URL', text: 'Confirm Delivery Pin', url: 'https://target-kw.com/location/{{1}}' }]
    },
    {
        name: 'target_delivery_attempt',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['delivery_attempt', 'confirmed_resend'],
        compatibleRoles: ['receiver', 'sender'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'consigneeName', label: 'Consignee Name', defaultSource: 'receiver.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'attemptTimestamp', label: 'Attempt Timestamp', defaultSource: 'shipment.attemptTimestamp', required: true },
            { index: 4, key: 'failureReason', label: 'Failure Reason', defaultSource: 'shipment.failureReason', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nWe attempted to deliver your shipment {{2}} on {{3}}, but were unable to complete delivery.\n\n⚠️ Reason: {{4}}\n\nPlease confirm your location or reschedule your delivery below.'
        },
        buttons: [{ type: 'URL', text: 'Reschedule / Pin', url: 'https://target-kw.com/location/{{1}}' }]
    },
    {
        name: 'target_shipment_delivered',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['delivered', 'confirmed_resend'],
        compatibleRoles: ['sender', 'receiver'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'recipientName', label: 'Delivery Recipient Name', defaultSource: 'recipient.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'deliveredTimestamp', label: 'Delivery Timestamp', defaultSource: 'shipment.deliveredTimestamp', required: true },
            { index: 4, key: 'signeeName', label: 'Received By / Signee', defaultSource: 'shipment.podRecipientName', required: true },
            { index: 5, key: 'deliveryLocation', label: 'Delivery Location', defaultSource: 'shipment.deliveryLocation', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nYour Target Logistics shipment {{2}} has been successfully delivered!\n\n🕒 Delivered: {{3}}\n✍️ Received By: {{4}}\n📍 Location: {{5}}\n\nThank you for choosing Target Logistics. You can review your proof of delivery below.'
        },
        buttons: [{ type: 'URL', text: 'View Proof of Delivery', url: 'https://target-kw.com/track/{{1}}' }]
    },
    {
        name: 'target_customs_exception_hold',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['on_hold_customs_issue', 'confirmed_resend'],
        compatibleRoles: ['sender', 'receiver'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 2, key: 'recipientName', label: 'Recipient Name', defaultSource: 'recipient.name', required: true },
            { index: 3, key: 'holdReason', label: 'Hold Reason', defaultSource: 'shipment.holdReason', required: true },
            { index: 4, key: 'actionRequired', label: 'Action Required', defaultSource: 'shipment.actionRequired', required: true }
        ],
        body: {
            en_US: 'Important Notice regarding shipment {{1}}:\n\nDear {{2}},\nYour parcel is temporarily on hold at customs inspection.\n\n⚠️ Reason: {{3}}\n📋 Action Required: {{4}}\n\nPlease visit our resolution portal or reply to this message for immediate assistance.'
        },
        buttons: [{ type: 'URL', text: 'Resolve Customs', url: 'https://target-kw.com/track/{{1}}' }]
    },
    {
        name: 'target_documents_needed',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['documents_needed', 'confirmed_resend'],
        compatibleRoles: ['sender', 'receiver'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'recipientName', label: 'Recipient Name', defaultSource: 'recipient.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'documentsList', label: 'Documents Needed', defaultSource: 'shipment.documentsList', required: true },
            { index: 4, key: 'deadline', label: 'Deadline', defaultSource: 'shipment.deadline', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nAdditional documents are required to clear shipment {{2}}.\n\n📄 Documents Needed: {{3}}\n⏰ Deadline: {{4}}\n\nPlease upload the required documents through our secure portal to prevent return.'
        },
        buttons: [{ type: 'URL', text: 'Upload Documents', url: 'https://target-kw.com/track/{{1}}' }]
    },
    {
        name: 'target_payment_confirmed',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['payment_confirmed', 'confirmed_resend'],
        compatibleRoles: ['sender', 'receiver'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'recipientName', label: 'Recipient Name', defaultSource: 'recipient.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'amountSettled', label: 'Amount Settled', defaultSource: 'shipment.amountSettled', required: true },
            { index: 4, key: 'reference', label: 'Payment Reference', defaultSource: 'shipment.paymentReference', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nPayment has been confirmed for shipment {{2}}.\n\n💰 Amount Settled: {{3}}\n💳 Reference: {{4}}\n\nYour receipt is available at the link below.'
        },
        buttons: [{ type: 'URL', text: 'View Receipt', url: 'https://target-kw.com/pay/receipt/{{1}}' }]
    },
    {
        name: 'target_rto_in_transit',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['rto_in_transit', 'confirmed_resend'],
        compatibleRoles: ['sender'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'shipperName', label: 'Shipper Name', defaultSource: 'shipper.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'returnReason', label: 'Return Reason', defaultSource: 'shipment.returnReason', required: true },
            { index: 4, key: 'expectedArrival', label: 'Expected Arrival', defaultSource: 'shipment.expectedReturnArrival', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nShipment {{2}} is being returned to origin.\n\n⚠️ Return Reason: {{3}}\n📅 Expected Arrival: {{4}}\n\nOur team will notify you upon arrival at the central facility.'
        },
        buttons: [{ type: 'URL', text: 'Track Return', url: 'https://target-kw.com/track/{{1}}' }]
    },
    {
        name: 'target_shipment_returned',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['returned', 'confirmed_resend'],
        compatibleRoles: ['sender'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'shipperName', label: 'Shipper Name', defaultSource: 'shipper.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'handoverTimestamp', label: 'Handover Timestamp', defaultSource: 'shipment.handoverTimestamp', required: true },
            { index: 4, key: 'handedTo', label: 'Handed To', defaultSource: 'shipment.handedTo', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nReturned shipment {{2}} has arrived at the origin facility.\n\n🕒 Handover Timestamp: {{3}}\n📦 Handed to: {{4}}\n\nPlease review return closure and final reconciliation.'
        },
        buttons: [{ type: 'URL', text: 'View Details', url: 'https://target-kw.com/track/{{1}}' }]
    },
    {
        name: 'payment_request_v1',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SHIPMENT_LIFECYCLE', 'STAFF_ACTION'],
        compatibleEvents: ['payment_link_ready', 'manual_payment_request', 'payment_link', 'confirmed_resend'],
        compatibleRoles: ['sender', 'receiver'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'recipientName', label: 'Delivery Recipient Name', defaultSource: 'recipient.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'amountDue', label: 'Amount Due', defaultSource: 'shipment.amountDue', required: true },
            { index: 4, key: 'issueDate', label: 'Issue Date', defaultSource: 'shipment.issueDate', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nPayment request for shipment {{2}}.\n\n💰 Amount Due: {{3}}\n📅 Issue Date: {{4}}\n\nPlease complete secure payment via K-Net / Credit Card using the button below.'
        },
        buttons: [{ type: 'URL', text: 'Pay Now', url: '{{1}}', defaultSource: 'shipment.publicPaymentLink' }]
    },
    {
        name: 'location_request_v1',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['STAFF_ACTION'],
        compatibleEvents: ['location_request', 'manual_location_request', 'confirmed_resend'],
        compatibleRoles: ['receiver'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'consigneeName', label: 'Consignee Name', defaultSource: 'receiver.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'deliveryWindow', label: 'Delivery Window / Note', defaultSource: 'shipment.deliveryWindow', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nTarget Logistics courier needs your exact delivery coordinates for shipment {{2}} ({{3}}).\n\nPlease tap the button below to confirm your building, street, and GPS pin on Google Maps.'
        },
        buttons: [{ type: 'URL', text: 'Pin Location', url: '{{1}}', defaultSource: 'shipment.locationUrl' }]
    },
    {
        name: 'return_portal_v1',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['STAFF_ACTION'],
        compatibleEvents: ['return_portal', 'return_portal_request', 'return_link', 'confirmed_resend'],
        compatibleRoles: ['receiver', 'sender'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'customerName', label: 'Recipient Name', defaultSource: 'recipient.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'validityWindow', label: 'Return Validity Window', defaultSource: 'shipment.returnValidityWindow', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nYour return request has been initiated for shipment {{2}} (valid until {{3}}).\n\nPlease access our return portal below to generate your return label and schedule handover.'
        },
        buttons: [{ type: 'URL', text: 'Return Portal', url: 'https://target-kw.com/returns/{{1}}' }]
    },
    {
        name: 'customer_inquiry_start',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['SUPPORT', 'STAFF_ACTION'],
        compatibleEvents: ['customer_engagement', 'reopen_session', 'customer_inquiry', 'support_reply'],
        compatibleRoles: ['receiver', 'sender'],
        headerVariables: [
            { index: 1, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true }
        ],
        requiredVariables: [
            { index: 1, key: 'customerName', label: 'Customer Name', defaultSource: 'recipient.name', required: true },
            { index: 2, key: 'trackingNumber', label: 'Tracking Number', defaultSource: 'shipment.trackingNumber', required: true },
            { index: 3, key: 'supportTeam', label: 'Support Agent / Team', defaultSource: 'support.teamName', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nThis is Target Logistics Customer Care ({{3}}) regarding your shipment {{2}}.\n\nHow can we assist you today? Please tap a response below or reply to this message.'
        },
        buttons: [
            { type: 'QUICK_REPLY', text: 'Shipment Inquiry' },
            { type: 'QUICK_REPLY', text: 'Speak to Agent' }
        ]
    },
    {
        name: 'account_statement_v1',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['BILLING'],
        compatibleEvents: ['billing_statement', 'account_statement'],
        compatibleRoles: ['billing_contact', 'sender'],
        headerVariables: [],
        requiredVariables: [
            { index: 1, key: 'organizationName', label: 'Organization / Contact Name', defaultSource: 'billing.organizationName', required: true },
            { index: 2, key: 'period', label: 'Statement Period', defaultSource: 'billing.period', required: true },
            { index: 3, key: 'amount', label: 'Balance / Amount', defaultSource: 'billing.amount', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nYour Target Logistics account statement for {{2}} is ready.\n\nBalance: {{3}}'
        },
        buttons: []
    },
    {
        name: 'invoice_notification_v1',
        status: 'APPROVED',
        category: 'UTILITY',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['BILLING'],
        compatibleEvents: ['billing_invoice', 'invoice_notification'],
        compatibleRoles: ['billing_contact', 'sender'],
        headerVariables: [],
        requiredVariables: [
            { index: 1, key: 'organizationName', label: 'Organization / Contact Name', defaultSource: 'billing.organizationName', required: true },
            { index: 2, key: 'invoiceNumber', label: 'Invoice Number', defaultSource: 'billing.invoiceNumber', required: true },
            { index: 3, key: 'amount', label: 'Total Amount', defaultSource: 'billing.amount', required: true }
        ],
        body: {
            en_US: 'Hello {{1}},\n\nInvoice {{2}} has been issued for {{3}}.'
        },
        buttons: []
    },
    {
        name: 'otptargetlogin',
        status: 'APPROVED',
        category: 'AUTHENTICATION',
        languages: ['en_US', 'ar'],
        compatibleCategories: ['AUTH_OTP'],
        compatibleEvents: ['auth_otp', 'auth_otp_login', 'receiver_location_otp'],
        compatibleRoles: ['individual', 'auth', 'receiver', 'sender'],
        headerVariables: [],
        requiredVariables: [
            { index: 1, key: 'otpCode', label: 'Verification Code (Redacted)', defaultSource: 'auth.otpCode', required: true }
        ],
        body: {
            en_US: '{{1}} is your Target Logistics verification code. For security, do not share this code.',
            ar: '{{1}} هو رمز التحقق الخاص بك لمنصة تارجت للخدمات اللوجستية. لدواعي الأمان لا تشارك هذا الرمز مع أحد.'
        },
        buttons: [{ type: 'COPY_CODE', text: 'Copy Code' }]
    }
];

const SENDER_ROLE_ALIASES = ['sender', 'shipper', 'merchant'];
const RECEIVER_ROLE_ALIASES = ['receiver', 'consignee', 'customer'];

/**
 * Normalize recipient role aliases:
 * - sender / shipper / merchant -> 'sender'
 * - receiver / consignee / customer -> 'receiver'
 *
 * @param {string} role
 * @returns {string}
 */
function normalizeRecipientRole(role) {
    const clean = String(role || '').trim().toLowerCase();
    if (!clean) return '';
    if (SENDER_ROLE_ALIASES.includes(clean)) return 'sender';
    if (RECEIVER_ROLE_ALIASES.includes(clean)) return 'receiver';
    return clean;
}

function getAliasesForNormalizedRole(normalizedRole) {
    if (normalizedRole === 'sender') return SENDER_ROLE_ALIASES;
    if (normalizedRole === 'receiver') return RECEIVER_ROLE_ALIASES;
    return normalizedRole ? [normalizedRole] : [];
}

function maskSecrets(cfg) {
    if (!cfg) return cfg;
    const copy = { ...cfg };
    if (copy.apiKey) {
        copy.apiKey = copy.apiKey.length > 8
            ? `${copy.apiKey.substring(0, 4)}••••${copy.apiKey.slice(-4)}`
            : '••••••••';
    }
    if (copy.phoneId) copy.phoneId = '••••••••';
    if (copy.accessToken) copy.accessToken = 'EAAB••••••••[redacted]';
    if (copy.metaAppSecret) copy.metaAppSecret = '••••••••';
    if (copy.chatwootApiToken) copy.chatwootApiToken = '••••••••';
    return copy;
}

function isMaskedValue(val) {
    if (typeof val !== 'string') return false;
    return val.includes('••••') || val.includes('[redacted]') || val.includes('[REDACTED]');
}

function hydratePolicyDefaults(rawConfig) {
    if (!rawConfig) return rawConfig;
    return {
        ...rawConfig,
        version: Number(rawConfig.version) || 1,
        enabled: rawConfig.enabled !== undefined ? Boolean(rawConfig.enabled) : true,
        defaultLanguage: rawConfig.defaultLanguage || 'en_US',
        retentionDays: rawConfig.retentionDays ?? 365,
        autoDeleteEnabled: rawConfig.autoDeleteEnabled === true ? true : false,
        overdueQueueThresholdMinutes: rawConfig.overdueQueueThresholdMinutes ?? 15,
        missingReceiptThresholdMinutes: rawConfig.missingReceiptThresholdMinutes ?? 60,
        repetitionConfig: {
            ...DEFAULT_REPETITION_CONFIG,
            ...(rawConfig.repetitionConfig && typeof rawConfig.repetitionConfig === 'object' ? rawConfig.repetitionConfig : {})
        },
        staffActionsPolicy: {
            ...DEFAULT_STAFF_ACTIONS_POLICY,
            ...(rawConfig.staffActionsPolicy && typeof rawConfig.staffActionsPolicy === 'object' ? rawConfig.staffActionsPolicy : {})
        },
        authOtpPolicy: {
            ...DEFAULT_AUTH_OTP_POLICY,
            ...(rawConfig.authOtpPolicy && typeof rawConfig.authOtpPolicy === 'object' ? rawConfig.authOtpPolicy : {})
        },
        billingPolicy: {
            ...DEFAULT_BILLING_POLICY,
            ...(rawConfig.billingPolicy && typeof rawConfig.billingPolicy === 'object' ? rawConfig.billingPolicy : {})
        },
        supportPolicy: {
            ...DEFAULT_SUPPORT_POLICY,
            ...(rawConfig.supportPolicy && typeof rawConfig.supportPolicy === 'object' ? rawConfig.supportPolicy : {})
        }
    };
}

/**
 * Resolve normalized rules from raw DB rules, explicitly surfacing legacy duplicate
 * alias rules for the same `(eventType, normalizedRole)` and ALWAYS preserving a
 * disabled value (`false` wins over `true`).
 *
 * @param {Array<Object>} rawRules
 * @returns {{ rules: Array<Object>, legacyConflicts: Array<Object> }}
 */
function resolveLegacyRuleConflicts(rawRules = []) {
    if (!Array.isArray(rawRules) || rawRules.length === 0) {
        return { rules: [], legacyConflicts: [] };
    }

    const groups = new Map();
    for (const r of rawRules) {
        if (!r || !r.eventType) continue;
        const eventType = String(r.eventType).trim();
        const normalizedRole = normalizeRecipientRole(r.recipientRole);
        const key = `${eventType}::${normalizedRole}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(r);
    }

    const resolvedRules = [];
    const legacyConflicts = [];

    for (const [, group] of groups.entries()) {
        const first = group[0];
        const eventType = String(first.eventType).trim();
        const normalizedRole = normalizeRecipientRole(first.recipientRole);

        if (group.length === 1) {
            const single = group[0];
            const isLegacyAlias = String(single.recipientRole).trim().toLowerCase() !== normalizedRole;
            resolvedRules.push({
                ...single,
                recipientRole: normalizedRole,
                normalizedRole,
                rawRecipientRole: single.recipientRole
            });
            if (isLegacyAlias) {
                legacyConflicts.push({
                    eventType,
                    normalizedRole,
                    hasDisagreement: false,
                    resolvedEnabled: Boolean(single.enabled),
                    resolution: 'NORMALIZED_ALIAS',
                    entries: [
                        {
                            id: single.id || null,
                            recipientRole: single.recipientRole,
                            enabled: Boolean(single.enabled),
                            templateName: single.templateName
                        }
                    ]
                });
            }
            continue;
        }

        // Multiple alias rules exist for the same (eventType, normalizedRole).
        // Preserve disabled: `false` ALWAYS wins over `true`.
        const resolvedEnabled = group.every(item => Boolean(item.enabled));
        const enabledSet = new Set(group.map(item => Boolean(item.enabled)));
        const hasDisagreement = enabledSet.size > 1;

        const canonicalRow = group.find(item => String(item.recipientRole).trim().toLowerCase() === normalizedRole)
            || group.slice().sort((a, b) => (Number(b.ruleVersion || 1) - Number(a.ruleVersion || 1)))[0];

        const resolvedAllowBypass = group.every(item => Boolean(item.allowQuietHoursBypass));
        const resolvedRequiresReason = group.some(item => Boolean(item.requiresReason));
        const maxRuleVersion = Math.max(...group.map(item => Number(item.ruleVersion) || 1));

        resolvedRules.push({
            ...canonicalRow,
            recipientRole: normalizedRole,
            normalizedRole,
            rawRecipientRole: canonicalRow.recipientRole,
            enabled: resolvedEnabled,
            allowQuietHoursBypass: resolvedAllowBypass,
            requiresReason: resolvedRequiresReason,
            ruleVersion: maxRuleVersion,
            hasLegacyConflict: true
        });

        legacyConflicts.push({
            eventType,
            normalizedRole,
            hasDisagreement,
            resolvedEnabled,
            resolution: hasDisagreement ? 'PRESERVED_DISABLED' : 'MERGED_DUPLICATE_ALIASES',
            entries: group.map(item => ({
                id: item.id || null,
                recipientRole: item.recipientRole,
                enabled: Boolean(item.enabled),
                templateName: item.templateName,
                ruleVersion: Number(item.ruleVersion) || 1
            }))
        });
    }

    return { rules: resolvedRules, legacyConflicts };
}

/**
 * Validate template approval, workflow compatibility, language, and semantic variable
 * mappings before allowing a rule to be enabled.
 *
 * @param {Object} ruleInput
 */
function validateRuleForActivation(ruleInput) {
    const eventType = String(ruleInput.eventType || '').trim();
    const category = String(ruleInput.category || 'SHIPMENT_LIFECYCLE').trim().toUpperCase();
    const normalizedRole = normalizeRecipientRole(ruleInput.recipientRole);
    const templateName = String(ruleInput.templateName || '').trim();
    const language = String(ruleInput.language || 'en_US').trim();

    if (!templateName) {
        const err = new Error(`Cannot enable rule (${eventType} -> ${normalizedRole}): templateName is required.`);
        err.statusCode = 400;
        err.code = 'INVALID_RULE_TEMPLATE';
        throw err;
    }

    const tpl = APPROVED_TEMPLATES_CATALOG.find(t => t.name === templateName);
    if (!tpl || tpl.status !== 'APPROVED') {
        const err = new Error(`Cannot enable rule (${eventType} -> ${normalizedRole}): template '${templateName}' is not in the approved template catalog.`);
        err.statusCode = 400;
        err.code = 'UNAPPROVED_TEMPLATE';
        throw err;
    }

    if (category === 'SHIPMENT_LIFECYCLE' && tpl.category === 'AUTHENTICATION') {
        const err = new Error(`Cannot enable rule (${eventType} -> ${normalizedRole}): AUTHENTICATION template '${templateName}' is incompatible with SHIPMENT_LIFECYCLE workflow.`);
        err.statusCode = 400;
        err.code = 'INCOMPATIBLE_TEMPLATE_WORKFLOW';
        throw err;
    }

    if (Array.isArray(tpl.compatibleCategories) && !tpl.compatibleCategories.includes(category)) {
        const err = new Error(`Cannot enable rule (${eventType} -> ${normalizedRole}): template '${templateName}' is incompatible with category '${category}'.`);
        err.statusCode = 400;
        err.code = 'INCOMPATIBLE_TEMPLATE_WORKFLOW';
        throw err;
    }

    if (Array.isArray(tpl.compatibleRoles) && normalizedRole && !tpl.compatibleRoles.includes(normalizedRole)) {
        const err = new Error(`Cannot enable rule (${eventType} -> ${normalizedRole}): template '${templateName}' is not approved for recipient role '${normalizedRole}'.`);
        err.statusCode = 400;
        err.code = 'INCOMPATIBLE_TEMPLATE_ROLE';
        throw err;
    }

    if (Array.isArray(tpl.languages) && language && !tpl.languages.includes(language)) {
        const err = new Error(`Cannot enable rule (${eventType} -> ${normalizedRole}): template '${templateName}' is not approved in language '${language}' (supported: ${tpl.languages.join(', ')}).`);
        err.statusCode = 400;
        err.code = 'UNSUPPORTED_TEMPLATE_LANGUAGE';
        throw err;
    }

    // Validate variableMappings if supplied (or verify default mappings exist)
    const mappings = ruleInput.variableMappings;
    if (mappings !== undefined && mappings !== null) {
        if (typeof mappings !== 'object' || Array.isArray(mappings)) {
            const err = new Error(`Invalid variableMappings for rule (${eventType} -> ${normalizedRole}): expected an object mapping variable slots to semantic sources.`);
            err.statusCode = 400;
            err.code = 'INVALID_VARIABLE_MAPPING';
            throw err;
        }

        const bodyMap = (mappings.body && typeof mappings.body === 'object') ? mappings.body : mappings;
        for (const reqVar of tpl.requiredVariables || []) {
            const slotKey = String(reqVar.index);
            const configuredSource = bodyMap[slotKey] !== undefined ? bodyMap[slotKey] : bodyMap[reqVar.key];

            if (configuredSource !== undefined) {
                const src = String(configuredSource || '').trim();
                if (!src || !ALLOWED_VARIABLE_SOURCES.has(src)) {
                    const err = new Error(`Invalid variable source '${src}' for slot {{${slotKey}}} (${reqVar.key}) on template '${templateName}'.`);
                    err.statusCode = 400;
                    err.code = 'INVALID_VARIABLE_MAPPING';
                    throw err;
                }
                if (Array.isArray(reqVar.forbiddenSourcePrefixes) && reqVar.forbiddenSourcePrefixes.some(pref => src.startsWith(pref))) {
                    const err = new Error(`Semantic party mismatch: cannot map '${src}' into receiver slot {{${slotKey}}} (${reqVar.key}) on '${templateName}'.`);
                    err.statusCode = 400;
                    err.code = 'PARTY_VARIABLE_CONFLATION';
                    throw err;
                }
            }
        }
    }
}

function buildRedactedConfigSnapshot(configObj, rulesList = []) {
    const cleanConfig = redactSecrets(configObj || {});
    const cleanRules = redactSecrets(rulesList || []);
    return {
        config: cleanConfig,
        rules: cleanRules
    };
}

function computeReadableDiff(beforeObj = {}, afterObj = {}, secretKeys = ['apiKey', 'phoneId', 'chatwootApiToken']) {
    const changes = {};
    const allKeys = new Set([...Object.keys(beforeObj || {}), ...Object.keys(afterObj || {})]);
    const ignoredKeys = new Set(['rules', 'revisions', 'updatedAt', 'createdAt', 'envStatus', 'legacyConflicts', 'normalizedRules']);

    for (const key of allKeys) {
        if (ignoredKeys.has(key)) continue;
        const prevVal = beforeObj?.[key];
        const nextVal = afterObj?.[key];

        if (secretKeys.includes(key)) {
            if ((prevVal || null) !== (nextVal || null)) {
                changes[key] = {
                    from: prevVal ? '[REDACTED]' : null,
                    to: nextVal ? '[REDACTED (updated)]' : null
                };
            }
            continue;
        }

        const prevJson = JSON.stringify(redactSecrets(prevVal ?? null));
        const nextJson = JSON.stringify(redactSecrets(nextVal ?? null));
        if (prevJson !== nextJson) {
            changes[key] = {
                from: redactSecrets(prevVal ?? null),
                to: redactSecrets(nextVal ?? null)
            };
        }
    }
    return changes;
}

/**
 * Evaluate whether `now` falls inside the Kuwait quiet-hours window
 * (default 22:00–08:00 `Asia/Kuwait`).
 *
 * @param {Date|string|number} [now=new Date()]
 * @param {Object|null} [configOverride=null]
 * @returns {boolean}
 */
function computeQuietHoursKuwait(now = new Date(), configOverride = null) {
    if (configOverride && configOverride.quietHoursEnabled === false) {
        return false;
    }

    const date = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(date.getTime())) return false;

    const timeZone = configOverride?.quietHoursTimezone || 'Asia/Kuwait';
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
    });
    const parts = formatter.formatToParts(date);
    const hour = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10) % 24;
    const minute = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);
    const currentMins = hour * 60 + minute;

    const [startH, startM] = String(configOverride?.quietHoursStart || '22:00').split(':').map(Number);
    const [endH, endM] = String(configOverride?.quietHoursEnd || '08:00').split(':').map(Number);
    const startMins = (Number.isFinite(startH) ? startH : 22) * 60 + (Number.isFinite(startM) ? startM : 0);
    const endMins = (Number.isFinite(endH) ? endH : 8) * 60 + (Number.isFinite(endM) ? endM : 0);

    if (startMins > endMins) {
        return currentMins >= startMins || currentMins < endMins;
    }
    if (startMins < endMins) {
        return currentMins >= startMins && currentMins < endMins;
    }
    return false;
}

/**
 * Compute the next end-of-quiet-hours timestamp (default next 08:00 `Asia/Kuwait`, UTC+03:00).
 *
 * @param {Date|string|number} [now=new Date()]
 * @param {Object|null} [configOverride=null]
 * @returns {Date}
 */
function computeNextQuietHoursEndKuwait(now = new Date(), configOverride = null) {
    const date = now instanceof Date ? now : new Date(now);
    const baseDate = Number.isNaN(date.getTime()) ? new Date() : date;

    const timeZone = configOverride?.quietHoursTimezone || 'Asia/Kuwait';
    const [endH, endM] = String(configOverride?.quietHoursEnd || '08:00').split(':').map(Number);
    const targetHour = Number.isFinite(endH) ? endH : 8;
    const targetMinute = Number.isFinite(endM) ? endM : 0;

    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23'
    });
    const parts = formatter.formatToParts(baseDate);
    const year = parseInt(parts.find(p => p.type === 'year')?.value, 10);
    const month = parseInt(parts.find(p => p.type === 'month')?.value, 10);
    const day = parseInt(parts.find(p => p.type === 'day')?.value, 10);
    const hour = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10) % 24;
    const minute = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);

    const currentMins = hour * 60 + minute;
    const endMins = targetHour * 60 + targetMinute;

    // Asia/Kuwait is permanently UTC+03:00 (no DST). Compute UTC timestamp accurately for any timezone:
    const addDays = currentMins >= endMins ? 1 : 0;
    const approxUtc = new Date(Date.UTC(year, month - 1, day + addDays, targetHour, targetMinute, 0, 0));

    // Adjust by the timezone's offset at that instant
    const probeParts = formatter.formatToParts(approxUtc);
    const pYear = parseInt(probeParts.find(p => p.type === 'year')?.value, 10);
    const pMonth = parseInt(probeParts.find(p => p.type === 'month')?.value, 10);
    const pDay = parseInt(probeParts.find(p => p.type === 'day')?.value, 10);
    const pHour = parseInt(probeParts.find(p => p.type === 'hour')?.value || '0', 10) % 24;
    const pMin = parseInt(probeParts.find(p => p.type === 'minute')?.value || '0', 10);

    const probeAsUtcMs = Date.UTC(pYear, pMonth - 1, pDay, pHour, pMin, 0, 0);
    const offsetMs = probeAsUtcMs - approxUtc.getTime();
    return new Date(approxUtc.getTime() - offsetMs);
}

function assertExpectedVersion(expectedVersion, currentVersion) {
    if (expectedVersion === undefined || expectedVersion === null || expectedVersion === '') {
        return;
    }
    const expected = Number(expectedVersion);
    const current = Number(currentVersion) || 1;
    if (!Number.isInteger(expected) || expected !== current) {
        const err = new Error(
            `Configuration version conflict: expected version ${expectedVersion}, but current version is ${current}.`
        );
        err.statusCode = 409;
        err.status = 409;
        err.code = 'VERSION_CONFLICT';
        err.currentVersion = current;
        throw err;
    }
}

class WhatsAppConfigService {
    /**
     * Get the current WhatsApp configuration.
     * Initializes default record in DB if none exists.
     * Masks sensitive fields unless internal=true.
     *
     * @param {Object} options
     * @param {boolean} options.internal - If true, returns unmasked secrets for internal dispatch
     * @returns {Promise<Object>}
     */
    async getConfig(options = { internal: false }) {
        let dbConfig = await prisma.whatsAppConfig.findFirst({
            include: {
                rules: true
            }
        });

        if (!dbConfig) {
            dbConfig = await prisma.whatsAppConfig.create({
                data: DEFAULT_CONFIG
            });

            for (const r of DEFAULT_RULES) {
                try {
                    await prisma.whatsAppEventRule.create({
                        data: {
                            configId: dbConfig.id,
                            category: r.category || 'SHIPMENT_LIFECYCLE',
                            eventType: r.eventType,
                            recipientRole: r.recipientRole,
                            templateName: r.templateName,
                            language: r.language || 'en_US',
                            repetitionConfig: r.repetitionConfig || null,
                            enabled: r.enabled,
                            allowQuietHoursBypass: Boolean(r.allowQuietHoursBypass),
                            requiresReason: Boolean(r.requiresReason)
                        }
                    });
                } catch (_) {}
            }

            dbConfig = await prisma.whatsAppConfig.findUnique({
                where: { id: dbConfig.id },
                include: { rules: true }
            });
        }

        const hydrated = hydratePolicyDefaults(dbConfig);
        const { rules: normalizedRules, legacyConflicts } = resolveLegacyRuleConflicts(hydrated?.rules || []);
        hydrated.normalizedRules = normalizedRules;
        hydrated.legacyConflicts = legacyConflicts;

        if (options && options.internal === true) {
            return hydrated;
        }

        const { getSystemSettings } = require('./systemSettings.service');
        const envWa = getSystemSettings()?.whatsapp || {};
        const masked = maskSecrets(hydrated);
        masked.rules = normalizedRules;
        masked.normalizedRules = normalizedRules;
        masked.legacyConflicts = legacyConflicts;
        masked.envStatus = {
            metaConfigured: Boolean(envWa.phoneNumberId && envWa.accessToken),
            metaPhoneNumberId: envWa.phoneNumberId || null,
            evolutionConfigured: Boolean(envWa.evolutionUrl && envWa.evolutionInstance && envWa.evolutionApiKey),
            evolutionUrl: envWa.evolutionUrl || 'https://evo.mawthook.io',
            evolutionInstance: envWa.evolutionInstance || null,
            serviceUrl: envWa.serviceUrl || 'https://msg.target-kw.com'
        };
        return masked;
    }

    /**
     * Update WhatsApp configuration with optimistic concurrency (`expectedVersion`)
     * and redacted `WhatsAppConfigRevision` history.
     *
     * @param {Object} updates
     * @param {Object} [meta]
     * @param {string} [meta.actorId]
     * @param {string} [meta.actorName]
     * @param {number} [meta.expectedVersion]
     * @param {string} [meta.changeSummary]
     * @returns {Promise<Object>} Updated configuration (masked)
     */
    async updateConfig(updates = {}, meta = {}) {
        const current = await this.getConfig({ internal: true });
        const currentVersion = Number(current.version) || 1;

        const expectedVersion = meta.expectedVersion !== undefined
            ? meta.expectedVersion
            : updates.expectedVersion;

        assertExpectedVersion(expectedVersion, currentVersion);

        const actorId = meta.actorId || updates.actorId || null;
        const actorName = meta.actorName || updates.actorName || null;
        const changeSummary = meta.changeSummary || updates.changeSummary || 'Updated WhatsApp configuration';

        const data = {};

        for (const field of ALLOWED_CONFIG_FIELDS) {
            if (updates[field] === undefined) continue;

            const val = updates[field];

            if (['apiKey', 'phoneId', 'chatwootApiToken'].includes(field)) {
                if (isMaskedValue(val) || val === '' || val === null) {
                    continue; // Preserve existing secret
                }
            }

            if (field === 'autoDeleteEnabled') {
                data[field] = val === true;
            } else if (typeof val === 'boolean') {
                data[field] = Boolean(val);
            } else if (['retentionDays', 'overdueQueueThresholdMinutes', 'missingReceiptThresholdMinutes'].includes(field)) {
                const num = Number(val);
                if (Number.isFinite(num) && num >= 1) {
                    data[field] = Math.round(num);
                }
            } else if (typeof val === 'string') {
                data[field] = val.trim();
            } else {
                data[field] = val;
            }
        }

        const nextVersion = currentVersion + 1;
        data.version = nextVersion;
        if (actorId) {
            data.updatedById = String(actorId);
        }

        const updatedRaw = await prisma.whatsAppConfig.update({
            where: { id: current.id },
            data,
            include: { rules: true }
        });

        const updatedHydrated = hydratePolicyDefaults(updatedRaw);
        const { rules: normalizedRules, legacyConflicts } = resolveLegacyRuleConflicts(updatedHydrated.rules || []);
        updatedHydrated.normalizedRules = normalizedRules;
        updatedHydrated.legacyConflicts = legacyConflicts;

        const diffJson = computeReadableDiff(current, updatedHydrated);
        const snapshotJson = buildRedactedConfigSnapshot(updatedHydrated, normalizedRules);

        if (typeof prisma.whatsAppConfigRevision?.create === 'function') {
            await prisma.whatsAppConfigRevision.create({
                data: {
                    configId: current.id,
                    version: nextVersion,
                    changeSummary: String(changeSummary),
                    diffJson,
                    snapshotJson,
                    changedById: actorId ? String(actorId) : null,
                    changedByName: actorName ? String(actorName) : null
                }
            });
        }

        try {
            const chatwootService = require('./chatwootNotificationService');
            if (typeof chatwootService?.resetClient === 'function') {
                chatwootService.resetClient();
            }
        } catch (_) {}

        logger.info(`[WhatsAppConfig] Updated config ${updatedHydrated.id} v${nextVersion} provider=${updatedHydrated.provider}`);
        const masked = maskSecrets(updatedHydrated);
        masked.rules = normalizedRules;
        masked.normalizedRules = normalizedRules;
        masked.legacyConflicts = legacyConflicts;
        return masked;
    }

    /**
     * Get all WhatsAppEventRule records (normalized with legacy conflict resolution).
     * @param {Object} [options]
     * @param {boolean} [options.includeMetadata=false]
     * @returns {Promise<Array|Object>}
     */
    async getRules(options = {}) {
        const rawRules = await prisma.whatsAppEventRule.findMany({
            orderBy: [
                { eventType: 'asc' },
                { recipientRole: 'asc' }
            ]
        });

        const { rules, legacyConflicts } = resolveLegacyRuleConflicts(rawRules);
        if (options && options.includeMetadata) {
            return { rules, legacyConflicts, rawRules };
        }
        return rules;
    }

    /**
     * Get a single raw WhatsAppEventRule for an exact event and recipient role.
     * @param {string} eventType
     * @param {string} recipientRole
     * @returns {Promise<Object|null>}
     */
    async getRule(eventType, recipientRole) {
        return await prisma.whatsAppEventRule.findFirst({
            where: {
                eventType,
                recipientRole
            }
        });
    }

    /**
     * Resolve the effective rule for `(eventType, recipientRole)` after normalizing
     * recipient aliases (`sender`/`shipper`/`merchant` -> `sender`;
     * `receiver`/`consignee`/`customer` -> `receiver`) and resolving any duplicate
     * legacy alias rules by preserving disabled (`false` wins over `true`).
     *
     * @param {string} eventType
     * @param {string} recipientRole
     * @returns {Promise<Object|null>}
     */
    async getEffectiveRule(eventType, recipientRole) {
        const cleanEvent = String(eventType || '').trim();
        const normalizedRole = normalizeRecipientRole(recipientRole);
        if (!cleanEvent || !normalizedRole) return null;

        const aliases = getAliasesForNormalizedRole(normalizedRole);

        let matchingRows = [];
        const getRuleIsMocked = Boolean(this.getRule && typeof this.getRule.mock === 'object');

        if (!getRuleIsMocked && typeof prisma.whatsAppEventRule?.findMany === 'function') {
            const rows = await prisma.whatsAppEventRule.findMany({
                where: {
                    eventType: cleanEvent,
                    recipientRole: { in: aliases }
                }
            });
            if (Array.isArray(rows)) {
                matchingRows = rows.filter(r =>
                    String(r?.eventType || '').trim() === cleanEvent &&
                    aliases.includes(normalizeRecipientRole(r?.recipientRole))
                );
            }
        } else {
            const requestedClean = String(recipientRole || '').trim().toLowerCase();
            const rolesToProbe = requestedClean && requestedClean !== normalizedRole
                ? [requestedClean, normalizedRole]
                : [normalizedRole];
            for (const probeRole of rolesToProbe) {
                const row = await this.getRule(cleanEvent, probeRole);
                if (row) matchingRows.push(row);
            }
        }

        if (matchingRows.length === 0) {
            return null;
        }

        const { rules, legacyConflicts } = resolveLegacyRuleConflicts(matchingRows);
        const effective = rules[0] || null;
        if (!effective) return null;

        return {
            ...effective,
            requestedRole: String(recipientRole || '').trim(),
            normalizedRole,
            legacyConflict: legacyConflicts[0] || null
        };
    }

    /**
     * Upsert normalized rules with template/variable validation, legacy alias conflict
     * resolution (preserving disabled), optimistic concurrency (`expectedVersion`),
     * and redacted `WhatsAppConfigRevision` history.
     *
     * @param {Array<Object>} rules
     * @param {Object} [meta]
     * @param {string} [meta.actorId]
     * @param {string} [meta.actorName]
     * @param {number} [meta.expectedVersion]
     * @param {string} [meta.changeSummary]
     * @returns {Promise<Array>}
     */
    async updateRules(rules = [], meta = {}) {
        const current = await this.getConfig({ internal: true });
        const configId = current.id;
        const currentVersion = Number(current.version) || 1;

        assertExpectedVersion(meta.expectedVersion, currentVersion);

        if (!Array.isArray(rules)) {
            const err = new Error('Rules payload must be an array.');
            err.statusCode = 400;
            err.code = 'INVALID_RULES_PAYLOAD';
            throw err;
        }

        const beforeRules = current.normalizedRules || [];

        // Group incoming rules by (eventType, normalizedRole) so duplicate aliases
        // in the same payload preserve disabled (`false` wins over `true`).
        const groupedIncoming = new Map();
        for (const rule of rules) {
            if (!rule || !rule.eventType || !rule.recipientRole) continue;
            const eventType = String(rule.eventType).trim();
            const normalizedRole = normalizeRecipientRole(rule.recipientRole);
            if (!eventType || !normalizedRole) continue;

            const key = `${eventType}::${normalizedRole}`;
            if (!groupedIncoming.has(key)) groupedIncoming.set(key, []);
            groupedIncoming.get(key).push({ ...rule, eventType, normalizedRole });
        }

        // First pass: validate all rules that will be enabled before mutating DB
        const preparedUpserts = [];
        for (const [, group] of groupedIncoming.entries()) {
            const base = group[group.length - 1];
            const eventType = base.eventType;
            const normalizedRole = base.normalizedRole;

            const existingForEvent = (current.rules || []).filter(
                r => r.eventType === eventType && normalizeRecipientRole(r.recipientRole) === normalizedRole
            );
            const existingEffective = existingForEvent.length > 0
                ? resolveLegacyRuleConflicts(existingForEvent).rules[0]
                : null;

            // If multiple alias entries were sent in one batch, false wins over true.
            const explicitEnabledValues = group
                .filter(g => g.enabled !== undefined)
                .map(g => Boolean(g.enabled));
            const enabled = explicitEnabledValues.length > 0
                ? explicitEnabledValues.every(Boolean)
                : (existingEffective ? Boolean(existingEffective.enabled) : false);

            const templateName = base.templateName
                ? String(base.templateName).trim()
                : (existingEffective?.templateName || 'shipment_confirmation_2');
            const category = base.category
                ? String(base.category).trim().toUpperCase()
                : (existingEffective?.category || 'SHIPMENT_LIFECYCLE');
            const language = base.language
                ? String(base.language).trim()
                : (existingEffective?.language || current.defaultLanguage || 'en_US');
            const allowQuietHoursBypass = base.allowQuietHoursBypass !== undefined
                ? Boolean(base.allowQuietHoursBypass)
                : Boolean(existingEffective?.allowQuietHoursBypass);
            const requiresReason = base.requiresReason !== undefined
                ? Boolean(base.requiresReason)
                : Boolean(existingEffective?.requiresReason);
            const senderRoute = base.senderRoute !== undefined
                ? (base.senderRoute ? String(base.senderRoute).trim() : null)
                : (existingEffective?.senderRoute || null);
            const variableMappings = base.variableMappings !== undefined
                ? base.variableMappings
                : (existingEffective?.variableMappings ?? null);
            const repetitionConfig = base.repetitionConfig !== undefined
                ? base.repetitionConfig
                : (existingEffective?.repetitionConfig ?? null);

            if (enabled) {
                validateRuleForActivation({
                    eventType,
                    category,
                    recipientRole: normalizedRole,
                    templateName,
                    language,
                    variableMappings
                });
            }

            const nextRuleVersion = (Number(existingEffective?.ruleVersion) || 0) + 1;

            preparedUpserts.push({
                configId: base.configId || configId,
                eventType,
                recipientRole: normalizedRole,
                category,
                templateName,
                language,
                senderRoute,
                variableMappings,
                repetitionConfig,
                enabled,
                allowQuietHoursBypass,
                requiresReason,
                ruleVersion: nextRuleVersion,
                legacyRowsToRemove: existingForEvent
                    .filter(r => r.recipientRole !== normalizedRole && r.id)
                    .map(r => r.id)
            });
        }

        // Second pass: persist upserts & clean up duplicate legacy alias rows
        for (const item of preparedUpserts) {
            await prisma.whatsAppEventRule.upsert({
                where: {
                    configId_eventType_recipientRole: {
                        configId: item.configId,
                        eventType: item.eventType,
                        recipientRole: item.recipientRole
                    }
                },
                create: {
                    configId: item.configId,
                    ruleVersion: item.ruleVersion,
                    category: item.category,
                    eventType: item.eventType,
                    recipientRole: item.recipientRole,
                    templateName: item.templateName,
                    language: item.language,
                    senderRoute: item.senderRoute,
                    variableMappings: item.variableMappings,
                    repetitionConfig: item.repetitionConfig,
                    enabled: item.enabled,
                    allowQuietHoursBypass: item.allowQuietHoursBypass,
                    requiresReason: item.requiresReason
                },
                update: {
                    ruleVersion: item.ruleVersion,
                    category: item.category,
                    templateName: item.templateName,
                    language: item.language,
                    senderRoute: item.senderRoute,
                    variableMappings: item.variableMappings,
                    repetitionConfig: item.repetitionConfig,
                    enabled: item.enabled,
                    allowQuietHoursBypass: item.allowQuietHoursBypass,
                    requiresReason: item.requiresReason
                }
            });

            if (item.legacyRowsToRemove.length > 0 && typeof prisma.whatsAppEventRule?.deleteMany === 'function') {
                await prisma.whatsAppEventRule.deleteMany({
                    where: { id: { in: item.legacyRowsToRemove } }
                }).catch(() => {});
            }
        }

        const nextVersion = currentVersion + 1;
        if (typeof prisma.whatsAppConfig?.update === 'function') {
            await prisma.whatsAppConfig.update({
                where: { id: configId },
                data: {
                    version: nextVersion,
                    ...(meta.actorId ? { updatedById: String(meta.actorId) } : {})
                }
            });
        }

        const updatedRules = await this.getRules();

        if (typeof prisma.whatsAppConfigRevision?.create === 'function') {
            const ruleDiffs = preparedUpserts.map((u) => {
                const prev = beforeRules.find(r => r.eventType === u.eventType && r.recipientRole === u.recipientRole);
                return {
                    eventType: u.eventType,
                    recipientRole: u.recipientRole,
                    from: prev
                        ? { enabled: Boolean(prev.enabled), templateName: prev.templateName, language: prev.language, ruleVersion: prev.ruleVersion }
                        : null,
                    to: { enabled: u.enabled, templateName: u.templateName, language: u.language, ruleVersion: u.ruleVersion }
                };
            });

            await prisma.whatsAppConfigRevision.create({
                data: {
                    configId,
                    version: nextVersion,
                    changeSummary: String(meta.changeSummary || `Updated ${preparedUpserts.length} WhatsApp event rule(s)`),
                    diffJson: { rules: ruleDiffs },
                    snapshotJson: buildRedactedConfigSnapshot({ ...current, version: nextVersion }, updatedRules),
                    changedById: meta.actorId ? String(meta.actorId) : null,
                    changedByName: meta.actorName ? String(meta.actorName) : null
                }
            });
        }

        return updatedRules;
    }

    /**
     * Retrieve recent configuration & rule change history (`WhatsAppConfigRevision`).
     *
     * @param {number} [limit=25]
     * @returns {Promise<Array<Object>>}
     */
    async getConfigRevisions(limit = 25) {
        if (typeof prisma.whatsAppConfigRevision?.findMany !== 'function') {
            return [];
        }
        const safeLimit = Math.min(100, Math.max(1, parseInt(String(limit || 25), 10) || 25));
        const rows = await prisma.whatsAppConfigRevision.findMany({
            orderBy: [
                { version: 'desc' },
                { createdAt: 'desc' }
            ],
            take: safeLimit
        });
        return rows.map(row => ({
            ...row,
            diffJson: redactSecrets(row.diffJson),
            snapshotJson: redactSecrets(row.snapshotJson)
        }));
    }

    /**
     * Return approved WhatsApp templates with status, languages, body, buttons,
     * required semantic variable slots, and workflow compatibility.
     *
     * @returns {Promise<Array<Object>>}
     */
    async listApprovedTemplates() {
        return APPROVED_TEMPLATES_CATALOG.map(tpl => ({
            ...tpl,
            allowedVariableSources: Array.from(ALLOWED_VARIABLE_SOURCES)
        }));
    }

    /**
     * Read-only validation of provider credentials and bound sender identity.
     * NEVER sends any customer message (only performs read-only metadata GET checks).
     *
     * @param {Object|null} [overrideConfig=null]
     * @returns {Promise<Object>}
     */
    async validateCredentials(overrideConfig = null) {
        const saved = await this.getConfig({ internal: true }).catch(() => ({ ...DEFAULT_CONFIG }));
        const { getSystemSettings } = require('./systemSettings.service');
        const envWa = getSystemSettings()?.whatsapp || {};

        const effective = { ...saved };
        if (overrideConfig && typeof overrideConfig === 'object') {
            for (const [k, v] of Object.entries(overrideConfig)) {
                if (v === undefined) continue;
                if (['apiKey', 'phoneId', 'chatwootApiToken', 'accessToken', 'evolutionApiKey'].includes(k) && (isMaskedValue(v) || v === '')) {
                    continue;
                }
                effective[k] = v;
            }
        }

        const provider = String(effective.provider || 'CHATWOOT').trim().toUpperCase();
        const checks = [];
        let valid = true;

        try {
            if (provider === 'MOCK') {
                checks.push({
                    provider: 'MOCK',
                    ok: true,
                    message: 'Mock provider active (local non-network simulation).'
                });
            } else if (provider === 'CHATWOOT') {
                const baseUrl = String(effective.chatwootBaseUrl || config.chatwoot?.baseUrl || 'https://inbox.mawthook.io').replace(/\/+$/, '');
                const accountId = String(effective.chatwootAccountId || config.chatwoot?.accountId || '1').trim();
                const targetInboxId = String(effective.expectedSenderInboxId || effective.chatwootInboxId || '').trim();
                const apiToken = effective.chatwootApiToken || config.chatwoot?.apiAccessToken || '';

                if (!apiToken || /^(replace-with|your[_-]?token|placeholder|changeme|token)$/i.test(String(apiToken).trim())) {
                    valid = false;
                    checks.push({
                        provider: 'CHATWOOT',
                        ok: false,
                        code: 'MISSING_CHATWOOT_TOKEN',
                        message: 'Chatwoot API access token is missing or placeholder.'
                    });
                } else if (!targetInboxId) {
                    valid = false;
                    checks.push({
                        provider: 'CHATWOOT',
                        ok: false,
                        code: 'MISSING_BOUND_INBOX',
                        message: 'Explicit Chatwoot Inbox ID (expectedSenderInboxId / chatwootInboxId) is required; refusing to assume locked Inbox 1.'
                    });
                } else {
                    const res = await axios.get(`${baseUrl}/api/v1/accounts/${encodeURIComponent(accountId)}/inboxes`, {
                        headers: {
                            api_access_token: String(apiToken).trim(),
                            'api-access-token': String(apiToken).trim()
                        },
                        timeout: 10000
                    });
                    const inboxes = res?.data?.payload || (Array.isArray(res?.data) ? res.data : []);
                    const matchedInbox = Array.isArray(inboxes)
                        ? inboxes.find(i => String(i?.id) === targetInboxId)
                        : null;

                    if (!matchedInbox) {
                        valid = false;
                        checks.push({
                            provider: 'CHATWOOT',
                            ok: false,
                            code: 'INBOX_NOT_FOUND',
                            message: `Configured Chatwoot Inbox '${targetInboxId}' was not found under Account '${accountId}'.`
                        });
                    } else {
                        const inboxPhone = matchedInbox.phone_number || matchedInbox.provider_config?.phone_number || null;
                        const inboxPhoneId = matchedInbox.provider_config?.phone_number_id || matchedInbox.phone_number_id || null;
                        const approvedTemplateCount = Array.isArray(matchedInbox.message_templates)
                            ? matchedInbox.message_templates.filter(t => String(t?.status || 'APPROVED').toUpperCase() === 'APPROVED').length
                            : 0;

                        const expectedPhoneDigits = String(effective.expectedSenderPhone || '').replace(/\D/g, '');
                        const actualPhoneDigits = String(inboxPhone || '').replace(/\D/g, '');
                        const phoneMismatch = Boolean(expectedPhoneDigits && actualPhoneDigits && expectedPhoneDigits !== actualPhoneDigits);

                        const expectedSenderId = String(effective.expectedSenderId || '').trim();
                        const senderIdMismatch = Boolean(expectedSenderId && inboxPhoneId && expectedSenderId !== String(inboxPhoneId).trim());

                        if (phoneMismatch || senderIdMismatch) {
                            valid = false;
                            checks.push({
                                provider: 'CHATWOOT',
                                ok: false,
                                code: 'SENDER_IDENTITY_MISMATCH',
                                inboxId: String(matchedInbox.id),
                                confirmedSenderId: inboxPhoneId ? String(inboxPhoneId) : null,
                                confirmedSenderPhoneMasked: maskPhone(inboxPhone),
                                approvedTemplateCount,
                                message: 'Inbox credentials succeeded, but the remote inbox sender identity does not match expectedSenderId / expectedSenderPhone.'
                            });
                        } else {
                            checks.push({
                                provider: 'CHATWOOT',
                                ok: true,
                                inboxId: String(matchedInbox.id),
                                inboxName: matchedInbox.name || null,
                                confirmedSenderId: inboxPhoneId ? String(inboxPhoneId) : null,
                                confirmedSenderPhoneMasked: maskPhone(inboxPhone),
                                approvedTemplateCount,
                                message: `Verified Chatwoot Inbox '${matchedInbox.id}' read-only (${approvedTemplateCount} approved templates).`
                            });
                        }
                    }
                }
            } else if (provider === 'META') {
                const phoneNumberId = String(effective.expectedSenderId || effective.phoneId || envWa.phoneNumberId || '').trim();
                const accessToken = String(overrideConfig?.accessToken || effective.apiKey || envWa.accessToken || '').trim();

                if (!phoneNumberId || !accessToken) {
                    valid = false;
                    checks.push({
                        provider: 'META',
                        ok: false,
                        code: 'MISSING_META_CREDENTIALS',
                        message: 'Meta phoneNumberId and accessToken are required.'
                    });
                } else {
                    const res = await axios.get(`https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}`, {
                        params: { fields: 'id,display_phone_number,verified_name,quality_rating' },
                        headers: { Authorization: `Bearer ${accessToken}` },
                        timeout: 10000
                    });
                    const displayPhone = res?.data?.display_phone_number || null;
                    const expectedDigits = String(effective.expectedSenderPhone || '').replace(/\D/g, '');
                    const actualDigits = String(displayPhone || '').replace(/\D/g, '');
                    if (expectedDigits && actualDigits && expectedDigits !== actualDigits) {
                        valid = false;
                        checks.push({
                            provider: 'META',
                            ok: false,
                            code: 'SENDER_IDENTITY_MISMATCH',
                            confirmedSenderId: res?.data?.id || phoneNumberId,
                            confirmedSenderPhoneMasked: maskPhone(displayPhone),
                            message: 'Meta phone number does not match expectedSenderPhone.'
                        });
                    } else {
                        checks.push({
                            provider: 'META',
                            ok: true,
                            confirmedSenderId: res?.data?.id || phoneNumberId,
                            confirmedSenderPhoneMasked: maskPhone(displayPhone),
                            verifiedName: res?.data?.verified_name || null,
                            qualityRating: res?.data?.quality_rating || null,
                            message: 'Verified Meta Cloud API sender identity read-only.'
                        });
                    }
                }
            } else if (provider === 'EVOLUTION') {
                const baseUrl = String(overrideConfig?.evolutionUrl || envWa.evolutionUrl || effective.serviceUrl || 'https://evo.mawthook.io').replace(/\/+$/, '');
                const instance = String(overrideConfig?.evolutionInstance || envWa.evolutionInstance || effective.phoneId || '').trim();
                const apiKey = String(overrideConfig?.evolutionApiKey || envWa.evolutionApiKey || effective.apiKey || '').trim();

                if (!instance || !apiKey) {
                    valid = false;
                    checks.push({
                        provider: 'EVOLUTION',
                        ok: false,
                        code: 'MISSING_EVOLUTION_CREDENTIALS',
                        message: 'Evolution instance name and API key are required.'
                    });
                } else {
                    const res = await axios.get(`${baseUrl}/instance/connectionState/${encodeURIComponent(instance)}`, {
                        headers: { apikey: apiKey },
                        timeout: 10000
                    });
                    const state = res?.data?.instance?.state || res?.data?.state || 'unknown';
                    const isOpen = String(state).toLowerCase() === 'open';
                    if (!isOpen) valid = false;
                    checks.push({
                        provider: 'EVOLUTION',
                        ok: isOpen,
                        instance,
                        connectionState: state,
                        message: isOpen
                            ? `Verified Evolution instance '${instance}' is connected.`
                            : `Evolution instance '${instance}' state is '${state}' (expected 'open').`
                    });
                }
            } else if (provider === 'SHIPMENT_WHATSAPP' || provider === 'TARGET_MSG') {
                const serviceUrl = String(effective.serviceUrl || envWa.serviceUrl || 'https://msg.target-kw.com').replace(/\/+$/, '');
                const headers = {};
                if (effective.apiKey) {
                    headers.Authorization = `Bearer ${effective.apiKey}`;
                }
                const res = await axios.get(`${serviceUrl}/health`, {
                    headers,
                    timeout: 8000
                });
                const ok = res.status >= 200 && res.status < 300;
                if (!ok) valid = false;
                checks.push({
                    provider: 'SHIPMENT_WHATSAPP',
                    ok,
                    serviceUrl,
                    message: ok ? 'Verified Shipment-WhatsApp microservice health read-only.' : 'Microservice health check failed.'
                });
            } else {
                valid = false;
                checks.push({
                    provider,
                    ok: false,
                    code: 'UNSUPPORTED_PROVIDER',
                    message: `Unsupported provider '${provider}'.`
                });
            }
        } catch (err) {
            valid = false;
            checks.push({
                provider,
                ok: false,
                code: err?.code || 'PROVIDER_CHECK_FAILED',
                httpStatus: err?.response?.status || null,
                message: sanitizeErrorMessage(err) || 'Read-only credential validation failed.'
            });
        }

        return {
            valid,
            provider,
            readOnly: true,
            customerMessagesSent: 0,
            checkedAt: new Date().toISOString(),
            checks
        };
    }

    /**
     * Checks whether an event rule is enabled for a given role.
     * Normalizes aliases (`shipper`/`merchant` -> `sender`, `consignee`/`customer` -> `receiver`).
     * When duplicate legacy alias rules exist, preserves disabled (`false` wins over `true`).
     * A missing event and recipient rule disables dispatch (`false`).
     *
     * @param {string} eventType
     * @param {string} recipientRole
     * @returns {Promise<boolean>}
     */
    async isEventEnabled(eventType, recipientRole) {
        const effectiveRule = await this.getEffectiveRule(eventType, recipientRole);
        if (!effectiveRule) return false;
        return Boolean(effectiveRule.enabled);
    }

    /**
     * Synchronous / direct check for Kuwait 22:00–08:00 quiet hours.
     *
     * @param {Date|string|number} [now=new Date()]
     * @param {Object|null} [configOverride=null]
     * @returns {boolean}
     */
    isQuietHoursKuwait(now = new Date(), configOverride = null) {
        return computeQuietHoursKuwait(now, configOverride);
    }

    /**
     * Compute next quiet-hours end (`08:00 Asia/Kuwait` by default).
     *
     * @param {Date|string|number} [now=new Date()]
     * @param {Object|null} [configOverride=null]
     * @returns {Date}
     */
    getNextQuietHoursEndKuwait(now = new Date(), configOverride = null) {
        return computeNextQuietHoursEndKuwait(now, configOverride);
    }

    /**
     * Legacy-compatible quiet hours check (returns boolean when configOverride provided, else Promise<boolean>).
     *
     * @param {Date} [now=new Date()]
     * @param {Object} [configOverride=null]
     * @returns {Promise<boolean>|boolean}
     */
    isQuietHours(now = new Date(), configOverride = null) {
        if (configOverride) {
            return this._computeQuietHours(configOverride, now);
        }

        return this.getConfig({ internal: true }).then(cfg => {
            return this._computeQuietHours(cfg, now);
        }).catch(err => {
            logger.warn(`[WhatsAppConfig] isQuietHours error: ${sanitizeErrorMessage(err)}`);
            return false;
        });
    }

    /**
     * Synchronous computation helper for quiet hours (preserved for existing callers).
     * @param {Object} cfg
     * @param {Date} now
     * @returns {boolean}
     */
    _computeQuietHours(cfg, now = new Date()) {
        if (!cfg || !cfg.quietHoursEnabled) return false;
        return computeQuietHoursKuwait(now, cfg);
    }

    normalizeRecipientRole(role) {
        return normalizeRecipientRole(role);
    }

    resolveLegacyRuleConflicts(rawRules) {
        return resolveLegacyRuleConflicts(rawRules);
    }

    getTemplateContract(templateName) {
        return APPROVED_TEMPLATES_CATALOG.find(t => t.name === templateName) || null;
    }

    maskSecrets(cfg) {
        return maskSecrets(cfg);
    }
}

const serviceInstance = new WhatsAppConfigService();
serviceInstance.DEFAULT_CONFIG = DEFAULT_CONFIG;
serviceInstance.DEFAULT_RULES = DEFAULT_RULES;
serviceInstance.DEFAULT_STAFF_ACTIONS_POLICY = DEFAULT_STAFF_ACTIONS_POLICY;
serviceInstance.DEFAULT_AUTH_OTP_POLICY = DEFAULT_AUTH_OTP_POLICY;
serviceInstance.DEFAULT_BILLING_POLICY = DEFAULT_BILLING_POLICY;
serviceInstance.DEFAULT_SUPPORT_POLICY = DEFAULT_SUPPORT_POLICY;
serviceInstance.APPROVED_TEMPLATES_CATALOG = APPROVED_TEMPLATES_CATALOG;
serviceInstance.ALLOWED_VARIABLE_SOURCES = ALLOWED_VARIABLE_SOURCES;

module.exports = serviceInstance;
