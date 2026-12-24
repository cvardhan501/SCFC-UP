const Student = require('../models/Student');
const StudentActivity = require('../models/StudentActivity');
const StudentNotification = require('../models/StudentNotification');
const PendingRegistration = require('../models/PendingRegistration');
const CampaignRecipient = require('../models/CampaignRecipient');
const AdminAuditLog = require('../models/AdminAuditLog');
const { recordSystemEvent } = require('./telemetry');
const { parseSafeJsonBody, normalizeUsn } = require('./request-security');

const RECOVERY_WINDOW_DAYS = 7;
const RECOVERY_WINDOW_MS = RECOVERY_WINDOW_DAYS * 24 * 60 * 60 * 1000;

function escapeRegex(v) {
  return String(v || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getEffectiveSemester(doc) {
  if (!doc) return '3';
  const raw = doc.activeSemesterId || String(doc.currentSemester || '3');
  return String(raw).trim().toUpperCase();
}

function sanitizeStudentRow(doc) {
  const nowMs = Date.now();
  const isDeleted = Boolean(doc.isDeleted || doc.accountStatus === 'deleted');
  const restoreUntilMs = doc.restoreUntil ? new Date(doc.restoreUntil).getTime() : 0;
  const remainingMs = isDeleted && restoreUntilMs ? Math.max(0, restoreUntilMs - nowMs) : 0;

  return {
    usn: doc.usn,
    name: doc.name || '',
    email: doc.email || '',
    recoveryEmail: doc.recoveryEmail || '',
    emailVerified: Boolean(doc.emailVerified),
    department: doc.department || '',
    semester: getEffectiveSemester(doc),
    currentSemester: Number(doc.currentSemester || 3),
    activeSemesterId: doc.activeSemesterId || String(doc.currentSemester || 3),
    accountStatus: isDeleted ? 'deleted' : (doc.accountStatus || 'active'),
    isDeleted,
    deletedAt: doc.deletedAt || null,
    deletedBy: doc.deletedBy || '',
    deletionReason: doc.deletionReason || '',
    restoreUntil: doc.restoreUntil || null,
    remainingMs,
    isExpiredForRecovery: Boolean(isDeleted && restoreUntilMs && nowMs >= restoreUntilMs),
    preDeletionStatus: doc.preDeletionStatus || 'active',
    restoredAt: doc.restoredAt || null,
    restoredBy: doc.restoredBy || '',
    suspensionReason: doc.suspensionReason || '',
    suspendedAt: doc.suspendedAt || null,
    suspendedBy: doc.suspendedBy || '',
    registrationDate: doc.createdAt || null,
    firstLoginAt: doc.firstLoginAt || null,
    lastLoginAt: doc.lastLoginAt || null,
    lastActivityAt: doc.lastActivityAt || null,
    loginCount: Number(doc.loginCount || 0)
  };
}

function buildAcademicSummary(student) {
  const semestersObj = student.semesters && typeof student.semesters === 'object' ? student.semesters : {};
  const semesterBreakdown = [];
  let totalSubjects = 0;
  let totalCredits = 0;
  let earnedCredits = 0;
  let openElectiveSubjects = 0;
  const recentCourses = [];
  const PASS_GRADES = new Set(['S', 'A', 'B', 'C', 'D', 'E']);

  for (const semKey of Object.keys(semestersObj)) {
    const list = Array.isArray(semestersObj[semKey]) ? semestersObj[semKey] : [];
    if (!list.length) continue;
    let semCredits = 0;
    for (const sub of list) {
      if (!sub) continue;
      const cr = Number(sub.credits || 0);
      const validCr = Number.isFinite(cr) ? cr : 0;
      const gradeUpper = String(sub.grade || '').trim().toUpperCase();
      semCredits += validCr;
      totalSubjects += 1;
      if (PASS_GRADES.has(gradeUpper)) earnedCredits += validCr;
      if (String(sub.basket || '').trim().toLowerCase() === 'open elective') {
        openElectiveSubjects += 1;
      }
      recentCourses.push({
        semester: semKey,
        code: sub.code || '',
        name: sub.name || '',
        credits: validCr,
        grade: sub.grade || 'S',
        basket: sub.basket || 'General',
        isManual: Boolean(sub.isManual)
      });
    }
    totalCredits += semCredits;
    semesterBreakdown.push({
      semester: semKey,
      subjectCount: list.length,
      credits: semCredits
    });
  }

  return {
    totalSubjects,
    totalCredits,
    earnedCredits,
    openElectiveSubjects,
    openElectiveRegistrationsCount: Array.isArray(student.openElectiveRegistrations) ? student.openElectiveRegistrations.length : 0,
    nptelCoursesCount: Array.isArray(student.nptelCourses) ? student.nptelCourses.length : 0,
    nptelCourses: Array.isArray(student.nptelCourses) ? student.nptelCourses : [],
    semesterBreakdown,
    courses: recentCourses.slice(0, 200)
  };
}

async function computeDeletionImpact(usn) {
  const cleanUsn = normalizeUsn(usn);
  const student = await Student.findOne({ usn: cleanUsn }).lean();
  if (!student) return null;

  const semestersObj = student.semesters && typeof student.semesters === 'object' ? student.semesters : {};
  let semesterSubjectRecords = 0;
  let populatedSemesters = 0;
  for (const k of Object.keys(semestersObj)) {
    const list = Array.isArray(semestersObj[k]) ? semestersObj[k] : [];
    if (list.length > 0) {
      populatedSemesters += 1;
      semesterSubjectRecords += list.length;
    }
  }

  const normalizedEmail = String(student.email || '').trim().toLowerCase();
  const pendingFilter = normalizedEmail
    ? { $or: [{ usn: cleanUsn }, { email: normalizedEmail }] }
    : { usn: cleanUsn };

  const [
    activityLogsCount,
    notificationsCount,
    pendingRegistrationsCount,
    campaignRecipientsCount
  ] = await Promise.all([
    StudentActivity.countDocuments({ usn: cleanUsn }),
    StudentNotification.countDocuments({ usn: cleanUsn }),
    PendingRegistration.countDocuments(pendingFilter),
    CampaignRecipient.countDocuments({ usn: cleanUsn })
  ]);

  const affectedItems = [
    { key: 'studentProfile', label: 'Primary Student Account & Profile', count: 1 },
    { key: 'semesterSubjects', label: `Semester Subject & Grade Records (${populatedSemesters} semesters)`, count: semesterSubjectRecords },
    { key: 'openElectiveRegistrations', label: 'Open Elective Registration Links', count: Array.isArray(student.openElectiveRegistrations) ? student.openElectiveRegistrations.length : 0 },
    { key: 'nptelCourses', label: 'NPTEL Course Records', count: Array.isArray(student.nptelCourses) ? student.nptelCourses.length : 0 },
    { key: 'timetableEntries', label: 'Timetable & Reminder Slots', count: Array.isArray(student.timetable) ? student.timetable.length : 0 },
    { key: 'tasks', label: 'Study Tasks & Planner Items', count: Array.isArray(student.tasks) ? student.tasks.length : 0 },
    { key: 'studentActivities', label: 'Student Activity Logs', count: activityLogsCount },
    { key: 'notifications', label: 'Student Dashboard Notifications', count: notificationsCount },
    { key: 'pendingRegistrations', label: 'Pending Registration Records', count: pendingRegistrationsCount },
    { key: 'campaignRecipients', label: 'Campaign Delivery Receipts', count: campaignRecipientsCount }
  ];

  return {
    student: sanitizeStudentRow(student),
    recoveryDays: RECOVERY_WINDOW_DAYS,
    affectedItems,
    warning: `Soft deletion immediately disables student login and portal access while preserving all academic records in Deleted Students for ${RECOVERY_WINDOW_DAYS} days. An administrator can restore the full account before expiry; after ${RECOVERY_WINDOW_DAYS} days it becomes eligible for permanent purge.`
  };
}

/**
 * Permanently purge ONLY accounts whose 7-day soft-deletion recovery period has expired.
 * Idempotent, never affects active/restored accounts, and never touches shared course records.
 */
async function cleanupExpiredDeletedStudents({ targetUsn = '', correlationId = '', recordAdminAudit = null } = {}) {
  const now = new Date();
  const filter = {
    isDeleted: true,
    restoreUntil: { $ne: null, $lte: now }
  };
  if (targetUsn) {
    filter.usn = normalizeUsn(targetUsn);
  }

  const expiredStudents = await Student.find(filter).select('usn name email deletedAt restoreUntil').lean();
  let purgedCount = 0;
  const purgedUsns = [];

  for (const stu of expiredStudents) {
    // Re-verify expiry atomically inside deleteOne
    const delRes = await Student.deleteOne({
      _id: stu._id,
      isDeleted: true,
      restoreUntil: { $ne: null, $lte: new Date() }
    });
    if (!delRes || delRes.deletedCount === 0) continue;

    const cleanUsn = normalizeUsn(stu.usn);
    const normalizedEmail = String(stu.email || '').trim().toLowerCase();
    const pendingFilter = normalizedEmail
      ? { $or: [{ usn: cleanUsn }, { email: normalizedEmail }] }
      : { usn: cleanUsn };

    await Promise.all([
      StudentActivity.deleteMany({ usn: cleanUsn }),
      StudentNotification.deleteMany({ usn: cleanUsn }),
      PendingRegistration.deleteMany(pendingFilter)
    ]);

    purgedCount += 1;
    purgedUsns.push(cleanUsn);

    if (typeof recordAdminAudit === 'function') {
      await recordAdminAudit({
        action: 'ADMIN_PERMANENT_DELETE_EXPIRED_STUDENT',
        targetUsn: cleanUsn,
        targetResource: 'student_recovery_purge',
        status: 'success',
        details: {
          deletedAt: stu.deletedAt,
          restoreUntil: stu.restoreUntil
        },
        correlationId
      });
    }
  }

  return { purgedCount, purgedUsns };
}

async function handleStudentManagementRequest({ req, res, subpath, method, correlationId, recordAdminAudit }) {
  const notDeletedClause = { $and: [{ isDeleted: { $ne: true } }, { accountStatus: { $ne: 'deleted' } }] };
  const deletedClause = { $or: [{ isDeleted: true }, { accountStatus: 'deleted' }] };

  // 1. GET /api/admin/student-management/students (Unified Complete Directory)
  if (subpath === '/student-management/students' && method === 'GET') {
    const q = String(req.query.q || '').trim();
    const semesterFilter = String(req.query.semester || 'all').trim().toUpperCase();
    const deptFilter = String(req.query.department || 'all').trim();
    const accountStatusFilter = String(req.query.accountStatus || 'all').trim().toLowerCase();
    const regFrom = req.query.regFrom ? new Date(String(req.query.regFrom)) : null;
    const regTo = req.query.regTo ? new Date(String(req.query.regTo)) : null;
    const sortBy = String(req.query.sortBy || 'createdAt');
    const sortDir = String(req.query.sortDir || 'desc').toLowerCase() === 'asc' ? 1 : -1;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));

    const clauses = [notDeletedClause];
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      const upperRx = new RegExp(escapeRegex(q.toUpperCase()), 'i');
      const qOr = [
        { name: rx },
        { usn: upperRx },
        { email: rx },
        { department: rx },
        { activeSemesterId: upperRx }
      ];
      if (/^[1-8]$/.test(q)) qOr.push({ currentSemester: Number(q) });
      clauses.push({ $or: qOr });
    }

    if (semesterFilter && semesterFilter !== 'ALL') {
      if (/^S[1-4]$/.test(semesterFilter)) {
        clauses.push({ activeSemesterId: semesterFilter });
      } else if (/^[1-8]$/.test(semesterFilter)) {
        const semNum = Number(semesterFilter);
        clauses.push({
          $or: [
            { activeSemesterId: semesterFilter },
            { activeSemesterId: { $in: [null, ''] }, currentSemester: semNum }
          ]
        });
      }
    }

    if (deptFilter && deptFilter.toLowerCase() !== 'all') {
      clauses.push({ department: new RegExp(`^${escapeRegex(deptFilter)}$`, 'i') });
    }

    if (['active', 'suspended', 'archived'].includes(accountStatusFilter)) {
      if (accountStatusFilter === 'active') {
        clauses.push({ $or: [{ accountStatus: 'active' }, { accountStatus: { $exists: false } }, { accountStatus: null }] });
      } else {
        clauses.push({ accountStatus: accountStatusFilter });
      }
    }

    if ((regFrom && !isNaN(regFrom.getTime())) || (regTo && !isNaN(regTo.getTime()))) {
      const dateCond = {};
      if (regFrom && !isNaN(regFrom.getTime())) dateCond.$gte = regFrom;
      if (regTo && !isNaN(regTo.getTime())) {
        const end = new Date(regTo);
        end.setUTCHours(23, 59, 59, 999);
        dateCond.$lte = end;
      }
      clauses.push({ createdAt: dateCond });
    }

    const sortSpec = {};
    if (sortBy === 'name') sortSpec.name = sortDir;
    else if (sortBy === 'semester') sortSpec.currentSemester = sortDir;
    else if (sortBy === 'lastLoginAt') sortSpec.lastLoginAt = sortDir;
    else sortSpec.createdAt = sortDir;
    sortSpec.usn = 1;

    const filter = clauses.length > 1 ? { $and: clauses } : clauses[0];
    const projection = 'usn name email recoveryEmail emailVerified department currentSemester activeSemesterId accountStatus isDeleted deletedAt restoreUntil suspensionReason suspendedAt suspendedBy createdAt firstLoginAt lastLoginAt lastActivityAt loginCount';
    const now = new Date();

    const [
      total,
      docs,
      activeCount,
      suspendedCount,
      archivedCount,
      deletedRecoverableCount,
      deletedExpiredCount,
      allDeptDocs
    ] = await Promise.all([
      Student.countDocuments(filter),
      Student.find(filter)
        .select(projection)
        .sort(sortSpec)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Student.countDocuments({
        $and: [
          notDeletedClause,
          { $or: [{ accountStatus: 'active' }, { accountStatus: { $exists: false } }, { accountStatus: null }] }
        ]
      }),
      Student.countDocuments({ $and: [notDeletedClause, { accountStatus: 'suspended' }] }),
      Student.countDocuments({ $and: [notDeletedClause, { accountStatus: 'archived' }] }),
      Student.countDocuments({ $and: [deletedClause, { restoreUntil: { $gt: now } }] }),
      Student.countDocuments({ $and: [deletedClause, { $or: [{ restoreUntil: { $lte: now } }, { restoreUntil: null }] }] }),
      Student.find({ ...notDeletedClause, department: { $type: 'string', $gt: '' } }).select('department').limit(500).lean()
    ]);

    const departments = Array.from(new Set((allDeptDocs || []).map(d => String(d.department || '').trim()).filter(Boolean))).sort();

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      counts: {
        total: activeCount + suspendedCount + archivedCount,
        active: activeCount,
        suspended: suspendedCount,
        archived: archivedCount,
        deletedAwaitingRecovery: deletedRecoverableCount,
        deletedExpired: deletedExpiredCount
      },
      departments,
      students: docs.map(sanitizeStudentRow)
    });
  }

  // 2. GET /api/admin/student-management/deleted (Deleted Students & 7-Day Recovery Queue)
  if (subpath === '/student-management/deleted' && method === 'GET') {
    const q = String(req.query.q || '').trim();
    const stateFilter = String(req.query.recoveryState || 'all').toLowerCase(); // all | recoverable | expired
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 20));
    const now = new Date();

    const clauses = [deletedClause];
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      clauses.push({ $or: [{ usn: rx }, { name: rx }, { email: rx }] });
    }
    if (stateFilter === 'recoverable') {
      clauses.push({ restoreUntil: { $gt: now } });
    } else if (stateFilter === 'expired') {
      clauses.push({ $or: [{ restoreUntil: { $lte: now } }, { restoreUntil: null }] });
    }

    const filter = clauses.length > 1 ? { $and: clauses } : clauses[0];
    const projection = 'usn name email recoveryEmail emailVerified department currentSemester activeSemesterId accountStatus isDeleted deletedAt deletedBy deletionReason restoreUntil preDeletionStatus createdAt lastLoginAt';

    const [total, docs, recoverableCount, expiredCount] = await Promise.all([
      Student.countDocuments(filter),
      Student.find(filter).select(projection).sort({ deletedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Student.countDocuments({ $and: [deletedClause, { restoreUntil: { $gt: now } }] }),
      Student.countDocuments({ $and: [deletedClause, { $or: [{ restoreUntil: { $lte: now } }, { restoreUntil: null }] }] })
    ]);

    return res.status(200).json({
      success: true,
      serverNow: now.toISOString(),
      recoveryDays: RECOVERY_WINDOW_DAYS,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      counts: {
        total: recoverableCount + expiredCount,
        recoverable: recoverableCount,
        expired: expiredCount
      },
      deletedStudents: docs.map(sanitizeStudentRow)
    });
  }

  // 3. POST /api/admin/student-management/deleted/:usn/restore (Restore Within 7 Days)
  const restoreMatch = subpath.match(/^\/student-management\/deleted\/([^/]+)\/restore$/i);
  if (restoreMatch && method === 'POST') {
    const rawUsn = normalizeUsn(decodeURIComponent(restoreMatch[1] || ''));
    if (!rawUsn) return res.status(400).json({ success: false, message: 'Student USN is required.' });

    const student = await Student.findOne({ usn: rawUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
    }
    const isDel = Boolean(student.isDeleted || student.accountStatus === 'deleted');
    if (!isDel) {
      return res.status(200).json({
        success: true,
        alreadyRestored: true,
        message: `Student ${rawUsn} is already restored (${student.accountStatus}).`,
        student: sanitizeStudentRow(student)
      });
    }

    const nowMs = Date.now();
    const restoreUntilMs = student.restoreUntil ? new Date(student.restoreUntil).getTime() : 0;
    if (!restoreUntilMs || nowMs >= restoreUntilMs) {
      return res.status(410).json({
        success: false,
        expired: true,
        message: `The 7-day recovery window for ${rawUsn} has expired and the account can no longer be restored.`
      });
    }

    // Verify no identifier collision with any active non-deleted student
    const normEmail = String(student.email || '').trim().toLowerCase();
    const collisionFilter = normEmail
      ? { _id: { $ne: student._id }, $or: [{ usn: rawUsn }, { email: normEmail }] }
      : { _id: { $ne: student._id }, usn: rawUsn };
    const collision = await Student.findOne(collisionFilter).select('usn email').lean();
    if (collision) {
      return res.status(409).json({
        success: false,
        message: `Cannot restore ${rawUsn} because another student record already uses that USN or email.`
      });
    }

    const targetStatus = student.preDeletionStatus === 'suspended'
      ? 'suspended'
      : (student.preDeletionStatus === 'archived' ? 'archived' : 'active');
    const now = new Date(nowMs);

    student.isDeleted = false;
    student.accountStatus = targetStatus;
    student.deletedAt = null;
    student.deletedBy = '';
    student.deletionReason = '';
    student.restoreUntil = null;
    student.preDeletionStatus = '';
    student.restoredAt = now;
    student.restoredBy = 'admin';
    await student.save();

    await Promise.all([
      recordAdminAudit({
        action: 'ADMIN_RESTORE_STUDENT',
        targetUsn: rawUsn,
        targetResource: 'student_recovery',
        status: 'success',
        details: { restoredAccountStatus: targetStatus },
        correlationId
      }),
      recordSystemEvent({
        category: 'security',
        severity: 'info',
        eventType: 'student_account_restored',
        endpoint: `/api/admin/student-management/deleted/${rawUsn}/restore`,
        method: 'POST',
        statusCode: 200,
        usn: rawUsn,
        message: `Admin restored student account ${rawUsn} (status: ${targetStatus})`,
        correlationId
      }),
      StudentActivity.create({
        studentId: student._id,
        usn: rawUsn,
        eventType: 'account_restored',
        category: 'security',
        status: 'success',
        severity: 'info',
        summary: `Account restored from 7-day recovery queue (status: ${targetStatus})`,
        correlationId
      }).catch(() => {})
    ]);

    return res.status(200).json({
      success: true,
      message: `Student ${rawUsn} has been restored (status: ${targetStatus}). All academic records remain intact.`,
      student: sanitizeStudentRow(student)
    });
  }

  // 4. POST /api/admin/student-management/deleted/cleanup-expired or /deleted/:usn/purge (Permanent Purge After 7 Days Only)
  if (subpath === '/student-management/deleted/cleanup-expired' && method === 'POST') {
    const resPurge = await cleanupExpiredDeletedStudents({ correlationId, recordAdminAudit });
    return res.status(200).json({
      success: true,
      purgedCount: resPurge.purgedCount,
      purgedUsns: resPurge.purgedUsns,
      message: resPurge.purgedCount
        ? `Permanently purged ${resPurge.purgedCount} expired student account(s).`
        : 'No expired student recovery records found for permanent deletion.'
    });
  }

  const purgeMatch = subpath.match(/^\/student-management\/deleted\/([^/]+)\/purge$/i);
  if (purgeMatch && method === 'POST') {
    const rawUsn = normalizeUsn(decodeURIComponent(purgeMatch[1] || ''));
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const confirmUsn = normalizeUsn(body.confirmUsn);

    if (!rawUsn) return res.status(400).json({ success: false, message: 'Student USN is required.' });
    if (confirmUsn !== rawUsn) {
      return res.status(400).json({ success: false, message: `Exact USN "${rawUsn}" confirmation is required.` });
    }

    const stu = await Student.findOne({ usn: rawUsn }).select('usn isDeleted accountStatus restoreUntil').lean();
    if (!stu) {
      return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
    }
    if (!stu.isDeleted && stu.accountStatus !== 'deleted') {
      return res.status(409).json({ success: false, message: `Cannot permanently purge ${rawUsn} because it is not in deleted status.` });
    }
    if (stu.restoreUntil && new Date(stu.restoreUntil).getTime() > Date.now()) {
      return res.status(409).json({
        success: false,
        inRecoveryWindow: true,
        message: `Cannot permanently purge ${rawUsn} while still inside its 7-day recovery window (until ${new Date(stu.restoreUntil).toISOString()}).`
      });
    }

    const resPurge = await cleanupExpiredDeletedStudents({ targetUsn: rawUsn, correlationId, recordAdminAudit });
    if (!resPurge.purgedCount) {
      return res.status(409).json({ success: false, message: `Student ${rawUsn} is not yet eligible for permanent deletion.` });
    }
    return res.status(200).json({
      success: true,
      message: `Expired account ${rawUsn} permanently purged.`,
      purgedUsns: resPurge.purgedUsns
    });
  }

  // 5. GET /api/admin/student-management/activity
  if (subpath === '/student-management/activity' && method === 'GET') {
    const q = String(req.query.q || '').trim();
    const category = String(req.query.category || 'all').trim().toLowerCase();
    const status = String(req.query.status || 'all').trim().toLowerCase();
    const usnFilter = String(req.query.usn || '').trim().toUpperCase();
    const from = req.query.from ? new Date(String(req.query.from)) : null;
    const to = req.query.to ? new Date(String(req.query.to)) : null;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 25));

    const filter = {};
    if (usnFilter) filter.usn = usnFilter;
    if (category && category !== 'all') filter.category = category;
    if (status && status !== 'all') filter.status = status;
    if ((from && !isNaN(from.getTime())) || (to && !isNaN(to.getTime()))) {
      filter.createdAt = {};
      if (from && !isNaN(from.getTime())) filter.createdAt.$gte = from;
      if (to && !isNaN(to.getTime())) {
        const end = new Date(to);
        end.setUTCHours(23, 59, 59, 999);
        filter.createdAt.$lte = end;
      }
    }
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      const matchedStudents = await Student.find({ name: rx }).select('usn').limit(25).lean();
      const matchedUsns = matchedStudents.map(s => s.usn);
      const qOr = [
        { usn: rx },
        { eventType: rx },
        { summary: rx },
        { correlationId: rx }
      ];
      if (matchedUsns.length) qOr.push({ usn: { $in: matchedUsns } });
      filter.$or = qOr;
    }

    const [total, items, recentAdminActions] = await Promise.all([
      StudentActivity.countDocuments(filter),
      StudentActivity.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      AdminAuditLog.find({
        action: {
          $in: [
            'ADMIN_SUSPEND_STUDENT',
            'ADMIN_REACTIVATE_STUDENT',
            'ADMIN_SOFT_DELETE_STUDENT',
            'ADMIN_RESTORE_STUDENT',
            'ADMIN_PERMANENT_DELETE_EXPIRED_STUDENT',
            'ADMIN_DELETE_STUDENT'
          ]
        }
      }).sort({ createdAt: -1 }).limit(12).lean()
    ]);

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      items,
      recentAdminActions
    });
  }

  // 6. GET /api/admin/student-management/students/:usn (Unified 5-Tab Student Profile)
  const detailMatch = subpath.match(/^\/student-management\/students\/([^/]+)$/i);
  if (detailMatch && method === 'GET') {
    const rawUsn = normalizeUsn(decodeURIComponent(detailMatch[1] || ''));
    if (!rawUsn) return res.status(400).json({ success: false, message: 'Student USN is required.' });

    const student = await Student.findOne({ usn: rawUsn })
      .select('-password -resetPasswordToken -resetPasswordExpires -emailVerificationToken -emailVerificationExpires -pendingEmailToken -pendingEmailExpires')
      .lean();

    if (!student) {
      return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
    }

    const [recentActivity, loginEvents, securityEvents, deletionImpact] = await Promise.all([
      StudentActivity.find({ usn: rawUsn }).sort({ createdAt: -1 }).limit(50).lean(),
      StudentActivity.find({ usn: rawUsn, eventType: { $in: ['login_success', 'login_failed', 'login_blocked_suspended', 'login_blocked_deleted', 'logout'] } })
        .sort({ createdAt: -1 }).limit(40).lean(),
      StudentActivity.find({ usn: rawUsn, $or: [{ category: { $in: ['security', 'password', 'email'] } }, { severity: { $in: ['warn', 'error'] } }] })
        .sort({ createdAt: -1 }).limit(40).lean(),
      computeDeletionImpact(rawUsn)
    ]);

    await recordAdminAudit({
      action: 'ADMIN_VIEW_STUDENT_DETAILS',
      targetUsn: rawUsn,
      targetResource: 'student_profile',
      status: 'success',
      correlationId
    });

    const sanitizedRow = sanitizeStudentRow(student);

    return res.status(200).json({
      success: true,
      student: {
        ...sanitizedRow,
        lastLogoutAt: student.lastLogoutAt || null,
        failedLoginCount: Number(student.failedLoginCount || 0),
        lastFailedLoginAt: student.lastFailedLoginAt || null,
        passwordResetRequestCount: Number(student.passwordResetRequestCount || 0),
        passwordChangeCount: Number(student.passwordChangeCount || 0),
        failedResetCount: Number(student.failedResetCount || 0),
        lastPasswordResetAt: student.lastPasswordResetAt || null,
        knownDevices: Array.isArray(student.knownDevices) ? student.knownDevices : [],
        suspensionHistory: Array.isArray(student.suspensionHistory)
          ? [...student.suspensionHistory].sort((a, b) => new Date(b.at) - new Date(a.at))
          : [],
        legacyHistory: Array.isArray(student.history) ? student.history.slice(0, 40) : []
      },
      academic: buildAcademicSummary(student),
      recentActivity,
      loginEvents,
      securityEvents,
      deletionImpact
    });
  }

  // 7. POST /api/admin/student-management/students/:usn/suspend
  const suspendMatch = subpath.match(/^\/student-management\/students\/([^/]+)\/suspend$/i);
  if (suspendMatch && method === 'POST') {
    const rawUsn = normalizeUsn(decodeURIComponent(suspendMatch[1] || ''));
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const reason = String(body.reason || '').trim().replace(/\s+/g, ' ');

    if (!rawUsn) return res.status(400).json({ success: false, message: 'Student USN is required.' });
    if (!reason || reason.length < 3 || reason.length > 500) {
      return res.status(400).json({ success: false, message: 'A valid suspension reason (3–500 characters) is required.' });
    }

    const student = await Student.findOne({ usn: rawUsn });
    if (!student) return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
    if (student.isDeleted || student.accountStatus === 'deleted') {
      return res.status(409).json({ success: false, message: `Student ${rawUsn} is currently in Deleted Students recovery queue.` });
    }
    if (student.accountStatus === 'suspended') {
      return res.status(409).json({ success: false, message: `Student ${rawUsn} is already suspended.` });
    }

    const now = new Date();
    student.accountStatus = 'suspended';
    student.suspensionReason = reason;
    student.suspendedAt = now;
    student.suspendedBy = 'admin';
    if (!Array.isArray(student.suspensionHistory)) student.suspensionHistory = [];
    student.suspensionHistory.push({ action: 'suspended', reason, actor: 'admin', at: now });
    await student.save();

    await Promise.all([
      recordAdminAudit({
        action: 'ADMIN_SUSPEND_STUDENT',
        targetUsn: rawUsn,
        targetResource: 'student_account',
        status: 'success',
        details: { reason },
        correlationId
      }),
      recordSystemEvent({
        category: 'security',
        severity: 'warn',
        eventType: 'student_account_suspended',
        endpoint: `/api/admin/student-management/students/${rawUsn}/suspend`,
        method: 'POST',
        statusCode: 200,
        usn: rawUsn,
        message: `Admin suspended account ${rawUsn}: ${reason}`,
        correlationId
      }),
      StudentActivity.create({
        studentId: student._id,
        usn: rawUsn,
        eventType: 'account_suspended',
        category: 'security',
        status: 'warning',
        severity: 'warn',
        summary: `Account suspended by administrator (${reason})`,
        correlationId
      }).catch(() => {})
    ]);

    return res.status(200).json({
      success: true,
      message: `Student ${rawUsn} has been suspended.`,
      student: sanitizeStudentRow(student),
      suspensionHistory: student.suspensionHistory
    });
  }

  // 8. POST /api/admin/student-management/students/:usn/reactivate
  const reactivateMatch = subpath.match(/^\/student-management\/students\/([^/]+)\/reactivate$/i);
  if (reactivateMatch && method === 'POST') {
    const rawUsn = normalizeUsn(decodeURIComponent(reactivateMatch[1] || ''));
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const reason = String(body.reason || 'Account reactivated by administrator').trim().replace(/\s+/g, ' ').slice(0, 500);

    if (!rawUsn) return res.status(400).json({ success: false, message: 'Student USN is required.' });
    const student = await Student.findOne({ usn: rawUsn });
    if (!student) return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
    if (student.isDeleted || student.accountStatus === 'deleted') {
      return res.status(409).json({ success: false, message: `Student ${rawUsn} is soft-deleted. Restore it from Deleted Students first.` });
    }
    if (student.accountStatus === 'active') {
      return res.status(409).json({ success: false, message: `Student ${rawUsn} is already active.` });
    }

    const now = new Date();
    student.accountStatus = 'active';
    student.suspensionReason = '';
    student.suspendedAt = null;
    student.suspendedBy = '';
    if (!Array.isArray(student.suspensionHistory)) student.suspensionHistory = [];
    student.suspensionHistory.push({ action: 'reactivated', reason, actor: 'admin', at: now });
    await student.save();

    await Promise.all([
      recordAdminAudit({
        action: 'ADMIN_REACTIVATE_STUDENT',
        targetUsn: rawUsn,
        targetResource: 'student_account',
        status: 'success',
        details: { reason },
        correlationId
      }),
      recordSystemEvent({
        category: 'security',
        severity: 'info',
        eventType: 'student_account_reactivated',
        endpoint: `/api/admin/student-management/students/${rawUsn}/reactivate`,
        method: 'POST',
        statusCode: 200,
        usn: rawUsn,
        message: `Admin reactivated account ${rawUsn}`,
        correlationId
      }),
      StudentActivity.create({
        studentId: student._id,
        usn: rawUsn,
        eventType: 'account_reactivated',
        category: 'security',
        status: 'success',
        severity: 'info',
        summary: `Account reactivated by administrator (${reason})`,
        correlationId
      }).catch(() => {})
    ]);

    return res.status(200).json({
      success: true,
      message: `Student ${rawUsn} has been reactivated.`,
      student: sanitizeStudentRow(student),
      suspensionHistory: student.suspensionHistory
    });
  }

  // 9. GET /api/admin/student-management/students/:usn/deletion-impact
  const impactMatch = subpath.match(/^\/student-management\/students\/([^/]+)\/deletion-impact$/i);
  if (impactMatch && method === 'GET') {
    const rawUsn = normalizeUsn(decodeURIComponent(impactMatch[1] || ''));
    if (!rawUsn) return res.status(400).json({ success: false, message: 'Student USN is required.' });
    const impact = await computeDeletionImpact(rawUsn);
    if (!impact) return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
    return res.status(200).json({ success: true, impact });
  }

  // 10. POST /api/admin/student-management/students/:usn/delete (7-Day Recoverable Soft Deletion)
  const deleteMatch = subpath.match(/^\/student-management\/students\/([^/]+)\/delete$/i);
  if (deleteMatch && method === 'POST') {
    const rawUsn = normalizeUsn(decodeURIComponent(deleteMatch[1] || ''));
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const confirmUsn = normalizeUsn(body.confirmUsn);
    const reason = String(body.reason || '').trim().replace(/\s+/g, ' ');

    if (!rawUsn) return res.status(400).json({ success: false, message: 'Student USN is required.' });
    if (!confirmUsn || confirmUsn !== rawUsn) {
      await recordAdminAudit({
        action: 'ADMIN_SOFT_DELETE_STUDENT_REJECTED',
        targetUsn: rawUsn,
        targetResource: 'student_account',
        status: 'blocked',
        details: { reason: 'Confirmation USN mismatch' },
        correlationId
      });
      return res.status(400).json({
        success: false,
        message: `Confirmation failed. Enter the exact USN "${rawUsn}" to move this account to 7-day recovery.`
      });
    }
    if (!reason || reason.length < 3 || reason.length > 500) {
      return res.status(400).json({
        success: false,
        message: 'An audit reason (3–500 characters) is required for student deletion.'
      });
    }

    const student = await Student.findOne({ usn: rawUsn });
    if (!student) return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
    if (student.isDeleted || student.accountStatus === 'deleted') {
      return res.status(409).json({ success: false, message: `Student ${rawUsn} is already in Deleted Students recovery.` });
    }

    const impact = await computeDeletionImpact(rawUsn);
    const nowMs = Date.now();
    const now = new Date(nowMs);
    const restoreUntil = new Date(nowMs + RECOVERY_WINDOW_MS);

    student.preDeletionStatus = ['active', 'suspended', 'archived'].includes(student.accountStatus)
      ? student.accountStatus
      : 'active';
    student.isDeleted = true;
    student.accountStatus = 'deleted';
    student.deletedAt = now;
    student.deletedBy = 'admin';
    student.deletionReason = reason;
    student.restoreUntil = restoreUntil;
    await student.save();

    await Promise.all([
      recordAdminAudit({
        action: 'ADMIN_SOFT_DELETE_STUDENT',
        targetUsn: rawUsn,
        targetResource: 'student_account',
        status: 'success',
        details: {
          studentName: student.name,
          reason,
          preDeletionStatus: student.preDeletionStatus,
          restoreUntil: restoreUntil.toISOString(),
          preservedSnapshot: impact ? impact.affectedItems : []
        },
        correlationId
      }),
      recordSystemEvent({
        category: 'security',
        severity: 'warn',
        eventType: 'student_account_soft_deleted',
        endpoint: `/api/admin/student-management/students/${rawUsn}/delete`,
        method: 'POST',
        statusCode: 200,
        usn: rawUsn,
        message: `Admin soft-deleted student account ${rawUsn} (7-day recovery until ${restoreUntil.toISOString()})`,
        correlationId
      }),
      StudentActivity.create({
        studentId: student._id,
        usn: rawUsn,
        eventType: 'account_soft_deleted',
        category: 'security',
        status: 'warning',
        severity: 'warn',
        summary: `Account soft-deleted by administrator (${reason}); recoverable until ${restoreUntil.toISOString()}`,
        correlationId
      }).catch(() => {})
    ]);

    return res.status(200).json({
      success: true,
      softDeleted: true,
      restoreUntil: restoreUntil.toISOString(),
      message: `Student account ${rawUsn} moved to Deleted Students. All academic data is preserved for 7 days (until ${restoreUntil.toLocaleString('en-IN')}).`,
      student: sanitizeStudentRow(student)
    });
  }

  return null;
}

module.exports = {
  handleStudentManagementRequest,
  computeDeletionImpact,
  sanitizeStudentRow,
  cleanupExpiredDeletedStudents,
  RECOVERY_WINDOW_DAYS
};
