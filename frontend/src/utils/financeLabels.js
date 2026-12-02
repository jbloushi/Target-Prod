/**
 * Human-friendly, bilingual (EN/AR) labels for pricing modes, cost lifecycle
 * statuses, rate card statuses, and carrier names across V2 UI screens.
 * Prevents raw database enums or internal system codes from appearing in the UI.
 */

const PRICING_BASIS_LABELS = {
    SELLING_PRICE: { en: 'Fixed Client Tariff', ar: 'تعريفة بيع ثابتة' },
    RATE_CARD_COST: { en: 'Master Cost + Markup', ar: 'تكلفة التعريفة + هامش' },
    BASE_COST: { en: 'Master Cost + Markup', ar: 'تكلفة التعريفة + هامش' },
    CARRIER_RATE: { en: 'Live Carrier Quote + Markup', ar: 'سعر الناقل المباشر + هامش' },
    FIXED_FEE: { en: 'Flat Per-Shipment Rate', ar: 'سعر مقطوع للشحنة' },
    PHENIX_ERP: { en: 'Phenix Accounting Sync', ar: 'مستورد من فينيكس' },
    ERP: { en: 'Phenix Accounting Sync', ar: 'مستورد من فينيكس' },
    MANUAL: { en: 'Manual Rate', ar: 'تسعير يدوي' },
    LEGACY: { en: 'Standard Rate', ar: 'تسعير قياسي' },
};

const COST_STATUS_LABELS = {
    UNESTIMATED: { en: 'Awaiting Carrier Cost', ar: 'بانتظار تكلفة الناقل' },
    ESTIMATED_TARIFF: { en: 'Estimated (Carrier Tariff)', ar: 'تكلفة تقديرية (جدول الناقل)' },
    QUOTED: { en: 'Carrier API Quote', ar: 'تسعيرة الناقل الفورية' },
    ACCRUED_ERP: { en: 'Recorded via Phenix', ar: 'مسجلة عبر فينيكس' },
    RECONCILED: { en: 'Verified Carrier Bill', ar: 'مطابقة لفاتورة الناقل' },
};

const RATE_CARD_STATUS_LABELS = {
    PUBLISHED: { en: 'Active', ar: 'نشطة' },
    DRAFT: { en: 'Draft', ar: 'مسودة' },
    ARCHIVED: { en: 'Archived', ar: 'مؤرشفة' },
};

const CARRIER_DISPLAY_NAMES = {
    DGR: { en: 'DHL Express (DGR)', ar: 'دي إتش إل إكسبريس (DGR)' },
    DGR2: { en: 'DHL Express', ar: 'دي إتش إل إكسبريس' },
    DHL: { en: 'DHL Express', ar: 'دي إتش إل إكسبريس' },
    ARAMEX: { en: 'Aramex', ar: 'أرامكس' },
    ARM: { en: 'Aramex', ar: 'أرامكس' },
    SMSA: { en: 'SMSA Express', ar: 'سمسا إكسبريس' },
    SMSAEXPRESS: { en: 'SMSA Express', ar: 'سمسا إكسبريس' },
    OTE: { en: 'OTE Express (UAE)', ar: 'أو تي إي (الإمارات)' },
    OTE_KW: { en: 'OTE Express (Kuwait)', ar: 'أو تي إي (الكويت)' },
    LOGESTECHS: { en: 'OTE Express', ar: 'أو تي إي إكسبريس' },
    FEDEX: { en: 'FedEx Express', ar: 'فيديكس إكسبريس' },
    FDX: { en: 'FedEx Express', ar: 'فيديكس إكسبريس' },
    INTERNAL: { en: 'Target Local Fleet', ar: 'أسطول تارجت المحلي' },
    MAN: { en: 'Target Local Fleet', ar: 'أسطول تارجت المحلي' },
};

export function getPricingBasisLabel(code, isRTL = false) {
    const key = String(code || '').trim().toUpperCase();
    const entry = PRICING_BASIS_LABELS[key];
    if (entry) return isRTL ? entry.ar : entry.en;
    return isRTL ? 'تسعير قياسي' : 'Standard Rate';
}

export function getCostStatusLabel(status, isRTL = false) {
    const key = String(status || 'UNESTIMATED').trim().toUpperCase();
    const entry = COST_STATUS_LABELS[key] || COST_STATUS_LABELS.UNESTIMATED;
    return isRTL ? entry.ar : entry.en;
}

export function getRateCardStatusLabel(status, isRTL = false) {
    const key = String(status || 'DRAFT').trim().toUpperCase();
    const entry = RATE_CARD_STATUS_LABELS[key];
    if (entry) return isRTL ? entry.ar : entry.en;
    return isRTL ? 'مسودة' : 'Draft';
}

export function getCarrierDisplayName(code, isRTL = false) {
    const key = String(code || '').trim().toUpperCase();
    const entry = CARRIER_DISPLAY_NAMES[key];
    if (entry) return isRTL ? entry.ar : entry.en;
    return code || '—';
}

const INVOICE_STATUS_LABELS = {
    DRAFT: { en: 'Draft', ar: 'مسودة' },
    ISSUED: { en: 'Issued', ar: 'صادرة' },
    SENT: { en: 'Issued', ar: 'صادرة' },
    PARTIALLY_PAID: { en: 'Partially Paid', ar: 'مدفوعة جزئياً' },
    PAID: { en: 'Paid', ar: 'مدفوعة بالكامل' },
    VOID: { en: 'Voided', ar: 'ملغاة' },
    OVERDUE: { en: 'Overdue', ar: 'متأخرة السداد' },
};

const HANDOVER_BATCH_STATUS_LABELS = {
    PENDING_CASHIER: { en: 'Awaiting Cashier Count', ar: 'بانتظار جرد أمين الصندوق' },
    VERIFIED: { en: 'Counted & Verified', ar: 'تم الجرد والتأكيد' },
    VERIFIED_WITH_VARIANCE: { en: 'Verified with Variance', ar: 'تم الجرد مع فرق نقدي' },
    CANCELLED: { en: 'Cancelled', ar: 'ملغى' },
};

const HANDOVER_RESOLUTION_LABELS = {
    EXACT: { en: 'Exact Cash Match', ar: 'مطابقة نقدية تامة' },
    PARTIAL_FLOAT_RETAINED: { en: 'Partial Drop (Remaining Kept by Driver)', ar: 'توريد جزئي (المتبقي عهدة مع السائق)' },
    DRIVER_RECEIVABLE_1160: { en: 'Record Shortage on Driver Account', ar: 'تسجيل عجز على ذمة السائق' },
    EXPENSE_WRITEOFF_6050: { en: 'Approved Cash Shortage Write-off', ar: 'إعفاء وشطب العجز بموافقة الإدارة' },
};

const VAULT_SOURCE_LABELS = {
    DELIVERY_COD_CASH: { en: 'Cash Collected on Delivery', ar: 'تحصيل نقدي عند التسليم' },
    PICKUP_FREIGHT_CASH: { en: 'Cash Collected at Pickup', ar: 'تحصيل شحن نقدي عند الاستلام' },
    HANDOVER_VERIFIED: { en: 'Handed Over to Hub Safe', ar: 'توريد إلى خزينة المركز' },
    SHORTAGE_TRANSFERRED: { en: 'Cash Shortage Recorded', ar: 'تسجيل عجز نقدي على السائق' },
    SHORTAGE_REPAID: { en: 'Shortage Repayment Received', ar: 'سداد عجز نقدي من السائق' },
    OVERAGE_ADJUSTMENT: { en: 'Cash Overage Adjustment', ar: 'تسوية فائض نقدي' },
    VOID_REVERSAL: { en: 'Reversed Entry', ar: 'قيد عكسي ملغى' },
};

const PAYMENT_METHOD_LABELS = {
    CASH: { en: 'Cash', ar: 'نقدي' },
    BANK_TRANSFER: { en: 'Bank Transfer', ar: 'تحويل بنكي' },
    KNET: { en: 'KNET', ar: 'كي نت' },
    WAMD: { en: 'WAMD', ar: 'ومض' },
    CHEQUE: { en: 'Cheque', ar: 'شيك' },
    COD_OFFSET: { en: 'COD Settlement Offset', ar: 'مقاصة تحصيل الدفع عند الاستلام' },
    UNAPPLIED_CREDIT: { en: 'Account Credit Balance', ar: 'رصيد دائن متاح' },
};

export function getInvoiceStatusLabel(status, isRTL = false) {
    const key = String(status || 'DRAFT').trim().toUpperCase();
    const entry = INVOICE_STATUS_LABELS[key];
    if (entry) return isRTL ? entry.ar : entry.en;
    return isRTL ? 'صادرة' : 'Issued';
}

export function getHandoverBatchStatusLabel(status, isRTL = false) {
    const key = String(status || 'PENDING_CASHIER').trim().toUpperCase();
    const entry = HANDOVER_BATCH_STATUS_LABELS[key];
    if (entry) return isRTL ? entry.ar : entry.en;
    return isRTL ? 'بانتظار الجرد' : 'Awaiting Count';
}

export function getHandoverResolutionLabel(type, isRTL = false) {
    const key = String(type || 'EXACT').trim().toUpperCase();
    const entry = HANDOVER_RESOLUTION_LABELS[key];
    if (entry) return isRTL ? entry.ar : entry.en;
    return isRTL ? 'مطابقة تامة' : 'Exact Match';
}

export function getVaultSourceLabel(sourceType, isRTL = false) {
    const key = String(sourceType || '').trim().toUpperCase();
    const entry = VAULT_SOURCE_LABELS[key];
    if (entry) return isRTL ? entry.ar : entry.en;
    return isRTL ? 'حركة عهدة نقدية' : 'Vault Transaction';
}

export function getPaymentMethodLabel(method, isRTL = false) {
    const key = String(method || 'BANK_TRANSFER').trim().toUpperCase();
    const entry = PAYMENT_METHOD_LABELS[key];
    if (entry) return isRTL ? entry.ar : entry.en;
    return isRTL ? 'دفعة مالية' : 'Payment';
}
