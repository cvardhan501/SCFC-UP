const mongoose = require('mongoose');

const SystemEventSchema = new mongoose.Schema({
  category: {
    type: String,
    required: true,
    enum: ['api', 'email', 'oauth', 'auth', 'security', 'db', 'error', 'system', 'frontend'],
    index: true
  },
  severity: {
    type: String,
    enum: ['info', 'warn', 'error', 'critical'],
    default: 'info',
    index: true
  },
  eventType: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  endpoint: {
    type: String,
    default: '',
    trim: true
  },
  method: {
    type: String,
    default: '',
    trim: true
  },
  statusCode: {
    type: Number,
    default: null
  },
  latencyMs: {
    type: Number,
    default: null
  },
  provider: {
    type: String,
    default: '',
    trim: true
  },
  deliveryState: {
    type: String,
    enum: ['accepted', 'delivered', 'bounced', 'failed', 'not_applicable'],
    default: 'not_applicable'
  },
  usn: {
    type: String,
    default: '',
    uppercase: true,
    trim: true
  },
  message: {
    type: String,
    required: true,
    trim: true,
    maxlength: 600
  },
  errorCode: {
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

SystemEventSchema.index({ category: 1, createdAt: -1 });
SystemEventSchema.index({ severity: 1, createdAt: -1 });
SystemEventSchema.index({ category: 1, severity: 1, createdAt: -1 });
SystemEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7776000 }); // 90-day retention

module.exports = mongoose.models.SystemEvent || mongoose.model('SystemEvent', SystemEventSchema);
