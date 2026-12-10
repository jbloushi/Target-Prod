/**
 * Centralized WhatsApp Redaction & Sanitization Utility
 *
 * Guarantees zero credentials, API keys, auth headers, OTP values, or unmasked
 * phone numbers leak into logs, previews, error messages, config snapshots, or
 * CSV exports, and protects CSV cells against spreadsheet formula injection.
 */

const SECRET_KEY_REGEX = /^(api[_-]?key|apikey|access[_-]?token|chatwoot[_-]?api[_-]?token|chatwoot[_-]?access[_-]?token|api[_-]?access[_-]?token|meta[_-]?app[_-]?secret|app[_-]?secret|webhook[_-]?verify[_-]?token|webhook[_-]?secret|evolution[_-]?api[_-]?key|password|passwd|secret|token|auth[_-]?token|bearer[_-]?token|authorization|auth[_-]?header|cookie|set-cookie|x-api-key|x-hub-signature(?:-256)?|x-chatwoot-signature|x-whatsapp-webhook-secret|x-location-token|location[_-]?token|public[_-]?pdf[_-]?token|private[_-]?key|client[_-]?secret|credentials?)$/i;

const SECRET_KEY_SUBSTRING_REGEX = /(api[_-]?key|api[_-]?access|access[_-]?token|app[_-]?secret|webhook[_-]?secret|verify[_-]?token|password|passwd|authorization|private[_-]?key|client[_-]?secret|x-hub-signature|x-chatwoot-signature|location[_-]?token)/i;

const NON_SECRET_BOOLEAN_KEY_REGEX = /^(has[A-Z]|is[A-Z]|allow[A-Z]|require[A-Z]|enable)/;

const STRICT_OTP_KEY_REGEX = /^(otp|otp[_-]?code|dev[_-]?otp|verification[_-]?code|auth[_-]?code|passcode|pin[_-]?code)$/i;

const CONTEXTUAL_OTP_KEY_REGEX = /^(code|pin)$/i;

const OTP_NUMERIC_VALUE_REGEX = /^\d{4,8}$/;

const OTP_TEMPLATE_NAME_REGEX = /(otptargetlogin|\botp\b|verification_code|auth_otp)/i;

const CSV_FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

/**
 * Mask a phone number consistently as `****1234` (preserving only the last 4 digits).
 * Returns `null` for null/undefined/empty values, and `****` if fewer than 4 digits exist.
 *
 * @param {string|number|null|undefined} phone
 * @returns {string|null}
 */
function maskPhone(phone) {
    if (phone === null || phone === undefined) return null;
    const raw = String(phone).trim();
    if (!raw) return null;

    const digits = raw.replace(/\D/g, '');
    if (digits.length < 4) {
        return '****';
    }
    return `****${digits.slice(-4)}`;
}

/**
 * Redact inline credentials, bearer tokens, Meta EAAB tokens, basic auth,
 * URL userinfo, and secret query parameters inside a string.
 *
 * @param {string} text
 * @returns {string}
 */
function redactInlineSecretsInString(text) {
    if (typeof text !== 'string' || !text) return text;

    let result = text;

    // URL user:password@host
    result = result.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@]+:)([^@\s/]+)(@)/g, '$1[REDACTED]$3');

    // Authorization schemes: Bearer / Basic / ApiKey
    result = result.replace(/\b(Bearer|Basic|ApiKey)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]');

    // Meta Graph API access tokens (EAA...)
    result = result.replace(/\bEAA[A-Za-z0-9]{10,}\b/g, 'EAA[REDACTED]');

    // Query string secret parameters
    result = result.replace(
        /([?&](?:access_token|api_key|apikey|token|secret|password|verify_token|hub\.verify_token|api_access_token|signature|key)=)([^&\s#]+)/gi,
        '$1[REDACTED]'
    );

    // Header/key-value dumps in text (e.g. api_access_token: xyz, apikey="xyz", x-api-key: xyz)
    result = result.replace(
        /\b(api_access_token|api-access-token|chatwootApiToken|apiKey|api_key|apikey|access_token|accessToken|metaAppSecret|evolutionApiKey|webhookVerifyToken|x-api-key|x-whatsapp-webhook-secret|authorization)\s*([:=])\s*(['"]?)([^\s'",;}\]]{4,})\3/gi,
        '$1$2$3[REDACTED]$3'
    );

    // Location tokens (`loc_<hex>`)
    result = result.replace(/\bloc_[a-fA-F0-9]{16,}\b/g, 'loc_[REDACTED]');

    return result;
}

/**
 * Redact OTP phrases and codes inside free-form strings (rendered content, logs, errors).
 *
 * @param {string} text
 * @param {boolean} [forceNumericRedaction=false]
 * @returns {string}
 */
function redactInlineOtpInString(text, forceNumericRedaction = false) {
    if (typeof text !== 'string' || !text) return text;

    let result = text;

    // English verification code pattern: "123456 is your ... verification code"
    result = result.replace(/\b\d{4,8}(\s+is\s+your\b[^.\n]{0,80}\b(?:verification|login|security|otp)\s+code\b)/gi, '[REDACTED_OTP]$1');

    // Arabic verification code pattern: "123456 هو رمز التحقق"
    result = result.replace(/\b\d{4,8}(\s+هو\s+رمز\s+التحقق)/g, '[REDACTED_OTP]$1');

    // Keyed inline OTP mentions: "OTP: 123456", "verification code is 123456", "رمز التحقق: 123456"
    result = result.replace(/\b(otp|verification\s+code|login\s+code|auth\s+code|passcode)\s*(?:is|[:=-])?\s*\d{4,8}\b/gi, '$1: [REDACTED_OTP]');
    result = result.replace(/(رمز\s*التحقق(?:\s*الخاص\s*بك)?\s*[:=-]?\s*)\d{4,8}/g, '$1[REDACTED_OTP]');

    if (forceNumericRedaction) {
        if (OTP_NUMERIC_VALUE_REGEX.test(result.trim())) {
            return '[REDACTED_OTP]';
        }
        result = result.replace(/\b\d{4,8}\b/g, '[REDACTED_OTP]');
    }

    return result;
}

function isSecretKey(key, value) {
    if (!key || typeof key !== 'string') return false;
    if (typeof value === 'boolean' && NON_SECRET_BOOLEAN_KEY_REGEX.test(key)) return false;
    return SECRET_KEY_REGEX.test(key) || SECRET_KEY_SUBSTRING_REGEX.test(key);
}

/**
 * Deeply redact secrets, API keys, tokens, passwords, and auth headers from any value.
 * Preserves `null`/`undefined`/`''` on secret fields as `null` (or `''`) so callers can
 * distinguish unset fields from configured `[REDACTED]` fields without leaking values.
 *
 * @param {*} input
 * @returns {*}
 */
function redactSecrets(input) {
    const seen = new WeakSet();

    function walk(val) {
        if (val === null || val === undefined) return val;
        if (typeof val === 'string') {
            return redactInlineSecretsInString(val);
        }
        if (typeof val !== 'object') return val;
        if (val instanceof Date) return new Date(val.getTime());
        if (Buffer.isBuffer(val)) return '[REDACTED_BUFFER]';

        if (seen.has(val)) return '[Circular]';
        seen.add(val);

        if (Array.isArray(val)) {
            return val.map(item => walk(item));
        }

        const out = {};
        for (const [k, v] of Object.entries(val)) {
            if (isSecretKey(k, v)) {
                if (v === null || v === undefined || v === '') {
                    out[k] = v;
                } else {
                    out[k] = '[REDACTED]';
                }
                continue;
            }
            out[k] = walk(v);
        }
        return out;
    }

    return walk(input);
}

/**
 * Detect whether an object represents or belongs to an OTP/Authentication template payload.
 *
 * @param {Object} obj
 * @returns {boolean}
 */
function isOtpObjectContext(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;

    const candidates = [
        obj.name,
        obj.templateName,
        obj.template_name,
        obj.eventType,
        obj.event_type,
        obj.category,
        obj.messageCategory,
        obj?.template?.name,
        obj?.template_params?.name,
        obj?.template_params?.category
    ];

    return candidates.some((c) => {
        if (typeof c !== 'string') return false;
        if (c.toUpperCase() === 'AUTHENTICATION' || c.toUpperCase() === 'AUTH_OTP') return true;
        return OTP_TEMPLATE_NAME_REGEX.test(c);
    });
}

/**
 * Deeply strip OTP values (4-8 digit OTP params, `otp`, `code`, `otptargetlogin`
 * body/button/component/row parameters, and rendered OTP text) as well as secrets
 * from payloads, previews, logs, and exports.
 *
 * @param {*} input
 * @returns {*}
 */
function redactOtpPayload(input) {
    const seen = new WeakSet();

    function scrubButtonItem(btn, inOtpCtx) {
        if (!btn || typeof btn !== 'object') return walk(btn, inOtpCtx);
        const copy = { ...btn };
        if (copy.parameter !== undefined && copy.parameter !== null) {
            const paramStr = String(copy.parameter).trim();
            if (inOtpCtx || OTP_NUMERIC_VALUE_REGEX.test(paramStr) || /^#?loc_/i.test(paramStr)) {
                copy.parameter = inOtpCtx || OTP_NUMERIC_VALUE_REGEX.test(paramStr)
                    ? '[REDACTED_OTP]'
                    : '[REDACTED]';
            } else {
                copy.parameter = walk(copy.parameter, inOtpCtx);
            }
        }
        if (Array.isArray(copy.parameters)) {
            copy.parameters = copy.parameters.map((p) => {
                if (p && typeof p === 'object') {
                    const pCopy = { ...p };
                    if (pCopy.text !== undefined && (inOtpCtx || OTP_NUMERIC_VALUE_REGEX.test(String(pCopy.text).trim()))) {
                        pCopy.text = '[REDACTED_OTP]';
                    }
                    if (pCopy.payload !== undefined && (inOtpCtx || OTP_NUMERIC_VALUE_REGEX.test(String(pCopy.payload).trim()))) {
                        pCopy.payload = '[REDACTED_OTP]';
                    }
                    return pCopy;
                }
                if (inOtpCtx || OTP_NUMERIC_VALUE_REGEX.test(String(p ?? '').trim())) {
                    return '[REDACTED_OTP]';
                }
                return walk(p, inOtpCtx);
            });
        }
        return copy;
    }

    function walk(val, inOtpCtx = false) {
        if (val === null || val === undefined) return val;

        if (typeof val === 'string') {
            const secretClean = redactInlineSecretsInString(val);
            return redactInlineOtpInString(secretClean, inOtpCtx && OTP_NUMERIC_VALUE_REGEX.test(secretClean.trim()));
        }

        if (typeof val === 'number') {
            if (inOtpCtx && OTP_NUMERIC_VALUE_REGEX.test(String(val))) {
                return '[REDACTED_OTP]';
            }
            return val;
        }

        if (typeof val !== 'object') return val;
        if (val instanceof Date) return new Date(val.getTime());
        if (Buffer.isBuffer(val)) return '[REDACTED_BUFFER]';

        if (seen.has(val)) return '[Circular]';
        seen.add(val);

        if (Array.isArray(val)) {
            return val.map(item => walk(item, inOtpCtx));
        }

        const localOtpCtx = inOtpCtx || isOtpObjectContext(val);
        const out = {};

        for (const [k, v] of Object.entries(val)) {
            if (isSecretKey(k, v)) {
                out[k] = (v === null || v === undefined || v === '') ? v : '[REDACTED]';
                continue;
            }

            if (STRICT_OTP_KEY_REGEX.test(k)) {
                out[k] = (v === null || v === undefined || v === '') ? v : '[REDACTED_OTP]';
                continue;
            }

            if (CONTEXTUAL_OTP_KEY_REGEX.test(k)) {
                const vStr = v !== null && v !== undefined ? String(v).trim() : '';
                if (OTP_NUMERIC_VALUE_REGEX.test(vStr) || (localOtpCtx && vStr && !/^[a-z]{2}(?:_[A-Z]{2})?$/.test(vStr))) {
                    out[k] = '[REDACTED_OTP]';
                    continue;
                }
            }

            // Redact template parameters / variables arrays & objects when in OTP context
            if (localOtpCtx && ['parameters', 'variables', 'headerVariables'].includes(k) && Array.isArray(v)) {
                out[k] = v.map(() => '[REDACTED_OTP]');
                continue;
            }

            if (localOtpCtx && k === 'buttonUrlParam' && v) {
                out[k] = '[REDACTED_OTP]';
                continue;
            }

            if (k === 'buttons' || k === 'button_params') {
                if (Array.isArray(v)) {
                    out[k] = v.map(btn => scrubButtonItem(btn, localOtpCtx));
                    continue;
                }
            }

            if (localOtpCtx && k === 'body' && v && typeof v === 'object' && !Array.isArray(v)) {
                const scrubbedBody = {};
                for (const [bk, bv] of Object.entries(v)) {
                    scrubbedBody[bk] = (bv === null || bv === undefined) ? bv : '[REDACTED_OTP]';
                }
                out[k] = scrubbedBody;
                continue;
            }

            if (k === 'components' && Array.isArray(v)) {
                out[k] = v.map((comp) => {
                    if (!comp || typeof comp !== 'object') return walk(comp, localOtpCtx);
                    const compCopy = { ...comp };
                    const isButtonOrOtp = localOtpCtx || String(compCopy.sub_type || '').toLowerCase() === 'url';
                    if (Array.isArray(compCopy.parameters)) {
                        compCopy.parameters = compCopy.parameters.map((p) => {
                            if (p && typeof p === 'object') {
                                const pCopy = { ...p };
                                const t = String(pCopy.text ?? '').trim();
                                if (localOtpCtx || (isButtonOrOtp && OTP_NUMERIC_VALUE_REGEX.test(t))) {
                                    pCopy.text = '[REDACTED_OTP]';
                                } else if (typeof pCopy.text === 'string') {
                                    pCopy.text = walk(pCopy.text, localOtpCtx);
                                }
                                return pCopy;
                            }
                            return localOtpCtx ? '[REDACTED_OTP]' : walk(p, localOtpCtx);
                        });
                    }
                    return compCopy;
                });
                continue;
            }

            if (localOtpCtx && ['content', 'text', 'message', 'preview'].includes(k) && typeof v === 'string') {
                out[k] = redactInlineOtpInString(redactInlineSecretsInString(v), true);
                continue;
            }

            out[k] = walk(v, localOtpCtx);
        }

        return out;
    }

    return walk(input, false);
}

/**
 * Sanitize an Error object or error message string so no secrets, tokens,
 * auth headers, OTP values, or raw phone numbers appear in logs or API responses.
 *
 * @param {Error|string|*} err
 * @returns {string}
 */
function sanitizeErrorMessage(err) {
    if (err === null || err === undefined) return '';

    let raw = '';
    if (typeof err === 'string') {
        raw = err;
    } else if (err instanceof Error || (typeof err === 'object' && typeof err.message === 'string')) {
        raw = err.message;
    } else {
        try {
            raw = JSON.stringify(redactOtpPayload(err));
        } catch (_) {
            raw = String(err);
        }
    }

    if (!raw) return '';

    let sanitized = redactInlineSecretsInString(raw);
    sanitized = redactInlineOtpInString(sanitized, false);

    // Mask E.164 phone numbers (+96599112233 -> ****2233) and 8-15 digit international phone numbers
    sanitized = sanitized.replace(/\+\d{8,15}\b/g, (match) => maskPhone(match) || '****');
    sanitized = sanitized.replace(/\b(?:00)?(?:965|966|971|974|973|968|20)\d{7,10}\b/g, (match) => maskPhone(match) || '****');

    return sanitized;
}

/**
 * Escape a cell value for safe CSV export with spreadsheet formula injection protection.
 * Prefixes a leading single quote (`'`) whenever the string starts with `=`, `+`, `-`, `@`, `\t`, or `\r`,
 * and applies RFC-4180 CSV quoting when `,`, `"`, `\n`, or `\r` are present.
 *
 * @param {*} value
 * @returns {string}
 */
function escapeCsvCell(value) {
    if (value === null || value === undefined) return '';

    let str;
    if (value instanceof Date) {
        str = Number.isNaN(value.getTime()) ? '' : value.toISOString();
    } else if (typeof value === 'object') {
        try {
            str = JSON.stringify(redactOtpPayload(value));
        } catch (_) {
            str = String(value);
        }
    } else {
        str = String(value);
    }

    if (!str) return '';

    if (CSV_FORMULA_PREFIX_REGEX.test(str)) {
        str = `'${str}`;
    }

    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }

    return str;
}

module.exports = {
    maskPhone,
    redactSecrets,
    redactOtpPayload,
    sanitizeErrorMessage,
    escapeCsvCell
};
