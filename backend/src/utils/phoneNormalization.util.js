const crypto = require('crypto');

const KNOWN_COUNTRY_CODES = ['965', '966', '971', '974', '973', '968', '20'];

/**
 * Normalize a phone number to strict E.164 format (`+<digits>`, 8–15 digits).
 * Rejects masked values containing `*` or `•`.
 *
 * @param {string|number|null|undefined} phone
 * @param {string|null|undefined} [defaultCountryCode='965']
 * @returns {string|null}
 */
function normalizeE164Phone(phone, defaultCountryCode = '965') {
    if (phone === null || phone === undefined) return null;
    const str = String(phone).trim();
    if (!str || str.includes('*') || str.includes('•')) return null;

    const dialDigits = String(defaultCountryCode || '965').replace(/\D/g, '') || '965';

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

    // Kuwait local 8-digit numbers starting with 2, 5, 6, 9
    if (digits.length === 8 && ['2', '5', '6', '9'].includes(digits[0])) {
        return `+965${digits}`;
    }

    if (dialDigits) {
        if (digits.startsWith(dialDigits) && digits.length >= dialDigits.length + 7 && digits.length <= 15) {
            return `+${digits}`;
        }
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

/**
 * Compute SHA-256 hex hash of a normalized E.164 phone number.
 *
 * @param {string|number|null|undefined} e164Phone
 * @param {string|null|undefined} [defaultCountryCode='965']
 * @returns {string|null}
 */
function hashNormalizedPhone(e164Phone, defaultCountryCode = '965') {
    const normalized = normalizeE164Phone(e164Phone, defaultCountryCode);
    if (!normalized) return null;
    return crypto.createHash('sha256').update(normalized).digest('hex');
}

/**
 * Strict E.164 equality check between two phone inputs.
 * Replaces unsafe `endsWith` / suffix matching.
 *
 * @param {string|number|null|undefined} a
 * @param {string|number|null|undefined} b
 * @param {string|null|undefined} [defaultCountryCode='965']
 * @returns {boolean}
 */
function phonesMatch(a, b, defaultCountryCode = '965') {
    const normA = normalizeE164Phone(a, defaultCountryCode);
    const normB = normalizeE164Phone(b, defaultCountryCode);
    if (!normA || !normB) return false;
    return normA === normB;
}

/**
 * Normalize a shipment party role alias to canonical `'sender' | 'receiver' | null`.
 *
 * @param {string|null|undefined} role
 * @returns {'sender'|'receiver'|null}
 */
function normalizePartyRole(role) {
    if (!role) return null;
    const normalized = String(role).trim().toLowerCase();
    if (normalized === 'sender' || normalized === 'shipper' || normalized === 'merchant') {
        return 'sender';
    }
    if (normalized === 'receiver' || normalized === 'consignee' || normalized === 'customer') {
        return 'receiver';
    }
    return null;
}

module.exports = {
    KNOWN_COUNTRY_CODES,
    normalizeE164Phone,
    hashNormalizedPhone,
    phonesMatch,
    normalizePartyRole
};
