export const KUWAIT_TIMEZONE = 'Asia/Kuwait';
export const KUWAIT_QUIET_HOURS_WINDOW = '22:00-08:00';

/**
 * Resolve the current hour (0-23) in Asia/Kuwait timezone.
 */
export function getKuwaitHour(date = new Date()) {
    const target = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(target.getTime())) return 12;

    try {
        const formatted = new Intl.DateTimeFormat('en-US', {
            timeZone: KUWAIT_TIMEZONE,
            hour: '2-digit',
            hourCycle: 'h23'
        }).format(target);
        const parsed = Number.parseInt(formatted, 10);
        if (Number.isFinite(parsed)) {
            return ((parsed % 24) + 24) % 24;
        }
    } catch {
        // Fallback to UTC+3 offset
    }

    return new Date(target.getTime() + 3 * 60 * 60 * 1000).getUTCHours();
}

/**
 * Kuwait quiet hours are 22:00 through 08:00 Asia/Kuwait.
 */
export function isKuwaitQuietHoursNow(date = new Date()) {
    const hour = getKuwaitHour(date);
    return hour >= 22 || hour < 8;
}

/**
 * Mirror backend quiet-hours exception bypass permissions:
 * - MANAGE_SYSTEM_SETTINGS / admin / manager for any category
 * - accounting additionally allowed for BILLING notifications
 */
export function canUserBypassQuietHours(auth, category = '') {
    if (!auth || typeof auth !== 'object') return false;
    const role = String(auth.user?.role || '').trim().toLowerCase();
    const isAdmin = Boolean(auth.isAdmin || role === 'admin');
    const isManager = Boolean(auth.isManager || role === 'manager');
    const isAccounting = Boolean(auth.isAccounting || role === 'accounting');

    if (auth.can?.('MANAGE_SYSTEM_SETTINGS') || isAdmin || isManager) {
        return true;
    }
    if (String(category || '').trim().toUpperCase() === 'BILLING' && isAccounting) {
        return true;
    }
    return false;
}
