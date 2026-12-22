const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const bcrypt = require('bcryptjs');
const {
  parseDeviceInfo,
  upsertStudentTrackingStats,
  recordStudentActivity,
  recordSystemEvent
} = require('../../lib/telemetry');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method Not Allowed' });
  }

  try {
    await connectDB();

    const body = typeof req.body === 'string' ? (req.body ? JSON.parse(req.body) : {}) : (req.body || {});
    const { usn, password, confirmPassword } = body;

    if (!usn || !password || !confirmPassword) {
      return res.status(400).json({ success: false, message: 'All fields are required.' });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Password and Confirm Password must match.' });
    }

    if (password.length < 8) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters.' });
    }

    const cleanUsn = usn.trim().toUpperCase();
    const student = await Student.findOne({ usn: cleanUsn }).select('+password');
    if (!student) {
      return res.status(400).json({ success: false, message: 'Invalid request.' });
    }

    if (student.password) {
      return res.status(400).json({ success: false, message: 'Password already set. Please login.' });
    }

    const hashed = await bcrypt.hash(password, 10);
    await Student.updateOne({ usn: cleanUsn }, { $set: { password: hashed } });
    const now = new Date();
    await Promise.all([
      upsertStudentTrackingStats({
        usn: cleanUsn,
        inc: { passwordChangeCount: 1 },
        set: { lastPasswordResetAt: now, lastActivityAt: now },
        device: parseDeviceInfo(req),
        eventLabel: 'password_setup'
      }),
      recordStudentActivity({
        studentId: student._id,
        usn: cleanUsn,
        eventType: 'password_setup',
        category: 'password',
        status: 'success',
        summary: 'Account password initialized via setup migration',
        req
      }),
      recordSystemEvent({
        category: 'auth',
        severity: 'info',
        eventType: 'password_setup',
        endpoint: '/api/auth/setup-password',
        method: 'POST',
        statusCode: 200,
        usn: cleanUsn,
        message: `Password setup completed for ${cleanUsn}`
      })
    ]);

    return res.json({ success: true, message: 'Password created successfully.' });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return res.status(400).json({ success: false, message: 'Invalid JSON request body.' });
    }
    console.error('Setup password error:', error);
    return res.status(500).json({ success: false, message: 'Server error during password setup.' });
  }
};
