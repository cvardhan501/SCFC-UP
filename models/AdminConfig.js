const mongoose = require('mongoose');

const RevokedSessionSchema = new mongoose.Schema({
  jti: { type: String, required: true },
  expiresAt: { type: Date, required: true }
}, { _id: false });

const AdminConfigSchema = new mongoose.Schema({
  configKey: {
    type: String,
    required: true,
    unique: true,
    default: 'primary'
  },
  adminName: {
    type: String,
    default: 'Administrator',
    trim: true
  },
  pinHash: {
    type: String,
    required: true,
    select: false
  },
  sessionSecret: {
    type: String,
    default: '',
    select: false
  },
  pinSetAt: {
    type: Date,
    default: Date.now
  },
  pinUpdatedAt: {
    type: Date,
    default: Date.now
  },
  sessionVersion: {
    type: Number,
    default: 1
  },
  failedAttempts: {
    type: Number,
    default: 0
  },
  lastFailedAt: {
    type: Date,
    default: null
  },
  lockUntil: {
    type: Date,
    default: null
  },
  lastLoginAt: {
    type: Date,
    default: null
  },
  trackingStartedAt: {
    type: Date,
    default: Date.now
  },
  revokedSessions: {
    type: [RevokedSessionSchema],
    default: []
  }
}, {
  timestamps: true
});

module.exports = mongoose.models.AdminConfig || mongoose.model('AdminConfig', AdminConfigSchema);
