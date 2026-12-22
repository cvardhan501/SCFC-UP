const mongoose = require('mongoose');

const EmailCampaignSchema = new mongoose.Schema({
  announcementId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Announcement',
    required: true,
    index: true
  },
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
    default: 'General Announcement'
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
  scheduleMode: {
    type: String,
    enum: ['immediate', 'scheduled'],
    default: 'immediate'
  },
  scheduledAt: {
    type: Date,
    default: null,
    index: true
  },
  timezone: {
    type: String,
    default: 'Asia/Kolkata'
  },
  status: {
    type: String,
    enum: ['draft', 'scheduled', 'processing', 'completed', 'partially_failed', 'failed', 'cancelled'],
    default: 'draft',
    index: true
  },
  isDryRun: {
    type: Boolean,
    default: true
  },
  confirmedByAdmin: {
    type: Boolean,
    default: false
  },
  confirmedAt: {
    type: Date,
    default: null
  },
  createdBy: {
    type: String,
    default: 'Administrator'
  },
  totalRecipients: {
    type: Number,
    default: 0
  },
  processedCount: {
    type: Number,
    default: 0
  },
  pendingCount: {
    type: Number,
    default: 0
  },
  acceptedCount: {
    type: Number,
    default: 0
  },
  simulatedCount: {
    type: Number,
    default: 0
  },
  deliveredCount: {
    type: Number,
    default: 0
  },
  bouncedCount: {
    type: Number,
    default: 0
  },
  failedCount: {
    type: Number,
    default: 0
  },
  inAppPublishedCount: {
    type: Number,
    default: 0
  },
  startedAt: {
    type: Date,
    default: null
  },
  completedAt: {
    type: Date,
    default: null
  },
  cancelledAt: {
    type: Date,
    default: null
  },
  lastError: {
    type: String,
    default: ''
  },
  lockOwner: {
    type: String,
    default: ''
  },
  lockUntil: {
    type: Date,
    default: null
  }
}, {
  timestamps: true
});

EmailCampaignSchema.index({ status: 1, scheduledAt: 1 });
EmailCampaignSchema.index({ createdAt: -1 });

module.exports = mongoose.models.EmailCampaign || mongoose.model('EmailCampaign', EmailCampaignSchema);
