import { dedupeTrackingEvents } from '../../utils/dedupeTrackingEvents';
import {
  normalizeStatus,
  isStatusAhead,
  isNegativeOrExceptionPhrase
} from '../../constants/statusConfig';

export const normalizeEventText = (v) =>
  String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

export const isPublicSafeEvent = (event) => {
  if (!event || !event.timestamp) return false;
  const src = String(event.source || '').toLowerCase();
  if (src === 'staff' || src === 'phenix_erp' || src === 'accounting' || src === 'finance') {
    return false;
  }
  if (
    event.type === 'comment' ||
    event.type === 'note' ||
    Boolean(event.comment) ||
    Boolean(event.internalOnly)
  ) {
    return false;
  }
  const desc = normalizeEventText(event.description);
  if (
    desc.includes('phenix') ||
    desc.includes('ledger') ||
    desc.includes('cost price') ||
    desc.includes('margin') ||
    desc.includes('internal note')
  ) {
    return false;
  }
  return true;
};

export const resolvePublicEventStatus = (e) => {
  if (!e) return 'in_transit';
  const desc = String(e.description || '');
  const rawStatus = String(e.status || '');
  if (isNegativeOrExceptionPhrase(desc) || isNegativeOrExceptionPhrase(rawStatus)) {
    return 'exception';
  }
  if (desc && normalizeStatus(desc) === 'exception') return 'exception';
  if (rawStatus === 'delivered' && desc && normalizeStatus(desc) !== 'delivered') {
    return normalizeStatus(desc);
  }
  return normalizeStatus(e.statusCode || e.code || desc || rawStatus);
};

export const publicEventKey = (event) => {
  const desc = normalizeEventText(event?.description || event?.status);
  const loc = normalizeEventText(
    typeof event?.location === 'string'
      ? event.location
      : (event?.location?.formattedAddress || event?.location?.city || '')
  );
  return `${desc}|${loc}`;
};

export function mergeEvents(shipment) {
  const merged = (
    shipment?.events ||
    [...(shipment?.carrierEvents || []), ...(shipment?.internalEvents || [])]
  ).filter(isPublicSafeEvent);

  return dedupeTrackingEvents(merged, publicEventKey).sort(
    (a, b) => new Date(b.timestamp) - new Date(a.timestamp)
  );
}

export function rawEventsForLog(shipment) {
  const raw = shipment?.rawEvents || shipment?.events || [];
  return [...raw]
    .filter(isPublicSafeEvent)
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
}

export function computeEffectiveStatus(shipment, timelineEvents, lastEvent) {
  if (!shipment) return 'draft';
  const rawNorm = normalizeStatus(shipment.status);
  if (rawNorm === 'cancelled') return 'cancelled';
  const hasDelivered = timelineEvents.some(
    (e) => resolvePublicEventStatus(e) === 'delivered'
  );
  if (hasDelivered) return 'delivered';
  if (rawNorm === 'delivered' && timelineEvents.length === 0) return 'delivered';
  if (lastEvent) {
    const lastNorm = resolvePublicEventStatus(lastEvent);
    if (lastNorm === 'exception') return 'exception';
    if (['picked_up', 'received_at_hub', 'in_transit', 'out_for_delivery'].includes(lastNorm)) {
      return lastNorm;
    }
    if (isStatusAhead(rawNorm, lastNorm)) return lastNorm;
  }
  return rawNorm === 'delivered'
    ? (lastEvent ? resolvePublicEventStatus(lastEvent) : 'in_transit')
    : rawNorm;
}

export function formatDate(ts, lang = 'en', fallback = 'Not available') {
  if (!ts) return fallback;
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return fallback;
  const locale = lang === 'ar' ? 'ar-KW' : 'en-US';
  return date.toLocaleDateString(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });
}

export function formatTime(ts, lang = 'en') {
  if (!ts) return '';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  const locale = lang === 'ar' ? 'ar-KW' : 'en-US';
  return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(ts, lang = 'en', fallback = 'Not available') {
  if (!ts) return fallback;
  const d = formatDate(ts, lang, fallback);
  const t = formatTime(ts, lang);
  if (!t) return d;
  return lang === 'ar' ? `${d} • ${t}` : `${d} at ${t}`;
}

export function getDisplayTimestamp(eventOrTimestamp) {
  if (eventOrTimestamp && typeof eventOrTimestamp === 'object') {
    return eventOrTimestamp.localTimestamp || eventOrTimestamp.timestamp;
  }
  return eventOrTimestamp;
}

export function formatDisplayDateParts(eventOrTimestamp, lang = 'en', fallback = 'Not available') {
  const timestamp = getDisplayTimestamp(eventOrTimestamp);
  const tzSuffix =
    eventOrTimestamp && typeof eventOrTimestamp === 'object' && eventOrTimestamp.timezoneOffset
      ? ` (${eventOrTimestamp.timezoneOffset})`
      : '';
  const localMatch = String(timestamp || '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (localMatch) {
    const [, year, month, day, hour, minute] = localMatch;
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    const hourNumber = Number(hour);
    const hour12 = hourNumber % 12 || 12;
    const suffix = hourNumber >= 12 ? 'PM' : 'AM';
    const locale = lang === 'ar' ? 'ar-KW' : 'en-US';
    return {
      date: date.toLocaleDateString(locale, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC'
      }),
      time: `${String(hour12).padStart(2, '0')}:${minute} ${suffix}${tzSuffix}`
    };
  }
  return {
    date: formatDate(timestamp, lang, fallback),
    time: `${formatTime(timestamp, lang)}${tzSuffix}`.trim()
  };
}

export function computeTotalWeight(shipment) {
  if (!shipment) return null;
  const direct = Number(shipment.weight ?? shipment.totalWeight);
  if (Number.isFinite(direct) && direct > 0) {
    return Number(direct.toFixed(2));
  }
  if (Array.isArray(shipment.parcels) && shipment.parcels.length > 0) {
    const sum = shipment.parcels.reduce((acc, parcel) => {
      const w = Number(parcel?.weight);
      return acc + (Number.isFinite(w) && w > 0 ? w : 0);
    }, 0);
    if (sum > 0) return Number(sum.toFixed(2));
  }
  return null;
}

export function getSimpleLocationString(loc) {
  if (!loc) return '';
  if (typeof loc === 'string') return loc;
  return loc.formattedAddress || [loc.city, loc.countryCode || loc.country].filter(Boolean).join(', ');
}
