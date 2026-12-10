const STATUS_DISPLAY = {
  SENT: { en: 'Sent', ar: 'تم الإرسال', title: 'Accepted by the messaging provider; awaiting delivery receipt' },
  SUBMITTED: { en: 'Sent', ar: 'تم الإرسال', title: 'Accepted by the messaging provider; awaiting delivery receipt' },
  SUBMIT: { en: 'Sent', ar: 'تم الإرسال', title: 'Accepted by the messaging provider; awaiting delivery receipt' },
  ACCEPTED: { en: 'Sent', ar: 'تم الإرسال', title: 'Accepted by the messaging provider; awaiting delivery receipt' },
  RECONCILED_ACCEPTED: { en: 'Sent (Reconciled)', ar: 'تم الإرسال (تمت المطابقة)', title: 'Provider acceptance confirmed after reconciliation' },
  PENDING_RECEIPT: { en: 'Pending Receipt', ar: 'بانتظار إيصال الاستلام', title: 'Accepted by the messaging provider; awaiting delivery receipt' },
  DELIVERED: { en: 'Delivered', ar: 'تم التوصيل', title: 'Delivery confirmed by the recipient handset' },
  READ: { en: 'Read', ar: 'تمت القراءة', title: 'Read receipt confirmed by the recipient handset' },
  FAILED: { en: 'Failed', ar: 'فشل', title: 'The provider reported that the message failed' },
  QUEUED: { en: 'Queued', ar: 'في الانتظار', title: 'Waiting to be dispatched' },
  PENDING: { en: 'Queued', ar: 'في الانتظار', title: 'Waiting to be dispatched' },
  DEFERRED: { en: 'Deferred', ar: 'مؤجل', title: 'Deferred by messaging policy (e.g. quiet hours)' },
  SKIPPED: { en: 'Skipped', ar: 'تم التخطي', title: 'Dispatch was intentionally skipped' },
  BLOCKED: { en: 'Blocked', ar: 'محظور', title: 'Blocked by messaging policy' },
  CANCELLED: { en: 'Cancelled', ar: 'ملغى', title: 'Dispatch was cancelled' },
  AMBIGUOUS_TIMEOUT: { en: 'Ambiguous Timeout', ar: 'مهلة غير محسومة', title: 'Provider request timed out; reconciliation pending' },
  RECONCILED_NOT_SENT: { en: 'Not Sent', ar: 'لم يُرسل', title: 'Confirmed not sent after reconciliation' },
  UNRESOLVED_REVIEW: { en: 'Needs Review', ar: 'يحتاج مراجعة', title: 'Dispatch outcome is ambiguous and requires operator review' },
  UNKNOWN: { en: 'Unknown', ar: 'غير معروف', title: 'Status is unknown' }
};

const RECEIPT_STATE_DISPLAY = {
  UNKNOWN: { en: 'Unknown', ar: 'غير معروف', title: 'No delivery receipt state recorded' },
  PENDING_RECEIPT: { en: 'Pending Receipt', ar: 'بانتظار إيصال الاستلام', title: 'Awaiting provider delivery receipt webhook' },
  ACCEPTED: { en: 'Accepted', ar: 'مقبول', title: 'Accepted by the messaging provider' },
  DELIVERED: { en: 'Delivered', ar: 'تم التوصيل', title: 'Delivery confirmed by the recipient handset' },
  READ: { en: 'Read', ar: 'تمت القراءة', title: 'Read receipt confirmed by the recipient handset' },
  FAILED: { en: 'Failed', ar: 'فشل', title: 'Delivery failed according to provider receipt' }
};

const BADGE_STYLES = {
  SENT: { color: 'info', bg: 'bg-sky-50', text: 'text-sky-700', border: 'border-sky-200' },
  PENDING_RECEIPT: { color: 'info', bg: 'bg-sky-50', text: 'text-sky-700', border: 'border-sky-200' },
  ACCEPTED: { color: 'info', bg: 'bg-sky-50', text: 'text-sky-700', border: 'border-sky-200' },
  DELIVERED: { color: 'success', bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200' },
  READ: { color: 'success', bg: 'bg-teal-50', text: 'text-teal-700', border: 'border-teal-200' },
  FAILED: { color: 'error', bg: 'bg-rose-50', text: 'text-rose-700', border: 'border-rose-200' },
  QUEUED: { color: 'warning', bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200' },
  DEFERRED: { color: 'warning', bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200' },
  SKIPPED: { color: 'default', bg: 'bg-slate-100', text: 'text-slate-700', border: 'border-slate-200' },
  BLOCKED: { color: 'default', bg: 'bg-slate-100', text: 'text-slate-700', border: 'border-slate-200' },
  CANCELLED: { color: 'default', bg: 'bg-slate-100', text: 'text-slate-600', border: 'border-slate-200' },
  RECONCILED_NOT_SENT: { color: 'default', bg: 'bg-slate-100', text: 'text-slate-700', border: 'border-slate-200' },
  AMBIGUOUS_TIMEOUT: { color: 'warning', bg: 'bg-orange-50', text: 'text-orange-700', border: 'border-orange-200' },
  UNRESOLVED_REVIEW: { color: 'error', bg: 'bg-orange-50', text: 'text-orange-800', border: 'border-orange-300' },
  UNKNOWN: { color: 'default', bg: 'bg-slate-100', text: 'text-slate-600', border: 'border-slate-200' }
};

export const getWhatsAppLogStatusPresentation = (status, lang = 'en') => {
  const key = String(status || 'QUEUED').trim().toUpperCase();
  const entry = STATUS_DISPLAY[key];
  return {
    key,
    badgeKey: ['SUBMITTED', 'SUBMIT', 'ACCEPTED', 'RECONCILED_ACCEPTED'].includes(key) ? 'SENT' : key,
    label: entry ? entry[lang === 'ar' ? 'ar' : 'en'] : key,
    title: entry?.title || key
  };
};

export const getWhatsAppStatusBadgeStyle = (statusOrState) => {
  const presentation = getWhatsAppLogStatusPresentation(statusOrState);
  return BADGE_STYLES[presentation.badgeKey] || BADGE_STYLES[presentation.key] || BADGE_STYLES.UNKNOWN;
};

export const getWhatsAppReceiptStatePresentation = (receiptState, lang = 'en') => {
  const key = String(receiptState || 'UNKNOWN').trim().toUpperCase();
  const entry = RECEIPT_STATE_DISPLAY[key] || RECEIPT_STATE_DISPLAY.UNKNOWN;
  return {
    key,
    badgeKey: key,
    label: entry[lang === 'ar' ? 'ar' : 'en'],
    title: entry.title,
    style: BADGE_STYLES[key] || BADGE_STYLES.UNKNOWN
  };
};

/**
 * Never derive sentAt from createdAt; only return an actual provider-acceptance timestamp.
 */
export const resolveWhatsAppSentAt = (log) => {
  if (!log || typeof log !== 'object') return null;
  return log.sentAt || log.acceptedAt || null;
};

export const getWhatsAppPreviewMetadata = (log, lang = 'en') => {
  const isEstimated = Boolean(log?.isEstimatedPreview);
  if (!isEstimated) {
    return { isEstimated: false, label: null };
  }
  return {
    isEstimated: true,
    label: lang === 'ar' ? 'معاينة تقديرية تاريخية' : 'Estimated historical preview'
  };
};
