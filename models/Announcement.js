const mongoose = require('mongoose');

const AnnouncementSchema = new mongoose.Schema({
  title: {
    type: String,
    required: true,
    trim: true,
    maxlength: 200
  },
  emailSubject: {
    type: String,
    trim: true,
    maxlength: 240,
    default: ''
  },
  category: {
    type: String,
    enum: ['General Announcement', 'New Feature', 'Website Update', 'Important Notice', 'Maintenance'],
    default: 'General Announcement'
  },
  htmlContent: {
    type: String,
    required: true,
    maxlength: 20000
  },
  textContent: {
    type: String,
    default: '',
    maxlength: 20000
  },
  actionText: {
    type: String,
    trim: true,
    maxlength: 60,
    default: ''
  },
  actionUrl: {
    type: String,
    trim: true,
    maxlength: 500,
    default: ''
  },
  attachmentName: {
    type: String,
    trim: true,
    maxlength: 180,
    default: ''
  },
  attachmentUrl: {
    type: String,
    trim: true,
    maxlength: 500,
    default: ''
  },
  publishAt: {
    type: Date,
    default: Date.now
  },
  expiresAt: {
    type: Date,
    default: null
  },
  audienceType: {
    type: String,
    enum: ['all', 'active', 'less_active', 'inactive', 'never_logged_in', 'selected'],
    default: 'all'
  },
  selectedUsns: {
    type: [String],
    default: []
  },
  channels: {
    type: String,
    enum: ['email', 'in_app', 'both'],
    default: 'both'
  },
  status: {
    type: String,
    enum: ['draft', 'scheduled', 'published', 'archived'],
    default: 'draft',
    index: true
  },
  isMaintenance: {
    type: Boolean,
    default: false,
    index: true
  },
  maintenanceStatus: {
    type: String,
    enum: ['scheduled', 'ongoing', 'completed', 'postponed'],
    default: 'scheduled'
  },
  maintenanceStartAt: {
    type: Date,
    default: null
  },
  maintenanceEndAt: {
    type: Date,
    default: null
  },
  affectedServices: {
    type: [String],
    default: []
  },
  priority: {
    type: String,
    enum: ['low', 'medium', 'high', 'critical'],
    default: 'medium'
  },
  instructions: {
    type: String,
    trim: true,
    maxlength: 2000,
    default: ''
  },
  campaignId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'EmailCampaign',
    default: null
  },
  createdBy: {
    type: String,
    default: 'Administrator'
  }
}, {
  timestamps: true
});

AnnouncementSchema.index({ isMaintenance: 1, maintenanceStatus: 1, createdAt: -1 });
AnnouncementSchema.index({ status: 1, publishAt: -1 });

module.exports = mongoose.models.Announcement || mongoose.model('Announcement', AnnouncementSchema);
