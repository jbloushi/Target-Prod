const { validateEnv } = require('./config/envValidator');

// Run fail-fast environment validation on server bootstrap
if (require.main === module || process.env.NODE_ENV === 'production') {
  validateEnv({ exitOnError: require.main === module });
}

const express = require('express');
const cors = require('cors');
const compression = require('compression');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { port, databaseUrl, corsOrigin, rateLimitGlobalMax, rateLimitAuthMax, rateLimitEnabled } = require('./config/config');
const { connectDB, prisma } = require('./config/database');
const logger = require('./utils/logger');
const { isTrustedBrowserOrigin } = require('./utils/authCookies');
const { errorHandler } = require('./middleware/error.middleware');
const shipmentRoutes = require('./routes/shipment.routes');
const authRoutes = require('./routes/auth.routes');
const authController = require('./controllers/auth.controller');
const userRoutes = require('./routes/user.routes');

// Initialize Express app
const app = express();

// RAW REQUEST LOGGER (Pre-everything)
app.use((req, res, next) => {
  if (process.env.NODE_ENV === 'development') {
    const safePath = req.path.replace(/(\/(?:api\/)?public\/(?:shipments\/)?location\/)[^/]+/gi, '$1[REDACTED]');
    const rawMsg = `[RAW_REQUEST] ${req.method} ${safePath} - CT: ${req.headers['content-type']}`;
    console.log(rawMsg);
  }
  next();
});

// FAIL-SAFE CRASH LOGGER
// Only register global process exit handlers when running as main application,
// avoiding EventEmitter MaxListenersExceededWarning memory leak warnings when tests repeatedly require server.js
if (require.main === module && !process._hasTargetProdCrashHandlers) {
  process._hasTargetProdCrashHandlers = true;
  process.on('uncaughtException', (err) => {
    const fs = require('fs');
    const path = require('path');
    try {
      fs.appendFileSync(path.join(__dirname, '../fatal_error.log'), `[UNCAUGHT_EXCEPTION] ${new Date().toISOString()}\n${err.stack}\n\n`);
    } catch (_) {}
    process.exit(1);
  });

  process.on('unhandledRejection', (reason, promise) => {
    const fs = require('fs');
    const path = require('path');
    try {
      fs.appendFileSync(path.join(__dirname, '../fatal_error.log'), `[UNHANDLED_REJECTION] ${new Date().toISOString()}\n${reason?.stack || reason}\n\n`);
    } catch (_) {}
  });
}

app.set('trust proxy', 1); // Trust first proxy (Nginx)

const isOriginAllowed = (origin) => {
  if (!origin) return true;
  if (process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return isTrustedBrowserOrigin(origin);
};

// Enable CORS early to ensure all responses (including errors/rate limits) have CORS headers
const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || isOriginAllowed(origin)) {
      return callback(null, true);
    }
    logger.warn(`CORS blocked origin: ${origin}`);
    callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'Accept', 'Origin', 'Idempotency-Key', 'X-Requested-With', 'X-Location-Token', 'x-api-key', 'X-Api-Key', 'ApiKey'],
  optionsSuccessStatus: 204
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Explicit header fallback to guarantee CORS headers on all responses, including errors and preflights
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, Origin, Idempotency-Key, X-Requested-With, X-Location-Token, x-api-key, X-Api-Key, ApiKey');
  }
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});
app.use(compression());

// Security middleware
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use('/uploads', express.static(require('path').join(__dirname, '../uploads'), { maxAge: '7d' }));

// Prevent browser and proxy caching of API responses — tracking data must always be fresh
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  res.set('Surrogate-Control', 'no-store');
  next();
});

// Rate Limiting
if (rateLimitEnabled) {
  const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: rateLimitGlobalMax,
    message: { success: false, error: 'Too many requests, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => {
      if (req.method === 'OPTIONS') return true;
      if (req.path === '/health' || req.path === '/api/health') return true;
      if (req.path.includes('/webhook')) return true;
      return false;
    }
  });

  // Apply global rate limiter to all /api routes
  app.use('/api', globalLimiter);

  // Stricter limiter specifically for sensitive login and public endpoints (brute force protection)
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: rateLimitAuthMax,
    message: { success: false, error: 'Security limit reached. Please try again in a few minutes.' },
    skip: (req) => req.method === 'OPTIONS' || req.path === '/me' || req.path === '/api/auth/me'
  });
  ['/login', '/signup', '/request-otp', '/verify-otp'].forEach((path) => {
    app.use(`/api/auth${path}`, authLimiter);
    app.use(`/auth${path}`, authLimiter);
  });
  app.use('/api/public/shipments', authLimiter);

  // Stricter limiter for external client API (API-key authenticated routes)
  const externalApiLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 60, // 60 requests per minute per API key
    keyGenerator: (req) => {
      return req.headers['x-api-key'] ||
        (req.headers['authorization']?.startsWith('ApiKey ') ? req.headers['authorization'].slice(7).trim() : null) ||
        req.ip ||
        'no-key';
    },
    validate: false,
    message: { success: false, error: 'External API rate limit reached.' },
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.method === 'OPTIONS'
  });
  app.use('/api/client', externalApiLimiter);
  app.use('/api/v1', externalApiLimiter);
  app.use('/client', externalApiLimiter);
  app.use('/v1', externalApiLimiter);
} else {
  logger.info('Rate limiting is disabled');
}


// Body parser middleware
app.use(express.json({
  limit: '1mb',
  verify: (req, _res, buf) => {
    const reqUrl = req.originalUrl || req.url || '';
    if (/\/(webhooks?|callback)(\/|\?|$)/i.test(reqUrl)) {
      req.rawBody = buf;
    }
  }
}));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Logging middleware (verbose logs in production can noticeably impact throughput)
app.use((req, res, next) => {
  const safePath = req.path.replace(/(\/(?:api\/)?public\/(?:shipments\/)?location\/)[^/]+/gi, '$1[REDACTED]');
  const message = `${req.method} ${safePath}`;
  if (process.env.NODE_ENV === 'production') {
    logger.debug(message);
  } else {
    logger.info(message);
  }
  next();
});

// Routes
const geocodeRoutes = require('./routes/geocode.routes');
const pickupRoutes = require('./routes/pickup.routes');
const externalRoutes = require('./routes/external.routes');

const apiRoutes = require('./routes/api.routes');
const financeRoutes = require('./routes/finance.routes');
const organizationRoutes = require('./routes/organization.routes');
const integrationRoutes = require('./routes/integration.routes');
const integrationController = require('./controllers/integration.controller');
const sallaRoutes = require('./routes/salla.routes');

const shipmentPublicRoutes = require('./routes/shipment-public.routes');
const shipmentPublicController = require('./controllers/shipment-public.controller');
const settingsRoutes = require('./routes/settings.routes');
const rateCardRoutes = require('./routes/rateCard.routes');
const whatsappRoutes = require('./routes/whatsapp.routes');
const fleetRoutes = require('./routes/fleet.routes');
const supportChatRoutes = require('./routes/supportChat.routes');
const releaseInfo = require('./utils/releaseInfo');

// Standard API Route Mounting
app.use('/api/settings', settingsRoutes);
app.use('/api', whatsappRoutes);
app.use('/api/support', supportChatRoutes);
app.post('/api/public/checkout/ottu/webhook', shipmentPublicController.handleOttuWebhook);
app.get('/api/public/location', shipmentPublicController.getLocationByToken);
app.get('/api/public/location/:token', shipmentPublicController.getLocationByToken);
app.post('/api/public/location', shipmentPublicController.updateLocationByToken);
app.post('/api/public/location/:token', shipmentPublicController.updateLocationByToken);
app.patch('/api/public/location', shipmentPublicController.updateLocationByToken);
app.patch('/api/public/location/:token', shipmentPublicController.updateLocationByToken);
app.post('/api/webhooks/trackingmore', integrationController.handleTrackingMoreWebhook);
app.use('/api/public/shipments', shipmentPublicRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/rate-cards', rateCardRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/users', userRoutes);
app.use('/api/organizations', organizationRoutes);
app.use('/api/integrations', integrationRoutes);
app.use('/api/salla', sallaRoutes);
app.use('/api/pickups', pickupRoutes);
app.use('/api/fleet', fleetRoutes);
app.use('/api/client', externalRoutes);
app.use('/api/v1', apiRoutes);
app.use('/api/geocode', geocodeRoutes);
app.use('/api/shipments', shipmentRoutes);

// Direct root aliases for proxy resilience (handles reverse proxies stripping /api)
app.use('/support', supportChatRoutes);
app.post('/public/checkout/ottu/webhook', shipmentPublicController.handleOttuWebhook);
app.get('/public/location', shipmentPublicController.getLocationByToken);
app.get('/public/location/:token', shipmentPublicController.getLocationByToken);
app.post('/public/location', shipmentPublicController.updateLocationByToken);
app.post('/public/location/:token', shipmentPublicController.updateLocationByToken);
app.patch('/public/location', shipmentPublicController.updateLocationByToken);
app.patch('/public/location/:token', shipmentPublicController.updateLocationByToken);
app.post('/webhooks/trackingmore', integrationController.handleTrackingMoreWebhook);
app.use('/public/shipments', shipmentPublicRoutes);
app.use('/auth', authRoutes);
app.use('/settings', settingsRoutes);
app.use('/rate-cards', rateCardRoutes);
app.use('/finance', financeRoutes);
app.use('/users', userRoutes);
app.use('/organizations', organizationRoutes);
app.use('/integrations', integrationRoutes);
app.use('/salla', sallaRoutes);
app.use('/pickups', pickupRoutes);
app.use('/fleet', fleetRoutes);
app.use('/client', externalRoutes);
app.use('/v1', apiRoutes);
app.use('/geocode', geocodeRoutes);
app.use('/shipments', shipmentRoutes);

// Health check endpoint
app.get('/health', async (req, res) => {
  res.set('X-Target-Release', releaseInfo.commit);
  const isInternal = req.ip === '127.0.0.1' || req.ip === '::1' || req.ip === '::ffff:127.0.0.1';
  try {
    await prisma.$queryRaw`SELECT 1`;
    if (isInternal) {
      res.status(200).json({ status: 'ok', database: 'connected (mysql)' });
    } else {
      res.status(200).json({ status: 'ok' }); // No infrastructure detail to public
    }
  } catch (err) {
    res.status(503).json({ status: 'degraded' }); // Never expose error detail
  }
});

// Public, non-sensitive release identity for production/source version comparison.
const sendReleaseInfo = (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.status(200).json(releaseInfo);
};
app.get('/version', sendReleaseInfo);
app.get('/api/version', sendReleaseInfo);


// Root route
app.get('/', (req, res) => {
  res.status(200).json({
    message: 'Shipment Tracker API is running',
    endpoints: {
      health: '/health',
      api: '/api/shipments'
    }
  });
});

const { AppError } = require('./middleware/error.middleware');

// Handle undefined routes
app.all('*', (req, res, next) => {
  const safePath = req.path.replace(/(\/(?:api\/)?public\/(?:shipments\/)?location\/)[^/]+/gi, '$1[REDACTED]');
  next(new AppError(`Can't find ${safePath} on this server!`, 404));
});

// Error handling middleware
app.use(errorHandler);


// Start server
const startServer = async () => {
  try {
    // Validate environment fail-fast
    validateEnv({ exitOnError: true });

    // Connect to MySQL via Prisma
    await connectDB();

    // Hydrate DB-backed rate cards and assignments (non-fatal if migration hasn't run yet)
    const RateCardService = require('./services/RateCardService');
    await RateCardService.ensureInitialized();

    // In PM2 cluster mode, only start singleton background crons and queue workers on primary instance (0)
    const isPrimaryWorker = !process.env.NODE_APP_INSTANCE || process.env.NODE_APP_INSTANCE === '0';

    if (isPrimaryWorker) {
      // Start background queue workers for carrier dispatch, notifications, and webhooks
      const { initWorkers } = require('./services/queue');
      const queue = initWorkers();
      queue.start();

      // Start background carrier sync cron
      const carrierSyncCronService = require('./services/carrierSyncCron.service');
      if (process.env.CARRIER_CRON_SYNC_ENABLED !== 'false') {
        carrierSyncCronService.start();
      }

      // Start background EOM statement cron
      const eomStatementCronService = require('./services/eomStatementCron.service');
      if (process.env.EOM_STATEMENT_CRON_ENABLED !== 'false') {
        eomStatementCronService.start();
      }

      // Start background Phenix ERP auto-sync cron monitor
      const phenixSyncCronService = require('./services/phenixSyncCron.service');
      phenixSyncCronService.start();

      // Start background Salla stock & tracking sync cron monitor
      const sallaSyncCronService = require('./services/sallaSyncCron.service');
      sallaSyncCronService.start();

      // Start background Tryton ERP shadow parity reconciliation cron
      const trytonShadowCronService = require('./services/trytonShadowCron.service');
      if (process.env.TRYTON_SHADOW_CRON_ENABLED !== 'false') {
        trytonShadowCronService.start();
      }

      // Start background WhatsApp queued notifications drainer
      const whatsappQueueDrainerService = require('./services/whatsappQueueDrainer.service');
      whatsappQueueDrainerService.start();

      // Start background WhatsApp operational alert sweep (guarded against test mode)
      if (process.env.NODE_ENV !== 'test' && process.env.WHATSAPP_ALERT_SWEEP_ENABLED !== 'false') {
        const whatsappAlertService = require('./services/whatsappAlert.service');
        whatsappAlertService.start();
      }
    } else {
      logger.info(`[Cluster] Skipping singleton cron & queue workers on secondary PM2 instance ${process.env.NODE_APP_INSTANCE}`);
    }

    // Start Express server
    const serverInstance = app.listen(port, () => {
      logger.info(`Server running in ${process.env.NODE_ENV} mode on port ${port}`);
      
      // Signal PM2 that the application is ready
      if (process.send) {
        process.send('ready');
        console.log('Sent ready signal to PM2');
      }
    });
    console.log('Called app.listen');

    serverInstance.on('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        logger.error(`Port ${port} is already in use. Please stop other processes.`);
        process.exit(1);
      } else {
        logger.error('Server error:', error);
      }
    });

    // Handle server shutdown
    const gracefulShutdown = async () => {
      logger.info('Shutting down server...');
      serverInstance.close(async () => {
        logger.info('Express server closed');
        try {
          carrierSyncCronService.stop();
          eomStatementCronService.stop();
          phenixSyncCronService.stop();
          sallaSyncCronService.stop();
          trytonShadowCronService.stop();
          const whatsappQueueDrainerService = require('./services/whatsappQueueDrainer.service');
          whatsappQueueDrainerService.stop();
          const whatsappAlertService = require('./services/whatsappAlert.service');
          whatsappAlertService.stop();
          const { jobQueue } = require('./services/queue');
          jobQueue.stop();
          const { closeDB } = require('./config/database');
          await closeDB();
          process.exit(0);
        } catch (err) {
          logger.error('Error during database disconnection:', err);
          process.exit(1);
        }
      });
    };

    // Handle process termination
    process.on('SIGTERM', gracefulShutdown);
    process.on('SIGINT', gracefulShutdown);

  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

// Only start server if run directly
if (require.main === module) {
  startServer();
}

module.exports = app; // For testing
