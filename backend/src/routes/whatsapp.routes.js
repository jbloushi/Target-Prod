const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const { authorize, authorizeAny } = require('../middleware/authorize.middleware');
const whatsappWebhook = require('../controllers/whatsappWebhook.controller');
const adminWhatsAppLogs = require('../controllers/adminWhatsAppLogs.controller');

// Platform-only RBAC capability sets (never includes MANAGE_ORG_USERS / client / driver)
const PLATFORM_OPS_CAPS = ['MANAGE_SYSTEM_SETTINGS', 'VIEW_FINANCE', 'BOOK_CARRIERS', 'MANAGE_USERS'];
const PLATFORM_ADMIN_FINANCE_CAPS = ['MANAGE_SYSTEM_SETTINGS', 'VIEW_FINANCE'];

// Meta Webhook Public Verification (GET) and Incoming Delivery Receipt (POST)
router.get('/whatsapp/webhook', whatsappWebhook.verifyWebhook);
router.post('/whatsapp/webhook', whatsappWebhook.handleWebhookEvent);
router.get('/integrations/whatsapp/webhook', whatsappWebhook.verifyWebhook);
router.post('/integrations/whatsapp/webhook', whatsappWebhook.handleWebhookEvent);
router.get('/webhook', whatsappWebhook.verifyWebhook);
router.post('/webhook', whatsappWebhook.handleWebhookEvent);

// Admin WhatsApp Notification Audit Logs, Reports & Masked CSV Exports
router.get('/admin/whatsapp/logs', authController.protect, authorizeAny(...PLATFORM_OPS_CAPS), adminWhatsAppLogs.getNotificationLogs);
router.get('/admin/whatsapp/logs/export', authController.protect, authorizeAny(...PLATFORM_ADMIN_FINANCE_CAPS), adminWhatsAppLogs.exportNotificationLogsCsv);
router.get('/admin/whatsapp/logs/:id', authController.protect, authorizeAny(...PLATFORM_OPS_CAPS), adminWhatsAppLogs.getNotificationLogById);
router.post('/admin/whatsapp/logs/:id/reveal', authController.protect, authorizeAny(...PLATFORM_ADMIN_FINANCE_CAPS), adminWhatsAppLogs.revealNotificationLog);
router.get('/admin/whatsapp/reports/summary', authController.protect, authorizeAny(...PLATFORM_OPS_CAPS), adminWhatsAppLogs.getNotificationReportSummary);

// Admin WhatsApp Actions (Resend, Queue Drain, Manual Send, Microservice Telemetry Sync)
router.post('/admin/whatsapp/logs/:id/resend', authController.protect, authorizeAny(...PLATFORM_OPS_CAPS), adminWhatsAppLogs.resendNotification);
router.post('/admin/whatsapp/resend/:id', authController.protect, authorizeAny(...PLATFORM_OPS_CAPS), adminWhatsAppLogs.resendNotification);
router.post('/admin/whatsapp/sync-telemetry', authController.protect, authorizeAny(...PLATFORM_OPS_CAPS), adminWhatsAppLogs.syncMicroserviceTelemetry);
router.post('/admin/whatsapp/dispatch-queued', authController.protect, authorizeAny(...PLATFORM_OPS_CAPS), adminWhatsAppLogs.dispatchQueuedNotifications);
router.post('/admin/whatsapp/manual-send', authController.protect, authorizeAny(...PLATFORM_OPS_CAPS), adminWhatsAppLogs.manualSendNotification);

// Operator Fallback Approvals
router.get('/admin/whatsapp/fallback-approvals', authController.protect, authorizeAny(...PLATFORM_ADMIN_FINANCE_CAPS), adminWhatsAppLogs.listFallbackApprovals);
router.post('/admin/whatsapp/fallback-approvals/:id/approve', authController.protect, authorizeAny(...PLATFORM_ADMIN_FINANCE_CAPS), adminWhatsAppLogs.approveFallback);
router.post('/admin/whatsapp/fallback-approvals/:id/reject', authController.protect, authorizeAny(...PLATFORM_ADMIN_FINANCE_CAPS), adminWhatsAppLogs.rejectFallback);

// Operational Alerts
router.get('/admin/whatsapp/alerts', authController.protect, authorizeAny(...PLATFORM_ADMIN_FINANCE_CAPS), adminWhatsAppLogs.listAlerts);
router.post('/admin/whatsapp/alerts/sweep', authController.protect, authorizeAny(...PLATFORM_ADMIN_FINANCE_CAPS), adminWhatsAppLogs.sweepAlerts);
router.post('/admin/whatsapp/alerts/:id/acknowledge', authController.protect, authorizeAny(...PLATFORM_ADMIN_FINANCE_CAPS), adminWhatsAppLogs.acknowledgeAlert);
router.post('/admin/whatsapp/alerts/:id/resolve', authController.protect, authorizeAny(...PLATFORM_ADMIN_FINANCE_CAPS), adminWhatsAppLogs.resolveAlert);

// Manual WhatsApp Trigger from Shipment Details
router.post('/shipments/:trackingNumber/whatsapp/send', authController.protect, adminWhatsAppLogs.sendShipmentWhatsApp);

// Manual WhatsApp Payment Link Trigger
router.post('/shipments/:trackingNumber/whatsapp/payment-link', authController.protect, authorizeAny('MANAGE_USERS', 'BOOK_CARRIERS', 'MANAGE_SYSTEM_SETTINGS', 'MANAGE_FINANCE'), adminWhatsAppLogs.sendManualPaymentLinkNotice);

// Admin WhatsApp Configuration Settings (legacy /settings/whatsapp removed to avoid shadowing settings.routes.js)
router.get('/admin/whatsapp/config', authController.protect, authorize('MANAGE_SYSTEM_SETTINGS'), adminWhatsAppLogs.getWhatsAppConfig);
router.put('/admin/whatsapp/config', authController.protect, authorize('MANAGE_SYSTEM_SETTINGS'), adminWhatsAppLogs.updateWhatsAppConfig);

// Meta WhatsApp Message Templates
router.get('/whatsapp/templates', authController.protect, adminWhatsAppLogs.getMetaTemplates);

module.exports = router;
