const mongoose = require('mongoose');

const MAX_NPTEL_CREDITS = 6;
const NPTEL_STATUS_COMPLETED = 'Completed (Passed)';
const NPTEL_STATUS_IN_PROGRESS = 'In Progress';
const NPTEL_STATUS_FAILED = 'Failed';
const NPTEL_STATUSES = [NPTEL_STATUS_COMPLETED, NPTEL_STATUS_IN_PROGRESS, NPTEL_STATUS_FAILED];

function normalizeCourseCode(code) {
  return String(code || '').trim().replace(/\s+/g, '').toUpperCase();
}

function formatDisplayCode(code) {
  return String(code || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

/**
 * Normalize status variations into one of the canonical NPTEL statuses.
 */
function normalizeNptelStatus(status) {
  const clean = String(status || '').trim().toLowerCase();
  if (clean === 'completed (passed)' || clean === 'completed' || clean === 'passed') {
    return NPTEL_STATUS_COMPLETED;
  }
  if (clean === 'in progress' || clean === 'active' || clean === 'active / in progress' || clean === 'ongoing') {
    return NPTEL_STATUS_IN_PROGRESS;
  }
  if (clean === 'failed' || clean === 'fail') {
    return NPTEL_STATUS_FAILED;
  }
  return null;
}

/**
 * Compute NPTEL earned credits and counts using one single deterministic rule.
 * - Only Completed (Passed) contributes earned credits.
 * - In Progress and Failed contribute 0 credits.
 * - Duplicate non-empty normalized codes are never counted twice.
 */
function calculateNptelStats(nptelCourses = []) {
  const list = Array.isArray(nptelCourses) ? nptelCourses : [];
  const countedCodes = new Set();
  let rawEarnedCredits = 0;
  let completedCount = 0;
  let inProgressCount = 0;
  let failedCount = 0;

  for (const item of list) {
    if (!item) continue;
    const canonicalStatus = normalizeNptelStatus(item.status) || NPTEL_STATUS_IN_PROGRESS;
    const credits = Number(item.credits || 0);
    const normCode = normalizeCourseCode(item.normalizedCode || item.courseCode);

    if (canonicalStatus === NPTEL_STATUS_COMPLETED) {
      completedCount++;
      if (Number.isFinite(credits) && credits > 0) {
        if (normCode) {
          if (!countedCodes.has(normCode)) {
            countedCodes.add(normCode);
            rawEarnedCredits += credits;
          }
        } else {
          rawEarnedCredits += credits;
        }
      }
    } else if (canonicalStatus === NPTEL_STATUS_FAILED) {
      failedCount++;
    } else {
      inProgressCount++;
    }
  }

  // Round to 2 decimal places to guard against float drift (e.g. 1.5 + 1.5 + 3)
  const roundedRaw = Math.round(rawEarnedCredits * 100) / 100;
  const earnedCredits = Math.min(MAX_NPTEL_CREDITS, roundedRaw);

  return {
    earnedCredits,
    rawEarnedCredits: roundedRaw,
    maxCredits: MAX_NPTEL_CREDITS,
    completedCount,
    inProgressCount,
    failedCount,
    totalCourses: completedCount + inProgressCount + failedCount
  };
}

function sanitizeNptelCourse(doc) {
  if (!doc) return null;
  return {
    _id: doc._id ? String(doc._id) : undefined,
    courseName: doc.courseName || '',
    courseCode: doc.courseCode || '',
    normalizedCode: doc.normalizedCode || normalizeCourseCode(doc.courseCode),
    credits: Number(doc.credits || 0),
    status: normalizeNptelStatus(doc.status) || NPTEL_STATUS_IN_PROGRESS,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null
  };
}

function validateSingleNptelPayload({ courseName, courseCode = '', credits, status }) {
  const cleanName = String(courseName || '').trim().replace(/\s+/g, ' ');
  const cleanCode = formatDisplayCode(courseCode);
  const normCode = normalizeCourseCode(cleanCode);
  const numericCredits = Number(credits);
  const canonicalStatus = normalizeNptelStatus(status);

  if (!cleanName || cleanName.length < 2 || cleanName.length > 160) {
    return { ok: false, status: 400, message: 'NPTEL Course Name is required (2–160 characters).' };
  }
  if (normCode && (normCode.length < 2 || normCode.length > 30 || !/[A-Z0-9]/.test(normCode))) {
    return { ok: false, status: 400, message: 'Course Code must be 2–30 alphanumeric characters when provided.' };
  }
  if (!Number.isFinite(numericCredits) || numericCredits <= 0 || numericCredits > MAX_NPTEL_CREDITS) {
    return {
      ok: false,
      status: 400,
      message: `Credits must be a positive number up to ${MAX_NPTEL_CREDITS}.`
    };
  }
  if (!canonicalStatus) {
    return { ok: false, status: 400, message: 'Completion Status must be Completed (Passed), In Progress, or Failed.' };
  }

  return {
    ok: true,
    courseName: cleanName,
    courseCode: cleanCode,
    normalizedCode: normCode,
    credits: Math.round(numericCredits * 100) / 100,
    status: canonicalStatus
  };
}

/**
 * Validate and normalize a full array of NPTEL courses (used by PUT /api/student/:usn).
 */
function validateNptelCourseList(rawList) {
  if (!Array.isArray(rawList)) {
    return { ok: false, status: 400, message: 'nptelCourses must be an array.' };
  }

  const seenCodes = new Set();
  const normalized = [];

  for (const item of rawList) {
    if (!item || typeof item !== 'object') {
      return { ok: false, status: 400, message: 'Each NPTEL course entry must be an object.' };
    }
    const v = validateSingleNptelPayload({
      courseName: item.courseName,
      courseCode: item.courseCode,
      credits: item.credits,
      status: item.status
    });
    if (!v.ok) return v;

    if (v.normalizedCode) {
      if (seenCodes.has(v.normalizedCode)) {
        return {
          ok: false,
          status: 409,
          message: `Duplicate NPTEL course code (${v.courseCode}) is not allowed.`
        };
      }
      seenCodes.add(v.normalizedCode);
    }

    const entry = {
      courseName: v.courseName,
      courseCode: v.courseCode,
      normalizedCode: v.normalizedCode,
      credits: v.credits,
      status: v.status
    };
    if (item._id && mongoose.Types.ObjectId.isValid(String(item._id))) {
      entry._id = String(item._id);
    }
    if (item.createdAt) entry.createdAt = item.createdAt;
    entry.updatedAt = new Date();
    normalized.push(entry);
  }

  const stats = calculateNptelStats(normalized);
  if (stats.rawEarnedCredits > MAX_NPTEL_CREDITS) {
    return {
      ok: false,
      status: 400,
      message: `Completed NPTEL credits cannot exceed the maximum limit of ${MAX_NPTEL_CREDITS} credits (attempted ${stats.rawEarnedCredits}).`
    };
  }

  return { ok: true, courses: normalized, stats };
}

/**
 * Perform add / update / delete NPTEL operations against an authenticated student doc.
 */
async function applyNptelAction(student, body = {}) {
  const action = String(body.action || '').trim().toLowerCase();
  if (!Array.isArray(student.nptelCourses)) {
    student.nptelCourses = [];
  }

  const currentRev = Number(student.syncRevision || 0);
  if (body.expectedRevision !== undefined && body.expectedRevision !== null && Number.isFinite(Number(body.expectedRevision))) {
    if (Number(body.expectedRevision) !== currentRev) {
      return {
        ok: false,
        status: 409,
        conflict: true,
        code: 'CONCURRENT_NPTEL_CONFLICT',
        message: 'Your NPTEL records were updated elsewhere. Syncing latest data before retrying.'
      };
    }
  }

  if (action === 'add' || action === 'update') {
    const v = validateSingleNptelPayload({
      courseName: body.courseName,
      courseCode: body.courseCode,
      credits: body.credits,
      status: body.status
    });
    if (!v.ok) return v;

    const targetId = action === 'update' ? String(body.courseId || body._id || '').trim() : '';
    let existingIdx = -1;
    if (action === 'update') {
      if (!targetId) {
        return { ok: false, status: 400, message: 'Course ID is required to update an NPTEL course.' };
      }
      existingIdx = student.nptelCourses.findIndex(c => String(c._id) === targetId);
      if (existingIdx === -1) {
        return { ok: false, status: 404, message: 'NPTEL course not found.' };
      }
    }

    if (v.normalizedCode) {
      const dup = student.nptelCourses.find((c, idx) =>
        idx !== existingIdx && normalizeCourseCode(c.normalizedCode || c.courseCode) === v.normalizedCode
      );
      if (dup) {
        return {
          ok: false,
          status: 409,
          message: `NPTEL course with code ${v.courseCode} already exists in your records.`
        };
      }
    }

    const simulated = student.nptelCourses.map(c => sanitizeNptelCourse(c));
    const candidate = {
      courseName: v.courseName,
      courseCode: v.courseCode,
      normalizedCode: v.normalizedCode,
      credits: v.credits,
      status: v.status
    };
    if (action === 'update') {
      simulated[existingIdx] = candidate;
    } else {
      simulated.push(candidate);
    }

    const projected = calculateNptelStats(simulated);
    if (projected.rawEarnedCredits > MAX_NPTEL_CREDITS) {
      return {
        ok: false,
        status: 400,
        message: `Maximum NPTEL earned credits is ${MAX_NPTEL_CREDITS}. Completing this ${v.credits}-credit course would total ${projected.rawEarnedCredits} credits.`
      };
    }

    if (action === 'update') {
      const target = student.nptelCourses[existingIdx];
      target.courseName = v.courseName;
      target.courseCode = v.courseCode;
      target.normalizedCode = v.normalizedCode;
      target.credits = v.credits;
      target.status = v.status;
      student.history.unshift({
        timestamp: new Date().toLocaleString('en-IN'),
        text: `Updated NPTEL course ${v.courseName}${v.courseCode ? ` (${v.courseCode})` : ''} — ${v.credits} Cr [${v.status}].`
      });
    } else {
      student.nptelCourses.push(candidate);
      student.history.unshift({
        timestamp: new Date().toLocaleString('en-IN'),
        text: `Added NPTEL course ${v.courseName}${v.courseCode ? ` (${v.courseCode})` : ''} — ${v.credits} Cr [${v.status}].`
      });
    }

    if (student.history.length > 50) student.history.pop();
    student.syncRevision = currentRev + 1;
    student.markModified('nptelCourses');
    try {
      await student.save();
    } catch (saveErr) {
      if (saveErr && (saveErr.name === 'VersionError' || saveErr.code === 'VERSION_CONFLICT')) {
        return {
          ok: false,
          status: 409,
          conflict: true,
          code: 'CONCURRENT_NPTEL_CONFLICT',
          message: 'Concurrent update detected while saving NPTEL course. Please review the latest records and try again.'
        };
      }
      throw saveErr;
    }

    const savedEntry = action === 'update'
      ? student.nptelCourses[existingIdx]
      : student.nptelCourses[student.nptelCourses.length - 1];

    return {
      ok: true,
      status: action === 'add' ? 201 : 200,
      course: sanitizeNptelCourse(savedEntry),
      nptelCourses: student.nptelCourses.map(sanitizeNptelCourse),
      stats: calculateNptelStats(student.nptelCourses)
    };
  }

  if (action === 'delete') {
    const targetId = String(body.courseId || body._id || '').trim();
    if (!targetId) {
      return { ok: false, status: 400, message: 'Course ID is required to delete an NPTEL course.' };
    }
    const existingIdx = student.nptelCourses.findIndex(c => String(c._id) === targetId);
    if (existingIdx === -1) {
      return { ok: false, status: 404, message: 'NPTEL course not found.' };
    }

    const removed = student.nptelCourses.splice(existingIdx, 1)[0];
    student.history.unshift({
      timestamp: new Date().toLocaleString('en-IN'),
      text: `Deleted NPTEL course ${removed.courseName}${removed.courseCode ? ` (${removed.courseCode})` : ''}.`
    });
    if (student.history.length > 50) student.history.pop();
    student.syncRevision = currentRev + 1;
    student.markModified('nptelCourses');
    try {
      await student.save();
    } catch (saveErr) {
      if (saveErr && (saveErr.name === 'VersionError' || saveErr.code === 'VERSION_CONFLICT')) {
        return {
          ok: false,
          status: 409,
          conflict: true,
          code: 'CONCURRENT_NPTEL_CONFLICT',
          message: 'Concurrent update detected while deleting NPTEL course. Please try again.'
        };
      }
      throw saveErr;
    }

    return {
      ok: true,
      status: 200,
      nptelCourses: student.nptelCourses.map(sanitizeNptelCourse),
      stats: calculateNptelStats(student.nptelCourses)
    };
  }

  return { ok: false, status: 400, message: 'Unsupported NPTEL action.' };
}

module.exports = {
  MAX_NPTEL_CREDITS,
  NPTEL_STATUS_COMPLETED,
  NPTEL_STATUS_IN_PROGRESS,
  NPTEL_STATUS_FAILED,
  NPTEL_STATUSES,
  normalizeCourseCode,
  formatDisplayCode,
  normalizeNptelStatus,
  calculateNptelStats,
  sanitizeNptelCourse,
  validateSingleNptelPayload,
  validateNptelCourseList,
  applyNptelAction
};
