const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const PendingRegistration = require('../../models/PendingRegistration');
const { authorizeStudentAccess, sanitizeStudent } = require('../../lib/auth-session');
const { recordStudentActivity, upsertStudentTrackingStats, parseDeviceInfo } = require('../../lib/telemetry');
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
  normalizeEmail,
  isValidEmailFormat,
  handleSafeApiError
} = require('../../lib/request-security');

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
    const cleanConfirm = typeof body.confirmNewEmail === 'string' ? normalizeEmail(body.confirmNewEmail) : null;

    if (!cleanUsn || !isValidUsnFormat(cleanUsn) || !isValidEmailFormat(cleanNewEmail)) {
      return res.status(400).json({ success: false, message: 'Valid USN and new email address are required.' });
    }

    if (cleanConfirm !== null && cleanNewEmail !== cleanConfirm) {
      return res.status(400).json({ success: false, message: 'New email and confirm email do not match.' });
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
      scope: 'change_email_ip',
      id: ipHash,
      limit: 10,
      windowMs: 15 * 60 * 1000,
      blockDurationMs: 15 * 60 * 1000
    });
    if (!ipLimit.allowed) {
      await logRateLimitViolation({
        endpoint: '/api/auth/change-email',
        method: 'POST',
        ipHash,
        scope: 'change_email_ip',
        usn: cleanUsn,
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        eventType: 'change_email_rate_limit'
      });
      return sendRateLimitResponse(res, {
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        limit: ipLimit.limit,
        remaining: 0,
        message: 'Too many requests. Please wait before trying again.'
      });
    }

    const student = await Student.findOne({ usn: cleanUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student account not found.' });
    }
    if (student.isDeleted || student.accountStatus === 'deleted' || student.accountStatus === 'suspended' || student.accountStatus === 'archived') {
      return res.status(403).json({ success: false, message: 'Account is currently restricted.' });
    }

    if (student.email && student.email.toLowerCase() === cleanNewEmail) {
      return res.status(400).json({ success: false, message: 'The new email address must be different from your current email.' });
    }

    if (typeof Student.ensureEmailUniqueIndex === 'function') {
      await Student.ensureEmailUniqueIndex();
    }

    const existingOther = await Student.findOne({
      $or: [{ email: cleanNewEmail }, { recoveryEmail: cleanNewEmail }],
      usn: { $ne: cleanUsn }
    }).select('_id').lean();
    if (existingOther) {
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

    student.email = cleanNewEmail;
    if (!student.recoveryEmail) {
      student.recoveryEmail = cleanNewEmail;
    }
    student.emailVerified = true;
    student.pendingEmail = undefined;
    student.pendingEmailToken = undefined;
    student.pendingEmailExpires = undefined;

    student.history.unshift({
      timestamp: new Date().toLocaleString('en-IN'),
      text: `Updated account email to: ${cleanNewEmail}`
    });

    await student.save();
    await Promise.all([
      upsertStudentTrackingStats({ usn: cleanUsn, set: { lastProfileUpdateAt: new Date() }, device: parseDeviceInfo(req), eventLabel: 'email_changed' }),
      recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'email_changed', category: 'email', status: 'success', summary: 'Updated registered email address', req })
    ]);

    return res.json({
      success: true,
      message: 'Account email updated successfully!',
      student: sanitizeStudent(student)
    });
  } catch (error) {
    if (error && error.code === 11000) {
      return res.status(409).json({ success: false, message: 'This email address is already registered to another account.' });
    }
    console.error('Change email API error:', error && error.message);
    return handleSafeApiError(res, error, 'Server error while updating email.');
  }
};
