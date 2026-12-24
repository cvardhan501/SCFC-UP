const crypto = require('crypto');
const Student = require('../models/Student');
const StudentActivity = require('../models/StudentActivity');
const SystemEvent = require('../models/SystemEvent');
const AdminAuditLog = require('../models/AdminAuditLog');

const SENSITIVE_KEY_RE = /^(password|confirmPassword|currentPin|newPin|confirmPin|pin|pinHash|token|resetPasswordToken|emailVerificationToken|pendingEmailToken|refresh_token|access_token|secret|clientSecret|authorization|cookie|set-cookie|uri|mongodb_uri|sessionToken)$/i;
const HEARTBEAT_MIN_INTERVAL_MS = 3 * 60 * 1000;
const recentHeartbeatMap = new Map();

function createCorrelationId() {
  return `scfc-${crypto.randomBytes(6).toString('hex')}`;
}

function redactSensitiveText(input) {
  if (input === null || input === undefined) return '';
  let text = String(input);
  text = text
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'`]+/gi, '[REDACTED_DB_URI]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:token|code|secret|key|password|pin)=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(ya29\.[A-Za-z0-9_-]+|1\/\/[A-Za-z0-9_-]+|re_[A-Za-z0-9_-]+)/g, '[REDACTED_TOKEN]');
  if (text.length > 550) {
    text = `${text.slice(0, 547)}...`;
  }
  return text;
}

function sanitizeMetadata(value, depth = 0) {
  if (depth > 3 || value === null || value === undefined) return value === undefined ? undefined : value;
  if (typeof value === 'string') return redactSensitiveText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.slice(0, 12).map(item => sanitizeMetadata(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    const keys = Object.keys(value).slice(0, 20);
    for (const k of keys) {
      if (SENSITIVE_KEY_RE.test(k) || /password|secret|token|cookie|pin|auth/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeMetadata(value[k], depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function maskEmail(email) {
  if (!email || typeof email !== 'string') return '';
  const parts = email.trim().split('@');
  if (parts.length !== 2) return '[invalid-email]';
  const local = parts[0];
  const domain = parts[1];
  const visible = local.length <= 2 ? local[0] || '*' : `${local.slice(0, 2)}***`;
  return `${visible}@${domain}`;
}

function parseDeviceInfo(req) {
  const ua = String((req && req.headers && req.headers['user-agent']) || '').trim();
  if (!ua) {
    return { browser: 'Unknown', os: 'Unknown', deviceType: 'Unknown', deviceKey: 'Unknown|Unknown|Unknown' };
  }

  let browser = 'Unknown';
  if (/Edg\//i.test(ua)) browser = 'Microsoft Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';
  else if (/node|axios|curl|postman/i.test(ua)) browser = 'API Client';

  let os = 'Unknown';
  if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let deviceType = 'Desktop';
  if (/iPad|Tablet/i.test(ua)) deviceType = 'Tablet';
  else if (/Mobile|iPhone|Android/i.test(ua)) deviceType = 'Mobile';
  else if (browser === 'API Client') deviceType = 'API Client';

  return {
    browser,
    os,
    deviceType,
    deviceKey: `${browser}|${os}|${deviceType}`
  };
}

function hashIp(req) {
  if (!req) return '';
  const headers = req.headers || {};
  const onVercel = process.env.VERCEL === '1';
  const trustedProxy = onVercel || String(process.env.TRUST_PROXY || '').toLowerCase() === 'true' || process.env.TRUST_PROXY === '1';
  let raw = '';
  if (onVercel) {
    raw = String(headers['x-vercel-forwarded-for'] || '').split(',')[0].trim() || String(headers['x-real-ip'] || '').trim();
    if (!raw && headers['x-forwarded-for']) {
      const parts = String(headers['x-forwarded-for']).split(',').map(s => s.trim()).filter(Boolean);
      raw = parts.length ? parts[parts.length - 1] : '';
    }
  } else if (trustedProxy) {
    if (headers['x-forwarded-for']) {
      const parts = String(headers['x-forwarded-for']).split(',').map(s => s.trim()).filter(Boolean);
      raw = parts.length ? parts[parts.length - 1] : '';
    }
    if (!raw && req.ip) raw = String(req.ip).trim();
  }
  if (!raw) {
    raw = String((req.socket && req.socket.remoteAddress) || req.ip || '').trim();
  }
  if (!raw) return '';
  const salt = process.env.SESSION_SECRET || process.env.JWT_SECRET || 'scfc-ip-hash';
  return crypto.createHmac('sha256', salt).update(raw).digest('hex').slice(0, 12);
}

async function upsertStudentTrackingStats({ usn, studentId = null, inc = {}, set = {}, device = null, eventLabel = '' }) {
  if (!usn) return;
  const cleanUsn = String(usn).trim().toUpperCase();
  try {
    const updateDoc = {};
    if (Object.keys(inc).length > 0) updateDoc.$inc = inc;
    if (Object.keys(set).length > 0) updateDoc.$set = set;

    if (Object.keys(updateDoc).length > 0) {
      await Student.updateOne({ usn: cleanUsn }, updateDoc);
    }

    if (device && device.deviceKey && device.deviceKey !== 'Unknown|Unknown|Unknown') {
      const now = new Date();
      const studentDoc = await Student.findOne({ usn: cleanUsn }).select('knownDevices firstLoginAt');
      if (studentDoc) {
        const updateSet = {};
        if (set.lastLoginAt && !studentDoc.firstLoginAt) {
          updateSet.firstLoginAt = set.lastLoginAt;
        }
        const existingDevices = Array.isArray(studentDoc.knownDevices) ? studentDoc.knownDevices.map(d => ({
          deviceKey: d.deviceKey,
          browser: d.browser,
          os: d.os,
          deviceType: d.deviceType,
          firstSeenAt: d.firstSeenAt || now,
          lastSeenAt: d.lastSeenAt || now,
          lastLoginAt: d.lastLoginAt || null,
          lastEvent: d.lastEvent || ''
        })) : [];

        const idx = existingDevices.findIndex(d => d.deviceKey === device.deviceKey);
        if (idx >= 0) {
          existingDevices[idx].lastSeenAt = now;
          if (eventLabel === 'login_success') existingDevices[idx].lastLoginAt = set.lastLoginAt || now;
          existingDevices[idx].lastEvent = eventLabel || existingDevices[idx].lastEvent;
        } else {
          existingDevices.unshift({
            deviceKey: device.deviceKey,
            browser: device.browser,
            os: device.os,
            deviceType: device.deviceType,
            firstSeenAt: now,
            lastSeenAt: now,
            lastLoginAt: eventLabel === 'login_success' ? (set.lastLoginAt || now) : null,
            lastEvent: eventLabel || 'active'
          });
        }
        existingDevices.sort((a, b) => new Date(b.lastSeenAt) - new Date(a.lastSeenAt));
        updateSet.knownDevices = existingDevices.slice(0, 10);
        await Student.updateOne({ usn: cleanUsn }, { $set: updateSet });
      }
    } else if (set.lastLoginAt) {
      await Student.updateOne(
        { usn: cleanUsn, firstLoginAt: null },
        { $set: { firstLoginAt: set.lastLoginAt } }
      );
    }
  } catch (err) {
    console.warn('[Telemetry] Student stats update skipped:', err.message);
  }
}

async function touchStudentActivity(usn, req) {
  if (!usn) return;
  const cleanUsn = String(usn).trim().toUpperCase();
  const nowMs = Date.now();
  const lastMem = recentHeartbeatMap.get(cleanUsn) || 0;
  if (nowMs - lastMem < HEARTBEAT_MIN_INTERVAL_MS) return;
  recentHeartbeatMap.set(cleanUsn, nowMs);
  if (recentHeartbeatMap.size > 500) {
    const firstKey = recentHeartbeatMap.keys().next().value;
    if (firstKey) recentHeartbeatMap.delete(firstKey);
  }
  try {
    const threshold = new Date(nowMs - HEARTBEAT_MIN_INTERVAL_MS);
    const now = new Date(nowMs);
    await Student.updateOne(
      {
        usn: cleanUsn,
        $or: [{ lastActivityAt: null }, { lastActivityAt: { $lt: threshold } }]
      },
      { $set: { lastActivityAt: now } }
    );
  } catch (err) {
    // Non-blocking heartbeat
  }
}

async function recordStudentActivity({
  studentId = null,
  usn,
  eventType,
  category = 'auth',
  status = 'info',
  severity = 'info',
  summary,
  req = null,
  metadata = {},
  correlationId = ''
}) {
  if (!usn || !eventType || !summary) return;
  try {
    const device = req ? parseDeviceInfo(req) : { browser: 'System', os: 'Server', deviceType: 'Server', deviceKey: 'System|Server|Server' };
    await StudentActivity.create({
      studentId: studentId || null,
      usn: String(usn).trim().toUpperCase(),
      eventType,
      category,
      status,
      severity,
      summary: redactSensitiveText(summary),
      device,
      ipHash: req ? hashIp(req) : '',
      correlationId: correlationId || createCorrelationId(),
      metadata: sanitizeMetadata(metadata)
    });
  } catch (err) {
    console.warn('[Telemetry] StudentActivity write failed:', err.message);
  }
}

async function recordSystemEvent({
  category = 'system',
  severity = 'info',
  eventType,
  endpoint = '',
  method = '',
  statusCode = null,
  latencyMs = null,
  provider = '',
  deliveryState = 'not_applicable',
  usn = '',
  message,
  errorCode = '',
  metadata = {},
  correlationId = ''
}) {
  if (!eventType || !message) return;
  try {
    await SystemEvent.create({
      category,
      severity,
      eventType,
      endpoint: redactSensitiveText(endpoint),
      method: String(method || '').toUpperCase().slice(0, 12),
      statusCode: typeof statusCode === 'number' ? statusCode : null,
      latencyMs: typeof latencyMs === 'number' && Number.isFinite(latencyMs) ? Math.round(latencyMs) : null,
      provider: String(provider || '').slice(0, 32),
      deliveryState,
      usn: usn ? String(usn).trim().toUpperCase() : '',
      message: redactSensitiveText(message),
      errorCode: String(errorCode || '').slice(0, 64),
      correlationId: correlationId || createCorrelationId(),
      metadata: sanitizeMetadata(metadata)
    });
  } catch (err) {
    console.warn('[Telemetry] SystemEvent write failed:', err.message);
  }
}

async function recordAdminAudit({
  adminId = 'admin',
  action,
  targetUsn = '',
  targetResource = '',
  status = 'success',
  details = {},
  correlationId = ''
}) {
  if (!action) return;
  try {
    await AdminAuditLog.create({
      adminId,
      action,
      targetUsn: targetUsn ? String(targetUsn).trim().toUpperCase() : '',
      targetResource,
      status,
      details: sanitizeMetadata(details),
      correlationId: correlationId || createCorrelationId()
    });
  } catch (err) {
    console.warn('[Telemetry] AdminAuditLog write failed:', err.message);
  }
}

function normalizeEndpointPattern(rawUrl) {
  const pathOnly = String(rawUrl || '').split('?')[0];
  if (!pathOnly) return '/';
  if (/^\/api\/student\/[^/]+/i.test(pathOnly)) return '/api/student/:usn';
  if (/^\/api\/admin\/students\/[^/]+\/export/i.test(pathOnly)) return '/api/admin/students/:usn/export';
  if (/^\/api\/admin\/students\/[^/]+/i.test(pathOnly)) return '/api/admin/students/:usn';
  if (/^\/api\/open-electives\/[^/]+/i.test(pathOnly)) return '/api/open-electives/:action';
  return pathOnly.slice(0, 120);
}

async function recordApiMetric({ endpoint, method, statusCode, latencyMs, usn = '', correlationId = '', errorMessage = '' }) {
  const statusNum = Number(statusCode) || 200;
  let severity = 'info';
  if (statusNum >= 500) severity = 'error';
  else if (statusNum >= 400) severity = 'warn';

  return recordSystemEvent({
    category: 'api',
    severity,
    eventType: statusNum >= 400 ? 'api_error' : 'api_request',
    endpoint: normalizeEndpointPattern(endpoint),
    method,
    statusCode: statusNum,
    latencyMs,
    usn,
    message: errorMessage
      ? `${method} ${normalizeEndpointPattern(endpoint)} -> ${statusNum} (${errorMessage})`
      : `${method} ${normalizeEndpointPattern(endpoint)} -> ${statusNum}`,
    correlationId
  });
}

module.exports = {
  createCorrelationId,
  redactSensitiveText,
  sanitizeMetadata,
  maskEmail,
  parseDeviceInfo,
  hashIp,
  normalizeEndpointPattern,
  recordApiMetric,
  upsertStudentTrackingStats,
  touchStudentActivity,
  recordStudentActivity,
  recordSystemEvent,
  recordAdminAudit
};
