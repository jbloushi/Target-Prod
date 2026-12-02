const express = require('express');
const router = express.Router();
const { body, param, query, validationResult } = require('express-validator');
const shipmentController = require('../controllers/shipment.controller');
const shipmentBookingController = require('../controllers/shipment-booking.controller');
const { check } = require('express-validator');
const logger = require('../utils/logger');
const authController = require('../controllers/auth.controller');
const { authorize, authorizeAny } = require('../middleware/authorize.middleware');
const { requireIdempotency } = require('../middleware/idempotency.middleware');
const { SHIPMENT_STATUSES } = require('../constants/statusConstants');

// Validation middleware
const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  next();
};

// Log all requests to this router
router.use((req, res, next) => {
  logger.info(`[DEBUG] Shipment Router Hit: ${req.method} ${req.path}`);
  next();
});

// Public routes must come first and be unprotected
// Public: Get basic shipment info
router.get('/public/:trackingNumber', shipmentController.getPublicShipment);

// Public: Check Return Eligibility
router.get(
  '/public/:trackingNumber/return-eligibility',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.checkReturnEligibility
);

// Public: Create Self-Service Return Waybill
router.post(
  '/public/:trackingNumber/create-return',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    body('returnReason').isString().notEmpty().withMessage('Return reason is required'),
    validate
  ],
  shipmentController.createPublicReturn
);

// Protect all routes after this middleware
router.use(authController.protect);

// Static/Fixed routes MUST come before parameterized routes (/:trackingNumber)
router.get('/stats', (req, res, next) => {
  logger.info(`[DEBUG] Shipment Stats Route Hit: ${req.method} ${req.path}`);
  next();
}, shipmentController.getShipmentStats);

router.get('/triage', (req, res, next) => {
  logger.info(`[DEBUG] Shipment Triage Route Hit: ${req.method} ${req.path}`);
  next();
}, shipmentController.getTriageShipments);

router.get('/carriers', (req, res, next) => {
  logger.info(`[DEBUG] Routing to getAvailableCarriers`);
  next();
}, shipmentBookingController.getAvailableCarriers);

// Get all shipments (Standard list)
router.get('/', shipmentController.getAllShipments);

// Package Templates (System + Organization Custom)
router.get('/package-templates', shipmentBookingController.getPackageTemplates);
router.post('/package-templates', shipmentBookingController.savePackageTemplate);

// Get rate quotes
router.post('/quote', shipmentBookingController.getQuotes);

// Bulk Consignment Import (CSV / Excel)
router.post('/bulk-import', authorize('CREATE_SHIPMENTS'), shipmentController.bulkImportShipments);

// Carrier Dispatch & Handover Manifest
router.post('/manifest', shipmentController.generateCarrierManifest);

// Automated Carrier Cron Sync Trigger (Admin / Staff)
router.post('/cron/sync-carriers', authorize('VIEW_ALL_SHIPMENTS'), shipmentController.triggerCarrierSync);

// Export Undelivered Shipments Tracking & Aging Log (Admin / Manager / Accounting CSV)
router.get('/export/undelivered-log', authorize('VIEW_ALL_SHIPMENTS'), shipmentController.exportUndeliveredShipmentsLog);



// Get shipments near a location
router.get(
  '/nearby',
  [
    query('longitude').isFloat({ min: -180, max: 180 }).withMessage('Valid longitude is required'),
    query('latitude').isFloat({ min: -90, max: 90 }).withMessage('Valid latitude is required'),
    query('maxDistance').optional().isInt({ min: 1, max: 100000 }).withMessage('Max distance must be between 1 and 100,000 meters'),
    validate
  ],
  shipmentController.getNearbyShipments
);

// Create a new shipment
router.post('/', authorize('CREATE_SHIPMENTS'), shipmentController.createShipment);

// Get shipment by tracking number
router.get(
  '/:trackingNumber',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.getShipmentByTrackingNumber
);

// Delete shipment (admin only)
router.delete(
  '/:trackingNumber',
  authorize('MANAGE_USERS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.deleteShipment
);

// Update shipment details (General)
router.patch(
  '/:trackingNumber',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    body('status').optional().isIn(SHIPMENT_STATUSES),
    validate
  ],
  shipmentController.updateShipment
);



// Update shipment location
router.patch(
  '/:trackingNumber/location',
  authorize('UPDATE_SHIPMENT_LOCATION'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    body('coordinates').isArray({ min: 2, max: 2 }).withMessage('Invalid coordinates'),
    body('address').isString().notEmpty().withMessage('Address is required'),
    body('status').optional().isIn(['pending', 'in_transit', 'out_for_delivery', 'delivered', 'exception', 'cancelled']),
    body('description').optional().isString(),
    validate
  ],
  shipmentController.updateShipmentLocation
);

// Update shipment status
router.patch('/:trackingNumber/status', shipmentController.updateShipmentStatus);

// Confirm Delivery with Proof of Delivery (POD)
router.post('/:trackingNumber/deliver', shipmentController.confirmDeliveryWithPod);

// Record Delivery Exception (GPS + photo/notes validation)
router.post('/:trackingNumber/exception', shipmentController.recordDeliveryException);

// Batch Driver Pickup Scan
router.post('/pickup-scan', shipmentController.driverPickupScan);

// Get shipment history
router.get(
  '/:trackingNumber/history',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.getShipmentHistory
);

// Get shipment ETA
router.get(
  '/:trackingNumber/eta',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.getShipmentETA
);

// Get shipment route distance
router.get(
  '/:trackingNumber/distance',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.getShipmentRouteDistance
);

// Generate Shipment Label (Internal/HTML)
router.get(
  '/:trackingNumber/label',
  authorize('VIEW_DOCUMENTS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.generateLabel
);

// View Shipment Commercial / Customs Invoice (Official Carrier PDF)
router.get(
  '/:trackingNumber/invoice',
  authorize('VIEW_DOCUMENTS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.generateInvoice
);

// Serve Shipment Document (Secure/Hosted PDF)
router.get(
  '/:trackingNumber/documents/:filename',
  authorize('VIEW_DOCUMENTS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    param('filename').isString().notEmpty().withMessage('Valid filename is required'),
    validate
  ],
  shipmentController.serveDocument
);

// Upload Custom or External Shipment Document (PDF)
router.post(
  '/:trackingNumber/documents/upload',
  authorize('BOOK_CARRIERS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    body('base64Data').isString().notEmpty().withMessage('Valid base64 document content is required'),
    validate
  ],
  shipmentController.uploadShipmentDocument
);

// Update shipment location manually
router.patch(
  '/:trackingNumber/location/manual',
  authorize('UPDATE_SHIPMENT_LOCATION'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    body('coordinates').isArray({ min: 2, max: 2 }).withMessage('Invalid coordinates'),
    body('address').isString().notEmpty().withMessage('Address is required'),
    body('status').optional().isIn(['pending', 'in_transit', 'out_for_delivery', 'delivered', 'exception', 'cancelled']),
    body('description').optional().isString(),
    validate
  ],
  shipmentController.updateShipmentLocationManually
);

// Add a checkpoint to shipment
router.post(
  '/:trackingNumber/checkpoints',
  authorize('MANAGE_SHIPMENT_CHECKPOINTS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    body('location').isObject().withMessage('Location is required'),
    body('location.coordinates').isArray({ min: 2, max: 2 }).withMessage('Invalid coordinates'),
    body('location.address').isString().notEmpty().withMessage('Address is required'),
    body('name').isString().notEmpty().withMessage('Checkpoint name is required'),
    validate
  ],
  shipmentController.addCheckpoint
);

// Driver Pickup Scan
router.post(
  '/:trackingNumber/pickup',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.pickupShipment
);

// Warehouse Handover Scan (Inbound)
router.post(
  '/:trackingNumber/warehouse/scan',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.processWarehouseScan
);


// Get booking-time carrier options (service + optional services)
router.get(
  '/:trackingNumber/booking-options',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentBookingController.getBookingOptions
);

// List conversion target carriers for an internal shipment
router.get(
  '/:trackingNumber/conversion-targets',
  authorize('BOOK_CARRIERS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentBookingController.getInternalShipmentConversionTargets
);

// Convert an internal shipment to a new carrier-backed shipment
router.post(
  '/:trackingNumber/convert-carrier',
  authorize('BOOK_CARRIERS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    body('carrierCode').isString().notEmpty().withMessage('Target carrier is required'),
    body('serviceCode').optional().isString(),
    validate
  ],
  shipmentBookingController.convertInternalShipmentToCarrier
);

// Submit to Carrier (platform staff with booking capability)
router.post(
  '/:trackingNumber/book',
  authorize('BOOK_CARRIERS'),
  requireIdempotency,
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentBookingController.bookWithCarrier
);

// Generate or re-fetch Carrier AWB and Invoice from carrier
router.post(
  '/:trackingNumber/carrier-documents/generate',
  authorize('BOOK_CARRIERS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentBookingController.generateCarrierDocuments
);

router.post(
  '/:trackingNumber/target-receipt/generate',
  authorize('VIEW_DOCUMENTS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentBookingController.generateTargetShipmentReceipt
);

router.get(
  '/:trackingNumber/internal-cost-receipt',
  authorize('VIEW_COST_DATA'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentBookingController.downloadInternalShipmentReceipt
);

// Update a checkpoint
router.patch(
  '/:trackingNumber/checkpoints/:checkpointId',
  authorize('MANAGE_SHIPMENT_CHECKPOINTS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    param('checkpointId').isString().notEmpty().withMessage('Valid checkpoint ID is required'),
    validate
  ],
  shipmentController.updateCheckpoint
);

// Delete a checkpoint
router.delete(
  '/:trackingNumber/checkpoints/:checkpointId',
  authorize('MANAGE_SHIPMENT_CHECKPOINTS'),
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    param('checkpointId').isString().notEmpty().withMessage('Valid checkpoint ID is required'),
    validate
  ],
  shipmentController.deleteCheckpoint
);

// Update public tracking settings
router.patch(
  '/:trackingNumber/public-settings',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    body('allowPublicLocationUpdate').optional().isBoolean(),
    body('allowPublicInfoUpdate').optional().isBoolean(),
    validate
  ],
  shipmentController.updatePublicSettings
);

// Send payment link via WhatsApp (Chatwoot)
router.post(
  '/:trackingNumber/send-payment-link',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    body('recipientRole').optional().isIn(['sender', 'receiver']).withMessage('recipientRole must be sender or receiver'),
    validate
  ],
  shipmentController.sendPaymentLink
);

// Get Audit Logs for shipment address modifications (Admin / Staff / Superadmin)
router.get(
  '/:trackingNumber/audit-logs',
  [
    param('trackingNumber').isString().notEmpty().withMessage('Valid tracking number is required'),
    validate
  ],
  shipmentController.getShipmentAuditLogs
);

module.exports = router;
