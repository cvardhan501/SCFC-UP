const mongoose = require('mongoose');

const CampaignRecipientSchema = new mongoose.Schema({
  campaignId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'EmailCampaign',
    required: true,
    index: true
  },
  studentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Student',
    default: null
  },
  usn: {
    type: String,
    required: true,
    uppercase: true,
    trim: true
  },
  name: {
    type: String,
    default: ''
  },
  email: {
    type: String,
    default: '',
    trim: true,
    lowercase: true
  },
  emailStatus: {
    type: String,
    enum: ['not_applicable', 'pending', 'processing', 'accepted', 'simulated', 'delivered', 'bounced', 'failed', 'skipped'],
    default: 'pending',
    index: true
  },
  inAppStatus: {
    type: String,
    enum: ['not_applicable', 'pending', 'published', 'failed'],
    default: 'not_applicable'
  },
  attempts: {
    type: Number,
    default: 0
  },
  nextRetryAt: {
    type: Date,
    default: null,
    index: true
  },
  providerMessageId: {
    type: String,
    default: ''
  },
  lastError: {
    type: String,
    default: ''
  },
  processedAt: {
    type: Date,
    default: null
  }
}, {
  timestamps: true
});

CampaignRecipientSchema.index({ campaignId: 1, usn: 1 }, { unique: true });
CampaignRecipientSchema.index({ campaignId: 1, emailStatus: 1, nextRetryAt: 1 });

module.exports = mongoose.models.CampaignRecipient || mongoose.model('CampaignRecipient', CampaignRecipientSchema);
