const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const supportChatController = require('../controllers/supportChat.controller');

// All support routes are protected
router.use(authController.protect);
// Inbox threads, private notes and SSE are internal staff data.
router.use(authController.restrictTo('admin', 'staff', 'manager', 'accounting'));

// WhatsApp Approved Templates (Live synced from Chatwoot Inbox)
router.get('/templates', supportChatController.getTemplates);

// Conversations & Thread Operations
router.get('/conversations', supportChatController.getConversations);
router.get('/conversations/:id', supportChatController.getConversationById);
router.get('/conversations/:id/messages', supportChatController.getMessages);
router.get('/conversations/:id/window', supportChatController.get24hWindow);
router.post('/conversations/:id/messages', supportChatController.sendMessage);
router.post('/conversations/:id/status', supportChatController.toggleStatus);
router.post('/conversations/:id/labels', supportChatController.updateLabels);

// Logistics Context & Shipment Binding
router.get('/conversations/:id/context', supportChatController.getLogisticsContext);
router.get('/context', supportChatController.getLogisticsContext);
router.get('/shipments/:trackingNumber/conversations', supportChatController.getShipmentConversations);
router.get('/shipments/:trackingNumber/conversation', supportChatController.getShipmentConversation);
router.post('/shipments/:trackingNumber/conversation/messages', supportChatController.sendShipmentConversationMessage);

// Unread Badge Count
router.get('/unread-count', supportChatController.getUnreadCount);

// 1-Click Operational Actions
router.post('/actions/request-location', supportChatController.requestLocation);

// Real-Time Server-Sent Events (SSE)
router.get('/events', supportChatController.getEvents);

module.exports = router;
