const Student = require('../models/Student');
const StudentActivity = require('../models/StudentActivity');
const StudentNotification = require('../models/StudentNotification');
const PendingRegistration = require('../models/PendingRegistration');
const CampaignRecipient = require('../models/CampaignRecipient');
const AdminAuditLog = require('../models/AdminAuditLog');
const { recordSystemEvent } = require('./telemetry');
const { parseSafeJsonBody, normalizeUsn } = require('./request-security');

function escapeRegex(v) {
  return String(v || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getEffectiveSemester(doc) {
  if (!doc) return '3';
  const raw = doc.activeSemesterId || String(doc.currentSemester || '3');
  return String(raw).trim().toUpperCase();
}

function sanitizeStudentRow(doc) {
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
    accountStatus: doc.accountStatus || 'active',
    suspensionReason: doc.suspensionReason || '',
    suspendedAt: doc.suspendedAt || null,
    suspendedBy: doc.suspendedBy || '',
    registrationDate: doc.createdAt || null,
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
  let openElectiveSubjects = 0;
  const recentCourses = [];

  for (const semKey of Object.keys(semestersObj)) {
    const list = Array.isArray(semestersObj[semKey]) ? semestersObj[semKey] : [];
    if (!list.length) continue;
    let semCredits = 0;
    for (const sub of list) {
      if (!sub) continue;
      const cr = Number(sub.credits || 0);
      semCredits += Number.isFinite(cr) ? cr : 0;
      totalSubjects += 1;
      if (String(sub.basket || '').trim().toLowerCase() === 'open elective') {
        openElectiveSubjects += 1;
      }
      recentCourses.push({
        semester: semKey,
        code: sub.code || '',
        name: sub.name || '',
        credits: Number.isFinite(cr) ? cr : 0,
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
    openElectiveSubjects,
    nptelCoursesCount: Array.isArray(student.nptelCourses) ? student.nptelCourses.length : 0,
    semesterBreakdown,
    courses: recentCourses.slice(0, 120)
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
    { key: 'campaignRecipients', label: 'Campaign Delivery Records (historical receipts)', count: campaignRecipientsCount }
  ];

  return {
    student: sanitizeStudentRow(student),
    affectedItems,
    warning: 'Permanent deletion removes the student account, all saved semester grades, timetable, NPTEL records, notifications, and activity logs. Shared global course catalogue entries remain intact, and this deletion action is permanently recorded in the Admin Audit Log.'
  };
}

async function handleStudentManagementRequest({ req, res, subpath, method, correlationId, recordAdminAudit }) {
  // 1. GET /api/admin/student-management/students
  if (subpath === '/student-management/students' && method === 'GET') {
    const q = String(req.query.q || '').trim();
    const semesterFilter = String(req.query.semester || 'all').trim().toUpperCase();
    const accountStatusFilter = String(req.query.accountStatus || 'all').trim().toLowerCase();
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 15));

    const clauses = [];
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      const upperRx = new RegExp(escapeRegex(q.toUpperCase()), 'i');
      clauses.push({
        $or: [
          { name: rx },
          { usn: upperRx },
          { email: rx },
          { department: rx },
          { activeSemesterId: upperRx }
        ]
      });
      if (/^[1-8]$/.test(q)) {
        clauses[clauses.length - 1].$or.push({ currentSemester: Number(q) });
      }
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

    if (['active', 'suspended', 'archived'].includes(accountStatusFilter)) {
      if (accountStatusFilter === 'active') {
        clauses.push({ $or: [{ accountStatus: 'active' }, { accountStatus: { $exists: false } }, { accountStatus: null }] });
      } else {
        clauses.push({ accountStatus: accountStatusFilter });
      }
    }

    const filter = clauses.length > 1 ? { $and: clauses } : (clauses[0] || {});
    const projection = 'usn name email recoveryEmail emailVerified department currentSemester activeSemesterId accountStatus suspensionReason suspendedAt suspendedBy createdAt lastLoginAt lastActivityAt loginCount';

    const [total, docs, activeCount, suspendedCount, archivedCount] = await Promise.all([
      Student.countDocuments(filter),
      Student.find(filter)
        .select(projection)
        .sort({ createdAt: -1, lastLoginAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Student.countDocuments({ $or: [{ accountStatus: 'active' }, { accountStatus: { $exists: false } }, { accountStatus: null }] }),
      Student.countDocuments({ accountStatus: 'suspended' }),
      Student.countDocuments({ accountStatus: 'archived' })
    ]);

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
        archived: archivedCount
      },
      students: docs.map(sanitizeStudentRow)
    });
  }

  // 2. GET /api/admin/student-management/activity
  if (subpath === '/student-management/activity' && method === 'GET') {
    const q = String(req.query.q || '').trim();
    const category = String(req.query.category || 'all').trim().toLowerCase();
    const status = String(req.query.status || 'all').trim().toLowerCase();
    const usnFilter = String(req.query.usn || '').trim().toUpperCase();
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 20));

    const filter = {};
    if (usnFilter) filter.usn = usnFilter;
    if (category && category !== 'all') filter.category = category;
    if (status && status !== 'all') filter.status = status;
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      filter.$or = [
        { usn: rx },
        { eventType: rx },
        { summary: rx },
        { correlationId: rx }
      ];
    }

    const [total, items, recentSuspendedActions] = await Promise.all([
      StudentActivity.countDocuments(filter),
      StudentActivity.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      AdminAuditLog.find({
        action: { $in: ['ADMIN_SUSPEND_STUDENT', 'ADMIN_REACTIVATE_STUDENT', 'ADMIN_DELETE_STUDENT'] }
      }).sort({ createdAt: -1 }).limit(10).lean()
    ]);

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      items,
      recentAdminActions: recentSuspendedActions
    });
  }

  // 3. GET /api/admin/student-management/students/:usn (detailed personal & academic profile)
  const detailMatch = subpath.match(/^\/student-management\/students\/([^/]+)$/i);
  if (detailMatch && method === 'GET') {
    const rawUsn = normalizeUsn(decodeURIComponent(detailMatch[1] || ''));
    if (!rawUsn) {
      return res.status(400).json({ success: false, message: 'Student USN is required.' });
    }

    // Never select password/reset tokens
    const student = await Student.findOne({ usn: rawUsn })
      .select('-password -resetPasswordToken -resetPasswordExpires -emailChangeToken -emailChangeExpires')
      .lean();

    if (!student) {
      return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
    }

    const [recentActivity, deletionImpact] = await Promise.all([
      StudentActivity.find({ usn: rawUsn }).sort({ createdAt: -1 }).limit(40).lean(),
      computeDeletionImpact(rawUsn)
    ]);

    await recordAdminAudit({
      action: 'ADMIN_VIEW_STUDENT_DETAILS',
      targetUsn: rawUsn,
      targetResource: 'student_management',
      status: 'success',
      correlationId
    });

    return res.status(200).json({
      success: true,
      student: {
        ...sanitizeStudentRow(student),
        firstLoginAt: student.firstLoginAt || null,
        lastLogoutAt: student.lastLogoutAt || null,
        failedLoginCount: Number(student.failedLoginCount || 0),
        passwordResetRequestCount: Number(student.passwordResetRequestCount || 0),
        suspensionHistory: Array.isArray(student.suspensionHistory)
          ? [...student.suspensionHistory].sort((a, b) => new Date(b.at) - new Date(a.at))
          : [],
        legacyHistory: Array.isArray(student.history) ? student.history.slice(0, 30) : []
      },
      academic: buildAcademicSummary(student),
      recentActivity,
      deletionImpact
    });
  }

  // 4. POST /api/admin/student-management/students/:usn/suspend
  const suspendMatch = subpath.match(/^\/student-management\/students\/([^/]+)\/suspend$/i);
  if (suspendMatch && method === 'POST') {
    const rawUsn = normalizeUsn(decodeURIComponent(suspendMatch[1] || ''));
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const reason = String(body.reason || '').trim().replace(/\s+/g, ' ');

    if (!rawUsn) {
      return res.status(400).json({ success: false, message: 'Student USN is required.' });
    }
    if (!reason || reason.length < 3 || reason.length > 500) {
      return res.status(400).json({ success: false, message: 'A valid suspension reason (3–500 characters) is required.' });
    }

    const student = await Student.findOne({ usn: rawUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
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
    student.suspensionHistory.push({
      action: 'suspended',
      reason,
      actor: 'admin',
      at: now
    });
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

  // 5. POST /api/admin/student-management/students/:usn/reactivate
  const reactivateMatch = subpath.match(/^\/student-management\/students\/([^/]+)\/reactivate$/i);
  if (reactivateMatch && method === 'POST') {
    const rawUsn = normalizeUsn(decodeURIComponent(reactivateMatch[1] || ''));
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const reason = String(body.reason || 'Account reactivated by administrator').trim().replace(/\s+/g, ' ').slice(0, 500);

    if (!rawUsn) {
      return res.status(400).json({ success: false, message: 'Student USN is required.' });
    }

    const student = await Student.findOne({ usn: rawUsn });
    if (!student) {
      return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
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
    student.suspensionHistory.push({
      action: 'reactivated',
      reason,
      actor: 'admin',
      at: now
    });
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

  // 6. GET /api/admin/student-management/students/:usn/deletion-impact
  const impactMatch = subpath.match(/^\/student-management\/students\/([^/]+)\/deletion-impact$/i);
  if (impactMatch && method === 'GET') {
    const rawUsn = normalizeUsn(decodeURIComponent(impactMatch[1] || ''));
    if (!rawUsn) {
      return res.status(400).json({ success: false, message: 'Student USN is required.' });
    }
    const impact = await computeDeletionImpact(rawUsn);
    if (!impact) {
      return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
    }
    return res.status(200).json({ success: true, impact });
  }

  // 7. POST /api/admin/student-management/students/:usn/delete
  const deleteMatch = subpath.match(/^\/student-management\/students\/([^/]+)\/delete$/i);
  if (deleteMatch && method === 'POST') {
    const rawUsn = normalizeUsn(decodeURIComponent(deleteMatch[1] || ''));
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const confirmUsn = normalizeUsn(body.confirmUsn);
    const reason = String(body.reason || '').trim().replace(/\s+/g, ' ').slice(0, 500);

    if (!rawUsn) {
      return res.status(400).json({ success: false, message: 'Student USN is required.' });
    }
    if (!confirmUsn || confirmUsn !== rawUsn) {
      await recordAdminAudit({
        action: 'ADMIN_DELETE_STUDENT_REJECTED',
        targetUsn: rawUsn,
        targetResource: 'student_account',
        status: 'blocked',
        details: { reason: 'Confirmation USN mismatch' },
        correlationId
      });
      return res.status(400).json({
        success: false,
        message: `Confirmation failed. You must enter the exact USN "${rawUsn}" to permanently delete this student account.`
      });
    }

    const impact = await computeDeletionImpact(rawUsn);
    if (!impact) {
      return res.status(404).json({ success: false, message: `Student ${rawUsn} not found.` });
    }

    const normalizedEmail = String(impact.student.email || '').trim().toLowerCase();
    const pendingFilter = normalizedEmail
      ? { $or: [{ usn: rawUsn }, { email: normalizedEmail }] }
      : { usn: rawUsn };

    const [delStudent, delActivities, delNotifs, delPending] = await Promise.all([
      Student.deleteOne({ usn: rawUsn }),
      StudentActivity.deleteMany({ usn: rawUsn }),
      StudentNotification.deleteMany({ usn: rawUsn }),
      PendingRegistration.deleteMany(pendingFilter)
    ]);

    if (!delStudent || delStudent.deletedCount === 0) {
      return res.status(404).json({ success: false, message: `Student ${rawUsn} could not be deleted or was already removed.` });
    }

    await Promise.all([
      recordAdminAudit({
        action: 'ADMIN_DELETE_STUDENT',
        targetUsn: rawUsn,
        targetResource: 'student_account',
        status: 'success',
        details: {
          deletedName: impact.student.name,
          reason: reason || 'Permanent admin deletion',
          affectedCounts: {
            activitiesRemoved: delActivities.deletedCount || 0,
            notificationsRemoved: delNotifs.deletedCount || 0,
            pendingRegistrationsRemoved: delPending.deletedCount || 0,
            impactSnapshot: impact.affectedItems
          }
        },
        correlationId
      }),
      recordSystemEvent({
        category: 'security',
        severity: 'warn',
        eventType: 'student_account_deleted',
        endpoint: `/api/admin/student-management/students/${rawUsn}/delete`,
        method: 'POST',
        statusCode: 200,
        usn: rawUsn,
        message: `Admin permanently deleted student account ${rawUsn}`,
        correlationId
      })
    ]);

    return res.status(200).json({
      success: true,
      message: `Student account ${rawUsn} and associated records were permanently deleted and logged in the Admin Audit Log.`,
      deleted: {
        usn: rawUsn,
        activitiesRemoved: delActivities.deletedCount || 0,
        notificationsRemoved: delNotifs.deletedCount || 0,
        pendingRegistrationsRemoved: delPending.deletedCount || 0
      }
    });
  }

  return null;
}

module.exports = {
  handleStudentManagementRequest,
  computeDeletionImpact,
  sanitizeStudentRow
};
