const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');
const dns = require('dns');
require('dotenv').config();

const { startCampaignScheduler } = require('./lib/campaign-worker');
const {
  createCorrelationId,
  recordApiMetric
} = require('./lib/telemetry');
const {
  extractClientIp,
  hashRateLimitId,
  consumeRateLimit,
  logRateLimitViolation,
  sendRateLimitResponse
} = require('./lib/rate-limit');
const { applyApiSecurityHeaders, sanitizeQueryInput } = require('./lib/request-security');

// Shared route handlers (guarantees identical behavior between local Express and Vercel Serverless)
const googleAuthHandler = require('./api/auth/google');
const registerHandler = require('./api/auth/register');
const loginHandler = require('./api/auth/login');
const setupPasswordHandler = require('./api/auth/setup-password');
const verifyEmailHandler = require('./api/auth/verify-email');
const forgotPasswordHandler = require('./api/auth/forgot-password');
const resetPasswordHandler = require('./api/auth/reset-password');
const addRecoveryEmailHandler = require('./api/auth/add-recovery-email');
const changeEmailHandler = require('./api/auth/change-email');
const changeEmailRequestHandler = require('./api/auth/change-email-request');
const verifyEmailChangeHandler = require('./api/verify-email-change');
const studentApiHandler = require('./api/student/[usn]');
const handleOpenElectives = require('./lib/open-electives-handler');
const { handleAdminRequest } = require('./lib/admin-handler');
const { handleTelemetryRequest } = require('./lib/telemetry-handler');

const app = express();
const PORT = process.env.PORT || 3000;

const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) {
  console.error('❌ MONGODB_URI environment variable is not configured.');
  process.exit(1);
}
console.log('Using MongoDB Atlas');

// Configure reverse-proxy trust safely (never blindly trust client-spoofed X-Forwarded-For directly)
const trustProxyEnabled = process.env.VERCEL === '1' || String(process.env.TRUST_PROXY || '').toLowerCase() === 'true' || process.env.TRUST_PROXY === '1';
app.set('trust proxy', trustProxyEnabled ? 1 : false);
app.disable('x-powered-by');

// Core security & bounded body-size middleware
app.use(cors());
app.use((req, res, next) => {
  applyApiSecurityHeaders(res);
  next();
});

// Smaller 16 KB cap on auth endpoints; 512 KB cap on student sync / API endpoints
app.use('/api/auth', express.json({ limit: '16kb' }));
app.use(express.json({ limit: '512kb' }));
app.use(express.urlencoded({ extended: true, limit: '512kb' }));

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ success: false, message: 'Request payload too large.' });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ success: false, message: 'Invalid JSON request body.' });
  }
  return next(err);
});

// Lightweight health check excluded from general rate limits
app.get('/api/health', (req, res) => {
  return res.status(200).json({
    ok: true,
    dbReady: mongoose.connection && mongoose.connection.readyState === 1,
    timestamp: new Date().toISOString()
  });
});

// Global API rate limit & NoSQL query sanitizer (skips health check & static files)
app.use('/api', async (req, res, next) => {
  if (req.path === '/health') return next();
  if (!sanitizeQueryInput(req)) {
    return res.status(400).json({ success: false, message: 'Invalid query parameters.' });
  }

  const clientIp = extractClientIp(req);
  const ipHash = hashRateLimitId(clientIp);
  // Strict shared general API rate limit (`syncEvery: 1` avoids multi-instance undercounting)
  const generalLimit = await consumeRateLimit({
    scope: 'general_api_ip',
    id: ipHash,
    limit: 240,
    windowMs: 60 * 1000,
    blockDurationMs: 60 * 1000,
    syncEvery: 1,
    endpoint: req.originalUrl || req.url
  });
  if (!generalLimit.allowed) {
    await logRateLimitViolation({
      endpoint: req.originalUrl || req.url,
      method: req.method,
      ipHash,
      scope: 'general_api_ip',
      retryAfterSeconds: generalLimit.retryAfterSeconds,
      eventType: 'general_api_rate_limit'
    });
    return sendRateLimitResponse(res, {
      retryAfterSeconds: generalLimit.retryAfterSeconds,
      limit: generalLimit.limit,
      remaining: 0,
      message: 'Too many API requests. Please slow down and try again shortly.'
    });
  }
  req.__scfcGeneralIpChecked = true;
  return next();
});

// Safe API telemetry middleware (non-blocking latency & status recording; skips polling views)
app.use('/api', (req, res, next) => {
  if (
    req.path === '/health' ||
    req.path.startsWith('/telemetry/') ||
    req.path === '/admin/site-monitoring' ||
    req.path === '/admin/errors' ||
    req.path === '/admin/logs'
  ) {
    return next();
  }
  const startedAt = Date.now();
  const correlationId = createCorrelationId();
  res.on('finish', () => {
    const statusCode = res.statusCode || 200;
    recordApiMetric({
      endpoint: req.originalUrl || req.url,
      method: req.method,
      statusCode,
      latencyMs: Date.now() - startedAt,
      correlationId
    }).catch(() => {});
  });
  next();
});

// Admin Panel API & Telemetry Beacon routes
app.all(['/api/admin', '/api/admin/*'], handleAdminRequest);
app.post('/api/telemetry/:action', handleTelemetryRequest);

// Google OAuth setup & callback routes
app.get(['/api/auth/google', '/api/auth/google/'], googleAuthHandler);
app.get(['/api/auth/google/callback', '/api/auth/google/callback/'], googleAuthHandler);

// Global Open Elective Course Catalogue & Student Registration routes
app.all(['/api/open-electives', '/api/open-electives/:action'], handleOpenElectives);

// Authentication & Email Verification routes (unified with Vercel api/ handlers)
app.all('/api/auth/register', registerHandler);
app.all('/api/auth/login', loginHandler);
app.all('/api/auth/setup-password', setupPasswordHandler);
app.all('/api/auth/verify-email', verifyEmailHandler);
app.all('/api/auth/resend-verification', (req, res) => {
  req.query = { ...(req.query || {}), action: 'resend' };
  return verifyEmailHandler(req, res);
});
app.all('/api/auth/forgot-password', forgotPasswordHandler);
app.all('/api/auth/reset-password', resetPasswordHandler);
app.all('/api/auth/add-recovery-email', addRecoveryEmailHandler);
app.all('/api/auth/change-email', changeEmailHandler);
app.all('/api/auth/change-email-request', changeEmailRequestHandler);
app.all('/verify-email-change', verifyEmailChangeHandler);

// Student Profile & Academic Sync API (delegated to unified handler)
app.all('/api/student/:usn', (req, res) => {
  req.query = { ...(req.query || {}), usn: req.params.usn };
  return studentApiHandler(req, res);
});

// Static assets & SPA fallback (excluded from API rate limits)
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(path.join(__dirname)));

app.get('/favicon.ico', (req, res) => {
  res.sendFile(path.join(__dirname, 'favicon.svg'));
});

app.get('/privacy-policy', (req, res) => {
  res.sendFile(path.join(__dirname, 'privacy-policy.html'));
});

app.get('/verify-email', (req, res) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

function buildStandardAtlasUri(srvUri, srvRecords) {
  const parsed = new URL(srvUri);
  if (parsed.protocol !== 'mongodb+srv:') {
    throw new Error('Only mongodb+srv:// URIs can be converted to standard Atlas URIs.');
  }

  const auth = parsed.username
    ? `${encodeURIComponent(parsed.username)}${parsed.password ? `:${encodeURIComponent(parsed.password)}` : ''}@`
    : '';

  const database = parsed.pathname ? parsed.pathname.slice(1) : '';
  const queryParams = new URLSearchParams(parsed.searchParams);
  if (!queryParams.has('tls') && !queryParams.has('ssl')) {
    queryParams.set('tls', 'true');
  }
  if (!queryParams.has('retryWrites')) {
    queryParams.set('retryWrites', 'true');
  }
  if (!queryParams.has('w')) {
    queryParams.set('w', 'majority');
  }
  const query = queryParams.toString();
  const hosts = srvRecords.map(record => `${record.name}:${record.port}`).join(',');

  let standardUri = `mongodb://${auth}${hosts}`;
  if (database) standardUri += `/${database}`;
  if (query) standardUri += `?${query}`;
  return standardUri;
}

async function resolveAtlasSrv(srvHost) {
  const srvName = `_mongodb._tcp.${srvHost}`;
  try {
    return await dns.promises.resolveSrv(srvName);
  } catch (err) {
    if (err && err.code === 'ECONNREFUSED') {
      dns.setServers(['8.8.8.8', '1.1.1.1']);
      return await dns.promises.resolveSrv(srvName);
    }
    throw err;
  }
}

(async function connectToAtlas() {
  const poolOpts = {
    maxPoolSize: process.env.VERCEL === '1' ? 10 : 20,
    minPoolSize: 0,
    maxIdleTimeMS: 30000,
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 10000
  };
  try {
    await mongoose.connect(MONGODB_URI, poolOpts);
    console.log('✅ Connected to MongoDB Atlas');
  } catch (err) {
    if (MONGODB_URI.startsWith('mongodb+srv://')) {
      try {
        const parsed = new URL(MONGODB_URI.replace('mongodb+srv://', 'mongodb://'));
        const host = parsed.hostname;
        const srvRecords = await resolveAtlasSrv(host);
        const standardUri = buildStandardAtlasUri(MONGODB_URI, srvRecords);
        console.warn('Original SRV connection failed. Retrying using a non-SRV Atlas connection string...');
        await mongoose.connect(standardUri, poolOpts);
        console.log('✅ Connected to MongoDB Atlas using non-SRV connection string');
        return;
      } catch (fallbackErr) {
        console.error('Non-SRV Atlas fallback connection error:');
        console.error(fallbackErr && fallbackErr.message);
      }
    }

    console.error('MongoDB connection error:', err && err.message);
    process.exit(1);
  }
})();

const server = app.listen(PORT, () => {
  console.log(`SCFC Grade Calculator server listening on http://localhost:${PORT}`);
  console.log('Database: MongoDB Atlas');
  startCampaignScheduler();
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`❌ Port ${PORT} is already in use by another running process.`);
    console.error(`💡 Close the existing node process or run with: npx kill-port 3000`);
    process.exit(1);
  } else {
    throw err;
  }
});
