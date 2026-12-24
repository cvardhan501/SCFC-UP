const bcrypt = require('bcryptjs');
const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const PendingRegistration = require('../../models/PendingRegistration');
const { createSessionToken, sanitizeStudent } = require('../../lib/auth-session');
const {
  createCorrelationId,
  parseDeviceInfo,
  upsertStudentTrackingStats,
  recordStudentActivity,
  recordSystemEvent,
  recordApiMetric,
  maskEmail
} = require('../../lib/telemetry');
const {
  extractClientIp,
  hashRateLimitId,
  consumeRateLimit,
  getProgressiveLoginBlock,
  recordProgressiveLoginFailure,
  clearProgressiveLoginFailures,
  logRateLimitViolation,
  sendRateLimitResponse
} = require('../../lib/rate-limit');
const {
  applyApiSecurityHeaders,
  sanitizeQueryInput,
  parseSafeJsonBody,
  normalizeUsn,
  isValidUsnFormat,
  handleSafeApiError
} = require('../../lib/request-security');

// Constant-time dummy hash for unknown-USN timing parity
const DUMMY_PASSWORD_HASH = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8l1M6qE6f9d2uY.bB8N0S5I0hU6Q9y';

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

  const startedAt = Date.now();
  const correlationId = createCorrelationId();
  const clientIp = extractClientIp(req);
  const ipHash = hashRateLimitId(clientIp);

  try {
    if (!sanitizeQueryInput(req)) {
      return res.status(400).json({ success: false, message: 'Invalid query parameters.' });
    }

    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });

    await connectDB();

    // 1. Strict fail-closed per-IP attempt & fail limits
    const [ipTotal, ipFailStatus] = await Promise.all([
      consumeRateLimit({ scope: 'login_ip_total', id: ipHash, limit: 30, windowMs: 15 * 60 * 1000, blockDurationMs: 10 * 60 * 1000, syncEvery: 1, failClosed: true, endpoint: '/api/auth/login' }),
      consumeRateLimit({ scope: 'login_ip_fail', id: ipHash, limit: 20, windowMs: 15 * 60 * 1000, blockDurationMs: 15 * 60 * 1000, readOnlyCheck: true, failClosed: true, endpoint: '/api/auth/login' })
    ]);
    if (!ipTotal.allowed || !ipFailStatus.allowed) {
      const hit = !ipTotal.allowed ? ipTotal : ipFailStatus;
      const scope = !ipTotal.allowed ? 'login_ip_total' : 'login_ip_fail';
      if (!hit.storageUnavailable) {
        await logRateLimitViolation({
          endpoint: '/api/auth/login',
          method: 'POST',
          ipHash,
          scope,
          retryAfterSeconds: hit.retryAfterSeconds,
          eventType: 'login_rate_limit'
        });
      }
      return sendRateLimitResponse(res, {
        retryAfterSeconds: hit.retryAfterSeconds,
        limit: hit.limit,
        remaining: 0,
        storageUnavailable: Boolean(hit.storageUnavailable),
        message: `Too many login attempts. Please try again in ${Math.ceil(hit.retryAfterSeconds / 60)} minute(s).`
      });
    }

    const cleanUsn = normalizeUsn(body.usn);
    const password = body.password;
    if (!cleanUsn || !isValidUsnFormat(cleanUsn) || typeof password !== 'string' || !password || password.length > 128) {
      return res.status(400).json({ success: false, message: 'Please enter a valid USN and Password.' });
    }

    // 2. Composite (IP + USN) cooldown prevents third-party DoS against a victim USN, plus higher global safety cap
    const usnHash = hashRateLimitId(cleanUsn);
    const compositeId = `${ipHash}_${usnHash}`;
    const [compBlock, globalBlock] = await Promise.all([
      getProgressiveLoginBlock({ scope: 'login_ip_usn', id: compositeId }),
      getProgressiveLoginBlock({ scope: 'login_usn_global', id: usnHash })
    ]);
    if (compBlock.blocked || globalBlock.blocked) {
      const retrySecs = compBlock.blocked ? compBlock.retryAfterSeconds : globalBlock.retryAfterSeconds;
      await logRateLimitViolation({
        endpoint: '/api/auth/login',
        method: 'POST',
        ipHash,
        scope: compBlock.blocked ? 'login_ip_usn_cooldown' : 'login_usn_global_cooldown',
        usn: cleanUsn,
        retryAfterSeconds: retrySecs,
        eventType: 'login_brute_force_cooldown'
      });
      return sendRateLimitResponse(res, {
        retryAfterSeconds: retrySecs,
        message: `Too many failed login attempts. Please wait ${retrySecs}s before trying again.`
      });
    }

    const device = parseDeviceInfo(req);
    const now = new Date();

    // 3. Look up verified Student account
    const student = await Student.findOne({ usn: cleanUsn }).select('+password');

    if (!student) {
      // Check if an unverified PendingRegistration exists for this USN
      const pending = await PendingRegistration.findOne({
        usn: cleanUsn,
        usedAt: null,
        tokenExpiresAt: { $gt: now }
      }).select('+passwordHash email');

      if (pending && pending.passwordHash) {
        const pendingPwMatch = await bcrypt.compare(password, pending.passwordHash);
        if (pendingPwMatch) {
          await recordSystemEvent({
            category: 'auth',
            severity: 'info',
            eventType: 'login_blocked_unverified',
            endpoint: '/api/auth/login',
            method: 'POST',
            statusCode: 403,
            usn: cleanUsn,
            message: `Blocked login for unverified pending registration: ${cleanUsn}`,
            correlationId
          });
          return res.status(403).json({
            success: false,
            verificationRequired: true,
            maskedEmail: maskEmail(pending.email),
            message: 'Please verify your email address before logging in. Open the verification link sent to your inbox and click Verify My Email.'
          });
        }
      } else {
        await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      }

      const [failIp, compFail, globalFail] = await Promise.all([
        consumeRateLimit({ scope: 'login_ip_fail', id: ipHash, limit: 20, windowMs: 15 * 60 * 1000, blockDurationMs: 15 * 60 * 1000, syncEvery: 1 }),
        recordProgressiveLoginFailure({ scope: 'login_ip_usn', id: compositeId, thresholds: { first: 5, second: 8, third: 12 } }),
        recordProgressiveLoginFailure({ scope: 'login_usn_global', id: usnHash, thresholds: { first: 25, second: 35, third: 50 } }),
        recordSystemEvent({
          category: 'auth',
          severity: 'warn',
          eventType: 'login_failed',
          endpoint: '/api/auth/login',
          method: 'POST',
          statusCode: 401,
          usn: cleanUsn,
          message: `Failed login attempt for ${cleanUsn}`,
          correlationId
        }),
        recordApiMetric({
          endpoint: '/api/auth/login',
          method: 'POST',
          statusCode: 401,
          latencyMs: Date.now() - startedAt,
          usn: cleanUsn,
          correlationId
        })
      ]);

      if (!failIp.allowed || compFail.cooldownSeconds > 0 || globalFail.cooldownSeconds > 0) {
        const retryAfterSeconds = !failIp.allowed ? failIp.retryAfterSeconds : Math.max(compFail.cooldownSeconds, globalFail.cooldownSeconds);
        await Promise.all([
          logRateLimitViolation({
            endpoint: '/api/auth/login',
            method: 'POST',
            ipHash,
            scope: !failIp.allowed ? 'login_ip_fail' : (compFail.cooldownSeconds > 0 ? 'login_ip_usn_cooldown' : 'login_usn_global_cooldown'),
            usn: cleanUsn,
            retryAfterSeconds,
            eventType: 'login_brute_force_cooldown'
          }),
          ...(student ? [recordStudentActivity({
            studentId: student._id,
            usn: cleanUsn,
            eventType: 'login_lockout',
            category: 'security',
            status: 'warning',
            severity: 'warn',
            summary: `Temporary login lockout triggered (${retryAfterSeconds}s cooldown)`,
            metadata: { retryAfterSeconds, reason: 'Exceeded failed login attempt threshold' },
            req,
            correlationId
          })] : [])
        ]);
        return sendRateLimitResponse(res, {
          retryAfterSeconds,
          message: `Too many failed login attempts. Please wait ${retryAfterSeconds}s before trying again.`
        });
      }

      // Uniform response avoids disclosing whether USN exists
      return res.status(401).json({ success: false, message: 'Invalid USN or Password.' });
    }

    // Preserve legacy password-setup migration ONLY for existing Student docs without password
    if (!student.password) {
      return res.json({
        success: false,
        migrationRequired: true,
        message: 'Your account needs to be secured. Please create a password.'
      });
    }

    const match = await bcrypt.compare(password, student.password || '');
    if (!match) {
      const [failIp, compFail, globalFail] = await Promise.all([
        consumeRateLimit({ scope: 'login_ip_fail', id: ipHash, limit: 20, windowMs: 15 * 60 * 1000, blockDurationMs: 15 * 60 * 1000, syncEvery: 1 }),
        recordProgressiveLoginFailure({ scope: 'login_ip_usn', id: compositeId, thresholds: { first: 5, second: 8, third: 12 } }),
        recordProgressiveLoginFailure({ scope: 'login_usn_global', id: usnHash, thresholds: { first: 25, second: 35, third: 50 } }),
        upsertStudentTrackingStats({
          usn: cleanUsn,
          inc: { failedLoginCount: 1 },
          set: { lastFailedLoginAt: now },
          device,
          eventLabel: 'login_failed'
        }),
        recordStudentActivity({
          studentId: student._id,
          usn: cleanUsn,
          eventType: 'login_failed',
          category: 'auth',
          status: 'failed',
          severity: 'warn',
          summary: 'Failed login attempt (incorrect password)',
          metadata: { reason: 'Incorrect password' },
          req,
          correlationId
        }),
        recordSystemEvent({
          category: 'auth',
          severity: 'warn',
          eventType: 'login_failed',
          endpoint: '/api/auth/login',
          method: 'POST',
          statusCode: 401,
          usn: cleanUsn,
          message: `Failed login attempt for ${cleanUsn}`,
          correlationId
        }),
        recordApiMetric({
          endpoint: '/api/auth/login',
          method: 'POST',
          statusCode: 401,
          latencyMs: Date.now() - startedAt,
          usn: cleanUsn,
          correlationId
        })
      ]);

      if (!failIp.allowed || compFail.cooldownSeconds > 0 || globalFail.cooldownSeconds > 0) {
        const retryAfterSeconds = !failIp.allowed ? failIp.retryAfterSeconds : Math.max(compFail.cooldownSeconds, globalFail.cooldownSeconds);
        await Promise.all([
          logRateLimitViolation({
            endpoint: '/api/auth/login',
            method: 'POST',
            ipHash,
            scope: !failIp.allowed ? 'login_ip_fail' : (compFail.cooldownSeconds > 0 ? 'login_ip_usn_cooldown' : 'login_usn_global_cooldown'),
            usn: cleanUsn,
            retryAfterSeconds,
            eventType: 'login_brute_force_cooldown'
          }),
          ...(student ? [recordStudentActivity({
            studentId: student._id,
            usn: cleanUsn,
            eventType: 'login_lockout',
            category: 'security',
            status: 'warning',
            severity: 'warn',
            summary: `Temporary login lockout triggered (${retryAfterSeconds}s cooldown)`,
            metadata: { retryAfterSeconds, reason: 'Exceeded failed login attempt threshold' },
            req,
            correlationId
          })] : [])
        ]);
        return sendRateLimitResponse(res, {
          retryAfterSeconds,
          message: `Too many failed login attempts. Please wait ${retryAfterSeconds}s before trying again.`
        });
      }

      // Uniform response avoids disclosing whether USN exists
      return res.status(401).json({ success: false, message: 'Invalid USN or Password.' });
    }

    if (student.isDeleted || student.accountStatus === 'deleted' || student.accountStatus === 'suspended' || student.accountStatus === 'archived') {
      const isDel = Boolean(student.isDeleted || student.accountStatus === 'deleted');
      const isSus = !isDel && student.accountStatus === 'suspended';
      const evType = isDel ? 'login_blocked_deleted' : 'login_blocked_suspended';
      await Promise.all([
        recordStudentActivity({
          studentId: student._id,
          usn: cleanUsn,
          eventType: evType,
          category: 'security',
          status: 'warning',
          severity: 'warn',
          summary: `Blocked login attempt (${isDel ? 'deleted' : student.accountStatus} account)`,
          req,
          correlationId
        }),
        recordSystemEvent({
          category: 'auth',
          severity: 'warn',
          eventType: evType,
          endpoint: '/api/auth/login',
          method: 'POST',
          statusCode: 403,
          usn: cleanUsn,
          message: `Blocked login for ${isDel ? 'deleted' : student.accountStatus} account ${cleanUsn}`,
          correlationId
        })
      ]);
      return res.status(403).json({
        success: false,
        deleted: isDel,
        suspended: isSus,
        code: isDel ? 'ACCOUNT_DELETED' : (isSus ? 'ACCOUNT_SUSPENDED' : 'ACCOUNT_ARCHIVED'),
        message: isDel
          ? 'This student account has been deleted and is currently unavailable. Contact your administrator if recovery is needed.'
          : (isSus
            ? `Your account has been suspended.${student.suspensionReason ? ' Reason: ' + student.suspensionReason : ''} Please contact the administrator.`
            : 'This account is no longer active. Please contact the administrator.')
      });
    }

    // Success: clear progressive failure counters & preserve existing student login behavior
    await Promise.all([
      clearProgressiveLoginFailures({ scope: 'login_ip_usn', id: compositeId }),
      clearProgressiveLoginFailures({ scope: 'login_usn_global', id: usnHash }),
      upsertStudentTrackingStats({
        usn: cleanUsn,
        inc: { loginCount: 1 },
        set: { lastLoginAt: now, lastActivityAt: now },
        device,
        eventLabel: 'login_success'
      }),
      recordStudentActivity({
        studentId: student._id,
        usn: cleanUsn,
        eventType: 'login_success',
        category: 'auth',
        status: 'success',
        summary: 'Student logged in successfully',
        req,
        correlationId
      }),
      recordApiMetric({
        endpoint: '/api/auth/login',
        method: 'POST',
        statusCode: 200,
        latencyMs: Date.now() - startedAt,
        usn: cleanUsn,
        correlationId
      })
    ]);

    const token = createSessionToken(student.usn);
    const sanitizedObj = sanitizeStudent(student);

    const responsePayload = {
      success: true,
      message: 'Login successful.',
      token,
      sessionToken: token,
      student: sanitizedObj
    };

    if (!student.email) {
      responsePayload.emailRequired = true;
    }

    return res.json(responsePayload);
  } catch (error) {
    console.error('Login error:', error && error.message);
    return handleSafeApiError(res, error, 'Server error during login. Please try again.');
  }
};
