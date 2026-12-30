import axios from 'axios';
import { getApiBaseUrl, isDevelopmentMode, isProductionMode } from '../utils/env';

// Use environment variable if available, otherwise use a relative URL that works in both development and production
const normalizeApiUrl = (raw) => {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';

  if (!trimmed || trimmed === '/' || trimmed === './') return '/api';

  if (/^https?:\/\//i.test(trimmed)) {
    const clean = trimmed.replace(/\/+$/, '');
    return clean.endsWith('/api') ? clean : `${clean}/api`;
  }

  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const clean = normalized.replace(/\/+$/, '');
  return clean.endsWith('/api') ? clean : `${clean}/api`;
};

const API_URL = normalizeApiUrl(getApiBaseUrl());

// Derived from API_URL, removing the /api suffix if it exists
export const BACKEND_URL = API_URL.endsWith('/api')
  ? API_URL.slice(0, -4)
  : API_URL;

export { API_URL };

const SENSITIVE_ERROR_KEY = /(password|token|secret|api[_-]?key|authorization|cookie|session[_-]?id|payment[_-]?link|checkout[_-]?url)/i;
const redactErrorText = (value) => String(value)
  .replace(/(\bBearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
  .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|verify[_-]?token|password|secret|authorization|session_id)=)[^&\s]+/gi, '$1[REDACTED]')
  .replace(/([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|verify[_-]?token|session_id)=)[^&\s]+/gi, '$1[REDACTED]');
const redactErrorValue = (value, depth = 0) => {
  if (typeof value === 'string') return redactErrorText(value);
  if (Array.isArray(value)) return value.map((item) => redactErrorValue(item, depth + 1));
  if (!value || typeof value !== 'object' || depth > 5) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    key,
    SENSITIVE_ERROR_KEY.test(key) ? '[REDACTED]' : redactErrorValue(item, depth + 1)
  ]));
};

export const redactFailedRequest = (error) => {
  if (typeof error?.message === 'string') error.message = redactErrorText(error.message);
  if (error?.response && error.response.data !== undefined) {
    error.response.data = redactErrorValue(error.response.data);
  }
  const configs = new Set([error?.config, error?.response?.config].filter(Boolean));
  for (const config of configs) {
    // Service-level catches sometimes log Axios errors directly. Strip request
    // data that can contain credentials, user input, or personal identifiers.
    config.headers = {};
    config.data = undefined;
    config.params = undefined;
    if (typeof config.url === 'string') config.url = config.url.split('?')[0];
  }
  if (error?.response) error.response.request = undefined;
  if (error?.response) error.response.headers = {};
  if (error?.request) error.request = '[request details redacted]';
};

const api = axios.create({
  baseURL: API_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Authentication is carried by a server-issued HttpOnly session cookie.
api.interceptors.request.use(
  config => {
    const method = String(config.method || '').toLowerCase();
    if (['post', 'put', 'patch', 'delete'].includes(method)) {
      if (!config.headers['Idempotency-Key'] && !config.headers['idempotency-key']) {
        config.headers['Idempotency-Key'] = `req-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
      }
    }
    return config;
  },
  error => Promise.reject(error)
);

// Add response interceptor for better error handling
api.interceptors.response.use(
  response => {
    // Guardrail: API endpoints should not return HTML documents.
    const contentType = String(response?.headers?.['content-type'] || '').toLowerCase();
    if (contentType.includes('text/html')) {
      const requestPath = String(response?.config?.url || '').split('?')[0];
      const requestUrl = `${response?.config?.baseURL || ''}${requestPath}`;
      const routingError = new Error(`API returned HTML instead of JSON for ${requestUrl}. Check VITE_API_URL and reverse-proxy /api routing.`);
      routingError.code = 'API_HTML_RESPONSE';
      throw routingError;
    }

    return response;
  },
  error => {
    redactFailedRequest(error);

    if (error.response) {
      // Keep browser diagnostics limited to non-sensitive error metadata.
      if (error.response.status !== 401) {
        console.error('[API] Request failed', {
          status: error.response.status,
          code: error.code || 'HTTP_ERROR'
        });
      }

      const errorData = error.response.data;

      // Extract the most useful error message
      if (errorData.details && isDevelopmentMode()) {
        // Use detailed error in development
        error.message = typeof errorData.details === 'object' ? JSON.stringify(errorData.details) : errorData.details;
      } else if (errorData.error) {
        error.message = typeof errorData.error === 'object' ? (errorData.error.message || JSON.stringify(errorData.error)) : errorData.error;
      } else if (errorData.message) {
        error.message = errorData.message;
      } else if (typeof errorData === 'string') {
        error.message = errorData;
      } else {
        error.message = `Server error (${error.response.status})`;
      }
    } else if (error.request) {
      // The request was made but no response was received
      console.error('[API] No response from server', { code: error.code || 'NETWORK_ERROR' });
      error.message = 'No response from server. Please check your connection.';
    } else {
      // Something happened in setting up the request that triggered an Error
      console.error('[API] Request setup failed', { code: error.code || 'REQUEST_ERROR' });
      if (!error.message) {
        error.message = 'Request failed. Please try again.';
      }
    }
    return Promise.reject(error);
  }
);

export const shipmentService = {
  // Get all shipments
  getAllShipments: async (filters = {}) => {
    try {
      const response = await api.get('shipments', { params: filters });
      return response.data;
    } catch (error) {
      console.error('Error fetching shipments:', error);
      throw error;
    }
  },

  // Get shipment stats
  getShipmentStats: async (filters = {}) => {
    try {
      const response = await api.get('shipments/stats', { params: filters });
      return response.data;
    } catch (error) {
      console.error('Error fetching shipment stats:', error);
      throw error;
    }
  },

  // Get active triage and exception consignments requiring operator action
  getTriageShipments: async (filters = {}) => {
    try {
      const response = await api.get('shipments/triage', { params: filters });
      return response.data;
    } catch (error) {
      console.error('Error fetching triage shipments:', error);
      throw error;
    }
  },

  // Get shipment by tracking number
  getShipment: async (trackingNumber) => {
    try {
      const response = await api.get(`shipments/${trackingNumber}`);

      // Check if the response has the expected format
      if (!response.data) {
        throw new Error('Invalid response from server');
      }

      // If the response has a data property, return that, otherwise return the whole response
      return response.data.data ? response.data : response.data;
    } catch (error) {
      console.error('Error fetching shipment :', error);

      // Enhance error message
      if (error.response && error.response.status === 404) {
        error.message = `Shipment with tracking number ${trackingNumber} not found`;
      } else if (!error.message) {
        error.message = `Failed to fetch shipment details for ${trackingNumber}`;
      }

      throw error;
    }
  },

  getAvailableCarriers: async (userId, options = {}) => {
    try {
      const params = new URLSearchParams();
      if (userId) params.set('userId', userId);
      if (options.scope) params.set('scope', options.scope);
      const query = params.toString();
      const response = await api.get(`shipments/carriers${query ? `?${query}` : ''}`);
      return response.data;
    } catch (error) {
      console.error('Error fetching carriers:', error);
      throw error;
    }
  },

  // Get Rate Quotes
  getQuotes: async (quoteData) => {
    try {
      const response = await api.post('shipments/quote', quoteData);
      return response.data;
    } catch (error) {
      console.error('Error fetching quotes:', error);
      throw error;
    }
  },

  // Get package templates
  getPackageTemplates: async () => {
    try {
      const response = await api.get('shipments/package-templates');
      return response.data;
    } catch (error) {
      console.error('Error fetching package templates:', error);
      throw error;
    }
  },

  // Save custom package template
  savePackageTemplate: async (templateData) => {
    try {
      const response = await api.post('shipments/package-templates', templateData);
      return response.data;
    } catch (error) {
      console.error('Error saving package template:', error);
      throw error;
    }
  },

  // Create new shipment
  createShipment: async (shipmentData) => {
    try {
      const response = await api.post('shipments', shipmentData);

      // Check if the response has the expected format
      if (!response.data) {
        throw new Error('Invalid response from server');
      }

      return response.data;
    } catch (error) {
      console.error('Error creating shipment:', error);

      // Enhance error message
      if (error.response && error.response.data) {
        const errorData = error.response.data;
        // If the server returned validation errors, format them nicely
        if (errorData.errors && Array.isArray(errorData.errors)) {
          const errorMessages = errorData.errors.map(err => err.msg || err.message).join(', ');
          error.message = `Validation error: ${errorMessages}`;
        } else if (errorData.error) {
          error.message = errorData.error;
        } else if (errorData.message) {
          error.message = errorData.message;
        }
      } else if (!error.message) {
        error.message = 'Failed to create shipment. Please try again later.';
      }

      throw error;
    }
  },

  // Bulk Import Shipments (CSV / Excel)
  bulkImport: async (payload) => {
    try {
      const response = await api.post('shipments/bulk-import', payload);
      return response.data;
    } catch (error) {
      console.error('Error bulk importing shipments:', error);
      throw error;
    }
  },

  // Delete shipment
  deleteShipment: async (trackingNumber) => {
    try {
      const response = await api.delete(`shipments/${trackingNumber}`);
      return response.data;
    } catch (error) {
      console.error('Error deleting shipment :', error);
      throw error;
    }
  },

  // Update shipment details (General)
  updateShipmentDetails: async (trackingNumber, updates) => {
    try {
      const response = await api.patch(`shipments/${trackingNumber}`, updates);
      return response.data;
    } catch (error) {
      console.error('Error updating shipment details :', error);
      throw error;
    }
  },

  updateShipment: async (trackingNumber, updates) => {
    try {
      const response = await api.patch(`shipments/${trackingNumber}`, updates);
      return response.data;
    } catch (error) {
      console.error('Error updating shipment :', error);
      throw error;
    }
  },

  // Update shipment location

  // Update shipment location
  updateLocation: async (trackingNumber, locationData) => {
    try {
      const response = await api.patch(`shipments/${trackingNumber}/location`, locationData);
      return response.data;
    } catch (error) {
      console.error('Error updating location for shipment :', error);
      throw error;
    }
  },

  // Update shipment status
  updateStatus: async (trackingNumber, statusData) => {
    try {
      const response = await api.patch(`shipments/${trackingNumber}/status`, statusData);
      return response.data;
    } catch (error) {
      console.error('Error updating status for shipment :', error);
      throw error;
    }
  },

  // Driver: Scan to Pickup (supports single or batch trackingNumbers[] + freight collection)
  driverPickupScan: async (trackingNumber, payload = {}) => {
    try {
      const target = trackingNumber || payload?.trackingNumbers?.[0] || 'batch';
      const response = await api.post(`shipments/${encodeURIComponent(target)}/pickup`, payload);
      return response.data;
    } catch (error) {
      console.error('Error processing driver pickup for :', error);
      // The UI (DriverScannerPage) uses try/catch blocks.
      throw error;
    }
  },

  // Warehouse: Scan Inbound (Handover)
  warehouseScan: async (trackingNumber, payload = {}) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/warehouse/scan`, payload);
      return response.data;
    } catch (error) {
      console.error('Error processing warehouse scan for :', error);
      throw error;
    }
  },

  // Send Pay-by-Link via WhatsApp (Inbox)
  sendPaymentLink: async (trackingNumber, payload = {}) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/send-payment-link`, payload);
      return response.data;
    } catch (error) {
      console.error('Error sending payment link for :', error);
      throw error;
    }
  },

  getBookingOptions: async (trackingNumber, carrierCode = 'DGR') => {
    try {
      const response = await api.get(`shipments/${trackingNumber}/booking-options`, { params: { carrierCode } });
      return response.data;
    } catch (error) {
      console.error('Error fetching booking options for shipment :', error);
      throw error;
    }
  },

  getInternalShipmentConversionTargets: async (trackingNumber) => {
    try {
      const response = await api.get(`shipments/${trackingNumber}/conversion-targets`);
      return response.data;
    } catch (error) {
      console.error('Error fetching conversion targets for shipment :', error);
      throw error;
    }
  },

  // Submit to Carrier (Generic Carrier Booking)
  bookShipment: async (trackingNumber, carrierCode = 'DGR', optionalServiceCodes = [], isAsync = false) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/book?async=${isAsync}`, {
        carrierCode,
        optionalServiceCodes,
        async: isAsync
      });
      return response.data;
    } catch (error) {
      console.error('Error submitting shipment to :', error);
      throw error;
    }
  },

  // Generate or re-fetch Carrier AWB and Invoice from carrier
  generateCarrierDocuments: async (trackingNumber, options = {}) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/carrier-documents/generate`, options);
      return response.data;
    } catch (error) {
      console.error('Error generating carrier documents for :', error);
      throw error;
    }
  },

  generateTargetShipmentReceipt: async (trackingNumber, options = {}) => {
    const response = await api.post(`shipments/${trackingNumber}/target-receipt/generate`, options);
    return response.data;
  },

  downloadInternalShipmentReceipt: async (trackingNumber) => {
    const response = await api.get(`shipments/${trackingNumber}/internal-cost-receipt`, { responseType: 'blob' });
    return response.data;
  },

  ensureInternalShipmentReceipt: async (trackingNumber) => {
    const response = await api.get(`shipments/${trackingNumber}/internal-cost-receipt`, { params: { ensureOnly: true } });
    return response.data;
  },

  // Upload custom/external PDF document (AWB, invoice, POD, customs)
  uploadDocument: async (trackingNumber, data) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/documents/upload`, data);
      return response.data;
    } catch (error) {
      console.error('Error uploading document for :', error);
      throw error;
    }
  },

  convertInternalShipment: async (trackingNumber, payload) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/convert-carrier`, payload);
      return response.data;
    } catch (error) {
      console.error('Error converting internal shipment :', error);
      throw error;
    }
  },

  // Get shipment ETA
  getETA: async (trackingNumber) => {
    try {
      const response = await api.get(`shipments/${trackingNumber}/eta`);
      return response.data;
    } catch (error) {
      console.error('Error fetching ETA for shipment :', error);
      throw error;
    }
  },

  // Get shipment history
  getHistory: async (trackingNumber) => {
    try {
      const response = await api.get(`/shipments/${trackingNumber}/history`);
      return response.data;
    } catch (error) {
      console.error('Error fetching history for shipment :', error);
      throw error;
    }
  },

  // Get shipment route distance
  getRouteDistance: async (trackingNumber) => {
    try {
      const response = await api.get(`/shipments/${trackingNumber}/distance`);
      return response.data;
    } catch (error) {
      console.error('Error fetching route distance for shipment :', error);
      throw error;
    }
  },

  // Update shipment location manually
  updateLocationManually: async (trackingNumber, locationData) => {
    try {
      const response = await api.patch(`/shipments/${trackingNumber}/location/manual`, locationData);
      return response.data;
    } catch (error) {
      console.error('Error updating location manually for shipment :', error);
      throw error;
    }
  },

  // Add a checkpoint to a shipment
  addCheckpoint: async (trackingNumber, checkpointData) => {
    try {
      const response = await api.post(`/shipments/${trackingNumber}/checkpoints`, checkpointData);
      return response.data;
    } catch (error) {
      console.error('Error adding checkpoint to shipment :', error);
      throw error;
    }
  },

  // Update a checkpoint
  updateCheckpoint: async (trackingNumber, checkpointId, checkpointData) => {
    try {
      const response = await api.patch(`/shipments/${trackingNumber}/checkpoints/${checkpointId}`, checkpointData);
      return response.data;
    } catch (error) {
      console.error('Error updating checkpoint for shipment :', error);
      throw error;
    }
  },

  // Delete a checkpoint
  deleteCheckpoint: async (trackingNumber, checkpointId) => {
    try {
      const response = await api.delete(`/shipments/${trackingNumber}/checkpoints/${checkpointId}`);
      return response.data;
    } catch (error) {
      console.error('Error deleting checkpoint for shipment :', error);
      throw error;
    }
  },

  // Update public tracking settings
  updatePublicSettings: async (trackingNumber, settings) => {
    try {
      const response = await api.patch(`/shipments/${trackingNumber}/public-settings`, settings);
      return response.data;
    } catch (error) {
      console.error('Error updating public settings for shipment :', error);
      throw error;
    }
  },

  // Pickup Requests (Operations Smoothing Phase 1)
  createPickupRequest: async (pickupData) => {
    try {
      const response = await api.post('/pickups', pickupData);
      return response.data;
    } catch (error) {
      console.error('Error creating pickup request:', error);
      throw error;
    }
  },

  getAllPickupRequests: async () => {
    try {
      const response = await api.get('/pickups');
      return response.data;
    } catch (error) {
      console.error('Error fetching pickup requests:', error);
      throw error;
    }
  },

  getPickupRequest: async (id) => {
    try {
      const response = await api.get(`/pickups/${id}`);
      return response.data;
    } catch (error) {
      console.error('Error fetching pickup request :', error);
      throw error;
    }
  },

  updatePickupRequest: async (id, data) => {
    try {
      const response = await api.patch(`/pickups/${id}`, data);
      return response.data;
    } catch (error) {
      console.error('Error updating pickup request :', error);
      throw error;
    }
  },

  approvePickupRequest: async (id) => {
    try {
      const response = await api.post(`/pickups/${id}/approve`);
      return response.data;
    } catch (error) {
      console.error('Error approving pickup request :', error);
      // Pass through specific error messages
      if (error.response?.data?.error) {
        throw new Error(error.response.data.error);
      }
      throw error;
    }
  },

  rejectPickupRequest: async (id, reason) => {
    try {
      const response = await api.post(`/pickups/${id}/reject`, { reason });
      return response.data;
    } catch (error) {
      console.error('Error rejecting pickup request :', error);
      throw error;
    }
  },

  deletePickupRequest: async (id) => {
    try {
      const response = await api.delete(`/pickups/${id}`);
      return response.data;
    } catch (error) {
      console.error('Error deleting pickup request :', error);
      throw error;
    }
  },

  // Generate Carrier Dispatch & Handover Manifest
  generateCarrierManifest: async (payload = {}) => {
    try {
      const response = await api.post('shipments/manifest', payload);
      return response.data;
    } catch (error) {
      console.error('Error generating carrier manifest:', error);
      throw error;
    }
  },

  // Confirm Delivery with Proof of Delivery (POD)
  confirmDeliveryWithPod: async (trackingNumber, payload = {}) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/deliver`, payload);
      return response.data;
    } catch (error) {
      console.error('Error confirming delivery for :', error);
      throw error;
    }
  },

  // Check Return Eligibility (Public)
  checkReturnEligibility: async (trackingNumber) => {
    try {
      const response = await api.get(`shipments/public/${trackingNumber}/return-eligibility`);
      return response.data;
    } catch (error) {
      console.error('Error checking return eligibility for :', error);
      throw error;
    }
  },

  // Create Self-Service Return (Public)
  createPublicReturn: async (trackingNumber, payload = {}) => {
    try {
      const response = await api.post(`shipments/public/${trackingNumber}/create-return`, payload);
      return response.data;
    } catch (error) {
      console.error('Error creating return for :', error);
      throw error;
    }
  },

  // Trigger Carrier Tracking Cron Sync (Admin/Staff)
  triggerCarrierSync: async (payload = {}) => {
    try {
      const response = await api.post('shipments/cron/sync-carriers', payload);
      return response.data;
    } catch (error) {
      console.error('Error triggering carrier sync:', error);
      throw error;
    }
  },

  // Download Undelivered Shipments Tracking & Aging Log (CSV)
  downloadUndeliveredLog: async (filters = {}) => {
    try {
      const params = new URLSearchParams();
      if (filters.carrier && filters.carrier !== 'ALL') params.append('carrier', filters.carrier);
      if (filters.status && filters.status !== 'all') params.append('status', filters.status);
      if (filters.tier && filters.tier !== 'all') params.append('tier', filters.tier);
      if (filters.organizationId && filters.organizationId !== 'all') params.append('organizationId', filters.organizationId);

      const response = await api.get(`shipments/export/undelivered-log?${params.toString()}`, {
        responseType: 'blob'
      });
      return response.data;
    } catch (error) {
      console.error('Error downloading undelivered log:', error);
      throw error;
    }
  },

  // Seed database with sample data (development only)
  seedDatabase: async (req, res) => {
    if (isProductionMode()) {
      return res.status(403).json({ success: false, error: 'Seeding disabled in production' });
    }
    try {
      const response = await api.post('/shipments/seed');
      return response.data;
    } catch (error) {
      console.error('Error seeding database:', error);
      throw error;
    }
  },

  // Seed database with Indian shipment data
  seedIndianData: async (count = 15) => {
    if (isProductionMode()) {
      throw new Error('Seeding disabled in production');
    }
    try {
      const response = await api.post(`/shipments/seed/india?count=${count}`);
      return response.data;
    } catch (error) {
      console.error('Error seeding Indian data:', error);
      throw error;
    }
  }
};

export const integrationService = {
  previewChatwootShipmentMessage: async ({ trackingNumber, eventType = 'shipment_created', recipientRole }) => {
    try {
      const response = await api.get(`integrations/chatwoot/shipments/${trackingNumber}/preview`, {
        params: {
          eventType,
          recipientRole
        }
      });
      return response.data;
    } catch (error) {
      console.error('Error previewing Inbox shipment message:', error);
      throw error;
    }
  },

  sendChatwootTestMessage: async ({ trackingNumber, eventType = 'shipment_created', recipientRole, force = true }) => {
    try {
      const response = await api.post('integrations/chatwoot/test-message', {
        trackingNumber,
        eventType,
        recipientRole,
        force
      });
      return response.data;
    } catch (error) {
      console.error('Error sending Inbox test message:', error);
      throw error;
    }
  }
};

export const financeService = {
  getBalance: async () => {
    try {
      const response = await api.get('finance/balance');
      return response.data;
    } catch (error) {
      console.error('Error fetching balance:', error);
      throw error;
    }
  },

  getLedger: async (params = {}) => {
    try {
      const response = await api.get('finance/ledger', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching ledger:', error);
      throw error;
    }
  },

  getOrganizationOverview: async (orgId, params = {}) => {
    try {
      const response = await api.get(`finance/organizations/${orgId}/overview`, { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching organization overview:', error);
      throw error;
    }
  },

  getOrganizationBalance: async (orgId, params = {}) => {
    try {
      const response = await api.get(`finance/organizations/${orgId}/overview`, { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching organization balance:', error);
      throw error;
    }
  },

  listPayments: async (orgId, params = {}) => {
    try {
      const response = await api.get(`finance/organizations/${orgId}/payments`, { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching payments:', error);
      throw error;
    }
  },

  listInvoices: async (orgId, params = {}) => {
    try {
      const response = await api.get(`finance/organizations/${orgId}/invoices`, { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching invoices:', error);
      throw error;
    }
  },

  createInvoice: async (orgId, payload) => {
    try {
      const response = await api.post(`finance/organizations/${orgId}/invoices`, payload);
      return response.data;
    } catch (error) {
      console.error('Error creating invoice:', error);
      throw error;
    }
  },

  updateInvoiceStatus: async (invoiceId, status) => {
    try {
      const response = await api.patch(`finance/invoices/${invoiceId}/status`, { status });
      return response.data;
    } catch (error) {
      console.error('Error updating invoice status:', error);
      throw error;
    }
  },

  getInvoice: async (invoiceId) => {
    try {
      const response = await api.get(`finance/invoices/${invoiceId}`);
      return response.data;
    } catch (error) {
      console.error('Error fetching invoice:', error);
      throw error;
    }
  },

  sendInvoiceWhatsApp: async (invoiceId, payload = {}) => {
    try {
      const response = await api.post(`finance/invoices/${invoiceId}/send-whatsapp`, payload);
      return response.data;
    } catch (error) {
      console.error('Error sending invoice WhatsApp:', error);
      throw error;
    }
  },

  getBillableShipments: async (orgId, params = {}) => {
    try {
      const response = await api.get(`finance/organizations/${orgId}/billable-shipments`, { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching billable shipments:', error);
      throw error;
    }
  },

  payInvoice: async (invoiceId, payload) => {
    try {
      const response = await api.post(`finance/invoices/${invoiceId}/payments`, payload);
      return response.data;
    } catch (error) {
      console.error('Error paying invoice:', error);
      throw error;
    }
  },

  voidInvoice: async (invoiceId, reason) => {
    try {
      const response = await api.post(`finance/invoices/${invoiceId}/void`, { reason });
      return response.data;
    } catch (error) {
      console.error('Error voiding invoice:', error);
      throw error;
    }
  },

  postPayment: async (orgId, payload) => {
    try {
      const response = await api.post(`finance/organizations/${orgId}/payments`, payload);
      return response.data;
    } catch (error) {
      console.error('Error posting payment:', error);
      throw error;
    }
  },

  allocatePaymentManual: async (orgId, payload) => {
    try {
      const response = await api.post(`finance/organizations/${orgId}/allocations`, payload);
      return response.data;
    } catch (error) {
      console.error('Error allocating payment:', error);
      throw error;
    }
  },

  allocatePaymentsFifo: async (orgId) => {
    try {
      const response = await api.post(`finance/organizations/${orgId}/allocations/fifo`);
      return response.data;
    } catch (error) {
      console.error('Error allocating FIFO payments:', error);
      throw error;
    }
  },

  getShipmentAccounting: async (shipmentId) => {
    try {
      const response = await api.get(`finance/shipments/${shipmentId}/accounting`);
      return response.data;
    } catch (error) {
      console.error('Error fetching shipment accounting:', error);
      throw error;
    }
  },

  reverseAllocation: async (allocationId, payload) => {
    try {
      const response = await api.post(`finance/allocations/${allocationId}/reverse`, payload);
      return response.data;
    } catch (error) {
      console.error('Error reversing allocation:', error);
      throw error;
    }
  },

  getProfitabilityReport: async (params = {}) => {
    try {
      const response = await api.get('finance/reports/profitability', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching profitability report:', error);
      throw error;
    }
  },

  getDriverCodSummary: async (params = {}) => {
    try {
      const response = await api.get('finance/cod/driver-summary', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching driver COD summary:', error);
      throw error;
    }
  },

  remitDriverCod: async (payload) => {
    try {
      const response = await api.post('finance/cod/remit', payload);
      return response.data;
    } catch (error) {
      console.error('Error remitting driver COD:', error);
      throw error;
    }
  },

  requestDriverCodRemittance: async (payload) => {
    try {
      const response = await api.post('finance/cod/request-remittance', payload);
      return response.data;
    } catch (error) {
      console.error('Error requesting driver COD remittance:', error);
      throw error;
    }
  },

  confirmDriverCodRemittance: async (payload) => {
    try {
      const response = await api.post('finance/cod/confirm-remittance', payload);
      return response.data;
    } catch (error) {
      console.error('Error confirming driver COD remittance:', error);
      throw error;
    }
  },

  reconcileDriverCod: async (payload) => {
    try {
      const response = await api.post('finance/cod/confirm-remittance', payload);
      return response.data;
    } catch (error) {
      console.error('Error reconciling driver COD remittance:', error);
      throw error;
    }
  },

  settleMerchantCod: async (payload) => {
    try {
      const response = await api.post('finance/cod/settle-merchant', payload);
      return response.data;
    } catch (error) {
      console.error('Error settling merchant COD:', error);
      throw error;
    }
  },

  getCodVaults: async (params = {}) => {
    try {
      const response = await api.get('finance/cod/vaults', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching COD vaults:', error);
      throw error;
    }
  },

  getDriverVaultLedger: async (driverId, params = {}) => {
    try {
      const response = await api.get(`finance/cod/vaults/${driverId}/ledger`, { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching driver vault ledger:', error);
      throw error;
    }
  },

  createCodHandoverBatch: async (payload) => {
    try {
      const response = await api.post('finance/cod/handover-batches', payload);
      return response.data;
    } catch (error) {
      console.error('Error creating COD handover batch:', error);
      throw error;
    }
  },

  verifyCodHandoverBatch: async (batchId, payload) => {
    try {
      const response = await api.post(`finance/cod/handover-batches/${batchId}/verify`, payload);
      return response.data;
    } catch (error) {
      console.error('Error verifying COD handover batch:', error);
      throw error;
    }
  },

  repayDriverShortage: async (driverId, payload) => {
    try {
      const response = await api.post(`finance/cod/vaults/${driverId}/repay-shortage`, payload);
      return response.data;
    } catch (error) {
      console.error('Error recording driver shortage repayment:', error);
      throw error;
    }
  },

  getGlControlReconciliation: async () => {
    try {
      const response = await api.get('finance/gl/control-reconciliation');
      return response.data;
    } catch (error) {
      console.error('Error fetching GL control reconciliation:', error);
      throw error;
    }
  },

  reconcileCarrierInvoice: async (payload) => {
    try {
      const response = await api.post('finance/reconciliation/carrier-invoice', payload);
      return response.data;
    } catch (error) {
      console.error('Error reconciling carrier invoice:', error);
      throw error;
    }
  },

  postCarrierReconciliationAdjustments: async (payload) => {
    try {
      const response = await api.post('finance/reconciliation/adjustments', payload);
      return response.data;
    } catch (error) {
      console.error('Error posting carrier reconciliation adjustments:', error);
      throw error;
    }
  },

  getOrganizationStatement: async (orgId, params = {}) => {
    try {
      const response = await api.get(`finance/organizations/${orgId}/statement`, { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching organization statement:', error);
      throw error;
    }
  },

  sendStatementNotification: async (orgId, data = {}) => {
    try {
      const response = await api.post(`finance/organizations/${orgId}/send-statement`, data);
      return response.data;
    } catch (error) {
      console.error('Error sending statement notification:', error);
      throw error;
    }
  },

  getExchangeRates: async () => {
    try {
      const response = await api.get('finance/rates');
      return response.data;
    } catch (error) {
      console.error('Error fetching exchange rates:', error);
      throw error;
    }
  },

  updateExchangeRates: async (rates) => {
    try {
      const response = await api.put('finance/rates', { rates });
      return response.data;
    } catch (error) {
      console.error('Error updating exchange rates:', error);
      throw error;
    }
  },

  // --- Native Double-Entry General Ledger & Reports ---
  getTrialBalance: async (params = {}) => {
    try {
      const response = await api.get('finance/reports/trial-balance', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching trial balance:', error);
      throw error;
    }
  },

  getBalanceSheet: async (params = {}) => {
    try {
      const response = await api.get('finance/reports/balance-sheet', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching balance sheet:', error);
      throw error;
    }
  },

  getIncomeStatement: async (params = {}) => {
    try {
      const response = await api.get('finance/reports/income-statement', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching income statement:', error);
      throw error;
    }
  },

  listAccounts: async (params = {}) => {
    try {
      const response = await api.get('finance/gl/accounts', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching GL accounts:', error);
      throw error;
    }
  },

  createAccount: async (data) => {
    try {
      const response = await api.post('finance/gl/accounts', data);
      return response.data;
    } catch (error) {
      console.error('Error creating GL account:', error);
      throw error;
    }
  },

  listJournalEntries: async (params = {}) => {
    try {
      const response = await api.get('finance/gl/journal-entries', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching journal entries:', error);
      throw error;
    }
  },

  createJournalEntry: async (data) => {
    try {
      const response = await api.post('finance/gl/journal-entries', data);
      return response.data;
    } catch (error) {
      console.error('Error creating journal entry:', error);
      throw error;
    }
  },

  reverseJournalEntry: async (id, data) => {
    try {
      const response = await api.post(`finance/gl/journal-entries/${id}/reverse`, data);
      return response.data;
    } catch (error) {
      console.error('Error reversing journal entry:', error);
      throw error;
    }
  },

  getAccountLedger: async (params = {}) => {
    try {
      const response = await api.get('finance/gl/account-ledger', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching account ledger:', error);
      throw error;
    }
  },

  // --- Accounts Payable (AP) ---
  listVendors: async (params = {}) => {
    try {
      const response = await api.get('finance/ap/vendors', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching vendors:', error);
      throw error;
    }
  },

  createVendor: async (data) => {
    try {
      const response = await api.post('finance/ap/vendors', data);
      return response.data;
    } catch (error) {
      console.error('Error creating vendor:', error);
      throw error;
    }
  },

  listBills: async (params = {}) => {
    try {
      const response = await api.get('finance/ap/bills', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching bills:', error);
      throw error;
    }
  },

  createBill: async (data) => {
    try {
      const response = await api.post('finance/ap/bills', data);
      return response.data;
    } catch (error) {
      console.error('Error creating bill:', error);
      throw error;
    }
  },

  payBill: async (id, data) => {
    try {
      const response = await api.post(`finance/ap/bills/${id}/pay`, data);
      return response.data;
    } catch (error) {
      console.error('Error paying bill:', error);
      throw error;
    }
  },

  reconcileCarrierBill: async (data) => {
    try {
      const response = await api.post('finance/ap/reconcile', data);
      return response.data;
    } catch (error) {
      console.error('Error reconciling carrier bill:', error);
      throw error;
    }
  },

  // --- Treasury & Banking ---
  listBankAccounts: async (params = {}) => {
    try {
      const response = await api.get('finance/treasury/accounts', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching bank accounts:', error);
      throw error;
    }
  },

  createBankAccount: async (data) => {
    try {
      const response = await api.post('finance/treasury/accounts', data);
      return response.data;
    } catch (error) {
      console.error('Error creating bank account:', error);
      throw error;
    }
  },

  getBankTransactions: async (params = {}) => {
    try {
      const response = await api.get('finance/treasury/transactions', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching bank transactions:', error);
      throw error;
    }
  },

  importBankStatement: async (data) => {
    try {
      const response = await api.post('finance/treasury/import-statement', data);
      return response.data;
    } catch (error) {
      console.error('Error importing bank statement:', error);
      throw error;
    }
  },

  reconcileBankTransaction: async (data) => {
    try {
      const response = await api.post('finance/treasury/reconcile-transaction', data);
      return response.data;
    } catch (error) {
      console.error('Error reconciling bank transaction:', error);
      throw error;
    }
  },

  getTreasurySummary: async () => {
    try {
      const response = await api.get('finance/treasury/summary');
      return response.data;
    } catch (error) {
      console.error('Error fetching treasury summary:', error);
      throw error;
    }
  },

  // --- Accounting Periods ---
  listAccountingPeriods: async () => {
    try {
      const response = await api.get('finance/periods');
      return response.data;
    } catch (error) {
      console.error('Error fetching accounting periods:', error);
      throw error;
    }
  },

  closeAccountingPeriod: async (id) => {
    try {
      const response = await api.post(`finance/periods/${id}/close`);
      return response.data;
    } catch (error) {
      console.error('Error closing accounting period:', error);
      throw error;
    }
  },

  reopenAccountingPeriod: async (id) => {
    try {
      const response = await api.post(`finance/periods/${id}/reopen`);
      return response.data;
    } catch (error) {
      console.error('Error reopening accounting period:', error);
      throw error;
    }
  }
};

export const userService = {
  getUsers: async (roleFilter = '') => {
    try {
      const response = await api.get(`users${roleFilter ? `?role=${roleFilter}` : ''}`);
      return response.data;
    } catch (error) {
      console.error('Error fetching users:', error);
      throw error;
    }
  },

  getClients: async () => {
    try {
      const response = await api.get('auth/clients');
      return response.data;
    } catch (error) {
      console.error('Error fetching clients:', error);
      throw error;
    }
  },

  getAssignableClients: async () => {
    try {
      const response = await api.get('users/assignable-clients');
      return response.data;
    } catch (error) {
      console.error('Error fetching assignable clients:', error);
      throw error;
    }
  },

  createUser: async (userData) => {
    try {
      const response = await api.post('users', userData);
      return response.data;
    } catch (error) {
      console.error('Error creating user:', error);
      throw error;
    }
  },

  updateUser: async (id, userData) => {
    try {
      const response = await api.patch(`users/${id}`, userData);
      return response.data;
    } catch (error) {
      console.error('Error updating user:', error);
      throw error;
    }
  },

  getAccessScopes: async (id) => {
    try {
      const response = await api.get(`users/${id}/access-scopes`);
      return response.data;
    } catch (error) {
      console.error('Error fetching user access scopes:', error);
      throw error;
    }
  },

  replaceAccessScopes: async (id, scopes) => {
    try {
      const response = await api.put(`users/${id}/access-scopes`, { scopes });
      return response.data;
    } catch (error) {
      console.error('Error updating user access scopes:', error);
      throw error;
    }
  },

  deleteUser: async (id) => {
    try {
      const response = await api.delete(`users/${id}`);
      return response.data;
    } catch (error) {
      console.error('Error deleting user:', error);
      throw error;
    }
  },

  resetPassword: async (id, password) => {
    try {
      const response = await api.patch(`users/${id}/password`, { password });
      return response.data;
    } catch (error) {
      console.error('Error resetting user password:', error);
      throw error;
    }
  },

  resetUserPassword: async (id, newPassword) => {
    try {
      const response = await api.post(`users/${id}/reset-password`, { password: newPassword });
      return response.data;
    } catch (error) {
      console.error('Error resetting user password:', error);
      throw error;
    }
  },

  getMe: async () => {
    try {
      const response = await api.get('users/me');
      return response.data;
    } catch (error) {
      console.error('Error fetching current user profile:', error);
      throw error;
    }
  },

  updateProfile: async (profileData) => {
    try {
      const response = await api.patch('users/profile', profileData);
      return response.data;
    } catch (error) {
      console.error('Error updating user profile:', error);
      throw error;
    }
  },
};

export const organizationService = {
  getOrganizations: async () => {
    try {
      const response = await api.get('organizations');
      return response.data;
    } catch (error) {
      console.error('Error fetching organizations:', error);
      throw error;
    }
  },

  getOrganization: async (id) => {
    try {
      const response = await api.get(`organizations/${id}`);
      return response.data;
    } catch (error) {
      console.error('Error fetching organization :', error);
      throw error;
    }
  },

  createOrganization: async (data) => {
    try {
      const response = await api.post('organizations', data);
      return response.data;
    } catch (error) {
      console.error('Error creating organization:', error);
      throw error;
    }
  },

  updateOrganization: async (id, data) => {
    try {
      const response = await api.patch(`organizations/${id}`, data);
      return response.data;
    } catch (error) {
      console.error('Error updating organization :', error);
      throw error;
    }
  },

  addMember: async (id, userId) => {
    try {
      const response = await api.post(`organizations/${id}/members`, { userId });
      return response.data;
    } catch (error) {
      console.error('Error adding member to organization :', error);
      throw error;
    }
  },

  removeMember: async (id, userId) => {
    try {
      const response = await api.delete(`organizations/${id}/members/${userId}`);
      return response.data;
    } catch (error) {
      console.error('Error removing member from organization :', error);
      throw error;
    }
  },

  deleteOrganization: async (id) => {
    try {
      const response = await api.delete(`organizations/${id}`);
      return response.data;
    } catch (error) {
      console.error('Error deleting organization :', error);
      throw error;
    }
  }
};

export const settingsService = {
  getSystemSettings: async () => {
    try {
      const response = await api.get('settings/system');
      return response.data;
    } catch (error) {
      console.error('Error fetching system settings:', error);
      throw error;
    }
  },

  getRateCards: async (carrierCode = null) => {
    try {
      const response = await api.get('settings/rate-cards', { params: carrierCode ? { carrierCode } : {} });
      return response.data;
    } catch (error) {
      console.error('Error fetching rate cards:', error);
      return { success: false, data: [] };
    }
  },

  getRateCardDetails: async (cardId) => {
    try {
      const response = await api.get(`settings/rate-cards/${cardId}`);
      return response.data;
    } catch (error) {
      console.error('Error fetching rate card details:', error);
      throw error;
    }
  },

  uploadRateCard: async (rateCardData) => {
    try {
      const response = await api.post('settings/rate-cards/upload', rateCardData);
      return response.data;
    } catch (error) {
      console.error('Error uploading rate card:', error);
      throw error;
    }
  },

  deleteRateCard: async (cardId) => {
    try {
      const response = await api.delete(`settings/rate-cards/${cardId}`);
      return response.data;
    } catch (error) {
      console.error('Error deleting rate card:', error);
      throw error;
    }
  },

  downloadRateCardSample: async () => {
    try {
      const response = await api.get('settings/rate-cards/sample-template', {
        responseType: 'blob'
      });
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', 'target_rate_card_sample_template.xlsx');
      document.body.appendChild(link);
      link.click();
      link.parentNode.removeChild(link);
      window.URL.revokeObjectURL(url);
      return true;
    } catch (error) {
      console.error('Error downloading rate card sample template:', error);
      throw error;
    }
  },

  updateSystemSettings: async (updates) => {
    try {
      const response = await api.patch('settings/system', updates);
      return response.data;
    } catch (error) {
      console.error('Error updating system settings:', error);
      throw error;
    }
  },

  testCarrierConnection: async (carrierCode = 'DGR', environment = null) => {
    try {
      const response = await api.post('settings/system/test-carrier', { carrierCode, ...(environment ? { environment } : {}) });
      return response.data;
    } catch (error) {
      console.error('Error testing carrier connection:', error);
      throw error;
    }
  },

  getWhatsAppSettings: async () => whatsappService.getSettings(),
  updateWhatsAppSettings: async (payload) => whatsappService.updateSettings(payload),
  updateWhatsAppRules: async (payload) => whatsappService.updateRules(payload),
  getWhatsAppRevisions: async (limit = 25) => whatsappService.getRevisions(limit),
  getWhatsAppTemplates: async () => whatsappService.getTemplates(),
  validateWhatsAppCredentials: async (payload = {}) => whatsappService.validateCredentials(payload),
  previewWhatsAppPolicy: async (payload = {}) => whatsappService.previewPolicy(payload)
};

export const publicCheckoutService = {
  getCheckoutDetails: async (trackingNumber) => {
    try {
      const response = await api.get(`public/shipments/${trackingNumber}/checkout`);
      return response.data;
    } catch (error) {
      console.error('Error fetching checkout details:', error);
      throw error;
    }
  },

  processPayment: async (trackingNumber, paymentData) => {
    try {
      const response = await api.post(`public/shipments/${trackingNumber}/pay`, paymentData);
      return response.data;
    } catch (error) {
      console.error('Error processing payment:', error);
      throw error;
    }
  }
};

export const whatsappService = {
  // Settings
  getSettings: async () => {
    try {
      const response = await api.get('settings/whatsapp');
      return response.data;
    } catch (error) {
      console.error('Error fetching WhatsApp settings:', error);
      throw error;
    }
  },

  updateSettings: async (payload) => {
    try {
      const response = await api.put('settings/whatsapp', payload);
      return response.data;
    } catch (error) {
      console.error('Error updating WhatsApp settings:', error);
      throw error;
    }
  },

  updateRules: async (payload) => {
    try {
      const response = await api.put('settings/whatsapp/rules', payload);
      return response.data;
    } catch (error) {
      console.error('Error updating WhatsApp rules:', error);
      throw error;
    }
  },

  getRevisions: async (limit = 25) => {
    try {
      const response = await api.get('settings/whatsapp/revisions', { params: { limit } });
      return response.data;
    } catch (error) {
      console.error('Error fetching WhatsApp revisions:', error);
      throw error;
    }
  },

  getTemplates: async () => {
    try {
      const response = await api.get('settings/whatsapp/templates');
      return response.data;
    } catch (error) {
      console.error('Error fetching WhatsApp templates:', error);
      throw error;
    }
  },

  getMetaTemplates: async () => {
    try {
      const response = await api.get('whatsapp/templates');
      return response.data;
    } catch (error) {
      console.error('Error fetching Meta WhatsApp templates:', error);
      throw error;
    }
  },

  validateCredentials: async (payload = {}) => {
    try {
      const response = await api.post('settings/whatsapp/validate-credentials', payload);
      return response.data;
    } catch (error) {
      console.error('Error validating WhatsApp credentials:', error);
      throw error;
    }
  },

  previewPolicy: async (payload = {}) => {
    try {
      const response = await api.post('settings/whatsapp/preview-policy', payload);
      return response.data;
    } catch (error) {
      console.error('Error previewing WhatsApp policy:', error);
      throw error;
    }
  },

  // Logs & Reports
  getLogs: async (params = {}) => {
    try {
      const response = await api.get('admin/whatsapp/logs', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching WhatsApp logs:', error);
      throw error;
    }
  },

  getLogById: async (id) => {
    try {
      const response = await api.get(`admin/whatsapp/logs/${id}`);
      return response.data;
    } catch (error) {
      console.error('Error fetching WhatsApp log details:', error);
      throw error;
    }
  },

  revealLog: async (id, payload = {}) => {
    try {
      const response = await api.post(`admin/whatsapp/logs/${id}/reveal`, payload);
      return response.data;
    } catch (error) {
      console.error('Error revealing WhatsApp log:', error);
      throw error;
    }
  },

  exportLogsCsv: async (params = {}) => {
    try {
      const response = await api.get('admin/whatsapp/logs/export', {
        params,
        responseType: 'blob'
      });
      return response.data;
    } catch (error) {
      console.error('Error exporting WhatsApp logs CSV:', error);
      throw error;
    }
  },

  getReportSummary: async (params = {}) => {
    try {
      const response = await api.get('admin/whatsapp/reports/summary', { params });
      return response.data;
    } catch (error) {
      console.error('Error fetching WhatsApp report summary:', error);
      throw error;
    }
  },

  // Actions & Approvals
  resendLog: async (id, payload = {}) => {
    try {
      const response = await api.post(`admin/whatsapp/logs/${id}/resend`, payload);
      return response.data;
    } catch (error) {
      console.error('Error resending WhatsApp log:', error);
      throw error;
    }
  },

  resendNotification: async (logId, payload = {}) => {
    try {
      const response = await api.post(`admin/whatsapp/resend/${logId}`, payload);
      return response.data;
    } catch (error) {
      console.error('Error resending WhatsApp log :', error);
      throw error;
    }
  },

  dispatchQueued: async (payload = 200) => {
    try {
      const body = typeof payload === 'number' ? { limit: payload } : (payload || {});
      const response = await api.post('admin/whatsapp/dispatch-queued', body);
      return response.data;
    } catch (error) {
      console.error('Error dispatching queued WhatsApp notifications:', error);
      throw error;
    }
  },

  manualSend: async (payload = {}) => {
    try {
      const response = await api.post('admin/whatsapp/manual-send', payload);
      return response.data;
    } catch (error) {
      console.error('Error sending manual WhatsApp notification:', error);
      throw error;
    }
  },

  sendRoleNotification: async (trackingNumber, payload = {}) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/whatsapp/send`, payload);
      return response.data;
    } catch (error) {
      console.error('Error sending role WhatsApp notification for shipment:', error);
      throw error;
    }
  },

  sendShipmentWhatsApp: async (trackingNumber, payload) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/whatsapp/send`, payload);
      return response.data;
    } catch (error) {
      console.error('Error sending WhatsApp notification for shipment :', error);
      throw error;
    }
  },

  resendShipmentUpdate: async (trackingNumber, payload = {}) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/whatsapp/send`, {
        eventType: 'shipment_created',
        templateName: 'shipment_confirmation_2',
        force: true,
        isResend: true,
        ...payload
      });
      return response.data;
    } catch (error) {
      console.error('Error resending shipment WhatsApp update for :', error);
      throw error;
    }
  },

  sendLocationRequest: async (trackingNumber, payload = {}) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/whatsapp/send`, {
        eventType: 'location_request',
        templateName: 'location_request_v1',
        recipientRole: 'receiver',
        force: true,
        ...payload
      });
      return response.data;
    } catch (error) {
      console.error('Error sending location request WhatsApp for :', error);
      throw error;
    }
  },

  sendReturnPortal: async (trackingNumber, payload = {}) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/whatsapp/send`, {
        eventType: 'return_portal',
        templateName: 'return_portal_v1',
        recipientRole: 'receiver',
        force: true,
        ...payload
      });
      return response.data;
    } catch (error) {
      console.error('Error sending return portal WhatsApp for :', error);
      throw error;
    }
  },

  startCustomerEngagement: async (trackingNumber, payload = {}) => {
    try {
      const response = await api.post(`shipments/${trackingNumber}/whatsapp/send`, {
        eventType: 'customer_engagement',
        templateName: 'customer_inquiry_start',
        recipientRole: 'receiver',
        force: true,
        ...payload
      });
      return response.data;
    } catch (error) {
      console.error('Error starting customer engagement WhatsApp for :', error);
      throw error;
    }
  },

  syncTelemetry: async () => {
    try {
      const response = await api.post('admin/whatsapp/sync-telemetry');
      return response.data;
    } catch (error) {
      console.error('Error syncing WhatsApp telemetry:', error);
      throw error;
    }
  },

  listFallbackApprovals: async (params = {}) => {
    try {
      const response = await api.get('admin/whatsapp/fallback-approvals', { params });
      return response.data;
    } catch (error) {
      console.error('Error listing WhatsApp fallback approvals:', error);
      throw error;
    }
  },

  approveFallback: async (id, payload = {}) => {
    try {
      const response = await api.post(`admin/whatsapp/fallback-approvals/${id}/approve`, payload);
      return response.data;
    } catch (error) {
      console.error('Error approving WhatsApp fallback:', error);
      throw error;
    }
  },

  rejectFallback: async (id, payload = {}) => {
    try {
      const response = await api.post(`admin/whatsapp/fallback-approvals/${id}/reject`, payload);
      return response.data;
    } catch (error) {
      console.error('Error rejecting WhatsApp fallback:', error);
      throw error;
    }
  },

  // Alerts
  listAlerts: async (params = {}) => {
    try {
      const response = await api.get('admin/whatsapp/alerts', { params });
      return response.data;
    } catch (error) {
      console.error('Error listing WhatsApp alerts:', error);
      throw error;
    }
  },

  acknowledgeAlert: async (id, payload = {}) => {
    try {
      const response = await api.post(`admin/whatsapp/alerts/${id}/acknowledge`, payload);
      return response.data;
    } catch (error) {
      console.error('Error acknowledging WhatsApp alert:', error);
      throw error;
    }
  },

  resolveAlert: async (id, payload = {}) => {
    try {
      const response = await api.post(`admin/whatsapp/alerts/${id}/resolve`, payload);
      return response.data;
    } catch (error) {
      console.error('Error resolving WhatsApp alert:', error);
      throw error;
    }
  },

  sweepAlerts: async () => {
    try {
      const response = await api.post('admin/whatsapp/alerts/sweep');
      return response.data;
    } catch (error) {
      console.error('Error sweeping WhatsApp alerts:', error);
      throw error;
    }
  }
};

export const phenixService = {
  previewShipments: async (params = {}) => {
    try {
      const response = await api.get('integrations/phenix/preview', { 
        params,
        timeout: 120000 
      });
      return response.data;
    } catch (error) {
      console.error('Error previewing Phenix ERP shipments:', error);
      throw error;
    }
  },

  syncShipments: async (payload = {}) => {
    try {
      const response = await api.post('integrations/phenix/sync', payload, {
        timeout: 120000
      });
      return response.data;
    } catch (error) {
      console.error('Error synchronizing Phenix ERP shipments:', error);
      throw error;
    }
  },

  getPhenixSyncRun: async (runId) => {
    try {
      const response = await api.get(`integrations/phenix/runs/${encodeURIComponent(runId)}`, {
        timeout: 15000
      });
      return response.data;
    } catch (error) {
      console.error('Error fetching Phenix ERP sync run status:', error);
      throw error;
    }
  }
};

export const fleetService = {
  getDispatchDeck: async () => {
    const response = await api.get('fleet/dispatch-deck');
    return response.data;
  },
  createRun: async (payload) => {
    const response = await api.post('fleet/runs', payload);
    return response.data;
  },
  getRuns: async (params = {}) => {
    const response = await api.get('fleet/runs', { params });
    return response.data;
  },
  getRunDetails: async (id) => {
    const response = await api.get(`fleet/runs/${id}`);
    return response.data;
  },
  getDriverActiveRun: async () => {
    const response = await api.get('fleet/driver/active-run');
    return response.data;
  },
  completeStop: async (payload) => {
    const response = await api.post('fleet/driver/complete-stop', payload);
    return response.data;
  },
  recordException: async (payload) => {
    const response = await api.post('fleet/driver/record-exception', payload);
    return response.data;
  },
  settleRunCod: async (id, payload = {}) => {
    const response = await api.post(`fleet/runs/${id}/settle-cod`, payload);
    return response.data;
  },
  getVanCustody: async (params = {}) => {
    const response = await api.get('fleet/van-custody', { params });
    return response.data;
  },
  getVehicles: async () => {
    const response = await api.get('fleet/vehicles');
    return response.data;
  },
  createVehicle: async (payload) => {
    const response = await api.post('fleet/vehicles', payload);
    return response.data;
  },
  updateVehicle: async (id, payload) => {
    const response = await api.patch(`fleet/vehicles/${id}`, payload);
    return response.data;
  }
};

export const rateCardService = {
  list: async () => {
    const response = await api.get('rate-cards');
    return response.data;
  },
  get: async (id) => {
    const response = await api.get(`rate-cards/${id}`);
    return response.data;
  },
  create: async (payload) => {
    const response = await api.post('rate-cards', payload);
    return response.data;
  },
  update: async (id, payload) => {
    const response = await api.put(`rate-cards/${id}`, payload);
    return response.data;
  },
  publish: async (id) => {
    const response = await api.post(`rate-cards/${id}/publish`);
    return response.data;
  },
  archive: async (id) => {
    const response = await api.post(`rate-cards/${id}/archive`);
    return response.data;
  },
  remove: async (id, force = false) => {
    const response = await api.delete(`rate-cards/${id}`, { params: force ? { force: 'true' } : {} });
    return response.data;
  },
  setAssignments: async (id, payload) => {
    const response = await api.put(`rate-cards/${id}/assignments`, payload);
    return response.data;
  },
  listRevisions: async (id) => {
    const response = await api.get(`rate-cards/${id}/revisions`);
    return response.data;
  },
  restoreRevision: async (id, revisionId, confirmPush = false) => {
    const response = await api.post(`rate-cards/${id}/revisions/${revisionId}/restore`, { confirmPush });
    return response.data;
  },
  importExcel: async (payload) => {
    const response = await api.post('rate-cards/import', payload);
    return response.data;
  },
  downloadPdf: async (id, filename = 'rate-card.pdf') => {
    const response = await api.get(`rate-cards/${id}/pdf`, { responseType: 'blob' });
    const url = window.URL.createObjectURL(new Blob([response.data], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    link.parentNode.removeChild(link);
    window.URL.revokeObjectURL(url);
    return true;
  }
};

export default api;
