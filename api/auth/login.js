const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const bcrypt = require('bcryptjs');
const { createSessionToken, sanitizeStudent } = require('../../lib/auth-session');
const {
  createCorrelationId,
  parseDeviceInfo,
  upsertStudentTrackingStats,
  recordStudentActivity,
  recordSystemEvent,
  recordApiMetric
} = require('../../lib/telemetry');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Session-Token');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method Not Allowed' });
  }

  const startedAt = Date.now();
  const correlationId = createCorrelationId();
  try {
    await connectDB();

    const body = typeof req.body === 'string' ? (req.body ? JSON.parse(req.body) : {}) : (req.body || {});
    const { usn, password } = body;

    if (!usn || !password) {
      return res.status(400).json({ success: false, message: 'Please enter both USN and Password.' });
    }

    const cleanUsn = usn.trim().toUpperCase();
    const device = parseDeviceInfo(req);
    const now = new Date();

    // Retrieve hashed password explicitly
    const student = await Student.findOne({ usn: cleanUsn }).select('+password');
    if (!student) {
      await recordSystemEvent({
        category: 'auth',
        severity: 'warn',
        eventType: 'login_unknown_usn',
        endpoint: '/api/auth/login',
        method: 'POST',
        statusCode: 400,
        usn: cleanUsn,
        message: `Login attempt for unknown USN: ${cleanUsn}`,
        correlationId
      });
      return res.status(400).json({ success: false, message: 'Invalid USN or Password.' });
    }

    // If password is not set, prompt migration
    if (!student.password) {
      return res.json({ success: false, migrationRequired: true, message: 'Your account needs to be secured. Please create a password.' });
    }

    const match = await bcrypt.compare(password, student.password || '');
    if (!match) {
      await Promise.all([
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
          req,
          correlationId
        }),
        recordSystemEvent({
          category: 'auth',
          severity: 'warn',
          eventType: 'login_failed',
          endpoint: '/api/auth/login',
          method: 'POST',
          statusCode: 400,
          usn: cleanUsn,
          message: `Failed login attempt for ${cleanUsn}`,
          correlationId
        }),
        recordApiMetric({
          endpoint: '/api/auth/login',
          method: 'POST',
          statusCode: 400,
          latencyMs: Date.now() - startedAt,
          usn: cleanUsn,
          correlationId
        })
      ]);
      return res.status(400).json({ success: false, incorrectPassword: true, message: 'The password you entered is incorrect.' });
    }

    await Promise.all([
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
    if (error instanceof SyntaxError) {
      return res.status(400).json({ success: false, message: 'Invalid JSON request body.' });
    }
    console.error('Login error:', error);
    return res.status(500).json({ success: false, message: 'Server error during login. Please try again.' });
  }
};
