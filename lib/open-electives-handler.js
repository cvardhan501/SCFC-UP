const connectDB = require('./mongodb');
const Student = require('../models/Student');
const { verifySessionToken, sanitizeStudent } = require('./auth-session');
const { extractClientIp, hashRateLimitId, consumeRateLimit, sendRateLimitResponse } = require('./rate-limit');
const { applyApiSecurityHeaders, sanitizeQueryInput, parseSafeJsonBody, handleSafeApiError } = require('./request-security');
const { recordStudentActivity } = require('./telemetry');
const {
  getGlobalCatalogue,
  createGlobalOpenElective,
  registerOpenElectiveForStudent,
  addManualSubjectForStudent,
  updateGlobalCatalogueForManualEdit,
  buildStudentOpenElectiveSummary
} = require('./open-electives');

function extractBearerOrHeaderToken(req) {
  const authHeader = req.headers['authorization'] || req.headers['x-session-token'] || req.headers['x-access-token'];
  if (!authHeader || typeof authHeader !== 'string') return null;
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return authHeader.trim();
}

function resolveAction(req) {
  if (req.params && req.params.action) return String(req.params.action).toLowerCase();
  if (req.query && req.query.action) return String(req.query.action).toLowerCase();
  const urlPath = String(req.url || '').split('?')[0];
  const match = urlPath.match(/\/api\/open-electives\/([^/]+)\/?$/i);
  if (match) return match[1].toLowerCase();
  return 'catalogue';
}

function parseBody(req) {
  return parseSafeJsonBody(req, { maxBytes: 32 * 1024 });
}

module.exports = async function handleOpenElectives(req, res) {
  applyApiSecurityHeaders(res);
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,POST');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, X-Session-Token');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (!sanitizeQueryInput(req)) {
    return res.status(400).json({ success: false, message: 'Invalid query parameters.' });
  }

  // Strictly authenticate from signed HMAC-SHA256 session token (never trust body/query USN)
  const token = extractBearerOrHeaderToken(req);
  if (!token) {
    return res.status(401).json({ success: false, message: 'Authentication token required.' });
  }
  const authenticatedUsn = verifySessionToken(token);
  if (!authenticatedUsn) {
    return res.status(401).json({ success: false, message: 'Invalid or expired authentication session.' });
  }

  const action = resolveAction(req);

  // Prevent unauthorized modification or deletion of shared catalogue records
  if (action === 'catalogue' && (req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE')) {
    return res.status(403).json({
      success: false,
      message: 'Shared Open Elective catalogue courses cannot be modified or deleted.'
    });
  }

  try {
    await connectDB();

    const ipHash = hashRateLimitId(extractClientIp(req));
    const oeLimit = await consumeRateLimit({
      scope: 'open_electives_user',
      id: `${ipHash}_${hashRateLimitId(authenticatedUsn)}`,
      limit: 90,
      windowMs: 60 * 1000,
      syncEvery: 5
    });
    if (!oeLimit.allowed) {
      return sendRateLimitResponse(res, {
        retryAfterSeconds: oeLimit.retryAfterSeconds,
        limit: oeLimit.limit,
        remaining: 0,
        message: 'Too many course requests. Please wait a moment.'
      });
    }

    const student = await Student.findOne({ usn: authenticatedUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: 'Authenticated student account not found.' });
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

    // 1. GET /api/open-electives/catalogue
    if (req.method === 'GET' && action === 'catalogue') {
      const search = req.query && req.query.search ? String(req.query.search) : '';
      const courses = await getGlobalCatalogue({ search });
      const summary = buildStudentOpenElectiveSummary(student);
      let overlay = { managedCourses: [], archivedCourseCodes: [], activeCategories: [] };
      try {
        const { getActiveStudentCatalogueOverlay } = require('./admin-course-mgmt');
        overlay = await getActiveStudentCatalogueOverlay();
      } catch (_) {}

      return res.status(200).json({
        success: true,
        courses,
        managedCourses: overlay.managedCourses || [],
        archivedCourseCodes: overlay.archivedCourseCodes || [],
        activeCategories: overlay.activeCategories || [],
        registrations: summary.registrations,
        creditHistory: summary.creditHistory,
        stats: summary.stats
      });
    }

    // 2. POST /api/open-electives/catalogue (create shared course only, or reuse if reuseExisting=true)
    if (req.method === 'POST' && action === 'catalogue') {
      const body = parseBody(req);
      const result = await createGlobalOpenElective({
        courseCode: body.courseCode,
        courseName: body.courseName,
        credits: body.credits,
        description: body.description,
        basket: body.basket || 'Open Elective',
        createdByUsn: authenticatedUsn,
        reuseExisting: Boolean(body.reuseExisting)
      });

      if (!result.ok) {
        return res.status(result.status).json({
          success: false,
          duplicate: Boolean(result.duplicate),
          message: result.message,
          existingCourse: result.existingCourse || null
        });
      }

      return res.status(result.status).json({
        success: true,
        reused: Boolean(result.reused),
        message: result.reused
          ? `Course ${result.course.courseCode} already exists in the global catalogue.`
          : `Course ${result.course.courseCode} (${result.course.courseName}) added to the global catalogue.`,
        course: result.course
      });
    }

    // 3. POST /api/open-electives/manual (create/reuse global course for ANY basket AND add to student's semester with isManual: true)
    if (req.method === 'POST' && action === 'manual') {
      const body = parseBody(req);
      const result = await addManualSubjectForStudent({
        student,
        courseCode: body.courseCode,
        courseName: body.courseName,
        credits: body.credits,
        description: body.description,
        basket: body.basket || 'Open Elective',
        semester: body.semester,
        grade: body.grade || 'S',
        attemptType: body.attemptType || ''
      });

      if (!result.ok) {
        return res.status(result.status).json({
          success: false,
          code: result.code || 'MANUAL_SUBJECT_FAILED',
          message: result.message,
          course: result.course || null
        });
      }

      await recordStudentActivity({
        studentId: student._id,
        usn: authenticatedUsn,
        eventType: 'manual_subject_added',
        category: 'academic',
        status: 'success',
        summary: `Added manual subject ${result.course.courseCode} (${result.course.courseName}) to ${body.semester}`,
        req
      });

      return res.status(201).json({
        success: true,
        reused: Boolean(result.reused),
        message: result.reused
          ? `Reused existing global course ${result.course.courseCode} (${result.course.basket}) and added to ${body.semester}.`
          : `Published ${result.course.courseCode} (${result.course.basket}) to the global catalogue and added to ${body.semester}.`,
        course: result.course,
        subject: result.subject,
        summary: result.summary,
        student: sanitizeStudent(student)
      });
    }

    // 3b. POST /api/open-electives/update-manual (safe catalogue sync when editing a manually added course)
    if (req.method === 'POST' && action === 'update-manual') {
      const body = parseBody(req);
      const result = await updateGlobalCatalogueForManualEdit({
        previousNormalizedCode: body.previousNormalizedCode || '',
        courseCode: body.courseCode,
        courseName: body.courseName,
        credits: body.credits,
        basket: body.basket || 'Open Elective',
        authenticatedUsn
      });

      if (!result.ok) {
        return res.status(result.status).json({
          success: false,
          message: result.message || 'Unable to sync course with global catalogue.'
        });
      }

      return res.status(result.status).json({
        success: true,
        updated: Boolean(result.updated),
        reused: Boolean(result.reused),
        course: result.course
      });
    }

    // 4. GET /api/open-electives/my (authenticated student's Open Elective credit history from semesters)
    if (req.method === 'GET' && action === 'my') {
      const summary = buildStudentOpenElectiveSummary(student);
      return res.status(200).json({
        success: true,
        ...summary
      });
    }

    // 5. POST /api/open-electives/register (register student for an existing catalogue course)
    if (req.method === 'POST' && action === 'register') {
      const body = parseBody(req);
      const result = await registerOpenElectiveForStudent({
        student,
        courseId: body.courseId,
        courseCode: body.courseCode,
        semester: body.semester,
        grade: body.grade || 'S',
        attemptType: body.attemptType || ''
      });

      if (!result.ok) {
        return res.status(result.status).json({
          success: false,
          code: result.code || 'REGISTRATION_REJECTED',
          message: result.message
        });
      }

      await recordStudentActivity({
        studentId: student._id,
        usn: authenticatedUsn,
        eventType: 'open_elective_registered',
        category: 'academic',
        status: 'success',
        summary: `Registered Open Elective ${result.subject.code} in Semester ${body.semester}`,
        req
      });

      return res.status(201).json({
        success: true,
        message: `Added ${result.subject.code} to Semester ${body.semester}.`,
        subject: result.subject,
        course: result.course,
        summary: result.summary,
        student: sanitizeStudent(student)
      });
    }

    return res.status(405).json({ success: false, message: 'Method or action not allowed.' });
  } catch (error) {
    if (error && (error.statusCode === 413 || error.statusCode === 400 || error instanceof SyntaxError)) {
      return handleSafeApiError(res, error);
    }
    console.error('Open Electives API error:', error && error.message);
    return res.status(500).json({ success: false, message: 'Server error while processing Open Electives request.' });
  }
};
