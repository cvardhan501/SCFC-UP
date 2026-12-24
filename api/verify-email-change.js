const crypto = require('crypto');
const connectDB = require('../lib/mongodb');
const Student = require('../models/Student');
const { recordStudentActivity, upsertStudentTrackingStats, parseDeviceInfo } = require('../lib/telemetry');
const { applyApiSecurityHeaders, sanitizeQueryInput } = require('../lib/request-security');
const { extractClientIp, hashRateLimitId, consumeRateLimit, sendRateLimitResponse } = require('../lib/rate-limit');

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

module.exports = async function handler(req, res) {
  applyApiSecurityHeaders(res);
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    if (!sanitizeQueryInput(req)) {
      return res.redirect('/?emailChanged=false');
    }

    await connectDB();

    const ipHash = hashRateLimitId(extractClientIp(req));
    const ipLimit = await consumeRateLimit({
      scope: 'verify_email_change_ip',
      id: ipHash,
      limit: 15,
      windowMs: 15 * 60 * 1000
    });
    if (!ipLimit.allowed) {
      return sendRateLimitResponse(res, {
        retryAfterSeconds: ipLimit.retryAfterSeconds,
        limit: ipLimit.limit,
        remaining: 0,
        message: 'Too many requests. Please wait before trying again.'
      });
    }

    const token = req.query && typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!token) {
      return res.redirect('/?emailChanged=false');
    }

    const tokenHash = hashToken(token);
    const student = await Student.findOne({
      pendingEmailToken: { $in: [tokenHash, token] },
      $or: [{ pendingEmailExpires: null }, { pendingEmailExpires: { $exists: false } }, { pendingEmailExpires: { $gt: new Date() } }]
    });

    if (!student || !student.pendingEmail) {
      return res.redirect('/?emailChanged=false');
    }

    const oldEmail = student.email;
    const newEmail = student.pendingEmail;

    student.email = newEmail;
    student.emailVerified = true;
    student.pendingEmail = undefined;
    student.pendingEmailToken = undefined;
    student.pendingEmailExpires = undefined;

    student.history.unshift({
      timestamp: new Date().toLocaleString('en-IN'),
      text: `Email address changed from ${oldEmail || 'N/A'} to ${newEmail} (Verified)`
    });

    await student.save();
    await Promise.all([
      upsertStudentTrackingStats({ usn: student.usn, set: { lastProfileUpdateAt: new Date() }, device: parseDeviceInfo(req), eventLabel: 'email_changed' }),
      recordStudentActivity({
        studentId: student._id,
        usn: student.usn,
        eventType: 'email_changed',
        category: 'email',
        status: 'success',
        summary: 'Verified and completed email address change',
        req
      })
    ]);

    return res.redirect('/?emailChanged=true');
  } catch (error) {
    console.error('Verify email change API error:', error && error.message);
    return res.redirect('/?emailChanged=false');
  }
};
