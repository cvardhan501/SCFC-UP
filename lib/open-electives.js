const OpenElectiveCourse = require('../models/OpenElectiveCourse');
const normalizeCourseCode = (OpenElectiveCourse && typeof OpenElectiveCourse.normalizeCourseCode === 'function')
  ? OpenElectiveCourse.normalizeCourseCode
  : (code => String(code || '').trim().replace(/\s+/g, '').toUpperCase());
const formatDisplayCode = (OpenElectiveCourse && typeof OpenElectiveCourse.formatDisplayCode === 'function')
  ? OpenElectiveCourse.formatDisplayCode
  : (code => String(code || '').trim().replace(/\s+/g, ' ').toUpperCase());

const PASS_GRADES = new Set(['S', 'A', 'B', 'C', 'D', 'E']);
const FAIL_GRADES = new Set(['F', 'ABSENT']);
const ALLOWED_INPUT_GRADES = new Set(['S', 'A', 'B', 'C', 'D', 'E', 'F', 'PENDING']);
const OPEN_ELECTIVE_REQUIRED_CREDITS = 18;

const DEFAULT_OPEN_ELECTIVES = [
  { courseCode: 'PSY 1003', courseName: 'Introductory Psychology', credits: 3 },
  { courseCode: 'PSY1102', courseName: 'Consumer Behaviour', credits: 2 },
  { courseCode: 'SSK3002', courseName: 'Public Speaking and Personality Development', credits: 1 },
  { courseCode: 'KAN1005', courseName: 'Kannada Kali', credits: 1 },
  { courseCode: 'KAN1004', courseName: 'Kannada Literature', credits: 3 },
  { courseCode: 'POS1101', courseName: 'Cinematic Politics and Affective Governance', credits: 3 },
  { courseCode: 'SOC1101', courseName: 'Foundations for Applied Sociology', credits: 3 },
  { courseCode: 'POS1102', courseName: 'Ethics and Values', credits: 0 },
  { courseCode: 'PHY1004', courseName: 'Engineering Physics', credits: 3 },
  { courseCode: 'CHE1006', courseName: 'Sustainable Electronic Waste Management', credits: 3 },
  { courseCode: 'CHE1007', courseName: 'Chemistry for Computer Applications', credits: 3 },
  { courseCode: 'MGT2104', courseName: 'Introduction to Digital Marketing', credits: 3 },
  { courseCode: 'CSE5008', courseName: 'Data Communications and Networks', credits: 3 },
  { courseCode: 'CSE5024', courseName: 'Advanced Software Testing', credits: 3 },
  { courseCode: 'CSE5007', courseName: 'Software Development Framework', credits: 3 },
  { courseCode: 'CSE5013', courseName: 'C# and .NET Framework', credits: 2 },
  { courseCode: 'CSE5060', courseName: 'Operating Systems and Virtual Machines', credits: 3 },
  { courseCode: 'CSE5064', courseName: 'Cryptography and Information Security', credits: 3 },
  { courseCode: 'DES1015', courseName: 'Fashion and Visual Merchandising', credits: 3 },
  { courseCode: 'DES2019', courseName: 'Fashion Communication', credits: 2 },
  { courseCode: 'DES2021', courseName: 'Traditional Indian Textile', credits: 2 },
  { courseCode: 'DES2020', courseName: 'World Costume', credits: 4 },
  { courseCode: 'DES1009', courseName: 'Pattern Making and Garment Construction - Children', credits: 2 },
  { courseCode: 'DES1007', courseName: 'Textile Manufacturing', credits: 3 },
  { courseCode: 'DES4001', courseName: 'Quality Assurance and Production Management', credits: 3 },
  { courseCode: 'DES4002', courseName: 'Fashion Marketing Management', credits: 3 },
  { courseCode: 'DES2002', courseName: 'Social and Psychological Aspects of Clothing', credits: 2 }
];

const DEFAULT_OE_CODES = new Set(DEFAULT_OPEN_ELECTIVES.map(c => normalizeCourseCode(c.courseCode)));

let seedPromise = null;

async function seedDefaultOpenElectives() {
  if (!seedPromise) {
    seedPromise = (async () => {
      try {
        const ops = DEFAULT_OPEN_ELECTIVES.map(item => {
          const normalizedCode = normalizeCourseCode(item.courseCode);
          return {
            updateOne: {
              filter: { normalizedCode },
              update: {
                $setOnInsert: {
                  courseCode: formatDisplayCode(item.courseCode),
                  normalizedCode,
                  courseName: item.courseName,
                  credits: item.credits,
                  description: '',
                  basket: 'Open Elective',
                  source: 'seed'
                }
              },
              upsert: true
            }
          };
        });
        await OpenElectiveCourse.bulkWrite(ops, { ordered: false });
      } catch (err) {
        if (err && err.code !== 11000) {
          console.warn('OpenElective seed warning:', err.message);
        }
        seedPromise = null;
      }
    })();
  }
  return seedPromise;
}

function sanitizeCourse(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    courseCode: doc.courseCode,
    normalizedCode: doc.normalizedCode,
    courseName: doc.courseName,
    credits: Number(doc.credits),
    description: doc.description || '',
    basket: (doc.basket && String(doc.basket).trim()) ? String(doc.basket).trim() : 'Open Elective',
    source: doc.source || 'student',
    createdAt: doc.createdAt || null
  };
}

function validateCoursePayload({ courseCode, courseName, credits, description = '', basket = 'Open Elective' }) {
  const displayCode = formatDisplayCode(courseCode);
  const normalizedCode = normalizeCourseCode(courseCode);
  const cleanName = String(courseName || '').trim().replace(/\s+/g, ' ');
  const cleanDesc = String(description || '').trim();
  const cleanBasket = String(basket || 'Open Elective').trim().replace(/\s+/g, ' ');
  const numericCredits = Number(credits);

  if (!displayCode || !normalizedCode || normalizedCode.length < 2 || normalizedCode.length > 24 || !/[A-Z0-9]/.test(normalizedCode)) {
    return { ok: false, status: 400, message: 'Course Code is required (2–24 alphanumeric characters).' };
  }
  if (!cleanName || cleanName.length < 2 || cleanName.length > 140) {
    return { ok: false, status: 400, message: 'Course Name is required (2–140 characters).' };
  }
  if (!Number.isFinite(numericCredits) || numericCredits <= 0 || numericCredits > 20) {
    return { ok: false, status: 400, message: 'Credits must be a positive number between 0.5 and 20.' };
  }
  if (!cleanBasket || cleanBasket.length > 80) {
    return { ok: false, status: 400, message: 'Basket is required (1–80 characters).' };
  }
  if (cleanDesc.length > 500) {
    return { ok: false, status: 400, message: 'Description must be 500 characters or fewer.' };
  }

  return {
    ok: true,
    displayCode,
    normalizedCode,
    cleanName,
    numericCredits,
    cleanDesc,
    cleanBasket
  };
}

async function getGlobalCatalogue({ search = '' } = {}) {
  await seedDefaultOpenElectives();
  const q = String(search || '').trim();
  const filter = { status: { $ne: 'archived' } };
  if (q) {
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    filter.$or = [
      { courseCode: regex },
      { normalizedCode: regex },
      { courseName: regex },
      { description: regex }
    ];
  }
  const courses = await OpenElectiveCourse.find(filter)
    .select('_id courseCode normalizedCode courseName credits description basket source status createdAt')
    .sort({ courseCode: 1 })
    .lean();

  return courses.map(sanitizeCourse);
}

/**
 * Create a global Open Elective course.
 * When reuseExisting is true (manual Open Elective flow), returns the existing catalogue entry
 * instead of erroring with 409 so the student can reuse it cleanly without creating a duplicate.
 */
async function createGlobalOpenElective({ courseCode, courseName, credits, description = '', basket = 'Open Elective', createdByUsn, reuseExisting = false }) {
  await seedDefaultOpenElectives();

  const validated = validateCoursePayload({ courseCode, courseName, credits, description, basket });
  if (!validated.ok) return validated;

  const { displayCode, normalizedCode, cleanName, numericCredits, cleanDesc, cleanBasket } = validated;

  const existing = await OpenElectiveCourse.findOne({ normalizedCode })
    .select('_id courseCode normalizedCode courseName credits description basket source createdAt')
    .lean();

  if (existing) {
    if (reuseExisting) {
      return {
        ok: true,
        status: 200,
        reused: true,
        course: sanitizeCourse(existing)
      };
    }
    return {
      ok: false,
      status: 409,
      duplicate: true,
      message: `Course ${existing.courseCode} (${existing.courseName}) already exists in the global catalogue.`,
      existingCourse: sanitizeCourse(existing)
    };
  }

  try {
    const created = await OpenElectiveCourse.create({
      courseCode: displayCode,
      normalizedCode,
      courseName: cleanName,
      credits: numericCredits,
      description: cleanDesc,
      basket: cleanBasket,
      source: 'student',
      createdByUsn: createdByUsn ? String(createdByUsn).trim().toUpperCase() : undefined
    });

    return {
      ok: true,
      status: 201,
      reused: false,
      course: sanitizeCourse(created)
    };
  } catch (err) {
    if (err && err.code === 11000) {
      const winner = await OpenElectiveCourse.findOne({ normalizedCode })
        .select('_id courseCode normalizedCode courseName credits description basket source createdAt')
        .lean();
      if (reuseExisting && winner) {
        return {
          ok: true,
          status: 200,
          reused: true,
          course: sanitizeCourse(winner)
        };
      }
      return {
        ok: false,
        status: 409,
        duplicate: true,
        message: winner
          ? `Course ${winner.courseCode} (${winner.courseName}) already exists in the global catalogue.`
          : 'A course with this Course Code already exists in the global catalogue.',
        existingCourse: sanitizeCourse(winner)
      };
    }
    throw err;
  }
}

const REGULAR_SEMESTER_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8'];
const SUMMER_SEMESTER_KEYS = ['S1', 'S2', 'S3', 'S4'];
const ALL_SEMESTER_KEYS = [...REGULAR_SEMESTER_KEYS, ...SUMMER_SEMESTER_KEYS];

function normalizeSemesterKey(val) {
  if (val === null || val === undefined) return null;
  const str = String(val).trim().toUpperCase();
  if (/^S[1-4]$/.test(str)) return str;
  const num = Number(str);
  if (Number.isInteger(num) && num >= 1 && num <= 8) return String(num);
  return null;
}

function isSummerSemesterKey(semKey) {
  return typeof semKey === 'string' && /^S[1-4]$/.test(semKey);
}

function deriveBackendAttemptMeta(semestersObj, normCode, targetSemKey) {
  let priorPassed = null;
  let priorFailed = null;
  let priorOther = null;
  for (const key of ALL_SEMESTER_KEYS) {
    if (key === targetSemKey) continue;
    const rows = Array.isArray(semestersObj[key]) ? semestersObj[key] : [];
    for (const row of rows) {
      if (!row || normalizeCourseCode(row.code) !== normCode) continue;
      const g = String(row.grade || '').trim().toUpperCase();
      if (PASS_GRADES.has(g) && !priorPassed) {
        priorPassed = { semester: key, grade: g };
      } else if (FAIL_GRADES.has(g) && !priorFailed) {
        priorFailed = { semester: key, grade: g };
      } else if (!priorOther) {
        priorOther = { semester: key, grade: g };
      }
    }
  }
  if (priorPassed) {
    return {
      attemptType: 'Grade Improvement',
      originalAttemptSem: priorPassed.semester,
      originalAttemptGrade: priorPassed.grade
    };
  }
  if (priorFailed) {
    return {
      attemptType: 'Backlog',
      originalAttemptSem: priorFailed.semester,
      originalAttemptGrade: priorFailed.grade
    };
  }
  if (priorOther) {
    return {
      attemptType: isSummerSemesterKey(targetSemKey) ? 'Additional' : 'Regular',
      originalAttemptSem: priorOther.semester,
      originalAttemptGrade: priorOther.grade
    };
  }
  return {
    attemptType: isSummerSemesterKey(targetSemKey) ? 'Additional' : 'Regular',
    originalAttemptSem: null,
    originalAttemptGrade: null
  };
}

/**
 * Add an Open Elective from the global catalogue to the authenticated student's selected semester.
 * Supports Regular Semesters 1..8 and Summer Semesters S1..S4.
 */
async function registerOpenElectiveForStudent({ student, courseId, courseCode, semester, grade = 'S', isManual = false, attemptType = '' }) {
  await seedDefaultOpenElectives();

  const semKey = normalizeSemesterKey(semester);
  if (!semKey) {
    return { ok: false, status: 400, message: 'Semester must be Regular 1–8 or Summer S1–S4.' };
  }

  const cleanGrade = String(grade || 'S').trim().toUpperCase();
  if (!ALLOWED_INPUT_GRADES.has(cleanGrade)) {
    return { ok: false, status: 400, message: 'Invalid grade specified.' };
  }

  let course = null;
  if (courseId) {
    course = await OpenElectiveCourse.findById(courseId)
      .select('_id courseCode normalizedCode courseName credits description basket source status createdAt')
      .lean();
  }
  if (!course && courseCode) {
    const norm = normalizeCourseCode(courseCode);
    course = await OpenElectiveCourse.findOne({ normalizedCode: norm })
      .select('_id courseCode normalizedCode courseName credits description basket source status createdAt')
      .lean();
  }

  if (!course) {
    return { ok: false, status: 404, message: 'Open Elective course not found in global catalogue.' };
  }
  if (course.status === 'archived') {
    return { ok: false, status: 400, message: `${course.courseCode} is archived and cannot be registered for a new semester.` };
  }

  if (!student.semesters || typeof student.semesters !== 'object') {
    student.semesters = { '1': [], '2': [], '3': [], '4': [], '5': [], '6': [], '7': [], '8': [], 'S1': [], 'S2': [], 'S3': [], 'S4': [] };
  }

  if (!Array.isArray(student.semesters[semKey])) {
    student.semesters[semKey] = [];
  }

  // Prevent accidental duplicate entry in the same semester
  const norm = course.normalizedCode;
  if (student.semesters[semKey].some(r => normalizeCourseCode(r.code) === norm)) {
    const semLabel = isSummerSemesterKey(semKey) ? `Summer Semester ${semKey}` : `Semester ${semKey}`;
    return {
      ok: false,
      status: 409,
      code: 'DUPLICATE_IN_SEMESTER',
      message: `${course.courseCode} is already present in ${semLabel}.`
    };
  }

  const attemptMeta = deriveBackendAttemptMeta(student.semesters, norm, semKey);
  const validAttemptTypes = new Set(['Regular', 'Backlog', 'Grade Improvement', 'Additional']);
  const finalAttemptType = validAttemptTypes.has(attemptType) ? attemptType : attemptMeta.attemptType;
  const resolvedBasket = (course.basket && String(course.basket).trim()) ? String(course.basket).trim() : 'Open Elective';

  const subjectEntry = {
    code: course.courseCode,
    normalizedCode: norm,
    name: course.courseName,
    credits: Number(course.credits),
    grade: cleanGrade,
    basket: resolvedBasket,
    type: 'Theory',
    instructor: '',
    theorySlot: '',
    labSlot: '',
    labSlot2: '',
    openElectiveId: String(course._id),
    isManual: Boolean(isManual),
    attemptType: finalAttemptType,
    originalAttemptSem: attemptMeta.originalAttemptSem,
    originalAttemptGrade: attemptMeta.originalAttemptGrade
  };

  student.semesters[semKey].push(subjectEntry);

  const semLabel = isSummerSemesterKey(semKey) ? `Summer Semester ${semKey}` : `Semester ${semKey}`;
  student.history.unshift({
    timestamp: new Date().toLocaleString('en-IN'),
    text: `Added ${resolvedBasket} ${course.courseCode} (${course.courseName}, ${course.credits} Cr) to ${semLabel}.`
  });
  if (student.history.length > 50) student.history.pop();

  student.markModified('semesters');
  await student.save();

  return {
    ok: true,
    status: 201,
    subject: subjectEntry,
    course: sanitizeCourse(course),
    summary: buildStudentOpenElectiveSummary(student)
  };
}

/**
 * Combined manual creation + student semester addition across ALL supported baskets:
 * 1. Validates details and checks global catalogue by normalizedCode.
 * 2. Reuses existing global course if found, or creates a new global entry with its basket.
 * 3. Adds the course to ONLY the authenticated student's selected semester with isManual: true.
 */
async function addManualSubjectForStudent({ student, courseCode, courseName, credits, description = '', basket = 'Open Elective', semester, grade = 'S', attemptType = '' }) {
  const catResult = await createGlobalOpenElective({
    courseCode,
    courseName,
    credits,
    description,
    basket,
    createdByUsn: student.usn,
    reuseExisting: true
  });

  if (!catResult.ok) {
    return catResult;
  }

  const regResult = await registerOpenElectiveForStudent({
    student,
    courseId: catResult.course.id,
    courseCode: catResult.course.courseCode,
    semester,
    grade,
    isManual: true,
    attemptType
  });

  if (!regResult.ok) {
    return {
      ...regResult,
      course: catResult.course,
      reused: Boolean(catResult.reused)
    };
  }

  return {
    ...regResult,
    reused: Boolean(catResult.reused)
  };
}

const addManualOpenElectiveForStudent = addManualSubjectForStudent;

/**
 * Deliberate, ownership-safe global catalogue sync when a student edits a manually added subject.
 * - Never modifies student grades or attempts.
 * - Only updates an existing global record if the authenticated student created it (`source === 'student'` & `createdByUsn === authenticatedUsn`).
 * - If the course code changed to a new unused code, creates a new global entry; if the target code already exists, reuses it safely.
 */
async function updateGlobalCatalogueForManualEdit({ previousNormalizedCode = '', courseCode, courseName, credits, basket = 'Open Elective', authenticatedUsn }) {
  await seedDefaultOpenElectives();
  const validated = validateCoursePayload({ courseCode, courseName, credits, basket });
  if (!validated.ok) return validated;

  const { displayCode, normalizedCode: newNorm, cleanName, numericCredits, cleanBasket } = validated;
  const prevNorm = normalizeCourseCode(previousNormalizedCode);
  const cleanUsn = String(authenticatedUsn || '').trim().toUpperCase();

  // Check ownership on the prior catalogue entry if code is being changed
  if (prevNorm && prevNorm !== newNorm) {
    const existingPrev = await OpenElectiveCourse.findOne({ normalizedCode: prevNorm })
      .select('_id courseCode normalizedCode source createdByUsn')
      .lean();
    if (existingPrev) {
      const ownsPrev = existingPrev.source === 'student' &&
        existingPrev.createdByUsn &&
        existingPrev.createdByUsn.toUpperCase() === cleanUsn;
      if (!ownsPrev) {
        return {
          ok: false,
          status: 403,
          message: 'Only the original creator of this shared catalogue entry can modify it.'
        };
      }
    }
  }

  const existingTarget = await OpenElectiveCourse.findOne({ normalizedCode: newNorm })
    .select('_id courseCode normalizedCode courseName credits description basket source createdByUsn createdAt');

  if (existingTarget) {
    const ownsTarget =
      existingTarget.source === 'student' &&
      existingTarget.createdByUsn &&
      existingTarget.createdByUsn.toUpperCase() === cleanUsn;

    if (!ownsTarget) {
      return {
        ok: false,
        status: 403,
        message: 'Only the original creator can update this shared catalogue entry.'
      };
    }

    if (prevNorm && prevNorm !== newNorm) {
      return {
        ok: false,
        status: 409,
        message: `Course ${existingTarget.courseCode} (${existingTarget.courseName}) already exists in the global catalogue.`
      };
    }

    existingTarget.courseCode = displayCode;
    existingTarget.courseName = cleanName;
    existingTarget.credits = numericCredits;
    existingTarget.basket = cleanBasket;
    await existingTarget.save();
    return { ok: true, status: 200, updated: true, reused: false, course: sanitizeCourse(existingTarget) };
  }

  return createGlobalOpenElective({
    courseCode: displayCode,
    courseName: cleanName,
    credits: numericCredits,
    basket: cleanBasket,
    createdByUsn: cleanUsn,
    reuseExisting: true
  });
}

function isRowOpenElective(row, catalogueCodeSet) {
  if (!row || typeof row !== 'object') return false;
  if (row.basket) return row.basket === 'Open Elective';
  const norm = normalizeCourseCode(row.code);
  if (DEFAULT_OE_CODES.has(norm)) return true;
  if (catalogueCodeSet && catalogueCodeSet.has(norm)) return true;
  return false;
}

/**
 * Build Open Elective Credit History directly from the student's semester records.
 */
function buildStudentOpenElectiveSummary(student, catalogueCodeSet = null) {
  const entries = [];
  const semestersObj = (student && student.semesters && typeof student.semesters === 'object') ? student.semesters : {};

  for (const sKey of ALL_SEMESTER_KEYS) {
    const list = Array.isArray(semestersObj[sKey]) ? semestersObj[sKey] : [];
    for (const row of list) {
      if (!row || !row.code || !isRowOpenElective(row, catalogueCodeSet)) continue;
      const g = String(row.grade || 'S').trim().toUpperCase();
      const passed = PASS_GRADES.has(g);
      const failed = FAIL_GRADES.has(g);
      const norm = normalizeCourseCode(row.code);
      entries.push({
        courseId: row.openElectiveId ? String(row.openElectiveId) : null,
        courseCode: row.code,
        normalizedCode: norm,
        courseName: row.name,
        credits: Number(row.credits || 0),
        semester: isSummerSemesterKey(sKey) ? sKey : Number(sKey),
        semesterId: sKey,
        grade: g,
        status: passed ? 'passed' : (failed ? 'failed' : 'active'),
        passed
      });
    }
  }

  const earnedByCode = new Map();
  let passedCount = 0;
  let failedCount = 0;
  let activeCount = 0;

  for (const r of entries) {
    if (r.passed) {
      if (!earnedByCode.has(r.normalizedCode)) {
        earnedByCode.set(r.normalizedCode, Number(r.credits || 0));
        passedCount++;
      }
    } else if (r.status === 'failed') {
      failedCount++;
    } else {
      activeCount++;
    }
  }

  let earnedCredits = 0;
  for (const cr of earnedByCode.values()) {
    earnedCredits += cr;
  }

  const seenCredited = new Set();
  const creditHistory = entries.map(r => {
    let creditsAwarded = 0;
    if (r.passed && !seenCredited.has(r.normalizedCode)) {
      creditsAwarded = r.credits;
      seenCredited.add(r.normalizedCode);
    }
    return {
      ...r,
      creditsAwarded,
      completionLabel: r.passed
        ? 'Completed (Passed)'
        : (r.status === 'failed' ? 'Failed' : 'In Progress')
    };
  });

  return {
    registrations: entries,
    creditHistory,
    stats: {
      earnedCredits,
      requiredCredits: OPEN_ELECTIVE_REQUIRED_CREDITS,
      remainingCredits: Math.max(0, OPEN_ELECTIVE_REQUIRED_CREDITS - earnedCredits),
      passedCount,
      failedCount,
      activeCount,
      totalRegistrations: entries.length
    }
  };
}

module.exports = {
  PASS_GRADES,
  FAIL_GRADES,
  ALLOWED_INPUT_GRADES,
  OPEN_ELECTIVE_REQUIRED_CREDITS,
  DEFAULT_OPEN_ELECTIVES,
  normalizeCourseCode,
  formatDisplayCode,
  seedDefaultOpenElectives,
  getGlobalCatalogue,
  createGlobalOpenElective,
  registerOpenElectiveForStudent,
  addManualSubjectForStudent,
  addManualOpenElectiveForStudent,
  updateGlobalCatalogueForManualEdit,
  buildStudentOpenElectiveSummary
};
