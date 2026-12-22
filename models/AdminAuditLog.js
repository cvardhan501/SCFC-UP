const mongoose = require('mongoose');

const AdminAuditLogSchema = new mongoose.Schema({
  adminId: {
    type: String,
    default: 'admin',
    trim: true
  },
  action: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  targetUsn: {
    type: String,
    default: '',
    uppercase: true,
    trim: true
  },
  targetResource: {
    type: String,
    default: '',
    trim: true
  },
  status: {
    type: String,
    enum: ['success', 'failed', 'blocked'],
    default: 'success'
  },
  details: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  correlationId: {
    type: String,
    default: ''
  },
  createdAt: {
    type: Date,
    default: Date.now,
    index: true
  }
}, {
  minimize: true
});

AdminAuditLogSchema.index({ action: 1, createdAt: -1 });
AdminAuditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 15552000 }); // 180-day retention

module.exports = mongoose.models.AdminAuditLog || mongoose.model('AdminAuditLog', AdminAuditLogSchema);
