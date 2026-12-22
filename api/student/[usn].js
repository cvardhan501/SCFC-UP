const connectDB = require('../../lib/mongodb');
const Student = require('../../models/Student');
const { authorizeStudentAccess, sanitizeStudent, parseJsonBody } = require('../../lib/auth-session');
const handleOpenElectives = require('../../lib/open-electives-handler');
const { validateNptelCourseList, applyNptelAction } = require('../../lib/nptel');
const { handleAdminRequest } = require('../../lib/admin-handler');
const { handleTelemetryRequest } = require('../../lib/telemetry-handler');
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

  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Session-Token');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const { usn } = req.query;

  if (!usn) {
    return res.status(400).json({ success: false, message: 'USN is required.' });
  }

  const cleanUsn = usn.trim().toUpperCase();

  // Enforce session authorization for both GET and PUT
  const authResult = authorizeStudentAccess(req, cleanUsn);
  if (!authResult.authenticated) {
    return res.status(401).json({ success: false, message: authResult.message });
  }
  if (!authResult.authorized) {
    return res.status(403).json({ success: false, message: authResult.message });
  }

  try {
    await connectDB();

    // GET /api/student/:usn
    if (req.method === 'GET') {
      if (req.query && req.query.resource === 'notifications') {
        const notifData = await getStudentDashboardNotifications(cleanUsn);
        return res.status(200).json({ success: true, ...notifData });
      }
      const student = await Student.findOne({ usn: cleanUsn });
      if (!student) {
        return res.status(404).json({ success: false, message: 'Student not found.' });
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
      const body = parseJsonBody(req);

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
      const body = parseJsonBody(req);
      const student = await Student.findOne({ usn: cleanUsn });
      if (!student) {
        return res.status(404).json({ success: false, message: 'Student not found.' });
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
        await Promise.all([
          touchStudentActivity(cleanUsn, req),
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
    if (error instanceof SyntaxError) {
      return res.status(400).json({ success: false, message: 'Invalid JSON request body.' });
    }
    console.error('Student API error:', error);
    return res.status(500).json({ success: false, message: 'Internal Server Error.' });
  }
};
