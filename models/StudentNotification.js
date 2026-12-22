const mongoose = require('mongoose');

const StudentNotificationSchema = new mongoose.Schema({
  usn: {
    type: String,
    required: true,
    uppercase: true,
    trim: true,
    index: true
  },
  announcementId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Announcement',
    required: true
  },
  campaignId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'EmailCampaign',
    default: null
  },
  title: {
    type: String,
    required: true,
    trim: true
  },
  category: {
    type: String,
    default: 'General Announcement'
  },
  htmlContent: {
    type: String,
    default: ''
  },
  textContent: {
    type: String,
    default: ''
  },
  actionText: {
    type: String,
    default: ''
  },
  actionUrl: {
    type: String,
    default: ''
  },
  isMaintenance: {
    type: Boolean,
    default: false
  },
  maintenanceStatus: {
    type: String,
    default: 'scheduled'
  },
  priority: {
    type: String,
    default: 'medium'
  },
  readAt: {
    type: Date,
    default: null
  },
  dismissedAt: {
    type: Date,
    default: null
  },
  publishAt: {
    type: Date,
    default: Date.now
  },
  expiresAt: {
    type: Date,
    default: null
  }
}, {
  timestamps: true
});

StudentNotificationSchema.index({ announcementId: 1, usn: 1 }, { unique: true });
StudentNotificationSchema.index({ usn: 1, createdAt: -1 });

module.exports = mongoose.models.StudentNotification || mongoose.model('StudentNotification', StudentNotificationSchema);
