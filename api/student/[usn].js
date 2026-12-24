const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const { authorizeStudentAccess, sanitizeStudent, parseJsonBody } = require('../../lib/auth-session');
const handleOpenElectives = require('../../lib/open-electives-handler');
const { validateNptelCourseList, applyNptelAction } = require('../../lib/nptel');
const { handleAdminRequest } = require('../../lib/admin-handler');
const { handleTelemetryRequest } = require('../../lib/telemetry-handler');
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
  isValidUsnFormat,
  handleSafeApiError
} = require('../../lib/request-security');
const {
  parseDeviceInfo,
  touchStudentActivity,
  upsertStudentTrackingStats,
  recordStudentActivity,
  recordApiMetric,
  createCorrelationId
} = require('../../lib/telemetry');
const {
  getStudentDashboardNotifications,
  applyStudentNotificationAction
} = require('../../lib/student-notifications');

module.exports = async function handler(req, res) {
  const isAdminRoute =
    (req.query && req.query.__resource === 'admin') ||
    String(req.url || '').startsWith('/api/admin');

  if (isAdminRoute) {
    return handleAdminRequest(req, res);
  }

  const isTelemetryRoute =
    (req.query && req.query.__resource === 'telemetry') ||
    String(req.url || '').startsWith('/api/telemetry');

  if (isTelemetryRoute) {
    return handleTelemetryRequest(req, res);
  }

  const isOpenElectiveRoute =
    (req.query && req.query.__resource === 'open-electives') ||
    String(req.url || '').startsWith('/api/open-electives');

  if (isOpenElectiveRoute) {
    return handleOpenElectives(req, res);
  }

  const startedAt = Date.now();
  const correlationId = createCorrelationId();

  applyApiSecurityHeaders(res);
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Session-Token');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (!sanitizeQueryInput(req)) {
    return res.status(400).json({ success: false, message: 'Invalid query parameters.' });
  }

  const { usn } = req.query;

  if (!usn || typeof usn !== 'string') {
    return res.status(400).json({ success: false, message: 'USN is required.' });
  }

  const cleanUsn = usn.trim().toUpperCase();
  if (!isValidUsnFormat(cleanUsn)) {
    return res.status(400).json({ success: false, message: 'Invalid USN format.' });
  }

  // Protect direct Vercel serverless invocations with shared general API IP rate limit before auth/DB reads
  try {
    await connectDB();

    const ipHash = hashRateLimitId(extractClientIp(req));
    if (!req.__scfcGeneralIpChecked) {
      const genIpLimit = await consumeRateLimit({
        scope: 'general_api_ip',
        id: ipHash,
        limit: 240,
        windowMs: 60 * 1000,
        blockDurationMs: 60 * 1000,
        syncEvery: 1,
        endpoint: '/api/student/:usn'
      });
      if (!genIpLimit.allowed) {
        await logRateLimitViolation({
          endpoint: '/api/student/:usn',
          method: req.method,
          ipHash,
          scope: 'general_api_ip',
          retryAfterSeconds: genIpLimit.retryAfterSeconds,
          eventType: 'general_api_rate_limit'
        });
        return sendRateLimitResponse(res, {
          retryAfterSeconds: genIpLimit.retryAfterSeconds,
          limit: genIpLimit.limit,
          remaining: 0,
          message: 'Too many requests. Please slow down and try again shortly.'
        });
      }
    }

    // Enforce session authorization for both GET and PUT
    const authResult = authorizeStudentAccess(req, cleanUsn);
    if (!authResult.authenticated) {
      return res.status(401).json({ success: false, message: authResult.message });
    }
    if (!authResult.authorized) {
      return res.status(403).json({ success: false, message: authResult.message });
    }

    // Rate limit per (IP + authenticated USN) so campus NAT students aren't grouped together
    const stuRateLimit = await consumeRateLimit({
      scope: 'student_api_user',
      id: `${ipHash}_${hashRateLimitId(cleanUsn)}`,
      limit: 120,
      windowMs: 60 * 1000,
      syncEvery: req.method === 'GET' ? 5 : 1,
      endpoint: '/api/student/:usn'
    });
    if (!stuRateLimit.allowed) {
      await logRateLimitViolation({
        endpoint: '/api/student/:usn',
        method: req.method,
        ipHash,
        scope: 'student_api_user',
        usn: cleanUsn,
        retryAfterSeconds: stuRateLimit.retryAfterSeconds
      });
      return sendRateLimitResponse(res, {
        retryAfterSeconds: stuRateLimit.retryAfterSeconds,
        limit: stuRateLimit.limit,
        remaining: 0,
        message: 'Too many requests. Please wait a moment.'
      });
    }

    // GET /api/student/:usn
    if (req.method === 'GET') {
      if (req.query && req.query.resource === 'notifications') {
        const statusDoc = await Student.findOne({ usn: cleanUsn }).select('isDeleted accountStatus suspensionReason').lean();
        if (!statusDoc) {
          return res.status(404).json({ success: false, message: 'Student not found.' });
        }
        if (statusDoc.isDeleted || statusDoc.accountStatus === 'deleted') {
          return res.status(403).json({
            success: false,
            deleted: true,
            code: 'ACCOUNT_DELETED',
            message: 'This account has been deleted and is currently unavailable.'
          });
        }
        if (statusDoc.accountStatus === 'suspended' || statusDoc.accountStatus === 'archived') {
          return res.status(403).json({
            success: false,
            suspended: statusDoc.accountStatus === 'suspended',
            code: 'ACCOUNT_SUSPENDED',
            message: 'Your account has been suspended by an administrator.'
          });
        }
        const notifData = await getStudentDashboardNotifications(cleanUsn);
        let academicOverlay = null;
        try {
          const { getPublishedStudentAcademicOverlay } = require('../../lib/admin-academic-mgmt');
          academicOverlay = await getPublishedStudentAcademicOverlay();
        } catch (_) {}
        return res.status(200).json({ success: true, ...notifData, ...(academicOverlay ? { academicOverlay } : {}) });
      }
      const student = await Student.findOne({ usn: cleanUsn });
      if (!student) {
        return res.status(404).json({ success: false, message: 'Student not found.' });
      }
      if (student.isDeleted || student.accountStatus === 'deleted') {
        return res.status(403).json({
          success: false,
          deleted: true,
          code: 'ACCOUNT_DELETED',
          message: 'This account has been deleted and is currently unavailable.'
        });
      }
      if (student.accountStatus === 'suspended' || student.accountStatus === 'archived') {
        return res.status(403).json({
          success: false,
          suspended: student.accountStatus === 'suspended',
          code: 'ACCOUNT_SUSPENDED',
          message: 'Your account has been suspended by an administrator.'
        });
      }

      await touchStudentActivity(cleanUsn, req);
      await recordApiMetric({
        endpoint: '/api/student/:usn',
        method: 'GET',
        statusCode: 200,
        latencyMs: Date.now() - startedAt,
        usn: cleanUsn,
        correlationId
      });
      return res.status(200).json({ success: true, student: sanitizeStudent(student) });
    }

    // PUT /api/student/:usn
    if (req.method === 'PUT') {
      const body = parseSafeJsonBody(req, { maxBytes: 512 * 1024 });

      if (!body || Object.keys(body).length === 0) {
        return res.status(400).json({ success: false, message: 'Invalid request data.' });
      }

      const {
        name, theme, themePreferenceSet, currentSemester, activeSemesterId,
        semesterPreferenceSet, semesters, history, tasks, examConfig,
        timetable, trackerConfig, nptelCourses, expectedRevision, forceOverwrite
      } = body;

      const student = await Student.findOne({ usn: cleanUsn });
      if (!student) {
        return res.status(404).json({ success: false, message: 'Student not found.' });
      }
      if (student.isDeleted || student.accountStatus === 'deleted') {
        return res.status(403).json({
          success: false,
          deleted: true,
          code: 'ACCOUNT_DELETED',
          message: 'This account has been deleted and is currently unavailable.'
        });
      }
      if (student.accountStatus === 'suspended' || student.accountStatus === 'archived') {
        return res.status(403).json({
          success: false,
          suspended: student.accountStatus === 'suspended',
          code: 'ACCOUNT_SUSPENDED',
          message: 'Your account has been suspended by an administrator.'
        });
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

      if (name !== undefined) {
        if (typeof name !== 'string' || name.trim().length > 120) {
          return res.status(400).json({ success: false, message: 'Invalid student name.' });
        }
        student.name = name.trim();
      }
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
      if (history !== undefined) {
        if (!Array.isArray(history) || history.length > 2000) {
          return res.status(400).json({ success: false, message: 'Invalid or oversized history payload.' });
        }
        student.history = history;
      }
      if (tasks !== undefined) {
        if (!Array.isArray(tasks) || tasks.length > 500) {
          return res.status(400).json({ success: false, message: 'Invalid or oversized tasks payload.' });
        }
        student.tasks = tasks;
      }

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
      await Promise.all([
        upsertStudentTrackingStats({
          usn: cleanUsn,
          set: { lastActivityAt: new Date(), lastProfileUpdateAt: new Date() },
          device: parseDeviceInfo(req),
          eventLabel: 'sync_save'
        }),
        recordApiMetric({
          endpoint: '/api/student/:usn',
          method: 'PUT',
          statusCode: 200,
          latencyMs: Date.now() - startedAt,
          usn: cleanUsn,
          correlationId
        })
      ]);
      return res.status(200).json({ success: true, message: 'Data auto-saved successfully.', student: sanitizeStudent(student) });
    }

    // POST /api/student/:usn (authenticated atomic sub-resource actions such as NPTEL CRUD)
    if (req.method === 'POST') {
      const body = parseSafeJsonBody(req, { maxBytes: 64 * 1024 });
      const student = await Student.findOne({ usn: cleanUsn });
      if (!student) {
        return res.status(404).json({ success: false, message: 'Student not found.' });
      }
      if (student.isDeleted || student.accountStatus === 'deleted') {
        return res.status(403).json({
          success: false,
          deleted: true,
          code: 'ACCOUNT_DELETED',
          message: 'This account has been deleted and is currently unavailable.'
        });
      }
      if (student.accountStatus === 'suspended' || student.accountStatus === 'archived') {
        return res.status(403).json({
          success: false,
          suspended: student.accountStatus === 'suspended',
          code: 'ACCOUNT_SUSPENDED',
          message: 'Your account has been suspended by an administrator.'
        });
      }

      if (body && body.resource === 'notifications') {
        const notifRes = await applyStudentNotificationAction(cleanUsn, body);
        if (!notifRes.ok) {
          return res.status(notifRes.status || 400).json({ success: false, message: notifRes.message });
        }
        return res.status(200).json({ success: true, ...notifRes });
      }
      if (body && body.resource === 'nptel') {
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
        const actionType = body && body.action ? String(body.action).toLowerCase() : 'update';
        await Promise.all([
          touchStudentActivity(cleanUsn, req),
          recordStudentActivity({
            studentId: student._id,
            usn: cleanUsn,
            eventType: `nptel_${actionType}`,
            category: 'academic',
            status: 'success',
            summary: `NPTEL course ${actionType}: ${(result.course && result.course.courseName) || body.courseCode || 'updated'}`,
            req,
            correlationId
          }),
          recordApiMetric({
            endpoint: '/api/student/:usn',
            method: 'POST',
            statusCode: result.status,
            latencyMs: Date.now() - startedAt,
            usn: cleanUsn,
            correlationId
          })
        ]);
        return res.status(result.status).json({
          success: true,
          course: result.course || null,
          nptelCourses: result.nptelCourses,
          stats: result.stats,
          student: sanitizeStudent(student)
        });
      }
      return res.status(400).json({ success: false, message: 'Unsupported action resource.' });
    }

    return res.status(405).json({ success: false, message: 'Method Not Allowed' });

  } catch (error) {
    if (error && (error.statusCode === 413 || error.statusCode === 400 || error instanceof SyntaxError)) {
      return handleSafeApiError(res, error);
    }
    console.error('Student API error:', error && error.message);
    return res.status(500).json({ success: false, message: 'Internal Server Error.' });
  }
};
