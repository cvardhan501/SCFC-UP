const net = require('net');
const crypto = require('crypto');
const mongoose = require('mongoose');
const RateLimitBucket = require('../models/RateLimitBucket');
const { recordSystemEvent } = require('./telemetry');

// Bounded L1 caches for fast flood rejection
const MAX_L1_COUNTERS = 5000;
const MAX_L1_BLOCKED = 20000;
const l1Counters = new Map();
const l1Blocked = new Map();
const l1EventLogThrottle = new Map();

/**
 * Remove expired entries first; never evict unexpired active security blocks unless
 * an emergency ceiling is exceeded (and then evict soonest-to-expire entries first).
 */
function pruneCacheMap(map, maxEntries, preserveActive = false) {
  if (map.size < maxEntries) return;
  const now = Date.now();

  // Pass 1: Always purge all expired entries
  for (const [k, v] of map.entries()) {
    const exp = typeof v === 'number' ? v : (v && v.expiresAt ? v.expiresAt : 0);
    if (!exp || exp <= now) {
      map.delete(k);
    }
  }
  if (map.size < maxEntries) return;

  // Pass 2: If still above cap
  if (preserveActive) {
    // Only evict active blocks if emergency cap exceeded; drop those expiring soonest first
    const entries = Array.from(map.entries()).map(([k, v]) => [k, typeof v === 'number' ? v : ((v && v.expiresAt) || now)]);
    entries.sort((a, b) => a[1] - b[1]);
    const toRemove = Math.max(1, map.size - Math.floor(maxEntries * 0.85));
    for (let i = 0; i < toRemove && i < entries.length; i++) {
      map.delete(entries[i][0]);
    }
    return;
  }

  const targetSize = Math.floor(maxEntries * 0.8);
  for (const k of map.keys()) {
    map.delete(k);
    if (map.size <= targetSize) break;
  }
}

function normalizeIpString(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let ip = raw.trim();
  if (!ip) return '';
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (ip === '::1') return '127.0.0.1';
  const v4WithPort = ip.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (v4WithPort) ip = v4WithPort[1];
  return net.isIP(ip) ? ip : '';
}

function isRunningOnVercel() {
  return process.env.VERCEL === '1';
}

function isTrustedProxyActive(req) {
  if (isRunningOnVercel()) return true;
  if (String(process.env.TRUST_PROXY || '').toLowerCase() === 'true' || process.env.TRUST_PROXY === '1') {
    return true;
  }
  if (req && req.app && typeof req.app.get === 'function' && req.app.get('trust proxy')) {
    return true;
  }
  return false;
}

/**
 * Extract client IP safely:
 * - On Vercel (VERCEL=1): prefers Vercel's authoritative x-vercel-forwarded-for / x-real-ip, then rightmost XFF.
 * - Behind a non-Vercel reverse proxy (TRUST_PROXY=1 / Express trust proxy): IGNORES x-vercel-forwarded-for,
 *   uses Express-resolved req.ip or rightmost X-Forwarded-For hop.
 * - Direct Express (no trusted proxy): IGNORES all forwarded headers; uses socket remoteAddress only.
 */
function extractClientIp(req) {
  if (!req) return 'unknown';
  const headers = req.headers || {};

  if (isRunningOnVercel()) {
    const vercelIp = normalizeIpString(String(headers['x-vercel-forwarded-for'] || '').split(',')[0]);
    if (vercelIp) return vercelIp;

    const realIp = normalizeIpString(String(headers['x-real-ip'] || ''));
    if (realIp) return realIp;

    const xff = String(headers['x-forwarded-for'] || '');
    if (xff) {
      const parts = xff.split(',').map(p => normalizeIpString(p)).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
  } else if (isTrustedProxyActive(req)) {
    // Non-Vercel trusted proxy: never trust x-vercel-forwarded-for (could be spoofed by client)
    const xff = String(headers['x-forwarded-for'] || '');
    if (xff) {
      const parts = xff.split(',').map(p => normalizeIpString(p)).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
    const expressIp = normalizeIpString(String(req.ip || ''));
    if (expressIp) return expressIp;
  }

  const socketIp = normalizeIpString(
    (req.socket && req.socket.remoteAddress) ||
    (req.connection && req.connection.remoteAddress) ||
    req.ip ||
    ''
  );
  return socketIp || 'unknown';
}

function hashRateLimitId(value) {
  const salt = process.env.RATE_LIMIT_SECRET || process.env.SESSION_SECRET || process.env.JWT_SECRET || 'scfc-rate-limit-salt-2026';
  return crypto.createHmac('sha256', salt).update(String(value || '')).digest('hex').slice(0, 24);
}

function isMongoReady() {
  return mongoose.connection && mongoose.connection.readyState === 1;
}

function consumeMemoryCounter(bucketKey, limit, windowMs, cost = 1) {
  pruneCacheMap(l1Counters, MAX_L1_COUNTERS, false);
  const now = Date.now();
  const bucketStart = Math.floor(now / windowMs) * windowMs;
  const resetAt = bucketStart + windowMs;
  const existing = l1Counters.get(bucketKey);

  if (!existing || existing.resetAt <= now) {
    const nextCount = cost;
    l1Counters.set(bucketKey, { count: nextCount, syncedCount: 0, resetAt, expiresAt: resetAt });
    return {
      count: nextCount,
      remaining: Math.max(0, limit - nextCount),
      retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
      resetAt
    };
  }

  existing.count += cost;
  return {
    count: existing.count,
    remaining: Math.max(0, limit - existing.count),
    retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    resetAt: existing.resetAt
  };
}

async function logRateLimitDegraded({ scope, reason, endpoint = '' }) {
  const now = Date.now();
  const tKey = `degraded:${scope}`;
  const nextAt = l1EventLogThrottle.get(tKey) || 0;
  if (nextAt > now) return;
  pruneCacheMap(l1EventLogThrottle, MAX_L1_COUNTERS, false);
  l1EventLogThrottle.set(tKey, now + 30 * 1000);
  await recordSystemEvent({
    category: 'security',
    severity: 'error',
    eventType: 'rate_limit_storage_degraded',
    endpoint: endpoint || 'rate-limiter',
    statusCode: 503,
    errorCode: 'RATE_LIMIT_STORAGE_DEGRADED',
    message: `Shared rate-limit storage unavailable/degraded for scope "${scope}": ${reason}`
  }).catch(() => {});
}

/**
 * Atomic RateLimitBucket increment with single safe retry on E11000 upsert race.
 */
async function atomicIncrementBucket({ windowKey, cleanScope, cost, expiresAt }) {
  try {
    return await RateLimitBucket.findOneAndUpdate(
      { key: windowKey },
      {
        $inc: { count: cost },
        $setOnInsert: {
          key: windowKey,
          scope: cleanScope,
          expiresAt
        }
      },
      { upsert: true, returnDocument: 'after' }
    );
  } catch (err) {
    // Handle concurrent first-insert duplicate-key race with one atomic increment retry
    if (err && err.code === 11000) {
      return await RateLimitBucket.findOneAndUpdate(
        { key: windowKey },
        { $inc: { count: cost } },
        { returnDocument: 'after' }
      );
    }
    throw err;
  }
}

/**
 * Distributed atomic rate limiter backed by MongoDB RateLimitBucket + L1 block cache.
 * - Security-sensitive endpoints MUST keep syncEvery: 1 and failClosed: true (default for strict scopes).
 * - Buffered mode (syncEvery > 1) is ONLY for high-volume non-auth reads, and still checks/persists
 *   shared MongoDB lockKey across instances.
 */
async function consumeRateLimit({
  scope,
  id,
  limit,
  windowMs,
  blockDurationMs = 0,
  cost = 1,
  syncEvery = 1,
  readOnlyCheck = false,
  failClosed = false,
  endpoint = ''
}) {
  const now = Date.now();
  const cleanScope = String(scope || 'general');
  const safeId = String(id || 'anon');
  const windowBucket = Math.floor(now / windowMs);
  const windowEndMs = (windowBucket + 1) * windowMs;
  const baseKey = `rl:${cleanScope}:${safeId}`;
  const windowKey = `${baseKey}:${windowBucket}`;
  const lockKey = `rl:lock:${cleanScope}:${safeId}`;

  // 1. Fast L1 block cache check (never evicts active blocks prematurely)
  const l1BlockUntil = l1Blocked.get(baseKey);
  if (l1BlockUntil && l1BlockUntil > now) {
    return {
      allowed: false,
      count: limit + 1,
      limit,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((l1BlockUntil - now) / 1000)),
      storage: 'l1-block-cache'
    };
  } else if (l1BlockUntil) {
    l1Blocked.delete(baseKey);
  }

  // 2. Shared storage unavailable check
  if (!isMongoReady()) {
    await logRateLimitDegraded({ scope: cleanScope, reason: 'MongoDB not connected', endpoint });
    if (failClosed) {
      return {
        allowed: false,
        storageUnavailable: true,
        count: 0,
        limit,
        remaining: 0,
        retryAfterSeconds: 30,
        storage: 'fail-closed'
      };
    }
    if (readOnlyCheck) {
      const existing = l1Counters.get(windowKey);
      const count = existing && existing.resetAt > now ? existing.count : 0;
      return {
        allowed: count < limit,
        count,
        limit,
        remaining: Math.max(0, limit - count),
        retryAfterSeconds: count >= limit ? Math.max(1, Math.ceil((existing.resetAt - now) / 1000)) : 0,
        storage: 'memory-fallback'
      };
    }
    // Bounded memory fallback only for non-failClosed endpoints
    const mem = consumeMemoryCounter(windowKey, limit, windowMs, cost);
    if (mem.count > limit) {
      const untilMs = blockDurationMs > 0 ? now + blockDurationMs : mem.resetAt;
      pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
      l1Blocked.set(baseKey, untilMs);
      return {
        allowed: false,
        count: mem.count,
        limit,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((untilMs - now) / 1000)),
        storage: 'memory-fallback'
      };
    }
    return {
      allowed: true,
      count: mem.count,
      limit,
      remaining: mem.remaining,
      retryAfterSeconds: 0,
      storage: 'memory-fallback'
    };
  }

  try {
    // Always honor shared cross-instance lockKey if blockDurationMs > 0
    if (blockDurationMs > 0) {
      const lockDoc = await RateLimitBucket.findOne({ key: lockKey, blockedUntil: { $gt: new Date(now) } }).lean();
      if (lockDoc && lockDoc.blockedUntil) {
        const untilMs = new Date(lockDoc.blockedUntil).getTime();
        pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
        l1Blocked.set(baseKey, untilMs);
        return {
          allowed: false,
          count: limit + 1,
          limit,
          remaining: 0,
          retryAfterSeconds: Math.max(1, Math.ceil((untilMs - now) / 1000)),
          storage: 'mongodb-shared'
        };
      }
    }

    if (readOnlyCheck) {
      const existing = await RateLimitBucket.findOne({ key: windowKey }).lean();
      const count = existing ? Number(existing.count || 0) : 0;
      const blocked = count >= limit;
      return {
        allowed: !blocked,
        count,
        limit,
        remaining: Math.max(0, limit - count),
        retryAfterSeconds: blocked ? Math.max(1, Math.ceil((windowEndMs - now) / 1000)) : 0,
        storage: 'mongodb-shared'
      };
    }

    // 3. Optional buffered flush ONLY when explicitly requested (e.g. non-security polling GET)
    if (syncEvery > 1) {
      const mem = consumeMemoryCounter(windowKey, limit, windowMs, cost);
      const entry = l1Counters.get(windowKey);
      const unsynced = entry ? (entry.count - (entry.syncedCount || 0)) : cost;

      if (mem.count <= limit && unsynced < syncEvery && mem.count < Math.ceil(limit * 0.8)) {
        return {
          allowed: true,
          count: mem.count,
          limit,
          remaining: mem.remaining,
          retryAfterSeconds: 0,
          storage: 'l1-buffered'
        };
      }

      if (entry) entry.syncedCount = entry.count;
      const doc = await atomicIncrementBucket({
        windowKey,
        cleanScope,
        cost: Math.max(1, unsynced),
        expiresAt: new Date(windowEndMs + Math.max(10000, blockDurationMs))
      });
      const total = doc ? Number(doc.count || 0) : mem.count;
      if (total > limit) {
        const untilMs = blockDurationMs > 0 ? now + blockDurationMs : windowEndMs;
        pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
        l1Blocked.set(baseKey, untilMs);
        if (blockDurationMs > 0) {
          await RateLimitBucket.updateOne(
            { key: lockKey },
            {
              $set: {
                scope: cleanScope,
                blockedUntil: new Date(untilMs),
                expiresAt: new Date(untilMs + 10000)
              },
              $inc: { violationCount: 1 }
            },
            { upsert: true }
          ).catch(() => {});
        }
        return {
          allowed: false,
          count: total,
          limit,
          remaining: 0,
          retryAfterSeconds: Math.max(1, Math.ceil((untilMs - now) / 1000)),
          storage: 'mongodb-shared'
        };
      }
      return {
        allowed: true,
        count: total,
        limit,
        remaining: Math.max(0, limit - total),
        retryAfterSeconds: 0,
        storage: 'mongodb-shared'
      };
    }

    // 4. Authoritative strict shared increment (syncEvery === 1)
    const doc = await atomicIncrementBucket({
      windowKey,
      cleanScope,
      cost,
      expiresAt: new Date(windowEndMs + Math.max(10000, blockDurationMs))
    });

    const count = doc ? Number(doc.count || 0) : cost;
    if (count > limit) {
      const untilMs = blockDurationMs > 0 ? now + blockDurationMs : windowEndMs;
      pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
      l1Blocked.set(baseKey, untilMs);
      if (blockDurationMs > 0) {
        await RateLimitBucket.updateOne(
          { key: lockKey },
          {
            $set: {
              scope: cleanScope,
              blockedUntil: new Date(untilMs),
              expiresAt: new Date(untilMs + 10000)
            },
            $inc: { violationCount: 1 }
          },
          { upsert: true }
        ).catch(() => {});
      }
      return {
        allowed: false,
        count,
        limit,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((untilMs - now) / 1000)),
        storage: 'mongodb-shared'
      };
    }

    return {
      allowed: true,
      count,
      limit,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds: 0,
      storage: 'mongodb-shared'
    };
  } catch (err) {
    await logRateLimitDegraded({
      scope: cleanScope,
      reason: (err && err.message) || 'Database operation failed',
      endpoint
    });

    if (failClosed) {
      return {
        allowed: false,
        storageUnavailable: true,
        count: 0,
        limit,
        remaining: 0,
        retryAfterSeconds: 30,
        storage: 'fail-closed'
      };
    }

    if (readOnlyCheck) {
      const existing = l1Counters.get(windowKey);
      const count = existing && existing.resetAt > now ? existing.count : 0;
      return {
        allowed: count < limit,
        count,
        limit,
        remaining: Math.max(0, limit - count),
        retryAfterSeconds: count >= limit ? Math.max(1, Math.ceil((existing.resetAt - now) / 1000)) : 0,
        storage: 'memory-fallback'
      };
    }

    const mem = consumeMemoryCounter(windowKey, limit, windowMs, cost);
    if (mem.count > limit) {
      const untilMs = blockDurationMs > 0 ? now + blockDurationMs : mem.resetAt;
      pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
      l1Blocked.set(baseKey, untilMs);
      return {
        allowed: false,
        count: mem.count,
        limit,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((untilMs - now) / 1000)),
        storage: 'memory-fallback'
      };
    }
    return {
      allowed: true,
      count: mem.count,
      limit,
      remaining: mem.remaining,
      retryAfterSeconds: 0,
      storage: 'memory-fallback'
    };
  }
}

async function clearRateLimitScope({ scope, id, windowMs = 15 * 60 * 1000 }) {
  const cleanScope = String(scope || '');
  const safeId = String(id || '');
  const now = Date.now();
  const baseKey = `rl:${cleanScope}:${safeId}`;
  const lockKey = `rl:lock:${cleanScope}:${safeId}`;
  const curBucket = Math.floor(now / windowMs);
  const windowKey = `${baseKey}:${curBucket}`;
  l1Blocked.delete(baseKey);
  l1Counters.delete(windowKey);
  if (isMongoReady()) {
    await RateLimitBucket.deleteMany({ key: { $in: [lockKey, windowKey] } }).catch(() => {});
  }
}

/**
 * Atomic short in-flight lock (e.g., prevents two concurrent resend clicks from colliding).
 */
async function acquireInFlightLock({ scope, id, lockMs = 15000 }) {
  const now = Date.now();
  const key = `rl:inflight:${scope}:${id}`;
  const l1Until = l1Blocked.get(key);
  if (l1Until && l1Until > now) {
    return { acquired: false, retryAfterSeconds: Math.max(1, Math.ceil((l1Until - now) / 1000)) };
  }

  if (isMongoReady()) {
    try {
      const existing = await RateLimitBucket.findOne({ key, blockedUntil: { $gt: new Date(now) } }).lean();
      if (existing) {
        return {
          acquired: false,
          retryAfterSeconds: Math.max(1, Math.ceil((new Date(existing.blockedUntil).getTime() - now) / 1000))
        };
      }
      const untilMs = now + lockMs;
      await RateLimitBucket.findOneAndUpdate(
        {
          key,
          $or: [{ blockedUntil: null }, { blockedUntil: { $lte: new Date(now) } }]
        },
        {
          $set: {
            scope: String(scope),
            blockedUntil: new Date(untilMs),
            expiresAt: new Date(untilMs + 10000)
          }
        },
        { upsert: true, returnDocument: 'after' }
      );
      pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
      l1Blocked.set(key, untilMs);
      return { acquired: true };
    } catch (err) {
      if (err && err.code === 11000) {
        return { acquired: false, retryAfterSeconds: 5 };
      }
      return { acquired: true };
    }
  }

  pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
  l1Blocked.set(key, now + lockMs);
  return { acquired: true };
}

async function releaseInFlightLock({ scope, id }) {
  const key = `rl:inflight:${scope}:${id}`;
  l1Blocked.delete(key);
  if (isMongoReady()) {
    await RateLimitBucket.deleteOne({ key }).catch(() => {});
  }
}

/**
 * Shared cooldown tracker (e.g. 60s email verification resend cooldown).
 */
async function checkAndTriggerCooldown({ scope, id, cooldownMs, readOnly = false, failClosed = false }) {
  const now = Date.now();
  const key = `rl:cd:${scope}:${id}`;

  const l1Until = l1Blocked.get(key);
  if (l1Until && l1Until > now) {
    return {
      active: true,
      retryAfterSeconds: Math.max(1, Math.ceil((l1Until - now) / 1000))
    };
  } else if (l1Until) {
    l1Blocked.delete(key);
  }

  if (isMongoReady()) {
    try {
      const existing = await RateLimitBucket.findOne({ key, blockedUntil: { $gt: new Date(now) } }).lean();
      if (existing && existing.blockedUntil) {
        const untilMs = new Date(existing.blockedUntil).getTime();
        pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
        l1Blocked.set(key, untilMs);
        return {
          active: true,
          retryAfterSeconds: Math.max(1, Math.ceil((untilMs - now) / 1000))
        };
      }
      if (!readOnly) {
        const untilMs = now + cooldownMs;
        pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
        l1Blocked.set(key, untilMs);
        await RateLimitBucket.updateOne(
          { key },
          {
            $set: {
              scope,
              blockedUntil: new Date(untilMs),
              expiresAt: new Date(untilMs + 10000)
            }
          },
          { upsert: true }
        );
      }
      return { active: false, retryAfterSeconds: Math.ceil(cooldownMs / 1000) };
    } catch (err) {
      await logRateLimitDegraded({ scope, reason: (err && err.message) || 'Cooldown DB error' });
      if (failClosed) {
        return { active: false, storageUnavailable: true, retryAfterSeconds: 30 };
      }
    }
  } else if (failClosed) {
    return { active: false, storageUnavailable: true, retryAfterSeconds: 30 };
  }

  if (!readOnly) {
    pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
    l1Blocked.set(key, now + cooldownMs);
  }
  return { active: false, retryAfterSeconds: Math.ceil(cooldownMs / 1000) };
}

/**
 * Progressive account failure tracker (no permanent lockout; escalates temporary cooldown).
 */
async function getProgressiveLoginBlock({ scope, id }) {
  const now = Date.now();
  const blockKey = `rl:progblock:${scope}:${id}`;
  const l1Until = l1Blocked.get(blockKey);
  if (l1Until && l1Until > now) {
    return {
      blocked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((l1Until - now) / 1000))
    };
  } else if (l1Until) {
    l1Blocked.delete(blockKey);
  }

  if (isMongoReady()) {
    try {
      const doc = await RateLimitBucket.findOne({ key: blockKey, blockedUntil: { $gt: new Date(now) } }).lean();
      if (doc && doc.blockedUntil) {
        const untilMs = new Date(doc.blockedUntil).getTime();
        pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
        l1Blocked.set(blockKey, untilMs);
        return {
          blocked: true,
          retryAfterSeconds: Math.max(1, Math.ceil((untilMs - now) / 1000))
        };
      }
    } catch (_) {}
  }

  return { blocked: false, retryAfterSeconds: 0 };
}

async function recordProgressiveLoginFailure({ scope, id, thresholds = { first: 5, second: 8, third: 12 } }) {
  const now = Date.now();
  const countKey = `rl:progfail:${scope}:${id}`;
  const blockKey = `rl:progblock:${scope}:${id}`;
  let failures = 1;

  if (isMongoReady()) {
    try {
      const doc = await atomicIncrementBucket({
        windowKey: countKey,
        cleanScope: scope,
        cost: 1,
        expiresAt: new Date(now + 30 * 60 * 1000)
      });
      failures = doc ? Number(doc.count || 1) : 1;
    } catch (_) {
      failures = consumeMemoryCounter(countKey, 100, 30 * 60 * 1000, 1).count;
    }
  } else {
    failures = consumeMemoryCounter(countKey, 100, 30 * 60 * 1000, 1).count;
  }

  let cooldownMs = 0;
  if (failures >= thresholds.third) cooldownMs = 15 * 60 * 1000;
  else if (failures >= thresholds.second) cooldownMs = 5 * 60 * 1000;
  else if (failures >= thresholds.first) cooldownMs = 60 * 1000;

  if (cooldownMs > 0) {
    const untilMs = now + cooldownMs;
    pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
    l1Blocked.set(blockKey, untilMs);
    if (isMongoReady()) {
      await RateLimitBucket.updateOne(
        { key: blockKey },
        {
          $set: {
            scope,
            blockedUntil: new Date(untilMs),
            expiresAt: new Date(untilMs + 10000)
          },
          $inc: { violationCount: 1 }
        },
        { upsert: true }
      ).catch(() => {});
    }
  }

  return { failures, cooldownSeconds: Math.ceil(cooldownMs / 1000) };
}

async function clearProgressiveLoginFailures({ scope, id }) {
  const countKey = `rl:progfail:${scope}:${id}`;
  const blockKey = `rl:progblock:${scope}:${id}`;
  l1Blocked.delete(blockKey);
  l1Counters.delete(countKey);
  if (isMongoReady()) {
    await RateLimitBucket.deleteMany({ key: { $in: [countKey, blockKey] } }).catch(() => {});
  }
}

async function logRateLimitViolation({ endpoint, method, ipHash, scope, usn = '', retryAfterSeconds = 60, eventType = 'rate_limit_exceeded' }) {
  const throttleKey = `${eventType}:${scope}:${ipHash}`;
  const now = Date.now();
  const nextAllowed = l1EventLogThrottle.get(throttleKey) || 0;
  if (nextAllowed > now) return;
  pruneCacheMap(l1EventLogThrottle, MAX_L1_COUNTERS, false);
  l1EventLogThrottle.set(throttleKey, now + 30 * 1000);

  await recordSystemEvent({
    category: 'security',
    severity: 'warn',
    eventType,
    endpoint,
    method,
    statusCode: 429,
    usn,
    errorCode: 'RATE_LIMITED',
    message: `Rate limit triggered on ${endpoint} (scope: ${scope}, retryAfter: ${retryAfterSeconds}s)`,
    metadata: {
      scope,
      ipHash,
      retryAfterSeconds
    }
  });
}

function sendRateLimitResponse(res, {
  retryAfterSeconds = 60,
  message = 'Too many requests. Please wait before trying again.',
  limit = null,
  remaining = 0,
  storageUnavailable = false
}) {
  const safeRetry = Math.max(1, Math.ceil(Number(retryAfterSeconds) || 30));
  res.setHeader('Retry-After', String(safeRetry));
  if (storageUnavailable) {
    return res.status(503).json({
      success: false,
      code: 'SECURITY_SERVICE_UNAVAILABLE',
      retryAfterSeconds: safeRetry,
      message: 'Security verification service is temporarily unavailable. Please try again shortly.'
    });
  }
  if (limit !== null) {
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, Number(remaining) || 0)));
  }
  return res.status(429).json({
    success: false,
    code: 'RATE_LIMITED',
    retryAfterSeconds: safeRetry,
    message
  });
}

function clearL1RateLimitCachesForTests() {
  l1Counters.clear();
  l1Blocked.clear();
  l1EventLogThrottle.clear();
}

function getL1CacheStatsForTests() {
  return {
    countersSize: l1Counters.size,
    blockedSize: l1Blocked.size,
    hasBlockedKey: k => l1Blocked.has(k),
    seedBlockedForTests: (k, untilMs) => {
      pruneCacheMap(l1Blocked, MAX_L1_BLOCKED, true);
      l1Blocked.set(k, untilMs);
    }
  };
}

module.exports = {
  extractClientIp,
  isRunningOnVercel,
  isTrustedProxyActive,
  hashRateLimitId,
  consumeRateLimit,
  clearRateLimitScope,
  acquireInFlightLock,
  releaseInFlightLock,
  checkAndTriggerCooldown,
  getProgressiveLoginBlock,
  recordProgressiveLoginFailure,
  clearProgressiveLoginFailures,
  logRateLimitViolation,
  sendRateLimitResponse,
  clearL1RateLimitCachesForTests,
  getL1CacheStatsForTests
};
