// Legacy code removed. Active server implementation follows below.
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
require('dotenv').config();

const bcrypt = require('bcryptjs');
const { sendPasswordResetEmail, sendVerificationEmail, sendChangeEmailVerification } = require('./lib/email');
const { createSessionToken, authorizeStudentAccess, sanitizeStudent } = require('./lib/auth-session');
const handleOpenElectives = require('./lib/open-electives-handler');
const { validateNptelCourseList, applyNptelAction } = require('./lib/nptel');
const { handleAdminRequest } = require('./lib/admin-handler');
const { handleTelemetryRequest } = require('./lib/telemetry-handler');
const { startCampaignScheduler } = require('./lib/campaign-worker');
const { getStudentDashboardNotifications, applyStudentNotificationAction } = require('./lib/student-notifications');
const {
  createCorrelationId,
  parseDeviceInfo,
  upsertStudentTrackingStats,
  touchStudentActivity,
  recordStudentActivity,
  recordSystemEvent,
  recordApiMetric
} = require('./lib/telemetry');

// In-memory rate limiting for forgot password requests (cooldown tracking)
const forgotPasswordCooldowns = new Map();

function isRateLimited(key, maxAttempts = 3, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const record = forgotPasswordCooldowns.get(key) || { attempts: 0, firstAttempt: now };

  if (now - record.firstAttempt > windowMs) {
    forgotPasswordCooldowns.set(key, { attempts: 1, firstAttempt: now });
    return false;
  }

  if (record.attempts >= maxAttempts) {
    return true;
  }

  record.attempts += 1;
  forgotPasswordCooldowns.set(key, record);
  return false;
}

const app = express();
const PORT = process.env.PORT || 3000;

// Use MongoDB Atlas only. Ensure dotenv is loaded above before reading env.
const MONGODB_URI = process.env.MONGODB_URI;
if (!MONGODB_URI) {
  console.error('❌ MONGODB_URI environment variable is not configured.');
  process.exit(1);
}
console.log('Using MongoDB Atlas');

// Middleware
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ success: false, message: 'Invalid JSON request body.' });
  }
  return next(err);
});

// Safe API telemetry middleware (non-blocking latency & status recording; skips polling views)
app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/telemetry/') || req.path === '/admin/site-monitoring' || req.path === '/admin/errors' || req.path === '/admin/logs') {
    return next();
  }
  const startedAt = Date.now();
  const correlationId = createCorrelationId();
  res.on('finish', () => {
    const statusCode = res.statusCode || 200;
    recordApiMetric({
      endpoint: req.originalUrl || req.url,
      method: req.method,
      statusCode,
      latencyMs: Date.now() - startedAt,
      correlationId
    }).catch(() => {});
  });
  next();
});

// Admin Panel API & Telemetry Beacon routes
app.all(['/api/admin', '/api/admin/*'], handleAdminRequest);
app.post('/api/telemetry/:action', handleTelemetryRequest);

// Google OAuth setup & callback routes (registered before express.static to prevent directory redirects/falling through)
const googleAuthHandler = require('./api/auth/google');
app.get(['/api/auth/google', '/api/auth/google/'], googleAuthHandler);
app.get(['/api/auth/google/callback', '/api/auth/google/callback/'], googleAuthHandler);

// Global Open Elective Course Catalogue & Student Registration routes
app.all(['/api/open-electives', '/api/open-electives/:action'], handleOpenElectives);

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(path.join(__dirname)));

app.get('/favicon.ico', (req, res) => {
  res.sendFile(path.join(__dirname, 'favicon.svg'));
});

// Use centralized Student model to keep schema in one place (models/Student.js)
const Student = require('./models/Student');
const dns = require('dns');

function buildStandardAtlasUri(srvUri, srvRecords) {
  const parsed = new URL(srvUri);
  if (parsed.protocol !== 'mongodb+srv:') {
    throw new Error('Only mongodb+srv:// URIs can be converted to standard Atlas URIs.');
  }

  const auth = parsed.username
    ? `${encodeURIComponent(parsed.username)}${parsed.password ? `:${encodeURIComponent(parsed.password)}` : ''}@`
    : '';

  const database = parsed.pathname ? parsed.pathname.slice(1) : '';
  const queryParams = new URLSearchParams(parsed.searchParams);
  if (!queryParams.has('tls') && !queryParams.has('ssl')) {
    queryParams.set('tls', 'true');
  }
  if (!queryParams.has('retryWrites')) {
    queryParams.set('retryWrites', 'true');
  }
  if (!queryParams.has('w')) {
    queryParams.set('w', 'majority');
  }
  const query = queryParams.toString();
  const hosts = srvRecords.map(record => `${record.name}:${record.port}`).join(',');

  let standardUri = `mongodb://${auth}${hosts}`;
  if (database) standardUri += `/${database}`;
  if (query) standardUri += `?${query}`;
  return standardUri;
}

async function resolveAtlasSrv(srvHost) {
  const srvName = `_mongodb._tcp.${srvHost}`;
  try {
    return await dns.promises.resolveSrv(srvName);
  } catch (err) {
    if (err && err.code === 'ECONNREFUSED') {
      dns.setServers(['8.8.8.8', '1.1.1.1']);
      return await dns.promises.resolveSrv(srvName);
    }
    throw err;
  }
}

// ==========================================
// DATABASE CONNECTION (with automatic non-SRV retry)
// ==========================================
(async function connectToAtlas() {
  try {
    await mongoose.connect(MONGODB_URI);
    console.log('✅ Connected to MongoDB Atlas');
  } catch (err) {
    if (MONGODB_URI.startsWith('mongodb+srv://')) {
      try {
        const parsed = new URL(MONGODB_URI.replace('mongodb+srv://', 'mongodb://'));
        const host = parsed.hostname;
        const srvRecords = await resolveAtlasSrv(host);
        const standardUri = buildStandardAtlasUri(MONGODB_URI, srvRecords);
        console.warn('Original SRV connection failed. Retrying using a non-SRV Atlas connection string...');
        await mongoose.connect(standardUri);
        console.log('✅ Connected to MongoDB Atlas using non-SRV connection string');
        return;
      } catch (fallbackErr) {
        console.error('Non-SRV Atlas fallback connection error:');
        console.error(fallbackErr);
      }
    }

    console.error('MongoDB connection error:');
    console.error(err);
    process.exit(1);
  }
})();

// ==========================================
// REGISTER ENDPOINT (NOW WITH EMAIL REQUIREMENT)
// ==========================================
app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, usn, email, password, confirmPassword } = req.body;

    if (!name || !usn || !email || !password || !confirmPassword) {
      return res.status(400).json({ success: false, message: 'All fields (Name, USN, Email, Password) are required.' });
    }

    const cleanUsn = usn.trim().toUpperCase();
    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();

    // Validate Email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanEmail)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Password and Confirm Password must match.' });
    }

    if (password.length < 8) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters.' });
    }

    // Check existing USN or Email
    const existingUSN = await Student.findOne({ usn: cleanUsn });
    if (existingUSN) {
      return res.status(400).json({ success: false, message: 'This Enrollment Number (USN) is already registered. Please Login.' });
    }

    const existingEmail = await Student.findOne({ email: cleanEmail });
    if (existingEmail) {
      return res.status(400).json({ success: false, message: 'This email address is already registered to another account.' });
    }

    const initialSemesters = {
      "1": [], "2": [], "3": [], "4": [],
      "5": [], "6": [], "7": [], "8": []
    };

    const hashed = await bcrypt.hash(password, 10);
    const verificationToken = crypto.randomBytes(32).toString('hex');

    const newStudent = new Student({
      name: cleanName,
      usn: cleanUsn,
      email: cleanEmail,
      recoveryEmail: cleanEmail,
      emailVerified: false,
      emailVerificationToken: verificationToken,
      password: hashed,
      currentSemester: 3,
      semesterPreferenceSet: false,
      theme: 'dark',
      themePreferenceSet: false,
      semesters: initialSemesters,
      history: [],
      tasks: []
    });

    await newStudent.save();
    console.log(`Registered new student: ${cleanUsn} (${cleanEmail})`);
    const regNow = new Date();
    const regDevice = parseDeviceInfo(req);
    await Promise.all([
      upsertStudentTrackingStats({ usn: cleanUsn, inc: { loginCount: 1 }, set: { firstLoginAt: regNow, lastLoginAt: regNow, lastActivityAt: regNow }, device: regDevice, eventLabel: 'register' }),
      recordStudentActivity({ studentId: newStudent._id, usn: cleanUsn, eventType: 'register', category: 'auth', status: 'success', summary: 'Student account registered and initial session created', req }),
      recordSystemEvent({ category: 'auth', severity: 'info', eventType: 'student_register', endpoint: '/api/auth/register', method: 'POST', statusCode: 201, usn: cleanUsn, message: `New student registered: ${cleanUsn}` })
    ]);

    // Send verification email asynchronously via Resend
    sendVerificationEmail({
      toEmail: cleanEmail,
      name: cleanName,
      usn: cleanUsn,
      token: verificationToken
    }).catch(err => console.error('Verification email error:', err));

    const token = createSessionToken(newStudent.usn);
    const sanitizedObj = sanitizeStudent(newStudent);

    return res.status(201).json({
      success: true,
      message: 'Registration successful. A verification email has been sent to your inbox.',
      token,
      sessionToken: token,
      student: sanitizedObj
    });
  } catch (error) {
    console.error('Registration error:', error);
    if (error.code === 11000) {
      return res.status(400).json({ success: false, message: 'This USN or Email is already registered.' });
    }
    return res.status(500).json({ success: false, message: 'Server error during registration.' });
  }
});

// ==========================================
// LOGIN ENDPOINT
// ==========================================
app.post('/api/auth/login', async (req, res) => {
  try {
    const { usn, password } = req.body;
    if (!usn || !password) {
      return res.status(400).json({ success: false, message: 'Invalid USN or Password.' });
    }

    const cleanUsn = usn.trim().toUpperCase();

    // Retrieve hashed password explicitly
    const student = await Student.findOne({ usn: cleanUsn }).select('+password');

    if (!student) {
      return res.status(400).json({ success: false, message: 'Invalid USN or Password.' });
    }

    // If password is not set, require migration
    if (!student.password) {
      return res.json({ success: false, migrationRequired: true, message: 'Your account needs to be secured. Please create a password.' });
    }

    const passwordMatch = await bcrypt.compare(password, student.password || '');
    const loginNow = new Date();
    const loginDevice = parseDeviceInfo(req);
    if (!passwordMatch) {
      await Promise.all([
        upsertStudentTrackingStats({ usn: cleanUsn, inc: { failedLoginCount: 1 }, set: { lastFailedLoginAt: loginNow }, device: loginDevice, eventLabel: 'login_failed' }),
        recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'login_failed', category: 'auth', status: 'failed', severity: 'warn', summary: 'Failed login attempt (incorrect password)', req }),
        recordSystemEvent({ category: 'auth', severity: 'warn', eventType: 'login_failed', endpoint: '/api/auth/login', method: 'POST', statusCode: 400, usn: cleanUsn, message: `Failed login attempt for ${cleanUsn}` })
      ]);
      return res.status(400).json({ success: false, incorrectPassword: true, message: 'The password you entered is incorrect.' });
    }

    console.log(`User logged in: ${cleanUsn}`);
    if (student.email && !student.recoveryEmail) {
      student.recoveryEmail = student.email;
      await student.save();
    }
    await Promise.all([
      upsertStudentTrackingStats({ usn: cleanUsn, inc: { loginCount: 1 }, set: { lastLoginAt: loginNow, lastActivityAt: loginNow }, device: loginDevice, eventLabel: 'login_success' }),
      recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'login_success', category: 'auth', status: 'success', summary: 'Student logged in successfully', req })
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

    // Flag if existing account lacks an email
    if (!student.email) {
      responsePayload.emailRequired = true;
    }

    return res.json(responsePayload);
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ success: false, message: 'Server error during login.' });
  }
});

// ==========================================
// PASSWORD SETUP / MIGRATION ENDPOINT
// ==========================================
app.post('/api/auth/setup-password', async (req, res) => {
  try {
    const { usn, password, confirmPassword } = req.body;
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
    await Promise.all([
      upsertStudentTrackingStats({ usn: cleanUsn, inc: { passwordChangeCount: 1 }, set: { lastPasswordResetAt: new Date(), lastActivityAt: new Date() }, device: parseDeviceInfo(req), eventLabel: 'password_setup' }),
      recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'password_setup', category: 'password', status: 'success', summary: 'Account password initialized via setup migration', req })
    ]);

    return res.json({ success: true, message: 'Password created successfully.' });
  } catch (error) {
    console.error('Setup password error:', error);
    return res.status(500).json({ success: false, message: 'Server error during password setup.' });
  }
});

// ==========================================
// ADD RECOVERY EMAIL (FOR EXISTING USERS WITHOUT EMAIL)
// ==========================================
app.post('/api/auth/add-recovery-email', async (req, res) => {
  try {
    const { usn, email } = req.body;
    if (!usn || !email) {
      return res.status(400).json({ success: false, message: 'USN and Email Address are required.' });
    }

    const cleanUsn = usn.trim().toUpperCase();
    const cleanEmail = email.trim().toLowerCase();

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanEmail)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }

    const existingStudentWithEmail = await Student.findOne({ email: cleanEmail, usn: { $ne: cleanUsn } });
    if (existingStudentWithEmail) {
      return res.status(400).json({ success: false, message: 'This email is already linked to another account.' });
    }

    const student = await Student.findOne({ usn: cleanUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student account not found.' });
    }

    const verificationToken = crypto.randomBytes(32).toString('hex');
    student.recoveryEmail = cleanEmail;
    if (!student.email) {
      student.email = cleanEmail;
    }
    student.emailVerified = false;
    student.emailVerificationToken = verificationToken;
    await student.save();

    console.log(`Added recovery email for existing account ${cleanUsn}: ${cleanEmail}`);

    sendVerificationEmail({
      toEmail: cleanEmail,
      name: student.name,
      usn: student.usn,
      token: verificationToken
    }).catch(err => console.error('Verification email error:', err));

    const updatedObj = student.toObject();
    delete updatedObj.password;

    return res.json({
      success: true,
      message: 'Recovery email updated successfully. A verification email has been sent.',
      student: updatedObj
    });
  } catch (error) {
    console.error('Add recovery email error:', error);
    return res.status(500).json({ success: false, message: 'Failed to update recovery email.' });
  }
});

// ==========================================
// FORGOT PASSWORD ENDPOINT (USN + EMAIL MATCHING / NO EMAIL RECOVERY)
// ==========================================
app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const { usn, email, isNoEmailSet } = req.body;
    if (!usn) {
      return res.status(400).json({ success: false, message: 'Enrollment number is required.' });
    }

    const cleanUsn = usn.trim().toUpperCase();
    const cleanEmail = email ? email.trim().toLowerCase() : '';

    // Server-side rate limiting per IP / USN
    const clientIp = req.ip || req.headers['x-forwarded-for'] || 'unknown';
    const rateLimitKey = `${clientIp}_${cleanUsn}`;

    if (isRateLimited(rateLimitKey, 3, 15 * 60 * 1000)) {
      return res.status(429).json({
        success: false,
        message: 'Too many reset requests. Please wait 15 minutes before trying again.'
      });
    }

    // 1. FIRST, FIND THE STUDENT BY USN
    const student = await Student.findOne({ usn: cleanUsn });

    // CASE 1 — USN DOES NOT EXIST
    if (!student) {
      console.log(`Forgot password attempt for non-existent USN: ${cleanUsn}`);
      return res.status(400).json({
        success: false,
        match: false,
        message: 'Invalid details. The enrollment number and registered email do not match any SCFC account.'
      });
    }

    const storedEmail = (student.email || student.recoveryEmail || '').trim().toLowerCase();
    const hasEmail = storedEmail.length > 0;

    // IF SUBMITTING NEW EMAIL FOR NO-EMAIL ACCOUNT
    if (isNoEmailSet) {
      if (hasEmail) {
        return res.status(400).json({
          success: false,
          message: 'This account already has a registered recovery email.'
        });
      }
      if (!cleanEmail) {
        return res.status(400).json({
          success: false,
          message: 'Please enter a valid email address.'
        });
      }

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(cleanEmail)) {
        return res.status(400).json({
          success: false,
          message: 'Please enter a valid email address.'
        });
      }

      // Check if email is already linked to another student account
      const existingAccount = await Student.findOne({
        $or: [
          { email: cleanEmail },
          { recoveryEmail: cleanEmail }
        ],
        usn: { $ne: cleanUsn }
      });

      if (existingAccount) {
        return res.status(400).json({
          success: false,
          message: 'This email address is already linked to another student account.'
        });
      }

      const resetToken = crypto.randomBytes(32).toString('hex');
      const resetExpires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

      student.pendingEmail = cleanEmail;
      student.resetPasswordToken = resetToken;
      student.resetPasswordExpires = resetExpires;
      await student.save();

      console.log(`Generated reset token with pending email for ${cleanUsn} (${cleanEmail})`);

      const emailResult = await sendPasswordResetEmail({
        toEmail: cleanEmail,
        name: student.name,
        usn: student.usn,
        token: resetToken
      });

      if (!emailResult.success) {
        console.error(`❌ Failed to send password reset email to ${cleanUsn}:`, emailResult.error);
        return res.status(500).json({
          success: false,
          message: emailResult.error || 'Unable to send reset email right now. Please try again later.'
        });
      }

      return res.json({
        success: true,
        message: 'Password reset link sent successfully! Please check your email inbox to verify and reset your password.'
      });
    }

    // CASE 3 — USN EXISTS BUT DATABASE HAS NO EMAIL
    if (!hasEmail) {
      console.log(`Forgot password attempt for USN with no email: ${cleanUsn}`);
      return res.json({
        success: false,
        noEmail: true,
        usn: student.usn,
        message: 'No recovery email found.'
      });
    }

    // CASE 2 — USN EXISTS AND DATABASE ALREADY HAS AN EMAIL
    if (!cleanEmail || cleanEmail !== storedEmail) {
      console.log(`Forgot password email mismatch attempt for USN: ${cleanUsn}, Email: ${cleanEmail}`);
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

    // Email matches -> Continue existing Forgot Password flow normally
    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetExpires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    student.resetPasswordToken = resetToken;
    student.resetPasswordExpires = resetExpires;
    await student.save();

    console.log(`Generated reset token for ${cleanUsn} (${storedEmail})`);

    const emailResult = await sendPasswordResetEmail({
      toEmail: storedEmail,
      name: student.name,
      usn: student.usn,
      token: resetToken
    });

    if (!emailResult.success) {
      console.error(`❌ Failed to send password reset email to ${cleanUsn}:`, emailResult.error);
      await Promise.all([
        upsertStudentTrackingStats({ usn: cleanUsn, inc: { passwordResetRequestCount: 1, failedResetCount: 1 }, device: parseDeviceInfo(req), eventLabel: 'forgot_password_failed' }),
        recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'forgot_password_request', category: 'password', status: 'failed', severity: 'error', summary: 'Password reset requested but email delivery failed', req })
      ]);
      return res.status(500).json({
        success: false,
        match: true,
        message: emailResult.error || 'Unable to send reset email right now. Please try again later.'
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
    console.error('Forgot password endpoint error:', error);
    return res.status(500).json({
      success: false,
      message: 'Server error while processing reset request.'
    });
  }
});

// ==========================================
// RESET PASSWORD ENDPOINT
// ==========================================
app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { token, password, confirmPassword } = req.body;

    if (!token) {
      return res.status(400).json({ success: false, message: 'Password reset token is missing.' });
    }

    if (!password || !confirmPassword) {
      return res.status(400).json({ success: false, message: 'New password and confirm password are required.' });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Passwords do not match.' });
    }

    if (password.length < 8) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters long.' });
    }

    // Retrieve student with matching, unexpired token
    const student = await Student.findOne({
      resetPasswordToken: token,
      resetPasswordExpires: { $gt: new Date() }
    }).select('+resetPasswordToken +resetPasswordExpires +password');

    if (!student) {
      return res.status(400).json({
        success: false,
        expiredOrInvalid: true,
        message: 'This password reset link is invalid or has expired.'
      });
    }

    // Update password hash
    const hashed = await bcrypt.hash(password, 10);
    student.password = hashed;

    if (student.pendingEmail) {
      student.email = student.pendingEmail;
      student.recoveryEmail = student.pendingEmail;
      student.emailVerified = true;
      student.pendingEmail = undefined;
    }

    // Invalidate reset token (single-use)
    student.resetPasswordToken = undefined;
    student.resetPasswordExpires = undefined;

    await student.save();
    console.log(`Password reset successfully for USN: ${student.usn}`);
    await Promise.all([
      upsertStudentTrackingStats({ usn: student.usn, inc: { passwordChangeCount: 1 }, set: { lastPasswordResetAt: new Date() }, device: parseDeviceInfo(req), eventLabel: 'password_reset_success' }),
      recordStudentActivity({ studentId: student._id, usn: student.usn, eventType: 'password_reset_success', category: 'password', status: 'success', summary: 'Account password reset successfully via email link', req }),
      recordSystemEvent({ category: 'auth', severity: 'info', eventType: 'password_reset_success', endpoint: '/api/auth/reset-password', method: 'POST', statusCode: 200, usn: student.usn, message: `Password reset completed for ${student.usn}` })
    ]);

    return res.json({
      success: true,
      message: 'Password reset successfully. You can now log in with your new password.'
    });
  } catch (error) {
    console.error('Reset password error:', error);
    return res.status(500).json({ success: false, message: 'Server error during password reset.' });
  }
});

// ==========================================
// EMAIL VERIFICATION ENDPOINT
// ==========================================
app.get('/api/auth/verify-email', async (req, res) => {
  try {
    const { token } = req.query;
    if (!token) {
      return res.status(400).json({ success: false, message: 'Verification token missing.' });
    }

    const student = await Student.findOne({ emailVerificationToken: token }).select('+emailVerificationToken');
    if (!student) {
      return res.status(400).json({ success: false, message: 'Verification link is invalid or has expired.' });
    }

    student.emailVerified = true;
    student.emailVerificationToken = undefined;
    await student.save();
    await recordStudentActivity({ studentId: student._id, usn: student.usn, eventType: 'email_verified', category: 'email', status: 'success', summary: 'Student verified their email address', req });

    console.log(`Email verified for student USN: ${student.usn}`);
    return res.redirect('/?emailVerified=true');
  } catch (error) {
    console.error('Verify email error:', error);
    return res.status(500).json({ success: false, message: 'Failed to verify email.' });
  }
});


// ==========================================
// DIRECT CHANGE EMAIL ADDRESS ENDPOINT
// ==========================================
app.post('/api/auth/change-email', async (req, res) => {
  try {
    const { usn, newEmail, confirmNewEmail } = req.body;
    if (!usn || !newEmail) {
      return res.status(400).json({ success: false, message: 'USN and new email are required.' });
    }

    const cleanUsn = usn.trim().toUpperCase();
    const cleanNewEmail = newEmail.trim().toLowerCase();

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanNewEmail)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address format.' });
    }

    if (confirmNewEmail && cleanNewEmail !== confirmNewEmail.trim().toLowerCase()) {
      return res.status(400).json({ success: false, message: 'New email and confirm email do not match.' });
    }

    const student = await Student.findOne({ usn: cleanUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student account not found.' });
    }

    if (student.email && student.email.toLowerCase() === cleanNewEmail) {
      return res.status(400).json({ success: false, message: 'The new email address must be different from your current email.' });
    }

    // Check if new email is already registered to another account
    const existingOther = await Student.findOne({ email: cleanNewEmail, usn: { $ne: cleanUsn } });
    if (existingOther) {
      return res.status(400).json({ success: false, message: 'This email address is already associated with another SCFC account.' });
    }

    // Update registered account email in MongoDB (leave recoveryEmail untouched)
    student.email = cleanNewEmail;
    student.emailVerified = true;
    student.pendingEmail = undefined;
    student.pendingEmailToken = undefined;
    student.pendingEmailExpires = undefined;

    await student.save();
    await Promise.all([
      upsertStudentTrackingStats({ usn: cleanUsn, set: { lastProfileUpdateAt: new Date() }, device: parseDeviceInfo(req), eventLabel: 'email_changed' }),
      recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'email_changed', category: 'email', status: 'success', summary: 'Updated registered email address', req })
    ]);
    console.log(`Updated registered account email for USN ${cleanUsn} to ${cleanNewEmail}`);

    const updatedObj = student.toObject();
    delete updatedObj.password;

    return res.json({
      success: true,
      message: 'Account email updated successfully!',
      student: updatedObj
    });
  } catch (err) {
    console.error('Error updating email:', err);
    return res.status(500).json({ success: false, message: 'Internal server error while updating email.' });
  }
});

// ==========================================
// REQUEST CHANGE EMAIL ADDRESS ENDPOINT
// ==========================================
app.post('/api/auth/change-email-request', async (req, res) => {
  try {
    const { usn, newEmail, confirmNewEmail } = req.body;
    if (!usn || !newEmail || !confirmNewEmail) {
      return res.status(400).json({ success: false, message: 'USN, new email, and confirm new email are required.' });
    }

    const cleanUsn = usn.trim().toUpperCase();
    const cleanNewEmail = newEmail.trim().toLowerCase();
    const cleanConfirm = confirmNewEmail.trim().toLowerCase();

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanNewEmail)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }

    if (cleanNewEmail !== cleanConfirm) {
      return res.status(400).json({ success: false, message: 'New email and confirm email do not match.' });
    }

    const student = await Student.findOne({ usn: cleanUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student account not found.' });
    }

    if (student.email && student.email.toLowerCase() === cleanNewEmail) {
      return res.status(400).json({ success: false, message: 'The new email address must be different from your current email.' });
    }

    // Check if new email is already registered to another account
    const existingOther = await Student.findOne({ email: cleanNewEmail, usn: { $ne: cleanUsn } });
    if (existingOther) {
      return res.status(400).json({ success: false, message: 'This email address is already associated with another SCFC account.' });
    }

    // Update registered account email in MongoDB directly
    student.email = cleanNewEmail;
    student.emailVerified = true;
    student.pendingEmail = undefined;

    if (!student.recoveryEmail) {
      student.recoveryEmail = cleanNewEmail;
    }

    await student.save();
    await Promise.all([
      upsertStudentTrackingStats({ usn: cleanUsn, set: { lastProfileUpdateAt: new Date() }, device: parseDeviceInfo(req), eventLabel: 'email_changed' }),
      recordStudentActivity({ studentId: student._id, usn: cleanUsn, eventType: 'email_changed', category: 'email', status: 'success', summary: 'Updated registered email address', req })
    ]);

    const updatedObj = student.toObject();
    delete updatedObj.password;

    console.log(`Change email updated for USN: ${cleanUsn} to ${cleanNewEmail}`);
    return res.json({
      success: true,
      message: 'Account email updated successfully!',
      student: updatedObj
    });
  } catch (error) {
    console.error('Change email request error:', error);
    return res.status(500).json({ success: false, message: 'Failed to request email change. Please try again.' });
  }
});

// ==========================================
// VERIFY CHANGE EMAIL ADDRESS ENDPOINT
// ==========================================
app.get('/verify-email-change', async (req, res) => {
  try {
    const { token } = req.query;
    if (!token) {
      return res.status(400).send('<h2>Verification Token Missing</h2><p>Please use the link sent to your email.</p>');
    }

    const student = await Student.findOne({
      pendingEmailToken: token,
      pendingEmailExpires: { $gt: new Date() }
    }).select('+pendingEmailToken +pendingEmailExpires');

    if (!student || !student.pendingEmail) {
      return res.status(400).send(`
        <!DOCTYPE html>
        <html>
        <head><title>Invalid or Expired Link</title></head>
        <body style="font-family:sans-serif; background:#0c1024; color:#fff; text-align:center; padding:50px;">
          <h2 style="color:#EF4444;">Verification Link Expired or Invalid</h2>
          <p style="color:#93a0c7;">This email change verification link is invalid or has expired.</p>
          <a href="/" style="color:#6C63FF; font-weight:bold;">Return to SCFC Grade Calculator</a>
        </body>
        </html>
      `);
    }

    student.email = student.pendingEmail;
    student.emailVerified = true;
    student.pendingEmail = undefined;
    student.pendingEmailToken = undefined;
    student.pendingEmailExpires = undefined;

    await student.save();
    console.log(`Successfully verified and updated email to ${student.email} for USN: ${student.usn}`);

    return res.redirect('/?emailChanged=true');
  } catch (error) {
    console.error('Verify email change error:', error);
    return res.status(500).send('<h2>Server Error</h2><p>Failed to verify email change.</p>');
  }
});
// ==========================================
// GET STUDENT DATA ENDPOINT
// ==========================================
app.get('/api/student/:usn', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  try {
    const cleanUsn = req.params.usn.trim().toUpperCase();

    const authResult = authorizeStudentAccess(req, cleanUsn);
    if (!authResult.authenticated) {
      return res.status(401).json({ success: false, message: authResult.message });
    }
    if (!authResult.authorized) {
      return res.status(403).json({ success: false, message: authResult.message });
    }

    if (req.query && req.query.resource === 'notifications') {
      const notifData = await getStudentDashboardNotifications(cleanUsn);
      return res.json({ success: true, ...notifData });
    }

    const student = await Student.findOne({ usn: cleanUsn });

    if (!student) {
      return res.status(404).json({ success: false, message: 'Student profile not found.' });
    }
    await touchStudentActivity(cleanUsn, req);

    return res.json({ success: true, student: sanitizeStudent(student) });
  } catch (error) {
    console.error('Fetch student error:', error);
    return res.status(500).json({ success: false, message: 'Failed to retrieve student data.' });
  }
});

// ==========================================
// AUTO-SAVE / UPDATE STUDENT DATA ENDPOINT
// ==========================================
app.put('/api/student/:usn', async (req, res) => {
  try {
    const cleanUsn = req.params.usn.trim().toUpperCase();

    const authResult = authorizeStudentAccess(req, cleanUsn);
    if (!authResult.authenticated) {
      return res.status(401).json({ success: false, message: authResult.message });
    }
    if (!authResult.authorized) {
      return res.status(403).json({ success: false, message: authResult.message });
    }

    if (!req.body || Object.keys(req.body).length === 0) {
      return res.status(400).json({ success: false, message: 'Invalid request data.' });
    }

    const {
      name, theme, themePreferenceSet, currentSemester, activeSemesterId,
      semesterPreferenceSet, semesters, history, tasks, examConfig,
      timetable, trackerConfig, nptelCourses, expectedRevision, forceOverwrite
    } = req.body;

    const student = await Student.findOne({ usn: cleanUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student record not found.' });
    }

    const currentRev = Number(student.syncRevision || 0);
    if (
      !forceOverwrite &&
      expectedRevision !== undefined &&
      expectedRevision !== null &&
      Number.isFinite(Number(expectedRevision)) &&
      Number(expectedRevision) !== currentRev
    ) {
      return res.status(409).json({
        success: false,
        conflict: true,
        code: 'SYNC_VERSION_CONFLICT',
        message: 'Newer student data exists on the server.',
        serverStudent: sanitizeStudent(student)
      });
    }

    // Apply updates
    if (name !== undefined) student.name = name.trim();
    if (theme !== undefined) student.theme = theme;
    if (themePreferenceSet !== undefined) student.themePreferenceSet = Boolean(themePreferenceSet);
    if (currentSemester !== undefined) {
      const parsedCurrent = Number(currentSemester);
      if (Number.isInteger(parsedCurrent) && parsedCurrent >= 1 && parsedCurrent <= 8) {
        student.currentSemester = parsedCurrent;
      }
    }
    if (activeSemesterId !== undefined) {
      const cleanId = String(activeSemesterId).trim().toUpperCase();
      if (/^([1-8]|S[1-4])$/.test(cleanId)) {
        student.activeSemesterId = cleanId;
      }
    }
    if (semesterPreferenceSet !== undefined) student.semesterPreferenceSet = Boolean(semesterPreferenceSet);
    if (history !== undefined) student.history = history;
    if (tasks !== undefined) student.tasks = tasks;

    if (semesters !== undefined) {
      student.semesters = semesters;
      student.markModified('semesters');
    }

    if (examConfig !== undefined) {
      student.examConfig = examConfig;
      student.markModified('examConfig');
    }

    if (timetable !== undefined) {
      student.timetable = timetable;
      student.markModified('timetable');
    }

    if (trackerConfig !== undefined) {
      student.trackerConfig = trackerConfig;
      student.markModified('trackerConfig');
    }

    if (nptelCourses !== undefined) {
      const nptelCheck = validateNptelCourseList(nptelCourses);
      if (!nptelCheck.ok) {
        return res.status(nptelCheck.status).json({ success: false, message: nptelCheck.message });
      }
      student.nptelCourses = nptelCheck.courses;
      student.markModified('nptelCourses');
    }

    student.syncRevision = currentRev + 1;
    try {
      await student.save();
    } catch (saveErr) {
      if (saveErr && (saveErr.name === 'VersionError' || saveErr.code === 'VERSION_CONFLICT')) {
        const fresh = await Student.findOne({ usn: cleanUsn });
        return res.status(409).json({
          success: false,
          conflict: true,
          code: 'SYNC_VERSION_CONFLICT',
          message: 'Concurrent modification detected while saving student data.',
          serverStudent: sanitizeStudent(fresh)
        });
      }
      throw saveErr;
    }
    console.log(`Auto-saved data for USN: ${cleanUsn}`);
    await upsertStudentTrackingStats({
      usn: cleanUsn,
      set: { lastActivityAt: new Date(), lastProfileUpdateAt: new Date() },
      device: parseDeviceInfo(req),
      eventLabel: 'sync_save'
    });

    return res.json({
      success: true,
      message: 'Data auto-saved successfully.',
      student: sanitizeStudent(student)
    });
  } catch (error) {
    console.error('Auto-save error:', error);
    return res.status(500).json({ success: false, message: 'Failed to auto-save student data.' });
  }
});

// ==========================================
// AUTHENTICATED STUDENT SUB-RESOURCE ACTIONS (NPTEL)
// ==========================================
app.post('/api/student/:usn', async (req, res) => {
  try {
    const cleanUsn = req.params.usn.trim().toUpperCase();
    const authResult = authorizeStudentAccess(req, cleanUsn);
    if (!authResult.authenticated) {
      return res.status(401).json({ success: false, message: authResult.message });
    }
    if (!authResult.authorized) {
      return res.status(403).json({ success: false, message: authResult.message });
    }

    const body = req.body || {};
    const student = await Student.findOne({ usn: cleanUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Student record not found.' });
    }

    if (body.resource === 'notifications') {
      const notifRes = await applyStudentNotificationAction(cleanUsn, body);
      if (!notifRes.ok) {
        return res.status(notifRes.status || 400).json({ success: false, message: notifRes.message });
      }
      return res.json({ success: true, ...notifRes });
    }

    if (body.resource === 'nptel') {
      const result = await applyNptelAction(student, body);
      if (!result.ok) {
        const freshOnConflict = result.conflict ? sanitizeStudent(await Student.findOne({ usn: cleanUsn })) : undefined;
        return res.status(result.status).json({
          success: false,
          conflict: Boolean(result.conflict),
          code: result.code,
          message: result.message,
          ...(freshOnConflict ? { serverStudent: freshOnConflict } : {})
        });
      }
      return res.status(result.status).json({
        success: true,
        course: result.course || null,
        nptelCourses: result.nptelCourses,
        stats: result.stats,
        student: sanitizeStudent(student)
      });
    }

    return res.status(400).json({ success: false, message: 'Unsupported action resource.' });
  } catch (error) {
    console.error('Student sub-resource action error:', error);
    return res.status(500).json({ success: false, message: 'Failed to process student request.' });
  }
});

// Serve Privacy Policy page
app.get('/privacy-policy', (req, res) => {
  res.sendFile(path.join(__dirname, 'privacy-policy.html'));
});

// Catch-all route to serve SPA frontend
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const server = app.listen(PORT, () => {
  console.log(`SCFC Grade Calculator server listening on http://localhost:${PORT}`);
  console.log('Database: MongoDB Atlas');
  startCampaignScheduler();
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`❌ Port ${PORT} is already in use by another running process.`);
    console.error(`💡 Close the existing node process or run with: npx kill-port 3000`);
    process.exit(1);
  } else {
    throw err;
  }
});