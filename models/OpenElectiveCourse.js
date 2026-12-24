const mongoose = require('mongoose');

function normalizeCourseCode(code) {
  return String(code || '').trim().replace(/\s+/g, '').toUpperCase();
}

function formatDisplayCode(code) {
  return String(code || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

const OpenElectiveCourseSchema = new mongoose.Schema({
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
    trim: true
  },
  credits: {
    type: Number,
    required: true,
    min: 0,
    max: 20
  },
  description: {
    type: String,
    default: '',
    trim: true,
    maxlength: 500
  },
  basket: {
    type: String,
    default: 'Open Elective',
    trim: true,
    maxlength: 80
  },
  source: {
    type: String,
    enum: ['seed', 'student', 'admin'],
    default: 'student'
  },
  status: {
    type: String,
    enum: ['active', 'archived'],
    default: 'active',
    index: true
  },
  archivedAt: {
    type: Date,
    default: null
  },
  updatedByAdminId: {
    type: String,
    default: ''
  },
  // Stored privately for auditability; never returned to clients
  createdByUsn: {
    type: String,
    select: false
  }
}, {
  timestamps: true
});

const OpenElectiveCourse = mongoose.models.OpenElectiveCourse || mongoose.model('OpenElectiveCourse', OpenElectiveCourseSchema);

module.exports = OpenElectiveCourse;
module.exports.normalizeCourseCode = normalizeCourseCode;
module.exports.formatDisplayCode = formatDisplayCode;
