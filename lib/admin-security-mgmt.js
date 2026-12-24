const mongoose = require('mongoose');
const AdminAuditLog = require('../models/AdminAuditLog');
const SystemEvent = require('../models/SystemEvent');
const StudentActivity = require('../models/StudentActivity');
const RateLimitBucket = require('../models/RateLimitBucket');

function escapeRegex(v) {
  return String(v || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function handleSecurityRequest({ req, res, subpath, method }) {
  if (method !== 'GET') return null;

  // 1. GET /api/admin/security/overview (Aggregated Security & Administration workspace)
  if (subpath === '/security/overview') {
    const tab = String(req.query.tab || 'admin-activity');
    const q = String(req.query.q || '').trim();
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 25));
    const now = new Date();
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    const dbConnected = mongoose.connection && mongoose.connection.readyState === 1;

    const [
      adminLogCount,
      securityEvents24h,
      failedLogins24h,
      activeRateBlocksCount
    ] = await Promise.all([
      AdminAuditLog.countDocuments({}),
      SystemEvent.countDocuments({ $or: [{ category: 'security' }, { severity: { $in: ['warn', 'error', 'critical'] } }], createdAt: { $gte: dayAgo } }),
      StudentActivity.countDocuments({ eventType: { $in: ['login_failed', 'login_blocked_suspended', 'login_blocked_deleted'] }, createdAt: { $gte: dayAgo } }),
      RateLimitBucket.countDocuments({ blockedUntil: { $gt: now } })
    ]);

    const summary = {
      adminLogCount,
      securityEvents24h,
      failedLogins24h,
      activeRateBlocksCount,
      rateLimitStorageHealthy: dbConnected
    };

    if (tab === 'admin-activity' || tab === 'audit-history') {
      const filter = {};
      const statusFilter = String(req.query.status || 'all');
      if (statusFilter !== 'all') filter.status = statusFilter;
      if (q) {
        const rx = new RegExp(escapeRegex(q), 'i');
        filter.$or = [{ action: rx }, { targetUsn: rx }, { targetResource: rx }, { correlationId: rx }];
      }
      const [total, items] = await Promise.all([
        AdminAuditLog.countDocuments(filter),
        AdminAuditLog.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean()
      ]);
      return res.status(200).json({
        success: true,
        tab,
        summary,
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        items
      });
    }

    if (tab === 'security-events') {
      const filter = {
        $or: [
          { category: 'security' },
          { eventType: { $regex: /rate_limit|lockout|invalid|suspicious|blocked|unauthorized|csrf|token/i } },
          { category: 'auth', severity: { $in: ['warn', 'error', 'critical'] } }
        ]
      };
      if (q) {
        const rx = new RegExp(escapeRegex(q), 'i');
        filter.$and = [{ $or: [{ message: rx }, { eventType: rx }, { endpoint: rx }, { usn: rx }] }];
      }
      const [total, items] = await Promise.all([
        SystemEvent.countDocuments(filter),
        SystemEvent.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean()
      ]);
      return res.status(200).json({
        success: true,
        tab,
        summary,
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        items
      });
    }

    if (tab === 'login-attempts') {
      const filter = {
        eventType: { $in: ['login_success', 'login_failed', 'login_blocked_suspended', 'login_blocked_deleted', 'logout'] }
      };
      const outcomeFilter = String(req.query.status || 'all');
      if (outcomeFilter !== 'all') filter.status = outcomeFilter;
      if (q) {
        const rx = new RegExp(escapeRegex(q), 'i');
        filter.$or = [{ usn: rx }, { summary: rx }, { eventType: rx }];
      }
      const [total, items] = await Promise.all([
        StudentActivity.countDocuments(filter),
        StudentActivity.find(filter)
          .select('usn eventType status severity summary device ipHash correlationId createdAt')
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean()
      ]);
      return res.status(200).json({
        success: true,
        tab,
        summary,
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        items: items.map(it => ({
          ...it,
          ipHash: it.ipHash ? `${String(it.ipHash).slice(0, 8)}…` : '—'
        }))
      });
    }

    if (tab === 'rate-limits') {
      const [totalBuckets, activeBlocks, scopeAgg, rateEvents] = await Promise.all([
        RateLimitBucket.countDocuments({}),
        RateLimitBucket.find({ blockedUntil: { $gt: now } })
          .select('scope count blockedUntil resetAt updatedAt')
          .sort({ blockedUntil: -1 })
          .limit(30)
          .lean(),
        RateLimitBucket.aggregate([
          {
            $group: {
              _id: '$scope',
              buckets: { $sum: 1 },
              totalHits: { $sum: '$count' },
              activeBlocks: {
                $sum: {
                  $cond: [{ $gt: ['$blockedUntil', now] }, 1, 0]
                }
              }
            }
          },
          { $sort: { activeBlocks: -1, totalHits: -1 } }
        ]),
        SystemEvent.find({ category: 'security', eventType: { $regex: /rate_limit|lockout|cooldown/i } })
          .sort({ createdAt: -1 })
          .limit(25)
          .lean()
      ]);

      return res.status(200).json({
        success: true,
        tab,
        summary,
        totalBuckets,
        activeBlocks,
        scopes: scopeAgg.map(s => ({
          scope: s._id || 'general',
          buckets: s.buckets || 0,
          totalHits: s.totalHits || 0,
          activeBlocks: s.activeBlocks || 0
        })),
        recentViolations: rateEvents
      });
    }
  }

  return null;
}

module.exports = { handleSecurityRequest };
