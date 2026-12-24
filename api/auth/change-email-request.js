const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const PendingRegistration = require('../../models/PendingRegistration');
const crypto = require('crypto');
const { authorizeStudentAccess } = require('../../lib/auth-session');
const { sendChangeEmailVerification } = require('../../lib/email');
const { recordStudentActivity } = require('../../lib/telemetry');
const {
  extractClientIp,
  hashRateLimitId,
  consumeRateLimit,
  checkAndTriggerCooldown,
  logRateLimitViolation,
  sendRateLimitResponse
} = require('../../lib/rate-limit');
const {
  applyApiSecurityHeaders,
  sanitizeQueryInput,
  parseSafeJsonBody,
  normalizeUsn,
  isValidUsnFormat,
  normalizeEmail,
  isValidEmailFormat,
  handleSafeApiError
} = require('../../lib/request-security');

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

module.exports = async function handler(req, res) {
  applyApiSecurityHeaders(res);
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Session-Token');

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
    const cleanNewEmail = normalizeEmail(body.newEmail);

    if (!cleanUsn || !isValidUsnFormat(cleanUsn) || !isValidEmailFormat(cleanNewEmail)) {
      return res.status(400).json({ success: false, message: 'Valid USN and new email address are required.' });
    }

    const authResult = authorizeStudentAccess(req, cleanUsn);
    if (!authResult.authenticated) {
      return res.status(401).json({ success: false, message: authResult.message });
    }
    if (!authResult.authorized) {
      return res.status(403).json({ success: false, message: authResult.message });
    }

    await connectDB();

    const ipLimit = await consumeRateLimit({
      scope: 'change_email_req_ip',
      id: ipHash,
      limit: 8,
      windowMs: 15 * 60 * 1000,
      blockDurationMs: 15 * 60 * 1000
    });
    if (!ipLimit.allowed) {
      await logRateLimitViolation({
        endpoint: '/api/auth/change-email-request',
        method: 'POST',
        ipHash,
        scope: 'change_email_req_ip',
        usn: cleanUsn,
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        eventType: 'verification_email_flood'
      });
      return sendRateLimitResponse(res, {
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        limit: ipLimit.limit,
        remaining: 0,
        message: 'Too many requests. Please wait before trying again.'
      });
    }

    const cd = await checkAndTriggerCooldown({
      scope: 'change_email_cooldown',
      id: hashRateLimitId(cleanUsn),
      cooldownMs: 60 * 1000
    });
    if (cd.active) {
      return sendRateLimitResponse(res, {
        retryAfterSeconds: cd.retryAfterSeconds,
        message: `Please wait ${cd.retryAfterSeconds}s before requesting another email change link.`
      });
    }

    const existing = await Student.findOne({
      $or: [{ email: cleanNewEmail }, { recoveryEmail: cleanNewEmail }],
      usn: { $ne: cleanUsn }
    }).select('_id').lean();
    if (existing) {
      return res.status(400).json({ success: false, message: 'This email address is already registered to another account.' });
    }

    const pendingConflict = await PendingRegistration.findOne({
      email: cleanNewEmail,
      usedAt: null,
      tokenExpiresAt: { $gt: new Date() },
      usn: { $ne: cleanUsn }
    }).select('_id').lean();
    if (pendingConflict) {
      return res.status(409).json({ success: false, message: 'This email address is currently pending verification for another registration.' });
    }

    const student = await Student.findOne({ usn: cleanUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student account not found.' });
    }
    if (student.isDeleted || student.accountStatus === 'deleted' || student.accountStatus === 'suspended' || student.accountStatus === 'archived') {
      return res.status(403).json({ success: false, message: 'Account is currently restricted.' });
    }

    if (student.email === cleanNewEmail && student.emailVerified) {
      return res.status(400).json({ success: false, message: 'This email is already your active verified email address.' });
    }

    const changeToken = crypto.randomBytes(32).toString('hex');
    student.pendingEmail = cleanNewEmail;
    student.pendingEmailToken = hashToken(changeToken);
    student.pendingEmailExpires = new Date(Date.now() + 30 * 60 * 1000);

    student.history.unshift({
      timestamp: new Date().toLocaleString('en-IN'),
      text: `Requested email change to ${cleanNewEmail} (Verification link sent)`
    });

    await student.save();
    await recordStudentActivity({
      studentId: student._id,
      usn: cleanUsn,
      eventType: 'email_change_request',
      category: 'email',
      status: 'info',
      summary: 'Requested email address change verification',
      req
    });

    const emailResult = await sendChangeEmailVerification({
      toEmail: cleanNewEmail,
      name: student.name,
      usn: student.usn,
      token: changeToken
    });

    if (!emailResult || !emailResult.success) {
      return res.status(500).json({
        success: false,
        message: (emailResult && emailResult.error) || 'Failed to send verification email to your new address. Please try again.'
      });
    }

    return res.json({
      success: true,
      message: 'Verification link sent to your new email address. Please click the link in your inbox to confirm the change.'
    });
  } catch (error) {
    console.error('Change email request API error:', error && error.message);
    return handleSafeApiError(res, error, 'Server error while requesting email change.');
  }
};
