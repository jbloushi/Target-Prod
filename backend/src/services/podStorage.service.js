const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config/config');
const logger = require('../utils/logger');

const POD_UPLOADS_DIR = path.resolve(__dirname, '../../uploads/pod');

const MIME_TO_EXT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg'
};

/**
 * Checks whether a string is already a relative /uploads/ or http(s) URL.
 */
const isAlreadyUrl = (value) => {
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    return trimmed.startsWith('/uploads/') || /^https?:\/\//i.test(trimmed);
};

/**
 * Checks whether a string is a base64 image data URL.
 */
const isDataUrl = (value) => {
    if (typeof value !== 'string') return false;
    return /^data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(value.trim());
};

/**
 * Saves a Base64 image data URL (signature or delivery/exception photo)
 * into backend/uploads/pod/ and returns the relative /uploads/pod/... URL.
 * Falls back safely if the input is already a URL or empty.
 *
 * @param {string} trackingNumber - Shipment tracking number for filename prefix
 * @param {string} kind - Media kind ('signature', 'photo', 'exception')
 * @param {string|null|undefined} mediaInput - Data URL or existing URL
 * @returns {Promise<string|null>} Relative /uploads/pod/... URL, existing URL, or null
 */
async function savePodMedia(trackingNumber, kind, mediaInput) {
    if (!mediaInput || typeof mediaInput !== 'string') return null;

    const trimmed = mediaInput.trim();
    if (!trimmed) return null;

    if (isAlreadyUrl(trimmed)) {
        return trimmed;
    }

    const match = trimmed.match(/^data:([^;]+);base64,(.+)$/i);
    if (!match) {
        if (trimmed.startsWith('data:')) {
            logger.warn(`[PodStorage] Invalid or unsupported data URL for ${trackingNumber} (${kind})`);
            return null;
        }
        return trimmed;
    }

    const mimeType = match[1].toLowerCase();
    const ext = MIME_TO_EXT[mimeType];
    if (!ext) {
        logger.warn(`[PodStorage] Unsupported image MIME type '${mimeType}' for ${trackingNumber} (${kind})`);
        return null;
    }

    try {
        const base64Payload = match[2].replace(/\s+/g, '');
        const buffer = Buffer.from(base64Payload, 'base64');

        if (!buffer || buffer.length === 0) {
            logger.warn(`[PodStorage] Empty base64 payload for ${trackingNumber} (${kind})`);
            return null;
        }

        const maxBytes = config.maxUploadSize || 10 * 1024 * 1024;
        if (buffer.length > maxBytes) {
            logger.warn(`[PodStorage] POD media exceeds maxUploadSize (${buffer.length} > ${maxBytes}) for ${trackingNumber}`);
            return null;
        }

        if (!fs.existsSync(POD_UPLOADS_DIR)) {
            fs.mkdirSync(POD_UPLOADS_DIR, { recursive: true });
        }

        const safeTracking = String(trackingNumber || 'pod').replace(/[^a-zA-Z0-9_-]/g, '_');
        const safeKind = String(kind || 'media').replace(/[^a-zA-Z0-9_-]/g, '_');
        const randomHash = crypto.randomBytes(4).toString('hex');
        const filename = `${safeTracking}_${safeKind}_${Date.now()}_${randomHash}.${ext}`;
        const filepath = path.join(POD_UPLOADS_DIR, filename);

        await fs.promises.writeFile(filepath, buffer);

        return `/uploads/pod/${filename}`;
    } catch (error) {
        logger.error(`[PodStorage] Failed saving POD ${kind} for ${trackingNumber}:`, error);
        return null;
    }
}

module.exports = {
    POD_UPLOADS_DIR,
    isAlreadyUrl,
    isDataUrl,
    savePodMedia,
    savePodImage: savePodMedia,
    savePodDataUrl: savePodMedia
};
