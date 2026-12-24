const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USN_RE = /^[A-Z0-9_-]{2,32}$/;
const TOKEN_HEX_RE = /^[a-f0-9]{64}$/i;

function applyApiSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

function estimatePayloadBytes(req) {
  const lenHeader = req && req.headers && req.headers['content-length'];
  if (lenHeader !== undefined) {
    const parsed = Number(lenHeader);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  if (!req || req.body === undefined || req.body === null) return 0;
  if (typeof req.body === 'string') return Buffer.byteLength(req.body, 'utf8');
  if (Buffer.isBuffer(req.body)) return req.body.length;
  try {
    return Buffer.byteLength(JSON.stringify(req.body), 'utf8');
  } catch (_) {
    return 0;
  }
}

/**
 * Recursively detect MongoDB query operators ($-prefixed keys) or dotted keys in user input
 * to block NoSQL injection via JSON payloads or query parameters.
 */
function hasUnsafeMongoKeys(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return false;
  if (typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (hasUnsafeMongoKeys(value[i], depth + 1)) return true;
    }
    return false;
  }
  const keys = Object.keys(value);
  for (const key of keys) {
    if (key.startsWith('$') || key.includes('.') || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return true;
    }
    if (hasUnsafeMongoKeys(value[key], depth + 1)) return true;
  }
  return false;
}

function sanitizeQueryInput(req) {
  if (!req || !req.query || typeof req.query !== 'object') return true;
  return !hasUnsafeMongoKeys(req.query);
}

/**
 * Safely parse JSON request body with explicit byte limit & NoSQL operator rejection.
 */
function parseSafeJsonBody(req, { maxBytes = 64 * 1024 } = {}) {
  const byteSize = estimatePayloadBytes(req);
  if (byteSize > maxBytes) {
    const err = new Error(`Request payload exceeds limit (${maxBytes} bytes).`);
    err.statusCode = 413;
    throw err;
  }

  let parsed = {};
  if (req && req.body !== undefined && req.body !== null && req.body !== '') {
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > maxBytes) {
        const err = new Error(`Request payload exceeds limit (${maxBytes} bytes).`);
        err.statusCode = 413;
        throw err;
      }
      const trimmed = req.body.trim();
      if (trimmed) {
        parsed = JSON.parse(trimmed);
      }
    } else if (typeof req.body === 'object' && !Array.isArray(req.body)) {
      parsed = req.body;
    } else {
      throw new SyntaxError('Request body must be a JSON object.');
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SyntaxError('Request body must be a JSON object.');
  }

  if (hasUnsafeMongoKeys(parsed)) {
    const err = new Error('Invalid characters or operators in request payload.');
    err.statusCode = 400;
    throw err;
  }

  return parsed;
}

function readCleanString(val, { maxLength = 256, trim = true, lowercase = false, uppercase = false } = {}) {
  if (typeof val !== 'string') return '';
  let s = val.replace(/[\u0000-\u001F\u007F]/g, '');
  if (trim) s = s.trim();
  if (s.length > maxLength) s = s.slice(0, maxLength);
  if (lowercase) s = s.toLowerCase();
  if (uppercase) s = s.toUpperCase();
  return s;
}

function normalizeEmail(raw) {
  return readCleanString(raw, { maxLength: 160, trim: true, lowercase: true });
}

function isValidEmailFormat(email) {
  return typeof email === 'string' && email.length >= 5 && email.length <= 160 && EMAIL_RE.test(email);
}

function normalizeUsn(raw) {
  return readCleanString(raw, { maxLength: 32, trim: true, uppercase: true });
}

function isValidUsnFormat(usn) {
  return typeof usn === 'string' && USN_RE.test(usn);
}

function validatePasswordInput(password, { minLength = 8, maxLength = 128 } = {}) {
  if (typeof password !== 'string') {
    return { ok: false, message: 'Password must be a text string.' };
  }
  if (password.length < minLength) {
    return { ok: false, message: `Password must be at least ${minLength} characters.` };
  }
  if (password.length > maxLength) {
    return { ok: false, message: `Password cannot exceed ${maxLength} characters.` };
  }
  return { ok: true };
}

function isValidHexToken(token) {
  return typeof token === 'string' && TOKEN_HEX_RE.test(token.trim());
}

function getBlockedAccountStatus(student) {
  if (!student) return null;
  if (student.isDeleted || student.accountStatus === 'deleted') {
    return {
      status: 403,
      deleted: true,
      code: 'ACCOUNT_DELETED',
      message: 'This student account has been deleted and is currently unavailable. Contact your administrator if recovery is needed.'
    };
  }
  if (student.accountStatus === 'suspended') {
    return {
      status: 403,
      suspended: true,
      code: 'ACCOUNT_SUSPENDED',
      message: `Your account has been suspended.${student.suspensionReason ? ' Reason: ' + student.suspensionReason : ''} Please contact the administrator.`
    };
  }
  if (student.accountStatus === 'archived') {
    return {
      status: 403,
      code: 'ACCOUNT_ARCHIVED',
      message: 'This account is no longer active. Please contact the administrator.'
    };
  }
  return null;
}

function handleSafeApiError(res, error, fallbackMessage = 'An unexpected server error occurred.') {
  if (error && error.statusCode === 413) {
    return res.status(413).json({ success: false, message: 'Request payload too large.' });
  }
  if (error && error.statusCode === 400) {
    return res.status(400).json({ success: false, message: error.message || 'Invalid request input.' });
  }
  if (error instanceof SyntaxError) {
    return res.status(400).json({ success: false, message: 'Invalid JSON request body.' });
  }
  return res.status(500).json({ success: false, message: fallbackMessage });
}

module.exports = {
  applyApiSecurityHeaders,
  estimatePayloadBytes,
  hasUnsafeMongoKeys,
  sanitizeQueryInput,
  parseSafeJsonBody,
  readCleanString,
  normalizeEmail,
  isValidEmailFormat,
  normalizeUsn,
  isValidUsnFormat,
  validatePasswordInput,
  isValidHexToken,
  getBlockedAccountStatus,
  handleSafeApiError
};
