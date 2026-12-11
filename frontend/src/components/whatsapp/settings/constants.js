export const EVENT_METRIC_CONFIG = {
  shipment_created: { labelEn: 'Shipment Created', labelAr: 'إنشاء الشحنة', icon: 'inventory_2', color: 'badge-primary' },
  pickup_scheduled: { labelEn: 'Pickup Scheduled', labelAr: 'جدولة الاستلام', icon: 'event', color: 'badge-info' },
  received_at_hub: { labelEn: 'Received at Hub', labelAr: 'وصلت للمركز', icon: 'warehouse', color: 'badge-info' },
  verified_and_dispatched: { labelEn: 'Verified & Dispatched', labelAr: 'تم التحقق والإرسال', icon: 'flight_takeoff', color: 'badge-info' },
  out_for_delivery: { labelEn: 'Out for Delivery', labelAr: 'خرج للتوصيل', icon: 'local_shipping', color: 'badge-info' },
  delivery_attempt: { labelEn: 'Delivery Attempt', labelAr: 'محاولة توصيل', icon: 'pending_actions', color: 'badge-warning' },
  delivered: { labelEn: 'Delivered (ePOD)', labelAr: 'تم التوصيل', icon: 'check_circle', color: 'badge-success' },
  on_hold_customs_issue: { labelEn: 'Customs & Border Hold', labelAr: 'احتجاز جمركي', icon: 'gavel', color: 'badge-error' },
  documents_needed: { labelEn: 'Documents Needed', labelAr: 'مستندات مطلوبة', icon: 'description', color: 'badge-warning' },
  payment_link_ready: { labelEn: 'Payment Link Ready', labelAr: 'رابط الدفع جاهز', icon: 'payments', color: 'badge-warning' },
  payment_confirmed: { labelEn: 'Payment Confirmed', labelAr: 'تأكيد الدفع', icon: 'paid', color: 'badge-success' },
  rto_in_transit: { labelEn: 'Return in Transit', labelAr: 'مرتجع قيد النقل', icon: 'assignment_return', color: 'badge-warning' },
  returned: { labelEn: 'Returned', labelAr: 'تم الإرجاع', icon: 'keyboard_return', color: 'badge-neutral' },
  manual_payment_request: { labelEn: 'Payment Link Request', labelAr: 'طلب رابط دفع', icon: 'payments', color: 'badge-warning' },
  location_request: { labelEn: 'Location Request', labelAr: 'طلب الموقع', icon: 'location_on', color: 'badge-info' },
  return_portal: { labelEn: 'Return Portal Link', labelAr: 'رابط بوابة الإرجاع', icon: 'assignment_return', color: 'badge-neutral' },
  confirmed_resend: { labelEn: 'Confirmed Resend', labelAr: 'إعادة إرسال مؤكدة', icon: 'forward_to_inbox', color: 'badge-primary' }
};

export const PROVIDERS = [
  { id: 'CHATWOOT', labelEn: 'Chatwoot Inbox', labelAr: 'صندوق الوارد (Chatwoot)' },
  { id: 'META', labelEn: 'Meta Cloud API', labelAr: 'واجهة ميتا الرسمية (META)' },
  { id: 'EVOLUTION', labelEn: 'Evolution API', labelAr: 'Evolution API' },
  { id: 'SHIPMENT_WHATSAPP', labelEn: 'Target WhatsApp Gateway', labelAr: 'بوابة تارجت (SHIPMENT_WHATSAPP)' },
  { id: 'MOCK', labelEn: 'Mock Sandbox (No Send)', labelAr: 'وضع التجربة (MOCK)' }
];

export const FALLBACK_PROVIDERS = [
  { id: 'NONE', labelEn: 'None (Require Approval)', labelAr: 'بدون بديل تلقائي' },
  { id: 'CHATWOOT', labelEn: 'Chatwoot Inbox', labelAr: 'صندوق الوارد (Chatwoot)' },
  { id: 'META', labelEn: 'Meta Cloud API', labelAr: 'Meta Cloud API' },
  { id: 'EVOLUTION', labelEn: 'Evolution API', labelAr: 'Evolution API' },
  { id: 'SHIPMENT_WHATSAPP', labelEn: 'Target WhatsApp Gateway', labelAr: 'بوابة تارجت (SHIPMENT_WHATSAPP)' }
];

export const REPETITION_MODES = [
  { id: 'ONCE_PER_SHIPMENT', labelEn: 'Once per shipment', labelAr: 'مرة واحدة لكل شحنة' },
  { id: 'PER_TRANSITION', labelEn: 'Per status transition', labelAr: 'عند كل انتقال للحالة' }
];

export const SENDER_ROUTE_OPTIONS = [
  { id: '', labelEn: 'Default Provider', labelAr: 'المزود الافتراضي' },
  { id: 'CHATWOOT', labelEn: 'Chatwoot Inbox', labelAr: 'Chatwoot Inbox' },
  { id: 'META', labelEn: 'Meta Cloud API', labelAr: 'Meta Cloud API' },
  { id: 'EVOLUTION', labelEn: 'Evolution API', labelAr: 'Evolution API' },
  { id: 'SHIPMENT_WHATSAPP', labelEn: 'Target Gateway', labelAr: 'Target Gateway' }
];

export const VARIABLE_SOURCE_LABELS = {
  'shipment.trackingNumber': { en: 'Shipment Tracking Number', ar: 'رقم تتبع الشحنة' },
  'shipment.invoiceReference': { en: 'Invoice / Reference', ar: 'رقم الفاتورة / المرجع' },
  'shipment.createdDate': { en: 'Shipment Creation Date', ar: 'تاريخ إنشاء الشحنة' },
  'shipment.route': { en: 'Origin to Destination Route', ar: 'خط السير' },
  'shipment.estimatedDelivery': { en: 'Estimated Delivery Date', ar: 'موعد التوصيل المتوقع' },
  'shipment.status': { en: 'Shipment Status', ar: 'حالة الشحنة' },
  'shipment.updatedAt': { en: 'Last Updated Timestamp', ar: 'تاريخ التحديث' },
  'shipment.publicTrackingLink': { en: 'Public Tracking URL', ar: 'رابط التتبع العام' },
  'shipment.publicPaymentLink': { en: 'Public Payment URL', ar: 'رابط الدفع العام' },
  'shipment.amountDue': { en: 'Amount Due', ar: 'المبلغ المستحق' },
  'shipment.amountSettled': { en: 'Amount Settled', ar: 'المبلغ المدفوع' },
  'shipment.paymentReference': { en: 'Payment Reference', ar: 'مرجع الدفع' },
  'shipment.issueDate': { en: 'Issue Date', ar: 'تاريخ الإصدار' },
  'shipment.carrierName': { en: 'Carrier Name', ar: 'شركة الشحن' },
  'shipment.carrierAwb': { en: 'Carrier AWB', ar: 'بوليصة الناقل' },
  'shipment.destinationCity': { en: 'Destination City', ar: 'مدينة الوجهة' },
  'shipment.facilityName': { en: 'Hub Facility Name', ar: 'اسم المركز' },
  'shipment.pickupReference': { en: 'Pickup Reference', ar: 'مرجع الاستلام' },
  'shipment.pickupWindow': { en: 'Pickup Window', ar: 'فترة الاستلام' },
  'shipment.driverName': { en: 'Courier Name', ar: 'اسم المندوب' },
  'shipment.pickupAddress': { en: 'Pickup Address', ar: 'عنوان الاستلام' },
  'shipment.deliveryWindow': { en: 'Delivery Window', ar: 'فترة التوصيل' },
  'shipment.deliveredTimestamp': { en: 'Delivered Timestamp', ar: 'وقت التسليم' },
  'shipment.podRecipientName': { en: 'POD Recipient Name', ar: 'اسم المستلم الفعلي' },
  'shipment.deliveryLocation': { en: 'Delivery Location', ar: 'موقع التسليم' },
  'shipment.attemptTimestamp': { en: 'Attempt Timestamp', ar: 'وقت المحاولة' },
  'shipment.failureReason': { en: 'Failure Reason', ar: 'سبب التعذر' },
  'shipment.holdReason': { en: 'Hold Reason', ar: 'سبب الاحتجاز' },
  'shipment.actionRequired': { en: 'Action Required', ar: 'الإجراء المطلوب' },
  'shipment.documentsList': { en: 'Required Documents List', ar: 'قائمة المستندات' },
  'shipment.deadline': { en: 'Deadline', ar: 'الموعد النهائي' },
  'shipment.returnReason': { en: 'Return Reason', ar: 'سبب الإرجاع' },
  'shipment.expectedReturnArrival': { en: 'Expected Return Arrival', ar: 'موعد وصول المرتجع' },
  'shipment.handoverTimestamp': { en: 'Handover Timestamp', ar: 'وقت التسليم المرتجع' },
  'shipment.handedTo': { en: 'Handed To', ar: 'تم التسليم إلى' },
  'shipment.returnValidityWindow': { en: 'Return Link Validity', ar: 'صلاحية رابط الإرجاع' },
  'shipment.locationUrl': { en: 'Location Share URL', ar: 'رابط مشاركة الموقع' },
  'shipper.name': { en: 'Shipper Name', ar: 'اسم الشاحن' },
  'shipper.phone': { en: 'Shipper Phone', ar: 'هاتف الشاحن' },
  'receiver.name': { en: 'Consignee / Receiver Name', ar: 'اسم المستلم (المرسل إليه)' },
  'receiver.phone': { en: 'Consignee / Receiver Phone', ar: 'هاتف المستلم (المرسل إليه)' },
  'receiver.cityArea': { en: 'Consignee City / Area', ar: 'مدينة / منطقة المستلم' },
  'receiver.placeholderAllowed': { en: 'Allow Missing Receiver Placeholder', ar: 'السماح بقيمة بديلة للمستلم' },
  'recipient.name': { en: 'Delivery Recipient Name', ar: 'اسم مستلم الرسالة' },
  'recipient.phone': { en: 'Delivery Recipient Phone', ar: 'هاتف مستلم الرسالة' },
  'support.teamName': { en: 'Support Team Name', ar: 'اسم فريق الدعم' },
  'billing.contactName': { en: 'Billing Contact Name', ar: 'اسم جهة الفوترة' },
  'billing.organizationName': { en: 'Organization Name', ar: 'اسم الشركة' },
  'billing.invoiceNumber': { en: 'Invoice Number', ar: 'رقم الفاتورة' },
  'billing.period': { en: 'Statement Period', ar: 'فترة كشف الحساب' },
  'billing.amount': { en: 'Billing Amount', ar: 'قيمة الفاتورة' },
  'billing.documentUrl': { en: 'Statement / Invoice URL', ar: 'رابط المستند' },
  'auth.otpCode': { en: 'One-Time Password (OTP)', ar: 'رمز التحقق (OTP)' }
};

export function normalizeRecipientRole(role) {
  const raw = String(role || 'sender').trim().toLowerCase();
  if (raw === 'consignee' || raw === 'receiver') return 'receiver';
  if (raw === 'shipper' || raw === 'sender') return 'sender';
  return raw;
}

export function getRecipientRoleLabel(role, isRTL) {
  const normalized = normalizeRecipientRole(role);
  if (normalized === 'sender') {
    return isRTL ? 'الشاحن (sender)' : 'Shipper (sender)';
  }
  if (normalized === 'receiver') {
    return isRTL ? 'المستلم (receiver)' : 'Consignee (receiver)';
  }
  return normalized;
}

export function getEventLabel(eventType, isRTL) {
  const meta = EVENT_METRIC_CONFIG[eventType];
  if (!meta) return eventType;
  return isRTL ? meta.labelAr : meta.labelEn;
}

export function getVariableSourceLabel(source, isRTL) {
  const entry = VARIABLE_SOURCE_LABELS[source];
  if (!entry) return source;
  return isRTL ? entry.ar : entry.en;
}

export function checkTemplateCompatibility(template, rule) {
  if (!template) return { compatible: false, reason: 'Template not found in approved catalog' };
  const normalizedRole = normalizeRecipientRole(rule?.recipientRole);
  const issues = [];
  if (Array.isArray(template.compatibleEvents) && template.compatibleEvents.length > 0 && rule?.eventType) {
    if (!template.compatibleEvents.includes(rule.eventType)) {
      issues.push(`Event "${rule.eventType}" is not in template compatible events`);
    }
  }
  if (Array.isArray(template.compatibleRoles) && template.compatibleRoles.length > 0 && normalizedRole) {
    if (!template.compatibleRoles.includes(normalizedRole)) {
      issues.push(`Role "${normalizedRole}" is not in template compatible roles`);
    }
  }
  return { compatible: issues.length === 0, issues };
}

export function validateRuleVariables(rule, template) {
  if (!template) return { valid: false, missing: ['template'] };
  const mappings = rule?.variableMappings && typeof rule.variableMappings === 'object' ? rule.variableMappings : {};
  const missing = [];
  const allVars = [
    ...(Array.isArray(template.headerVariables) ? template.headerVariables : []),
    ...(Array.isArray(template.requiredVariables) ? template.requiredVariables : [])
  ];
  for (const v of allVars) {
    if (!v.required) continue;
    const mapped = mappings[v.key] || v.defaultSource;
    if (!mapped) {
      missing.push(v.key);
    }
  }
  return { valid: missing.length === 0, missing };
}
