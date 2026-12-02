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
