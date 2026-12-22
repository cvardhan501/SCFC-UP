const Announcement = require('../models/Announcement');
const StudentNotification = require('../models/StudentNotification');

async function getStudentDashboardNotifications(cleanUsn) {
  const now = new Date();
  const [maintenanceNotices, personalNotifications] = await Promise.all([
    Announcement.find({
      isMaintenance: true,
      maintenanceStatus: { $in: ['scheduled', 'ongoing'] },
      $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }]
    })
      .sort({ priority: -1, createdAt: -1 })
      .limit(3)
      .lean(),
    StudentNotification.find({
      usn: cleanUsn,
      dismissedAt: null,
      publishAt: { $lte: now },
      $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }]
    })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean()
  ]);

  return {
    maintenanceBanners: maintenanceNotices.map(m => ({
      id: String(m._id),
      title: m.title,
      category: m.category,
      htmlContent: m.htmlContent,
      textContent: m.textContent,
      maintenanceStatus: m.maintenanceStatus,
      maintenanceStartAt: m.maintenanceStartAt,
      maintenanceEndAt: m.maintenanceEndAt,
      affectedServices: m.affectedServices || [],
      priority: m.priority || 'medium',
      instructions: m.instructions || ''
    })),
    notifications: personalNotifications.map(n => ({
      id: String(n._id),
      announcementId: String(n.announcementId),
      title: n.title,
      category: n.category,
      htmlContent: n.htmlContent,
      textContent: n.textContent,
      actionText: n.actionText || '',
      actionUrl: n.actionUrl || '',
      isMaintenance: Boolean(n.isMaintenance),
      maintenanceStatus: n.maintenanceStatus || 'scheduled',
      priority: n.priority || 'medium',
      readAt: n.readAt || null,
      publishAt: n.publishAt || n.createdAt,
      createdAt: n.createdAt
    })),
    unreadCount: personalNotifications.filter(n => !n.readAt).length
  };
}

async function applyStudentNotificationAction(cleanUsn, body = {}) {
  const action = String(body.action || '').trim();
  const notificationId = String(body.notificationId || '').trim();

  if (action === 'markAllRead') {
    await StudentNotification.updateMany(
      { usn: cleanUsn, readAt: null },
      { $set: { readAt: new Date() } }
    );
    return { ok: true, ...(await getStudentDashboardNotifications(cleanUsn)) };
  }

  if (!notificationId || !/^[a-f0-9]{24}$/i.test(notificationId)) {
    return { ok: false, status: 400, message: 'Valid notification ID is required.' };
  }

  if (action === 'markRead') {
    await StudentNotification.updateOne(
      { _id: notificationId, usn: cleanUsn },
      { $set: { readAt: new Date() } }
    );
    return { ok: true, ...(await getStudentDashboardNotifications(cleanUsn)) };
  }

  if (action === 'dismiss') {
    await StudentNotification.updateOne(
      { _id: notificationId, usn: cleanUsn },
      { $set: { dismissedAt: new Date(), readAt: new Date() } }
    );
    return { ok: true, ...(await getStudentDashboardNotifications(cleanUsn)) };
  }

  return { ok: false, status: 400, message: 'Unsupported notification action.' };
}

module.exports = {
  getStudentDashboardNotifications,
  applyStudentNotificationAction
};
