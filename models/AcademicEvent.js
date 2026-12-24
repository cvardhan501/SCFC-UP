const mongoose = require('mongoose');

const AcademicEventSchema = new mongoose.Schema({
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: 160
  },
  eventType: {
    type: String,
    enum: ['holiday', 'vacation', 'working_day', 'academic_event', 'registration_deadline'],
    required: true,
    index: true
  },
  category: {
    type: String,
    default: 'University Holiday',
    trim: true,
    maxlength: 80
  },
  startDate: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  endDate: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  followsDay: {
    type: String,
    default: '',
    trim: true,
    maxlength: 20
  },
  description: {
    type: String,
    default: '',
    trim: true,
    maxlength: 500
  },
  affectedSemesters: {
    type: [String],
    default: []
  },
  isPublished: {
    type: Boolean,
    default: true,
    index: true
  },
  isCancelled: {
    type: Boolean,
    default: false
  },
  source: {
    type: String,
    enum: ['seed', 'admin'],
    default: 'admin'
  },
  seedKey: {
    type: String,
    default: '',
    index: true
  },
  updatedBy: {
    type: String,
    default: 'admin'
  }
}, {
  timestamps: true
});

AcademicEventSchema.index({ startDate: 1, endDate: 1 });

module.exports = mongoose.models.AcademicEvent || mongoose.model('AcademicEvent', AcademicEventSchema);
