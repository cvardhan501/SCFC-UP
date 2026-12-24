const mongoose = require('mongoose');
const AcademicSemester = require('../models/AcademicSemester');
const AcademicEvent = require('../models/AcademicEvent');
const AcademicExam = require('../models/AcademicExam');
const AcademicTimetable = require('../models/AcademicTimetable');
const Announcement = require('../models/Announcement');
const { parseSafeJsonBody } = require('./request-security');

const VALID_SEMESTERS = ['1', '2', '3', '4', '5', '6', '7', '8', 'S1', 'S2', 'S3', 'S4'];
const VALID_EXAM_TYPES = ['CA-1', 'CA-2', 'SEE', 'Practical', 'Lab', 'Re-Exam'];
const VALID_EVENT_TYPES = ['holiday', 'vacation', 'working_day', 'academic_event', 'registration_deadline'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

let academicSeedPromise = null;

const SEED_HOLIDAYS = [
  { seedKey: 'hol-2026-10-19', startDate: '2026-10-19', endDate: '2026-10-19', title: 'Additional Holiday', eventType: 'holiday', category: 'University Holiday' },
  { seedKey: 'hol-2026-10-20', startDate: '2026-10-20', endDate: '2026-10-20', title: 'Mahanavami / Ayudhapooja', eventType: 'holiday', category: 'Festival Holiday' },
  { seedKey: 'hol-2026-10-21', startDate: '2026-10-21', endDate: '2026-10-21', title: 'Additional Holiday', eventType: 'holiday', category: 'University Holiday' },
  { seedKey: 'hol-2026-11-09', startDate: '2026-11-09', endDate: '2026-11-09', title: 'Additional Holiday', eventType: 'holiday', category: 'University Holiday' },
  { seedKey: 'hol-2026-11-10', startDate: '2026-11-10', endDate: '2026-11-10', title: 'Balipadyami / Deepavali / Govardhan Pooja', eventType: 'holiday', category: 'Festival Holiday' },
  { seedKey: 'hol-2026-11-11', startDate: '2026-11-11', endDate: '2026-11-11', title: 'Additional Holiday', eventType: 'holiday', category: 'University Holiday' },
  { seedKey: 'hol-2026-11-24', startDate: '2026-11-24', endDate: '2026-11-24', title: "Guru Nanak's Birthday", eventType: 'holiday', category: 'Festival Holiday' },
  { seedKey: 'hol-2026-12-25', startDate: '2026-12-25', endDate: '2026-12-25', title: 'Christmas', eventType: 'holiday', category: 'Festival Holiday' },
  { seedKey: 'hol-2027-01-01', startDate: '2027-01-01', endDate: '2027-01-01', title: 'New Year', eventType: 'holiday', category: 'National Holiday' },
  { seedKey: 'hol-2027-01-15', startDate: '2027-01-15', endDate: '2027-01-15', title: 'Sankranti', eventType: 'holiday', category: 'Festival Holiday' },
  { seedKey: 'hol-2027-01-26', startDate: '2027-01-26', endDate: '2027-01-26', title: 'Republic Day', eventType: 'holiday', category: 'National Holiday' },
  { seedKey: 'wd-2026-10-24', startDate: '2026-10-24', endDate: '2026-10-24', title: 'Special Working Saturday (Follows Friday)', eventType: 'working_day', followsDay: 'Friday', category: 'Working Saturday' },
  { seedKey: 'wd-2026-11-21', startDate: '2026-11-21', endDate: '2026-11-21', title: 'Special Working Saturday (Follows Wednesday)', eventType: 'working_day', followsDay: 'Wednesday', category: 'Working Saturday' },
  { seedKey: 'wd-2026-12-19', startDate: '2026-12-19', endDate: '2026-12-19', title: 'Special Working Saturday (Follows Friday)', eventType: 'working_day', followsDay: 'Friday', category: 'Working Saturday' },
  { seedKey: 'wd-2027-01-09', startDate: '2027-01-09', endDate: '2027-01-09', title: 'Special Working Saturday (Follows Saturday)', eventType: 'working_day', followsDay: 'Saturday', category: 'Working Saturday' },
  { seedKey: 'wd-2027-02-20', startDate: '2027-02-20', endDate: '2027-02-20', title: 'Special Working Saturday (Follows Saturday)', eventType: 'working_day', followsDay: 'Saturday', category: 'Working Saturday' },
  { seedKey: 'ev-2026-10-05', startDate: '2026-10-05', endDate: '2026-10-05', title: 'Commencement of Classes', eventType: 'academic_event', category: 'Milestone' },
  { seedKey: 'ev-2027-02-15', startDate: '2027-02-15', endDate: '2027-02-15', title: 'Last Teaching Day', eventType: 'academic_event', category: 'Milestone' }
];

function timeToMinutes(t) {
  const m = String(t || '').match(TIME_RE);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function timesOverlap(s1, e1, s2, e2) {
  const a1 = timeToMinutes(s1);
  const b1 = timeToMinutes(e1);
  const a2 = timeToMinutes(s2);
  const b2 = timeToMinutes(e2);
  if (a1 === null || b1 === null || a2 === null || b2 === null) return true;
  return a1 < b2 && a2 < b1;
}

async function ensureAcademicSeeded() {
  if (!academicSeedPromise) {
    academicSeedPromise = (async () => {
      try {
        const semOps = VALID_SEMESTERS.map(k => ({
          updateOne: {
            filter: { semesterKey: k },
            update: {
              $setOnInsert: {
                semesterKey: k,
                name: k.startsWith('S') ? `Summer Semester ${k.slice(1)}` : `Regular Semester ${k}`,
                semesterType: k.startsWith('S') ? 'summer' : 'regular',
                academicStatus: k === '3' ? 'active' : 'upcoming',
                startDate: k === '3' ? '2026-10-05' : '',
                endDate: k === '3' ? '2027-02-28' : ''
              }
            },
            upsert: true
          }
        }));
        await AcademicSemester.bulkWrite(semOps, { ordered: false }).catch(() => {});

        const existingCount = await AcademicEvent.countDocuments({ source: 'seed' });
        if (existingCount === 0) {
          const evOps = SEED_HOLIDAYS.map(h => ({
            updateOne: {
              filter: { seedKey: h.seedKey },
              update: {
                $setOnInsert: {
                  ...h,
                  description: '',
                  isPublished: true,
                  isCancelled: false,
                  source: 'seed',
                  updatedBy: 'system'
                }
              },
              upsert: true
            }
          }));
          await AcademicEvent.bulkWrite(evOps, { ordered: false }).catch(() => {});
        }
      } catch (err) {
        console.warn('ensureAcademicSeeded warning:', err.message);
        academicSeedPromise = null;
      }
    })();
  }
  return academicSeedPromise;
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

async function getPublishedStudentAcademicOverlay() {
  await ensureAcademicSeeded();
  const [events, exams, semesters, timetableCancellations] = await Promise.all([
    AcademicEvent.find({ isPublished: true, isCancelled: { $ne: true } }).sort({ startDate: 1 }).lean(),
    AcademicExam.find({ status: 'published' }).sort({ date: 1, startTime: 1 }).lean(),
    AcademicSemester.find({}).sort({ semesterKey: 1 }).lean(),
    AcademicTimetable.find({ status: 'cancelled' }).sort({ updatedAt: -1 }).limit(50).lean()
  ]);

  return {
    holidays: events.filter(e => e.eventType === 'holiday' || e.eventType === 'vacation'),
    workingDays: events.filter(e => e.eventType === 'working_day'),
    academicEvents: events.filter(e => e.eventType === 'academic_event' || e.eventType === 'registration_deadline'),
    exams,
    semesters,
    cancelledClasses: timetableCancellations
  };
}

async function handleAcademicManagementRequest({ req, res, subpath, method, correlationId, recordAdminAudit }) {
  await ensureAcademicSeeded();
  const today = todayStr();

  // 1. GET /api/admin/academic/dashboard
  if (subpath === '/academic/dashboard' && method === 'GET') {
    const [
      semesters,
      upcomingHolidays,
      upcomingExams,
      upcomingEvents,
      recentTimetable,
      publishedAnnouncements
    ] = await Promise.all([
      AcademicSemester.find({}).sort({ semesterKey: 1 }).lean(),
      AcademicEvent.find({ eventType: { $in: ['holiday', 'vacation'] }, isCancelled: { $ne: true }, endDate: { $gte: today } })
        .sort({ startDate: 1 }).limit(8).lean(),
      AcademicExam.find({ status: { $ne: 'cancelled' }, date: { $gte: today } })
        .sort({ date: 1, startTime: 1 }).limit(10).lean(),
      AcademicEvent.find({ eventType: { $in: ['academic_event', 'registration_deadline', 'working_day'] }, isCancelled: { $ne: true }, endDate: { $gte: today } })
        .sort({ startDate: 1 }).limit(8).lean(),
      AcademicTimetable.find({}).sort({ updatedAt: -1 }).limit(8).lean(),
      Announcement.find({ status: 'published', isMaintenance: { $ne: true } }).sort({ publishAt: -1 }).limit(6).lean()
    ]);

    const activeSemesters = semesters.filter(s => s.academicStatus === 'active');

    return res.status(200).json({
      success: true,
      today,
      activeSemester: activeSemesters[0] || semesters.find(s => s.semesterKey === '3') || null,
      activeSemesters,
      counts: {
        semestersTotal: semesters.length,
        upcomingHolidays: upcomingHolidays.length,
        upcomingExams: upcomingExams.length,
        upcomingEvents: upcomingEvents.length,
        timetableEntries: await AcademicTimetable.countDocuments({}),
        cancelledClasses: await AcademicTimetable.countDocuments({ status: 'cancelled' })
      },
      upcomingHolidays,
      upcomingExams,
      upcomingEvents,
      recentTimetable,
      publishedAnnouncements
    });
  }

  // 2. GET /api/admin/academic/calendar (Central unified calendar feed)
  if (subpath === '/academic/calendar' && method === 'GET') {
    const month = String(req.query.month || '').trim(); // YYYY-MM optional
    const typeFilter = String(req.query.eventType || 'all').trim();

    const [events, exams, semesters] = await Promise.all([
      AcademicEvent.find({}).sort({ startDate: 1 }).lean(),
      AcademicExam.find({ status: { $ne: 'cancelled' } }).sort({ date: 1, startTime: 1 }).lean(),
      AcademicSemester.find({}).sort({ semesterKey: 1 }).lean()
    ]);

    const unified = [];
    for (const ev of events) {
      unified.push({
        id: String(ev._id),
        source: 'event',
        title: ev.title,
        eventType: ev.eventType,
        category: ev.category,
        startDate: ev.startDate,
        endDate: ev.endDate,
        followsDay: ev.followsDay || '',
        description: ev.description || '',
        isPublished: Boolean(ev.isPublished),
        isCancelled: Boolean(ev.isCancelled)
      });
    }
    for (const ex of exams) {
      unified.push({
        id: String(ex._id),
        source: 'exam',
        title: `${ex.examType}: ${ex.courseCode} — ${ex.courseName}`,
        eventType: 'examination',
        category: ex.examType,
        startDate: ex.date,
        endDate: ex.date,
        semester: ex.semester,
        timeRange: `${ex.startTime}–${ex.endTime}`,
        room: ex.room || '',
        isPublished: ex.status === 'published',
        isCancelled: ex.status === 'cancelled'
      });
    }
    for (const sem of semesters) {
      if (sem.startDate) {
        unified.push({
          id: `sem-start-${sem.semesterKey}`,
          source: 'semester',
          title: `${sem.name} Starts`,
          eventType: 'semester_date',
          category: sem.semesterType === 'summer' ? 'Summer Semester' : 'Regular Semester',
          startDate: sem.startDate,
          endDate: sem.startDate,
          isPublished: true
        });
      }
      if (sem.endDate) {
        unified.push({
          id: `sem-end-${sem.semesterKey}`,
          source: 'semester',
          title: `${sem.name} Ends`,
          eventType: 'semester_date',
          category: sem.semesterType === 'summer' ? 'Summer Semester' : 'Regular Semester',
          startDate: sem.endDate,
          endDate: sem.endDate,
          isPublished: true
        });
      }
    }

    const filtered = unified.filter(item => {
      if (typeFilter !== 'all' && item.eventType !== typeFilter) return false;
      if (month && /^\d{4}-\d{2}$/.test(month)) {
        const monthStart = `${month}-01`;
        const monthEnd = `${month}-31`;
        if (item.endDate < monthStart || item.startDate > monthEnd) return false;
      }
      return true;
    }).sort((a, b) => a.startDate.localeCompare(b.startDate));

    return res.status(200).json({
      success: true,
      month: month || today.slice(0, 7),
      items: filtered
    });
  }

  // 3. HOLIDAY & ACADEMIC EVENT CRUD (/academic/holidays...)
  if (subpath === '/academic/holidays' && method === 'GET') {
    const typeFilter = String(req.query.eventType || 'all');
    const filter = typeFilter !== 'all' ? { eventType: typeFilter } : {};
    const items = await AcademicEvent.find(filter).sort({ startDate: 1 }).lean();
    return res.status(200).json({
      success: true,
      items: items.map(x => ({ ...x, id: String(x._id) }))
    });
  }

  if (subpath === '/academic/holidays' && method === 'POST') {
    const body = parseSafeJsonBody(req, { maxBytes: 24 * 1024 });
    const title = String(body.title || '').trim();
    const eventType = VALID_EVENT_TYPES.includes(body.eventType) ? body.eventType : 'holiday';
    const startDate = String(body.startDate || '').trim();
    const endDate = String(body.endDate || startDate).trim();
    const category = String(body.category || 'University Holiday').trim().slice(0, 80);
    const followsDay = String(body.followsDay || '').trim().slice(0, 20);
    const description = String(body.description || '').trim().slice(0, 500);
    const isPublished = body.isPublished === undefined ? true : Boolean(body.isPublished);

    if (!title || title.length < 2) {
      return res.status(400).json({ success: false, message: 'Holiday or event title is required.' });
    }
    if (!DATE_RE.test(startDate) || !DATE_RE.test(endDate) || endDate < startDate) {
      return res.status(400).json({ success: false, message: 'Valid YYYY-MM-DD start and end dates are required.' });
    }

    const created = await AcademicEvent.create({
      title,
      eventType,
      category,
      startDate,
      endDate,
      followsDay,
      description,
      isPublished,
      isCancelled: false,
      source: 'admin',
      updatedBy: 'admin'
    });

    await recordAdminAudit({
      action: 'ADMIN_CREATE_ACADEMIC_EVENT',
      targetResource: String(created._id),
      status: 'success',
      details: { title, eventType, startDate, endDate, isPublished },
      correlationId
    });

    return res.status(201).json({
      success: true,
      message: `${title} added to the central academic calendar.`,
      item: { ...created.toObject(), id: String(created._id) }
    });
  }

  const holidayIdMatch = subpath.match(/^\/academic\/holidays\/([a-f0-9]{24})$/i);
  if (holidayIdMatch) {
    const id = holidayIdMatch[1];
    const doc = await AcademicEvent.findById(id);
    if (!doc) return res.status(404).json({ success: false, message: 'Calendar entry not found.' });

    if (method === 'PUT') {
      const body = parseSafeJsonBody(req, { maxBytes: 24 * 1024 });
      if (body.title !== undefined) {
        const t = String(body.title).trim();
        if (!t) return res.status(400).json({ success: false, message: 'Title cannot be empty.' });
        doc.title = t;
      }
      if (body.eventType !== undefined && VALID_EVENT_TYPES.includes(body.eventType)) doc.eventType = body.eventType;
      if (body.startDate !== undefined) {
        if (!DATE_RE.test(String(body.startDate))) return res.status(400).json({ success: false, message: 'Invalid start date.' });
        doc.startDate = String(body.startDate);
      }
      if (body.endDate !== undefined) {
        if (!DATE_RE.test(String(body.endDate))) return res.status(400).json({ success: false, message: 'Invalid end date.' });
        doc.endDate = String(body.endDate);
      }
      if (doc.endDate < doc.startDate) {
        return res.status(400).json({ success: false, message: 'End date cannot precede start date.' });
      }
      if (body.category !== undefined) doc.category = String(body.category).trim().slice(0, 80);
      if (body.followsDay !== undefined) doc.followsDay = String(body.followsDay).trim().slice(0, 20);
      if (body.description !== undefined) doc.description = String(body.description).trim().slice(0, 500);
      if (body.isPublished !== undefined) doc.isPublished = Boolean(body.isPublished);
      if (body.isCancelled !== undefined) doc.isCancelled = Boolean(body.isCancelled);
      doc.updatedBy = 'admin';
      await doc.save();

      await recordAdminAudit({
        action: 'ADMIN_UPDATE_ACADEMIC_EVENT',
        targetResource: String(doc._id),
        status: 'success',
        details: { title: doc.title, isPublished: doc.isPublished, isCancelled: doc.isCancelled },
        correlationId
      });

      return res.status(200).json({ success: true, message: `Updated "${doc.title}".`, item: { ...doc.toObject(), id: String(doc._id) } });
    }

    if (method === 'DELETE') {
      await AcademicEvent.deleteOne({ _id: doc._id });
      await recordAdminAudit({
        action: 'ADMIN_DELETE_ACADEMIC_EVENT',
        targetResource: String(doc._id),
        status: 'success',
        details: { title: doc.title },
        correlationId
      });
      return res.status(200).json({ success: true, message: `Deleted "${doc.title}".` });
    }
  }

  // 4. EXAMINATION SCHEDULE (/academic/exams...)
  if (subpath === '/academic/exams' && method === 'GET') {
    const semester = String(req.query.semester || 'all').toUpperCase();
    const examType = String(req.query.examType || 'all');
    const filter = {};
    if (semester !== 'ALL' && VALID_SEMESTERS.includes(semester)) filter.semester = semester;
    if (examType !== 'all' && VALID_EXAM_TYPES.includes(examType)) filter.examType = examType;
    const exams = await AcademicExam.find(filter).sort({ date: 1, startTime: 1 }).lean();
    return res.status(200).json({
      success: true,
      exams: exams.map(x => ({ ...x, id: String(x._id) }))
    });
  }

  if (subpath === '/academic/exams' && method === 'POST') {
    const body = parseSafeJsonBody(req, { maxBytes: 24 * 1024 });
    const examType = VALID_EXAM_TYPES.includes(body.examType) ? body.examType : 'CA-1';
    const semester = String(body.semester || '').trim().toUpperCase();
    const courseCode = String(body.courseCode || '').trim().toUpperCase();
    const courseName = String(body.courseName || '').trim();
    const slot = String(body.slot || '').trim().toUpperCase();
    const date = String(body.date || '').trim();
    const startTime = String(body.startTime || '').trim();
    const endTime = String(body.endTime || '').trim();
    const room = String(body.room || '').trim();
    const instructions = String(body.instructions || '').trim().slice(0, 500);
    const status = ['published', 'draft', 'cancelled'].includes(body.status) ? body.status : 'published';

    if (!VALID_SEMESTERS.includes(semester)) return res.status(400).json({ success: false, message: 'Valid semester (1–8 or S1–S4) is required.' });
    if (!courseCode || !courseName) return res.status(400).json({ success: false, message: 'Course code and course name are required.' });
    if (!DATE_RE.test(date) || !TIME_RE.test(startTime) || !TIME_RE.test(endTime)) {
      return res.status(400).json({ success: false, message: 'Valid exam date (YYYY-MM-DD) and start/end times (HH:MM) are required.' });
    }
    if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
      return res.status(400).json({ success: false, message: 'End time must be after start time.' });
    }

    if (status !== 'cancelled') {
      const sameDayExams = await AcademicExam.find({ date, status: { $ne: 'cancelled' } }).lean();
      const conflicts = sameDayExams.filter(ex => {
        if (!timesOverlap(startTime, endTime, ex.startTime, ex.endTime)) return false;
        const roomClash = room && ex.room && room.toLowerCase() === ex.room.toLowerCase();
        const semCourseClash = ex.semester === semester && ex.courseCode === courseCode;
        const roomOrSlotClash = roomClash || (ex.semester === semester && slot && ex.slot && ex.slot === slot);
        return roomClash || semCourseClash || roomOrSlotClash;
      });
      if (conflicts.length > 0) {
        return res.status(409).json({
          success: false,
          conflict: true,
          message: `Schedule conflict detected with ${conflicts[0].examType} ${conflicts[0].courseCode} (${conflicts[0].startTime}–${conflicts[0].endTime}${conflicts[0].room ? `, Room ${conflicts[0].room}` : ''}).`,
          conflicts
        });
      }
    }

    const created = await AcademicExam.create({
      examType, semester, courseCode, courseName, slot, date, startTime, endTime, room, instructions, status, updatedBy: 'admin'
    });

    await recordAdminAudit({
      action: 'ADMIN_CREATE_EXAM_SCHEDULE',
      targetResource: String(created._id),
      status: 'success',
      details: { examType, semester, courseCode, date, startTime, endTime, room, status },
      correlationId
    });

    return res.status(201).json({
      success: true,
      message: `${examType} schedule created for ${courseCode}.`,
      exam: { ...created.toObject(), id: String(created._id) }
    });
  }

  const examIdMatch = subpath.match(/^\/academic\/exams\/([a-f0-9]{24})$/i);
  if (examIdMatch) {
    const id = examIdMatch[1];
    const doc = await AcademicExam.findById(id);
    if (!doc) return res.status(404).json({ success: false, message: 'Examination entry not found.' });

    if (method === 'PUT') {
      const body = parseSafeJsonBody(req, { maxBytes: 24 * 1024 });
      if (body.examType && VALID_EXAM_TYPES.includes(body.examType)) doc.examType = body.examType;
      if (body.semester && VALID_SEMESTERS.includes(String(body.semester).toUpperCase())) doc.semester = String(body.semester).toUpperCase();
      if (body.courseCode !== undefined) doc.courseCode = String(body.courseCode).trim().toUpperCase();
      if (body.courseName !== undefined) doc.courseName = String(body.courseName).trim();
      if (body.slot !== undefined) doc.slot = String(body.slot).trim().toUpperCase();
      if (body.date !== undefined && DATE_RE.test(String(body.date))) doc.date = String(body.date);
      if (body.startTime !== undefined && TIME_RE.test(String(body.startTime))) doc.startTime = String(body.startTime);
      if (body.endTime !== undefined && TIME_RE.test(String(body.endTime))) doc.endTime = String(body.endTime);
      if (body.room !== undefined) doc.room = String(body.room).trim();
      if (body.instructions !== undefined) doc.instructions = String(body.instructions).trim().slice(0, 500);
      if (body.status && ['published', 'draft', 'cancelled'].includes(body.status)) doc.status = body.status;

      if (doc.status !== 'cancelled') {
        const sameDayExams = await AcademicExam.find({ _id: { $ne: doc._id }, date: doc.date, status: { $ne: 'cancelled' } }).lean();
        const conflicts = sameDayExams.filter(ex => {
          if (!timesOverlap(doc.startTime, doc.endTime, ex.startTime, ex.endTime)) return false;
          const roomClash = doc.room && ex.room && doc.room.toLowerCase() === ex.room.toLowerCase();
          const semSlotClash = ex.semester === doc.semester && doc.slot && ex.slot && ex.slot === doc.slot;
          return roomClash || semSlotClash;
        });
        if (conflicts.length > 0) {
          return res.status(409).json({
            success: false,
            conflict: true,
            message: `Conflict detected with ${conflicts[0].examType} ${conflicts[0].courseCode} (${conflicts[0].startTime}–${conflicts[0].endTime}).`
          });
        }
      }

      doc.updatedBy = 'admin';
      await doc.save();

      await recordAdminAudit({
        action: 'ADMIN_UPDATE_EXAM_SCHEDULE',
        targetResource: String(doc._id),
        status: 'success',
        details: { courseCode: doc.courseCode, date: doc.date, status: doc.status },
        correlationId
      });

      return res.status(200).json({ success: true, message: `Updated examination for ${doc.courseCode}.`, exam: { ...doc.toObject(), id: String(doc._id) } });
    }

    if (method === 'DELETE') {
      await AcademicExam.deleteOne({ _id: doc._id });
      await recordAdminAudit({
        action: 'ADMIN_DELETE_EXAM_SCHEDULE',
        targetResource: String(doc._id),
        status: 'success',
        details: { courseCode: doc.courseCode, date: doc.date },
        correlationId
      });
      return res.status(200).json({ success: true, message: `Deleted examination schedule for ${doc.courseCode}.` });
    }
  }

  // 5. TIMETABLE MANAGEMENT (/academic/timetable...)
  if (subpath === '/academic/timetable' && method === 'GET') {
    const semester = String(req.query.semester || 'all').toUpperCase();
    const filter = (semester !== 'ALL' && VALID_SEMESTERS.includes(semester)) ? { semester } : {};
    const entries = await AcademicTimetable.find(filter).sort({ semester: 1, slot: 1 }).lean();
    return res.status(200).json({
      success: true,
      entries: entries.map(x => ({ ...x, id: String(x._id) }))
    });
  }

  if (subpath === '/academic/timetable' && method === 'POST') {
    const body = parseSafeJsonBody(req, { maxBytes: 24 * 1024 });
    const semester = String(body.semester || '').trim().toUpperCase();
    const courseCode = String(body.courseCode || '').trim().toUpperCase();
    const courseName = String(body.courseName || '').trim();
    const slot = String(body.slot || '').trim().toUpperCase();
    const day = String(body.day || '').trim();
    const startTime = String(body.startTime || '').trim();
    const endTime = String(body.endTime || '').trim();
    const room = String(body.room || '').trim() || 'Not Assigned';
    const faculty = String(body.faculty || '').trim();

    if (!VALID_SEMESTERS.includes(semester)) return res.status(400).json({ success: false, message: 'Valid semester (1–8 or S1–S4) is required.' });
    if (!courseCode || !courseName || !slot) return res.status(400).json({ success: false, message: 'Course code, name, and slot are required.' });

    const created = await AcademicTimetable.create({
      semester, courseCode, courseName, slot, day, startTime, endTime, room, faculty, status: 'active', updatedBy: 'admin'
    });

    await recordAdminAudit({
      action: 'ADMIN_CREATE_TIMETABLE_ENTRY',
      targetResource: String(created._id),
      status: 'success',
      details: { semester, courseCode, slot, room },
      correlationId
    });

    return res.status(201).json({
      success: true,
      message: `Timetable class ${courseCode} (${slot}) saved.`,
      entry: { ...created.toObject(), id: String(created._id) }
    });
  }

  const ttIdMatch = subpath.match(/^\/academic\/timetable\/([a-f0-9]{24})$/i);
  if (ttIdMatch) {
    const id = ttIdMatch[1];
    const doc = await AcademicTimetable.findById(id);
    if (!doc) return res.status(404).json({ success: false, message: 'Timetable entry not found.' });

    if (method === 'PUT') {
      const body = parseSafeJsonBody(req, { maxBytes: 24 * 1024 });
      if (body.slot !== undefined) doc.slot = String(body.slot).trim().toUpperCase();
      if (body.day !== undefined) doc.day = String(body.day).trim();
      if (body.startTime !== undefined) doc.startTime = String(body.startTime).trim();
      if (body.endTime !== undefined) doc.endTime = String(body.endTime).trim();
      if (body.room !== undefined) doc.room = String(body.room).trim() || 'Not Assigned';
      if (body.faculty !== undefined) doc.faculty = String(body.faculty).trim();
      if (body.status && ['active', 'cancelled'].includes(body.status)) doc.status = body.status;
      if (body.cancellationReason !== undefined) doc.cancellationReason = String(body.cancellationReason).trim().slice(0, 300);
      if (body.cancelledDate !== undefined) doc.cancelledDate = String(body.cancelledDate).trim();
      doc.updatedBy = 'admin';
      await doc.save();

      await recordAdminAudit({
        action: doc.status === 'cancelled' ? 'ADMIN_CANCEL_TIMETABLE_CLASS' : 'ADMIN_UPDATE_TIMETABLE_ENTRY',
        targetResource: String(doc._id),
        status: 'success',
        details: { courseCode: doc.courseCode, slot: doc.slot, status: doc.status, room: doc.room },
        correlationId
      });

      return res.status(200).json({ success: true, message: `Timetable updated (${doc.courseCode}).`, entry: { ...doc.toObject(), id: String(doc._id) } });
    }

    if (method === 'DELETE') {
      await AcademicTimetable.deleteOne({ _id: doc._id });
      await recordAdminAudit({
        action: 'ADMIN_DELETE_TIMETABLE_ENTRY',
        targetResource: String(doc._id),
        status: 'success',
        details: { courseCode: doc.courseCode, slot: doc.slot },
        correlationId
      });
      return res.status(200).json({ success: true, message: `Removed timetable entry ${doc.courseCode}.` });
    }
  }

  // 6. SEMESTER MANAGEMENT (/academic/semesters...)
  if (subpath === '/academic/semesters' && method === 'GET') {
    const semesters = await AcademicSemester.find({}).sort({ semesterKey: 1 }).lean();
    semesters.sort((a, b) => VALID_SEMESTERS.indexOf(a.semesterKey) - VALID_SEMESTERS.indexOf(b.semesterKey));
    return res.status(200).json({
      success: true,
      semesters: semesters.map(s => ({ ...s, id: String(s._id) }))
    });
  }

  const semKeyMatch = subpath.match(/^\/academic\/semesters\/([^/]+)$/i);
  if (semKeyMatch && method === 'PUT') {
    const semKey = String(decodeURIComponent(semKeyMatch[1] || '')).trim().toUpperCase();
    if (!VALID_SEMESTERS.includes(semKey)) {
      return res.status(400).json({ success: false, message: 'Invalid semester key (1–8 or S1–S4).' });
    }
    const body = parseSafeJsonBody(req, { maxBytes: 16 * 1024 });
    const sem = await AcademicSemester.findOne({ semesterKey: semKey });
    if (!sem) return res.status(404).json({ success: false, message: 'Semester configuration not found.' });

    if (body.name !== undefined) sem.name = String(body.name).trim().slice(0, 100) || sem.name;
    if (body.startDate !== undefined) sem.startDate = String(body.startDate).trim();
    if (body.endDate !== undefined) sem.endDate = String(body.endDate).trim();
    if (body.registrationStart !== undefined) sem.registrationStart = String(body.registrationStart).trim();
    if (body.registrationEnd !== undefined) sem.registrationEnd = String(body.registrationEnd).trim();
    if (body.academicStatus && ['upcoming', 'active', 'completed', 'archived'].includes(body.academicStatus)) {
      sem.academicStatus = body.academicStatus;
    }
    sem.updatedBy = 'admin';
    await sem.save();

    await recordAdminAudit({
      action: 'ADMIN_UPDATE_SEMESTER_CONFIG',
      targetResource: sem.semesterKey,
      status: 'success',
      details: { name: sem.name, academicStatus: sem.academicStatus, startDate: sem.startDate, endDate: sem.endDate },
      correlationId
    });

    return res.status(200).json({
      success: true,
      message: `${sem.name} configuration updated.`,
      semester: { ...sem.toObject(), id: String(sem._id) }
    });
  }

  return null;
}

module.exports = {
  handleAcademicManagementRequest,
  getPublishedStudentAcademicOverlay,
  ensureAcademicSeeded
};
