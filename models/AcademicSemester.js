const mongoose = require('mongoose');

const AcademicSemesterSchema = new mongoose.Schema({
  semesterKey: {
    type: String,
    required: true,
    unique: true,
    uppercase: true,
    trim: true,
    enum: ['1', '2', '3', '4', '5', '6', '7', '8', 'S1', 'S2', 'S3', 'S4']
  },
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 100
  },
  semesterType: {
    type: String,
    enum: ['regular', 'summer'],
    required: true
  },
  startDate: {
    type: String,
    default: '',
    trim: true
  },
  endDate: {
    type: String,
    default: '',
    trim: true
  },
  registrationStart: {
    type: String,
    default: '',
    trim: true
  },
  registrationEnd: {
    type: String,
    default: '',
    trim: true
  },
  academicStatus: {
    type: String,
    enum: ['upcoming', 'active', 'completed', 'archived'],
    default: 'upcoming',
    index: true
  },
  updatedBy: {
    type: String,
    default: 'admin',
    trim: true
  }
}, {
  timestamps: true
});

module.exports = mongoose.models.AcademicSemester || mongoose.model('AcademicSemester', AcademicSemesterSchema);
