const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const bcrypt = require('bcryptjs');
const {
  parseDeviceInfo,
  upsertStudentTrackingStats,
  recordStudentActivity,
  recordSystemEvent
} = require('../../lib/telemetry');
const {
  extractClientIp,
  hashRateLimitId,
  consumeRateLimit,
  logRateLimitViolation,
  sendRateLimitResponse
} = require('../../lib/rate-limit');
const {
  applyApiSecurityHeaders,
  sanitizeQueryInput,
  parseSafeJsonBody,
  normalizeUsn,
  isValidUsnFormat,
  validatePasswordInput,
  handleSafeApiError
} = require('../../lib/request-security');

module.exports = async function handler(req, res) {
  applyApiSecurityHeaders(res);
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method Not Allowed' });
  }

  const clientIp = extractClientIp(req);
  const ipHash = hashRateLimitId(clientIp);

  try {
    if (!sanitizeQueryInput(req)) {
      return res.status(400).json({ success: false, message: 'Invalid query parameters.' });
    }

    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const cleanUsn = normalizeUsn(body.usn);
    const password = body.password;
    const confirmPassword = body.confirmPassword;

    await connectDB();

    const ipLimit = await consumeRateLimit({
      scope: 'setup_pw_ip',
      id: ipHash,
      limit: 10,
      windowMs: 15 * 60 * 1000,
      blockDurationMs: 15 * 60 * 1000
    });
    if (!ipLimit.allowed) {
      await logRateLimitViolation({
        endpoint: '/api/auth/setup-password',
        method: 'POST',
        ipHash,
        scope: 'setup_pw_ip',
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        eventType: 'setup_password_rate_limit'
      });
      return sendRateLimitResponse(res, {
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        limit: ipLimit.limit,
        remaining: 0,
        message: 'Too many requests. Please wait before trying again.'
      });
    }

    if (!cleanUsn || !isValidUsnFormat(cleanUsn) || typeof password !== 'string' || typeof confirmPassword !== 'string') {
      return res.status(400).json({ success: false, message: 'All fields are required.' });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Password and Confirm Password must match.' });
    }

    const pwCheck = validatePasswordInput(password, { minLength: 8, maxLength: 128 });
    if (!pwCheck.ok) {
      return res.status(400).json({ success: false, message: pwCheck.message });
    }

    const student = await Student.findOne({ usn: cleanUsn }).select('+password');
    if (!student || student.password) {
      return res.status(400).json({ success: false, message: 'Invalid request.' });
    }
    if (student.isDeleted || student.accountStatus === 'deleted' || student.accountStatus === 'suspended' || student.accountStatus === 'archived') {
      return res.status(403).json({ success: false, message: 'Account is currently restricted.' });
    }

    const hashed = await bcrypt.hash(password, 10);
    await Student.updateOne({ usn: cleanUsn }, { $set: { password: hashed } });
    const now = new Date();
    await Promise.all([
      upsertStudentTrackingStats({
        usn: cleanUsn,
        inc: { passwordChangeCount: 1 },
        set: { lastPasswordResetAt: now, lastActivityAt: now },
        device: parseDeviceInfo(req),
        eventLabel: 'password_setup'
      }),
      recordStudentActivity({
        studentId: student._id,
        usn: cleanUsn,
        eventType: 'password_setup',
        category: 'password',
        status: 'success',
        summary: 'Account password initialized via setup migration',
        req
      }),
      recordSystemEvent({
        category: 'auth',
        severity: 'info',
        eventType: 'password_setup',
        endpoint: '/api/auth/setup-password',
        method: 'POST',
        statusCode: 200,
        usn: cleanUsn,
        message: `Password setup completed for ${cleanUsn}`
      })
    ]);

    return res.json({ success: true, message: 'Password created successfully.' });
  } catch (error) {
    console.error('Setup password error:', error && error.message);
    return handleSafeApiError(res, error, 'Server error during password setup.');
  }
};
