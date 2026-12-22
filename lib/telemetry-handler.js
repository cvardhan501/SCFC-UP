const connectDB = require('./mongodb');
const { verifySessionToken, parseJsonBody } = require('./auth-session');
const {
  createCorrelationId,
  hashIp,
  parseDeviceInfo,
  recordSystemEvent,
  recordStudentActivity,
  upsertStudentTrackingStats
} = require('./telemetry');

const clientErrorRateMap = new Map();

function isClientErrorRateLimited(ipHash) {
  if (!ipHash) return false;
  const now = Date.now();
  const rec = clientErrorRateMap.get(ipHash);
  if (!rec || now > rec.resetAt) {
    clientErrorRateMap.set(ipHash, { count: 1, resetAt: now + 60 * 1000 });
    return false;
  }
  if (rec.count >= 15) return true;
  rec.count += 1;
  return false;
}

async function handleTelemetryRequest(req, res) {
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method Not Allowed' });
  }

  const rawUrl = String(req.originalUrl || req.url || '').split('?')[0];
  const action = (req.query && req.query.action) ||
    (rawUrl.endsWith('/logout') ? 'logout' : (rawUrl.endsWith('/client-error') ? 'client-error' : ''));

  try {
    await connectDB();
    const body = parseJsonBody(req);

    if (action === 'logout') {
      const authHeader = req.headers['authorization'] || req.headers['x-session-token'] || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : String(authHeader).trim();
      const verifiedUsn = verifySessionToken(token);
      if (!verifiedUsn) {
        return res.status(401).json({ success: false, message: 'Invalid session.' });
      }
      const now = new Date();
      const device = parseDeviceInfo(req);
      await Promise.all([
        upsertStudentTrackingStats({
          usn: verifiedUsn,
          set: { lastLogoutAt: now, lastActivityAt: now },
          device,
          eventLabel: 'logout'
        }),
        recordStudentActivity({
          usn: verifiedUsn,
          eventType: 'logout',
          category: 'auth',
          status: 'info',
          summary: 'Student logged out of session',
          req
        })
      ]);
      return res.status(200).json({ success: true });
    }

    if (action === 'client-error') {
      const ipH = hashIp(req);
      if (isClientErrorRateLimited(ipH)) {
        return res.status(429).json({ success: false, message: 'Too many error reports.' });
      }
      const message = String(body.message || 'Unhandled frontend error').slice(0, 350);
      const source = String(body.source || '').slice(0, 120);
      const route = String(body.route || '/').slice(0, 100);
      const severity = body.severity === 'warn' ? 'warn' : 'error';

      await recordSystemEvent({
        category: 'frontend',
        severity,
        eventType: String(body.eventType || 'frontend_runtime_error').slice(0, 60),
        endpoint: route,
        method: 'CLIENT',
        message: source ? `${message} (${source})` : message,
        correlationId: createCorrelationId(),
        metadata: {
          lineno: Number(body.lineno) || null,
          colno: Number(body.colno) || null
        }
      });
      return res.status(202).json({ success: true });
    }

    return res.status(404).json({ success: false, message: 'Unsupported telemetry action.' });
  } catch (err) {
    if (err instanceof SyntaxError) {
      return res.status(400).json({ success: false, message: 'Invalid JSON request body.' });
    }
    return res.status(500).json({ success: false, message: 'Telemetry error.' });
  }
}

module.exports = { handleTelemetryRequest };
