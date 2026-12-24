const mongoose = require('mongoose');

const AcademicTimetableSchema = new mongoose.Schema({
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
    required: true,
    uppercase: true,
    trim: true,
    maxlength: 30
  },
  day: {
    type: String,
    default: '',
    trim: true,
    maxlength: 20
  },
  startTime: {
    type: String,
    default: '',
    trim: true
  },
  endTime: {
    type: String,
    default: '',
    trim: true
  },
  room: {
    type: String,
    default: 'Not Assigned',
    trim: true,
    maxlength: 80
  },
  faculty: {
    type: String,
    default: '',
    trim: true,
    maxlength: 120
  },
  status: {
    type: String,
    enum: ['active', 'cancelled'],
    default: 'active',
    index: true
  },
  cancellationReason: {
    type: String,
    default: '',
    trim: true,
    maxlength: 300
  },
  cancelledDate: {
    type: String,
    default: '',
    trim: true
  },
  updatedBy: {
    type: String,
    default: 'admin'
  }
}, {
  timestamps: true
});

AcademicTimetableSchema.index({ semester: 1, slot: 1 });

module.exports = mongoose.models.AcademicTimetable || mongoose.model('AcademicTimetable', AcademicTimetableSchema);
