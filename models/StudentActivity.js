const mongoose = require('mongoose');

const StudentActivitySchema = new mongoose.Schema({
  studentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Student',
    index: true,
    default: null
  },
  usn: {
    type: String,
    required: true,
    uppercase: true,
    trim: true,
    index: true
  },
  eventType: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  category: {
    type: String,
    required: true,
    enum: ['auth', 'password', 'email', 'profile', 'academic', 'security', 'session'],
    default: 'auth',
    index: true
  },
  status: {
    type: String,
    enum: ['success', 'failed', 'info', 'warning'],
    default: 'info'
  },
  severity: {
    type: String,
    enum: ['info', 'warn', 'error'],
    default: 'info'
  },
  summary: {
    type: String,
    required: true,
    trim: true,
    maxlength: 500
  },
  device: {
    browser: { type: String, default: 'Unknown' },
    os: { type: String, default: 'Unknown' },
    deviceType: { type: String, default: 'Unknown' },
    deviceKey: { type: String, default: '' }
  },
  ipHash: {
    type: String,
    default: ''
  },
  correlationId: {
    type: String,
    default: ''
  },
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  createdAt: {
    type: Date,
    default: Date.now,
    index: true
  }
}, {
  minimize: true
});

StudentActivitySchema.index({ usn: 1, createdAt: -1 });
StudentActivitySchema.index({ usn: 1, category: 1, createdAt: -1 });
StudentActivitySchema.index({ eventType: 1, createdAt: -1 });
StudentActivitySchema.index({ createdAt: 1 }, { expireAfterSeconds: 15552000 }); // 180-day retention

module.exports = mongoose.models.StudentActivity || mongoose.model('StudentActivity', StudentActivitySchema);
