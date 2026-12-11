const KUWAIT_LAT_MIN = 28;
const KUWAIT_LAT_MAX = 31;
const KUWAIT_LNG_MIN = 46;
const KUWAIT_LNG_MAX = 49;

const toFiniteCoord = (value) => {
  if (
    value === undefined
    || value === null
    || value === ''
    || typeof value === 'boolean'
    || typeof value === 'object'
  ) {
    return NaN;
  }
  if (typeof value === 'string' && value.trim() === '') {
    return NaN;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : NaN;
};

const isInRange = (lat, lng) => (
  Number.isFinite(lat)
  && Number.isFinite(lng)
  && lat >= -90
  && lat <= 90
  && lng >= -180
  && lng <= 180
);

const isValidPinCoords = (lat, lng) => (
  isInRange(lat, lng) && (lat !== 0 || lng !== 0)
);

const resolveArrayCoordinates = (coords) => {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const c0 = toFiniteCoord(coords[0]);
  const c1 = toFiniteCoord(coords[1]);
  if (!Number.isFinite(c0) || !Number.isFinite(c1)) return null;

  // GeoJSON uses [lng, lat], but some legacy payloads store Kuwait [lat, lng]
  const isKuwaitLatLngOrder = (
    c0 >= KUWAIT_LAT_MIN
    && c0 <= KUWAIT_LAT_MAX
    && c1 >= KUWAIT_LNG_MIN
    && c1 <= KUWAIT_LNG_MAX
  );

  const lat = isKuwaitLatLngOrder ? c0 : c1;
  const lng = isKuwaitLatLngOrder ? c1 : c0;

  return isValidPinCoords(lat, lng) ? { lat, lng } : null;
};

const resolveObjectCoordinates = (obj) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  const latFromLongKey = toFiniteCoord(obj.latitude);
  const lngFromLongKey = toFiniteCoord(obj.longitude);
  if (isValidPinCoords(latFromLongKey, lngFromLongKey)) {
    return { lat: latFromLongKey, lng: lngFromLongKey };
  }

  const latFromShortKey = toFiniteCoord(obj.lat);
  const lngFromShortKey = toFiniteCoord(obj.lng);
  if (isValidPinCoords(latFromShortKey, lngFromShortKey)) {
    return { lat: latFromShortKey, lng: lngFromShortKey };
  }

  return null;
};

/**
 * Extract normalized GPS coordinates and confirmation timestamp from a location object.
 * Prefers explicit `latitude`/`longitude`, falls back to `coordinates` ([lng, lat] GeoJSON
 * with Kuwait [lat, lng] swap detection) or `{ lat, lng }`.
 */
export const extractGpsPin = (location) => {
  if (!location || typeof location !== 'object' || Array.isArray(location)) {
    return null;
  }

  const confirmedAt = location.locationConfirmedAt || null;

  const latFromLongKey = toFiniteCoord(location.latitude);
  const lngFromLongKey = toFiniteCoord(location.longitude);
  if (isValidPinCoords(latFromLongKey, lngFromLongKey)) {
    return { lat: latFromLongKey, lng: lngFromLongKey, confirmedAt };
  }

  const fromArray = resolveArrayCoordinates(location.coordinates);
  if (fromArray) {
    return { ...fromArray, confirmedAt };
  }

  const fromNestedObj = resolveObjectCoordinates(location.coordinates);
  if (fromNestedObj) {
    return { ...fromNestedObj, confirmedAt };
  }

  const latFromShortKey = toFiniteCoord(location.lat);
  const lngFromShortKey = toFiniteCoord(location.lng);
  if (isValidPinCoords(latFromShortKey, lngFromShortKey)) {
    return { lat: latFromShortKey, lng: lngFromShortKey, confirmedAt };
  }

  return null;
};

/**
 * Build a Google Maps search URL preferring exact pinned coordinates,
 * falling back to formattedAddress text search when no pin exists.
 */
export const buildGoogleMapsPinUrl = (location) => {
  if (!location || typeof location !== 'object' || Array.isArray(location)) {
    return null;
  }

  const pin = extractGpsPin(location);
  if (pin) {
    return `https://www.google.com/maps/search/?api=1&query=${pin.lat},${pin.lng}`;
  }

  const address = typeof location.formattedAddress === 'string'
    ? location.formattedAddress.trim()
    : '';
  if (address) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
  }

  return null;
};

/**
 * Format GPS coordinates to 6 decimal places for LTR monospace display.
 */
export const formatGpsCoords = (lat, lng) => {
  const latNum = toFiniteCoord(lat);
  const lngNum = toFiniteCoord(lng);
  if (!isInRange(latNum, lngNum)) {
    return '';
  }
  return `${latNum.toFixed(6)}, ${lngNum.toFixed(6)}`;
};
