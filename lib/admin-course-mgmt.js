const mongoose = require('mongoose');
const Course = require('../models/Course');
const { normalizeCourseCode, formatDisplayCode, VALID_SEMESTERS } = Course;
const CourseCategory = require('../models/CourseCategory');
const { normalizeCategoryName } = CourseCategory;
const OpenElectiveCourse = require('../models/OpenElectiveCourse');
const Student = require('../models/Student');
const { DEFAULT_OPEN_ELECTIVES, seedDefaultOpenElectives } = require('./open-electives');
const { DEFAULT_CATEGORIES, DEFAULT_CURRICULUM_COURSES } = require('./admin-course-seed');
const { parseSafeJsonBody } = require('./request-security');

let seedPromise = null;

function escapeRegex(v) {
  return String(v || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeSemesterList(input) {
  const arr = Array.isArray(input)
    ? input
    : (typeof input === 'string' && input.trim() ? input.split(',') : []);
  const set = new Set();
  for (const item of arr) {
    const clean = String(item || '').trim().toUpperCase();
    if (!clean) continue;
    if (!VALID_SEMESTERS.includes(clean)) {
      return { ok: false, message: `Invalid semester "${clean}". Allowed values: 1–8 and S1–S4.` };
    }
    set.add(clean);
  }
  const ordered = Array.from(set).sort((a, b) => VALID_SEMESTERS.indexOf(a) - VALID_SEMESTERS.indexOf(b));
  return { ok: true, semesters: ordered };
}

async function ensureCourseCatalogueSeeded() {
  if (!seedPromise) {
    seedPromise = (async () => {
      try {
        await seedDefaultOpenElectives();

        const catOps = DEFAULT_CATEGORIES.map(cat => ({
          updateOne: {
            filter: { normalizedName: normalizeCategoryName(cat.name) },
            update: {
              $setOnInsert: {
                name: cat.name,
                normalizedName: normalizeCategoryName(cat.name),
                description: `${cat.name} curriculum basket`,
                requiredCredits: Number(cat.requiredCredits || 0),
                isActive: true,
                isSystem: Boolean(cat.isSystem)
              }
            },
            upsert: true
          }
        }));
        if (catOps.length) {
          await CourseCategory.bulkWrite(catOps, { ordered: false }).catch(err => {
            if (err && err.code !== 11000) console.warn('CourseCategory seed warning:', err.message);
          });
        }

        const courseMap = new Map();
        for (const c of DEFAULT_CURRICULUM_COURSES) {
          const norm = normalizeCourseCode(c.code);
          if (!norm || courseMap.has(norm)) continue;
          courseMap.set(norm, {
            courseCode: formatDisplayCode(c.code),
            normalizedCode: norm,
            courseName: String(c.name || '').trim(),
            credits: Number(c.credits || 0),
            category: c.basket || 'Program Core',
            courseType: c.courseType || 'Theory',
            description: '',
            semesters: [],
            status: 'active',
            isOpenElective: c.basket === 'Open Elective',
            source: 'builtin'
          });
        }

        for (const oe of DEFAULT_OPEN_ELECTIVES) {
          const norm = normalizeCourseCode(oe.courseCode);
          if (!norm || courseMap.has(norm)) continue;
          courseMap.set(norm, {
            courseCode: formatDisplayCode(oe.courseCode),
            normalizedCode: norm,
            courseName: String(oe.courseName || '').trim(),
            credits: Number(oe.credits || 0),
            category: 'Open Elective',
            courseType: 'Open Elective',
            description: '',
            semesters: [],
            status: 'active',
            isOpenElective: true,
            source: 'builtin'
          });
        }

        // Also pull any student-created OpenElectiveCourse rows not yet mirrored in Course
        const existingOes = await OpenElectiveCourse.find({}).lean();
        for (const oe of existingOes) {
          const norm = normalizeCourseCode(oe.normalizedCode || oe.courseCode);
          if (!norm || courseMap.has(norm)) continue;
          const cat = oe.basket && String(oe.basket).trim() ? String(oe.basket).trim() : 'Open Elective';
          courseMap.set(norm, {
            courseCode: formatDisplayCode(oe.courseCode),
            normalizedCode: norm,
            courseName: String(oe.courseName || '').trim(),
            credits: Number(oe.credits || 0),
            category: cat,
            courseType: cat === 'Open Elective' ? 'Open Elective' : 'Theory',
            description: oe.description || '',
            semesters: [],
            status: oe.status === 'archived' ? 'archived' : 'active',
            isOpenElective: cat === 'Open Elective',
            source: oe.source === 'seed' ? 'builtin' : (oe.source || 'student')
          });
        }

        const courseOps = Array.from(courseMap.values()).map(doc => ({
          updateOne: {
            filter: { normalizedCode: doc.normalizedCode },
            update: { $setOnInsert: doc },
            upsert: true
          }
        }));
        if (courseOps.length) {
          await Course.bulkWrite(courseOps, { ordered: false }).catch(err => {
            if (err && err.code !== 11000) console.warn('Course seed warning:', err.message);
          });
        }
      } catch (err) {
        console.warn('ensureCourseCatalogueSeeded warning:', err.message);
        seedPromise = null;
      }
    })();
  }
  return seedPromise;
}

async function countStudentsReferencingCourse(normalizedCode, oeId = null) {
  const norm = normalizeCourseCode(normalizedCode);
  if (!norm) return 0;
  const spacedRx = new RegExp(`^\\s*${escapeRegex(norm).split('').join('\\s*')}\\s*$`, 'i');

  const orClauses = VALID_SEMESTERS.map(semKey => ({
    $or: [
      { [`semesters.${semKey}.normalizedCode`]: norm },
      { [`semesters.${semKey}.code`]: spacedRx }
    ]
  }));

  orClauses.push({ 'openElectiveRegistrations.normalizedCode': norm });
  if (oeId) {
    orClauses.push({ 'openElectiveRegistrations.courseId': String(oeId) });
  }

  return Student.countDocuments({ $or: orClauses });
}

async function syncOpenElectiveMirrorFromCourse(courseDoc) {
  if (!courseDoc) return;
  const isOe = Boolean(courseDoc.isOpenElective || String(courseDoc.category || '').trim() === 'Open Elective');
  if (!isOe) return;

  await OpenElectiveCourse.findOneAndUpdate(
    { normalizedCode: courseDoc.normalizedCode },
    {
      $set: {
        courseCode: courseDoc.courseCode,
        normalizedCode: courseDoc.normalizedCode,
        courseName: courseDoc.courseName,
        credits: Number(courseDoc.credits),
        description: courseDoc.description || '',
        basket: 'Open Elective',
        status: courseDoc.status === 'archived' ? 'archived' : 'active',
        archivedAt: courseDoc.status === 'archived' ? (courseDoc.archivedAt || new Date()) : null,
        updatedByAdminId: 'admin'
      },
      $setOnInsert: {
        source: 'admin'
      }
    },
    { upsert: true, new: true }
  );
}

async function syncCourseMirrorFromOpenElective(oeDoc) {
  if (!oeDoc) return;
  const isArchived = oeDoc.status === 'archived';
  await Course.findOneAndUpdate(
    { normalizedCode: oeDoc.normalizedCode },
    {
      $set: {
        courseCode: oeDoc.courseCode,
        normalizedCode: oeDoc.normalizedCode,
        courseName: oeDoc.courseName,
        credits: Number(oeDoc.credits),
        description: oeDoc.description || '',
        category: oeDoc.basket && String(oeDoc.basket).trim() ? String(oeDoc.basket).trim() : 'Open Elective',
        courseType: 'Open Elective',
        isOpenElective: true,
        status: isArchived ? 'archived' : 'active',
        archivedAt: isArchived ? (oeDoc.archivedAt || new Date()) : null,
        updatedByAdminId: 'admin'
      },
      $setOnInsert: {
        semesters: [],
        source: 'admin'
      }
    },
    { upsert: true, new: true }
  );
}

function sanitizeCourseRow(doc) {
  return {
    id: String(doc._id),
    courseCode: doc.courseCode,
    normalizedCode: doc.normalizedCode,
    courseName: doc.courseName,
    credits: Number(doc.credits),
    category: doc.category || 'Program Core',
    courseType: doc.courseType || 'Theory',
    description: doc.description || '',
    semesters: Array.isArray(doc.semesters) ? doc.semesters : [],
    status: doc.status === 'archived' ? 'archived' : 'active',
    isOpenElective: Boolean(doc.isOpenElective || doc.category === 'Open Elective'),
    source: doc.source || 'admin',
    archivedAt: doc.archivedAt || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null
  };
}

function validateAdminCourseInput(body, { partial = false } = {}) {
  const displayCode = formatDisplayCode(body.courseCode || body.code);
  const normalizedCode = normalizeCourseCode(body.courseCode || body.code);
  const cleanName = String(body.courseName || body.name || '').trim().replace(/\s+/g, ' ');
  const creditsRaw = body.credits;
  const numericCredits = creditsRaw === '' || creditsRaw === null || creditsRaw === undefined ? NaN : Number(creditsRaw);
  const category = String(body.category || body.basket || '').trim().replace(/\s+/g, ' ');
  const courseType = String(body.courseType || 'Theory').trim().replace(/\s+/g, ' ') || 'Theory';
  const description = String(body.description || '').trim();
  const status = String(body.status || 'active').trim().toLowerCase() === 'archived' ? 'archived' : 'active';

  if (!partial || body.courseCode !== undefined || body.code !== undefined) {
    if (!normalizedCode || normalizedCode.length < 2 || normalizedCode.length > 24 || !/[A-Z0-9]/.test(normalizedCode)) {
      return { ok: false, message: 'Course Code is required (2–24 alphanumeric characters).' };
    }
  }
  if (!partial || body.courseName !== undefined || body.name !== undefined) {
    if (!cleanName || cleanName.length < 2 || cleanName.length > 160) {
      return { ok: false, message: 'Course Name is required (2–160 characters).' };
    }
  }
  if (!partial || body.credits !== undefined) {
    if (!Number.isFinite(numericCredits) || numericCredits < 0 || numericCredits > 20) {
      return { ok: false, message: 'Credits must be a valid number between 0 and 20.' };
    }
  }
  if (!partial || body.category !== undefined || body.basket !== undefined) {
    if (!category || category.length > 80) {
      return { ok: false, message: 'Course Category is required.' };
    }
  }
  if (description.length > 600) {
    return { ok: false, message: 'Description must be 600 characters or fewer.' };
  }

  let semesters = undefined;
  if (!partial || body.semesters !== undefined || body.semester !== undefined) {
    const semInput = body.semesters !== undefined ? body.semesters : (body.semester ? [body.semester] : []);
    const semNorm = normalizeSemesterList(semInput);
    if (!semNorm.ok) return { ok: false, message: semNorm.message };
    semesters = semNorm.semesters;
  }

  return {
    ok: true,
    displayCode,
    normalizedCode,
    cleanName,
    numericCredits,
    category,
    courseType,
    description,
    semesters,
    status
  };
}

/**
 * Used by student-facing /api/open-electives/catalogue to merge admin-managed active courses,
 * active categories, and archived course codes cleanly without breaking legacy/offline records.
 */
async function getActiveStudentCatalogueOverlay() {
  await ensureCourseCatalogueSeeded();

  const [activeCourses, archivedCourses, archivedOes, activeCats] = await Promise.all([
    Course.find({ status: { $ne: 'archived' } })
      .select('courseCode normalizedCode courseName credits category courseType description semesters isOpenElective')
      .sort({ courseCode: 1 })
      .lean(),
    Course.find({ status: 'archived' }).select('normalizedCode').lean(),
    OpenElectiveCourse.find({ status: 'archived' }).select('normalizedCode').lean(),
    CourseCategory.find({ isActive: true }).select('name requiredCredits').sort({ name: 1 }).lean()
  ]);

  const archivedSet = new Set();
  for (const c of archivedCourses) if (c.normalizedCode) archivedSet.add(c.normalizedCode);
  for (const o of archivedOes) if (o.normalizedCode) archivedSet.add(o.normalizedCode);

  return {
    managedCourses: activeCourses.map(c => ({
      code: c.courseCode,
      normalizedCode: c.normalizedCode,
      name: c.courseName,
      credits: Number(c.credits),
      basket: c.category || 'Program Core',
      courseType: c.courseType || 'Theory',
      description: c.description || '',
      semesters: Array.isArray(c.semesters) ? c.semesters : [],
      isOpenElective: Boolean(c.isOpenElective || c.category === 'Open Elective')
    })),
    archivedCourseCodes: Array.from(archivedSet),
    activeCategories: activeCats.map(cat => ({
      name: cat.name,
      requiredCredits: Number(cat.requiredCredits || 0)
    }))
  };
}

async function handleCourseManagementRequest({ req, res, subpath, method, correlationId, recordAdminAudit }) {
  await ensureCourseCatalogueSeeded();

  // 1. GET /api/admin/course-management/dashboard
  if (subpath === '/course-management/dashboard' && method === 'GET') {
    const [
      totalCourses,
      activeCourses,
      archivedCourses,
      openElectivesActive,
      openElectivesArchived,
      categoriesTotal,
      categoriesActive,
      semesterAgg,
      unassignedCount,
      recentCoursesRaw,
      categoryBreakdownAgg
    ] = await Promise.all([
      Course.countDocuments({}),
      Course.countDocuments({ status: 'active' }),
      Course.countDocuments({ status: 'archived' }),
      OpenElectiveCourse.countDocuments({ status: { $ne: 'archived' } }),
      OpenElectiveCourse.countDocuments({ status: 'archived' }),
      CourseCategory.countDocuments({}),
      CourseCategory.countDocuments({ isActive: true }),
      Course.aggregate([
        { $match: { status: 'active' } },
        { $unwind: '$semesters' },
        { $group: { _id: '$semesters', count: { $sum: 1 }, credits: { $sum: '$credits' } } }
      ]),
      Course.countDocuments({ status: 'active', $or: [{ semesters: { $size: 0 } }, { semesters: { $exists: false } }] }),
      Course.find({}).sort({ updatedAt: -1, createdAt: -1 }).limit(10).lean(),
      Course.aggregate([
        { $match: { status: 'active' } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1 } }
      ])
    ]);

    const semMap = new Map((semesterAgg || []).map(x => [x._id, { count: x.count, credits: x.credits }]));
    const bySemester = VALID_SEMESTERS.map(sem => ({
      semester: sem,
      label: sem.startsWith('S') ? `Summer ${sem}` : `Semester ${sem}`,
      count: (semMap.get(sem) && semMap.get(sem).count) || 0,
      credits: (semMap.get(sem) && semMap.get(sem).credits) || 0
    }));

    return res.status(200).json({
      success: true,
      stats: {
        totalCourses,
        activeCourses,
        archivedCourses,
        openElectiveCount: openElectivesActive,
        openElectiveArchivedCount: openElectivesArchived,
        categoriesTotal,
        categoriesActive,
        unassignedActiveCourses: unassignedCount
      },
      bySemester,
      categoryBreakdown: (categoryBreakdownAgg || []).map(c => ({ category: c._id || 'Uncategorized', count: c.count })),
      recentCourses: recentCoursesRaw.map(sanitizeCourseRow)
    });
  }

  // 2. GET /api/admin/course-management/courses
  if (subpath === '/course-management/courses' && method === 'GET') {
    const q = String(req.query.q || '').trim();
    const semester = String(req.query.semester || 'all').trim().toUpperCase();
    const category = String(req.query.category || 'all').trim();
    const status = String(req.query.status || 'all').trim().toLowerCase();
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));

    const filter = {};
    if (status === 'active' || status === 'archived') {
      filter.status = status;
    }
    if (category && category !== 'all') {
      filter.category = category;
    }
    if (semester && semester !== 'ALL') {
      if (semester === 'UNASSIGNED') {
        filter.$or = [{ semesters: { $size: 0 } }, { semesters: { $exists: false } }];
      } else if (VALID_SEMESTERS.includes(semester)) {
        filter.semesters = semester;
      }
    }
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      const qOr = [{ courseCode: rx }, { normalizedCode: rx }, { courseName: rx }, { category: rx }];
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, { $or: qOr }];
        delete filter.$or;
      } else {
        filter.$or = qOr;
      }
    }

    const [total, items, categories] = await Promise.all([
      Course.countDocuments(filter),
      Course.find(filter)
        .sort({ status: 1, courseCode: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      CourseCategory.find({}).sort({ name: 1 }).lean()
    ]);

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      courses: items.map(sanitizeCourseRow),
      categories: categories.map(c => ({
        id: String(c._id),
        name: c.name,
        isActive: Boolean(c.isActive),
        requiredCredits: Number(c.requiredCredits || 0)
      }))
    });
  }

  // 3. POST /api/admin/course-management/courses
  if (subpath === '/course-management/courses' && method === 'POST') {
    const body = parseSafeJsonBody(req, { maxBytes: 32 * 1024 });
    const v = validateAdminCourseInput(body);
    if (!v.ok) {
      return res.status(400).json({ success: false, message: v.message });
    }

    const duplicate = await Course.findOne({ normalizedCode: v.normalizedCode }).lean();
    if (duplicate) {
      return res.status(409).json({
        success: false,
        duplicate: true,
        message: `Course code ${duplicate.courseCode} already exists (${duplicate.courseName}). Duplicate course codes are not allowed.`
      });
    }

    // Ensure selected category exists as a CourseCategory
    const normCat = normalizeCategoryName(v.category);
    let catDoc = await CourseCategory.findOne({ normalizedName: normCat });
    if (!catDoc) {
      catDoc = await CourseCategory.create({
        name: v.category,
        normalizedName: normCat,
        description: `${v.category} courses`,
        isActive: true,
        isSystem: false
      });
    }

    const isOpenElective = catDoc.name === 'Open Elective' || v.courseType === 'Open Elective';
    const created = await Course.create({
      courseCode: v.displayCode,
      normalizedCode: v.normalizedCode,
      courseName: v.cleanName,
      credits: v.numericCredits,
      category: catDoc.name,
      courseType: isOpenElective ? 'Open Elective' : v.courseType,
      description: v.description,
      semesters: v.semesters || [],
      status: v.status,
      isOpenElective,
      source: 'admin',
      archivedAt: v.status === 'archived' ? new Date() : null,
      archivedBy: v.status === 'archived' ? 'admin' : '',
      createdByAdminId: 'admin',
      updatedByAdminId: 'admin'
    });

    await syncOpenElectiveMirrorFromCourse(created);

    await recordAdminAudit({
      action: 'ADMIN_CREATE_COURSE',
      targetResource: created.normalizedCode,
      status: 'success',
      details: {
        courseCode: created.courseCode,
        courseName: created.courseName,
        category: created.category,
        credits: created.credits,
        semesters: created.semesters
      },
      correlationId
    });

    return res.status(201).json({
      success: true,
      message: `Course ${created.courseCode} created successfully.`,
      course: sanitizeCourseRow(created)
    });
  }

  // 4. GET / PUT / DELETE /api/admin/course-management/courses/:id
  const courseIdMatch = subpath.match(/^\/course-management\/courses\/([a-f0-9]{24})$/i);
  if (courseIdMatch) {
    const id = courseIdMatch[1];
    const existing = await Course.findById(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Course not found.' });
    }

    if (method === 'GET') {
      const referencedByStudentsCount = await countStudentsReferencingCourse(existing.normalizedCode);
      return res.status(200).json({
        success: true,
        course: {
          ...sanitizeCourseRow(existing),
          referencedByStudentsCount
        }
      });
    }

    if (method === 'PUT') {
      const body = parseSafeJsonBody(req, { maxBytes: 32 * 1024 });
      const v = validateAdminCourseInput(body, { partial: true });
      if (!v.ok) {
        return res.status(400).json({ success: false, message: v.message });
      }

      if (v.normalizedCode && v.normalizedCode !== existing.normalizedCode) {
        const dup = await Course.findOne({ normalizedCode: v.normalizedCode, _id: { $ne: existing._id } }).lean();
        if (dup) {
          return res.status(409).json({
            success: false,
            message: `Another course with code ${dup.courseCode} already exists.`
          });
        }
        existing.courseCode = v.displayCode;
        existing.normalizedCode = v.normalizedCode;
      }

      if (body.courseName !== undefined || body.name !== undefined) existing.courseName = v.cleanName;
      if (body.credits !== undefined) existing.credits = v.numericCredits;
      if (body.category !== undefined || body.basket !== undefined) {
        const catDoc = await CourseCategory.findOne({ normalizedName: normalizeCategoryName(v.category) });
        existing.category = catDoc ? catDoc.name : v.category;
      }
      if (body.courseType !== undefined) existing.courseType = v.courseType;
      if (body.description !== undefined) existing.description = v.description;
      if (v.semesters !== undefined) existing.semesters = v.semesters;
      if (body.status !== undefined) {
        existing.status = v.status;
        existing.archivedAt = v.status === 'archived' ? (existing.archivedAt || new Date()) : null;
        existing.archivedBy = v.status === 'archived' ? 'admin' : '';
      }
      existing.isOpenElective = existing.category === 'Open Elective' || existing.courseType === 'Open Elective';
      existing.updatedByAdminId = 'admin';
      await existing.save();

      await syncOpenElectiveMirrorFromCourse(existing);

      await recordAdminAudit({
        action: 'ADMIN_UPDATE_COURSE',
        targetResource: existing.normalizedCode,
        status: 'success',
        details: { courseCode: existing.courseCode, courseName: existing.courseName, status: existing.status },
        correlationId
      });

      return res.status(200).json({
        success: true,
        message: `Course ${existing.courseCode} updated.`,
        course: sanitizeCourseRow(existing)
      });
    }

    if (method === 'DELETE') {
      const refCount = await countStudentsReferencingCourse(existing.normalizedCode);
      if (refCount > 0) {
        await recordAdminAudit({
          action: 'ADMIN_DELETE_COURSE_BLOCKED',
          targetResource: existing.normalizedCode,
          status: 'blocked',
          details: { refCount },
          correlationId
        });
        return res.status(409).json({
          success: false,
          inUse: true,
          referencedByStudentsCount: refCount,
          message: `Cannot permanently delete ${existing.courseCode} because it is referenced in ${refCount} student academic record(s). Use Archive instead to hide it from new selection while preserving student grades.`
        });
      }

      await Course.deleteOne({ _id: existing._id });
      if (existing.isOpenElective || existing.category === 'Open Elective') {
        await OpenElectiveCourse.deleteOne({ normalizedCode: existing.normalizedCode });
      }

      await recordAdminAudit({
        action: 'ADMIN_DELETE_COURSE',
        targetResource: existing.normalizedCode,
        status: 'success',
        details: { courseCode: existing.courseCode, courseName: existing.courseName },
        correlationId
      });

      return res.status(200).json({
        success: true,
        message: `Course ${existing.courseCode} permanently deleted.`
      });
    }
  }

  // 5. POST /api/admin/course-management/courses/:id/archive or /restore
  const courseArchiveMatch = subpath.match(/^\/course-management\/courses\/([a-f0-9]{24})\/(archive|restore)$/i);
  if (courseArchiveMatch && method === 'POST') {
    const [, id, op] = courseArchiveMatch;
    const course = await Course.findById(id);
    if (!course) {
      return res.status(404).json({ success: false, message: 'Course not found.' });
    }
    const archiving = op.toLowerCase() === 'archive';
    course.status = archiving ? 'archived' : 'active';
    course.archivedAt = archiving ? new Date() : null;
    course.archivedBy = archiving ? 'admin' : '';
    course.updatedByAdminId = 'admin';
    await course.save();

    await syncOpenElectiveMirrorFromCourse(course);

    await recordAdminAudit({
      action: archiving ? 'ADMIN_ARCHIVE_COURSE' : 'ADMIN_RESTORE_COURSE',
      targetResource: course.normalizedCode,
      status: 'success',
      details: { courseCode: course.courseCode, courseName: course.courseName },
      correlationId
    });

    return res.status(200).json({
      success: true,
      message: `Course ${course.courseCode} ${archiving ? 'archived' : 'restored'}.`,
      course: sanitizeCourseRow(course)
    });
  }

  // 6. OPEN ELECTIVES MANAGEMENT (/course-management/open-electives...)
  if (subpath === '/course-management/open-electives' && method === 'GET') {
    const q = String(req.query.q || '').trim();
    const status = String(req.query.status || 'all').trim().toLowerCase();
    const filter = {};
    if (status === 'active') filter.status = { $ne: 'archived' };
    else if (status === 'archived') filter.status = 'archived';
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      filter.$or = [{ courseCode: rx }, { normalizedCode: rx }, { courseName: rx }, { description: rx }];
    }

    const docs = await OpenElectiveCourse.find(filter)
      .select('_id courseCode normalizedCode courseName credits description basket source status archivedAt createdAt updatedAt')
      .sort({ status: 1, courseCode: 1 })
      .lean();

    return res.status(200).json({
      success: true,
      openElectives: docs.map(d => ({
        id: String(d._id),
        courseCode: d.courseCode,
        normalizedCode: d.normalizedCode,
        courseName: d.courseName,
        credits: Number(d.credits),
        description: d.description || '',
        basket: d.basket || 'Open Elective',
        source: d.source || 'student',
        status: d.status === 'archived' ? 'archived' : 'active',
        archivedAt: d.archivedAt || null,
        updatedAt: d.updatedAt || d.createdAt || null
      }))
    });
  }

  if (subpath === '/course-management/open-electives' && method === 'POST') {
    const body = parseSafeJsonBody(req, { maxBytes: 24 * 1024 });
    const v = validateAdminCourseInput({ ...body, category: 'Open Elective', courseType: 'Open Elective' });
    if (!v.ok) {
      return res.status(400).json({ success: false, message: v.message });
    }

    const existing = await OpenElectiveCourse.findOne({ normalizedCode: v.normalizedCode }).lean();
    if (existing) {
      return res.status(409).json({
        success: false,
        message: `Open Elective ${existing.courseCode} (${existing.courseName}) already exists.`
      });
    }

    const created = await OpenElectiveCourse.create({
      courseCode: v.displayCode,
      normalizedCode: v.normalizedCode,
      courseName: v.cleanName,
      credits: v.numericCredits,
      description: v.description,
      basket: 'Open Elective',
      source: 'admin',
      status: 'active',
      updatedByAdminId: 'admin'
    });

    await syncCourseMirrorFromOpenElective(created);

    await recordAdminAudit({
      action: 'ADMIN_CREATE_OPEN_ELECTIVE',
      targetResource: created.normalizedCode,
      status: 'success',
      details: { courseCode: created.courseCode, courseName: created.courseName, credits: created.credits },
      correlationId
    });

    return res.status(201).json({
      success: true,
      message: `Open Elective ${created.courseCode} added to shared catalogue.`,
      openElective: {
        id: String(created._id),
        courseCode: created.courseCode,
        normalizedCode: created.normalizedCode,
        courseName: created.courseName,
        credits: Number(created.credits),
        description: created.description || '',
        basket: 'Open Elective',
        source: created.source,
        status: 'active'
      }
    });
  }

  const oeEditMatch = subpath.match(/^\/course-management\/open-electives\/([a-f0-9]{24})$/i);
  if (oeEditMatch && method === 'PUT') {
    const id = oeEditMatch[1];
    const existing = await OpenElectiveCourse.findById(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Open Elective course not found.' });
    }
    const body = parseSafeJsonBody(req, { maxBytes: 24 * 1024 });
    const v = validateAdminCourseInput({ ...body, category: existing.basket || 'Open Elective' }, { partial: true });
    if (!v.ok) {
      return res.status(400).json({ success: false, message: v.message });
    }

    if (v.normalizedCode && v.normalizedCode !== existing.normalizedCode) {
      const dup = await OpenElectiveCourse.findOne({ normalizedCode: v.normalizedCode, _id: { $ne: existing._id } }).lean();
      if (dup) {
        return res.status(409).json({ success: false, message: `Open Elective code ${dup.courseCode} already exists.` });
      }
      existing.courseCode = v.displayCode;
      existing.normalizedCode = v.normalizedCode;
    }
    if (body.courseName !== undefined || body.name !== undefined) existing.courseName = v.cleanName;
    if (body.credits !== undefined) existing.credits = v.numericCredits;
    if (body.description !== undefined) existing.description = v.description;
    existing.updatedByAdminId = 'admin';
    await existing.save();

    await syncCourseMirrorFromOpenElective(existing);

    await recordAdminAudit({
      action: 'ADMIN_UPDATE_OPEN_ELECTIVE',
      targetResource: existing.normalizedCode,
      status: 'success',
      details: { courseCode: existing.courseCode, courseName: existing.courseName, credits: existing.credits },
      correlationId
    });

    return res.status(200).json({
      success: true,
      message: `Open Elective ${existing.courseCode} updated.`,
      openElective: existing
    });
  }

  const oeArchiveMatch = subpath.match(/^\/course-management\/open-electives\/([a-f0-9]{24})\/(archive|restore)$/i);
  if (oeArchiveMatch && method === 'POST') {
    const [, id, op] = oeArchiveMatch;
    const oe = await OpenElectiveCourse.findById(id);
    if (!oe) {
      return res.status(404).json({ success: false, message: 'Open Elective course not found.' });
    }
    const archiving = op.toLowerCase() === 'archive';
    oe.status = archiving ? 'archived' : 'active';
    oe.archivedAt = archiving ? new Date() : null;
    oe.updatedByAdminId = 'admin';
    await oe.save();

    await syncCourseMirrorFromOpenElective(oe);

    await recordAdminAudit({
      action: archiving ? 'ADMIN_ARCHIVE_OPEN_ELECTIVE' : 'ADMIN_RESTORE_OPEN_ELECTIVE',
      targetResource: oe.normalizedCode,
      status: 'success',
      details: { courseCode: oe.courseCode, courseName: oe.courseName },
      correlationId
    });

    return res.status(200).json({
      success: true,
      message: `Open Elective ${oe.courseCode} ${archiving ? 'archived' : 'restored'}.`
    });
  }

  // 7. COURSE CATEGORIES CRUD (/course-management/categories...)
  if (subpath === '/course-management/categories' && method === 'GET') {
    const [cats, countsAgg] = await Promise.all([
      CourseCategory.find({}).sort({ name: 1 }).lean(),
      Course.aggregate([
        { $group: { _id: '$category', total: { $sum: 1 }, active: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } } } }
      ])
    ]);
    const countsMap = new Map((countsAgg || []).map(x => [x._id, { total: x.total, active: x.active }]));

    return res.status(200).json({
      success: true,
      categories: cats.map(c => ({
        id: String(c._id),
        name: c.name,
        description: c.description || '',
        requiredCredits: Number(c.requiredCredits || 0),
        isActive: Boolean(c.isActive),
        isSystem: Boolean(c.isSystem),
        courseCount: (countsMap.get(c.name) && countsMap.get(c.name).total) || 0,
        activeCourseCount: (countsMap.get(c.name) && countsMap.get(c.name).active) || 0
      }))
    });
  }

  if (subpath === '/course-management/categories' && method === 'POST') {
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const name = String(body.name || '').trim().replace(/\s+/g, ' ');
    const description = String(body.description || '').trim().slice(0, 400);
    const requiredCredits = Number(body.requiredCredits || 0);
    const isActive = body.isActive === undefined ? true : Boolean(body.isActive);

    if (!name || name.length < 2 || name.length > 80) {
      return res.status(400).json({ success: false, message: 'Category name is required (2–80 characters).' });
    }
    if (!Number.isFinite(requiredCredits) || requiredCredits < 0 || requiredCredits > 100) {
      return res.status(400).json({ success: false, message: 'Required credits must be between 0 and 100.' });
    }

    const normalizedName = normalizeCategoryName(name);
    const dup = await CourseCategory.findOne({ normalizedName }).lean();
    if (dup) {
      return res.status(409).json({ success: false, message: `Category "${dup.name}" already exists.` });
    }

    const created = await CourseCategory.create({
      name,
      normalizedName,
      description,
      requiredCredits,
      isActive,
      isSystem: false
    });

    await recordAdminAudit({
      action: 'ADMIN_CREATE_CATEGORY',
      targetResource: created.name,
      status: 'success',
      details: { requiredCredits },
      correlationId
    });

    return res.status(201).json({
      success: true,
      message: `Category "${created.name}" created.`,
      category: {
        id: String(created._id),
        name: created.name,
        description: created.description,
        requiredCredits: created.requiredCredits,
        isActive: created.isActive,
        isSystem: created.isSystem,
        courseCount: 0
      }
    });
  }

  const catIdMatch = subpath.match(/^\/course-management\/categories\/([a-f0-9]{24})$/i);
  if (catIdMatch) {
    const id = catIdMatch[1];
    const cat = await CourseCategory.findById(id);
    if (!cat) {
      return res.status(404).json({ success: false, message: 'Course category not found.' });
    }

    if (method === 'PUT') {
      const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
      const oldName = cat.name;
      if (body.name !== undefined) {
        const nextName = String(body.name || '').trim().replace(/\s+/g, ' ');
        if (!nextName || nextName.length < 2 || nextName.length > 80) {
          return res.status(400).json({ success: false, message: 'Category name must be 2–80 characters.' });
        }
        const nextNorm = normalizeCategoryName(nextName);
        if (nextNorm !== cat.normalizedName) {
          const dup = await CourseCategory.findOne({ normalizedName: nextNorm, _id: { $ne: cat._id } }).lean();
          if (dup) {
            return res.status(409).json({ success: false, message: `Category "${dup.name}" already exists.` });
          }
        }
        cat.name = nextName;
        cat.normalizedName = nextNorm;
      }
      if (body.description !== undefined) cat.description = String(body.description || '').trim().slice(0, 400);
      if (body.requiredCredits !== undefined) {
        const rc = Number(body.requiredCredits);
        if (!Number.isFinite(rc) || rc < 0 || rc > 100) {
          return res.status(400).json({ success: false, message: 'Required credits must be 0–100.' });
        }
        cat.requiredCredits = rc;
      }
      if (body.isActive !== undefined) cat.isActive = Boolean(body.isActive);
      await cat.save();

      if (cat.name !== oldName) {
        await Course.updateMany({ category: oldName }, { $set: { category: cat.name, updatedByAdminId: 'admin' } });
      }

      await recordAdminAudit({
        action: 'ADMIN_UPDATE_CATEGORY',
        targetResource: cat.name,
        status: 'success',
        details: { previousName: oldName, isActive: cat.isActive },
        correlationId
      });

      return res.status(200).json({
        success: true,
        message: `Category "${cat.name}" updated.`,
        category: cat
      });
    }

    if (method === 'DELETE') {
      const inUseCount = await Course.countDocuments({ category: cat.name });
      if (inUseCount > 0) {
        return res.status(409).json({
          success: false,
          inUse: true,
          courseCount: inUseCount,
          message: `Cannot delete category "${cat.name}" because ${inUseCount} course(s) belong to it. Disable the category or reassign those courses first.`
        });
      }
      await CourseCategory.deleteOne({ _id: cat._id });
      await recordAdminAudit({
        action: 'ADMIN_DELETE_CATEGORY',
        targetResource: cat.name,
        status: 'success',
        correlationId
      });
      return res.status(200).json({ success: true, message: `Category "${cat.name}" deleted.` });
    }
  }

  const catAssignMatch = subpath.match(/^\/course-management\/categories\/([a-f0-9]{24})\/assign-courses$/i);
  if (catAssignMatch && method === 'POST') {
    const id = catAssignMatch[1];
    const cat = await CourseCategory.findById(id);
    if (!cat) {
      return res.status(404).json({ success: false, message: 'Category not found.' });
    }
    const body = parseSafeJsonBody(req, { maxBytes: 32 * 1024 });
    const ids = Array.isArray(body.courseIds)
      ? body.courseIds.filter(x => mongoose.Types.ObjectId.isValid(String(x)))
      : [];
    if (!ids.length) {
      return res.status(400).json({ success: false, message: 'Select at least one course to assign.' });
    }
    const result = await Course.updateMany(
      { _id: { $in: ids } },
      { $set: { category: cat.name, isOpenElective: cat.name === 'Open Elective', updatedByAdminId: 'admin' } }
    );

    await recordAdminAudit({
      action: 'ADMIN_ASSIGN_CATEGORY_COURSES',
      targetResource: cat.name,
      status: 'success',
      details: { modifiedCount: result.modifiedCount || 0 },
      correlationId
    });

    return res.status(200).json({
      success: true,
      message: `Assigned ${result.modifiedCount || ids.length} course(s) to "${cat.name}".`
    });
  }

  // 8. SEMESTER ASSIGNMENT (/course-management/semester-assignments)
  if (subpath === '/course-management/semester-assignments' && method === 'GET') {
    const semesterFilter = String(req.query.semester || '').trim().toUpperCase();
    const activeCourses = await Course.find({ status: 'active' }).sort({ courseCode: 1 }).lean();

    const buckets = {};
    for (const s of VALID_SEMESTERS) buckets[s] = [];
    for (const c of activeCourses) {
      const sems = Array.isArray(c.semesters) ? c.semesters : [];
      for (const s of sems) {
        if (buckets[s]) buckets[s].push(sanitizeCourseRow(c));
      }
    }

    return res.status(200).json({
      success: true,
      validSemesters: VALID_SEMESTERS,
      selectedSemester: VALID_SEMESTERS.includes(semesterFilter) ? semesterFilter : '1',
      assignmentsBySemester: buckets,
      activeCourses: activeCourses.map(sanitizeCourseRow)
    });
  }

  if (subpath === '/course-management/semester-assignments' && method === 'POST') {
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const courseId = String(body.courseId || '').trim();
    const semester = String(body.semester || '').trim().toUpperCase();
    const action = String(body.action || 'assign').trim().toLowerCase();

    if (!mongoose.Types.ObjectId.isValid(courseId)) {
      return res.status(400).json({ success: false, message: 'Valid course ID is required.' });
    }
    if (!VALID_SEMESTERS.includes(semester)) {
      return res.status(400).json({ success: false, message: 'Semester must be Regular 1–8 or Summer S1–S4.' });
    }

    const course = await Course.findById(courseId);
    if (!course) {
      return res.status(404).json({ success: false, message: 'Course not found.' });
    }
    if (course.status === 'archived') {
      return res.status(400).json({ success: false, message: 'Archived courses cannot be assigned to semesters. Restore the course first.' });
    }

    const currentSems = Array.isArray(course.semesters) ? course.semesters : [];
    if (action === 'unassign') {
      course.semesters = currentSems.filter(s => s !== semester);
    } else {
      if (currentSems.includes(semester)) {
        return res.status(409).json({
          success: false,
          duplicate: true,
          message: `${course.courseCode} is already assigned to ${semester.startsWith('S') ? 'Summer ' + semester : 'Semester ' + semester}.`
        });
      }
      course.semesters = [...currentSems, semester].sort((a, b) => VALID_SEMESTERS.indexOf(a) - VALID_SEMESTERS.indexOf(b));
    }

    course.updatedByAdminId = 'admin';
    await course.save();

    await recordAdminAudit({
      action: action === 'unassign' ? 'ADMIN_UNASSIGN_COURSE_SEMESTER' : 'ADMIN_ASSIGN_COURSE_SEMESTER',
      targetResource: course.normalizedCode,
      status: 'success',
      details: { courseCode: course.courseCode, semester, semesters: course.semesters },
      correlationId
    });

    return res.status(200).json({
      success: true,
      message: `${course.courseCode} ${action === 'unassign' ? 'removed from' : 'assigned to'} ${semester.startsWith('S') ? 'Summer ' + semester : 'Semester ' + semester}.`,
      course: sanitizeCourseRow(course)
    });
  }

  return null;
}

module.exports = {
  handleCourseManagementRequest,
  ensureCourseCatalogueSeeded,
  getActiveStudentCatalogueOverlay,
  countStudentsReferencingCourse
};
