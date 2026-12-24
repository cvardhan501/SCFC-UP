const crypto = require('crypto');
const mongoose = require('mongoose');
const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const PendingRegistration = require('../../models/PendingRegistration');
const { sendRegistrationVerificationEmail } = require('../../lib/email');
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
  normalizeEmail,
  isValidEmailFormat,
  isValidHexToken,
  handleSafeApiError
} = require('../../lib/request-security');

const RESEND_COOLDOWN_MS = 60 * 1000;
const VERIFY_TOKEN_TTL_MS = 30 * 60 * 1000;
const DEFAULT_SEMESTERS = {
  '1': [], '2': [], '3': [], '4': [],
  '5': [], '6': [], '7': [], '8': [],
  'S1': [], 'S2': [], 'S3': [], 'S4': []
};

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

function isUnsupportedTransactionError(err) {
  if (!err || !err.message) return false;
  return /Transaction numbers are only allowed|replica set|mongos|Sessions are not supported|startSession/i.test(err.message);
}

async function handleResendVerification(req, res, body, ipHash, correlationId, startedAt) {
  // 1. Strict fail-closed IP rate limit before DB work
  const ipLimit = await consumeRateLimit({
    scope: 'verify_resend_ip',
    id: ipHash,
    limit: 10,
    windowMs: 15 * 60 * 1000,
    blockDurationMs: 15 * 60 * 1000,
    syncEvery: 1,
    failClosed: true,
    endpoint: '/api/auth/resend-verification'
  });
  if (!ipLimit.allowed) {
    if (!ipLimit.storageUnavailable) {
      await logRateLimitViolation({
        endpoint: '/api/auth/resend-verification',
        method: 'POST',
        ipHash,
        scope: 'verify_resend_ip',
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        eventType: 'verification_email_flood'
      });
    }
    return sendRateLimitResponse(res, {
      retryAfterSeconds: ipLimit.retryAfterSeconds,
      limit: ipLimit.limit,
      remaining: 0,
      storageUnavailable: Boolean(ipLimit.storageUnavailable),
      message: 'Too many verification email requests. Please wait before trying again.'
    });
  }

  const cleanEmail = normalizeEmail(body.email);
  if (!isValidEmailFormat(cleanEmail)) {
    return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
  }

  const emailHash = hashRateLimitId(cleanEmail);
  const compositeId = `${ipHash}_${emailHash}`;

  // 2. Composite (IP + email) rate limit prevents a third party from locking out a victim's email across IPs
  const compositeLimit = await consumeRateLimit({
    scope: 'verify_resend_ip_email',
    id: compositeId,
    limit: 5,
    windowMs: 30 * 60 * 1000,
    blockDurationMs: 15 * 60 * 1000,
    syncEvery: 1,
    failClosed: true,
    endpoint: '/api/auth/resend-verification'
  });
  if (!compositeLimit.allowed) {
    if (!compositeLimit.storageUnavailable) {
      await logRateLimitViolation({
        endpoint: '/api/auth/resend-verification',
        method: 'POST',
        ipHash,
        scope: 'verify_resend_ip_email',
        retryAfterSeconds: compositeLimit.retryAfterSeconds,
        eventType: 'verification_email_flood'
      });
    }
    return sendRateLimitResponse(res, {
      retryAfterSeconds: compositeLimit.retryAfterSeconds,
      limit: compositeLimit.limit,
      remaining: 0,
      storageUnavailable: Boolean(compositeLimit.storageUnavailable),
      message: 'Too many verification resend attempts for this email. Please try again later.'
    });
  }

  // 3. Read-only check of 60-second cooldown BEFORE attempting dispatch (starts ONLY upon confirmed send!)
  const cdCheck = await checkAndTriggerCooldown({
    scope: 'verify_resend_email',
    id: compositeId,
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
      message: `Please wait ${cdCheck.retryAfterSeconds}s before requesting another verification email.`
    });
  }

  // Acquire short in-flight lock so simultaneous resend clicks cannot overwrite each other
  const inFlight = await acquireInFlightLock({ scope: 'verify_resend', id: emailHash, lockMs: 15000 });
  if (!inFlight.acquired) {
    return sendRateLimitResponse(res, {
      retryAfterSeconds: inFlight.retryAfterSeconds || 5,
      message: 'A verification resend request is already in progress. Please wait a few seconds.'
    });
  }

  try {
    const nowMs = Date.now();
    const now = new Date(nowMs);
    const pending = await PendingRegistration.findOne({ email: cleanEmail, usedAt: null }).select('+verificationTokenHash');
    const existingStudent = await Student.findOne({ $or: [{ email: cleanEmail }, { recoveryEmail: cleanEmail }] }).select('_id').lean();

    if (pending && !existingStudent) {
      // Silent per-email inbox flood protection across rotating attacker IPs (returns uniform 200 without leaking state)
      const inboxCap = await consumeRateLimit({
        scope: 'verify_resend_email_inbox',
        id: emailHash,
        limit: 8,
        windowMs: 60 * 60 * 1000,
        syncEvery: 1,
        failClosed: true,
        endpoint: '/api/auth/resend-verification'
      });
      if (inboxCap.storageUnavailable) {
        return sendRateLimitResponse(res, { storageUnavailable: true, retryAfterSeconds: 30 });
      }
      if (inboxCap.allowed) {
        const prevSnapshot = {
          verificationTokenHash: pending.verificationTokenHash,
          tokenExpiresAt: pending.tokenExpiresAt,
          lastSentAt: pending.lastSentAt,
          resendCount: Number(pending.resendCount || 0),
          expiresAt: pending.expiresAt
        };

        const rawToken = crypto.randomBytes(32).toString('hex');
        const newTokenHash = hashToken(rawToken);
        const nextExpiresAt = new Date(nowMs + 24 * 60 * 60 * 1000);
        const nextTokenExpiresAt = new Date(nowMs + VERIFY_TOKEN_TTL_MS);

        // Concurrency-safe update verifying hash hasn't been swapped underneath us
        const updated = await PendingRegistration.findOneAndUpdate(
          {
            _id: pending._id,
            usedAt: null,
            verificationTokenHash: prevSnapshot.verificationTokenHash
          },
          {
            $set: {
              verificationTokenHash: newTokenHash,
              tokenExpiresAt: nextTokenExpiresAt,
              lastSentAt: now,
              resendCount: prevSnapshot.resendCount + 1,
              expiresAt: nextExpiresAt
            }
          },
          { returnDocument: 'after' }
        );

        if (updated) {
          const emailRes = await sendRegistrationVerificationEmail({
            toEmail: cleanEmail,
            name: pending.name,
            usn: pending.usn,
            token: rawToken
          });

          if (!emailRes || !emailRes.success) {
            // Preserve the previous valid token cleanly if email dispatch failed, and do NOT start 60s cooldown!
            await PendingRegistration.updateOne(
              { _id: pending._id, verificationTokenHash: newTokenHash },
              { $set: prevSnapshot }
            ).catch(() => {});

            await recordSystemEvent({
              category: 'email',
              severity: 'error',
              eventType: 'verification_resend_failed',
              endpoint: '/api/auth/resend-verification',
              method: 'POST',
              statusCode: 503,
              usn: pending.usn,
              message: `Resend verification email failed for ${maskEmail(cleanEmail)}; previous token preserved`,
              correlationId
            });
            return res.status(503).json({
              success: false,
              message: (emailRes && emailRes.error) || 'Unable to send verification email right now. Your previous link remains active until it expires.'
            });
          }

          await recordSystemEvent({
            category: 'auth',
            severity: 'info',
            eventType: 'verification_email_resent',
            endpoint: '/api/auth/resend-verification',
            method: 'POST',
            statusCode: 200,
            usn: pending.usn,
            message: `Verification link regenerated and sent to ${maskEmail(cleanEmail)}`,
            correlationId
          });
        }
      }
    }

    // Activate 60-second cooldown ONLY after confirmed dispatch (or uniform anti-enumeration path)
    await checkAndTriggerCooldown({
      scope: 'verify_resend_email',
      id: compositeId,
      cooldownMs: RESEND_COOLDOWN_MS,
      readOnly: false
    });

    await recordApiMetric({
      endpoint: '/api/auth/resend-verification',
      method: 'POST',
      statusCode: 200,
      latencyMs: Date.now() - startedAt,
      correlationId
    });

    return res.status(200).json({
      success: true,
      cooldownSeconds: 60,
      message: 'If a pending registration exists for this email address, a new verification link has been sent. Please check your inbox.'
    });
  } finally {
    await releaseInFlightLock({ scope: 'verify_resend', id: emailHash });
  }
}

async function activatePendingStudent({ pendingFilter, tokenHash, now, session = null }) {
  const findOpts = session ? { returnDocument: 'before', session } : { returnDocument: 'before' };
  const claimed = await PendingRegistration.findOneAndUpdate(
    pendingFilter,
    { $set: { usedAt: now } },
    findOpts
  ).select('+passwordHash');

  if (!claimed) {
    return { status: 'NOT_CLAIMED' };
  }

  const conflictQuery = Student.findOne({
    $or: [
      { usn: claimed.usn },
      { email: claimed.email },
      { recoveryEmail: claimed.email }
    ]
  }).select('usn');
  if (session && typeof conflictQuery.session === 'function') {
    conflictQuery.session(session);
  }
  const conflictingStudent = await conflictQuery.lean();

  if (conflictingStudent) {
    const updOpts = session ? { session } : {};
    await PendingRegistration.updateOne(
      { _id: claimed._id },
      { $set: { expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000) } },
      updOpts
    ).catch(() => {});
    return { status: 'CONFLICT', claimed };
  }

  const studentPayload = {
    name: claimed.name,
    usn: claimed.usn,
    email: claimed.email,
    recoveryEmail: claimed.email,
    emailVerified: true,
    password: claimed.passwordHash,
    currentSemester: 3,
    activeSemesterId: '3',
    semesterPreferenceSet: false,
    theme: 'dark',
    themePreferenceSet: false,
    semesters: JSON.parse(JSON.stringify(DEFAULT_SEMESTERS)),
    history: [{
      timestamp: new Date().toLocaleString('en-IN'),
      text: `Account registered and email verified: ${claimed.email}`
    }],
    tasks: []
  };

  let createdStudent;
  if (session) {
    const createdArr = await Student.create([studentPayload], { session });
    createdStudent = Array.isArray(createdArr) ? createdArr[0] : createdArr;
  } else {
    createdStudent = await Student.create(studentPayload);
  }

  const updOpts = session ? { session } : {};
  await PendingRegistration.updateOne(
    { _id: claimed._id, verificationTokenHash: tokenHash },
    { $set: { expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000) } },
    updOpts
  ).catch(() => {});

  return { status: 'CREATED', createdStudent, claimed };
}

async function handleVerifyTokenPost(req, res, body, ipHash, correlationId, startedAt) {
  // 1. Strict fail-closed IP rate limit
  const ipLimit = await consumeRateLimit({
    scope: 'verify_post_ip',
    id: ipHash,
    limit: 15,
    windowMs: 15 * 60 * 1000,
    blockDurationMs: 15 * 60 * 1000,
    syncEvery: 1,
    failClosed: true,
    endpoint: '/api/auth/verify-email'
  });
  if (!ipLimit.allowed) {
    if (!ipLimit.storageUnavailable) {
      await logRateLimitViolation({
        endpoint: '/api/auth/verify-email',
        method: 'POST',
        ipHash,
        scope: 'verify_post_ip',
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        eventType: 'verification_abuse'
      });
    }
    return sendRateLimitResponse(res, {
      retryAfterSeconds: ipLimit.retryAfterSeconds,
      limit: ipLimit.limit,
      remaining: 0,
      storageUnavailable: Boolean(ipLimit.storageUnavailable),
      message: 'Too many verification attempts. Please try again later.'
    });
  }

  // 2. Check existing invalid-token block BEFORE DB lookup
  const invalidCheck = await consumeRateLimit({
    scope: 'verify_invalid_ip',
    id: ipHash,
    limit: 8,
    windowMs: 15 * 60 * 1000,
    blockDurationMs: 15 * 60 * 1000,
    readOnlyCheck: true,
    failClosed: true,
    endpoint: '/api/auth/verify-email'
  });
  if (!invalidCheck.allowed) {
    return sendRateLimitResponse(res, {
      retryAfterSeconds: invalidCheck.retryAfterSeconds,
      limit: invalidCheck.limit,
      remaining: 0,
      storageUnavailable: Boolean(invalidCheck.storageUnavailable),
      message: 'Too many invalid verification attempts. Please wait before trying again.'
    });
  }

  const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
  if (!isValidHexToken(rawToken)) {
    const invHit = await consumeRateLimit({
      scope: 'verify_invalid_ip',
      id: ipHash,
      limit: 8,
      windowMs: 15 * 60 * 1000,
      blockDurationMs: 15 * 60 * 1000,
      syncEvery: 1,
      failClosed: true,
      endpoint: '/api/auth/verify-email'
    });
    if (!invHit.allowed) {
      if (!invHit.storageUnavailable) {
        await logRateLimitViolation({
          endpoint: '/api/auth/verify-email',
          method: 'POST',
          ipHash,
          scope: 'verify_invalid_ip',
          retryAfterSeconds: invHit.retryAfterSeconds,
          eventType: 'verification_invalid_token_abuse'
        });
      }
      return sendRateLimitResponse(res, {
        retryAfterSeconds: invHit.retryAfterSeconds,
        limit: invHit.limit,
        remaining: 0,
        storageUnavailable: Boolean(invHit.storageUnavailable),
        message: 'Too many invalid verification attempts. Please wait before trying again.'
      });
    }
    return res.status(400).json({
      success: false,
      invalid: true,
      code: 'TOKEN_INVALID',
      message: 'Invalid verification link.'
    });
  }

  if (typeof Student.ensureEmailUniqueIndex === 'function') {
    await Student.ensureEmailUniqueIndex();
  }

  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const pendingFilter = {
    verificationTokenHash: tokenHash,
    usedAt: null,
    tokenExpiresAt: { $gt: now }
  };

  let activation = null;
  const canTryTransaction =
    typeof mongoose.startSession === 'function' &&
    mongoose.connection &&
    mongoose.connection.readyState === 1 &&
    mongoose.connection.client &&
    typeof mongoose.connection.client.startSession === 'function';

  if (canTryTransaction) {
    let session = null;
    try {
      session = await mongoose.startSession();
      await session.withTransaction(async () => {
        activation = await activatePendingStudent({ pendingFilter, tokenHash, now, session });
        if (activation.status === 'CONFLICT') {
          const err = new Error('Student conflict during verification');
          err.isConflict = true;
          throw err;
        }
      });
    } catch (txErr) {
      if (txErr && txErr.isConflict) {
        return res.status(409).json({
          success: false,
          alreadyUsed: true,
          message: 'An account with this Enrollment Number (USN) or email already exists. Please log in.'
        });
      }
      if (txErr && txErr.code === 11000) {
        return res.status(409).json({
          success: false,
          alreadyUsed: true,
          message: 'This student account has already been verified and created. Please log in.'
        });
      }
      if (isUnsupportedTransactionError(txErr)) {
        // Standalone / mock fallback below
        activation = null;
      } else {
        // Real transaction failure aborted cleanly (token remains unconsumed & recoverable!)
        throw txErr;
      }
    } finally {
      if (session) {
        await session.endSession().catch(() => {});
      }
    }
  }

  // Recoverable concurrency-safe non-transaction path (standalone MongoDB or test harness)
  if (!activation) {
    let claimedRef = null;
    try {
      const findClaimed = await PendingRegistration.findOneAndUpdate(
        pendingFilter,
        { $set: { usedAt: now } },
        { returnDocument: 'before' }
      ).select('+passwordHash');

      if (!findClaimed) {
        activation = { status: 'NOT_CLAIMED' };
      } else {
        claimedRef = findClaimed;
        const conflictingStudent = await Student.findOne({
          $or: [
            { usn: findClaimed.usn },
            { email: findClaimed.email },
            { recoveryEmail: findClaimed.email }
          ]
        }).select('usn').lean();

        if (conflictingStudent) {
          await PendingRegistration.updateOne(
            { _id: findClaimed._id },
            { $set: { expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000) } }
          ).catch(() => {});
          return res.status(409).json({
            success: false,
            alreadyUsed: true,
            message: 'An account with this Enrollment Number (USN) or email already exists. Please log in.'
          });
        }

        const createdStudent = await Student.create({
          name: findClaimed.name,
          usn: findClaimed.usn,
          email: findClaimed.email,
          recoveryEmail: findClaimed.email,
          emailVerified: true,
          password: findClaimed.passwordHash,
          currentSemester: 3,
          activeSemesterId: '3',
          semesterPreferenceSet: false,
          theme: 'dark',
          themePreferenceSet: false,
          semesters: JSON.parse(JSON.stringify(DEFAULT_SEMESTERS)),
          history: [{
            timestamp: new Date().toLocaleString('en-IN'),
            text: `Account registered and email verified: ${findClaimed.email}`
          }],
          tasks: []
        });

        await PendingRegistration.updateOne(
          { _id: findClaimed._id },
          { $set: { expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000) } }
        ).catch(() => {});

        activation = { status: 'CREATED', createdStudent, claimed: findClaimed };
      }
    } catch (fallbackErr) {
      if (fallbackErr && fallbackErr.code === 11000) {
        return res.status(409).json({
          success: false,
          alreadyUsed: true,
          message: 'This student account has already been verified and created. Please log in.'
        });
      }
      if (claimedRef && claimedRef._id) {
        // Recover pending token so transient failure/connection drop never leaves an unusable registration!
        await PendingRegistration.updateOne(
          { _id: claimedRef._id, verificationTokenHash: tokenHash },
          { $set: { usedAt: null } }
        ).catch(() => {});
      }
      throw fallbackErr;
    }
  }

  if (activation.status === 'NOT_CLAIMED') {
    const existingPending = await PendingRegistration.findOne({ verificationTokenHash: tokenHash })
      .select('usedAt tokenExpiresAt')
      .lean();

    if (existingPending) {
      if (existingPending.usedAt) {
        return res.status(400).json({
          success: false,
          alreadyUsed: true,
          code: 'TOKEN_USED',
          message: 'This verification link has already been used. Please log in to your account.'
        });
      }
      if (new Date(existingPending.tokenExpiresAt) <= now) {
        return res.status(400).json({
          success: false,
          expired: true,
          code: 'TOKEN_EXPIRED',
          message: 'This verification link has expired (valid for 30 minutes). Please request a new verification email.'
        });
      }
    }

    // Backward-compatible check for existing student recovery-email verification
    const recoveryStudent = await Student.findOne({
      emailVerificationToken: { $in: [tokenHash, rawToken] }
    }).select('+emailVerificationToken +emailVerificationExpires');

    if (recoveryStudent) {
      if (recoveryStudent.emailVerificationExpires && new Date(recoveryStudent.emailVerificationExpires) <= now) {
        return res.status(400).json({
          success: false,
          expired: true,
          code: 'TOKEN_EXPIRED',
          message: 'This verification link has expired. Please request a new verification email.'
        });
      }
      recoveryStudent.emailVerified = true;
      recoveryStudent.emailVerificationToken = undefined;
      recoveryStudent.emailVerificationExpires = undefined;
      recoveryStudent.history.unshift({
        timestamp: new Date().toLocaleString('en-IN'),
        text: `Email address verified: ${recoveryStudent.email}`
      });
      await recoveryStudent.save();
      await recordStudentActivity({
        studentId: recoveryStudent._id,
        usn: recoveryStudent.usn,
        eventType: 'email_verified',
        category: 'email',
        status: 'success',
        summary: 'Student verified their recovery email address',
        req,
        correlationId
      });
      return res.status(200).json({
        success: true,
        verified: true,
        usn: recoveryStudent.usn,
        message: 'Email verified successfully! You can now log in.'
      });
    }

    const invHit = await consumeRateLimit({
      scope: 'verify_invalid_ip',
      id: ipHash,
      limit: 8,
      windowMs: 15 * 60 * 1000,
      blockDurationMs: 15 * 60 * 1000,
      syncEvery: 1,
      failClosed: true,
      endpoint: '/api/auth/verify-email'
    });
    await recordSystemEvent({
      category: 'security',
      severity: 'warn',
      eventType: 'verification_invalid_token',
      endpoint: '/api/auth/verify-email',
      method: 'POST',
      statusCode: invHit.allowed ? 400 : 429,
      message: 'Verification attempted with invalid or unrecognized token',
      correlationId,
      metadata: { ipHash }
    });
    if (!invHit.allowed) {
      return sendRateLimitResponse(res, {
        retryAfterSeconds: invHit.retryAfterSeconds,
        limit: invHit.limit,
        remaining: 0,
        storageUnavailable: Boolean(invHit.storageUnavailable),
        message: 'Too many invalid verification attempts. Please wait before trying again.'
      });
    }
    return res.status(400).json({
      success: false,
      invalid: true,
      code: 'TOKEN_INVALID',
      message: 'This verification link is invalid or has already expired.'
    });
  }

  const createdStudent = activation.createdStudent;
  const device = parseDeviceInfo(req);
  await Promise.all([
    upsertStudentTrackingStats({
      usn: createdStudent.usn,
      set: { lastActivityAt: now },
      device,
      eventLabel: 'email_verified'
    }),
    recordStudentActivity({
      studentId: createdStudent._id,
      usn: createdStudent.usn,
      eventType: 'email_verified',
      category: 'email',
      status: 'success',
      summary: 'Email verified and new student account created',
      req,
      correlationId
    }),
    recordSystemEvent({
      category: 'auth',
      severity: 'info',
      eventType: 'student_register_verified',
      endpoint: '/api/auth/verify-email',
      method: 'POST',
      statusCode: 200,
      usn: createdStudent.usn,
      message: `Verified email and created student account for ${createdStudent.usn}`,
      correlationId
    }),
    recordApiMetric({
      endpoint: '/api/auth/verify-email',
      method: 'POST',
      statusCode: 200,
      latencyMs: Date.now() - startedAt,
      usn: createdStudent.usn,
      correlationId
    })
  ]);

  return res.status(200).json({
    success: true,
    verified: true,
    usn: createdStudent.usn,
    message: 'Email verified successfully! Your SCFC StudentOS account has been created. You can now log in.'
  });
}

module.exports = async function handler(req, res) {
  applyApiSecurityHeaders(res);
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Session-Token');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const startedAt = Date.now();
  const correlationId = createCorrelationId();
  const clientIp = extractClientIp(req);
  const ipHash = hashRateLimitId(clientIp);

  try {
    if (!sanitizeQueryInput(req)) {
      return res.status(400).json({ success: false, message: 'Invalid query parameters.' });
    }

    await connectDB();

    // Scanner-safe GET: NEVER consumes token or creates account!
    if (req.method === 'GET') {
      const ipLimit = await consumeRateLimit({
        scope: 'verify_get_ip',
        id: ipHash,
        limit: 30,
        windowMs: 60 * 1000,
        syncEvery: 1
      });
      if (!ipLimit.allowed) {
        return sendRateLimitResponse(res, {
          retryAfterSeconds: ipLimit.retryAfterSeconds,
          limit: ipLimit.limit,
          remaining: 0,
          message: 'Too many requests. Please wait a moment.'
        });
      }

      const rawToken = typeof (req.query && req.query.token) === 'string' ? req.query.token.trim() : '';
      const wantsJson =
        (req.query && (req.query.format === 'json' || req.query.mode === 'check')) ||
        String(req.headers.accept || '').includes('application/json');

      if (!wantsJson) {
        if (!rawToken) {
          return res.redirect('/verify-email?invalid=1');
        }
        // Redirect with token in URL fragment (#token=...) so subsequent requests never transmit token in query string
        return res.redirect(`/verify-email#token=${encodeURIComponent(rawToken)}`);
      }

      if (!isValidHexToken(rawToken)) {
        return res.status(400).json({
          success: false,
          valid: false,
          invalid: true,
          requiresPostConfirmation: true,
          message: 'Invalid verification link.'
        });
      }

      const tokenHash = hashToken(rawToken);
      const now = new Date();
      const pending = await PendingRegistration.findOne({ verificationTokenHash: tokenHash })
        .select('usn email usedAt tokenExpiresAt')
        .lean();

      if (pending) {
        if (pending.usedAt) {
          return res.status(200).json({
            success: false,
            valid: false,
            alreadyUsed: true,
            requiresPostConfirmation: true,
            message: 'This verification link has already been used. Please log in.'
          });
        }
        if (new Date(pending.tokenExpiresAt) <= now) {
          return res.status(200).json({
            success: false,
            valid: false,
            expired: true,
            maskedEmail: maskEmail(pending.email),
            requiresPostConfirmation: true,
            message: 'This verification link has expired. Please request a new verification email.'
          });
        }
        return res.status(200).json({
          success: true,
          valid: true,
          requiresPostConfirmation: true,
          maskedEmail: maskEmail(pending.email),
          message: 'Click Verify My Email to complete registration.'
        });
      }

      const recoveryStudent = await Student.findOne({
        emailVerificationToken: { $in: [tokenHash, rawToken] }
      }).select('email emailVerificationExpires').lean();

      if (recoveryStudent) {
        const isExpired = recoveryStudent.emailVerificationExpires && new Date(recoveryStudent.emailVerificationExpires) <= now;
        return res.status(200).json({
          success: !isExpired,
          valid: !isExpired,
          expired: Boolean(isExpired),
          requiresPostConfirmation: true,
          maskedEmail: maskEmail(recoveryStudent.email),
          message: isExpired ? 'This verification link has expired.' : 'Click Verify My Email to verify your email address.'
        });
      }

      return res.status(200).json({
        success: false,
        valid: false,
        invalid: true,
        requiresPostConfirmation: true,
        message: 'Invalid verification link.'
      });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, message: 'Method Not Allowed' });
    }

    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const rawUrl = String(req.originalUrl || req.url || '').split('?')[0];
    const queryAction = req.query && typeof req.query.action === 'string' ? req.query.action.toLowerCase() : '';
    const bodyAction = typeof body.action === 'string' ? body.action.toLowerCase() : '';
    const isResend = rawUrl.endsWith('/resend-verification') || queryAction === 'resend' || bodyAction === 'resend';

    if (isResend) {
      return await handleResendVerification(req, res, body, ipHash, correlationId, startedAt);
    }

    return await handleVerifyTokenPost(req, res, body, ipHash, correlationId, startedAt);
  } catch (error) {
    console.error('Verify email API error:', error && error.message);
    return handleSafeApiError(res, error, 'Server error during email verification.');
  }
};
