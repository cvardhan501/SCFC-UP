const Announcement = require('../models/Announcement');
const EmailCampaign = require('../models/EmailCampaign');
const CampaignRecipient = require('../models/CampaignRecipient');
const Student = require('../models/Student');
const StudentNotification = require('../models/StudentNotification');
const {
  getBulkEmailDispatchPolicy,
  getPublicEmailCapability,
  verifyGmailOAuthConnection
} = require('./email');
const {
  sanitizeActionUrl,
  sanitizeAnnouncementHtml,
  htmlToPlainText,
  computeAudienceCounts,
  seedCampaignRecipients,
  refreshCampaignCounters,
  processCampaignBatch,
  tickPendingCampaigns
} = require('./campaign-worker');
const { createCorrelationId, maskEmail, recordAdminAudit } = require('./telemetry');
const { parseJsonBody } = require('./auth-session');

const VALID_CATEGORIES = [
  'General Announcement',
  'New Feature',
  'Website Update',
  'Important Notice',
  'Maintenance'
];

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function handleCommunicationsRequest(req, res, subpath, authResult) {
  const method = String(req.method || 'GET').toUpperCase();
  const correlationId = createCorrelationId();
  const policy = getBulkEmailDispatchPolicy();

  // Trigger lightweight non-blocking tick for any due scheduled/pending campaigns
  await tickPendingCampaigns();

  // ---------------------------------------------------------
  // 1. OVERVIEW + HISTORY + MAINTENANCE + CAMPAIGNS LIST
  // ---------------------------------------------------------
  if (subpath === '/communications/overview' && method === 'GET') {
    const q = String(req.query.q || '').trim();
    const categoryFilter = String(req.query.category || 'all');
    const statusFilter = String(req.query.status || 'all');
    const modeFilter = String(req.query.mode || 'all'); // all | dry_run | live
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(30, Math.max(5, Number(req.query.limit) || 12));

    const historyFilter = {};
    if (categoryFilter !== 'all') historyFilter.category = categoryFilter;
    if (statusFilter !== 'all') historyFilter.status = statusFilter;
    if (modeFilter === 'dry_run') historyFilter.isDryRun = true;
    else if (modeFilter === 'live') historyFilter.isDryRun = false;
    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      historyFilter.$or = [{ title: rx }, { emailSubject: rx }, { category: rx }];
    }

    const [
      totalStudents,
      totalCampaigns,
      completedCampaigns,
      scheduledCampaigns,
      failedCampaigns,
      announcementsCount,
      audienceCounts,
      campaigns,
      historyTotal,
      historyItems,
      maintenanceNotices
    ] = await Promise.all([
      Student.countDocuments({}),
      EmailCampaign.countDocuments({}),
      EmailCampaign.countDocuments({ status: 'completed' }),
      EmailCampaign.countDocuments({ status: 'scheduled' }),
      EmailCampaign.countDocuments({ status: { $in: ['failed', 'partially_failed'] } }),
      Announcement.countDocuments({}),
      computeAudienceCounts([]),
      EmailCampaign.find({}).sort({ createdAt: -1 }).limit(30).lean(),
      EmailCampaign.countDocuments(historyFilter),
      EmailCampaign.find(historyFilter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Announcement.find({ isMaintenance: true }).sort({ createdAt: -1 }).limit(25).lean()
    ]);

    return res.status(200).json({
      success: true,
      capability: getPublicEmailCapability(),
      summary: {
        totalStudents,
        totalCampaigns,
        completedCampaigns,
        scheduledCampaigns,
        failedCampaigns,
        announcementsCount
      },
      audienceCounts,
      campaigns,
      maintenanceNotices,
      history: {
        total: historyTotal,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(historyTotal / limit)),
        items: historyItems
      }
    });
  }

  // ---------------------------------------------------------
  // 2. AUDIENCE PREVIEW & SEARCHABLE STUDENT PICKER
  // ---------------------------------------------------------
  if (subpath === '/communications/audience-preview' && method === 'POST') {
    const body = parseJsonBody(req);
    const selectedUsns = Array.isArray(body.selectedUsns) ? body.selectedUsns : [];
    const search = String(body.search || '').trim();
    const semesterFilter = String(body.semester || '').trim().toUpperCase();
    const deptFilter = String(body.department || '').trim();

    const audienceCounts = await computeAudienceCounts(selectedUsns);
    let matches = [];
    if (search || semesterFilter || deptFilter) {
      const clauses = [{ isDeleted: { $ne: true }, accountStatus: { $ne: 'deleted' } }];
      if (search) {
        const rx = new RegExp(escapeRegex(search), 'i');
        clauses.push({ $or: [{ usn: rx }, { name: rx }, { email: rx }] });
      }
      if (semesterFilter && semesterFilter !== 'ALL') {
        if (/^S[1-4]$/.test(semesterFilter)) clauses.push({ activeSemesterId: semesterFilter });
        else if (/^[1-8]$/.test(semesterFilter)) {
          clauses.push({ $or: [{ activeSemesterId: semesterFilter }, { activeSemesterId: { $in: [null, ''] }, currentSemester: Number(semesterFilter) }] });
        }
      }
      if (deptFilter && deptFilter.toLowerCase() !== 'all') {
        clauses.push({ department: new RegExp(`^${escapeRegex(deptFilter)}$`, 'i') });
      }
      const filter = clauses.length > 1 ? { $and: clauses } : clauses[0];
      matches = await Student.find(filter)
        .select('usn name email emailVerified department currentSemester activeSemesterId')
        .limit(50)
        .lean();
    }

    return res.status(200).json({
      success: true,
      audienceCounts,
      matches: matches.map(m => ({
        usn: m.usn,
        name: m.name,
        email: m.email || '',
        department: m.department || '',
        semester: m.activeSemesterId || String(m.currentSemester || 3),
        emailVerified: Boolean(m.emailVerified)
      }))
    });
  }

  // ---------------------------------------------------------
  // 3. CREATE / SAVE DRAFT / SCHEDULE / DISPATCH CAMPAIGN
  // ---------------------------------------------------------
  if (subpath === '/communications/campaigns' && method === 'POST') {
    const body = parseJsonBody(req);
    const actionMode = String(body.mode || 'draft').toLowerCase(); // 'draft' | 'dispatch'
    const title = String(body.title || '').trim();
    const emailSubject = String(body.emailSubject || '').trim();
    const category = VALID_CATEGORIES.includes(body.category) ? body.category : 'General Announcement';
    const htmlContent = sanitizeAnnouncementHtml(body.htmlContent || body.message || '');
    const textContent = htmlToPlainText(htmlContent);
    const actionText = String(body.actionText || '').trim().slice(0, 60);
    const actionUrl = sanitizeActionUrl(body.actionUrl || '');
    const attachmentName = String(body.attachmentName || '').trim().slice(0, 180);
    const attachmentUrl = sanitizeActionUrl(body.attachmentUrl || '');
    const audienceType = ['all', 'active', 'less_active', 'inactive', 'never_logged_in', 'selected'].includes(body.audienceType)
      ? body.audienceType
      : 'all';
    const selectedUsns = Array.isArray(body.selectedUsns)
      ? Array.from(new Set(body.selectedUsns.map(u => String(u).trim().toUpperCase()).filter(Boolean)))
      : [];
    const channels = ['email', 'in_app', 'both'].includes(body.channels) ? body.channels : 'both';
    const scheduleMode = body.scheduleMode === 'scheduled' ? 'scheduled' : 'immediate';
    const scheduledAt = scheduleMode === 'scheduled' && body.scheduledAt ? new Date(body.scheduledAt) : null;
    const timezone = String(body.timezone || 'Asia/Kolkata').trim().slice(0, 60);
    const publishAt = body.publishAt ? new Date(body.publishAt) : new Date();
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;

    if (!title) {
      return res.status(400).json({ success: false, message: 'Announcement Title is required.' });
    }
    if (!textContent) {
      return res.status(400).json({ success: false, message: 'Message Content cannot be empty.' });
    }
    if ((channels === 'email' || channels === 'both') && actionMode === 'dispatch' && !emailSubject) {
      return res.status(400).json({ success: false, message: 'Email Subject is required when Email delivery is selected.' });
    }
    if (audienceType === 'selected' && selectedUsns.length === 0 && actionMode === 'dispatch') {
      return res.status(400).json({ success: false, message: 'Please select at least one student for Selected Students audience.' });
    }
    if (scheduleMode === 'scheduled' && (!scheduledAt || isNaN(scheduledAt.getTime()) || scheduledAt.getTime() <= Date.now())) {
      return res.status(400).json({ success: false, message: 'Scheduled date & time must be in the future.' });
    }

    const requestLiveEmail = Boolean(body.requestLiveEmail);
    const confirmedByAdmin = Boolean(body.confirmedByAdmin);

    if (actionMode === 'dispatch' && !confirmedByAdmin) {
      return res.status(400).json({ success: false, message: 'Final admin confirmation is required before launching a campaign.' });
    }

    if (actionMode === 'dispatch' && requestLiveEmail && (channels === 'email' || channels === 'both')) {
      if (!policy.productionSendAllowed) {
        return res.status(403).json({
          success: false,
          code: 'EMAIL_DISPATCH_DISABLED',
          message: 'Live email dispatch is currently disabled on this server. You can save drafts or run a dry-run simulation.'
        });
      }
      const oauthCheck = await verifyGmailOAuthConnection();
      if (!oauthCheck.valid) {
        return res.status(503).json({
          success: false,
          code: 'GMAIL_OAUTH_INVALID',
          message: oauthCheck.error || 'Gmail OAuth credentials are invalid or expired.'
        });
      }
    }

    const isDryRun = !(policy.productionSendAllowed && requestLiveEmail);

    const announcement = await Announcement.create({
      title,
      emailSubject: emailSubject || title,
      category,
      htmlContent,
      textContent,
      actionText,
      actionUrl,
      attachmentName,
      attachmentUrl,
      publishAt: isNaN(publishAt.getTime()) ? new Date() : publishAt,
      expiresAt: (expiresAt && !isNaN(expiresAt.getTime())) ? expiresAt : null,
      audienceType,
      selectedUsns,
      channels,
      status: actionMode === 'draft' ? 'draft' : (scheduleMode === 'scheduled' ? 'scheduled' : 'published'),
      isMaintenance: category === 'Maintenance',
      createdBy: (authResult.session && authResult.session.adminName) || 'Administrator'
    });

    const campaignStatus = actionMode === 'draft'
      ? 'draft'
      : (scheduleMode === 'scheduled' ? 'scheduled' : 'processing');

    const campaign = await EmailCampaign.create({
      announcementId: announcement._id,
      title,
      emailSubject: emailSubject || title,
      category,
      audienceType,
      selectedUsns,
      channels,
      scheduleMode,
      scheduledAt,
      timezone,
      status: campaignStatus,
      isDryRun,
      confirmedByAdmin: actionMode === 'dispatch',
      confirmedAt: actionMode === 'dispatch' ? new Date() : null,
      createdBy: (authResult.session && authResult.session.adminName) || 'Administrator'
    });

    announcement.campaignId = campaign._id;
    await announcement.save();

    if (actionMode === 'dispatch') {
      await seedCampaignRecipients(campaign, announcement);
      if (scheduleMode === 'immediate') {
        await processCampaignBatch(campaign._id);
      }
    }

    const finalCampaign = await EmailCampaign.findById(campaign._id).lean();
    await recordAdminAudit({
      action: actionMode === 'draft' ? 'ADMIN_CAMPAIGN_DRAFT_SAVED' : 'ADMIN_CAMPAIGN_LAUNCHED',
      targetResource: 'email_campaign',
      status: 'success',
      details: {
        campaignId: String(campaign._id),
        channels,
        audienceType,
        isDryRun,
        totalRecipients: finalCampaign.totalRecipients
      },
      correlationId
    });

    return res.status(201).json({
      success: true,
      message: actionMode === 'draft'
        ? 'Campaign saved as draft.'
        : (scheduleMode === 'scheduled'
          ? `Campaign scheduled (${isDryRun ? 'Dry-Run Mode' : 'Live Mode'}).`
          : `Campaign queued & processed (${isDryRun ? 'Dry-Run Simulation — No real emails sent' : 'Live Dispatch'}).`),
      campaign: finalCampaign
    });
  }

  // ---------------------------------------------------------
  // 4. CAMPAIGN DETAILS, RETRY & CANCEL
  // ---------------------------------------------------------
  const campaignDetailMatch = subpath.match(/^\/communications\/campaigns\/([a-f0-9]{24})$/i);
  if (campaignDetailMatch && method === 'GET') {
    const campaignId = campaignDetailMatch[1];
    const campaign = await EmailCampaign.findById(campaignId).lean();
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Campaign not found.' });
    }
    if (campaign.status === 'processing') {
      await processCampaignBatch(campaign._id);
    }
    const freshCampaign = await EmailCampaign.findById(campaignId).lean();
    const announcement = await Announcement.findById(freshCampaign.announcementId).lean();
    const statusFilter = String(req.query.status || 'all');
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = 25;

    const recFilter = { campaignId: freshCampaign._id };
    if (statusFilter !== 'all') recFilter.emailStatus = statusFilter;

    const [recTotal, recipients] = await Promise.all([
      CampaignRecipient.countDocuments(recFilter),
      CampaignRecipient.find(recFilter).sort({ createdAt: 1 }).skip((page - 1) * limit).limit(limit).lean()
    ]);

    return res.status(200).json({
      success: true,
      campaign: freshCampaign,
      announcement,
      recipients: {
        total: recTotal,
        page,
        totalPages: Math.max(1, Math.ceil(recTotal / limit)),
        items: recipients.map(r => ({
          usn: r.usn,
          name: r.name,
          emailMasked: r.email ? maskEmail(r.email) : 'None',
          emailStatus: r.emailStatus,
          inAppStatus: r.inAppStatus,
          attempts: r.attempts,
          lastError: r.lastError || '',
          processedAt: r.processedAt || null
        }))
      }
    });
  }

  const campaignRetryMatch = subpath.match(/^\/communications\/campaigns\/([a-f0-9]{24})\/retry$/i);
  if (campaignRetryMatch && method === 'POST') {
    const campaignId = campaignRetryMatch[1];
    const campaign = await EmailCampaign.findById(campaignId);
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Campaign not found.' });
    }
    if (campaign.status === 'cancelled') {
      return res.status(400).json({ success: false, message: 'Cancelled campaigns cannot be retried.' });
    }

    // Only reset FAILED recipients — never resend accepted/simulated/delivered rows!
    const resetResult = await CampaignRecipient.updateMany(
      { campaignId: campaign._id, emailStatus: 'failed' },
      { $set: { emailStatus: 'pending', nextRetryAt: null, lastError: '' } }
    );

    if (!resetResult.modifiedCount) {
      return res.status(400).json({ success: false, message: 'No failed recipients eligible for retry.' });
    }

    campaign.status = 'processing';
    campaign.completedAt = null;
    await campaign.save();
    await refreshCampaignCounters(campaign._id);
    await processCampaignBatch(campaign._id);

    await recordAdminAudit({
      action: 'ADMIN_CAMPAIGN_RETRY',
      targetResource: 'email_campaign',
      status: 'success',
      details: { campaignId, retriedCount: resetResult.modifiedCount },
      correlationId
    });

    return res.status(200).json({
      success: true,
      message: `Retrying ${resetResult.modifiedCount} failed recipient(s).`,
      campaign: await EmailCampaign.findById(campaignId).lean()
    });
  }

  const campaignCancelMatch = subpath.match(/^\/communications\/campaigns\/([a-f0-9]{24})\/cancel$/i);
  if (campaignCancelMatch && method === 'POST') {
    const campaignId = campaignCancelMatch[1];
    const campaign = await EmailCampaign.findById(campaignId);
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Campaign not found.' });
    }
    if (!['scheduled', 'processing', 'draft'].includes(campaign.status)) {
      return res.status(400).json({ success: false, message: `Campaign in status "${campaign.status}" cannot be cancelled.` });
    }
    campaign.status = 'cancelled';
    campaign.cancelledAt = new Date();
    campaign.lockUntil = null;
    await campaign.save();

    await CampaignRecipient.updateMany(
      { campaignId: campaign._id, emailStatus: { $in: ['pending', 'processing'] } },
      { $set: { emailStatus: 'skipped', lastError: 'Campaign cancelled by administrator' } }
    );
    await refreshCampaignCounters(campaign._id);

    await recordAdminAudit({
      action: 'ADMIN_CAMPAIGN_CANCELLED',
      targetResource: 'email_campaign',
      status: 'success',
      details: { campaignId },
      correlationId
    });

    return res.status(200).json({
      success: true,
      message: 'Campaign cancelled.',
      campaign: await EmailCampaign.findById(campaignId).lean()
    });
  }

  // ---------------------------------------------------------
  // 5. MAINTENANCE NOTICES (CREATE & UPDATE STATUS)
  // ---------------------------------------------------------
  if (subpath === '/communications/maintenance' && method === 'POST') {
    const body = parseJsonBody(req);
    const title = String(body.title || '').trim();
    const description = sanitizeAnnouncementHtml(body.description || '');
    const textContent = htmlToPlainText(description);
    const startAt = body.maintenanceStartAt ? new Date(body.maintenanceStartAt) : new Date();
    const endAt = body.maintenanceEndAt ? new Date(body.maintenanceEndAt) : null;
    const affectedServices = Array.isArray(body.affectedServices)
      ? body.affectedServices.map(s => String(s).trim()).filter(Boolean).slice(0, 10)
      : String(body.affectedServices || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 10);
    const priority = ['low', 'medium', 'high', 'critical'].includes(body.priority) ? body.priority : 'medium';
    const instructions = String(body.instructions || '').trim().slice(0, 1500);
    const maintenanceStatus = ['scheduled', 'ongoing', 'completed', 'postponed'].includes(body.maintenanceStatus)
      ? body.maintenanceStatus
      : 'scheduled';
    const channels = ['in_app', 'email', 'both'].includes(body.channels) ? body.channels : 'in_app';

    if (!title || !textContent) {
      return res.status(400).json({ success: false, message: 'Maintenance title and description are required.' });
    }

    const announcement = await Announcement.create({
      title,
      emailSubject: `[Maintenance Notice] ${title}`,
      category: 'Maintenance',
      htmlContent: description,
      textContent,
      publishAt: new Date(),
      expiresAt: (endAt && !isNaN(endAt.getTime())) ? endAt : null,
      audienceType: 'all',
      channels,
      status: 'published',
      isMaintenance: true,
      maintenanceStatus,
      maintenanceStartAt: isNaN(startAt.getTime()) ? new Date() : startAt,
      maintenanceEndAt: (endAt && !isNaN(endAt.getTime())) ? endAt : null,
      affectedServices,
      priority,
      instructions,
      createdBy: (authResult.session && authResult.session.adminName) || 'Administrator'
    });

    if (body.requestLiveEmail && channels !== 'in_app') {
      if (!policy.productionSendAllowed) {
        return res.status(403).json({
          success: false,
          code: 'EMAIL_DISPATCH_DISABLED',
          message: 'Live email dispatch is currently disabled on this server.'
        });
      }
      const oauthCheck = await verifyGmailOAuthConnection();
      if (!oauthCheck.valid) {
        return res.status(503).json({
          success: false,
          code: 'GMAIL_OAUTH_INVALID',
          message: oauthCheck.error || 'Gmail OAuth credentials are invalid or expired.'
        });
      }
    }

    const isDryRun = !policy.productionSendAllowed || !body.requestLiveEmail;
    const campaign = await EmailCampaign.create({
      announcementId: announcement._id,
      title,
      emailSubject: `[Maintenance Notice] ${title}`,
      category: 'Maintenance',
      audienceType: 'all',
      channels,
      scheduleMode: 'immediate',
      status: 'processing',
      isDryRun,
      confirmedByAdmin: true,
      confirmedAt: new Date(),
      createdBy: (authResult.session && authResult.session.adminName) || 'Administrator'
    });
    announcement.campaignId = campaign._id;
    await announcement.save();

    await seedCampaignRecipients(campaign, announcement);
    await processCampaignBatch(campaign._id);

    await recordAdminAudit({
      action: 'ADMIN_MAINTENANCE_CREATED',
      targetResource: 'maintenance_notice',
      status: 'success',
      details: { announcementId: String(announcement._id), maintenanceStatus, channels, isDryRun },
      correlationId
    });

    return res.status(201).json({
      success: true,
      message: `Maintenance notice published (${channels === 'in_app' ? 'In-App Banner' : (isDryRun ? 'In-App + Dry-Run Email' : 'In-App + Live Email')}).`,
      notice: await Announcement.findById(announcement._id).lean(),
      campaign: await EmailCampaign.findById(campaign._id).lean()
    });
  }

  const maintPatchMatch = subpath.match(/^\/communications\/maintenance\/([a-f0-9]{24})$/i);
  if (maintPatchMatch && method === 'PATCH') {
    const maintId = maintPatchMatch[1];
    const body = parseJsonBody(req);
    const notice = await Announcement.findOne({ _id: maintId, isMaintenance: true });
    if (!notice) {
      return res.status(404).json({ success: false, message: 'Maintenance notice not found.' });
    }

    const nextStatus = ['scheduled', 'ongoing', 'completed', 'postponed'].includes(body.maintenanceStatus)
      ? body.maintenanceStatus
      : notice.maintenanceStatus;

    notice.maintenanceStatus = nextStatus;
    if (body.maintenanceEndAt) {
      const endD = new Date(body.maintenanceEndAt);
      if (!isNaN(endD.getTime())) notice.maintenanceEndAt = endD;
    }
    await notice.save();

    await StudentNotification.updateMany(
      { announcementId: notice._id },
      { $set: { maintenanceStatus: nextStatus } }
    );

    if (body.sendCompletionAnnouncement && nextStatus === 'completed') {
      const compNotice = await Announcement.create({
        title: `Completed: ${notice.title}`,
        emailSubject: `[Maintenance Completed] ${notice.title}`,
        category: 'Website Update',
        htmlContent: `<p>Scheduled maintenance (<b>${notice.title}</b>) has been completed. All affected services are operating normally.</p>`,
        textContent: `Scheduled maintenance (${notice.title}) has been completed. All affected services are operating normally.`,
        publishAt: new Date(),
        expiresAt: new Date(Date.now() + 3 * 86400000),
        audienceType: 'all',
        channels: 'in_app',
        status: 'published',
        isMaintenance: false,
        createdBy: (authResult.session && authResult.session.adminName) || 'Administrator'
      });
      const compCamp = await EmailCampaign.create({
        announcementId: compNotice._id,
        title: compNotice.title,
        category: 'Website Update',
        audienceType: 'all',
        channels: 'in_app',
        scheduleMode: 'immediate',
        status: 'processing',
        isDryRun: true,
        confirmedByAdmin: true,
        confirmedAt: new Date()
      });
      await seedCampaignRecipients(compCamp, compNotice);
      await processCampaignBatch(compCamp._id);
    }

    await recordAdminAudit({
      action: 'ADMIN_MAINTENANCE_UPDATED',
      targetResource: 'maintenance_notice',
      status: 'success',
      details: { announcementId: maintId, maintenanceStatus: nextStatus },
      correlationId
    });

    return res.status(200).json({
      success: true,
      message: `Maintenance notice updated to "${nextStatus}".`,
      notice: notice.toObject()
    });
  }

  // ---------------------------------------------------------
  // 5. WEBSITE NOTIFICATIONS / ANNOUNCEMENTS CRUD
  // ---------------------------------------------------------
  if (subpath === '/communications/notifications' && method === 'GET') {
    const items = await Announcement.find({}).sort({ createdAt: -1 }).limit(50).lean();
    return res.status(200).json({
      success: true,
      notifications: items.map(a => ({ ...a, id: String(a._id) }))
    });
  }

  if (subpath === '/communications/notifications' && method === 'POST') {
    const body = parseJsonBody(req);
    const title = String(body.title || '').trim();
    const category = VALID_CATEGORIES.includes(body.category) ? body.category : 'General Announcement';
    const htmlContent = sanitizeAnnouncementHtml(body.htmlContent || body.message || '');
    const textContent = htmlToPlainText(htmlContent);
    const audienceType = ['all', 'active', 'less_active', 'inactive', 'never_logged_in', 'selected'].includes(body.audienceType)
      ? body.audienceType
      : 'all';
    const selectedUsns = Array.isArray(body.selectedUsns) ? body.selectedUsns : [];
    const publish = body.publish === undefined ? true : Boolean(body.publish);
    const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;

    if (!title || !textContent) {
      return res.status(400).json({ success: false, message: 'Title and announcement message are required.' });
    }

    const ann = await Announcement.create({
      title,
      emailSubject: title,
      category,
      htmlContent,
      textContent,
      actionText: sanitizeActionUrl(body.actionUrl || '') ? String(body.actionText || '').trim().slice(0, 60) : '',
      actionUrl: sanitizeActionUrl(body.actionUrl || ''),
      audienceType,
      selectedUsns,
      channels: 'in_app',
      status: publish ? 'published' : 'draft',
      publishAt: new Date(),
      expiresAt: expiresAt && !isNaN(expiresAt.getTime()) ? expiresAt : null,
      isMaintenance: category === 'Maintenance',
      createdBy: (authResult.session && authResult.session.adminName) || 'Administrator'
    });

    if (publish) {
      const camp = await EmailCampaign.create({
        announcementId: ann._id,
        title: ann.title,
        category: ann.category,
        audienceType: ann.audienceType,
        selectedUsns: ann.selectedUsns,
        channels: 'in_app',
        scheduleMode: 'immediate',
        status: 'processing',
        isDryRun: true,
        confirmedByAdmin: true,
        confirmedAt: new Date(),
        createdBy: ann.createdBy
      });
      ann.campaignId = camp._id;
      await ann.save();
      await seedCampaignRecipients(camp, ann);
      await processCampaignBatch(camp._id);
    }

    await recordAdminAudit({
      action: publish ? 'ADMIN_WEBSITE_NOTIFICATION_PUBLISHED' : 'ADMIN_WEBSITE_NOTIFICATION_DRAFT',
      targetResource: String(ann._id),
      status: 'success',
      details: { title, category, audienceType },
      correlationId
    });

    return res.status(201).json({
      success: true,
      message: publish ? 'Website notification published to students.' : 'Website notification saved as draft.',
      notification: { ...ann.toObject(), id: String(ann._id) }
    });
  }

  const notifIdMatch = subpath.match(/^\/communications\/notifications\/([a-f0-9]{24})$/i);
  if (notifIdMatch && method === 'PATCH') {
    const id = notifIdMatch[1];
    const body = parseJsonBody(req);
    const ann = await Announcement.findById(id);
    if (!ann) return res.status(404).json({ success: false, message: 'Announcement not found.' });

    if (body.title !== undefined) ann.title = String(body.title).trim() || ann.title;
    if (body.category && VALID_CATEGORIES.includes(body.category)) ann.category = body.category;
    if (body.htmlContent !== undefined || body.message !== undefined) {
      ann.htmlContent = sanitizeAnnouncementHtml(body.htmlContent || body.message || '');
      ann.textContent = htmlToPlainText(ann.htmlContent);
    }
    if (body.expiresAt !== undefined) {
      const exp = body.expiresAt ? new Date(body.expiresAt) : null;
      ann.expiresAt = exp && !isNaN(exp.getTime()) ? exp : null;
    }
    if (body.status && ['draft', 'published', 'archived'].includes(body.status)) {
      ann.status = body.status;
    }
    await ann.save();

    if (ann.status === 'published') {
      await StudentNotification.updateMany(
        { announcementId: ann._id },
        { $set: { title: ann.title, category: ann.category, htmlContent: ann.htmlContent, textContent: ann.textContent, expiresAt: ann.expiresAt } }
      );
      const existingCount = await StudentNotification.countDocuments({ announcementId: ann._id });
      if (existingCount === 0) {
        const camp = await EmailCampaign.create({
          announcementId: ann._id,
          title: ann.title,
          category: ann.category,
          audienceType: ann.audienceType || 'all',
          selectedUsns: ann.selectedUsns || [],
          channels: 'in_app',
          scheduleMode: 'immediate',
          status: 'processing',
          isDryRun: true,
          confirmedByAdmin: true,
          confirmedAt: new Date()
        });
        await seedCampaignRecipients(camp, ann);
        await processCampaignBatch(camp._id);
      }
    } else if (ann.status === 'draft' || ann.status === 'archived') {
      await StudentNotification.deleteMany({ announcementId: ann._id });
    }

    await recordAdminAudit({
      action: 'ADMIN_WEBSITE_NOTIFICATION_UPDATED',
      targetResource: String(ann._id),
      status: 'success',
      details: { title: ann.title, status: ann.status },
      correlationId
    });

    return res.status(200).json({
      success: true,
      message: `Notification updated (${ann.status}).`,
      notification: { ...ann.toObject(), id: String(ann._id) }
    });
  }

  return null;
}

module.exports = { handleCommunicationsRequest };
