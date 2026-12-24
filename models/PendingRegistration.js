const mongoose = require('mongoose');

const PendingRegistrationSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 100
  },
  usn: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    uppercase: true,
    maxlength: 32
  },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true,
    maxlength: 160
  },
  passwordHash: {
    type: String,
    required: true,
    select: false
  },
  verificationTokenHash: {
    type: String,
    required: true,
    unique: true,
    select: false
  },
  tokenExpiresAt: {
    type: Date,
    required: true
  },
  lastSentAt: {
    type: Date,
    required: true,
    default: Date.now
  },
  resendCount: {
    type: Number,
    default: 0
  },
  usedAt: {
    type: Date,
    default: null
  },
  expiresAt: {
    type: Date,
    required: true
  }
}, {
  timestamps: true
});

PendingRegistrationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.PendingRegistration || mongoose.model('PendingRegistration', PendingRegistrationSchema);
