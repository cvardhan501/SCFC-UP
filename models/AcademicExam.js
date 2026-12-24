const mongoose = require('mongoose');

const AcademicExamSchema = new mongoose.Schema({
  examType: {
    type: String,
    enum: ['CA-1', 'CA-2', 'SEE', 'Practical', 'Lab', 'Re-Exam'],
    required: true,
    index: true
  },
  semester: {
    type: String,
    required: true,
    uppercase: true,
    trim: true,
    enum: ['1', '2', '3', '4', '5', '6', '7', '8', 'S1', 'S2', 'S3', 'S4'],
    index: true
  },
  courseCode: {
    type: String,
    required: true,
    uppercase: true,
    trim: true,
    maxlength: 24
  },
  courseName: {
    type: String,
    required: true,
    trim: true,
    maxlength: 160
  },
  slot: {
    type: String,
    default: '',
    uppercase: true,
    trim: true,
    maxlength: 20
  },
  date: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  startTime: {
    type: String,
    required: true,
    trim: true
  },
  endTime: {
    type: String,
    required: true,
    trim: true
  },
  room: {
    type: String,
    default: '',
    trim: true,
    maxlength: 80
  },
  instructions: {
    type: String,
    default: '',
    trim: true,
    maxlength: 500
  },
  status: {
    type: String,
    enum: ['published', 'draft', 'cancelled'],
    default: 'published',
    index: true
  },
  updatedBy: {
    type: String,
    default: 'admin'
  }
}, {
  timestamps: true
});

AcademicExamSchema.index({ semester: 1, date: 1 });

module.exports = mongoose.models.AcademicExam || mongoose.model('AcademicExam', AcademicExamSchema);
