const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const AdminConfig = require('../models/AdminConfig');

const ADMIN_COOKIE_NAME = 'scfc_admin_session';
const ADMIN_SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const ADMIN_LOCKOUT_MAX_ATTEMPTS = 5;
const ADMIN_LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

// Defense-in-depth in-memory per-IP rate limit in addition to persisted AdminConfig lockout
const ipAttemptMap = new Map();

function getEnvAdminSigningSecret() {
  return process.env.ADMIN_SESSION_SECRET || process.env.SESSION_SECRET || process.env.JWT_SECRET || '';
}

function getAdminSigningSecret() {
  const secret = getEnvAdminSigningSecret();
  if (!secret) {
    if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') {
      throw new Error('ADMIN_SESSION_SECRET (or SESSION_SECRET) must be configured in production.');
    }
    return 'dev-only-admin-secret-do-not-use-in-prod';
  }
  return secret;
}

async function ensureAdminSigningSecret(existingConfig = null) {
  const envSecret = getEnvAdminSigningSecret();
  if (envSecret) return envSecret;

  if (existingConfig && typeof existingConfig.sessionSecret === 'string' && existingConfig.sessionSecret.length >= 32) {
    return existingConfig.sessionSecret;
  }

  let doc = await AdminConfig.findOne({ configKey: 'primary' }).select('+sessionSecret');
  if (doc && typeof doc.sessionSecret === 'string' && doc.sessionSecret.length >= 32) {
    return doc.sessionSecret;
  }

  if (doc) {
    const generated = crypto.randomBytes(48).toString('hex');
    await AdminConfig.updateOne(
      {
        configKey: 'primary',
        $or: [
          { sessionSecret: { $exists: false } },
          { sessionSecret: null },
          { sessionSecret: '' }
        ]
      },
      { $set: { sessionSecret: generated } }
    );
    doc = await AdminConfig.findOne({ configKey: 'primary' }).select('+sessionSecret');
    if (doc && typeof doc.sessionSecret === 'string' && doc.sessionSecret.length >= 32) {
      return doc.sessionSecret;
    }
    return generated;
  }

  return getAdminSigningSecret();
}

function validatePinFormat(pin) {
  return typeof pin === 'string' && /^\d{4}$/.test(pin);
}

function checkIpRateLimit(ipHash) {
  if (!ipHash) return { limited: false };
  const now = Date.now();
  const entry = ipAttemptMap.get(ipHash);
  if (!entry || now > entry.resetAt) {
    ipAttemptMap.set(ipHash, { count: 1, resetAt: now + ADMIN_LOCKOUT_DURATION_MS });
    return { limited: false };
  }
  if (entry.count >= 12) {
    return {
      limited: true,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
    };
  }
  entry.count += 1;
  return { limited: false };
}

function resetIpRateLimit(ipHash) {
  if (ipHash) ipAttemptMap.delete(ipHash);
}

function parseCookies(req) {
  const header = (req && req.headers && req.headers.cookie) || '';
  const result = {};
  if (!header || typeof header !== 'string') return result;
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx <= 0) return;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      result[key] = decodeURIComponent(val);
    } catch (_) {
      result[key] = val;
    }
  });
  return result;
}

function isSecureRequest(req) {
  const proto = String((req && req.headers && req.headers['x-forwarded-proto']) || '').toLowerCase();
  return proto === 'https' || Boolean(req && req.secure) || process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
}

function buildCookieHeader(token, req, maxAgeSeconds) {
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Strict',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`
  ];
  if (isSecureRequest(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function clearAdminCookieHeader(req) {
  return buildCookieHeader('', req, 0);
}

function signAdminSession({ adminId = 'admin', sessionVersion = 1, ttlMs = ADMIN_SESSION_TTL_MS, signingSecret = '' } = {}) {
  const now = Date.now();
  const jti = crypto.randomBytes(16).toString('hex');
  const csrf = crypto.randomBytes(24).toString('hex');
  const payload = {
    sub: adminId,
    jti,
    ver: sessionVersion,
    iat: now,
    exp: now + ttlMs,
    csrf
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const secret = signingSecret || getAdminSigningSecret();
  const sig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');
  return {
    token: `${encoded}.${sig}`,
    payload
  };
}

function safeEqualStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyAdminTokenSignature(token, signingSecret = '') {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  try {
    const secret = signingSecret || getAdminSigningSecret();
    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(encoded)
      .digest('base64url');
    if (!safeEqualStrings(sig, expectedSig)) return null;
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || payload.sub !== 'admin' || !payload.jti || !payload.csrf || !payload.exp) {
      return null;
    }
    if (Date.now() > Number(payload.exp)) {
      return null;
    }
    return payload;
  } catch (_) {
    return null;
  }
}

async function getPrimaryAdminConfig({ includePinHash = false } = {}) {
  const query = AdminConfig.findOne({ configKey: 'primary' });
  if (includePinHash) {
    query.select('+pinHash');
  }
  return await query;
}

async function authenticateAdminRequest(req, { requireCsrf = false } = {}) {
  const cookies = parseCookies(req);
  const rawToken = cookies[ADMIN_COOKIE_NAME];
  if (!rawToken) {
    return { authenticated: false, status: 401, message: 'Admin authentication required.' };
  }

  const config = await getPrimaryAdminConfig({ includePinHash: false });
  if (!config) {
    return { authenticated: false, status: 401, message: 'Admin access is not initialized.' };
  }

  const signingSecret = await ensureAdminSigningSecret();
  const payload = verifyAdminTokenSignature(rawToken, signingSecret);
  if (!payload) {
    return { authenticated: false, status: 401, message: 'Admin session is invalid or has expired.' };
  }

  if (Number(payload.ver) !== Number(config.sessionVersion || 1)) {
    return { authenticated: false, status: 401, message: 'Admin session has been invalidated. Please unlock again.' };
  }

  const revoked = Array.isArray(config.revokedSessions)
    ? config.revokedSessions.some(item => item.jti === payload.jti)
    : false;
  if (revoked) {
    return { authenticated: false, status: 401, message: 'Admin session has been logged out.' };
  }

  const method = String((req && req.method) || 'GET').toUpperCase();
  const isStateChanging = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (requireCsrf || isStateChanging) {
    const csrfHeader = String((req && req.headers && req.headers['x-admin-csrf']) || '');
    if (!csrfHeader || !safeEqualStrings(csrfHeader, payload.csrf)) {
      return { authenticated: false, authorized: false, status: 403, message: 'Invalid or missing CSRF verification token.' };
    }
  }

  return {
    authenticated: true,
    authorized: true,
    status: 200,
    session: {
      adminId: payload.sub,
      adminName: config.adminName || 'Administrator',
      jti: payload.jti,
      ver: payload.ver,
      issuedAt: payload.iat,
      expiresAt: payload.exp,
      csrfToken: payload.csrf,
      trackingStartedAt: config.trackingStartedAt || config.pinSetAt || config.createdAt
    },
    config
  };
}

async function hashAdminPin(pin) {
  if (!validatePinFormat(pin)) {
    throw new Error('Admin PIN must be exactly 4 numeric digits.');
  }
  const salt = await bcrypt.genSalt(12);
  return await bcrypt.hash(pin, salt);
}

async function verifyAdminPin(pin, hash) {
  if (!validatePinFormat(pin) || !hash) return false;
  return await bcrypt.compare(pin, hash);
}

async function revokeSessionJti(jti, expiresAtMs) {
  if (!jti) return;
  const now = new Date();
  const expDate = expiresAtMs ? new Date(expiresAtMs) : new Date(Date.now() + ADMIN_SESSION_TTL_MS);
  await AdminConfig.updateOne(
    { configKey: 'primary' },
    {
      $pull: { revokedSessions: { expiresAt: { $lte: now } } }
    }
  );
  await AdminConfig.updateOne(
    { configKey: 'primary' },
    {
      $push: {
        revokedSessions: {
          $each: [{ jti, expiresAt: expDate }],
          $slice: -50
        }
      }
    }
  );
}

module.exports = {
  ADMIN_COOKIE_NAME,
  ADMIN_SESSION_TTL_MS,
  ADMIN_LOCKOUT_MAX_ATTEMPTS,
  ADMIN_LOCKOUT_DURATION_MS,
  validatePinFormat,
  checkIpRateLimit,
  resetIpRateLimit,
  buildCookieHeader,
  clearAdminCookieHeader,
  ensureAdminSigningSecret,
  signAdminSession,
  verifyAdminTokenSignature,
  getPrimaryAdminConfig,
  authenticateAdminRequest,
  hashAdminPin,
  verifyAdminPin,
  revokeSessionJti,
  isSecureRequest
};
