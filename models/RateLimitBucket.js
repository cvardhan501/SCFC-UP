const mongoose = require('mongoose');

const RateLimitBucketSchema = new mongoose.Schema({
  key: {
    type: String,
    required: true,
    unique: true
  },
  scope: {
    type: String,
    required: true,
    index: true
  },
  count: {
    type: Number,
    default: 0
  },
  violationCount: {
    type: Number,
    default: 0
  },
  blockedUntil: {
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

RateLimitBucketSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.RateLimitBucket || mongoose.model('RateLimitBucket', RateLimitBucketSchema);
