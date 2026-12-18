const { prisma } = require('../config/database');
const config = require('../config/config');
const whatsappService = require('../services/whatsappIntegration.service');
const chatwootNotificationService = require('../services/chatwootNotificationService');
const whatsAppConfigService = require('../services/whatsAppConfig.service');
const whatsappReporting = require('../services/whatsappReporting.service');
const whatsappAlertService = require('../services/whatsappAlert.service');
const whatsappFallbackApprovalService = require('../services/whatsappFallbackApproval.service');
const whatsappDispatch = require('../services/whatsappDispatch.service');
const {
    maskPhone,
    redactSecrets,
    redactOtpPayload,
    sanitizeErrorMessage
} = require('../utils/whatsappRedaction.util');
const { canAccessShipment } = require('../middleware/authorize.middleware');
const { hasCapability } = require('../middleware/rbac.policy');
const logger = require('../utils/logger');

const OTP_EVENT_TYPES = new Set([
    'auth_otp',
    'auth_otp_login',
    'receiver_location_otp',
    'login_otp'
]);

function isOtpLog(log) {
    if (!log) return false;
    const category = String(log.messageCategory || '').toUpperCase();
    const eventType = String(log.eventType || '').toLowerCase();
    const templateName = String(log.templateName || '').toLowerCase();
    return category === 'AUTH_OTP' || OTP_EVENT_TYPES.has(eventType) || templateName === 'otptargetlogin';
}

function parseChatwootMessageTimestamp(value) {
    if (value === undefined || value === null || value === '') return new Date();
    const numeric = Number(value);
    const parsed = Number.isFinite(numeric)
        ? new Date(String(value).trim().length <= 10 ? numeric * 1000 : numeric)
        : new Date(value);
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function getActorInfo(req) {
    return {
        actorId: req.user?.id ? String(req.user.id) : 'system',
        actorName: req.user?.name || req.user?.email || null,
        actorRole: req.user?.role || null,
        ipAddress: req.ip || req.headers?.['x-forwarded-for'] || null,
        userAgent: typeof req.get === 'function' ? req.get('user-agent') : (req.headers?.['user-agent'] || null)
    };
}

function handleServiceError(res, err, fallbackMessage = 'Operation failed') {
    const status = err?.statusCode || err?.status || 500;
    const message = sanitizeErrorMessage(err?.message || fallbackMessage);
    return res.status(status).json({ success: false, error: message });
}

function hasQuietHoursBypass(req) {
    const roleLower = String(req.user?.role || '').toLowerCase();
    return Boolean(
        req.user?.role && (
            hasCapability(req.user.role, 'MANAGE_SYSTEM_SETTINGS') ||
            ['admin', 'manager'].includes(roleLower)
        )
    );
}

function respondWithDispatchOutcome(
    res,
    result,
    {
        successPayload = { success: true, result },
        defaultBlockedMessage = 'WhatsApp notification blocked by policy.',
        defaultQueuedMessage = 'WhatsApp notification queued for Kuwait quiet hours.',
        includeDataOnQueue = false
    } = {}
) {
    if (Array.isArray(result?.results)) {
        const firstEntry = result.results[0] || {};
        const entryStatus = String(firstEntry.status || '').toUpperCase();
        if (
            entryStatus === 'QUEUED' ||
            (result.skipped === true && ['QUIET_HOURS_SUPPRESSED', 'POLICY_LOOKUP_ERROR'].includes(result.reason))
        ) {
            return res.status(202).json({
                success: true,
                queued: true,
                dispatchStatus: 'QUEUED',
                queuedDueAt: firstEntry.queuedDueAt || null,
                message: firstEntry.reasonMessage || defaultQueuedMessage,
                result
            });
        }

        if (result.skipped === true || ['SKIPPED', 'BLOCKED'].includes(entryStatus)) {
            const reasonCode = firstEntry.reason || result.reason || 'WHATSAPP_POLICY_BLOCKED';
            const blockReason = firstEntry.reasonMessage || defaultBlockedMessage;
            const statusCode = reasonCode === 'QUIET_HOURS_EXCEPTION_DENIED' ? 403 : 422;
            return res.status(statusCode).json({
                success: false,
                code: reasonCode,
                error: blockReason,
                reason: blockReason,
                result
            });
        }

        return res.json(successPayload);
    }

    const normalizedStatus = String(result?.status || '').toUpperCase();
    if (normalizedStatus === 'QUEUED') {
        return res.status(202).json({
            success: true,
            queued: true,
            dispatchStatus: 'QUEUED',
            queuedDueAt: result?.queuedDueAt || null,
            message: result?.message || defaultQueuedMessage,
            ...(includeDataOnQueue ? { data: result } : { result }),
            policyDecision: result?.policyDecision || result
        });
    }

    if (result?.allowed === false || result?.blocked === true || ['SKIPPED', 'BLOCKED'].includes(normalizedStatus)) {
        const reasonCode = result?.reasonCode || result?.reason || result?.policyDecision?.reasonCode || 'WHATSAPP_POLICY_BLOCKED';
        const blockReason = result?.message || result?.reasonMessage || result?.errorMessage || result?.policyDecision?.reason || defaultBlockedMessage;
        const statusCode = reasonCode === 'QUIET_HOURS_EXCEPTION_DENIED' ? 403 : 422;
        return res.status(statusCode).json({
            success: false,
            code: reasonCode,
            error: blockReason,
            reason: blockReason,
            policyDecision: result?.policyDecision || result
        });
    }

    return res.json(successPayload);
}

/**
 * GET /api/admin/whatsapp/logs
 * Query paginated WhatsApp notification history for admin audit center (masked by default).
 */
async function getNotificationLogs(req, res) {
    try {
        const page = Math.max(1, parseInt(req.query.page || '1', 10));
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '20', 10)));
        const skip = (page - 1) * limit;

        const where = whatsappReporting.buildNotificationSearchWhere(req.query);

        const [total, rawLogs] = await Promise.all([
            prisma.shipmentNotificationLog.count({ where }),
            prisma.shipmentNotificationLog.findMany({
                where,
                include: {
                    shipment: {
                        select: {
                            id: true,
                            trackingNumber: true,
                            phenixSourceKey: true,
                            carrierCode: true,
                            carrierShipmentId: true,
                            dhlTrackingNumber: true,
                            status: true,
                            origin: true,
                            destination: true,
                            documents: true,
                            createdAt: true,
                            invoiceLines: {
                                where: { isActive: true },
                                select: {
                                    isActive: true,
                                    invoice: {
                                        select: {
                                            invoiceNumber: true,
                                            status: true
                                        }
                                    }
                                }
                            }
                        }
                    }
                },
                orderBy: { createdAt: 'desc' },
                skip,
                take: limit
            })
        ]);

        const logs = (rawLogs || []).map(whatsappReporting.maskLogRecord);

        // Aggregate statistics for header summary KPI cards
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

        const [
            totalLogs,
            sentToday,
            sentLast24h,
            totalDispatched,
            totalDelivered,
            totalRead,
            totalFailed,
            totalQueued
        ] = await Promise.all([
            prisma.shipmentNotificationLog.count(),
            prisma.shipmentNotificationLog.count({
                where: {
                    createdAt: { gte: todayStart },
                    status: { in: ['SENT', 'sent', 'SUBMITTED', 'submitted', 'SUBMIT', 'submit', 'ACCEPTED', 'accepted', 'DELIVERED', 'delivered', 'READ', 'read'] }
                }
            }),
            prisma.shipmentNotificationLog.count({
                where: {
                    createdAt: { gte: last24h },
                    status: { in: ['SENT', 'sent', 'SUBMITTED', 'submitted', 'SUBMIT', 'submit', 'ACCEPTED', 'accepted', 'DELIVERED', 'delivered', 'READ', 'read'] }
                }
            }),
            prisma.shipmentNotificationLog.count({
                where: {
                    status: { in: ['SENT', 'sent', 'SUBMITTED', 'submitted', 'SUBMIT', 'submit', 'ACCEPTED', 'accepted', 'DELIVERED', 'delivered', 'READ', 'read'] }
                }
            }),
            prisma.shipmentNotificationLog.count({
                where: {
                    status: { in: ['DELIVERED', 'delivered', 'READ', 'read'] }
                }
            }),
            prisma.shipmentNotificationLog.count({
                where: {
                    status: { in: ['READ', 'read'] }
                }
            }),
            prisma.shipmentNotificationLog.count({
                where: {
                    status: { in: ['FAILED', 'failed'] }
                }
            }),
            prisma.shipmentNotificationLog.count({
                where: {
                    status: { in: ['PENDING', 'pending', 'queued', 'QUEUED'] },
                    recipientRole: { in: ['sender', 'shipper', 'merchant'] }
                }
            })
        ]);

        const totalAttempts = totalDispatched + totalFailed;
        const deliveryRate = totalAttempts > 0 ? Math.round((totalDelivered / totalAttempts) * 100) : 0;

        return res.json({
            success: true,
            pagination: {
                total,
                page,
                limit,
                pages: Math.ceil(total / limit)
            },
            stats: {
                totalLogs,
                totalDispatched,
                sentToday,
                sentLast24h,
                totalDelivered,
                totalRead,
                totalFailed,
                totalQueued,
                deliveryRate
            },
            logs
        });
    } catch (err) {
        logger.error(`[Admin WhatsApp Logs Error] ${sanitizeErrorMessage(err.message)}`);
        return res.status(500).json({ error: 'Failed to retrieve notification logs: ' + sanitizeErrorMessage(err.message) });
    }
}

/**
 * GET /api/admin/whatsapp/logs/:id
 * Expandable notification log detail (masked & redacted by default).
 */
async function getNotificationLogById(req, res) {
    try {
        const { id } = req.params;
        const log = await prisma.shipmentNotificationLog.findUnique({
            where: { id },
            include: {
                shipment: {
                    select: {
                        id: true,
                        trackingNumber: true,
                        phenixSourceKey: true,
                        carrierCode: true,
                        status: true,
                        documents: true,
                        createdAt: true,
                        invoiceLines: {
                            where: { isActive: true },
                            select: {
                                isActive: true,
                                invoice: {
                                    select: {
                                        invoiceNumber: true,
                                        status: true
                                    }
                                }
                            }
                        }
                    }
                },
                policyDecisions: { orderBy: { createdAt: 'desc' } },
                dispatchAttempts: { orderBy: { attemptNumber: 'asc' } },
                fallbackApprovals: { orderBy: { createdAt: 'desc' } },
                receiptEvents: { orderBy: { createdAt: 'desc' } },
                operationalAlerts: { orderBy: { createdAt: 'desc' } }
            }
        });

        if (!log) {
            return res.status(404).json({ success: false, error: 'Notification log entry not found' });
        }

        const formatted = whatsappReporting.formatLogDetail(log);
        if (Array.isArray(log.fallbackApprovals)) {
            formatted.fallbackApprovals = log.fallbackApprovals.map((fa) => ({
                ...fa,
                requestedSenderPhone: maskPhone(fa.requestedSenderPhone),
                chosenSenderPhone: maskPhone(fa.chosenSenderPhone),
                previousAttemptEvidence: fa.previousAttemptEvidence
                    ? redactOtpPayload(fa.previousAttemptEvidence)
                    : null
            }));
        }

        return res.json({ success: true, log: formatted });
    } catch (err) {
        logger.error(`[Admin WhatsApp Log Detail Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to retrieve notification log detail');
    }
}

/**
 * POST /api/admin/whatsapp/logs/:id/reveal
 * Permission-controlled, audited reveal of phone/payload (NEVER reveals OTPs or credentials).
 */
async function revealNotificationLog(req, res) {
    try {
        const { id } = req.params;
        const reason = String(req.body?.reason || '').trim();
        const target = String(req.body?.target || req.body?.field || 'BOTH').trim().toUpperCase();

        if (!reason) {
            return res.status(400).json({ success: false, error: 'reason is required to reveal sensitive notification fields' });
        }

        if (!['PHONE', 'PAYLOAD', 'BOTH'].includes(target)) {
            return res.status(400).json({ success: false, error: 'target must be PHONE, PAYLOAD, or BOTH' });
        }

        const log = await prisma.shipmentNotificationLog.findUnique({ where: { id } });
        if (!log) {
            return res.status(404).json({ success: false, error: 'Notification log entry not found' });
        }

        const otpRestricted = isOtpLog(log);
        if (otpRestricted && target === 'PAYLOAD') {
            return res.status(403).json({
                success: false,
                error: 'OTP and credential payloads cannot be revealed'
            });
        }

        const revealPhone = target === 'PHONE' || target === 'BOTH';
        const revealPayload = !otpRestricted && (target === 'PAYLOAD' || target === 'BOTH');
        const action = target === 'PHONE' ? 'REVEAL_PHONE' : 'REVEAL_PAYLOAD';
        const actor = getActorInfo(req);

        let auditLog = null;
        if (prisma?.whatsAppAuditAccessLog && typeof prisma.whatsAppAuditAccessLog.create === 'function') {
            auditLog = await prisma.whatsAppAuditAccessLog.create({
                data: {
                    action,
                    notificationLogId: log.id,
                    actorId: actor.actorId,
                    actorName: actor.actorName,
                    actorRole: actor.actorRole,
                    reason: sanitizeErrorMessage(reason),
                    ipAddress: actor.ipAddress,
                    userAgent: actor.userAgent
                }
            });
        }

        return res.json({
            success: true,
            id: log.id,
            action,
            otpRestricted,
            auditLogId: auditLog?.id || null,
            ...(revealPhone ? { recipientPhone: log.recipientPhone || null } : {}),
            ...(revealPayload ? {
                payloadJson: log.payloadJson !== undefined && log.payloadJson !== null
                    ? redactSecrets(redactOtpPayload(log.payloadJson))
                    : null,
                responseJson: log.responseJson !== undefined && log.responseJson !== null
                    ? redactSecrets(redactOtpPayload(log.responseJson))
                    : null
            } : {})
        });
    } catch (err) {
        logger.error(`[Admin WhatsApp Reveal Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to reveal notification log');
    }
}

/**
 * GET /api/admin/whatsapp/logs/export
 * Export masked, OTP/secret-redacted, formula-escaped CSV with audit log.
 */
async function exportNotificationLogsCsv(req, res) {
    try {
        const actor = getActorInfo(req);
        const result = await whatsappReporting.exportMaskedCsv(req.query, {
            ...actor,
            reason: req.query?.reason ? String(req.query.reason).trim() : 'CSV_EXPORT'
        });

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="whatsapp-logs-export.csv"');
        if (result.auditLogId) {
            res.setHeader('X-Audit-Log-Id', result.auditLogId);
        }
        return res.status(200).send(result.csv);
    } catch (err) {
        logger.error(`[Admin WhatsApp Export Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to export notification logs');
    }
}

/**
 * GET /api/admin/whatsapp/reports/summary
 * Kuwait-time summary report metrics.
 */
async function getNotificationReportSummary(req, res) {
    try {
        const summary = await whatsappReporting.getReportSummary(req.query);
        return res.json({ success: true, summary });
    } catch (err) {
        logger.error(`[Admin WhatsApp Report Summary Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to compute WhatsApp report summary');
    }
}

/**
 * POST /api/admin/whatsapp/resend/:id
 * POST /api/admin/whatsapp/logs/:id/resend
 * Resend a failed or missing notification log entry through policy engine & dispatch.
 */
async function resendNotification(req, res) {
    try {
        const { id } = req.params;
        const force = Boolean(req.body?.force);
        const quietHoursExceptionRequested = Boolean(req.body?.quietHoursExceptionRequested);
        const confirmed = Boolean(req.body?.confirmed);
        const operatorReason = String(req.body?.operatorReason || req.body?.reason || '').trim();
        const isV2Resend = Boolean(req.originalUrl?.includes('/logs/') || req.path?.includes('/logs/'));

        if (isV2Resend && !operatorReason) {
            return res.status(400).json({ success: false, error: 'operatorReason is required to resend a notification' });
        }

        const existing = await prisma.shipmentNotificationLog.findUnique({
            where: { id }
        });

        if (!existing) {
            return res.status(404).json({ error: 'Notification log entry not found' });
        }

        if (!force) {
            const isSender = ['sender', 'shipper', 'merchant'].includes((existing.recipientRole || '').toLowerCase());
            const roleGroup = isSender ? ['sender'] : ['receiver', 'customer', 'consignee'];

            const anySent = await prisma.shipmentNotificationLog.findFirst({
                where: {
                    trackingNumber: existing.trackingNumber,
                    recipientRole: { in: roleGroup },
                    status: { in: ['submitted', 'SUBMITTED', 'submit', 'SUBMIT', 'accepted', 'ACCEPTED', 'SENT', 'sent', 'DELIVERED', 'delivered', 'READ', 'read'] }
                }
            });

            if (anySent || ['SUBMIT', 'SUBMITTED', 'ACCEPTED', 'SENT', 'DELIVERED', 'READ'].includes(String(existing.status || '').toUpperCase())) {
                return res.status(400).json({
                    error: `A notification was already successfully delivered for shipment ${existing.trackingNumber} to ${isSender ? 'Sender' : 'Consignee'}. Resending is disabled to prevent duplicate customer messages.`,
                    alreadySent: true
                });
            }
        }

        const shipment = await prisma.shipment.findFirst({
            where: { trackingNumber: existing.trackingNumber }
        });

        if (!shipment) {
            return res.status(404).json({ error: 'Associated shipment not found' });
        }

        const hasBypass = hasQuietHoursBypass(req);
        const hasActorOrExceptionContext = Boolean(
            req.user?.id || operatorReason || quietHoursExceptionRequested || confirmed || isV2Resend
        );
        const actorMeta = {
            ...(operatorReason ? { operatorReason } : {}),
            ...(req.user?.id ? { actorId: req.user.id, actorName: req.user.name || req.user.email || null } : {}),
            ...(quietHoursExceptionRequested ? { quietHoursExceptionRequested: true } : {}),
            ...(hasBypass ? { hasQuietHoursBypassPermission: true } : {}),
            ...(confirmed ? { confirmed: true } : {}),
            ...(hasActorOrExceptionContext ? { isConfirmedResend: true, trigger: 'MANUAL_STAFF' } : {})
        };

        const role = String(existing.recipientRole || '').toLowerCase();
        let result;
        if (['sender', 'shipper', 'merchant'].includes(role) && chatwootNotificationService.isShipmentConfirmationEvent(existing.eventType)) {
            result = await chatwootNotificationService.sendShipmentNotification(existing.eventType, shipment, {
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                disableProviderFallback: true,
                existingLogId: existing.id,
                force,
                ...actorMeta
            });
        } else {
            const recipientPhone = ['sender', 'shipper', 'merchant'].includes(role)
                ? (shipment.origin?.phone || shipment.shipperPhone || shipment.customerPhone)
                : role === 'driver'
                    ? shipment.driverPhone
                    : (shipment.destination?.phone || shipment.receiverPhone || shipment.consigneePhone);
            if (!recipientPhone) {
                return res.status(400).json({ error: 'Recipient phone cannot be resolved from the shipment' });
            }
            result = await whatsappService.sendNotification({
                shipment,
                recipientRole: ['shipper', 'merchant'].includes(role) ? 'sender' : existing.recipientRole,
                recipientPhone,
                recipientName: existing.recipientName,
                eventType: existing.eventType,
                templateName: existing.templateName,
                force,
                existingLogId: existing.id,
                ...actorMeta
            });
        }

        return respondWithDispatchOutcome(res, result, {
            successPayload: { success: true, result },
            defaultBlockedMessage: 'Resend notification blocked by WhatsApp policy.',
            defaultQueuedMessage: 'Resend notification queued for Kuwait quiet hours.'
        });
    } catch (err) {
        logger.error(`[Admin WhatsApp Resend Error] ${sanitizeErrorMessage(err.message)}`);
        return res.status(500).json({ error: sanitizeErrorMessage(err.message) });
    }
}

/**
 * POST /api/admin/whatsapp/manual-send
 * Admin/Ops manual send routed through policy engine + dispatch with shipment access & quiet-hours checks.
 */
async function manualSendNotification(req, res) {
    try {
        const {
            shipmentId,
            trackingNumber,
            recipientRole = 'sender',
            recipientPhone,
            recipientName,
            eventType = 'out_for_delivery',
            templateName,
            customMessage,
            force = false,
            operatorReason,
            reason,
            quietHoursExceptionRequested = false,
            confirmed = false
        } = req.body || {};

        if (!shipmentId && !trackingNumber) {
            return res.status(400).json({ success: false, error: 'shipmentId or trackingNumber is required' });
        }

        const shipment = await prisma.shipment.findFirst({
            where: {
                OR: [
                    ...(shipmentId ? [{ id: String(shipmentId) }] : []),
                    ...(trackingNumber ? [{ trackingNumber: String(trackingNumber) }] : [])
                ]
            }
        });

        if (!shipment) {
            return res.status(404).json({ success: false, error: 'Shipment not found' });
        }

        if (!canAccessShipment(req, shipment)) {
            return res.status(403).json({ success: false, error: 'Permission denied' });
        }

        const cleanReason = String(operatorReason || reason || '').trim();
        if (force && !cleanReason) {
            return res.status(400).json({
                success: false,
                error: 'operatorReason is required for forced manual dispatch'
            });
        }

        const effectiveRole = String(recipientRole || 'sender').toLowerCase();
        if (!['sender', 'receiver', 'customer', 'consignee', 'driver'].includes(effectiveRole)) {
            return res.status(400).json({ success: false, error: 'Invalid recipient role' });
        }

        let targetPhone = recipientPhone;
        let targetCountryCode = null;
        if (effectiveRole === 'sender') {
            targetPhone = targetPhone || shipment.origin?.phone || shipment.shipperPhone || shipment.customerPhone;
            targetCountryCode = shipment.origin?.phoneCountryCode || shipment.shipperPhoneCountryCode;
        } else if (effectiveRole === 'driver') {
            targetPhone = targetPhone || shipment.driverPhone;
            targetCountryCode = shipment.driverPhoneCountryCode;
        } else {
            targetPhone = targetPhone || shipment.destination?.phone || shipment.receiverPhone || shipment.consigneePhone;
            targetCountryCode = shipment.destination?.phoneCountryCode || shipment.receiverPhoneCountryCode || shipment.consigneePhoneCountryCode;
        }

        if (!targetPhone) {
            return res.status(400).json({ success: false, error: 'Recipient phone number is missing' });
        }

        const hasBypass = hasQuietHoursBypass(req);
        const actorMeta = {
            ...(cleanReason ? { operatorReason: cleanReason } : {}),
            ...(req.user?.id ? { actorId: req.user.id, actorName: req.user.name || req.user.email || null } : {}),
            quietHoursExceptionRequested: Boolean(quietHoursExceptionRequested),
            hasQuietHoursBypassPermission: hasBypass,
            confirmed: Boolean(confirmed),
            trigger: 'MANUAL_STAFF'
        };

        if (effectiveRole === 'sender' && chatwootNotificationService.isShipmentConfirmationEvent(eventType)) {
            if (recipientPhone || customMessage || (templateName && templateName !== 'shipment_confirmation_2')) {
                return res.status(400).json({
                    success: false,
                    error: 'Shipment confirmations use the approved shipper template and shipment phone'
                });
            }
            const result = await chatwootNotificationService.sendShipmentNotification(eventType, shipment, {
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                disableProviderFallback: true,
                force: Boolean(force),
                ...actorMeta
            });
            return respondWithDispatchOutcome(res, result, {
                successPayload: { success: true, result },
                defaultBlockedMessage: 'Manual WhatsApp notification blocked by policy.',
                defaultQueuedMessage: 'Manual WhatsApp notification queued for Kuwait quiet hours.'
            });
        }

        const result = await whatsappService.sendNotification({
            shipment,
            recipientRole: effectiveRole,
            recipientPhone: targetPhone,
            recipientCountryCode: targetCountryCode,
            recipientName: recipientName || (effectiveRole === 'driver' ? shipment.driverName : (effectiveRole === 'sender' ? (shipment.origin?.contactPerson || shipment.origin?.name) : shipment.customerName)),
            eventType,
            templateName,
            customMessage,
            force: Boolean(force),
            ...actorMeta
        });

        return respondWithDispatchOutcome(res, result, {
            successPayload: { success: true, result },
            defaultBlockedMessage: 'Manual WhatsApp notification blocked by policy.',
            defaultQueuedMessage: 'Manual WhatsApp notification queued for Kuwait quiet hours.'
        });
    } catch (err) {
        logger.error(`[Admin Manual Send Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to dispatch manual WhatsApp notification');
    }
}

/**
 * POST /api/shipments/:trackingNumber/whatsapp/send
 * Trigger WhatsApp update directly from Shipment Details page
 */
async function sendShipmentWhatsApp(req, res) {
    try {
        const { trackingNumber } = req.params;
        const {
            recipientRole,
            recipientPhone,
            recipientName,
            eventType,
            templateName,
            customMessage,
            force,
            operatorReason,
            reason,
            quietHoursExceptionRequested = false,
            confirmed = false,
            isResend = false
        } = req.body || {};

        const shipment = await prisma.shipment.findFirst({
            where: { trackingNumber }
        });

        if (!shipment) {
            return res.status(404).json({ error: 'Shipment not found' });
        }

        if (!canAccessShipment(req, shipment)) {
            return res.status(403).json({ error: 'Permission denied' });
        }

        const canCustomizeDispatch = ['BOOK_CARRIERS', 'MANAGE_USERS', 'MANAGE_SYSTEM_SETTINGS']
            .some(capability => hasCapability(req.user.role, capability));
        if (!canCustomizeDispatch && (recipientPhone || recipientName || templateName || customMessage || force)) {
            return res.status(403).json({ error: 'Custom WhatsApp dispatch requires operational permission' });
        }

        let targetPhone = recipientPhone;
        let targetCountryCode = null;

        const effectiveRole = recipientRole || 'sender';
        if (!['sender', 'receiver', 'customer', 'consignee', 'driver'].includes(effectiveRole)) {
            return res.status(400).json({ error: 'Invalid recipient role' });
        }

        if (effectiveRole === 'sender') {
            targetPhone = targetPhone || shipment.origin?.phone || shipment.shipperPhone || shipment.customerPhone;
            targetCountryCode = shipment.origin?.phoneCountryCode || shipment.shipperPhoneCountryCode;
        } else if (effectiveRole === 'driver') {
            targetPhone = targetPhone || shipment.driverPhone;
            targetCountryCode = shipment.driverPhoneCountryCode;
        } else {
            targetPhone = targetPhone || shipment.destination?.phone || shipment.receiverPhone || shipment.consigneePhone;
            targetCountryCode = shipment.destination?.phoneCountryCode || shipment.receiverPhoneCountryCode || shipment.consigneePhoneCountryCode;
        }

        if (!targetPhone) {
            return res.status(400).json({ error: 'Recipient phone number is missing' });
        }

        const cleanReason = String(operatorReason || reason || '').trim();
        const hasBypass = hasQuietHoursBypass(req);
        const hasActorOrExceptionContext = Boolean(
            req.user?.id || cleanReason || quietHoursExceptionRequested || confirmed || isResend
        );
        const actorMeta = {
            ...(cleanReason ? { operatorReason: cleanReason } : {}),
            ...(req.user?.id ? { actorId: req.user.id, actorName: req.user.name || req.user.email || null } : {}),
            ...(quietHoursExceptionRequested ? { quietHoursExceptionRequested: true } : {}),
            ...(hasBypass ? { hasQuietHoursBypassPermission: true } : {}),
            ...(confirmed ? { confirmed: true } : {}),
            ...(isResend ? { isConfirmedResend: true } : {}),
            ...(hasActorOrExceptionContext ? { trigger: 'MANUAL_STAFF' } : {})
        };

        const requestedEvent = eventType || 'out_for_delivery';
        if (effectiveRole === 'sender' && chatwootNotificationService.isShipmentConfirmationEvent(requestedEvent)) {
            if (recipientPhone || customMessage || (templateName && templateName !== 'shipment_confirmation_2')) {
                return res.status(400).json({ error: 'Shipment confirmations use the approved shipper template and shipment phone' });
            }
            const result = await chatwootNotificationService.sendShipmentNotification(requestedEvent, shipment, {
                recipientRole: 'sender',
                templateName: 'shipment_confirmation_2',
                disableProviderFallback: true,
                force: Boolean(force),
                ...actorMeta
            });
            return respondWithDispatchOutcome(res, result, {
                successPayload: { success: true, result },
                defaultBlockedMessage: 'Shipment WhatsApp notification blocked by policy.',
                defaultQueuedMessage: 'Shipment WhatsApp notification queued for Kuwait quiet hours.'
            });
        }

        const result = await whatsappService.sendNotification({
            shipment,
            recipientRole: effectiveRole,
            recipientPhone: targetPhone,
            recipientCountryCode: targetCountryCode,
            recipientName: recipientName || (effectiveRole === 'driver' ? shipment.driverName : (effectiveRole === 'sender' ? (shipment.origin?.contactPerson || shipment.origin?.name) : shipment.customerName)),
            eventType: requestedEvent,
            templateName,
            customMessage,
            force: Boolean(force),
            ...actorMeta
        });

        return respondWithDispatchOutcome(res, result, {
            successPayload: { success: true, result },
            defaultBlockedMessage: 'Shipment WhatsApp notification blocked by policy.',
            defaultQueuedMessage: 'Shipment WhatsApp notification queued for Kuwait quiet hours.'
        });
    } catch (err) {
        logger.error(`[Shipment WhatsApp Send Error] ${sanitizeErrorMessage(err.message)}`);
        return res.status(500).json({ error: sanitizeErrorMessage(err.message) });
    }
}

/**
 * GET /api/whatsapp/templates
 * Retrieve available message templates from Meta WABA
 */
async function getMetaTemplates(req, res) {
    try {
        const templates = await whatsappService.getMetaTemplates();
        return res.json({ success: true, data: templates });
    } catch (err) {
        logger.error(`[WhatsApp Get Templates Controller Error] ${sanitizeErrorMessage(err.message)}`);
        return res.status(500).json({ success: false, error: 'Failed to retrieve WhatsApp templates' });
    }
}

/**
 * POST /api/admin/whatsapp/sync-telemetry
 * Pull recent delivery lifecycle telemetry (sent, delivered, read) from msg.target-kw.com
 * and sync them into Prisma shipmentNotificationLog records.
 */
async function syncMicroserviceTelemetry(req, res) {
    try {
        const { getSystemSettings } = require('../services/systemSettings.service');
        const axios = require('axios');
        const settings = getSystemSettings()?.whatsapp || {};
        const serviceUrl = String(settings.serviceUrl || 'https://msg.target-kw.com').replace(/\/+$/, '');
        const adminToken = process.env.ADMIN_TOKEN || 'target-admin-secret-token-2026';

        let microMessages = [];
        let microFetchError = null;
        try {
            const resp = await axios.get(`${serviceUrl}/api/stats/messages`, {
                params: { limit: 500 },
                headers: {
                    'Authorization': `Bearer ${adminToken}`,
                    'x-admin-token': adminToken
                },
                timeout: 8000
            });
            microMessages = resp.data?.messages || [];
        } catch (fetchErr) {
            microFetchError = fetchErr;
            logger.warn(`[Sync Telemetry] Could not fetch messages from microservice: ${sanitizeErrorMessage(fetchErr.message)}`);
        }

        let updatedCount = 0;
        let microserviceUpdatedCount = 0;
        for (const msg of microMessages) {
            if (!msg.wamid) continue;

            const targetLog = await prisma.shipmentNotificationLog.findFirst({
                where: {
                    OR: [
                        { providerMessageId: msg.wamid },
                        { chatwootMessageId: msg.wamid },
                        { chatwootMessageId: msg.id }
                    ]
                }
            });

            if (!targetLog) continue;

            const microStatus = String(msg.status || '').toUpperCase();
            const currentStatus = String(targetLog.status || '').toUpperCase();

            // Status precedence: READ (3) > DELIVERED (2) > SENT (1)
            const rank = { SENT: 1, DELIVERED: 2, READ: 3, FAILED: 2 };
            const newRank = rank[microStatus] || 1;
            const curRank = rank[currentStatus] || 1;

            const existingResp = (targetLog.responseJson && typeof targetLog.responseJson === 'object') ? targetLog.responseJson : {};
            let changed = false;
            const updatedResp = { ...existingResp };

            if (msg.deliveredAt && !updatedResp.deliveredAt) {
                updatedResp.deliveredAt = new Date(msg.deliveredAt).toISOString();
                changed = true;
            }
            if (msg.readAt && !updatedResp.readAt) {
                updatedResp.readAt = new Date(msg.readAt).toISOString();
                if (!updatedResp.deliveredAt) updatedResp.deliveredAt = updatedResp.readAt;
                changed = true;
            }

            let nextStatus = currentStatus;
            if (newRank > curRank) {
                nextStatus = microStatus;
                changed = true;
            }

            if (changed) {
                await prisma.shipmentNotificationLog.update({
                    where: { id: targetLog.id },
                    data: {
                        status: nextStatus,
                        responseJson: updatedResp
                    }
                });
                updatedCount++;
                microserviceUpdatedCount++;
            }
        }

        // Reconcile up to the last 50 recent Chatwoot logs still in SENT/SUBMITTED state
        let chatwootLogs = [];
        if (typeof prisma.shipmentNotificationLog?.findMany === 'function') {
            chatwootLogs = await prisma.shipmentNotificationLog.findMany({
                where: {
                    provider: { in: ['chatwoot', 'CHATWOOT'] },
                    status: { in: ['SENT', 'sent', 'SUBMITTED', 'submitted'] },
                    chatwootConversationId: { not: null },
                    chatwootMessageId: { not: null }
                },
                orderBy: { createdAt: 'desc' },
                take: 50
            }) || [];
        }

        const validChatwootLogs = chatwootLogs.filter(
            (log) => log && log.chatwootConversationId && log.chatwootMessageId
        );

        if (microFetchError && validChatwootLogs.length === 0) {
            return res.status(502).json({ error: `Could not reach WhatsApp microservice: ${sanitizeErrorMessage(microFetchError.message)}` });
        }

        let chatwootUpdatedCount = 0;
        if (validChatwootLogs.length > 0 && typeof chatwootNotificationService?.request === 'function') {
            const groupsByConv = new Map();
            for (const log of validChatwootLogs) {
                const accountId = String(log.chatwootAccountId || config.chatwoot?.accountId || '1').trim() || '1';
                const convId = String(log.chatwootConversationId).trim();
                const groupKey = `${accountId}:${convId}`;
                if (!groupsByConv.has(groupKey)) {
                    groupsByConv.set(groupKey, { accountId, convId, logs: [] });
                }
                groupsByConv.get(groupKey).logs.push(log);
            }

            const CHATWOOT_SYNC_MAP = {
                failed: 'FAILED',
                delivered: 'DELIVERED',
                read: 'READ'
            };

            for (const { accountId, convId, logs: convLogs } of groupsByConv.values()) {
                let cwMessages = [];
                try {
                    const cwRes = await chatwootNotificationService.request(
                        'get',
                        `/api/v1/accounts/${accountId}/conversations/${convId}/messages`
                    );
                    cwMessages = Array.isArray(cwRes?.payload)
                        ? cwRes.payload
                        : Array.isArray(cwRes?.data?.payload)
                            ? cwRes.data.payload
                            : Array.isArray(cwRes?.data)
                                ? cwRes.data
                                : Array.isArray(cwRes)
                                    ? cwRes
                                    : [];
                } catch (cwErr) {
                    logger.warn(`[Sync Telemetry] Could not fetch Chatwoot messages for conv ${convId}: ${sanitizeErrorMessage(cwErr.message)}`);
                    continue;
                }

                if (cwMessages.length === 0) continue;

                for (const log of convLogs) {
                    const matched = cwMessages.find((m) => m && String(m.id) === String(log.chatwootMessageId));
                    if (!matched) continue;

                    const externalError = matched.content_attributes?.external_error || matched.external_error || null;
                    const rawCwStatus = String(
                        matched.status || matched.content_attributes?.status || (externalError ? 'failed' : '')
                    ).trim().toLowerCase();
                    const nextCwStatus = CHATWOOT_SYNC_MAP[rawCwStatus] || (externalError ? 'FAILED' : null);
                    if (!nextCwStatus) continue;

                    const tsIso = parseChatwootMessageTimestamp(matched.updated_at || matched.created_at).toISOString();
                    const existingResp = (log.responseJson && typeof log.responseJson === 'object' && !Array.isArray(log.responseJson))
                        ? log.responseJson
                        : {};
                    const updatedResp = { ...existingResp, chatwootStatusUpdatedAt: tsIso };

                    if (matched.source_id) {
                        updatedResp.source_id = String(matched.source_id);
                        updatedResp.wamid = existingResp.wamid || String(matched.source_id);
                    }
                    if (externalError) {
                        const existingAttrs = (existingResp.content_attributes && typeof existingResp.content_attributes === 'object')
                            ? existingResp.content_attributes
                            : {};
                        updatedResp.content_attributes = { ...existingAttrs, external_error: String(externalError) };
                    }
                    if (nextCwStatus === 'DELIVERED') {
                        updatedResp.deliveredAt = existingResp.deliveredAt || tsIso;
                    } else if (nextCwStatus === 'READ') {
                        updatedResp.readAt = existingResp.readAt || tsIso;
                        updatedResp.deliveredAt = existingResp.deliveredAt || tsIso;
                    } else if (nextCwStatus === 'FAILED') {
                        updatedResp.failedAt = existingResp.failedAt || tsIso;
                    }

                    await prisma.shipmentNotificationLog.update({
                        where: { id: log.id },
                        data: {
                            status: nextCwStatus,
                            responseJson: updatedResp,
                            ...(nextCwStatus === 'FAILED' && externalError
                                ? { errorMessage: sanitizeErrorMessage(String(externalError)).slice(0, 1000) }
                                : {})
                        }
                    });
                    updatedCount++;
                    chatwootUpdatedCount++;
                }
            }
        }

        return res.json({
            success: true,
            totalFromMicroservice: microMessages.length,
            chatwootCheckedCount: validChatwootLogs.length,
            microserviceUpdatedCount,
            chatwootUpdatedCount,
            updatedCount,
            ...(microFetchError ? { microserviceWarning: sanitizeErrorMessage(microFetchError.message) } : {}),
            message: `Successfully synchronized telemetry: ${updatedCount} records updated.`
        });
    } catch (err) {
        logger.error(`[Sync Microservice Telemetry Error] ${sanitizeErrorMessage(err.message)}`);
        return res.status(500).json({ error: sanitizeErrorMessage(err.message) });
    }
}

/**
 * POST /api/admin/whatsapp/dispatch-queued
 * Safely batch-dispatches pending/queued notifications with atomic queue lease & row leases.
 */
async function dispatchQueuedNotifications(req, res) {
    const lockKey = 'whatsapp_admin_dispatch_queued';
    const leaseOwner = `admin-dispatch:${process.pid}:${Date.now()}`;
    let leaseAcquired = false;

    try {
        if (typeof whatsappDispatch.acquireQueueLease === 'function') {
            const lease = await whatsappDispatch.acquireQueueLease({
                lockKey,
                ownerId: leaseOwner,
                ttlMs: 120000
            });
            if (lease === false || (lease && lease.acquired === false)) {
                return res.status(409).json({
                    success: false,
                    error: 'Queued WhatsApp dispatch is already running on another worker'
                });
            }
            leaseAcquired = true;
        }

        const limit = Math.min(300, Math.max(1, parseInt(req.body?.limit || '200', 10)));
        const queuedLogs = await prisma.shipmentNotificationLog.findMany({
            where: {
                status: { in: ['QUEUED', 'queued', 'pending', 'PENDING'] },
                recipientRole: { in: ['sender', 'shipper', 'merchant'] }
            },
            include: {
                shipment: true
            },
            take: limit,
            orderBy: { createdAt: 'asc' }
        });

        if (queuedLogs.length === 0) {
            return res.json({
                success: true,
                message: 'No queued notifications found.',
                totalQueued: 0,
                dispatched: 0,
                skipped: 0,
                failed: 0
            });
        }

        let dispatched = 0;
        let skipped = 0;
        let failed = 0;

        for (const log of queuedLogs) {
            let rowLeaseClaimed = false;
            if (typeof whatsappDispatch.claimNotificationRowLease === 'function') {
                const rowLease = await whatsappDispatch.claimNotificationRowLease({
                    logId: log.id,
                    ownerId: leaseOwner,
                    ttlMs: 60000
                });
                if (rowLease === false || (rowLease && (rowLease.claimed === false || rowLease.acquired === false))) {
                    skipped++;
                    continue;
                }
                rowLeaseClaimed = true;
            }

            try {
                const roleGroup = ['sender', 'shipper', 'merchant'];

                const anySent = await prisma.shipmentNotificationLog.findFirst({
                    where: {
                        trackingNumber: log.trackingNumber,
                        eventType: log.eventType,
                        recipientRole: { in: roleGroup },
                        status: { in: ['submitted', 'SUBMITTED', 'submit', 'SUBMIT', 'accepted', 'ACCEPTED', 'SENT', 'sent', 'DELIVERED', 'delivered', 'READ', 'read'] },
                        id: { not: log.id }
                    }
                });

                if (anySent) {
                    await prisma.shipmentNotificationLog.update({
                        where: { id: log.id },
                        data: {
                            status: 'SKIPPED',
                            errorMessage: `Notification already delivered for this recipient role (Log ${anySent.id})`
                        }
                    });
                    skipped++;
                    continue;
                }

                const shipment = log.shipment || await prisma.shipment.findFirst({
                    where: { trackingNumber: log.trackingNumber }
                });

                if (!shipment) {
                    await prisma.shipmentNotificationLog.update({
                        where: { id: log.id },
                        data: { status: 'FAILED', errorMessage: 'Associated shipment record missing' }
                    });
                    failed++;
                    continue;
                }

                const sender = chatwootNotificationService.getNotificationTargets(log.eventType, shipment, 'sender')[0];
                if (!sender?.phone) {
                    await prisma.shipmentNotificationLog.update({
                        where: { id: log.id },
                        data: { status: 'SKIPPED', errorMessage: 'SENDER_PHONE_NOT_FOUND' }
                    });
                    skipped++;
                    continue;
                }

                let sendStatus;
                if (chatwootNotificationService.isShipmentConfirmationEvent(log.eventType)) {
                    const result = await chatwootNotificationService.sendShipmentNotification(log.eventType, shipment, {
                        recipientRole: 'sender',
                        templateName: 'shipment_confirmation_2',
                        disableProviderFallback: true,
                        existingLogId: log.id
                    });
                    sendStatus = result?.results?.[0]?.status;
                } else {
                    const result = await whatsappService.sendNotification({
                        shipment,
                        recipientRole: 'sender',
                        recipientPhone: sender.phone,
                        recipientName: sender.name,
                        eventType: log.eventType,
                        templateName: log.templateName,
                        force: false,
                        existingLogId: log.id
                    });
                    sendStatus = result?.status;
                }

                if (['submitted', 'submit', 'accepted', 'SENT', 'sent'].includes(sendStatus)) {
                    dispatched++;
                } else {
                    skipped++;
                }
            } catch (dispatchErr) {
                logger.warn(`[Batch Dispatch] Failed for ${log.trackingNumber} (${log.recipientRole}): ${sanitizeErrorMessage(dispatchErr.message)}`);
                failed++;
            } finally {
                if (rowLeaseClaimed && typeof whatsappDispatch.releaseNotificationRowLease === 'function') {
                    await whatsappDispatch.releaseNotificationRowLease({ logId: log.id, ownerId: leaseOwner }).catch(() => {});
                }
            }
        }

        return res.json({
            success: true,
            totalQueued: queuedLogs.length,
            dispatched,
            skipped,
            failed,
            message: `Batch processed: ${dispatched} sent, ${skipped} skipped (duplicates), ${failed} failed.`
        });
    } catch (err) {
        logger.error(`[Dispatch Queued Error] ${sanitizeErrorMessage(err.message)}`);
        return res.status(500).json({ error: sanitizeErrorMessage(err.message) });
    } finally {
        if (leaseAcquired && typeof whatsappDispatch.releaseQueueLease === 'function') {
            await whatsappDispatch.releaseQueueLease({ lockKey, ownerId: leaseOwner }).catch(() => {});
        }
    }
}

/**
 * GET /api/admin/whatsapp/fallback-approvals
 */
async function listFallbackApprovals(req, res) {
    try {
        const result = await whatsappFallbackApprovalService.listFallbackApprovals({
            status: req.query?.status || null,
            limit: req.query?.limit,
            offset: req.query?.offset
        });
        return res.json({ success: true, ...result });
    } catch (err) {
        logger.error(`[List Fallback Approvals Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to list fallback approvals');
    }
}

/**
 * POST /api/admin/whatsapp/fallback-approvals/:id/approve
 * Approve a pending fallback task and execute the operator-approved fallback dispatch.
 */
async function approveFallback(req, res) {
    try {
        const actor = getActorInfo(req);
        const approved = await whatsappFallbackApprovalService.approveFallback({
            approvalId: req.params.id,
            actorId: actor.actorId,
            actorName: actor.actorName,
            chosenProvider: req.body?.chosenProvider,
            chosenSenderId: req.body?.chosenSenderId,
            chosenSenderPhone: req.body?.chosenSenderPhone || null,
            chosenInboxId: req.body?.chosenInboxId || null,
            decisionReason: req.body?.decisionReason
        });

        let dispatchResult = null;
        let finalApproval = approved;

        const log = await prisma.shipmentNotificationLog.findUnique({
            where: { id: approved.notificationLogId },
            include: { shipment: true }
        });

        if (log) {
            const shipment = log.shipment || (log.trackingNumber
                ? await prisma.shipment.findFirst({ where: { trackingNumber: log.trackingNumber } })
                : null);

            if (shipment) {
                const role = String(log.recipientRole || 'sender').toLowerCase();
                const recipientPhone = ['sender', 'shipper', 'merchant'].includes(role)
                    ? (shipment.origin?.phone || shipment.shipperPhone || shipment.customerPhone)
                    : role === 'driver'
                        ? shipment.driverPhone
                        : (shipment.destination?.phone || shipment.receiverPhone || shipment.consigneePhone);

                if (recipientPhone) {
                    dispatchResult = await whatsappService.sendNotification({
                        shipment,
                        recipientRole: ['shipper', 'merchant'].includes(role) ? 'sender' : log.recipientRole,
                        recipientPhone,
                        recipientName: log.recipientName,
                        eventType: log.eventType,
                        templateName: log.templateName,
                        existingLogId: log.id,
                        preferredProvider: approved.chosenProvider,
                        chosenSenderId: approved.chosenSenderId,
                        chosenInboxId: approved.chosenInboxId,
                        fallbackApprovalId: approved.id,
                        operatorReason: approved.decisionReason,
                        initiatedById: actor.actorId,
                        initiatedByName: actor.actorName
                    });
                }
            }

            finalApproval = await whatsappFallbackApprovalService.markFallbackExecuted({
                approvalId: approved.id,
                attemptId: dispatchResult?.attemptId || null
            });
        }

        return res.json({
            success: true,
            approval: finalApproval,
            dispatchResult
        });
    } catch (err) {
        logger.error(`[Approve Fallback Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to approve fallback');
    }
}

/**
 * POST /api/admin/whatsapp/fallback-approvals/:id/reject
 */
async function rejectFallback(req, res) {
    try {
        const actor = getActorInfo(req);
        const approval = await whatsappFallbackApprovalService.rejectFallback({
            approvalId: req.params.id,
            actorId: actor.actorId,
            actorName: actor.actorName,
            decisionReason: req.body?.decisionReason
        });
        return res.json({ success: true, approval });
    } catch (err) {
        logger.error(`[Reject Fallback Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to reject fallback');
    }
}

/**
 * GET /api/admin/whatsapp/alerts
 */
async function listAlerts(req, res) {
    try {
        const result = await whatsappAlertService.listAlerts({
            status: req.query?.status,
            alertType: req.query?.alertType,
            severity: req.query?.severity,
            limit: req.query?.limit,
            offset: req.query?.offset
        });
        return res.json({ success: true, ...result });
    } catch (err) {
        logger.error(`[List Alerts Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to list operational alerts');
    }
}

/**
 * POST /api/admin/whatsapp/alerts/:id/acknowledge
 */
async function acknowledgeAlert(req, res) {
    try {
        const actor = getActorInfo(req);
        const alert = await whatsappAlertService.acknowledgeAlert({
            alertId: req.params.id,
            actorId: actor.actorId,
            actorName: actor.actorName,
            note: req.body?.note || req.body?.reason
        });
        return res.json({ success: true, alert });
    } catch (err) {
        logger.error(`[Acknowledge Alert Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to acknowledge operational alert');
    }
}

/**
 * POST /api/admin/whatsapp/alerts/:id/resolve
 */
async function resolveAlert(req, res) {
    try {
        const actor = getActorInfo(req);
        const alert = await whatsappAlertService.resolveAlert({
            alertId: req.params.id,
            actorId: actor.actorId,
            actorName: actor.actorName,
            resolutionNote: req.body?.resolutionNote || req.body?.note || req.body?.reason
        });
        return res.json({ success: true, alert });
    } catch (err) {
        logger.error(`[Resolve Alert Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to resolve operational alert');
    }
}

/**
 * POST /api/admin/whatsapp/alerts/sweep
 */
async function sweepAlerts(req, res) {
    try {
        const result = await whatsappAlertService.runOperationalAlertSweep({
            now: req.body?.now
        });
        return res.json({ success: true, ...result });
    } catch (err) {
        logger.error(`[Sweep Alerts Error] ${sanitizeErrorMessage(err.message)}`);
        return handleServiceError(res, err, 'Failed to run operational alert sweep');
    }
}

/**
 * GET /api/admin/whatsapp/config
 * Admin-only: retrieve WhatsApp configuration with masked secrets and event rules
 */
async function getWhatsAppConfig(req, res) {
    try {
        const whatsappConfig = await whatsAppConfigService.getConfig({ internal: false });
        const rules = await whatsAppConfigService.getRules();
        return res.json({
            success: true,
            config: whatsappConfig,
            rules
        });
    } catch (err) {
        logger.error(`[getWhatsAppConfig Error] ${sanitizeErrorMessage(err.message)}`);
        return res.status(500).json({ success: false, error: sanitizeErrorMessage(err.message) });
    }
}

/**
 * PUT /api/admin/whatsapp/config
 * Admin-only: update WhatsApp configuration and rules, preserving existing secrets
 */
async function updateWhatsAppConfig(req, res) {
    try {
        const { config: nextCfg, rules } = req.body || {};
        let updatedConfig = null;
        let updatedRules = null;

        if (nextCfg && typeof nextCfg === 'object') {
            updatedConfig = await whatsAppConfigService.updateConfig(nextCfg);
        } else {
            updatedConfig = await whatsAppConfigService.getConfig({ internal: false });
        }

        if (rules && Array.isArray(rules)) {
            updatedRules = await whatsAppConfigService.updateRules(rules);
        } else {
            updatedRules = await whatsAppConfigService.getRules();
        }

        return res.json({
            success: true,
            config: updatedConfig,
            rules: updatedRules
        });
    } catch (err) {
        logger.error(`[updateWhatsAppConfig Error] ${sanitizeErrorMessage(err.message)}`);
        return res.status(500).json({ success: false, error: sanitizeErrorMessage(err.message) });
    }
}

/**
 * POST /api/shipments/:trackingNumber/whatsapp/payment-link
 * Staff/Admin: trigger manual payment link notice via WhatsApp with custom checkout URL
 */
async function sendManualPaymentLinkNotice(req, res) {
    try {
        const { trackingNumber } = req.params;
        const {
            customPaymentUrl,
            paymentUrl,
            amount,
            recipientRole,
            recipientPhone,
            currency = 'KWD',
            operatorReason,
            reason,
            quietHoursExceptionRequested = false,
            confirmed = false
        } = req.body || {};

        const effectivePaymentUrl = customPaymentUrl || paymentUrl;

        if (!effectivePaymentUrl || typeof effectivePaymentUrl !== 'string') {
            return res.status(400).json({ success: false, error: 'Payment URL is required' });
        }

        const trimmedUrl = effectivePaymentUrl.trim();
        if (!trimmedUrl) {
            return res.status(400).json({ success: false, error: 'Payment URL cannot be empty' });
        }

        if (trimmedUrl.includes('\r') || trimmedUrl.includes('\n')) {
            return res.status(400).json({ success: false, error: 'CRLF injection rejected' });
        }

        try {
            const parsed = new URL(trimmedUrl);
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
                return res.status(400).json({ success: false, error: 'Payment URL must use secure HTTP or HTTPS protocol' });
            }
        } catch {
            return res.status(400).json({ success: false, error: 'Invalid URL format' });
        }

        let effectiveAmount = amount;
        if (effectiveAmount !== undefined && effectiveAmount !== null && effectiveAmount !== '') {
            const n = Number(effectiveAmount);
            if (!Number.isFinite(n) || n <= 0) {
                return res.status(400).json({ success: false, error: 'Amount must be greater than zero' });
            }
            effectiveAmount = n.toFixed(3);
        }

        const shipment = await prisma.shipment.findFirst({
            where: {
                OR: [
                    { trackingNumber },
                    { id: trackingNumber }
                ]
            }
        });

        if (!shipment) {
            return res.status(404).json({ success: false, error: 'Shipment not found' });
        }

        if (!canAccessShipment(req, shipment)) {
            return res.status(403).json({ success: false, error: 'Permission denied' });
        }

        const role = (recipientRole === 'sender' || recipientRole === 'shipper') ? 'sender' : 'receiver';
        const finalAmount = effectiveAmount || Number(shipment.remainingBalance || shipment.price || 0).toFixed(3);
        const cleanOperatorReason = String(operatorReason || reason || '').trim() || null;
        const hasBypass = hasQuietHoursBypass(req);

        const result = await whatsappService.sendPaymentLinkNotification({
            shipment,
            recipientRole: role,
            recipientPhone,
            paymentLink: trimmedUrl,
            amount: finalAmount,
            currency: shipment.currency || currency,
            ...(cleanOperatorReason ? { operatorReason: cleanOperatorReason } : {}),
            quietHoursExceptionRequested: Boolean(quietHoursExceptionRequested),
            hasQuietHoursBypassPermission: hasBypass,
            confirmed: Boolean(confirmed),
            trigger: 'MANUAL_STAFF',
            ...(req.user?.id ? { actorId: req.user.id, actorName: req.user.name || req.user.email || null } : {})
        });

        return respondWithDispatchOutcome(res, result, {
            successPayload: {
                success: true,
                message: 'Payment link notification dispatched',
                data: result
            },
            defaultBlockedMessage: 'Payment link notification blocked by WhatsApp policy.',
            defaultQueuedMessage: 'Payment link notification queued for Kuwait quiet hours.',
            includeDataOnQueue: true
        });
    } catch (err) {
        logger.error(`[sendManualPaymentLinkNotice Error] ${sanitizeErrorMessage(err.message)}`);
        return res.status(500).json({ success: false, error: sanitizeErrorMessage(err.message) });
    }
}

module.exports = {
    getNotificationLogs,
    getNotificationLogById,
    revealNotificationLog,
    exportNotificationLogsCsv,
    getNotificationReportSummary,
    resendNotification,
    manualSendNotification,
    sendShipmentWhatsApp,
    getMetaTemplates,
    syncMicroserviceTelemetry,
    dispatchQueuedNotifications,
    listFallbackApprovals,
    approveFallback,
    rejectFallback,
    listAlerts,
    acknowledgeAlert,
    resolveAlert,
    sweepAlerts,
    getWhatsAppConfig,
    updateWhatsAppConfig,
    sendManualPaymentLinkNotice
};
