const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const PendingRegistration = require('../../models/PendingRegistration');
const crypto = require('crypto');
const { authorizeStudentAccess } = require('../../lib/auth-session');
const { sendVerificationEmail } = require('../../lib/email');
const { recordStudentActivity, upsertStudentTrackingStats, parseDeviceInfo } = require('../../lib/telemetry');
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
    const cleanEmail = normalizeEmail(body.email);

    if (!cleanUsn || !isValidUsnFormat(cleanUsn) || !isValidEmailFormat(cleanEmail)) {
      return res.status(400).json({ success: false, message: 'Valid USN and email address are required.' });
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
      scope: 'recovery_email_ip',
      id: ipHash,
      limit: 8,
      windowMs: 15 * 60 * 1000,
      blockDurationMs: 15 * 60 * 1000
    });
    if (!ipLimit.allowed) {
      await logRateLimitViolation({
        endpoint: '/api/auth/add-recovery-email',
        method: 'POST',
        ipHash,
        scope: 'recovery_email_ip',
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
      scope: 'recovery_email_cooldown',
      id: hashRateLimitId(cleanUsn),
      cooldownMs: 60 * 1000
    });
    if (cd.active) {
      return sendRateLimitResponse(res, {
        retryAfterSeconds: cd.retryAfterSeconds,
        message: `Please wait ${cd.retryAfterSeconds}s before requesting another verification link.`
      });
    }

    const existing = await Student.findOne({
      $or: [{ email: cleanEmail }, { recoveryEmail: cleanEmail }],
      usn: { $ne: cleanUsn }
    }).select('_id').lean();
    if (existing) {
      return res.status(400).json({ success: false, message: 'This email address is already linked to another student account.' });
    }

    const pendingConflict = await PendingRegistration.findOne({
      email: cleanEmail,
      usedAt: null,
      tokenExpiresAt: { $gt: new Date() },
      usn: { $ne: cleanUsn }
    }).select('_id').lean();
    if (pendingConflict) {
      return res.status(409).json({ success: false, message: 'This email address is pending verification for another registration.' });
    }

    const student = await Student.findOne({ usn: cleanUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student account not found.' });
    }
    if (student.isDeleted || student.accountStatus === 'deleted' || student.accountStatus === 'suspended' || student.accountStatus === 'archived') {
      return res.status(403).json({ success: false, message: 'Account is currently restricted.' });
    }

    const verifyToken = crypto.randomBytes(32).toString('hex');
    const verifyTokenHash = hashToken(verifyToken);
    student.email = cleanEmail;
    if (!student.recoveryEmail) {
      student.recoveryEmail = cleanEmail;
    }
    student.emailVerified = false;
    student.emailVerificationToken = verifyTokenHash;
    student.emailVerificationExpires = new Date(Date.now() + 30 * 60 * 1000);

    student.history.unshift({
      timestamp: new Date().toLocaleString('en-IN'),
      text: `Added recovery email: ${cleanEmail} (Verification pending)`
    });

    await student.save();

    await Promise.all([
      upsertStudentTrackingStats({ usn: cleanUsn, set: { lastProfileUpdateAt: new Date() }, device: parseDeviceInfo(req), eventLabel: 'email_added' }),
      recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'email_added', category: 'email', status: 'info', summary: 'Added recovery email (verification pending)', req })
    ]);

    const emailResult = await sendVerificationEmail({
      toEmail: cleanEmail,
      name: student.name,
      usn: student.usn,
      token: verifyToken
    });

    if (!emailResult || !emailResult.success) {
      return res.json({
        success: true,
        message: 'Recovery email updated, but we could not send a verification email right now. Please try verifying later.'
      });
    }

    return res.json({
      success: true,
      message: 'Recovery email saved successfully! A verification link has been sent to your email.'
    });
  } catch (error) {
    console.error('Add recovery email API error:', error && error.message);
    return handleSafeApiError(res, error, 'Server error while updating recovery email.');
  }
};
