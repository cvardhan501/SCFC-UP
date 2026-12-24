const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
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
  clearProgressiveLoginFailures,
  logRateLimitViolation,
  sendRateLimitResponse
} = require('../../lib/rate-limit');
const {
  applyApiSecurityHeaders,
  sanitizeQueryInput,
  parseSafeJsonBody,
  validatePasswordInput,
  isValidHexToken,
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
    const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
    const password = body.password;
    const confirmPassword = body.confirmPassword;

    await connectDB();

    const ipLimit = await consumeRateLimit({
      scope: 'reset_ip',
      id: ipHash,
      limit: 10,
      windowMs: 15 * 60 * 1000,
      blockDurationMs: 15 * 60 * 1000,
      syncEvery: 1,
      failClosed: true,
      endpoint: '/api/auth/reset-password'
    });
    if (!ipLimit.allowed) {
      if (!ipLimit.storageUnavailable) {
        await logRateLimitViolation({
          endpoint: '/api/auth/reset-password',
          method: 'POST',
          ipHash,
          scope: 'reset_ip',
          retryAfterSeconds: ipLimit.retryAfterSeconds,
          eventType: 'password_reset_abuse'
        });
      }
      return sendRateLimitResponse(res, {
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        limit: ipLimit.limit,
        remaining: 0,
        storageUnavailable: Boolean(ipLimit.storageUnavailable),
        message: 'Too many password reset attempts. Please try again later.'
      });
    }

    if (!rawToken || !isValidHexToken(rawToken)) {
      return res.status(400).json({
        success: false,
        expiredOrInvalid: true,
        message: 'Invalid or expired password reset link. Please request a new one.'
      });
    }
    if (typeof password !== 'string' || typeof confirmPassword !== 'string') {
      return res.status(400).json({ success: false, message: 'Please enter and confirm your new password.' });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Passwords do not match.' });
    }
    const pwCheck = validatePasswordInput(password, { minLength: 8, maxLength: 128 });
    if (!pwCheck.ok) {
      return res.status(400).json({ success: false, message: pwCheck.message });
    }

    const tokenHash = hashToken(rawToken);
    // Match both SHA-256 hashed tokens and any in-flight raw tokens generated prior to upgrade
    const student = await Student.findOne({
      resetPasswordToken: { $in: [tokenHash, rawToken] },
      resetPasswordExpires: { $gt: Date.now() }
    });

    if (!student) {
      const expiredStudent = await Student.findOne({
        resetPasswordToken: { $in: [tokenHash, rawToken] }
      }).select('_id usn').lean();

      if (expiredStudent) {
        await Promise.all([
          upsertStudentTrackingStats({
            usn: expiredStudent.usn,
            inc: { failedResetCount: 1 },
            device: parseDeviceInfo(req),
            eventLabel: 'password_reset_expired'
          }),
          recordStudentActivity({
            studentId: expiredStudent._id,
            usn: expiredStudent.usn,
            eventType: 'password_reset_expired',
            category: 'password',
            status: 'failed',
            severity: 'warn',
            summary: 'Password reset attempted with an expired reset link',
            req
          })
        ]);
      }

      await recordSystemEvent({
        category: 'auth',
        severity: 'warn',
        eventType: 'password_reset_invalid_token',
        endpoint: '/api/auth/reset-password',
        method: 'POST',
        statusCode: 400,
        usn: expiredStudent ? expiredStudent.usn : '',
        message: expiredStudent
          ? `Password reset attempted with expired token for ${expiredStudent.usn}`
          : 'Password reset attempted with invalid or expired token',
        metadata: { ipHash }
      });
      return res.status(400).json({
        success: false,
        expiredOrInvalid: true,
        message: 'Invalid or expired password reset link. Please request a new one.'
      });
    }
    if (student.isDeleted || student.accountStatus === 'deleted' || student.accountStatus === 'suspended' || student.accountStatus === 'archived') {
      const isDel = Boolean(student.isDeleted || student.accountStatus === 'deleted');
      return res.status(403).json({
        success: false,
        deleted: isDel,
        suspended: !isDel && student.accountStatus === 'suspended',
        code: isDel ? 'ACCOUNT_DELETED' : 'ACCOUNT_SUSPENDED',
        message: isDel ? 'Deleted accounts cannot reset passwords.' : 'Suspended accounts cannot reset passwords.'
      });
    }

    const salt = await bcrypt.genSalt(10);
    student.password = await bcrypt.hash(password, salt);

    if (student.pendingEmail) {
      student.email = student.pendingEmail;
      student.recoveryEmail = student.pendingEmail;
      student.emailVerified = true;
      student.pendingEmail = undefined;
    }

    student.resetPasswordToken = undefined;
    student.resetPasswordExpires = undefined;

    student.history.unshift({
      timestamp: new Date().toLocaleString('en-IN'),
      text: 'Account password reset via email link.'
    });

    await student.save();

    const now = new Date();
    await Promise.all([
      clearProgressiveLoginFailures({ scope: 'login_usn', id: hashRateLimitId(student.usn) }),
      upsertStudentTrackingStats({
        usn: student.usn,
        inc: { passwordChangeCount: 1 },
        set: { lastPasswordResetAt: now },
        device: parseDeviceInfo(req),
        eventLabel: 'password_reset_success'
      }),
      recordStudentActivity({
        studentId: student._id,
        usn: student.usn,
        eventType: 'password_reset_success',
        category: 'password',
        status: 'success',
        summary: 'Account password reset successfully via email link',
        req
      }),
      recordSystemEvent({
        category: 'auth',
        severity: 'info',
        eventType: 'password_reset_success',
        endpoint: '/api/auth/reset-password',
        method: 'POST',
        statusCode: 200,
        usn: student.usn,
        message: `Password reset completed for ${student.usn}`
      })
    ]);

    return res.json({
      success: true,
      message: 'Password reset successfully! Please login with your new password.',
      usn: student.usn
    });
  } catch (error) {
    console.error('Reset password API error:', error && error.message);
    return handleSafeApiError(res, error, 'Server error while resetting password. Please try again.');
  }
};
