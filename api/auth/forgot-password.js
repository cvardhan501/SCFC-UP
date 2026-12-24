const crypto = require('crypto');
const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const { sendPasswordResetEmail } = require('../../lib/email');
const {
  parseDeviceInfo,
  upsertStudentTrackingStats,
  recordStudentActivity,
  recordSystemEvent,
  maskEmail
} = require('../../lib/telemetry');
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
    const cleanEmail = normalizeEmail(body.email);
    const isNoEmailSet = Boolean(body.isNoEmailSet);

    if (!cleanUsn || !isValidUsnFormat(cleanUsn)) {
      return res.status(400).json({ success: false, message: 'Valid Enrollment Number (USN) is required.' });
    }

    await connectDB();

    // Strict fail-closed IP + composite (IP + USN) rate limits (prevents third-party victim lockout)
    const usnHash = hashRateLimitId(cleanUsn);
    const compositeId = `${ipHash}_${usnHash}`;
    const [ipLimit, compLimit] = await Promise.all([
      consumeRateLimit({ scope: 'forgot_ip', id: ipHash, limit: 10, windowMs: 15 * 60 * 1000, blockDurationMs: 15 * 60 * 1000, syncEvery: 1, failClosed: true, endpoint: '/api/auth/forgot-password' }),
      consumeRateLimit({ scope: 'forgot_ip_usn', id: compositeId, limit: 3, windowMs: 15 * 60 * 1000, blockDurationMs: 15 * 60 * 1000, syncEvery: 1, failClosed: true, endpoint: '/api/auth/forgot-password' })
    ]);

    if (!ipLimit.allowed || !compLimit.allowed) {
      const hit = !ipLimit.allowed ? ipLimit : compLimit;
      const scope = !ipLimit.allowed ? 'forgot_ip' : 'forgot_ip_usn';
      if (!hit.storageUnavailable) {
        await logRateLimitViolation({
          endpoint: '/api/auth/forgot-password',
          method: 'POST',
          ipHash,
          scope,
          usn: cleanUsn,
          retryAfterSeconds: hit.retryAfterSeconds,
          eventType: 'forgot_password_abuse'
        });
      }
      return sendRateLimitResponse(res, {
        retryAfterSeconds: hit.retryAfterSeconds,
        limit: hit.limit,
        remaining: 0,
        storageUnavailable: Boolean(hit.storageUnavailable),
        message: `Too many reset requests. Please wait ${Math.ceil(hit.retryAfterSeconds / 60)} minute(s) before trying again.`
      });
    }

    // 1. Find student by USN
    const student = await Student.findOne({ usn: cleanUsn });

    // Case 1 — USN does not exist
    if (!student) {
      return res.status(400).json({
        success: false,
        match: false,
        message: 'Invalid details. The enrollment number and registered email do not match any SCFC account.'
      });
    }

    const storedEmail = (student.email || student.recoveryEmail || '').trim().toLowerCase();
    const hasEmail = storedEmail.length > 0;

    // Submitting new recovery email for legacy no-email account
    if (isNoEmailSet) {
      if (hasEmail) {
        return res.status(400).json({
          success: false,
          message: 'This account already has a registered recovery email.'
        });
      }
      if (!isValidEmailFormat(cleanEmail)) {
        return res.status(400).json({
          success: false,
          message: 'Please enter a valid email address.'
        });
      }

      const existingAccount = await Student.findOne({
        $or: [{ email: cleanEmail }, { recoveryEmail: cleanEmail }],
        usn: { $ne: cleanUsn }
      }).select('_id').lean();

      if (existingAccount) {
        return res.status(400).json({
          success: false,
          message: 'This email address is already linked to another student account.'
        });
      }

      const cd = await checkAndTriggerCooldown({
        scope: 'forgot_send_cooldown',
        id: `${ipHash}_${usnHash}`,
        cooldownMs: 60 * 1000
      });
      if (cd.active) {
        return sendRateLimitResponse(res, {
          retryAfterSeconds: cd.retryAfterSeconds,
          message: `Please wait ${cd.retryAfterSeconds}s before requesting another reset link.`
        });
      }

      const resetToken = crypto.randomBytes(32).toString('hex');
      const resetTokenHash = hashToken(resetToken);
      const resetExpires = new Date(Date.now() + 15 * 60 * 1000); // Preserves 15-minute expiry

      student.pendingEmail = cleanEmail;
      student.resetPasswordToken = resetTokenHash;
      student.resetPasswordExpires = resetExpires;
      await student.save();

      const emailResult = await sendPasswordResetEmail({
        toEmail: cleanEmail,
        name: student.name,
        usn: student.usn,
        token: resetToken
      });

      if (!emailResult || !emailResult.success) {
        console.error(`❌ Failed to send password reset email to ${cleanUsn} (${maskEmail(cleanEmail)})`);
        await Promise.all([
          upsertStudentTrackingStats({ usn: cleanUsn, inc: { passwordResetRequestCount: 1, failedResetCount: 1 }, device: parseDeviceInfo(req), eventLabel: 'forgot_password_failed' }),
          recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'forgot_password_request', category: 'password', status: 'failed', severity: 'error', summary: 'Password reset requested (with pending email) but email delivery failed', req })
        ]);
        return res.status(500).json({
          success: false,
          message: (emailResult && emailResult.error) || 'Unable to send reset email right now. Please try again later.'
        });
      }

      await Promise.all([
        upsertStudentTrackingStats({ usn: cleanUsn, inc: { passwordResetRequestCount: 1 }, device: parseDeviceInfo(req), eventLabel: 'forgot_password_request' }),
        recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'forgot_password_request', category: 'password', status: 'success', summary: 'Password reset link requested (with pending email)', req })
      ]);

      return res.json({
        success: true,
        message: 'Password reset link sent successfully! Please check your email inbox to verify and reset your password.'
      });
    }

    // Case 3 — Legacy USN exists but database has no email
    if (!hasEmail) {
      return res.json({
        success: false,
        noEmail: true,
        usn: student.usn,
        message: 'No recovery email found.'
      });
    }

    // Case 2 — USN exists and database already has an email
    if (!cleanEmail || cleanEmail !== storedEmail) {
      await Promise.all([
        upsertStudentTrackingStats({ usn: cleanUsn, inc: { failedResetCount: 1 }, device: parseDeviceInfo(req), eventLabel: 'password_reset_failed' }),
        recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'password_reset_failed', category: 'password', status: 'failed', severity: 'warn', summary: 'Password reset failed (email did not match account)', req }),
        recordSystemEvent({ category: 'auth', severity: 'warn', eventType: 'forgot_password_mismatch', endpoint: '/api/auth/forgot-password', method: 'POST', statusCode: 400, usn: cleanUsn, message: `Forgot password email mismatch for ${cleanUsn}` })
      ]);
      return res.status(400).json({
        success: false,
        match: false,
        message: 'Invalid details. The enrollment number and registered email do not match any SCFC account.'
      });
    }

    if (student.isDeleted || student.accountStatus === 'deleted') {
      return res.status(403).json({
        success: false,
        deleted: true,
        code: 'ACCOUNT_DELETED',
        message: 'This account has been deleted and cannot reset its password during recovery.'
      });
    }
    if (student.accountStatus === 'suspended' || student.accountStatus === 'archived') {
      return res.status(403).json({
        success: false,
        suspended: student.accountStatus === 'suspended',
        code: 'ACCOUNT_SUSPENDED',
        message: 'Your account has been suspended by an administrator. Password reset is unavailable.'
      });
    }

    // Enforce 60s email send cooldown + higher global reset cap ONLY after USN+email match (prevents victim lockout via wrong probes)
    const [cd, globalUsnLimit] = await Promise.all([
      checkAndTriggerCooldown({ scope: 'forgot_send_cooldown', id: compositeId, cooldownMs: 60 * 1000, failClosed: true }),
      consumeRateLimit({ scope: 'forgot_usn_global', id: usnHash, limit: 10, windowMs: 15 * 60 * 1000, blockDurationMs: 15 * 60 * 1000, syncEvery: 1, failClosed: true, endpoint: '/api/auth/forgot-password' })
    ]);
    if (cd.storageUnavailable || globalUsnLimit.storageUnavailable) {
      return sendRateLimitResponse(res, { storageUnavailable: true, retryAfterSeconds: 30 });
    }
    if (cd.active) {
      return sendRateLimitResponse(res, {
        retryAfterSeconds: cd.retryAfterSeconds,
        message: `Please wait ${cd.retryAfterSeconds}s before requesting another reset link.`
      });
    }
    if (!globalUsnLimit.allowed) {
      return sendRateLimitResponse(res, {
        retryAfterSeconds: globalUsnLimit.retryAfterSeconds,
        limit: globalUsnLimit.limit,
        remaining: 0,
        message: `Too many reset requests for this account. Please wait ${Math.ceil(globalUsnLimit.retryAfterSeconds / 60)} minute(s).`
      });
    }

    // Store SHA-256 hash of 32-byte token with 15-minute expiry; email raw token via Gmail API
    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = hashToken(resetToken);
    const resetExpires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    student.resetPasswordToken = resetTokenHash;
    student.resetPasswordExpires = resetExpires;
    await student.save();

    const emailResult = await sendPasswordResetEmail({
      toEmail: storedEmail,
      name: student.name,
      usn: student.usn,
      token: resetToken
    });

    if (!emailResult || !emailResult.success) {
      console.error(`❌ Failed to send password reset email to ${cleanUsn} (${maskEmail(storedEmail)})`);
      await Promise.all([
        upsertStudentTrackingStats({ usn: cleanUsn, inc: { passwordResetRequestCount: 1, failedResetCount: 1 }, device: parseDeviceInfo(req), eventLabel: 'forgot_password_failed' }),
        recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'forgot_password_request', category: 'password', status: 'failed', severity: 'error', summary: 'Password reset requested but email delivery failed', req })
      ]);
      return res.status(500).json({
        success: false,
        match: true,
        message: (emailResult && emailResult.error) || 'Unable to send reset email right now. Please try again later.'
      });
    }

    await Promise.all([
      upsertStudentTrackingStats({ usn: cleanUsn, inc: { passwordResetRequestCount: 1 }, device: parseDeviceInfo(req), eventLabel: 'forgot_password_request' }),
      recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'forgot_password_request', category: 'password', status: 'success', summary: 'Password reset link requested and dispatched', req })
    ]);

    return res.json({
      success: true,
      match: true,
      message: 'Password reset link sent successfully! Please check your email inbox.'
    });
  } catch (error) {
    console.error('Forgot password API error:', error && error.message);
    return handleSafeApiError(res, error, 'Server error while processing reset request.');
  }
};
