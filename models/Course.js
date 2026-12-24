const mongoose = require('mongoose');

function normalizeCourseCode(code) {
  return String(code || '').trim().replace(/\s+/g, '').toUpperCase();
}

function formatDisplayCode(code) {
  return String(code || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

const VALID_SEMESTERS = ['1', '2', '3', '4', '5', '6', '7', '8', 'S1', 'S2', 'S3', 'S4'];

const CourseSchema = new mongoose.Schema({
  courseCode: {
    type: String,
    required: true,
    trim: true,
    uppercase: true
  },
  normalizedCode: {
    type: String,
    required: true,
    unique: true,
    index: true,
    trim: true,
    uppercase: true
  },
  courseName: {
    type: String,
    required: true,
    trim: true,
    maxlength: 160
  },
  credits: {
    type: Number,
    required: true,
    min: 0,
    max: 20
  },
  category: {
    type: String,
    required: true,
    trim: true,
    maxlength: 80,
    index: true
  },
  courseType: {
    type: String,
    default: 'Theory',
    trim: true,
    maxlength: 60
  },
  description: {
    type: String,
    default: '',
    trim: true,
    maxlength: 600
  },
  semesters: {
    type: [String],
    default: [],
    validate: {
      validator(arr) {
        return Array.isArray(arr) && arr.every(s => VALID_SEMESTERS.includes(String(s).trim().toUpperCase()));
      },
      message: 'Semesters must only contain 1-8 or S1-S4.'
    }
  },
  status: {
    type: String,
    enum: ['active', 'archived'],
    default: 'active',
    index: true
  },
  isOpenElective: {
    type: Boolean,
    default: false,
    index: true
  },
  source: {
    type: String,
    enum: ['builtin', 'admin', 'student'],
    default: 'admin'
  },
  archivedAt: {
    type: Date,
    default: null
  },
  archivedBy: {
    type: String,
    default: ''
  },
  createdByAdminId: {
    type: String,
    default: ''
  },
  updatedByAdminId: {
    type: String,
    default: ''
  }
}, {
  timestamps: true
});

CourseSchema.index({ status: 1, category: 1 });
CourseSchema.index({ semesters: 1, status: 1 });
CourseSchema.index({ updatedAt: -1 });

const Course = mongoose.models.Course || mongoose.model('Course', CourseSchema);

module.exports = Course;
module.exports.normalizeCourseCode = normalizeCourseCode;
module.exports.formatDisplayCode = formatDisplayCode;
module.exports.VALID_SEMESTERS = VALID_SEMESTERS;
