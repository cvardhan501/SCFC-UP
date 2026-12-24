const mongoose = require('mongoose');

const CourseSchema = new mongoose.Schema({
  code: { type: String, required: true },
  name: { type: String, required: true },
  credits: { type: Number, required: true },
  grade: { type: String, required: true, default: 'S' }
}, { _id: false });

const HistorySchema = new mongoose.Schema({
  timestamp: { type: String, required: true },
  text: { type: String, required: true }
}, { _id: false });

const TaskSchema = new mongoose.Schema({
  text: { type: String, required: true },
  done: { type: Boolean, default: false },
  date: { type: String, default: '' }
}, { _id: false });

const NptelCourseSchema = new mongoose.Schema({
  courseName: { type: String, required: true, trim: true },
  courseCode: { type: String, default: '', trim: true, uppercase: true },
  normalizedCode: { type: String, default: '', trim: true, uppercase: true },
  credits: { type: Number, required: true, min: 0.5, max: 6 },
  status: {
    type: String,
    enum: ['Completed (Passed)', 'In Progress', 'Failed'],
    default: 'In Progress'
  }
}, { timestamps: true });

const OpenElectiveRegistrationSchema = new mongoose.Schema({
  courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'OpenElectiveCourse', required: false },
  courseCode: { type: String, required: true, trim: true, uppercase: true },
  normalizedCode: { type: String, required: true, trim: true, uppercase: true },
  courseName: { type: String, required: true, trim: true },
  credits: { type: Number, required: true, min: 0 },
  semester: { type: Number, required: true, min: 1, max: 8 },
  grade: { type: String, default: 'PENDING', trim: true, uppercase: true },
  status: { type: String, enum: ['active', 'passed', 'failed'], default: 'active' },
  passed: { type: Boolean, default: false },
  registeredAt: { type: Date, default: Date.now },
  completedAt: { type: Date }
}, { _id: true });

const StudentSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  usn: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    uppercase: true
  },
  // Store hashed password; never return by default
  password: {
    type: String,
    required: false,
    select: false
  },
  email: {
    type: String,
    required: false,
    trim: true,
    lowercase: true
  },
  recoveryEmail: {
    type: String,
    required: false,
    trim: true,
    lowercase: true
  },
  emailVerified: {
    type: Boolean,
    default: false
  },
  emailVerificationToken: {
    type: String,
    select: false
  },
  emailVerificationExpires: {
    type: Date,
    select: false
  },
  pendingEmail: {
    type: String,
    trim: true,
    lowercase: true
  },
  pendingEmailToken: {
    type: String,
    select: false
  },
  pendingEmailExpires: {
    type: Date,
    select: false
  },
  resetPasswordToken: {
    type: String,
    select: false
  },
  resetPasswordExpires: {
    type: Date,
    select: false
  },
  theme: {
    type: String,
    default: 'dark'
  },
  themePreferenceSet: {
    type: Boolean,
    default: false
  },
  currentSemester: {
    type: Number,
    default: 3
  },
  activeSemesterId: {
    type: String,
    default: '3',
    trim: true
  },
  semesterPreferenceSet: {
    type: Boolean,
    default: false
  },
  // Use a flexible structure to preserve existing frontend expectations (1-8 and S1-S4)
  semesters: {
    type: mongoose.Schema.Types.Mixed,
    default: {
      "1": [], "2": [], "3": [], "4": [],
      "5": [], "6": [], "7": [], "8": [],
      "S1": [], "S2": [], "S3": [], "S4": []
    }
  },
  history: {
    type: [HistorySchema],
    default: []
  },
  tasks: {
    type: [TaskSchema],
    default: []
  },
  examConfig: {
    type: mongoose.Schema.Types.Mixed,
    default: {
      activeExamTab: 'CA1',
      schedules: {
        CA1: { slotDates: {} },
        CA2: { slotDates: {} },
        CA3: { slotDates: {} }
      },
      studyPlanner: { completedTasks: [] },
      holidays: [],
      workingSaturdays: []
    }
  },
  timetable: {
    type: mongoose.Schema.Types.Mixed,
    default: []
  },
  trackerConfig: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  openElectiveRegistrations: {
    type: [OpenElectiveRegistrationSchema],
    default: []
  },
  nptelCourses: {
    type: [NptelCourseSchema],
    default: []
  },
  syncRevision: {
    type: Number,
    default: 0
  },
  accountStatus: {
    type: String,
    enum: ['active', 'suspended', 'deleted', 'archived'],
    default: 'active'
  },
  isDeleted: {
    type: Boolean,
    default: false,
    index: true
  },
  deletedAt: {
    type: Date,
    default: null,
    index: true
  },
  deletedBy: {
    type: String,
    default: '',
    trim: true,
    maxlength: 80
  },
  deletionReason: {
    type: String,
    default: '',
    trim: true,
    maxlength: 500
  },
  restoreUntil: {
    type: Date,
    default: null,
    index: true
  },
  preDeletionStatus: {
    type: String,
    enum: ['active', 'suspended', 'archived', ''],
    default: ''
  },
  restoredAt: {
    type: Date,
    default: null
  },
  restoredBy: {
    type: String,
    default: '',
    trim: true,
    maxlength: 80
  },
  department: {
    type: String,
    default: '',
    trim: true,
    maxlength: 100
  },
  suspensionReason: {
    type: String,
    default: '',
    trim: true,
    maxlength: 500
  },
  suspendedAt: {
    type: Date,
    default: null
  },
  suspendedBy: {
    type: String,
    default: '',
    trim: true,
    maxlength: 80
  },
  suspensionHistory: [{
    action: {
      type: String,
      enum: ['suspended', 'reactivated'],
      required: true
    },
    reason: {
      type: String,
      default: '',
      trim: true,
      maxlength: 500
    },
    actor: {
      type: String,
      default: 'admin',
      trim: true,
      maxlength: 80
    },
    at: {
      type: Date,
      default: Date.now
    }
  }],
  firstLoginAt: {
    type: Date,
    default: null
  },
  lastLoginAt: {
    type: Date,
    default: null
  },
  lastLogoutAt: {
    type: Date,
    default: null
  },
  lastActivityAt: {
    type: Date,
    default: null
  },
  loginCount: {
    type: Number,
    default: 0
  },
  failedLoginCount: {
    type: Number,
    default: 0
  },
  lastFailedLoginAt: {
    type: Date,
    default: null
  },
  passwordResetRequestCount: {
    type: Number,
    default: 0
  },
  passwordChangeCount: {
    type: Number,
    default: 0
  },
  failedResetCount: {
    type: Number,
    default: 0
  },
  lastPasswordResetAt: {
    type: Date,
    default: null
  },
  lastProfileUpdateAt: {
    type: Date,
    default: null
  },
  knownDevices: {
    type: [{
      deviceKey: { type: String, default: '' },
      browser: { type: String, default: 'Unknown' },
      os: { type: String, default: 'Unknown' },
      deviceType: { type: String, default: 'Unknown' },
      firstSeenAt: { type: Date, default: Date.now },
      lastSeenAt: { type: Date, default: Date.now },
      lastLoginAt: { type: Date, default: null },
      lastEvent: { type: String, default: '' }
    }],
    default: []
  }
}, {
  timestamps: true,
  minimize: false,
  optimisticConcurrency: true
});

// Safe partial unique index on non-empty student email (preserves legacy empty/missing emails)
StudentSchema.index(
  { email: 1 },
  {
    unique: true,
    partialFilterExpression: { email: { $type: 'string', $gt: '' } }
  }
);

const StudentModel = mongoose.models.Student || mongoose.model('Student', StudentSchema);

let _emailIndexChecked = false;
StudentModel.ensureEmailUniqueIndex = async function ensureEmailUniqueIndex() {
  if (_emailIndexChecked) return { ok: true, cached: true };
  try {
    if (typeof StudentModel.aggregate === 'function' && StudentModel.collection && typeof StudentModel.collection.createIndex === 'function') {
      const dups = await StudentModel.aggregate([
        { $match: { email: { $type: 'string', $gt: '' } } },
        { $group: { _id: { $toLower: '$email' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $limit: 1 }
      ]);
      if (Array.isArray(dups) && dups.length > 0) {
        console.warn('⚠️ Duplicate student emails detected; skipping automatic unique email index creation.');
        _emailIndexChecked = true;
        return { ok: false, reason: 'DUPLICATES_PRESENT' };
      }
      await StudentModel.collection.createIndex(
        { email: 1 },
        {
          unique: true,
          background: true,
          partialFilterExpression: { email: { $type: 'string', $gt: '' } }
        }
      );
    }
    _emailIndexChecked = true;
    return { ok: true };
  } catch (err) {
    console.warn('⚠️ Safe email partial unique index setup skipped:', err && err.message);
    return { ok: false, reason: err && err.message };
  }
};

module.exports = StudentModel;
