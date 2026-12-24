const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const PendingRegistration = require('../../models/PendingRegistration');
const { sendRegistrationVerificationEmail } = require('../../lib/email');
const { createCorrelationId, recordSystemEvent, recordApiMetric } = require('../../lib/telemetry');
const {
  extractClientIp,
  hashRateLimitId,
  consumeRateLimit,
  acquireInFlightLock,
  releaseInFlightLock,
  checkAndTriggerCooldown,
  logRateLimitViolation,
  sendRateLimitResponse
} = require('../../lib/rate-limit');
const {
  applyApiSecurityHeaders,
  sanitizeQueryInput,
  parseSafeJsonBody,
  readCleanString,
  normalizeEmail,
  isValidEmailFormat,
  normalizeUsn,
  isValidUsnFormat,
  validatePasswordInput,
  handleSafeApiError
} = require('../../lib/request-security');

const RESEND_COOLDOWN_MS = 60 * 1000;
const VERIFY_TOKEN_TTL_MS = 30 * 60 * 1000;
const PENDING_DOC_TTL_MS = 24 * 60 * 60 * 1000;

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
  let lockEmailHash = null;

  try {
    if (!sanitizeQueryInput(req)) {
      return res.status(400).json({ success: false, message: 'Invalid query parameters.' });
    }

    // 1. Parse & validate request size/format BEFORE DB connection or bcrypt work
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });

    const cleanName = readCleanString(body.name, { maxLength: 100 });
    const cleanUsn = normalizeUsn(body.usn);
    const cleanEmail = normalizeEmail(body.email);
    const password = body.password;
    const confirmPassword = body.confirmPassword;

    await connectDB();

    // 2. Strict fail-closed IP rate limit check
    const ipLimit = await consumeRateLimit({
      scope: 'register_ip',
      id: ipHash,
      limit: 10,
      windowMs: 15 * 60 * 1000,
      blockDurationMs: 15 * 60 * 1000,
      syncEvery: 1,
      failClosed: true,
      endpoint: '/api/auth/register'
    });
    if (!ipLimit.allowed) {
      if (!ipLimit.storageUnavailable) {
        await logRateLimitViolation({
          endpoint: '/api/auth/register',
          method: 'POST',
          ipHash,
          scope: 'register_ip',
          retryAfterSeconds: ipLimit.retryAfterSeconds,
          eventType: 'registration_rate_limit'
        });
      }
      return sendRateLimitResponse(res, {
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        limit: ipLimit.limit,
        remaining: 0,
        storageUnavailable: Boolean(ipLimit.storageUnavailable),
        message: 'Too many registration attempts from your network. Please try again later.'
      });
    }

    // 3. Validate all fields strictly before DB lookups / writes
    if (!cleanName || !cleanUsn || !cleanEmail || typeof password !== 'string' || typeof confirmPassword !== 'string') {
      return res.status(400).json({ success: false, message: 'All fields (Name, USN, Email, Password) are required.' });
    }
    if (cleanName.length < 2) {
      return res.status(400).json({ success: false, message: 'Please enter a valid full name (at least 2 characters).' });
    }
    if (!isValidUsnFormat(cleanUsn)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid Enrollment Number (USN).' });
    }
    if (!isValidEmailFormat(cleanEmail)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }
    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Password and Confirm Password must match.' });
    }
    const pwCheck = validatePasswordInput(password, { minLength: 8, maxLength: 128 });
    if (!pwCheck.ok) {
      return res.status(400).json({ success: false, message: pwCheck.message });
    }

    // 4. Composite IP+account limits (blocks per-attacker spam without letting strangers DoS a victim USN/email) + higher global caps
    const emailHash = hashRateLimitId(cleanEmail);
    const usnHash = hashRateLimitId(cleanUsn);
    const [ipEmailLimit, ipUsnLimit, globalEmailLimit, globalUsnLimit] = await Promise.all([
      consumeRateLimit({ scope: 'register_ip_email', id: `${ipHash}_${emailHash}`, limit: 5, windowMs: 30 * 60 * 1000, blockDurationMs: 15 * 60 * 1000, syncEvery: 1, failClosed: true, endpoint: '/api/auth/register' }),
      consumeRateLimit({ scope: 'register_ip_usn', id: `${ipHash}_${usnHash}`, limit: 5, windowMs: 30 * 60 * 1000, blockDurationMs: 15 * 60 * 1000, syncEvery: 1, failClosed: true, endpoint: '/api/auth/register' }),
      consumeRateLimit({ scope: 'register_email_global', id: emailHash, limit: 15, windowMs: 30 * 60 * 1000, blockDurationMs: 10 * 60 * 1000, syncEvery: 1, failClosed: true, endpoint: '/api/auth/register' }),
      consumeRateLimit({ scope: 'register_usn_global', id: usnHash, limit: 15, windowMs: 30 * 60 * 1000, blockDurationMs: 10 * 60 * 1000, syncEvery: 1, failClosed: true, endpoint: '/api/auth/register' })
    ]);
    const blockedLimit = [ipEmailLimit, ipUsnLimit, globalEmailLimit, globalUsnLimit].find(l => !l.allowed);
    if (blockedLimit) {
      if (!blockedLimit.storageUnavailable) {
        await logRateLimitViolation({
          endpoint: '/api/auth/register',
          method: 'POST',
          ipHash,
          scope: 'register_account',
          usn: cleanUsn,
          retryAfterSeconds: blockedLimit.retryAfterSeconds,
          eventType: 'registration_rate_limit'
        });
      }
      return sendRateLimitResponse(res, {
        retryAfterSeconds: blockedLimit.retryAfterSeconds,
        limit: blockedLimit.limit,
        remaining: 0,
        storageUnavailable: Boolean(blockedLimit.storageUnavailable),
        message: 'Too many registration attempts for this USN or email. Please wait before trying again.'
      });
    }

    // Acquire short atomic lock so concurrent duplicate submissions don't collide
    const inFlight = await acquireInFlightLock({ scope: 'register_email', id: emailHash, lockMs: 15000 });
    if (!inFlight.acquired) {
      return sendRateLimitResponse(res, {
        retryAfterSeconds: inFlight.retryAfterSeconds || 5,
        message: 'A registration request for this email is already being processed. Please wait a few seconds.'
      });
    }
    lockEmailHash = emailHash;

    // 5. Verify USN & email are not already registered in Students collection
    const existingStudent = await Student.findOne({
      $or: [
        { usn: cleanUsn },
        { email: cleanEmail },
        { recoveryEmail: cleanEmail }
      ]
    }).select('usn email recoveryEmail').lean();

    if (existingStudent) {
      if (existingStudent.usn === cleanUsn) {
        return res.status(400).json({ success: false, message: 'This Enrollment Number (USN) is already registered. Please Login.' });
      }
      return res.status(400).json({ success: false, message: 'This email address is already registered to another account.' });
    }

    const nowMs = Date.now();
    const now = new Date(nowMs);

    // Clean up expired or already-used stale pending records matching this USN or email
    await PendingRegistration.deleteMany({
      $or: [{ usn: cleanUsn }, { email: cleanEmail }],
      $and: [
        {
          $or: [
            { expiresAt: { $lte: now } },
            { tokenExpiresAt: { $lte: now } },
            { usedAt: { $ne: null } }
          ]
        }
      ]
    });

    // 6. Check if an active PendingRegistration still exists for this USN or Email
    const existingPending = await PendingRegistration.findOne({
      $or: [{ usn: cleanUsn }, { email: cleanEmail }]
    }).select('+passwordHash +verificationTokenHash');

    if (existingPending) {
      const sameAccount = existingPending.usn === cleanUsn && existingPending.email === cleanEmail;
      if (!sameAccount) {
        return res.status(409).json({
          success: false,
          message: 'A verification request for this USN or email address is already pending. Please check your inbox or wait until it expires.'
        });
      }

      const elapsedMs = nowMs - new Date(existingPending.lastSentAt || 0).getTime();
      if (elapsedMs < RESEND_COOLDOWN_MS) {
        const retryAfterSeconds = Math.max(1, Math.ceil((RESEND_COOLDOWN_MS - elapsedMs) / 1000));
        return sendRateLimitResponse(res, {
          retryAfterSeconds,
          message: `A verification link was just sent. Please wait ${retryAfterSeconds}s before requesting another link.`
        });
      }
    }

    // Check composite resend cooldown (read-only BEFORE dispatch; only triggered after confirmed email send)
    const compositeCdKey = `${ipHash}_${emailHash}`;
    const cdCheck = await checkAndTriggerCooldown({
      scope: 'verify_resend_email',
      id: compositeCdKey,
      cooldownMs: RESEND_COOLDOWN_MS,
      readOnly: true,
      failClosed: true
    });
    if (cdCheck.storageUnavailable) {
      return sendRateLimitResponse(res, { storageUnavailable: true, retryAfterSeconds: 30 });
    }
    if (cdCheck.active) {
      return sendRateLimitResponse(res, {
        retryAfterSeconds: cdCheck.retryAfterSeconds,
        message: `Please wait ${cdCheck.retryAfterSeconds}s before requesting another verification link.`
      });
    }

    // 7. Hash password & generate cryptographically secure 32-byte single-use token (store SHA-256 hash only)
    const passwordHash = await bcrypt.hash(password, 10);
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const tokenExpiresAt = new Date(nowMs + VERIFY_TOKEN_TTL_MS);
    const expiresAt = new Date(nowMs + PENDING_DOC_TTL_MS);

    let pendingDoc;
    let createdFreshDoc = false;
    let prevSnapshot = null;

    if (existingPending && existingPending.usn === cleanUsn && existingPending.email === cleanEmail) {
      prevSnapshot = {
        name: existingPending.name,
        passwordHash: existingPending.passwordHash,
        verificationTokenHash: existingPending.verificationTokenHash,
        tokenExpiresAt: existingPending.tokenExpiresAt,
        lastSentAt: existingPending.lastSentAt,
        usedAt: existingPending.usedAt,
        expiresAt: existingPending.expiresAt
      };
      existingPending.name = cleanName;
      existingPending.passwordHash = passwordHash;
      existingPending.verificationTokenHash = tokenHash;
      existingPending.tokenExpiresAt = tokenExpiresAt;
      existingPending.lastSentAt = now;
      existingPending.usedAt = null;
      existingPending.expiresAt = expiresAt;
      pendingDoc = await existingPending.save();
    } else {
      pendingDoc = await PendingRegistration.create({
        name: cleanName,
        usn: cleanUsn,
        email: cleanEmail,
        passwordHash,
        verificationTokenHash: tokenHash,
        tokenExpiresAt,
        lastSentAt: now,
        resendCount: 0,
        usedAt: null,
        expiresAt
      });
      createdFreshDoc = true;
    }

    // 8. Dispatch verification email via Gmail API infrastructure (never log raw token or URL)
    const emailResult = await sendRegistrationVerificationEmail({
      toEmail: cleanEmail,
      name: cleanName,
      usn: cleanUsn,
      token: rawToken
    });

    if (!emailResult || !emailResult.success) {
      // Preserve previous valid token or remove newly created pending record; DO NOT activate 60s cooldown!
      if (createdFreshDoc && pendingDoc && pendingDoc._id) {
        await PendingRegistration.deleteOne({ _id: pendingDoc._id }).catch(() => {});
      } else if (prevSnapshot && pendingDoc && pendingDoc._id) {
        await PendingRegistration.updateOne(
          { _id: pendingDoc._id, verificationTokenHash: tokenHash },
          { $set: prevSnapshot }
        ).catch(() => {});
      }
      await recordSystemEvent({
        category: 'email',
        severity: 'error',
        eventType: 'registration_verification_email_failed',
        endpoint: '/api/auth/register',
        method: 'POST',
        statusCode: 503,
        usn: cleanUsn,
        message: `Failed to dispatch registration verification email for ${cleanUsn}`,
        correlationId
      });
      return res.status(503).json({
        success: false,
        message: (emailResult && emailResult.error) || 'Unable to send verification email right now. Please try again later.'
      });
    }

    // Activate 60s cooldown ONLY after email delivery succeeded
    await checkAndTriggerCooldown({
      scope: 'verify_resend_email',
      id: compositeCdKey,
      cooldownMs: RESEND_COOLDOWN_MS,
      readOnly: false
    });

    await Promise.all([
      recordSystemEvent({
        category: 'auth',
        severity: 'info',
        eventType: 'student_register_pending',
        endpoint: '/api/auth/register',
        method: 'POST',
        statusCode: 201,
        usn: cleanUsn,
        message: `Pending registration created and verification link emailed for ${cleanUsn}`,
        correlationId
      }),
      recordApiMetric({
        endpoint: '/api/auth/register',
        method: 'POST',
        statusCode: 201,
        latencyMs: Date.now() - startedAt,
        usn: cleanUsn,
        correlationId
      })
    ]);

    return res.status(201).json({
      success: true,
      pendingVerification: true,
      requiresEmailVerification: true,
      usn: cleanUsn,
      email: cleanEmail,
      cooldownSeconds: 60,
      expiresInMinutes: 30,
      message: 'Verification link sent! Please check your email inbox and click Verify My Email within 30 minutes to activate your account.'
    });
  } catch (error) {
    if (error && error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'A registration for this Enrollment Number (USN) or Email is already pending or registered.'
      });
    }
    console.error('Registration error:', error && error.message);
    return handleSafeApiError(res, error, 'Server error during registration. Please try again.');
  } finally {
    if (lockEmailHash) {
      await releaseInFlightLock({ scope: 'register_email', id: lockEmailHash });
    }
  }
};
