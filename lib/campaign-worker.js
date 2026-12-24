const crypto = require('crypto');
const Student = require('../models/Student');
const Announcement = require('../models/Announcement');
const EmailCampaign = require('../models/EmailCampaign');
const CampaignRecipient = require('../models/CampaignRecipient');
const StudentNotification = require('../models/StudentNotification');
const { sendBulkAnnouncementEmail, getBulkEmailDispatchPolicy } = require('./email');
const { recordSystemEvent, redactSensitiveText, maskEmail } = require('./telemetry');

const MAX_SEND_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [30 * 1000, 120 * 1000, 300 * 1000];
const BATCH_SIZE = 10;
const WORKER_LOCK_MS = 60 * 1000;

let schedulerTimer = null;

function sanitizeActionUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/')) return trimmed.slice(0, 400);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 400);
    }
  } catch (_) { }
  return '';
}

function sanitizeAnnouncementHtml(rawHtml) {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  let clean = rawHtml
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(['"]).*?\1/gi, '')
    .replace(/\son[a-z]+\s*=\s*[^\s>]+/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/data:text\/html/gi, '');

  // Keep only safe structural/formatting tags
  clean = clean.replace(/<\/?([a-z0-9]+)([^>]*)>/gi, (full, tagName, attrs) => {
    const tag = tagName.toLowerCase();
    const isClosing = full.startsWith('</');
    const allowed = ['p', 'br', 'b', 'strong', 'i', 'em', 'u', 'ul', 'ol', 'li', 'a', 'div', 'span'];
    if (!allowed.includes(tag)) return '';
    if (isClosing) return `</${tag}>`;
    if (tag === 'a') {
      const hrefMatch = attrs.match(/href\s*=\s*(['"])(.*?)\1/i);
      const safeHref = hrefMatch ? sanitizeActionUrl(hrefMatch[2]) : '';
      return safeHref
        ? `<a href="${safeHref.replace(/"/g, '&quot;')}" target="_blank" rel="noopener noreferrer">`
        : '<a>';
    }
    return `<${tag}>`;
  });

  return clean.slice(0, 18000);
}

function htmlToPlainText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<li>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildAudienceMongoQuery(audienceType, selectedUsns = [], thresholds = { activeDays: 7, inactiveDays: 30 }) {
  const nowMs = Date.now();
  const activeCutoff = new Date(nowMs - (thresholds.activeDays || 7) * 86400000);
  const inactiveCutoff = new Date(nowMs - (thresholds.inactiveDays || 30) * 86400000);

  if (audienceType === 'selected') {
    const clean = Array.from(new Set((selectedUsns || []).map(u => String(u).trim().toUpperCase()).filter(Boolean)));
    return clean.length ? { usn: { $in: clean } } : { usn: '__NONE__' };
  }
  if (audienceType === 'never_logged_in') {
    return { lastLoginAt: null, lastActivityAt: null };
  }
  if (audienceType === 'active') {
    return {
      $or: [{ lastActivityAt: { $gte: activeCutoff } }, { lastLoginAt: { $gte: activeCutoff } }]
    };
  }
  if (audienceType === 'less_active') {
    return {
      $and: [
        { $or: [{ lastLoginAt: { $ne: null } }, { lastActivityAt: { $ne: null } }] },
        { $or: [{ lastActivityAt: null }, { lastActivityAt: { $lt: activeCutoff } }] },
        { $or: [{ lastLoginAt: null }, { lastLoginAt: { $lt: activeCutoff } }] },
        { $or: [{ lastActivityAt: { $gte: inactiveCutoff } }, { lastLoginAt: { $gte: inactiveCutoff } }] }
      ]
    };
  }
  if (audienceType === 'inactive') {
    return {
      $and: [
        { $or: [{ lastLoginAt: { $ne: null } }, { lastActivityAt: { $ne: null } }] },
        { $or: [{ lastActivityAt: null }, { lastActivityAt: { $lt: inactiveCutoff } }] },
        { $or: [{ lastLoginAt: null }, { lastLoginAt: { $lt: inactiveCutoff } }] }
      ]
    };
  }
  return {};
}

function withActiveEligibleStudents(baseQuery) {
  const notDeleted = { $and: [{ isDeleted: { $ne: true } }, { accountStatus: { $ne: 'deleted' } }] };
  if (!baseQuery || Object.keys(baseQuery).length === 0) return notDeleted;
  return { $and: [notDeleted, baseQuery] };
}

async function computeAudienceCounts(selectedUsns = []) {
  const [all, active, lessActive, inactive, neverLoggedIn] = await Promise.all([
    Student.countDocuments(withActiveEligibleStudents({})),
    Student.countDocuments(withActiveEligibleStudents(buildAudienceMongoQuery('active'))),
    Student.countDocuments(withActiveEligibleStudents(buildAudienceMongoQuery('less_active'))),
    Student.countDocuments(withActiveEligibleStudents(buildAudienceMongoQuery('inactive'))),
    Student.countDocuments(withActiveEligibleStudents(buildAudienceMongoQuery('never_logged_in')))
  ]);
  const cleanSelected = Array.from(new Set((selectedUsns || []).map(u => String(u).trim().toUpperCase()).filter(Boolean)));
  const selected = cleanSelected.length
    ? await Student.countDocuments(withActiveEligibleStudents({ usn: { $in: cleanSelected } }))
    : 0;

  return {
    all,
    active,
    less_active: lessActive,
    inactive,
    never_logged_in: neverLoggedIn,
    selected
  };
}

async function resolveEligibleStudents(audienceType, selectedUsns = []) {
  const query = withActiveEligibleStudents(buildAudienceMongoQuery(audienceType, selectedUsns));
  return await Student.find(query)
    .select('_id usn name email recoveryEmail accountStatus')
    .lean();
}

async function seedCampaignRecipients(campaign, announcement) {
  const students = await resolveEligibleStudents(campaign.audienceType, campaign.selectedUsns);
  const needsEmail = campaign.channels === 'email' || campaign.channels === 'both';
  const needsInApp = campaign.channels === 'in_app' || campaign.channels === 'both';

  let seeded = 0;
  for (const stu of students) {
    const targetEmail = (stu.email || stu.recoveryEmail || '').trim().toLowerCase();
    const hasEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail);
    const emailStatus = !needsEmail
      ? 'not_applicable'
      : (hasEmail ? 'pending' : 'skipped');
    const inAppStatus = needsInApp ? 'pending' : 'not_applicable';

    try {
      await CampaignRecipient.updateOne(
        { campaignId: campaign._id, usn: stu.usn },
        {
          $setOnInsert: {
            campaignId: campaign._id,
            studentId: stu._id || null,
            usn: stu.usn,
            name: stu.name || stu.usn,
            email: targetEmail,
            emailStatus,
            inAppStatus,
            attempts: 0,
            lastError: (!hasEmail && needsEmail) ? 'No valid registered email address on account' : ''
          }
        },
        { upsert: true }
      );
      seeded += 1;
    } catch (_) {
      // Unique index guarantees idempotency if retried concurrently
    }
  }

  await refreshCampaignCounters(campaign._id);
  return seeded;
}

async function refreshCampaignCounters(campaignId) {
  const [recipients, campaign] = await Promise.all([
    CampaignRecipient.find({ campaignId }).select('emailStatus inAppStatus').lean(),
    EmailCampaign.findById(campaignId)
  ]);
  if (!campaign) return null;

  const total = recipients.length;
  let emailPending = 0;
  let inAppPending = 0;
  let accepted = 0;
  let simulated = 0;
  let delivered = 0;
  let bounced = 0;
  let failed = 0;
  let skipped = 0;
  let inAppPublished = 0;
  let inAppFailed = 0;

  for (const r of recipients) {
    if (r.inAppStatus === 'published') inAppPublished += 1;
    else if (r.inAppStatus === 'pending') inAppPending += 1;
    else if (r.inAppStatus === 'failed') inAppFailed += 1;

    if (r.emailStatus === 'pending' || r.emailStatus === 'processing') emailPending += 1;
    else if (r.emailStatus === 'accepted') accepted += 1;
    else if (r.emailStatus === 'simulated') simulated += 1;
    else if (r.emailStatus === 'delivered') delivered += 1;
    else if (r.emailStatus === 'bounced') bounced += 1;
    else if (r.emailStatus === 'failed') failed += 1;
    else if (r.emailStatus === 'skipped') skipped += 1;
  }

  const needsEmail = campaign.channels === 'email' || campaign.channels === 'both';
  const pending = (needsEmail ? emailPending : 0) + inAppPending;
  const processed = needsEmail
    ? (accepted + simulated + delivered + bounced + failed + skipped)
    : (inAppPublished + inAppFailed);

  campaign.totalRecipients = total;
  campaign.processedCount = processed;
  campaign.pendingCount = pending;
  campaign.acceptedCount = accepted;
  campaign.simulatedCount = simulated;
  campaign.deliveredCount = delivered;
  campaign.bouncedCount = bounced;
  campaign.failedCount = failed + bounced + (needsEmail ? 0 : inAppFailed);
  campaign.inAppPublishedCount = inAppPublished;

  if (campaign.status !== 'cancelled' && campaign.status !== 'draft') {
    if (pending === 0) {
      campaign.completedAt = campaign.completedAt || new Date();
      const succeeded = accepted + simulated + delivered + (needsEmail ? 0 : inAppPublished);
      const totalFailed = failed + bounced + (needsEmail ? 0 : inAppFailed);
      if (totalFailed > 0 && succeeded > 0) {
        campaign.status = 'partially_failed';
      } else if (totalFailed > 0 && succeeded === 0) {
        campaign.status = 'failed';
      } else {
        campaign.status = 'completed';
      }
      await Announcement.updateOne(
        { _id: campaign.announcementId, status: { $in: ['draft', 'scheduled'] } },
        { $set: { status: 'published' } }
      );
    }
  }

  await campaign.save();
  return campaign;
}

function isTransientEmailError(errStr) {
  return /429|rate limit|timeout|ETIMEDOUT|ECONNRESET|EAI_AGAIN|500|502|503|504|temporar/i.test(String(errStr || ''));
}

async function processCampaignBatch(campaignId) {
  const lockOwner = `worker-${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date();
  const lockUntil = new Date(now.getTime() + WORKER_LOCK_MS);

  const campaign = await EmailCampaign.findOneAndUpdate(
    {
      _id: campaignId,
      status: { $in: ['scheduled', 'processing'] },
      $and: [
        { $or: [{ scheduledAt: null }, { scheduledAt: { $lte: now } }] },
        { $or: [{ lockUntil: null }, { lockUntil: { $lte: now } }] }
      ]
    },
    {
      $set: {
        status: 'processing',
        lockOwner,
        lockUntil
      }
    },
    { new: true }
  );

  if (!campaign) return null;

  try {
    const announcement = await Announcement.findById(campaign.announcementId).lean();
    if (!announcement) {
      campaign.status = 'failed';
      campaign.lastError = 'Associated announcement record not found.';
      campaign.lockUntil = null;
      await campaign.save();
      return campaign;
    }

    if (!campaign.startedAt) {
      campaign.startedAt = now;
      await campaign.save();
    }

    const needsInApp = campaign.channels === 'in_app' || campaign.channels === 'both';
    const needsEmail = campaign.channels === 'email' || campaign.channels === 'both';

    // 1. Publish In-App notifications idempotently
    if (needsInApp) {
      const pendingInApp = await CampaignRecipient.find({
        campaignId: campaign._id,
        inAppStatus: 'pending'
      }).limit(50);

      for (const rec of pendingInApp) {
        try {
          await StudentNotification.updateOne(
            { announcementId: announcement._id, usn: rec.usn },
            {
              $setOnInsert: {
                usn: rec.usn,
                announcementId: announcement._id,
                campaignId: campaign._id,
                title: announcement.title,
                category: announcement.category,
                htmlContent: announcement.htmlContent,
                textContent: announcement.textContent,
                actionText: announcement.actionText || '',
                actionUrl: announcement.actionUrl || '',
                isMaintenance: Boolean(announcement.isMaintenance),
                maintenanceStatus: announcement.maintenanceStatus || 'scheduled',
                priority: announcement.priority || 'medium',
                publishAt: announcement.publishAt || now,
                expiresAt: announcement.expiresAt || null
              }
            },
            { upsert: true }
          );
          rec.inAppStatus = 'published';
          await rec.save();
        } catch (inAppErr) {
          rec.inAppStatus = 'failed';
          rec.lastError = redactSensitiveText(inAppErr.message);
          await rec.save();
        }
      }
    }

    // 2. Process Email batch (enforcing dry-run & production authorization policy)
    let haltOnAuthError = false;
    if (needsEmail) {
      const policy = getBulkEmailDispatchPolicy();
      const effectiveDryRun = Boolean(campaign.isDryRun || !policy.productionSendAllowed);

      const batch = await CampaignRecipient.find({
        campaignId: campaign._id,
        emailStatus: 'pending',
        $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: new Date() } }]
      }).limit(BATCH_SIZE);

      for (const rec of batch) {
        // Re-check cancellation between items
        const freshStatus = await EmailCampaign.findById(campaign._id).select('status').lean();
        if (freshStatus && freshStatus.status === 'cancelled') break;

        rec.emailStatus = 'processing';
        rec.attempts = Number(rec.attempts || 0) + 1;
        await rec.save();

        const sendResult = await sendBulkAnnouncementEmail({
          toEmail: rec.email,
          studentName: rec.name,
          usn: rec.usn,
          title: announcement.title,
          subject: campaign.emailSubject || announcement.emailSubject || announcement.title,
          category: announcement.category,
          htmlContent: announcement.htmlContent,
          textContent: announcement.textContent,
          actionText: announcement.actionText,
          actionUrl: announcement.actionUrl,
          publishAt: announcement.publishAt,
          dryRun: effectiveDryRun
        });

        if (sendResult.success) {
          rec.emailStatus = sendResult.simulated ? 'simulated' : 'accepted';
          rec.providerMessageId = sendResult.id || '';
          rec.lastError = '';
          rec.processedAt = new Date();
          rec.nextRetryAt = null;
          await rec.save();
        } else if (sendResult.isAuthError) {
          // Permanent OAuth failure: never retry endlessly or keep spamming Google OAuth
          rec.emailStatus = 'failed';
          rec.lastError = redactSensitiveText(sendResult.error || 'Gmail OAuth error');
          rec.processedAt = new Date();
          rec.nextRetryAt = null;
          await rec.save();
          campaign.lastError = redactSensitiveText(sendResult.error || 'Gmail OAuth error');
          haltOnAuthError = true;
          break;
        } else {
          const transient = Boolean(sendResult.isTransient) || isTransientEmailError(sendResult.error);
          if (transient && rec.attempts < MAX_SEND_ATTEMPTS) {
            const baseBackoff = RETRY_DELAYS_MS[Math.min(rec.attempts - 1, RETRY_DELAYS_MS.length - 1)];
            const jitterMs = Math.floor(Math.random() * 5000);
            rec.emailStatus = 'pending';
            rec.nextRetryAt = new Date(Date.now() + baseBackoff + jitterMs);
            rec.lastError = redactSensitiveText(sendResult.error);
            await rec.save();
          } else {
            rec.emailStatus = 'failed';
            rec.lastError = redactSensitiveText(sendResult.error || 'Email delivery failed');
            rec.processedAt = new Date();
            rec.nextRetryAt = null;
            await rec.save();
          }
          if (sendResult.isRateLimit) {
            await new Promise(r => setTimeout(r, 2000));
          }
        }

        await new Promise(r => setTimeout(r, effectiveDryRun ? 5 : 150));
      }
    }

    const updated = await refreshCampaignCounters(campaign._id);
    if (haltOnAuthError) {
      await EmailCampaign.updateOne(
        { _id: campaign._id },
        {
          $set: {
            status: updated && (updated.acceptedCount > 0 || updated.inAppPublishedCount > 0) ? 'partially_failed' : 'failed',
            lastError: campaign.lastError || 'Gmail OAuth failure halted campaign.',
            lockUntil: null,
            lockOwner: ''
          }
        }
      );
    } else if (updated && updated.status === 'processing' && updated.pendingCount > 0) {
      // Schedule next batch immediately in Node process while releasing lock
      await EmailCampaign.updateOne({ _id: campaign._id }, { $set: { lockUntil: null, lockOwner: '' } });
      setImmediate(() => {
        processCampaignBatch(campaign._id).catch(() => { });
      });
    } else {
      await EmailCampaign.updateOne({ _id: campaign._id }, { $set: { lockUntil: null, lockOwner: '' } });
    }
    return await EmailCampaign.findById(campaign._id).lean();
  } catch (err) {
    await EmailCampaign.updateOne(
      { _id: campaignId },
      { $set: { lockUntil: null, lockOwner: '', lastError: redactSensitiveText(err.message) } }
    );
    await recordSystemEvent({
      category: 'error',
      severity: 'error',
      eventType: 'campaign_worker_error',
      message: `Campaign worker error for ${campaignId}: ${redactSensitiveText(err.message)}`
    });
    return null;
  }
}

async function tickPendingCampaigns() {
  try {
    const now = new Date();
    const due = await EmailCampaign.find({
      $or: [
        { status: 'scheduled', scheduledAt: { $lte: now } },
        { status: 'processing', $or: [{ lockUntil: null }, { lockUntil: { $lte: now } }] }
      ]
    })
      .select('_id')
      .limit(3)
      .lean();

    for (const c of due) {
      await processCampaignBatch(c._id);
    }
  } catch (_) {
    // Non-blocking background scheduler tick
  }
}

function startCampaignScheduler() {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    tickPendingCampaigns().catch(() => { });
  }, 10000);
  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
}

module.exports = {
  sanitizeActionUrl,
  sanitizeAnnouncementHtml,
  htmlToPlainText,
  buildAudienceMongoQuery,
  computeAudienceCounts,
  resolveEligibleStudents,
  seedCampaignRecipients,
  refreshCampaignCounters,
  processCampaignBatch,
  tickPendingCampaigns,
  startCampaignScheduler
};
