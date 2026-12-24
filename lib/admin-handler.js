const crypto = require('crypto');
const mongoose = require('mongoose');
const connectDB = require('./mongodb');
const Student = require('../models/Student');
const OpenElectiveCourse = require('../models/OpenElectiveCourse');
const AdminConfig = require('../models/AdminConfig');
const StudentActivity = require('../models/StudentActivity');
const SystemEvent = require('../models/SystemEvent');
const AdminAuditLog = require('../models/AdminAuditLog');
const { parseJsonBody } = require('./auth-session');
const {
  ADMIN_LOCKOUT_MAX_ATTEMPTS,
  ADMIN_LOCKOUT_DURATION_MS,
  ADMIN_SESSION_TTL_MS,
  validatePinFormat,
  checkIpRateLimit,
  resetIpRateLimit,
  buildCookieHeader,
  clearAdminCookieHeader,
  ensureAdminSigningSecret,
  signAdminSession,
  getPrimaryAdminConfig,
  authenticateAdminRequest,
  hashAdminPin,
  verifyAdminPin,
  revokeSessionJti
} = require('./admin-auth');
const {
  createCorrelationId,
  redactSensitiveText,
  hashIp,
  recordSystemEvent,
  recordAdminAudit
} = require('./telemetry');
const {
  extractClientIp,
  hashRateLimitId,
  consumeRateLimit,
  clearRateLimitScope,
  logRateLimitViolation,
  sendRateLimitResponse
} = require('./rate-limit');
const {
  applyApiSecurityHeaders,
  sanitizeQueryInput,
  parseSafeJsonBody,
  handleSafeApiError
} = require('./request-security');
const { handleCommunicationsRequest } = require('./comms-handler');
const { handleStudentManagementRequest } = require('./admin-student-mgmt');
const { handleCourseManagementRequest } = require('./admin-course-mgmt');
const { handleAcademicManagementRequest } = require('./admin-academic-mgmt');
const { handleSecurityRequest } = require('./admin-security-mgmt');

function setNoStoreHeaders(res) {
  applyApiSecurityHeaders(res);
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
}

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveAdminSubpath(req) {
  if (req.query && req.query.adminPath) {
    const rawPath = Array.isArray(req.query.adminPath)
      ? req.query.adminPath.join('/')
      : String(req.query.adminPath);
    return '/' + rawPath.replace(/^\/+/, '');
  }
  const rawUrl = String(req.originalUrl || req.url || '').split('?')[0];
  const idx = rawUrl.indexOf('/api/admin');
  if (idx >= 0) {
    const rest = rawUrl.slice(idx + '/api/admin'.length);
    return rest || '/';
  }
  return '/';
}

function computeActivityStatus(student, { activeDays = 7, inactiveDays = 30, nowMs = Date.now() } = {}) {
  const loginAt = student.lastLoginAt ? new Date(student.lastLoginAt).getTime() : null;
  const activityAt = student.lastActivityAt ? new Date(student.lastActivityAt).getTime() : null;

  if (!loginAt && !activityAt) {
    return 'never_logged_in';
  }
  const lastSeenMs = Math.max(loginAt || 0, activityAt || 0);
  const diffDays = (nowMs - lastSeenMs) / (24 * 60 * 60 * 1000);
  if (diffDays <= activeDays) return 'active';
  if (diffDays <= inactiveDays) return 'less_active';
  return 'inactive';
}

function getEmailProviderConfigStatus() {
  const hasGmailCreds = Boolean(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.GOOGLE_REFRESH_TOKEN
  );
  const hasResendKey = Boolean(process.env.RESEND_API_KEY);
  const resendFrom = process.env.RESEND_FROM_EMAIL || '';
  const resendUsingDefaultTestFrom = !resendFrom || resendFrom.includes('onboarding@resend.dev');
  const gmailSender = process.env.GMAIL_SENDER_EMAIL || '';

  return {
    primaryProvider: hasGmailCreds ? 'Gmail API (OAuth2)' : (hasResendKey ? 'Resend' : 'Not Configured'),
    gmail: {
      configured: hasGmailCreds,
      hasClientId: Boolean(process.env.GOOGLE_CLIENT_ID),
      hasClientSecret: Boolean(process.env.GOOGLE_CLIENT_SECRET),
      hasRefreshToken: Boolean(process.env.GOOGLE_REFRESH_TOKEN),
      senderDomain: gmailSender.includes('@') ? gmailSender.split('@')[1] : (hasGmailCreds ? 'gmail.com' : null)
    },
    resend: {
      configured: hasResendKey,
      usingSandboxSender: resendUsingDefaultTestFrom,
      fromDomain: resendFrom.includes('@') ? resendFrom.split('@')[1].replace(/[>\s]/g, '') : 'resend.dev'
    },
    deliveryWebhookConfigured: Boolean(process.env.RESEND_WEBHOOK_SECRET)
  };
}

function getOAuthAuthConfigStatus() {
  return {
    sessionSecretConfigured: Boolean(process.env.SESSION_SECRET || process.env.JWT_SECRET),
    adminSessionSecretConfigured: Boolean(process.env.ADMIN_SESSION_SECRET || process.env.SESSION_SECRET || process.env.JWT_SECRET),
    googleClientIdConfigured: Boolean(process.env.GOOGLE_CLIENT_ID),
    googleClientSecretConfigured: Boolean(process.env.GOOGLE_CLIENT_SECRET),
    googleRefreshTokenConfigured: Boolean(process.env.GOOGLE_REFRESH_TOKEN),
    googleSetupSecretConfigured: Boolean(process.env.GOOGLE_OAUTH_SETUP_SECRET),
    appUrlConfigured: Boolean(process.env.APP_URL)
  };
}

async function measureDbPingMs() {
  const start = Date.now();
  try {
    if (mongoose.connection && mongoose.connection.readyState === 1 && mongoose.connection.db) {
      await mongoose.connection.db.admin().ping();
      return { connected: true, latencyMs: Date.now() - start };
    }
    return { connected: false, latencyMs: null };
  } catch (err) {
    return { connected: false, latencyMs: null, error: redactSensitiveText(err.message) };
  }
}

function sanitizeStudentSummary(doc, thresholds) {
  const activityStatus = computeActivityStatus(doc, thresholds);
  const lastSeenAt = doc.lastActivityAt && doc.lastLoginAt
    ? (new Date(doc.lastActivityAt) > new Date(doc.lastLoginAt) ? doc.lastActivityAt : doc.lastLoginAt)
    : (doc.lastLoginAt || doc.lastActivityAt || null);

  return {
    usn: doc.usn,
    name: doc.name,
    email: doc.email || '',
    emailVerified: Boolean(doc.emailVerified),
    accountStatus: doc.isDeleted ? 'deleted' : (doc.accountStatus || 'active'),
    isDeleted: Boolean(doc.isDeleted),
    activityStatus,
    createdAt: doc.createdAt || null,
    firstLoginAt: doc.firstLoginAt || null,
    lastLoginAt: doc.lastLoginAt || null,
    lastActivityAt: doc.lastActivityAt || null,
    lastSeenAt,
    loginCount: Number(doc.loginCount || 0),
    failedLoginCount: Number(doc.failedLoginCount || 0),
    passwordResetRequestCount: Number(doc.passwordResetRequestCount || 0),
    currentSemester: doc.activeSemesterId || String(doc.currentSemester || 3)
  };
}

function buildStudentMatchFilter(statusFilter, { activeDays, inactiveDays, nowMs }) {
  const activeCutoff = new Date(nowMs - activeDays * 24 * 60 * 60 * 1000);
  const inactiveCutoff = new Date(nowMs - inactiveDays * 24 * 60 * 60 * 1000);

  if (statusFilter === 'never_logged_in') {
    return { lastLoginAt: null, lastActivityAt: null };
  }
  if (statusFilter === 'active') {
    return {
      $or: [
        { lastActivityAt: { $gte: activeCutoff } },
        { lastLoginAt: { $gte: activeCutoff } }
      ]
    };
  }
  if (statusFilter === 'less_active') {
    return {
      $and: [
        { $or: [{ lastLoginAt: { $ne: null } }, { lastActivityAt: { $ne: null } }] },
        {
          $or: [
            { lastActivityAt: null },
            { lastActivityAt: { $lt: activeCutoff } }
          ]
        },
        {
          $or: [
            { lastLoginAt: null },
            { lastLoginAt: { $lt: activeCutoff } }
          ]
        },
        {
          $or: [
            { lastActivityAt: { $gte: inactiveCutoff } },
            { lastLoginAt: { $gte: inactiveCutoff } }
          ]
        }
      ]
    };
  }
  if (statusFilter === 'inactive') {
    return {
      $and: [
        { $or: [{ lastLoginAt: { $ne: null } }, { lastActivityAt: { $ne: null } }] },
        {
          $or: [
            { lastActivityAt: null },
            { lastActivityAt: { $lt: inactiveCutoff } }
          ]
        },
        {
          $or: [
            { lastLoginAt: null },
            { lastLoginAt: { $lt: inactiveCutoff } }
          ]
        }
      ]
    };
  }
  return {};
}

async function handleAdminRequest(req, res) {
  setNoStoreHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const subpath = resolveAdminSubpath(req);
  const method = String(req.method || 'GET').toUpperCase();
  const correlationId = createCorrelationId();
  const clientIp = extractClientIp(req);
  const ipHash = hashRateLimitId(clientIp);

  try {
    if (!sanitizeQueryInput(req)) {
      return res.status(400).json({ success: false, message: 'Invalid query parameters.' });
    }

    await connectDB();

    // General Admin API protection (strict syncEvery: 1 on mutations; buffered on polling GETs)
    if (subpath !== '/status' && subpath !== '/login' && subpath !== '/setup') {
      const genAdminLimit = await consumeRateLimit({
        scope: 'admin_api_ip',
        id: ipHash,
        limit: 120,
        windowMs: 60 * 1000,
        syncEvery: method === 'GET' ? 5 : 1,
        endpoint: `/api/admin${subpath}`
      });
      if (!genAdminLimit.allowed) {
        await logRateLimitViolation({
          endpoint: `/api/admin${subpath}`,
          method,
          ipHash,
          scope: 'admin_api_ip',
          retryAfterSeconds: genAdminLimit.retryAfterSeconds,
          eventType: 'admin_api_rate_limit'
        });
        return sendRateLimitResponse(res, {
          retryAfterSeconds: genAdminLimit.retryAfterSeconds,
          limit: genAdminLimit.limit,
          remaining: 0,
          message: 'Too many admin API requests. Please wait a moment.'
        });
      }
    }

    // ---------------------------------------------------------
    // 1. PUBLIC SAFE AUTH STATUS (NO ADMIN DATA LEAKED)
    // ---------------------------------------------------------
    if (subpath === '/status' && method === 'GET') {
      const config = await getPrimaryAdminConfig({ includePinHash: false });
      const now = Date.now();
      const locked = Boolean(config && config.lockUntil && new Date(config.lockUntil).getTime() > now);
      const auth = await authenticateAdminRequest(req, { requireCsrf: false });
      return res.status(200).json({
        success: true,
        configured: Boolean(config),
        locked,
        lockedUntil: locked ? config.lockUntil : null,
        setupEndpointAvailable: !config && Boolean(process.env.ADMIN_SETUP_SECRET),
        authenticated: Boolean(auth && auth.authenticated),
        ...(auth && auth.authenticated ? { session: auth.session } : {})
      });
    }

    // ---------------------------------------------------------
    // 2. ONE-TIME SERVER SETUP (ONLY IF UNCONFIGURED + ADMIN_SETUP_SECRET)
    // ---------------------------------------------------------
    if (subpath === '/setup' && method === 'POST') {
      const setupIpLimit = await consumeRateLimit({
        scope: 'admin_setup_ip',
        id: ipHash,
        limit: 5,
        windowMs: 15 * 60 * 1000,
        blockDurationMs: 15 * 60 * 1000,
        syncEvery: 1,
        failClosed: true,
        endpoint: '/api/admin/setup'
      });
      if (!setupIpLimit.allowed) {
        if (!setupIpLimit.storageUnavailable) {
          await logRateLimitViolation({
            endpoint: '/api/admin/setup',
            method: 'POST',
            ipHash,
            scope: 'admin_setup_ip',
            retryAfterSeconds: setupIpLimit.retryAfterSeconds,
            eventType: 'admin_setup_rate_limit'
          });
        }
        return sendRateLimitResponse(res, {
          retryAfterSeconds: setupIpLimit.retryAfterSeconds,
          limit: setupIpLimit.limit,
          remaining: 0,
          storageUnavailable: Boolean(setupIpLimit.storageUnavailable),
          message: 'Too many admin setup attempts. Please wait before trying again.'
        });
      }

      const expectedSecret = process.env.ADMIN_SETUP_SECRET;
      if (!expectedSecret) {
        return res.status(403).json({
          success: false,
          message: 'Remote setup is disabled. Run "node scripts/setup-admin-pin.js" on the server.'
        });
      }

      const existing = await getPrimaryAdminConfig({ includePinHash: false });
      if (existing) {
        return res.status(403).json({
          success: false,
          message: 'Admin PIN is already configured. Public or repeated setup is not permitted.'
        });
      }

      const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
      const setupSecret = String(body.setupSecret || '');
      const pin = String(body.pin || '').trim();
      const confirmPin = String(body.confirmPin || '').trim();

      const bufA = Buffer.from(setupSecret, 'utf8');
      const bufB = Buffer.from(expectedSecret, 'utf8');
      if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
        await recordAdminAudit({
          action: 'ADMIN_SETUP_REJECTED',
          status: 'blocked',
          details: { reason: 'Invalid setup secret' },
          correlationId
        });
        return res.status(403).json({ success: false, message: 'Invalid setup authorization.' });
      }

      if (!validatePinFormat(pin)) {
        return res.status(400).json({ success: false, message: 'Admin PIN must be exactly 4 numeric digits.' });
      }
      if (pin !== confirmPin) {
        return res.status(400).json({ success: false, message: 'PIN and Confirm PIN must match.' });
      }

      const pinHash = await hashAdminPin(pin);
      const now = new Date();
      await AdminConfig.create({
        configKey: 'primary',
        adminName: 'Administrator',
        pinHash,
        sessionSecret: crypto.randomBytes(48).toString('hex'),
        pinSetAt: now,
        pinUpdatedAt: now,
        trackingStartedAt: now,
        sessionVersion: 1
      });

      await recordAdminAudit({
        action: 'ADMIN_SETUP_COMPLETED',
        status: 'success',
        details: { method: 'setup_secret' },
        correlationId
      });

      return res.status(201).json({
        success: true,
        message: 'Admin PIN initialized. You can now unlock the Admin Panel.'
      });
    }

    // ---------------------------------------------------------
    // 3. ADMIN PIN LOGIN
    // ---------------------------------------------------------
    if (subpath === '/login' && method === 'POST') {
      const sharedIpStatus = await consumeRateLimit({
        scope: 'admin_login_ip',
        id: ipHash,
        limit: 8,
        windowMs: 15 * 60 * 1000,
        blockDurationMs: 15 * 60 * 1000,
        syncEvery: 1,
        readOnlyCheck: true,
        failClosed: true,
        endpoint: '/api/admin/login'
      });
      if (!sharedIpStatus.allowed) {
        if (!sharedIpStatus.storageUnavailable) {
          await logRateLimitViolation({
            endpoint: '/api/admin/login',
            method: 'POST',
            ipHash,
            scope: 'admin_login_ip',
            retryAfterSeconds: sharedIpStatus.retryAfterSeconds,
            eventType: 'admin_login_rate_limit'
          });
        }
        return sendRateLimitResponse(res, {
          retryAfterSeconds: sharedIpStatus.retryAfterSeconds,
          limit: sharedIpStatus.limit,
          remaining: 0,
          storageUnavailable: Boolean(sharedIpStatus.storageUnavailable),
          message: `Too many requests. Try again in ${Math.ceil(sharedIpStatus.retryAfterSeconds / 60)} minute(s).`
        });
      }

      const config = await getPrimaryAdminConfig({ includePinHash: true });
      if (!config) {
        return res.status(403).json({
          success: false,
          notConfigured: true,
          message: 'Admin PIN is not initialized yet. Complete the one-time server setup first.'
        });
      }

      const nowMs = Date.now();
      if (config.lockUntil && new Date(config.lockUntil).getTime() > nowMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((new Date(config.lockUntil).getTime() - nowMs) / 1000));
        res.setHeader('Retry-After', String(retryAfterSeconds));
        return res.status(429).json({
          success: false,
          locked: true,
          lockedUntil: config.lockUntil,
          retryAfterSeconds,
          message: `Admin login temporarily locked due to repeated failed attempts. Try again in ${Math.ceil(retryAfterSeconds / 60)} minute(s).`
        });
      }

      const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
      const pin = String(body.pin || '').trim();
      if (!validatePinFormat(pin)) {
        await consumeRateLimit({ scope: 'admin_login_ip', id: ipHash, limit: 8, windowMs: 15 * 60 * 1000, blockDurationMs: 15 * 60 * 1000, syncEvery: 1 });
        checkIpRateLimit(ipHash);
        return res.status(400).json({
          success: false,
          message: 'Please enter a valid 4-digit numeric PIN.'
        });
      }

      const isMatch = await verifyAdminPin(pin, config.pinHash);
      if (!isMatch) {
        await consumeRateLimit({ scope: 'admin_login_ip', id: ipHash, limit: 8, windowMs: 15 * 60 * 1000, blockDurationMs: 15 * 60 * 1000, syncEvery: 1 });
        checkIpRateLimit(ipHash);
        const nextAttempts = Number(config.failedAttempts || 0) + 1;
        const shouldLock = nextAttempts >= ADMIN_LOCKOUT_MAX_ATTEMPTS;
        const lockUntil = shouldLock ? new Date(nowMs + ADMIN_LOCKOUT_DURATION_MS) : null;

        await AdminConfig.updateOne(
          { configKey: 'primary' },
          {
            $set: {
              failedAttempts: shouldLock ? 0 : nextAttempts,
              lastFailedAt: new Date(nowMs),
              lockUntil
            }
          }
        );

        await recordSystemEvent({
          category: 'auth',
          severity: shouldLock ? 'error' : 'warn',
          eventType: shouldLock ? 'admin_lockout' : 'admin_login_failed',
          endpoint: '/api/admin/login',
          method: 'POST',
          statusCode: shouldLock ? 429 : 401,
          message: shouldLock
            ? 'Admin panel locked for 15 minutes after repeated invalid PIN attempts.'
            : `Failed admin PIN unlock attempt (${nextAttempts}/${ADMIN_LOCKOUT_MAX_ATTEMPTS}).`,
          correlationId
        });

        await recordAdminAudit({
          action: shouldLock ? 'ADMIN_LOCKOUT' : 'ADMIN_LOGIN_FAILED',
          status: 'failed',
          details: { attempts: nextAttempts, locked: shouldLock },
          correlationId
        });

        if (shouldLock) {
          const lockRetry = Math.ceil(ADMIN_LOCKOUT_DURATION_MS / 1000);
          res.setHeader('Retry-After', String(lockRetry));
          return res.status(429).json({
            success: false,
            locked: true,
            lockedUntil: lockUntil,
            retryAfterSeconds: lockRetry,
            message: 'Too many invalid PIN attempts. Admin login is locked for 15 minutes.'
          });
        }

        const remaining = ADMIN_LOCKOUT_MAX_ATTEMPTS - nextAttempts;
        return res.status(401).json({
          success: false,
          remainingAttempts: remaining,
          message: `Incorrect PIN. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before temporary lockout.`
        });
      }

      // Success: clear actual failed-attempt IP & legacy counters without touching unrelated counters
      resetIpRateLimit(ipHash);
      await clearRateLimitScope({ scope: 'admin_login_ip', id: ipHash, windowMs: 15 * 60 * 1000 });
      await AdminConfig.updateOne(
        { configKey: 'primary' },
        {
          $set: {
            failedAttempts: 0,
            lockUntil: null,
            lastLoginAt: new Date(nowMs)
          }
        }
      );

      const signingSecret = await ensureAdminSigningSecret(config);
      const { token, payload } = signAdminSession({
        adminId: 'admin',
        sessionVersion: Number(config.sessionVersion || 1),
        ttlMs: ADMIN_SESSION_TTL_MS,
        signingSecret
      });

      res.setHeader('Set-Cookie', buildCookieHeader(token, req, ADMIN_SESSION_TTL_MS / 1000));

      await recordAdminAudit({
        action: 'ADMIN_LOGIN_SUCCESS',
        status: 'success',
        details: { jtiPrefix: payload.jti.slice(0, 8) },
        correlationId
      });

      return res.status(200).json({
        success: true,
        message: 'Admin Panel unlocked.',
        session: {
          adminId: 'admin',
          adminName: config.adminName || 'Administrator',
          issuedAt: payload.iat,
          expiresAt: payload.exp,
          csrfToken: payload.csrf,
          trackingStartedAt: config.trackingStartedAt || config.pinSetAt || config.createdAt
        }
      });
    }

    // ---------------------------------------------------------
    // ALL SUBSEQUENT ENDPOINTS REQUIRE SERVER-SIDE ADMIN SESSION
    // ---------------------------------------------------------
    const authResult = await authenticateAdminRequest(req);
    if (!authResult.authenticated) {
      return res.status(authResult.status || 401).json({
        success: false,
        message: authResult.message || 'Unauthorized admin access.'
      });
    }

    // ---------------------------------------------------------
    // 4. SESSION CHECK & LOGOUT & CHANGE PIN
    // ---------------------------------------------------------
    if (subpath === '/session' && method === 'GET') {
      return res.status(200).json({
        success: true,
        session: authResult.session
      });
    }

    if (subpath === '/logout' && method === 'POST') {
      await revokeSessionJti(authResult.session.jti, authResult.session.expiresAt);
      res.setHeader('Set-Cookie', clearAdminCookieHeader(req));
      await recordAdminAudit({
        action: 'ADMIN_LOGOUT',
        status: 'success',
        details: { jtiPrefix: authResult.session.jti.slice(0, 8) },
        correlationId
      });
      return res.status(200).json({ success: true, message: 'Admin session closed.' });
    }

    if (subpath === '/change-pin' && method === 'POST') {
      const changePinLimit = await consumeRateLimit({
        scope: 'admin_change_pin',
        id: ipHash,
        limit: 5,
        windowMs: 15 * 60 * 1000,
        blockDurationMs: 15 * 60 * 1000,
        syncEvery: 1,
        failClosed: true,
        endpoint: '/api/admin/change-pin'
      });
      if (!changePinLimit.allowed) {
        if (!changePinLimit.storageUnavailable) {
          await logRateLimitViolation({
            endpoint: '/api/admin/change-pin',
            method: 'POST',
            ipHash,
            scope: 'admin_change_pin',
            retryAfterSeconds: changePinLimit.retryAfterSeconds,
            eventType: 'admin_change_pin_rate_limit'
          });
        }
        return sendRateLimitResponse(res, {
          retryAfterSeconds: changePinLimit.retryAfterSeconds,
          limit: changePinLimit.limit,
          remaining: 0,
          storageUnavailable: Boolean(changePinLimit.storageUnavailable),
          message: 'Too many PIN change attempts. Please wait before trying again.'
        });
      }

      const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
      const currentPin = String(body.currentPin || '').trim();
      const newPin = String(body.newPin || '').trim();
      const confirmPin = String(body.confirmPin || '').trim();

      if (!validatePinFormat(currentPin) || !validatePinFormat(newPin)) {
        return res.status(400).json({ success: false, message: 'Both current and new PINs must be 4 numeric digits.' });
      }
      if (newPin !== confirmPin) {
        return res.status(400).json({ success: false, message: 'New PIN and confirmation do not match.' });
      }
      if (newPin === currentPin) {
        return res.status(400).json({ success: false, message: 'New PIN must be different from your current PIN.' });
      }

      const config = await getPrimaryAdminConfig({ includePinHash: true });
      const validCurrent = await verifyAdminPin(currentPin, config && config.pinHash);
      if (!validCurrent) {
        await recordAdminAudit({
          action: 'ADMIN_PIN_CHANGE_FAILED',
          status: 'failed',
          details: { reason: 'Incorrect current PIN' },
          correlationId
        });
        return res.status(401).json({ success: false, message: 'Current PIN is incorrect.' });
      }

      const newHash = await hashAdminPin(newPin);
      const nextVersion = Number(config.sessionVersion || 1) + 1;
      await AdminConfig.updateOne(
        { configKey: 'primary' },
        {
          $set: {
            pinHash: newHash,
            pinUpdatedAt: new Date(),
            sessionVersion: nextVersion,
            revokedSessions: []
          }
        }
      );

      const signingSecret = await ensureAdminSigningSecret(config);
      const { token, payload } = signAdminSession({
        adminId: 'admin',
        sessionVersion: nextVersion,
        ttlMs: ADMIN_SESSION_TTL_MS,
        signingSecret
      });
      res.setHeader('Set-Cookie', buildCookieHeader(token, req, ADMIN_SESSION_TTL_MS / 1000));

      await recordAdminAudit({
        action: 'ADMIN_PIN_CHANGED',
        status: 'success',
        details: { sessionVersion: nextVersion },
        correlationId
      });

      return res.status(200).json({
        success: true,
        message: 'Admin PIN updated successfully. Other sessions have been invalidated.',
        session: {
          ...authResult.session,
          ver: nextVersion,
          issuedAt: payload.iat,
          expiresAt: payload.exp,
          csrfToken: payload.csrf
        }
      });
    }

    // ---------------------------------------------------------
    // 5. ADMIN DASHBOARD OVERVIEW
    // ---------------------------------------------------------
    if (subpath === '/dashboard' && method === 'GET') {
      const now = new Date();
      const nowMs = now.getTime();
      const dayAgo = new Date(nowMs - 24 * 60 * 60 * 1000);
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
      const thresholds = {
        activeDays: Math.max(1, Math.min(30, Number(req.query.activeDays) || 7)),
        inactiveDays: Math.max(8, Math.min(365, Number(req.query.inactiveDays) || 30)),
        nowMs
      };

      const [
        dbPing,
        totalStudents,
        activeToday,
        activeCount,
        lessActiveCount,
        inactiveCount,
        neverLoggedInCount,
        newRegistrationsMonth,
        passwordResetsMonth,
        recentErrors,
        recentEmailEvents,
        recentOAuthErrors
      ] = await Promise.all([
        measureDbPingMs(),
        Student.countDocuments({}),
        Student.countDocuments({ $or: [{ lastLoginAt: { $gte: dayAgo } }, { lastActivityAt: { $gte: dayAgo } }] }),
        Student.countDocuments(buildStudentMatchFilter('active', thresholds)),
        Student.countDocuments(buildStudentMatchFilter('less_active', thresholds)),
        Student.countDocuments(buildStudentMatchFilter('inactive', thresholds)),
        Student.countDocuments(buildStudentMatchFilter('never_logged_in', thresholds)),
        Student.countDocuments({ createdAt: { $gte: monthStart } }),
        StudentActivity.countDocuments({
          eventType: { $in: ['password_reset_success', 'forgot_password_request'] },
          createdAt: { $gte: monthStart }
        }),
        SystemEvent.find({ severity: { $in: ['error', 'critical'] } })
          .sort({ createdAt: -1 })
          .limit(6)
          .lean(),
        SystemEvent.find({ category: 'email' })
          .sort({ createdAt: -1 })
          .limit(10)
          .lean(),
        SystemEvent.find({ category: { $in: ['oauth', 'auth'] }, severity: { $in: ['warn', 'error', 'critical'] } })
          .sort({ createdAt: -1 })
          .limit(5)
          .lean()
      ]);

      const emailConfig = getEmailProviderConfigStatus();
      const oauthConfig = getOAuthAuthConfigStatus();
      const emailFailuresRecent = recentEmailEvents.filter(e => e.deliveryState === 'failed' || e.severity === 'error').length;

      // Enrich central dashboard with real Course, Recovery, Academic, Audit & API summaries
      let extraDashboard = {
        courseStats: { totalCourses: null, activeCourses: null, archivedCourses: null, openElectives: null },
        studentExtra: { suspendedStudents: 0, deletedAwaitingRecovery: 0 },
        academicStats: { activeSemester: null, upcomingExamsCount: null, upcomingHolidaysCount: null, upcomingExams: [], upcomingHolidays: [] },
        apiHealth: { requests24h: 0, errors24h: 0, avgLatencyMs: null },
        recentRegistrations: [],
        recentAdminActions: [],
        recentSuspensionsAndRestorations: []
      };
      try {
        const Course = require('../models/Course');
        const AcademicExam = require('../models/AcademicExam');
        const AcademicEvent = require('../models/AcademicEvent');
        const AcademicSemester = require('../models/AcademicSemester');
        const todayIso = now.toISOString().slice(0, 10);

        const [
          suspendedStudents,
          deletedAwaitingRecovery,
          totalCourses,
          activeCourses,
          archivedCourses,
          openElectives,
          activeSemDoc,
          upcomingExams,
          upcomingHolidays,
          recentRegs,
          recentAudits,
          recentSusRest,
          apiAgg24h
        ] = await Promise.all([
          Student.countDocuments({ isDeleted: { $ne: true }, accountStatus: 'suspended' }),
          Student.countDocuments({ $or: [{ isDeleted: true }, { accountStatus: 'deleted' }], restoreUntil: { $gt: now } }),
          Course.countDocuments({}),
          Course.countDocuments({ status: 'active' }),
          Course.countDocuments({ status: 'archived' }),
          OpenElectiveCourse.countDocuments({ status: { $ne: 'archived' } }),
          AcademicSemester.findOne({ academicStatus: 'active' }).lean().catch(() => null),
          AcademicExam.find({ status: 'published', date: { $gte: todayIso } }).sort({ date: 1, startTime: 1 }).limit(5).lean().catch(() => []),
          AcademicEvent.find({ eventType: { $in: ['holiday', 'vacation'] }, isPublished: true, isCancelled: { $ne: true }, endDate: { $gte: todayIso } }).sort({ startDate: 1 }).limit(5).lean().catch(() => []),
          Student.find({ isDeleted: { $ne: true }, accountStatus: { $ne: 'deleted' } }).select('usn name department currentSemester activeSemesterId accountStatus createdAt').sort({ createdAt: -1 }).limit(6).lean(),
          AdminAuditLog.find({}).sort({ createdAt: -1 }).limit(8).lean(),
          AdminAuditLog.find({ action: { $in: ['ADMIN_SUSPEND_STUDENT', 'ADMIN_REACTIVATE_STUDENT', 'ADMIN_RESTORE_STUDENT', 'ADMIN_SOFT_DELETE_STUDENT'] } }).sort({ createdAt: -1 }).limit(6).lean(),
          SystemEvent.aggregate([
            { $match: { category: 'api', createdAt: { $gte: dayAgo } } },
            {
              $group: {
                _id: null,
                requests: { $sum: 1 },
                errors: { $sum: { $cond: [{ $gte: [{ $ifNull: ['$statusCode', 200] }, 400] }, 1, 0] } },
                avgLatencyMs: { $avg: '$latencyMs' }
              }
            }
          ]).catch(() => [])
        ]);

        const apiSummary24 = (Array.isArray(apiAgg24h) && apiAgg24h[0]) || null;
        extraDashboard = {
          courseStats: { totalCourses, activeCourses, archivedCourses, openElectives },
          studentExtra: { suspendedStudents, deletedAwaitingRecovery },
          academicStats: {
            activeSemester: activeSemDoc || null,
            upcomingExamsCount: upcomingExams.length,
            upcomingHolidaysCount: upcomingHolidays.length,
            upcomingExams,
            upcomingHolidays
          },
          apiHealth: {
            requests24h: apiSummary24 ? (apiSummary24.requests || 0) : 0,
            errors24h: apiSummary24 ? (apiSummary24.errors || 0) : 0,
            avgLatencyMs: apiSummary24 && apiSummary24.avgLatencyMs ? Math.round(apiSummary24.avgLatencyMs) : null
          },
          recentRegistrations: recentRegs,
          recentAdminActions: recentAudits,
          recentSuspensionsAndRestorations: recentSusRest
        };
      } catch (_) {}

      return res.status(200).json({
        success: true,
        generatedAt: now.toISOString(),
        trackingStartedAt: authResult.session.trackingStartedAt,
        thresholds: { activeDays: thresholds.activeDays, inactiveDays: thresholds.inactiveDays },
        kpis: {
          totalStudents,
          activeToday,
          activeStudents: activeCount,
          lessActiveStudents: lessActiveCount,
          inactiveStudents: inactiveCount,
          neverLoggedIn: neverLoggedInCount,
          newRegistrationsMonth,
          passwordResetsMonth,
          suspendedStudents: extraDashboard.studentExtra.suspendedStudents,
          deletedAwaitingRecovery: extraDashboard.studentExtra.deletedAwaitingRecovery,
          totalCourses: extraDashboard.courseStats.totalCourses,
          activeCourses: extraDashboard.courseStats.activeCourses,
          archivedCourses: extraDashboard.courseStats.archivedCourses,
          openElectives: extraDashboard.courseStats.openElectives,
          upcomingExamsCount: extraDashboard.academicStats.upcomingExamsCount,
          upcomingHolidaysCount: extraDashboard.academicStats.upcomingHolidaysCount
        },
        serviceHealth: {
          website: {
            status: 'Online',
            state: 'healthy',
            detail: 'Serving active frontend & API routes'
          },
          server: {
            status: 'Healthy',
            state: 'healthy',
            runtime: process.env.VERCEL === '1' ? 'Vercel Serverless' : 'Express Dev Server',
            uptimeSeconds: Math.round(process.uptime())
          },
          database: {
            status: dbPing.connected ? 'Connected' : 'Disconnected',
            state: dbPing.connected ? 'healthy' : 'error',
            latencyMs: dbPing.latencyMs
          },
          api: {
            status: extraDashboard.apiHealth.requests24h > 0
              ? `${extraDashboard.apiHealth.requests24h} req / 24h`
              : 'Monitoring Active',
            state: extraDashboard.apiHealth.errors24h > 5 ? 'warn' : 'healthy',
            avgLatencyMs: extraDashboard.apiHealth.avgLatencyMs,
            errors24h: extraDashboard.apiHealth.errors24h
          },
          email: {
            status: !emailConfig.gmail.configured && !emailConfig.resend.configured
              ? 'Not Configured'
              : (emailFailuresRecent > 0 ? 'Degraded' : 'Configured'),
            state: !emailConfig.gmail.configured && !emailConfig.resend.configured
              ? 'error'
              : (emailFailuresRecent > 0 ? 'warn' : 'healthy'),
            provider: emailConfig.primaryProvider,
            deliveryWebhookConfigured: emailConfig.deliveryWebhookConfigured
          },
          oauth: {
            status: oauthConfig.googleClientIdConfigured && oauthConfig.googleRefreshTokenConfigured
              ? (recentOAuthErrors.length > 0 ? 'Warnings' : 'Configured')
              : 'Incomplete',
            state: oauthConfig.googleClientIdConfigured && oauthConfig.googleRefreshTokenConfigured
              ? (recentOAuthErrors.length > 0 ? 'warn' : 'healthy')
              : 'warn',
            recentWarnings: recentOAuthErrors.length
          }
        },
        academicStats: extraDashboard.academicStats,
        recentRegistrations: extraDashboard.recentRegistrations,
        recentAdminActions: extraDashboard.recentAdminActions,
        recentSuspensionsAndRestorations: extraDashboard.recentSuspensionsAndRestorations,
        recentErrors
      });
    }

    if (subpath === '/health-check' && method === 'POST') {
      const dbPing = await measureDbPingMs();
      const emailConfig = getEmailProviderConfigStatus();
      const oauthConfig = getOAuthAuthConfigStatus();
      const overallHealthy = dbPing.connected && (emailConfig.gmail.configured || emailConfig.resend.configured);

      await recordSystemEvent({
        category: 'system',
        severity: dbPing.connected ? 'info' : 'error',
        eventType: 'manual_health_check',
        endpoint: '/api/admin/health-check',
        method: 'POST',
        statusCode: dbPing.connected ? 200 : 503,
        latencyMs: dbPing.latencyMs,
        message: `Admin triggered health check — DB: ${dbPing.connected ? `Connected (${dbPing.latencyMs}ms)` : 'Disconnected'}, Email: ${emailConfig.primaryProvider}`,
        correlationId
      });

      await recordAdminAudit({
        action: 'ADMIN_RUN_HEALTH_CHECK',
        targetResource: 'system_health',
        status: dbPing.connected ? 'success' : 'failed',
        correlationId
      });

      return res.status(200).json({
        success: true,
        checkedAt: new Date().toISOString(),
        overallHealthy,
        services: {
          studentDashboard: { status: 'Operational', state: 'healthy' },
          adminPanel: { status: 'Operational', state: 'healthy' },
          database: {
            status: dbPing.connected ? `Operational (${dbPing.latencyMs}ms)` : 'Failed',
            state: dbPing.connected ? 'healthy' : 'error',
            latencyMs: dbPing.latencyMs
          },
          emailService: {
            status: (emailConfig.gmail.configured || emailConfig.resend.configured) ? 'Configured' : 'Degraded (Unconfigured)',
            state: (emailConfig.gmail.configured || emailConfig.resend.configured) ? 'healthy' : 'warn'
          },
          oauth: {
            status: (oauthConfig.googleClientIdConfigured && oauthConfig.googleRefreshTokenConfigured) ? 'Configured' : 'Incomplete',
            state: (oauthConfig.googleClientIdConfigured && oauthConfig.googleRefreshTokenConfigured) ? 'healthy' : 'warn'
          }
        }
      });
    }

    if (subpath.startsWith('/communications')) {
      const handled = await handleCommunicationsRequest(req, res, subpath, authResult);
      if (handled !== null) return handled;
    }

    if (subpath.startsWith('/student-management')) {
      const handled = await handleStudentManagementRequest({
        req,
        res,
        subpath,
        method,
        correlationId,
        recordAdminAudit
      });
      if (handled !== null) return handled;
    }

    if (subpath.startsWith('/course-management')) {
      const handled = await handleCourseManagementRequest({
        req,
        res,
        subpath,
        method,
        correlationId,
        recordAdminAudit
      });
      if (handled !== null) return handled;
    }

    if (subpath.startsWith('/academic')) {
      const handled = await handleAcademicManagementRequest({
        req,
        res,
        subpath,
        method,
        correlationId,
        recordAdminAudit
      });
      if (handled !== null) return handled;
    }

    if (subpath.startsWith('/security')) {
      const handled = await handleSecurityRequest({
        req,
        res,
        subpath,
        method
      });
      if (handled !== null) return handled;
    }

    // ---------------------------------------------------------
    // 6. SITE MONITORING (7 SUB-SECTIONS)
    // ---------------------------------------------------------
    if (subpath === '/site-monitoring' && method === 'GET') {
      const range = String(req.query.range || '7d');
      const nowMs = Date.now();
      const rangeMsMap = {
        '24h': 24 * 60 * 60 * 1000,
        '7d': 7 * 24 * 60 * 60 * 1000,
        '30d': 30 * 24 * 60 * 60 * 1000
      };
      const sinceDate = range === 'all' ? null : new Date(nowMs - (rangeMsMap[range] || rangeMsMap['7d']));
      const timeFilter = sinceDate ? { createdAt: { $gte: sinceDate } } : {};

      const [
        dbPing,
        studentCount,
        oeCount,
        activityCount,
        sysEventCount,
        auditCount,
        apiAgg,
        apiSeries,
        apiFailures,
        emailEvents,
        oauthAuthEvents,
        recentErrors,
        errorCountsByCategory,
        recentSysActivity,
        recentStuActivity,
        activeUsers24h,
        activeSeriesAgg
      ] = await Promise.all([
        measureDbPingMs(),
        Student.countDocuments({}),
        OpenElectiveCourse.countDocuments({}),
        StudentActivity.countDocuments({}),
        SystemEvent.countDocuments({}),
        AdminAuditLog.countDocuments({}),
        SystemEvent.aggregate([
          { $match: { category: 'api', ...timeFilter } },
          {
            $group: {
              _id: { endpoint: '$endpoint', method: '$method' },
              total: { $sum: 1 },
              successCount: {
                $sum: { $cond: [{ $lt: [{ $ifNull: ['$statusCode', 200] }, 400] }, 1, 0] }
              },
              failedCount: {
                $sum: { $cond: [{ $gte: [{ $ifNull: ['$statusCode', 200] }, 400] }, 1, 0] }
              },
              avgLatencyMs: { $avg: '$latencyMs' },
              maxLatencyMs: { $max: '$latencyMs' }
            }
          },
          { $sort: { total: -1 } },
          { $limit: 40 }
        ]),
        SystemEvent.aggregate([
          { $match: { category: 'api', ...timeFilter } },
          {
            $group: {
              _id: {
                $dateToString: {
                  format: range === '24h' ? '%Y-%m-%d %H:00' : '%Y-%m-%d',
                  date: '$createdAt'
                }
              },
              total: { $sum: 1 },
              errors: {
                $sum: { $cond: [{ $gte: [{ $ifNull: ['$statusCode', 200] }, 400] }, 1, 0] }
              },
              avgLatencyMs: { $avg: '$latencyMs' }
            }
          },
          { $sort: { _id: 1 } },
          { $limit: 48 }
        ]),
        SystemEvent.find({ category: 'api', statusCode: { $gte: 400 }, ...timeFilter })
          .sort({ createdAt: -1 })
          .limit(20)
          .lean(),
        SystemEvent.find({ category: 'email', ...timeFilter })
          .sort({ createdAt: -1 })
          .limit(50)
          .lean(),
        SystemEvent.find({ category: { $in: ['oauth', 'auth'] }, ...timeFilter })
          .sort({ createdAt: -1 })
          .limit(40)
          .lean(),
        SystemEvent.find({ severity: { $in: ['warn', 'error', 'critical'] }, ...timeFilter })
          .sort({ createdAt: -1 })
          .limit(30)
          .lean(),
        SystemEvent.aggregate([
          { $match: { severity: { $in: ['warn', 'error', 'critical'] }, ...timeFilter } },
          { $group: { _id: '$category', count: { $sum: 1 } } },
          { $sort: { count: -1 } }
        ]),
        SystemEvent.find({}).sort({ createdAt: -1 }).limit(12).lean(),
        StudentActivity.find({}).sort({ createdAt: -1 }).limit(8).lean(),
        Student.countDocuments({
          $or: [
            { lastLoginAt: { $gte: new Date(nowMs - 24 * 60 * 60 * 1000) } },
            { lastActivityAt: { $gte: new Date(nowMs - 24 * 60 * 60 * 1000) } }
          ]
        }),
        StudentActivity.aggregate([
          { $match: timeFilter },
          {
            $group: {
              _id: {
                $dateToString: {
                  format: range === '24h' ? '%Y-%m-%d %H:00' : '%Y-%m-%d',
                  date: '$createdAt'
                }
              },
              usns: { $addToSet: '$usn' }
            }
          },
          { $project: { _id: 1, activeUsers: { $size: '$usns' } } },
          { $sort: { _id: 1 } },
          { $limit: 48 }
        ])
      ]);

      const emailConfig = getEmailProviderConfigStatus();
      const oauthConfig = getOAuthAuthConfigStatus();

      const emailStats = {
        accepted: emailEvents.filter(e => e.deliveryState === 'accepted').length,
        delivered: emailEvents.filter(e => e.deliveryState === 'delivered').length,
        bounced: emailEvents.filter(e => e.deliveryState === 'bounced').length,
        failed: emailEvents.filter(e => e.deliveryState === 'failed' || e.severity === 'error').length,
        lastSuccessAt: (emailEvents.find(e => e.deliveryState === 'accepted' || e.deliveryState === 'delivered') || {}).createdAt || null,
        lastFailureAt: (emailEvents.find(e => e.deliveryState === 'failed' || e.severity === 'error') || {}).createdAt || null
      };

      const totalApiReq = apiAgg.reduce((acc, r) => acc + r.total, 0);
      const totalApiErr = apiAgg.reduce((acc, r) => acc + r.failedCount, 0);
      const avgApiLatency = totalApiReq > 0
        ? Math.round(apiAgg.reduce((acc, r) => acc + ((r.avgLatencyMs || 0) * r.total), 0) / totalApiReq)
        : null;

      const activeMap = new Map((activeSeriesAgg || []).map(x => [x._id, x.activeUsers || 0]));
      const mergedActivity = [
        ...(recentSysActivity || []).map(e => ({
          kind: e.category,
          severity: e.severity,
          summary: e.message,
          createdAt: e.createdAt
        })),
        ...(recentStuActivity || []).map(a => ({
          kind: a.category,
          severity: a.severity === 'error' ? 'error' : (a.severity === 'warn' ? 'warn' : 'info'),
          summary: `${a.usn}: ${a.summary}`,
          createdAt: a.createdAt
        }))
      ]
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, 10);

      return res.status(200).json({
        success: true,
        range,
        generatedAt: new Date(nowMs).toISOString(),
        trackingStartedAt: authResult.session.trackingStartedAt,
        websiteOverview: {
          availability: 'Online',
          historicalUptimeNotice: process.env.VERCEL === '1'
            ? 'Vercel Serverless functions scale per request; continuous synthetic uptime % is not measured externally.'
            : `Local process active for ${Math.round(process.uptime())}s; historical multi-day uptime requires an external uptime probe.`,
          environment: process.env.VERCEL_ENV || (process.env.VERCEL === '1' ? 'production' : 'local'),
          region: process.env.VERCEL_REGION || 'local',
          frontendHealth: 'Active (SCFC StudentOS SPA)',
          backendHealth: 'Operational',
          dbConnected: dbPing.connected,
          dbPingMs: dbPing.latencyMs,
          activeUsers24h,
          avgResponseMs: avgApiLatency,
          apiErrorRatePct: totalApiReq > 0 ? Number(((totalApiErr / totalApiReq) * 100).toFixed(2)) : 0,
          emailConfigured: emailConfig.gmail.configured || emailConfig.resend.configured,
          emailStatusText: (!emailConfig.gmail.configured && !emailConfig.resend.configured)
            ? 'Unconfigured'
            : (emailStats.failed > 0 ? 'Degraded' : 'Operational'),
          authConfigured: oauthConfig.sessionSecretConfigured,
          recentActivity: mergedActivity,
          performanceSeries: Array.from(new Set([
            ...apiSeries.map(s => s._id),
            ...Array.from(activeMap.keys())
          ])).sort().map(bucket => {
            const apiItem = apiSeries.find(s => s._id === bucket) || {};
            return {
              bucket,
              avgLatencyMs: apiItem.avgLatencyMs ? Math.round(apiItem.avgLatencyMs) : 0,
              requests: apiItem.total || 0,
              activeUsers: activeMap.get(bucket) || 0
            };
          })
        },
        serverAndDatabase: {
          database: {
            connected: dbPing.connected,
            readyState: mongoose.connection ? mongoose.connection.readyState : 0,
            pingLatencyMs: dbPing.latencyMs,
            error: dbPing.error || null,
            collections: {
              students: studentCount,
              openElectiveCatalogue: oeCount,
              studentActivities: activityCount,
              systemEvents: sysEventCount,
              adminAuditLogs: auditCount
            }
          },
          server: {
            nodeVersion: process.version,
            platform: process.platform,
            runtime: process.env.VERCEL === '1' ? 'Vercel Serverless' : 'Express Node Server',
            environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'development',
            deploymentCommit: process.env.VERCEL_GIT_COMMIT_SHA ? process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7) : null,
            processUptimeSeconds: Math.round(process.uptime()),
            memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
            memoryHeapUsedMb: Math.round(process.memoryUsage().heapUsed / (1024 * 1024))
          },
          recentDbFailures: recentErrors.filter(e => e.category === 'db').slice(0, 10)
        },
        apiMonitoring: {
          summary: {
            totalRequests: totalApiReq,
            failedRequests: totalApiErr,
            errorRatePct: totalApiReq > 0 ? Number(((totalApiErr / totalApiReq) * 100).toFixed(2)) : 0,
            avgLatencyMs: avgApiLatency
          },
          endpoints: apiAgg.map(r => ({
            endpoint: r._id.endpoint || 'unknown',
            method: r._id.method || 'GET',
            total: r.total,
            successCount: r.successCount,
            failedCount: r.failedCount,
            errorRatePct: r.total > 0 ? Number(((r.failedCount / r.total) * 100).toFixed(2)) : 0,
            avgLatencyMs: r.avgLatencyMs ? Math.round(r.avgLatencyMs) : 0,
            maxLatencyMs: r.maxLatencyMs ? Math.round(r.maxLatencyMs) : 0
          })),
          timeSeries: apiSeries.map(s => ({
            bucket: s._id,
            total: s.total,
            errors: s.errors,
            avgLatencyMs: s.avgLatencyMs ? Math.round(s.avgLatencyMs) : 0
          })),
          recentFailures: apiFailures
        },
        emailMonitoring: {
          config: emailConfig,
          stats: emailStats,
          recentEvents: emailEvents.slice(0, 25),
          deliveryNotice: emailConfig.deliveryWebhookConfigured
            ? 'Webhook tracking enabled for delivery/bounce confirmation.'
            : 'Delivery webhooks are not configured; successful events reflect provider API acceptance only, not confirmed inbox delivery.'
        },
        oauthAndAuth: {
          config: oauthConfig,
          recentEvents: oauthAuthEvents,
          lastAuthEventAt: oauthAuthEvents[0] ? oauthAuthEvents[0].createdAt : null,
          safetyNotice: 'OAuth tokens, client secrets, and session secrets are never exposed or auto-refreshed by monitoring.'
        },
        errorsAndFailures: {
          countsByCategory: errorCountsByCategory.map(c => ({ category: c._id, count: c.count })),
          recentErrors
        }
      });
    }

    // ---------------------------------------------------------
    // 7. FILTERABLE ERRORS & SYSTEM LOGS
    // ---------------------------------------------------------
    if (subpath === '/errors' && method === 'GET') {
      const category = String(req.query.category || 'all');
      const severity = String(req.query.severity || 'all');
      const q = String(req.query.q || '').trim();
      const from = req.query.from ? new Date(String(req.query.from)) : null;
      const to = req.query.to ? new Date(String(req.query.to)) : null;
      const page = Math.min(1000, Math.max(1, Number(req.query.page) || 1));
      const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 20));

      const filter = {
        severity: severity !== 'all' ? severity : { $in: ['warn', 'error', 'critical'] }
      };
      if (category !== 'all') filter.category = category;
      if ((from && !isNaN(from.getTime())) || (to && !isNaN(to.getTime()))) {
        filter.createdAt = {};
        if (from && !isNaN(from.getTime())) filter.createdAt.$gte = from;
        if (to && !isNaN(to.getTime())) filter.createdAt.$lte = to;
      }
      if (q) {
        const rx = new RegExp(escapeRegex(q), 'i');
        filter.$or = [{ message: rx }, { endpoint: rx }, { usn: rx }, { correlationId: rx }, { eventType: rx }];
      }

      const [total, items] = await Promise.all([
        SystemEvent.countDocuments(filter),
        SystemEvent.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean()
      ]);

      return res.status(200).json({
        success: true,
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        items
      });
    }

    if (subpath === '/logs' && method === 'GET') {
      const source = String(req.query.source || 'system'); // 'system' | 'audit'
      const category = String(req.query.category || 'all');
      const severity = String(req.query.severity || 'all');
      const q = String(req.query.q || '').trim();
      const from = req.query.from ? new Date(String(req.query.from)) : null;
      const to = req.query.to ? new Date(String(req.query.to)) : null;
      const page = Math.min(1000, Math.max(1, Number(req.query.page) || 1));
      const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 25));

      if (source === 'audit') {
        const filter = {};
        if (q) {
          const rx = new RegExp(escapeRegex(q), 'i');
          filter.$or = [{ action: rx }, { targetUsn: rx }, { targetResource: rx }, { correlationId: rx }];
        }
        if ((from && !isNaN(from.getTime())) || (to && !isNaN(to.getTime()))) {
          filter.createdAt = {};
          if (from && !isNaN(from.getTime())) filter.createdAt.$gte = from;
          if (to && !isNaN(to.getTime())) filter.createdAt.$lte = to;
        }
        const [total, items] = await Promise.all([
          AdminAuditLog.countDocuments(filter),
          AdminAuditLog.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean()
        ]);
        return res.status(200).json({
          success: true,
          source: 'audit',
          total,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(total / limit)),
          items
        });
      }

      const filter = {};
      if (category !== 'all') filter.category = category;
      if (severity !== 'all') filter.severity = severity;
      if ((from && !isNaN(from.getTime())) || (to && !isNaN(to.getTime()))) {
        filter.createdAt = {};
        if (from && !isNaN(from.getTime())) filter.createdAt.$gte = from;
        if (to && !isNaN(to.getTime())) filter.createdAt.$lte = to;
      }
      if (q) {
        const rx = new RegExp(escapeRegex(q), 'i');
        filter.$or = [{ message: rx }, { endpoint: rx }, { usn: rx }, { correlationId: rx }, { eventType: rx }];
      }

      const [total, items] = await Promise.all([
        SystemEvent.countDocuments(filter),
        SystemEvent.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean()
      ]);

      return res.status(200).json({
        success: true,
        source: 'system',
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        items
      });
    }

    if (subpath === '/students/export-report' && method === 'GET') {
      const nowMs = Date.now();
      const thresholds = { activeDays: 7, inactiveDays: 30, nowMs };
      const allDocs = await Student.find({ isDeleted: { $ne: true }, accountStatus: { $ne: 'deleted' } })
        .select('usn name email emailVerified accountStatus isDeleted createdAt firstLoginAt lastLoginAt lastActivityAt loginCount failedLoginCount passwordResetRequestCount')
        .sort({ lastActivityAt: -1, createdAt: -1 })
        .limit(2000)
        .lean();

      const header = 'USN,Name,Email,EmailVerified,AccountStatus,ActivityStatus,LastLoginAt,LastActivityAt,LoginCount,FailedLogins,PasswordResets\n';
      const rows = allDocs.map(d => {
        const st = computeActivityStatus(d, thresholds);
        const escCsv = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
        return [
          escCsv(d.usn),
          escCsv(d.name),
          escCsv(d.email || ''),
          escCsv(Boolean(d.emailVerified)),
          escCsv(d.accountStatus || 'active'),
          escCsv(st),
          escCsv(d.lastLoginAt ? new Date(d.lastLoginAt).toISOString() : ''),
          escCsv(d.lastActivityAt ? new Date(d.lastActivityAt).toISOString() : ''),
          Number(d.loginCount || 0),
          Number(d.failedLoginCount || 0),
          Number(d.passwordResetRequestCount || 0)
        ].join(',');
      }).join('\n');

      await recordAdminAudit({
        action: 'ADMIN_EXPORT_STUDENTS_REPORT',
        targetResource: 'students_report',
        status: 'success',
        details: { count: allDocs.length },
        correlationId
      });

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="scfc-students-monitoring-report.csv"');
      return res.status(200).send(header + rows);
    }

    // ---------------------------------------------------------
    // 8. ALL STUDENTS LIST (SEARCH, FILTER, PAGINATED + ANALYTICS)
    // ---------------------------------------------------------
    if (subpath === '/students' && method === 'GET') {
      const q = String(req.query.q || '').trim();
      const statusFilter = String(req.query.status || 'all').toLowerCase();
      const chartDays = Math.min(30, Math.max(7, Number(req.query.chartDays) || 7));
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 15));
      const nowMs = Date.now();
      const thresholds = {
        activeDays: Math.max(1, Math.min(30, Number(req.query.activeDays) || 7)),
        inactiveDays: Math.max(8, Math.min(365, Number(req.query.inactiveDays) || 30)),
        nowMs
      };

      const notDeletedClause = { isDeleted: { $ne: true }, accountStatus: { $ne: 'deleted' } };
      const clauses = [notDeletedClause];
      if (q) {
        clauses.push({
          $or: [
            { usn: new RegExp(escapeRegex(q), 'i') },
            { name: new RegExp(escapeRegex(q), 'i') },
            { email: new RegExp(escapeRegex(q), 'i') }
          ]
        });
      }
      const statusMatch = buildStudentMatchFilter(statusFilter, thresholds);
      if (Object.keys(statusMatch).length) clauses.push(statusMatch);
      const finalFilter = clauses.length === 1 ? clauses[0] : { $and: clauses };

      const withNotDel = (f) => (Object.keys(f).length ? { $and: [notDeletedClause, f] } : notDeletedClause);
      const projection = 'usn name email emailVerified accountStatus isDeleted createdAt firstLoginAt lastLoginAt lastActivityAt loginCount failedLoginCount passwordResetRequestCount currentSemester activeSemesterId';
      const chartSince = new Date(nowMs - (chartDays - 1) * 86400000);

      const [
        totalFiltered,
        studentsRaw,
        countAll,
        countActive,
        countLessActive,
        countInactive,
        countNever,
        deletedCount,
        topActiveRaw,
        dailyActivityAgg
      ] = await Promise.all([
        Student.countDocuments(finalFilter),
        Student.find(finalFilter)
          .select(projection)
          .sort({ lastActivityAt: -1, lastLoginAt: -1, createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Student.countDocuments(notDeletedClause),
        Student.countDocuments(withNotDel(buildStudentMatchFilter('active', thresholds))),
        Student.countDocuments(withNotDel(buildStudentMatchFilter('less_active', thresholds))),
        Student.countDocuments(withNotDel(buildStudentMatchFilter('inactive', thresholds))),
        Student.countDocuments(withNotDel(buildStudentMatchFilter('never_logged_in', thresholds))),
        Student.countDocuments({ $or: [{ isDeleted: true }, { accountStatus: 'deleted' }] }),
        Student.find({ $and: [notDeletedClause, { $or: [{ lastLoginAt: { $ne: null } }, { lastActivityAt: { $ne: null } }] }] })
          .select(projection)
          .sort({ lastLoginAt: -1, lastActivityAt: -1 })
          .limit(5)
          .lean(),
        StudentActivity.aggregate([
          { $match: { createdAt: { $gte: chartSince } } },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
              usns: { $addToSet: '$usn' }
            }
          },
          { $project: { _id: 1, activeCount: { $size: '$usns' } } },
          { $sort: { _id: 1 } }
        ])
      ]);

      const dailyMap = new Map((dailyActivityAgg || []).map(x => [x._id, x.activeCount || 0]));
      const activitySeries = [];
      for (let i = chartDays - 1; i >= 0; i--) {
        const d = new Date(nowMs - i * 86400000);
        const key = d.toISOString().slice(0, 10);
        const activeOnDay = dailyMap.get(key) || 0;
        activitySeries.push({
          date: key,
          label: d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit' }),
          active: activeOnDay,
          inactive: Math.max(0, countAll - activeOnDay)
        });
      }

      return res.status(200).json({
        success: true,
        trackingStartedAt: authResult.session.trackingStartedAt,
        thresholds: { activeDays: thresholds.activeDays, inactiveDays: thresholds.inactiveDays },
        page,
        limit,
        total: totalFiltered,
        totalPages: Math.max(1, Math.ceil(totalFiltered / limit)),
        summaryCounts: {
          all: countAll,
          active: countActive,
          less_active: countLessActive,
          inactive: countInactive,
          never_logged_in: countNever,
          deleted: deletedCount
        },
        activitySeries,
        topActiveStudents: topActiveRaw.map(doc => sanitizeStudentSummary(doc, thresholds)),
        students: studentsRaw.map(doc => sanitizeStudentSummary(doc, thresholds))
      });
    }

    // ---------------------------------------------------------
    // 9. INDIVIDUAL STUDENT PROFILE (/students/:usn and /students/:usn/export)
    // ---------------------------------------------------------
    const studentExportMatch = subpath.match(/^\/students\/([^/]+)\/export$/i);
    const studentProfileMatch = subpath.match(/^\/students\/([^/]+)$/i);

    if ((studentExportMatch || studentProfileMatch) && method === 'GET') {
      const rawUsn = decodeURIComponent((studentExportMatch || studentProfileMatch)[1] || '').trim().toUpperCase();
      if (!rawUsn) {
        return res.status(400).json({ success: false, message: 'Student USN is required.' });
      }

      const student = await Student.findOne({ usn: rawUsn }).lean();
      if (!student) {
        return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
      }

      const nowMs = Date.now();
      const thresholds = {
        activeDays: Math.max(1, Math.min(30, Number(req.query.activeDays) || 7)),
        inactiveDays: Math.max(8, Math.min(365, Number(req.query.inactiveDays) || 30)),
        nowMs
      };
      const activityStatus = computeActivityStatus(student, thresholds);

      // Bounded, indexed pagination & filtering for Login History & Activity Timeline
      const loginPage = Math.max(1, Number(req.query.loginPage) || 1);
      const loginLimit = Math.min(50, Math.max(5, Number(req.query.loginLimit) || 15));
      const loginStatus = String(req.query.loginStatus || 'all').trim();
      const loginQ = String(req.query.loginQ || '').trim();
      const loginFrom = req.query.loginFrom ? new Date(String(req.query.loginFrom)) : null;
      const loginTo = req.query.loginTo ? new Date(String(req.query.loginTo)) : null;

      const loginFilter = {
        usn: rawUsn,
        eventType: ['login_success', 'login_failed', 'logout', 'login_lockout'].includes(loginStatus)
          ? loginStatus
          : { $in: ['login_success', 'login_failed', 'logout', 'session_expired', 'login_lockout'] }
      };
      if ((loginFrom && !isNaN(loginFrom.getTime())) || (loginTo && !isNaN(loginTo.getTime()))) {
        loginFilter.createdAt = {};
        if (loginFrom && !isNaN(loginFrom.getTime())) loginFilter.createdAt.$gte = loginFrom;
        if (loginTo && !isNaN(loginTo.getTime())) {
          const endD = new Date(loginTo);
          endD.setUTCHours(23, 59, 59, 999);
          loginFilter.createdAt.$lte = endD;
        }
      }
      if (loginQ) {
        const lrx = new RegExp(escapeRegex(loginQ), 'i');
        loginFilter.$or = [
          { summary: lrx },
          { eventType: lrx },
          { 'device.browser': lrx },
          { 'device.os': lrx },
          { 'device.deviceType': lrx },
          { ipHash: lrx }
        ];
      }

      const actPage = Math.max(1, Number(req.query.actPage) || 1);
      const actLimit = Math.min(50, Math.max(5, Number(req.query.actLimit) || 20));
      const actFilter = String(req.query.actFilter || 'all').trim().toLowerCase();

      const actFilterMap = {
        auth: { usn: rawUsn, category: 'auth' },
        account: { usn: rawUsn, category: { $in: ['password', 'email', 'profile'] } },
        academic: { usn: rawUsn, category: 'academic' },
        security: { usn: rawUsn, category: { $in: ['security', 'session'] } }
      };

      const isAdminOnlyAct = actFilter === 'admin';
      const studentActQueryFilter = isAdminOnlyAct ? null : (actFilterMap[actFilter] || { usn: rawUsn });

      const dayAgoDate = new Date(nowMs - 24 * 60 * 60 * 1000);

      const [
        hasPwdDoc,
        loginTotalFiltered,
        loginEvents,
        recentFailedLogins24h,
        lockoutsCount,
        blockedAttemptsCount,
        resetAndPasswordEvents,
        successfulResetsCount,
        expiredResetsCount,
        stuActTotal,
        stuActItems,
        auditTotal,
        auditItems,
        recentSecurityEvents
      ] = await Promise.all([
        Student.exists({ usn: rawUsn, password: { $exists: true, $nin: [null, ''] } }),
        StudentActivity.countDocuments(loginFilter),
        StudentActivity.find(loginFilter)
          .sort({ createdAt: -1 })
          .skip((loginPage - 1) * loginLimit)
          .limit(loginLimit)
          .lean(),
        StudentActivity.countDocuments({ usn: rawUsn, eventType: 'login_failed', createdAt: { $gte: dayAgoDate } }),
        StudentActivity.countDocuments({ usn: rawUsn, eventType: 'login_lockout' }),
        StudentActivity.countDocuments({ usn: rawUsn, eventType: { $in: ['login_blocked_deleted', 'login_blocked_suspended'] } }),
        StudentActivity.find({
          usn: rawUsn,
          category: { $in: ['password', 'email'] }
        }).sort({ createdAt: -1 }).limit(80).lean(),
        StudentActivity.countDocuments({ usn: rawUsn, eventType: 'password_reset_success' }),
        StudentActivity.countDocuments({ usn: rawUsn, eventType: 'password_reset_expired' }),
        studentActQueryFilter ? StudentActivity.countDocuments(studentActQueryFilter) : Promise.resolve(0),
        studentActQueryFilter
          ? StudentActivity.find(studentActQueryFilter)
              .sort({ createdAt: -1 })
              .skip((actPage - 1) * actLimit)
              .limit(actLimit)
              .lean()
          : Promise.resolve([]),
        (actFilter === 'all' || isAdminOnlyAct) ? AdminAuditLog.countDocuments({ targetUsn: rawUsn }) : Promise.resolve(0),
        (actFilter === 'all' || isAdminOnlyAct)
          ? AdminAuditLog.find({ targetUsn: rawUsn })
              .sort({ createdAt: -1 })
              .skip(isAdminOnlyAct ? (actPage - 1) * actLimit : 0)
              .limit(isAdminOnlyAct ? actLimit : 25)
              .lean()
          : Promise.resolve([]),
        StudentActivity.find({
          usn: rawUsn,
          $or: [{ category: 'security' }, { eventType: { $in: ['login_lockout', 'password_reset_expired'] } }]
        }).sort({ createdAt: -1 }).limit(25).lean()
      ]);

      const mappedAudits = (auditItems || []).map(a => ({
        _id: a._id,
        usn: a.targetUsn || rawUsn,
        eventType: a.action,
        category: 'admin',
        status: a.status === 'failed' ? 'failed' : 'info',
        severity: 'info',
        summary: `${a.action.replace(/_/g, ' ')}${a.details && a.details.reason ? ` — ${a.details.reason}` : ''}`,
        source: a.actor || 'Administrator',
        device: { browser: 'Admin Panel', os: 'Server', deviceType: 'Admin' },
        createdAt: a.createdAt
      }));

      const mergedActivityEvents = isAdminOnlyAct
        ? mappedAudits
        : [...(stuActItems || []), ...(actFilter === 'all' && actPage === 1 ? mappedAudits : [])]
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

      const activityTotal = isAdminOnlyAct ? auditTotal : stuActTotal;

      // Count subjects across semesters safely (metadata only, no secrets)
      const semestersObj = student.semesters && typeof student.semesters === 'object' ? student.semesters : {};
      let totalSubjectsCount = 0;
      let populatedSemestersCount = 0;
      Object.keys(semestersObj).forEach(k => {
        const list = Array.isArray(semestersObj[k]) ? semestersObj[k] : [];
        if (list.length > 0) populatedSemestersCount += 1;
        totalSubjectsCount += list.length;
      });

      const knownDevices = Array.isArray(student.knownDevices) ? student.knownDevices : [];
      const createdAtMs = student.createdAt ? new Date(student.createdAt).getTime() : nowMs;
      const accountAgeDays = Math.max(0, Math.floor((nowMs - createdAtMs) / (24 * 60 * 60 * 1000)));
      const isDeleted = Boolean(student.isDeleted || student.accountStatus === 'deleted');
      const effectiveAccountStatus = isDeleted ? 'deleted' : (student.accountStatus || 'active');
      const restoreUntilMs = student.restoreUntil ? new Date(student.restoreUntil).getTime() : 0;
      const remainingRecoveryMs = isDeleted && restoreUntilMs > nowMs ? (restoreUntilMs - nowMs) : 0;
      const isRecoveryExpired = isDeleted && (!restoreUntilMs || nowMs >= restoreUntilMs);

      const securityAlerts = [];
      if (isDeleted) {
        securityAlerts.push({ level: 'critical', message: `Account soft-deleted (${student.deletionReason || 'Admin action'}). Login & API access blocked.` });
      } else if (effectiveAccountStatus === 'suspended') {
        securityAlerts.push({ level: 'critical', message: `Account suspended${student.suspensionReason ? `: ${student.suspensionReason}` : ''}. Login & API access blocked.` });
      }
      if (lockoutsCount > 0) {
        securityAlerts.push({ level: 'critical', message: `${lockoutsCount} login lockout event(s) recorded.` });
      }
      if (recentFailedLogins24h >= 3) {
        securityAlerts.push({ level: recentFailedLogins24h >= 5 ? 'critical' : 'warning', message: `${recentFailedLogins24h} failed login attempts in the last 24 hours.` });
      }
      if (blockedAttemptsCount > 0) {
        securityAlerts.push({ level: 'warning', message: `${blockedAttemptsCount} login attempt(s) blocked due to suspended/deleted status.` });
      }
      if (!student.emailVerified) {
        securityAlerts.push({ level: 'warning', message: 'Email address is currently unverified.' });
      }

      const suspiciousActivityDetected = Boolean(lockoutsCount > 0 || recentFailedLogins24h >= 5 || blockedAttemptsCount > 0);
      const securityLevel = securityAlerts.some(a => a.level === 'critical')
        ? 'critical'
        : (securityAlerts.length > 0 ? 'warning' : 'normal');

      const profilePayload = {
        trackingStartedAt: authResult.session.trackingStartedAt,
        overview: {
          usn: student.usn,
          name: student.name,
          email: student.email || '',
          recoveryEmail: student.recoveryEmail || '',
          emailVerified: Boolean(student.emailVerified),
          pendingEmail: student.pendingEmail || '',
          accountStatus: effectiveAccountStatus,
          isDeleted,
          deletedAt: student.deletedAt || null,
          deletedBy: student.deletedBy || '',
          deletionReason: student.deletionReason || '',
          restoreUntil: student.restoreUntil || null,
          preDeletionStatus: student.preDeletionStatus || '',
          restoredAt: student.restoredAt || null,
          restoredBy: student.restoredBy || '',
          remainingRecoveryMs,
          isRecoveryExpired,
          canPurge: isRecoveryExpired,
          suspensionReason: student.suspensionReason || '',
          suspendedAt: student.suspendedAt || null,
          suspendedBy: student.suspendedBy || '',
          suspensionHistory: Array.isArray(student.suspensionHistory) ? student.suspensionHistory : [],
          activityStatus,
          accountAgeDays,
          registrationDate: student.createdAt || null,
          firstLoginAt: student.firstLoginAt || null,
          lastLoginAt: student.lastLoginAt || null,
          lastLogoutAt: student.lastLogoutAt || null,
          lastActivityAt: student.lastActivityAt || null,
          lastProfileUpdateAt: student.lastProfileUpdateAt || student.updatedAt || null,
          activeSemesterId: student.activeSemesterId || String(student.currentSemester || 3),
          totalSubjectsCount,
          populatedSemestersCount,
          nptelCoursesCount: Array.isArray(student.nptelCourses) ? student.nptelCourses.length : 0,
          hasPasswordConfigured: Boolean(hasPwdDoc)
        },
        loginHistory: {
          totalLogins: Number(student.loginCount || 0),
          failedLogins: Number(student.failedLoginCount || 0),
          lastLoginAt: student.lastLoginAt || null,
          lastLogoutAt: student.lastLogoutAt || null,
          page: loginPage,
          limit: loginLimit,
          total: loginTotalFiltered,
          totalPages: Math.max(1, Math.ceil(loginTotalFiltered / loginLimit)),
          events: loginEvents
        },
        passwordHistory: {
          resetRequestsCount: Number(student.passwordResetRequestCount || 0),
          successfulResetsCount,
          passwordChangesCount: Number(student.passwordChangeCount || 0),
          failedResetsCount: Number(student.failedResetCount || 0),
          expiredResetsCount,
          lastPasswordResetAt: student.lastPasswordResetAt || null,
          events: resetAndPasswordEvents
        },
        activityTimeline: {
          page: actPage,
          limit: actLimit,
          total: activityTotal,
          totalPages: Math.max(1, Math.ceil(activityTotal / actLimit)),
          filter: actFilter,
          events: mergedActivityEvents,
          legacyHistory: Array.isArray(student.history) ? student.history.slice(0, 40) : []
        },
        security: {
          emailVerified: Boolean(student.emailVerified),
          failedLoginCount: Number(student.failedLoginCount || 0),
          recentFailedLogins24h,
          lockoutsCount,
          blockedAttemptsCount,
          failedResetCount: Number(student.failedResetCount || 0),
          lastFailedLoginAt: student.lastFailedLoginAt || null,
          repeatedFailureAlert: recentFailedLogins24h >= 3,
          suspiciousActivityDetected,
          securityLevel,
          securityAlerts,
          suspensionHistory: Array.isArray(student.suspensionHistory) ? student.suspensionHistory : [],
          recentSecurityEvents,
          multiDeviceCount: knownDevices.length,
          multiDeviceAlert: knownDevices.length > 4,
          accountStatus: effectiveAccountStatus,
          isDeleted,
          restoreUntil: student.restoreUntil || null,
          deletionReason: student.deletionReason || ''
        },
        devices: {
          knownDevices,
          sessionArchitectureNote: 'Session tokens are stateless signed credentials with server-side account status enforcement; device history reflects recorded user-agent telemetry.'
        }
      };

      await recordAdminAudit({
        action: studentExportMatch ? 'ADMIN_EXPORT_STUDENT_PROFILE' : 'ADMIN_VIEW_STUDENT_PROFILE',
        targetUsn: rawUsn,
        targetResource: 'student_profile',
        status: 'success',
        correlationId
      });

      if (studentExportMatch) {
        res.setHeader('Content-Disposition', `attachment; filename="scfc-student-${rawUsn.replace(/[^A-Z0-9_-]/gi, '')}.json"`);
        return res.status(200).json({
          success: true,
          exportedAt: new Date(nowMs).toISOString(),
          usn: rawUsn,
          profile: profilePayload
        });
      }

      return res.status(200).json({
        success: true,
        profile: profilePayload
      });
    }

    return res.status(404).json({
      success: false,
      message: `Unknown admin endpoint: ${method} /api/admin${subpath}`
    });
  } catch (error) {
    if (error && (error.statusCode === 413 || error.statusCode === 400)) {
      return handleSafeApiError(res, error);
    }
    if (error instanceof SyntaxError) {
      return res.status(400).json({ success: false, message: 'Invalid JSON request body.' });
    }
    console.error('Admin API handler error:', error);
    await recordSystemEvent({
      category: 'error',
      severity: 'error',
      eventType: 'admin_api_exception',
      endpoint: `/api/admin${subpath}`,
      method,
      statusCode: 500,
      message: error.message || 'Admin API internal error',
      correlationId
    });
    return res.status(500).json({
      success: false,
      message: 'Internal server error while processing admin request.'
    });
  }
}

module.exports = {
  handleAdminRequest,
  computeActivityStatus
};
