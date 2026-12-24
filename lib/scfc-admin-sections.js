/* =========================================================
   SCFC StudentOS — Admin Panel Modules:
   - Academic Management (Dashboard, Calendar [Month/Week/List],
     Holidays, Examinations, Timetable, Semesters)
   - Security & Administration (Admin Activity, Security Events,
     Login Attempts, Rate Limits, Administrative Audit History)
   ========================================================= */
(function (global) {
  'use strict';

  const VALID_SEMESTERS = ['1', '2', '3', '4', '5', '6', '7', '8', 'S1', 'S2', 'S3', 'S4'];
  const EXAM_TYPES = ['CA-1', 'CA-2', 'SEE', 'Practical', 'Lab', 'Re-Exam'];
  const EVENT_TYPES = [
    { id: 'holiday', label: 'Holiday' },
    { id: 'vacation', label: 'Vacation Period' },
    { id: 'working_day', label: 'Special Working Day' },
    { id: 'academic_event', label: 'Academic Event' },
    { id: 'registration_deadline', label: 'Registration Deadline' }
  ];

  let ctx = null;

  function ensureState() {
    if (!ctx) return null;
    const s = ctx.state;
    if (!s.acadTab) s.acadTab = 'dashboard';
    if (s.acadDash === undefined) s.acadDash = null;
    if (!s.acadCalMonth) s.acadCalMonth = new Date().toISOString().slice(0, 7);
    if (!s.acadCalView) s.acadCalView = 'month'; // month | week | list
    if (!s.acadCalType) s.acadCalType = 'all';
    if (s.acadCalData === undefined) s.acadCalData = null;
    if (s.acadHolidaysData === undefined) s.acadHolidaysData = null;
    if (!s.acadHolFilter) s.acadHolFilter = 'all';
    if (s.acadExamsData === undefined) s.acadExamsData = null;
    if (!s.acadExamFilter) s.acadExamFilter = { semester: 'all', examType: 'all' };
    if (s.acadTtData === undefined) s.acadTtData = null;
    if (!s.acadTtSem) s.acadTtSem = 'all';
    if (s.acadSemData === undefined) s.acadSemData = null;
    if (s.acadBanner === undefined) s.acadBanner = '';
    if (s.acadBannerType === undefined) s.acadBannerType = 'info';

    if (!s.secTab) s.secTab = 'admin-activity';
    if (!s.secQuery) s.secQuery = { q: '', status: 'all', page: 1 };
    if (s.secData === undefined) s.secData = null;
    return s;
  }

  function formatSemLabel(s) {
    const str = String(s || '').trim().toUpperCase();
    return str.startsWith('S') ? `Summer ${str}` : `Semester ${str}`;
  }

  function renderBanner(msg, type, clearExpr) {
    if (!msg) return '';
    const cls = type === 'error' ? 'error' : (type === 'success' ? 'success' : '');
    return `
      <div class="adm-banner show ${cls}" style="display:flex; justify-content:space-between; align-items:center; gap:10px;">
        <span style="min-width:0; word-break:break-word;">${ctx.escHtml(msg)}</span>
        <button type="button" class="adm-pill-btn" style="padding:4px 10px; font-size:11px; flex-shrink:0;" onclick="${clearExpr}">✕</button>
      </div>
    `;
  }

  function openModal(html, widthPx = 640) {
    if (global.SCFCAdminMgmt && typeof global.SCFCAdminMgmt._openRawModal === 'function') {
      global.SCFCAdminMgmt._openRawModal(html, widthPx);
    }
  }

  function closeModal() {
    if (global.SCFCAdminMgmt && typeof global.SCFCAdminMgmt.closeModal === 'function') {
      global.SCFCAdminMgmt.closeModal();
    }
  }

  /* =========================================================
     LOADERS
  ========================================================= */
  async function loadRoute(route, tab) {
    const s = ensureState();
    if (!s) return;

    if (route === 'academic') {
      if (tab === 'dashboard') {
        const { ok, data } = await ctx.adminFetch('/api/admin/academic/dashboard');
        if (ok && data.success) s.acadDash = data;
        else s.errorBanner = (data && data.message) || 'Failed to load academic dashboard.';
      } else if (tab === 'calendar') {
        const qs = new URLSearchParams({
          month: s.acadCalView === 'list' ? '' : s.acadCalMonth,
          eventType: s.acadCalType
        });
        const { ok, data } = await ctx.adminFetch(`/api/admin/academic/calendar?${qs.toString()}`);
        if (ok && data.success) s.acadCalData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load academic calendar.';
      } else if (tab === 'holidays') {
        const { ok, data } = await ctx.adminFetch(`/api/admin/academic/holidays?eventType=${encodeURIComponent(s.acadHolFilter)}`);
        if (ok && data.success) s.acadHolidaysData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load holidays.';
      } else if (tab === 'exams') {
        const f = s.acadExamFilter;
        const qs = new URLSearchParams({ semester: f.semester, examType: f.examType });
        const { ok, data } = await ctx.adminFetch(`/api/admin/academic/exams?${qs.toString()}`);
        if (ok && data.success) s.acadExamsData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load examination schedule.';
      } else if (tab === 'timetable') {
        const { ok, data } = await ctx.adminFetch(`/api/admin/academic/timetable?semester=${encodeURIComponent(s.acadTtSem)}`);
        if (ok && data.success) s.acadTtData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load timetable entries.';
      } else if (tab === 'semesters') {
        const { ok, data } = await ctx.adminFetch('/api/admin/academic/semesters');
        if (ok && data.success) s.acadSemData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load semester configurations.';
      }
      ctx.render();
      return;
    }

    if (route === 'security') {
      const sq = s.secQuery;
      const qs = new URLSearchParams({
        tab: tab || 'admin-activity',
        q: sq.q,
        status: sq.status,
        page: String(sq.page),
        limit: '25'
      });
      const { ok, data } = await ctx.adminFetch(`/api/admin/security/overview?${qs.toString()}`);
      if (ok && data.success) s.secData = data;
      else s.errorBanner = (data && data.message) || 'Failed to load security overview.';
      ctx.render();
    }
  }

  /* =========================================================
     ACADEMIC MANAGEMENT VIEWS
  ========================================================= */
  function renderAcademicDashboard() {
    const s = ensureState();
    const d = s.acadDash;
    const c = (d && d.counts) || { upcomingHolidays: 0, upcomingExams: 0, upcomingEvents: 0, cancelledClasses: 0, timetableEntries: 0 };
    const activeSem = d && d.activeSemester;
    const hols = (d && d.upcomingHolidays) || [];
    const exams = (d && d.upcomingExams) || [];
    const evs = (d && d.upcomingEvents) || [];
    const anns = (d && d.publishedAnnouncements) || [];

    return `
      ${renderBanner(s.acadBanner, s.acadBannerType, 'window.SCFCAdminSections.clearAcadBanner()')}

      <div class="adm-kpi-row-4">
        <div class="adm-stat-card" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/academic/semesters')">
          <div class="adm-stat-icon purple">🗓</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Current Active Semester</div>
            <div class="adm-stat-value" style="font-size:17px;">${activeSem ? ctx.escHtml(activeSem.name) : 'Not Set'}</div>
            <div class="adm-stat-sub">${activeSem && activeSem.startDate ? `${ctx.escHtml(activeSem.startDate)} → ${ctx.escHtml(activeSem.endDate || '—')}` : 'Configure semester dates'}</div>
          </div>
        </div>
        <div class="adm-stat-card" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/academic/holidays')">
          <div class="adm-stat-icon green">🏖</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Upcoming Holidays</div>
            <div class="adm-stat-value">${c.upcomingHolidays}</div>
            <div class="adm-stat-sub">Published calendar holidays</div>
          </div>
        </div>
        <div class="adm-stat-card" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/academic/exams')">
          <div class="adm-stat-icon blue">📝</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Upcoming Examinations</div>
            <div class="adm-stat-value">${c.upcomingExams}</div>
            <div class="adm-stat-sub">Scheduled CA / SEE / Lab</div>
          </div>
        </div>
        <div class="adm-stat-card" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/academic/timetable')">
          <div class="adm-stat-icon amber">⏰</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Timetable Entries</div>
            <div class="adm-stat-value">${c.timetableEntries}</div>
            <div class="adm-stat-sub">${c.cancelledClasses} cancelled class(es)</div>
          </div>
        </div>
      </div>

      <div class="adm-grid-main-side">
        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Upcoming Examinations</h3>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/academic/exams')">Manage Schedule →</button>
          </div>
          ${exams.length ? `
            <div class="adm-activity-list">
              ${exams.map(ex => `
                <div class="adm-activity-row">
                  <div style="min-width:0;">
                    <strong><span class="adm-badge info">${ctx.escHtml(ex.examType)}</span> <code>${ctx.escHtml(ex.courseCode)}</code> · ${ctx.escHtml(ex.courseName)}</strong>
                    <div style="font-size:11.5px; color:var(--adm-muted); margin-top:2px;">${ctx.escHtml(formatSemLabel(ex.semester))} · ${ctx.escHtml(ex.startTime)}–${ctx.escHtml(ex.endTime)}${ex.room ? ` · Room ${ctx.escHtml(ex.room)}` : ''}</div>
                  </div>
                  <span style="font-size:12px; font-weight:700; white-space:nowrap;">${ctx.escHtml(ex.date)}</span>
                </div>
              `).join('')}
            </div>
          ` : `<p style="color:var(--adm-muted); margin:0;">No upcoming examinations published yet.</p>`}
        </section>

        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Upcoming Holidays &amp; Milestones</h3>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/academic/calendar')">Calendar →</button>
          </div>
          ${(hols.length || evs.length) ? `
            <div class="adm-activity-list">
              ${[...hols, ...evs].sort((a, b) => a.startDate.localeCompare(b.startDate)).slice(0, 8).map(ev => `
                <div class="adm-activity-row">
                  <div style="min-width:0;">
                    <strong>${ctx.escHtml(ev.title)}</strong>
                    <div style="font-size:11.5px; color:var(--adm-muted);">${ctx.escHtml(ev.category)}</div>
                  </div>
                  <span style="font-size:12px; color:var(--adm-muted); white-space:nowrap;">${ctx.escHtml(ev.startDate)}${ev.endDate !== ev.startDate ? ` → ${ctx.escHtml(ev.endDate)}` : ''}</span>
                </div>
              `).join('')}
            </div>
          ` : `<p style="color:var(--adm-muted); margin:0;">No upcoming holidays or milestones.</p>`}
        </section>
      </div>

      <section class="adm-card">
        <div class="adm-card-head">
          <h3 class="adm-card-title">Published Academic Announcements</h3>
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/communications/notifications')">Website Notifications →</button>
        </div>
        ${anns.length ? `
          <div class="adm-activity-list">
            ${anns.map(a => `
              <div class="adm-activity-row">
                <div><strong>${ctx.escHtml(a.title)}</strong> <span class="adm-badge info">${ctx.escHtml(a.category)}</span></div>
                <span style="font-size:11.5px; color:var(--adm-muted); white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(a.publishAt || a.createdAt))}</span>
              </div>
            `).join('')}
          </div>
        ` : `<p style="color:var(--adm-muted); margin:0;">No published announcements right now.</p>`}
      </section>
    `;
  }

  function renderAcademicCalendar() {
    const s = ensureState();
    const items = (s.acadCalData && s.acadCalData.items) || [];
    const monthStr = s.acadCalMonth || new Date().toISOString().slice(0, 7);
    const [yr, mo] = monthStr.split('-').map(Number);

    let gridHtml = '';
    if (s.acadCalView === 'month' && yr && mo) {
      const firstDay = new Date(Date.UTC(yr, mo - 1, 1));
      const startDow = firstDay.getUTCDay();
      const daysInMonth = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
      const cells = [];
      for (let i = 0; i < startDow; i++) cells.push(`<div class="adm-cal-cell empty"></div>`);
      for (let d = 1; d <= daysInMonth; d++) {
        const iso = `${monthStr}-${String(d).padStart(2, '0')}`;
        const dayEvents = items.filter(it => it.startDate <= iso && it.endDate >= iso);
        cells.push(`
          <div class="adm-cal-cell">
            <div class="adm-cal-day">${d}</div>
            <div class="adm-cal-events">
              ${dayEvents.slice(0, 3).map(ev => `
                <div class="adm-cal-pill ${ctx.escHtml(ev.eventType)}" title="${ctx.escHtml(ev.title)}">${ctx.escHtml(ev.title)}</div>
              `).join('')}
              ${dayEvents.length > 3 ? `<div style="font-size:10.5px; color:var(--adm-muted);">+${dayEvents.length - 3} more</div>` : ''}
            </div>
          </div>
        `);
      }
      gridHtml = `
        <div class="adm-cal-weekdays"><span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span></div>
        <div class="adm-cal-grid">${cells.join('')}</div>
      `;
    } else if (s.acadCalView === 'week') {
      const baseDate = new Date(`${monthStr}-01T00:00:00Z`);
      const weekRows = [];
      for (let i = 0; i < 7; i++) {
        const dt = new Date(baseDate.getTime() + i * 86400000);
        const iso = dt.toISOString().slice(0, 10);
        const dayEvs = items.filter(it => it.startDate <= iso && it.endDate >= iso);
        weekRows.push(`
          <div class="adm-mobile-card">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong>${ctx.escHtml(dt.toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'short', timeZone: 'UTC' }))}</strong>
              <code>${iso}</code>
            </div>
            ${dayEvs.length ? dayEvs.map(ev => `<div class="adm-cal-pill ${ctx.escHtml(ev.eventType)}">${ctx.escHtml(ev.title)}</div>`).join('') : `<div style="font-size:12px; color:var(--adm-muted);">No scheduled events</div>`}
          </div>
        `);
      }
      gridHtml = `<div style="display:flex; flex-direction:column; gap:10px;">${weekRows.join('')}</div>`;
    } else {
      gridHtml = items.length ? `
        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Start Date</th><th>End Date</th><th>Type</th><th>Title</th><th>Category</th><th>Status</th></tr></thead>
            <tbody>
              ${items.map(it => `
                <tr>
                  <td style="white-space:nowrap;">${ctx.escHtml(it.startDate)}</td>
                  <td style="white-space:nowrap;">${ctx.escHtml(it.endDate)}</td>
                  <td><span class="adm-badge info">${ctx.escHtml(it.eventType)}</span></td>
                  <td><strong>${ctx.escHtml(it.title)}</strong></td>
                  <td>${ctx.escHtml(it.category || '—')}</td>
                  <td><span class="adm-badge ${it.isPublished ? 'healthy' : 'warn'}">${it.isPublished ? 'Published' : 'Draft'}</span></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        <div class="adm-mobile-cards">
          ${items.map(it => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <strong>${ctx.escHtml(it.title)}</strong>
                <span class="adm-badge info">${ctx.escHtml(it.eventType)}</span>
              </div>
              <div style="font-size:12px; color:var(--adm-muted);">${ctx.escHtml(it.startDate)}${it.endDate !== it.startDate ? ` → ${ctx.escHtml(it.endDate)}` : ''} · ${ctx.escHtml(it.category || '')}</div>
            </div>
          `).join('')}
        </div>
      ` : `<p style="color:var(--adm-muted); margin:0;">No calendar events matched this filter.</p>`;
    }

    return `
      <section class="adm-card">
        <div class="adm-controls">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Central Academic Calendar</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Unified source combining Holidays, Vacations, Working Days, Examinations, Semesters &amp; Deadlines</p>
          </div>
          <div class="adm-filter-bar">
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/academic/holidays')">+ Add Holiday / Event</button>
          </div>
        </div>

        <div class="adm-controls" style="margin-bottom:14px;">
          <div class="adm-tabs adm-tabs-scroll">
            <button type="button" class="adm-tab-btn ${s.acadCalView === 'month' ? 'active' : ''}" onclick="window.SCFCAdminSections.setCalOption('acadCalView','month')">Monthly View</button>
            <button type="button" class="adm-tab-btn ${s.acadCalView === 'week' ? 'active' : ''}" onclick="window.SCFCAdminSections.setCalOption('acadCalView','week')">Weekly View</button>
            <button type="button" class="adm-tab-btn ${s.acadCalView === 'list' ? 'active' : ''}" onclick="window.SCFCAdminSections.setCalOption('acadCalView','list')">List View</button>
          </div>

          <div class="adm-filter-bar">
            <input type="month" class="adm-input" value="${ctx.escHtml(monthStr)}" onchange="window.SCFCAdminSections.setCalOption('acadCalMonth', this.value)" />
            <select class="adm-select" onchange="window.SCFCAdminSections.setCalOption('acadCalType', this.value)">
              <option value="all" ${s.acadCalType === 'all' ? 'selected' : ''}>All Event Types</option>
              <option value="holiday" ${s.acadCalType === 'holiday' ? 'selected' : ''}>Holidays</option>
              <option value="vacation" ${s.acadCalType === 'vacation' ? 'selected' : ''}>Vacations</option>
              <option value="working_day" ${s.acadCalType === 'working_day' ? 'selected' : ''}>Special Working Days</option>
              <option value="examination" ${s.acadCalType === 'examination' ? 'selected' : ''}>Examinations</option>
              <option value="academic_event" ${s.acadCalType === 'academic_event' ? 'selected' : ''}>Academic Events</option>
              <option value="semester_date" ${s.acadCalType === 'semester_date' ? 'selected' : ''}>Semester Dates</option>
            </select>
          </div>
        </div>

        ${gridHtml}
      </section>
    `;
  }

  function renderHolidayManagement() {
    const s = ensureState();
    const items = (s.acadHolidaysData && s.acadHolidaysData.items) || [];

    return `
      ${renderBanner(s.acadBanner, s.acadBannerType, 'window.SCFCAdminSections.clearAcadBanner()')}

      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Add Holiday, Vacation, Working Day or Academic Event</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Published holidays &amp; special working days sync directly into the student-facing calendar and class reminders.</p>
          </div>
        </div>

        <div class="adm-form-grid">
          <div class="adm-form-group">
            <label class="adm-form-label" for="admHolTitle">Title <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admHolTitle" placeholder="e.g. Independence Day / Winter Vacation" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admHolType">Entry Type <span class="adm-form-req">*</span></label>
            <select class="adm-select" id="admHolType">
              ${EVENT_TYPES.map(t => `<option value="${t.id}">${t.label}</option>`).join('')}
            </select>
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admHolStart">Start Date <span class="adm-form-req">*</span></label>
            <input type="date" class="adm-input" id="admHolStart" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admHolEnd">End Date (Multi-day supported)</label>
            <input type="date" class="adm-input" id="admHolEnd" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admHolCat">Category</label>
            <input class="adm-input" id="admHolCat" value="University Holiday" placeholder="e.g. Festival Holiday / Vacation" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admHolFollows">Follows Timetable Day (For Working Saturdays)</label>
            <select class="adm-select" id="admHolFollows">
              <option value="">Not applicable</option>
              ${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(d => `<option value="${d}">${d}</option>`).join('')}
            </select>
          </div>
          <div class="adm-form-group adm-form-group-full">
            <label class="adm-form-label" for="admHolDesc">Description (Optional)</label>
            <textarea class="adm-input adm-textarea" id="admHolDesc" rows="2" placeholder="Optional circular notes or instructions..."></textarea>
          </div>
        </div>

        <div class="adm-form-actions">
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminSections.submitCreateHoliday()">+ Save Calendar Entry</button>
        </div>
      </section>

      <section class="adm-card">
        <div class="adm-controls">
          <h3 style="margin:0; font-size:16px;">Configured Holidays &amp; Calendar Events (${items.length})</h3>
          <select class="adm-select" onchange="window.SCFCAdminSections.filterHolidays(this.value)">
            <option value="all" ${s.acadHolFilter === 'all' ? 'selected' : ''}>All Types</option>
            ${EVENT_TYPES.map(t => `<option value="${t.id}" ${s.acadHolFilter === t.id ? 'selected' : ''}>${t.label}</option>`).join('')}
          </select>
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Dates</th><th>Title</th><th>Type / Category</th><th>Visibility</th><th>Actions</th></tr></thead>
            <tbody>
              ${items.length ? items.map(it => `
                <tr>
                  <td style="white-space:nowrap;">${ctx.escHtml(it.startDate)}${it.endDate !== it.startDate ? ` → ${ctx.escHtml(it.endDate)}` : ''}</td>
                  <td><strong>${ctx.escHtml(it.title)}</strong>${it.followsDay ? `<br/><small style="color:var(--adm-muted);">Follows ${ctx.escHtml(it.followsDay)}</small>` : ''}</td>
                  <td>${ctx.escHtml(it.eventType)} · ${ctx.escHtml(it.category || '—')}</td>
                  <td>
                    <span class="adm-badge ${it.isCancelled ? 'error' : (it.isPublished ? 'healthy' : 'warn')}">
                      ${it.isCancelled ? 'Cancelled' : (it.isPublished ? 'Published' : 'Unpublished')}
                    </span>
                  </td>
                  <td>
                    <div class="adm-table-actions">
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.openEditHolidayModal('${ctx.escHtml(it.id)}')">Edit</button>
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.toggleHolidayPublish('${ctx.escHtml(it.id)}', ${it.isPublished ? 'false' : 'true'})">${it.isPublished ? 'Unpublish' : 'Publish'}</button>
                      <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminSections.deleteHoliday('${ctx.escHtml(it.id)}')">Delete</button>
                    </div>
                  </td>
                </tr>
              `).join('') : `<tr><td colspan="5" style="color:var(--adm-muted); text-align:center;">No holiday entries found.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${items.map(it => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <strong>${ctx.escHtml(it.title)}</strong>
                <span class="adm-badge ${it.isPublished ? 'healthy' : 'warn'}">${it.isPublished ? 'Published' : 'Draft'}</span>
              </div>
              <div style="font-size:12px; color:var(--adm-muted);">${ctx.escHtml(it.startDate)}${it.endDate !== it.startDate ? ` → ${ctx.escHtml(it.endDate)}` : ''} · ${ctx.escHtml(it.category)}</div>
              <div class="adm-table-actions">
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.openEditHolidayModal('${ctx.escHtml(it.id)}')">Edit</button>
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.toggleHolidayPublish('${ctx.escHtml(it.id)}', ${it.isPublished ? 'false' : 'true'})">${it.isPublished ? 'Unpublish' : 'Publish'}</button>
                <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminSections.deleteHoliday('${ctx.escHtml(it.id)}')">Delete</button>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  }

  function renderExamSchedule() {
    const s = ensureState();
    const exams = (s.acadExamsData && s.acadExamsData.exams) || [];
    const f = s.acadExamFilter;

    return `
      ${renderBanner(s.acadBanner, s.acadBannerType, 'window.SCFCAdminSections.clearAcadBanner()')}

      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Schedule Examination (Conflict-Checked)</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Supports CA-1, CA-2, SEE, Practical, Lab &amp; Re-Exam with room/time conflict detection and student exam planner sync.</p>
          </div>
        </div>
        <div class="adm-form-grid">
          <div class="adm-form-group">
            <label class="adm-form-label" for="admExType">Examination Type <span class="adm-form-req">*</span></label>
            <select class="adm-select" id="admExType">${EXAM_TYPES.map(t => `<option value="${t}">${t}</option>`).join('')}</select>
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admExSem">Semester <span class="adm-form-req">*</span></label>
            <select class="adm-select" id="admExSem">${VALID_SEMESTERS.map(k => `<option value="${k}" ${k === '3' ? 'selected' : ''}>${ctx.escHtml(formatSemLabel(k))}</option>`).join('')}</select>
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admExCode">Course Code <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admExCode" placeholder="e.g. CSE2001" style="text-transform:uppercase;" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admExName">Subject / Course Name <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admExName" placeholder="e.g. Data Structures and Algorithms" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admExDate">Exam Date <span class="adm-form-req">*</span></label>
            <input type="date" class="adm-input" id="admExDate" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admExRoom">Room / Examination Hall</label>
            <input class="adm-input" id="admExRoom" placeholder="e.g. AB-304 / Main Hall" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admExStart">Start Time <span class="adm-form-req">*</span></label>
            <input type="time" class="adm-input" id="admExStart" value="09:30" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admExEnd">End Time <span class="adm-form-req">*</span></label>
            <input type="time" class="adm-input" id="admExEnd" value="11:00" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admExSlot">Slot Identifier (Optional)</label>
            <input class="adm-input" id="admExSlot" placeholder="e.g. A1" style="text-transform:uppercase;" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admExStatus">Publication Status</label>
            <select class="adm-select" id="admExStatus">
              <option value="published">Published (Visible to Students)</option>
              <option value="draft">Draft</option>
            </select>
          </div>
          <div class="adm-form-group adm-form-group-full">
            <label class="adm-form-label" for="admExInst">Instructions (Optional)</label>
            <textarea class="adm-input adm-textarea" id="admExInst" rows="2" placeholder="Reporting time, permitted calculators, etc."></textarea>
          </div>
        </div>
        <div class="adm-form-actions">
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminSections.submitCreateExam()">+ Schedule Examination</button>
        </div>
      </section>

      <section class="adm-card">
        <div class="adm-controls">
          <h3 style="margin:0; font-size:16px;">Scheduled Examinations (${exams.length})</h3>
          <div class="adm-filter-bar">
            <select class="adm-select" onchange="window.SCFCAdminSections.filterExams({semester:this.value})">
              <option value="all" ${f.semester === 'all' ? 'selected' : ''}>All Semesters</option>
              ${VALID_SEMESTERS.map(k => `<option value="${k}" ${f.semester === k ? 'selected' : ''}>${ctx.escHtml(formatSemLabel(k))}</option>`).join('')}
            </select>
            <select class="adm-select" onchange="window.SCFCAdminSections.filterExams({examType:this.value})">
              <option value="all" ${f.examType === 'all' ? 'selected' : ''}>All Exam Types</option>
              ${EXAM_TYPES.map(t => `<option value="${t}" ${f.examType === t ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Date &amp; Time</th><th>Type</th><th>Semester</th><th>Course</th><th>Room</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${exams.length ? exams.map(ex => `
                <tr>
                  <td style="white-space:nowrap;"><strong>${ctx.escHtml(ex.date)}</strong><br/><small style="color:var(--adm-muted);">${ctx.escHtml(ex.startTime)}–${ctx.escHtml(ex.endTime)}</small></td>
                  <td><span class="adm-badge info">${ctx.escHtml(ex.examType)}</span></td>
                  <td>${ctx.escHtml(formatSemLabel(ex.semester))}</td>
                  <td><code>${ctx.escHtml(ex.courseCode)}</code> · ${ctx.escHtml(ex.courseName)}</td>
                  <td>${ctx.escHtml(ex.room || 'Not Assigned')}</td>
                  <td><span class="adm-badge ${ex.status === 'published' ? 'healthy' : (ex.status === 'cancelled' ? 'error' : 'warn')}">${ctx.escHtml(ex.status)}</span></td>
                  <td>
                    <div class="adm-table-actions">
                      ${ex.status !== 'cancelled' ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.cancelExam('${ctx.escHtml(ex.id)}')">Cancel</button>` : ''}
                      <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminSections.deleteExam('${ctx.escHtml(ex.id)}')">Delete</button>
                    </div>
                  </td>
                </tr>
              `).join('') : `<tr><td colspan="7" style="color:var(--adm-muted); text-align:center;">No examination entries found.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${exams.map(ex => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <strong><code>${ctx.escHtml(ex.courseCode)}</code> · ${ctx.escHtml(ex.courseName)}</strong>
                <span class="adm-badge info">${ctx.escHtml(ex.examType)}</span>
              </div>
              <div style="font-size:12px; color:var(--adm-muted);">${ctx.escHtml(ex.date)} · ${ctx.escHtml(ex.startTime)}–${ctx.escHtml(ex.endTime)} · Room: ${ctx.escHtml(ex.room || 'TBD')}</div>
              <div class="adm-table-actions">
                ${ex.status !== 'cancelled' ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.cancelExam('${ctx.escHtml(ex.id)}')">Cancel</button>` : ''}
                <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminSections.deleteExam('${ctx.escHtml(ex.id)}')">Delete</button>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  }

  function renderTimetableManagement() {
    const s = ensureState();
    const entries = (s.acadTtData && s.acadTtData.entries) || [];

    return `
      ${renderBanner(s.acadBanner, s.acadBannerType, 'window.SCFCAdminSections.clearAcadBanner()')}

      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Timetable &amp; Room Assignment</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Manage class slots, rooms, faculty, and non-destructive class cancellations across Regular 1–8 &amp; Summer S1–S4.</p>
          </div>
        </div>
        <div class="adm-form-grid">
          <div class="adm-form-group">
            <label class="adm-form-label" for="admTtSem">Semester <span class="adm-form-req">*</span></label>
            <select class="adm-select" id="admTtSem">${VALID_SEMESTERS.map(k => `<option value="${k}" ${k === '3' ? 'selected' : ''}>${ctx.escHtml(formatSemLabel(k))}</option>`).join('')}</select>
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admTtSlot">Slot <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admTtSlot" placeholder="e.g. A1, D1+TA1, F2+TB2, L1+L2" style="text-transform:uppercase;" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admTtCode">Course Code <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admTtCode" placeholder="e.g. CSE2001" style="text-transform:uppercase;" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admTtName">Subject Name <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admTtName" placeholder="e.g. Data Structures and Algorithms" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admTtRoom">Room / Lab</label>
            <input class="adm-input" id="admTtRoom" placeholder="e.g. 204 / Lab 2" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admTtFaculty">Faculty Name (Optional)</label>
            <input class="adm-input" id="admTtFaculty" placeholder="e.g. Dr. Rao" />
          </div>
        </div>
        <div class="adm-form-actions">
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminSections.submitCreateTimetable()">+ Add Timetable Entry</button>
        </div>
      </section>

      <section class="adm-card">
        <div class="adm-controls">
          <h3 style="margin:0; font-size:16px;">Class Schedules (${entries.length})</h3>
          <select class="adm-select" onchange="window.SCFCAdminSections.filterTimetable(this.value)">
            <option value="all" ${s.acadTtSem === 'all' ? 'selected' : ''}>All Semesters</option>
            ${VALID_SEMESTERS.map(k => `<option value="${k}" ${s.acadTtSem === k ? 'selected' : ''}>${ctx.escHtml(formatSemLabel(k))}</option>`).join('')}
          </select>
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Semester</th><th>Slot</th><th>Course</th><th>Room</th><th>Faculty</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${entries.length ? entries.map(en => `
                <tr>
                  <td>${ctx.escHtml(formatSemLabel(en.semester))}</td>
                  <td><code>${ctx.escHtml(en.slot)}</code></td>
                  <td><code>${ctx.escHtml(en.courseCode)}</code> · ${ctx.escHtml(en.courseName)}</td>
                  <td>${ctx.escHtml(en.room || 'Not Assigned')}</td>
                  <td>${ctx.escHtml(en.faculty || '—')}</td>
                  <td><span class="adm-badge ${en.status === 'active' ? 'healthy' : 'error'}">${en.status === 'active' ? 'Active' : 'Cancelled'}</span></td>
                  <td>
                    <div class="adm-table-actions">
                      ${en.status === 'active'
                        ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.toggleTtCancel('${ctx.escHtml(en.id)}', 'cancelled')">Cancel Class</button>`
                        : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.toggleTtCancel('${ctx.escHtml(en.id)}', 'active')">Restore</button>`}
                      <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminSections.deleteTimetable('${ctx.escHtml(en.id)}')">Delete</button>
                    </div>
                  </td>
                </tr>
              `).join('') : `<tr><td colspan="7" style="color:var(--adm-muted); text-align:center;">No timetable entries configured yet.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${entries.map(en => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <strong><code>${ctx.escHtml(en.courseCode)}</code> · ${ctx.escHtml(en.courseName)}</strong>
                <span class="adm-badge ${en.status === 'active' ? 'healthy' : 'error'}">${en.status === 'active' ? 'Active' : 'Cancelled'}</span>
              </div>
              <div style="font-size:12px; color:var(--adm-muted);">${ctx.escHtml(formatSemLabel(en.semester))} · Slot <code>${ctx.escHtml(en.slot)}</code> · Room ${ctx.escHtml(en.room || 'Not Assigned')}</div>
              <div class="adm-table-actions">
                ${en.status === 'active'
                  ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.toggleTtCancel('${ctx.escHtml(en.id)}', 'cancelled')">Cancel Class</button>`
                  : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.toggleTtCancel('${ctx.escHtml(en.id)}', 'active')">Restore</button>`}
                <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminSections.deleteTimetable('${ctx.escHtml(en.id)}')">Delete</button>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  }

  function renderSemesterManagement() {
    const s = ensureState();
    const sems = (s.acadSemData && s.acadSemData.semesters) || [];

    return `
      ${renderBanner(s.acadBanner, s.acadBannerType, 'window.SCFCAdminSections.clearAcadBanner()')}

      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Semester Management (Regular 1–8 &amp; Summer S1–S4)</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Manage semester names, academic dates, registration windows, and status without altering historical student grades.</p>
          </div>
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Key</th><th>Name</th><th>Type</th><th>Start → End</th><th>Registration Window</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              ${sems.map(sem => `
                <tr>
                  <td><code>${ctx.escHtml(sem.semesterKey)}</code></td>
                  <td><strong>${ctx.escHtml(sem.name)}</strong></td>
                  <td><span class="adm-badge ${sem.semesterType === 'summer' ? 'purple' : 'info'}">${ctx.escHtml(sem.semesterType)}</span></td>
                  <td>${ctx.escHtml(sem.startDate || '—')} → ${ctx.escHtml(sem.endDate || '—')}</td>
                  <td>${ctx.escHtml(sem.registrationStart || '—')} → ${ctx.escHtml(sem.registrationEnd || '—')}</td>
                  <td><span class="adm-badge ${sem.academicStatus === 'active' ? 'healthy' : 'neutral'}">${ctx.escHtml(sem.academicStatus)}</span></td>
                  <td><button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.openEditSemesterModal('${ctx.escHtml(sem.semesterKey)}')">Configure</button></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${sems.map(sem => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <strong><code>${ctx.escHtml(sem.semesterKey)}</code> · ${ctx.escHtml(sem.name)}</strong>
                <span class="adm-badge ${sem.academicStatus === 'active' ? 'healthy' : 'neutral'}">${ctx.escHtml(sem.academicStatus)}</span>
              </div>
              <div style="font-size:12px; color:var(--adm-muted);">Dates: ${ctx.escHtml(sem.startDate || '—')} → ${ctx.escHtml(sem.endDate || '—')}</div>
              <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminSections.openEditSemesterModal('${ctx.escHtml(sem.semesterKey)}')">Configure</button>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  }

  /* =========================================================
     SECURITY & ADMINISTRATION VIEWS
  ========================================================= */
  function renderSecurityView() {
    const s = ensureState();
    const d = s.secData;
    const sum = (d && d.summary) || { adminLogCount: 0, securityEvents24h: 0, failedLogins24h: 0, activeRateBlocksCount: 0, rateLimitStorageHealthy: true };
    const tab = s.secTab || 'admin-activity';
    const sq = s.secQuery;
    const items = (d && d.items) || [];

    const tabs = [
      { id: 'admin-activity', label: 'Admin Activity Logs', path: '/admin/security/admin-activity' },
      { id: 'security-events', label: 'Security Events', path: '/admin/security/security-events' },
      { id: 'login-attempts', label: 'Login Attempts', path: '/admin/security/login-attempts' },
      { id: 'rate-limits', label: 'Rate Limit Monitoring', path: '/admin/security/rate-limits' },
      { id: 'audit-history', label: 'Administrative Audit History', path: '/admin/security/audit-history' }
    ];

    let bodyHtml = '';
    if (tab === 'rate-limits') {
      const scopes = (d && d.scopes) || [];
      const blocks = (d && d.activeBlocks) || [];
      const viols = (d && d.recentViolations) || [];
      bodyHtml = `
        <div class="adm-notice" style="margin-bottom:14px;">
          Security storage status: <strong>${sum.rateLimitStorageHealthy ? 'MongoDB RateLimitBucket Healthy (Synchronized)' : 'Storage Unavailable (Fail-Closed Active)'}</strong> · Active locks: <strong>${sum.activeRateBlocksCount}</strong>
        </div>
        <div class="adm-grid-main-side">
          <div class="adm-card" style="margin:0; background:var(--adm-surface-2);">
            <div class="adm-card-head"><h3 class="adm-card-title">Rate-Limit Scopes &amp; Active Blocks</h3></div>
            <div class="adm-table-wrap">
              <table class="adm-table adm-table-compact">
                <thead><tr><th>Scope</th><th style="width:90px;">Buckets</th><th style="width:90px;">Hits</th><th style="width:90px;">Blocked</th></tr></thead>
                <tbody>
                  ${scopes.length ? scopes.map(sc => `
                    <tr>
                      <td><code>${ctx.escHtml(sc.scope)}</code></td>
                      <td>${sc.buckets}</td>
                      <td>${sc.totalHits}</td>
                      <td><span class="adm-badge ${sc.activeBlocks > 0 ? 'error' : 'healthy'}">${sc.activeBlocks}</span></td>
                    </tr>
                  `).join('') : `<tr><td colspan="4" style="color:var(--adm-muted);">No active rate-limit buckets recorded right now.</td></tr>`}
                </tbody>
              </table>
            </div>
          </div>

          <div class="adm-card" style="margin:0; background:var(--adm-surface-2);">
            <div class="adm-card-head"><h3 class="adm-card-title">Recent Rate-Limit &amp; Cooldown Events</h3></div>
            ${viols.length ? `
              <div class="adm-activity-list">
                ${viols.slice(0, 12).map(v => `
                  <div class="adm-activity-row">
                    <span><code>${ctx.escHtml(v.eventType)}</code> · ${ctx.escHtml(v.message)}</span>
                    <span style="font-size:11px; color:var(--adm-muted); white-space:nowrap;">${ctx.escHtml(ctx.fmtRelative(v.createdAt))}</span>
                  </div>
                `).join('')}
              </div>
            ` : `<p style="color:var(--adm-muted); margin:0;">No recent rate-limit violations recorded.</p>`}
            ${blocks.length ? `<div style="margin-top:10px; font-size:12px; color:var(--adm-muted);">Active cooldown entries: ${blocks.length}</div>` : ''}
          </div>
        </div>
      `;
    } else if (tab === 'login-attempts') {
      bodyHtml = `
        <div class="adm-notice" style="margin-bottom:14px;">Privacy guarantee: Passwords, hashes, reset tokens, and raw IP addresses are never logged or exposed.</div>
        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Time</th><th>USN</th><th>Event</th><th>Outcome</th><th>Device</th><th>IP Hash</th><th>Summary</th></tr></thead>
            <tbody>
              ${items.length ? items.map(it => `
                <tr>
                  <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(it.createdAt))}</td>
                  <td><code>${ctx.escHtml(it.usn)}</code></td>
                  <td><code>${ctx.escHtml(it.eventType)}</code></td>
                  <td><span class="adm-badge ${it.status === 'success' ? 'healthy' : (it.status === 'failed' ? 'error' : 'warn')}">${ctx.escHtml(it.status)}</span></td>
                  <td>${ctx.escHtml((it.device && `${it.device.browser} / ${it.device.os}`) || 'Unknown')}</td>
                  <td><code>${ctx.escHtml(it.ipHash || '—')}</code></td>
                  <td>${ctx.escHtml(it.summary)}</td>
                </tr>
              `).join('') : `<tr><td colspan="7" style="color:var(--adm-muted); text-align:center;">No login events matched.</td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="adm-mobile-cards">
          ${items.map(it => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <code>${ctx.escHtml(it.usn)}</code>
                <span class="adm-badge ${it.status === 'success' ? 'healthy' : 'error'}">${ctx.escHtml(it.status)}</span>
              </div>
              <div style="font-size:12px;">${ctx.escHtml(it.summary)}</div>
              <div style="font-size:11px; color:var(--adm-muted);">${ctx.escHtml(ctx.fmtDate(it.createdAt))}</div>
            </div>
          `).join('')}
        </div>
      `;
    } else if (tab === 'security-events') {
      bodyHtml = `
        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Time</th><th>Category</th><th>Severity</th><th>Event</th><th>Endpoint</th><th>Message</th></tr></thead>
            <tbody>
              ${items.length ? items.map(ev => `
                <tr>
                  <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(ev.createdAt))}</td>
                  <td>${ctx.escHtml(ev.category)}</td>
                  <td><span class="adm-badge ${ev.severity === 'error' || ev.severity === 'critical' ? 'error' : 'warn'}">${ctx.escHtml(ev.severity)}</span></td>
                  <td><code>${ctx.escHtml(ev.eventType)}</code></td>
                  <td><code>${ctx.escHtml(ev.endpoint || '—')}</code></td>
                  <td>${ctx.escHtml(ev.message)}</td>
                </tr>
              `).join('') : `<tr><td colspan="6" style="color:var(--adm-muted); text-align:center;">No security events recorded.</td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="adm-mobile-cards">
          ${items.map(ev => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <code>${ctx.escHtml(ev.eventType)}</code>
                <span class="adm-badge ${ev.severity === 'error' ? 'error' : 'warn'}">${ctx.escHtml(ev.severity)}</span>
              </div>
              <div style="font-size:12px;">${ctx.escHtml(ev.message)}</div>
              <div style="font-size:11px; color:var(--adm-muted);">${ctx.escHtml(ctx.fmtDate(ev.createdAt))}</div>
            </div>
          `).join('')}
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="adm-notice" style="margin-bottom:14px;">Administrative audit logs are append-only and protected from modification via the Admin UI.</div>
        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Time</th><th>Action</th><th>Target USN</th><th>Resource</th><th>Outcome</th><th>Details</th></tr></thead>
            <tbody>
              ${items.length ? items.map(au => `
                <tr>
                  <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(au.createdAt))}</td>
                  <td><code>${ctx.escHtml(au.action)}</code></td>
                  <td><code>${ctx.escHtml(au.targetUsn || '—')}</code></td>
                  <td><code>${ctx.escHtml(au.targetResource || '—')}</code></td>
                  <td><span class="adm-badge ${au.status === 'success' ? 'healthy' : 'error'}">${ctx.escHtml(au.status)}</span></td>
                  <td style="font-size:12px; color:var(--adm-muted); word-break:break-word;">${ctx.escHtml(JSON.stringify(au.details || {}).slice(0, 120))}</td>
                </tr>
              `).join('') : `<tr><td colspan="6" style="color:var(--adm-muted); text-align:center;">No administrative audit entries found.</td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="adm-mobile-cards">
          ${items.map(au => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <code>${ctx.escHtml(au.action)}</code>
                <span class="adm-badge ${au.status === 'success' ? 'healthy' : 'error'}">${ctx.escHtml(au.status)}</span>
              </div>
              <div style="font-size:12px;">Target: <code>${ctx.escHtml(au.targetUsn || au.targetResource || '—')}</code></div>
              <div style="font-size:11px; color:var(--adm-muted);">${ctx.escHtml(ctx.fmtDate(au.createdAt))}</div>
            </div>
          `).join('')}
        </div>
      `;
    }

    return `
      <div class="adm-kpi-row-4">
        <div class="adm-stat-card"><div class="adm-stat-icon purple">📜</div><div class="adm-stat-meta"><div class="adm-stat-label">Audit Log Entries</div><div class="adm-stat-value">${sum.adminLogCount}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon amber">🛡</div><div class="adm-stat-meta"><div class="adm-stat-label">Security Events (24h)</div><div class="adm-stat-value">${sum.securityEvents24h}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon red">🔐</div><div class="adm-stat-meta"><div class="adm-stat-label">Failed Logins (24h)</div><div class="adm-stat-value">${sum.failedLogins24h}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon ${sum.rateLimitStorageHealthy ? 'green' : 'red'}">⚡</div><div class="adm-stat-meta"><div class="adm-stat-label">Active Rate Blocks</div><div class="adm-stat-value">${sum.activeRateBlocksCount}</div></div></div>
      </div>

      <section class="adm-card">
        <div class="adm-controls">
          <div class="adm-tabs adm-tabs-scroll">
            ${tabs.map(t => `<button type="button" class="adm-tab-btn ${tab === t.id ? 'active' : ''}" onclick="window.SCFCAdminApp.navigate('${t.path}')">${ctx.escHtml(t.label)}</button>`).join('')}
          </div>
          ${tab !== 'rate-limits' ? `
            <div class="adm-search-bar">
              <input class="adm-input adm-search-input" id="admSecSearch" placeholder="Search action, USN, endpoint..."
                value="${ctx.escHtml(sq.q)}" onkeydown="if(event.key==='Enter') window.SCFCAdminSections.searchSec(this.value)" />
              <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminSections.searchSec(document.getElementById('admSecSearch').value)">Search</button>
            </div>
          ` : ''}
        </div>

        ${bodyHtml}
      </section>
    `;
  }

  /* =========================================================
     CONTROLLER API
  ========================================================= */
  const api = {
    init(context) {
      ctx = context;
      ensureState();
    },
    loadRoute,
    renderView(route, tab) {
      if (route === 'academic') {
        if (tab === 'calendar') return renderAcademicCalendar();
        if (tab === 'holidays') return renderHolidayManagement();
        if (tab === 'exams') return renderExamSchedule();
        if (tab === 'timetable') return renderTimetableManagement();
        if (tab === 'semesters') return renderSemesterManagement();
        return renderAcademicDashboard();
      }
      if (route === 'security') return renderSecurityView();
      return '';
    },
    clearAcadBanner() { ctx.state.acadBanner = ''; ctx.render(); },
    setCalOption(key, val) {
      ctx.state[key] = val;
      loadRoute('academic', 'calendar');
    },
    filterHolidays(val) {
      ctx.state.acadHolFilter = val;
      loadRoute('academic', 'holidays');
    },
    async submitCreateHoliday() {
      const payload = {
        title: document.getElementById('admHolTitle')?.value || '',
        eventType: document.getElementById('admHolType')?.value || 'holiday',
        startDate: document.getElementById('admHolStart')?.value || '',
        endDate: document.getElementById('admHolEnd')?.value || document.getElementById('admHolStart')?.value || '',
        category: document.getElementById('admHolCat')?.value || 'University Holiday',
        followsDay: document.getElementById('admHolFollows')?.value || '',
        description: document.getElementById('admHolDesc')?.value || '',
        isPublished: true
      };
      const { ok, data } = await ctx.adminFetch('/api/admin/academic/holidays', { method: 'POST', body: JSON.stringify(payload) });
      ctx.state.acadBanner = (data && data.message) || (ok ? 'Saved.' : 'Failed.');
      ctx.state.acadBannerType = ok ? 'success' : 'error';
      await loadRoute('academic', 'holidays');
    },
    openEditHolidayModal(id) {
      const list = (ctx.state.acadHolidaysData && ctx.state.acadHolidaysData.items) || [];
      const it = list.find(x => x.id === id);
      if (!it) return;
      openModal(`
        <div class="adm-modal-header"><h3>Edit Calendar Entry</h3><button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">✕</button></div>
        <div class="adm-modal-body">
          <div class="adm-form-grid">
            <div class="adm-form-group"><label class="adm-form-label">Title *</label><input class="adm-input" id="admEditHolTitle" value="${ctx.escHtml(it.title)}" /></div>
            <div class="adm-form-group"><label class="adm-form-label">Category</label><input class="adm-input" id="admEditHolCat" value="${ctx.escHtml(it.category || '')}" /></div>
            <div class="adm-form-group"><label class="adm-form-label">Start Date</label><input type="date" class="adm-input" id="admEditHolStart" value="${ctx.escHtml(it.startDate)}" /></div>
            <div class="adm-form-group"><label class="adm-form-label">End Date</label><input type="date" class="adm-input" id="admEditHolEnd" value="${ctx.escHtml(it.endDate)}" /></div>
          </div>
          <div id="admEditHolErr" class="adm-banner"></div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminSections.saveHolidayEdit('${ctx.escHtml(it.id)}')">Save</button>
        </div>
      `, 580);
    },
    async saveHolidayEdit(id) {
      const payload = {
        title: document.getElementById('admEditHolTitle')?.value || '',
        category: document.getElementById('admEditHolCat')?.value || '',
        startDate: document.getElementById('admEditHolStart')?.value || '',
        endDate: document.getElementById('admEditHolEnd')?.value || ''
      };
      const { ok, data } = await ctx.adminFetch(`/api/admin/academic/holidays/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) });
      if (!ok || !data.success) {
        const eb = document.getElementById('admEditHolErr');
        if (eb) { eb.textContent = (data && data.message) || 'Update failed.'; eb.className = 'adm-banner show error'; }
        return;
      }
      closeModal();
      ctx.state.acadBanner = data.message;
      ctx.state.acadBannerType = 'success';
      await loadRoute('academic', 'holidays');
    },
    async toggleHolidayPublish(id, isPublished) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/academic/holidays/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ isPublished }) });
      ctx.state.acadBanner = (data && data.message) || (ok ? 'Updated.' : 'Failed.');
      ctx.state.acadBannerType = ok ? 'success' : 'error';
      await loadRoute('academic', 'holidays');
    },
    async deleteHoliday(id) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/academic/holidays/${encodeURIComponent(id)}`, { method: 'DELETE' });
      ctx.state.acadBanner = (data && data.message) || (ok ? 'Deleted.' : 'Failed.');
      ctx.state.acadBannerType = ok ? 'success' : 'error';
      await loadRoute('academic', 'holidays');
    },
    filterExams(patch) { Object.assign(ctx.state.acadExamFilter, patch); loadRoute('academic', 'exams'); },
    async submitCreateExam() {
      const payload = {
        examType: document.getElementById('admExType')?.value || 'CA-1',
        semester: document.getElementById('admExSem')?.value || '3',
        courseCode: document.getElementById('admExCode')?.value || '',
        courseName: document.getElementById('admExName')?.value || '',
        date: document.getElementById('admExDate')?.value || '',
        startTime: document.getElementById('admExStart')?.value || '',
        endTime: document.getElementById('admExEnd')?.value || '',
        room: document.getElementById('admExRoom')?.value || '',
        slot: document.getElementById('admExSlot')?.value || '',
        status: document.getElementById('admExStatus')?.value || 'published',
        instructions: document.getElementById('admExInst')?.value || ''
      };
      const { ok, data } = await ctx.adminFetch('/api/admin/academic/exams', { method: 'POST', body: JSON.stringify(payload) });
      ctx.state.acadBanner = (data && data.message) || (ok ? 'Scheduled.' : 'Failed.');
      ctx.state.acadBannerType = ok ? 'success' : 'error';
      await loadRoute('academic', 'exams');
    },
    async cancelExam(id) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/academic/exams/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) });
      ctx.state.acadBanner = (data && data.message) || (ok ? 'Cancelled.' : 'Failed.');
      ctx.state.acadBannerType = ok ? 'success' : 'error';
      await loadRoute('academic', 'exams');
    },
    async deleteExam(id) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/academic/exams/${encodeURIComponent(id)}`, { method: 'DELETE' });
      ctx.state.acadBanner = (data && data.message) || (ok ? 'Deleted.' : 'Failed.');
      ctx.state.acadBannerType = ok ? 'success' : 'error';
      await loadRoute('academic', 'exams');
    },
    filterTimetable(sem) { ctx.state.acadTtSem = sem; loadRoute('academic', 'timetable'); },
    async submitCreateTimetable() {
      const payload = {
        semester: document.getElementById('admTtSem')?.value || '3',
        slot: document.getElementById('admTtSlot')?.value || '',
        courseCode: document.getElementById('admTtCode')?.value || '',
        courseName: document.getElementById('admTtName')?.value || '',
        room: document.getElementById('admTtRoom')?.value || '',
        faculty: document.getElementById('admTtFaculty')?.value || ''
      };
      const { ok, data } = await ctx.adminFetch('/api/admin/academic/timetable', { method: 'POST', body: JSON.stringify(payload) });
      ctx.state.acadBanner = (data && data.message) || (ok ? 'Added.' : 'Failed.');
      ctx.state.acadBannerType = ok ? 'success' : 'error';
      await loadRoute('academic', 'timetable');
    },
    async toggleTtCancel(id, status) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/academic/timetable/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ status }) });
      ctx.state.acadBanner = (data && data.message) || (ok ? 'Updated.' : 'Failed.');
      ctx.state.acadBannerType = ok ? 'success' : 'error';
      await loadRoute('academic', 'timetable');
    },
    async deleteTimetable(id) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/academic/timetable/${encodeURIComponent(id)}`, { method: 'DELETE' });
      ctx.state.acadBanner = (data && data.message) || (ok ? 'Deleted.' : 'Failed.');
      ctx.state.acadBannerType = ok ? 'success' : 'error';
      await loadRoute('academic', 'timetable');
    },
    openEditSemesterModal(key) {
      const sems = (ctx.state.acadSemData && ctx.state.acadSemData.semesters) || [];
      const sem = sems.find(x => x.semesterKey === key);
      if (!sem) return;
      openModal(`
        <div class="adm-modal-header"><h3>Configure ${ctx.escHtml(sem.name)}</h3><button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">✕</button></div>
        <div class="adm-modal-body">
          <div class="adm-form-grid">
            <div class="adm-form-group"><label class="adm-form-label">Semester Name</label><input class="adm-input" id="admEditSemName" value="${ctx.escHtml(sem.name)}" /></div>
            <div class="adm-form-group"><label class="adm-form-label">Academic Status</label>
              <select class="adm-select" id="admEditSemStatus">
                ${['upcoming', 'active', 'completed', 'archived'].map(st => `<option value="${st}" ${sem.academicStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
              </select>
            </div>
            <div class="adm-form-group"><label class="adm-form-label">Start Date</label><input type="date" class="adm-input" id="admEditSemStart" value="${ctx.escHtml(sem.startDate || '')}" /></div>
            <div class="adm-form-group"><label class="adm-form-label">End Date</label><input type="date" class="adm-input" id="admEditSemEnd" value="${ctx.escHtml(sem.endDate || '')}" /></div>
            <div class="adm-form-group"><label class="adm-form-label">Registration Start</label><input type="date" class="adm-input" id="admEditSemRegS" value="${ctx.escHtml(sem.registrationStart || '')}" /></div>
            <div class="adm-form-group"><label class="adm-form-label">Registration End</label><input type="date" class="adm-input" id="admEditSemRegE" value="${ctx.escHtml(sem.registrationEnd || '')}" /></div>
          </div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminSections.saveSemesterEdit('${ctx.escHtml(sem.semesterKey)}')">Save Changes</button>
        </div>
      `, 620);
    },
    async saveSemesterEdit(key) {
      const payload = {
        name: document.getElementById('admEditSemName')?.value || '',
        academicStatus: document.getElementById('admEditSemStatus')?.value || 'upcoming',
        startDate: document.getElementById('admEditSemStart')?.value || '',
        endDate: document.getElementById('admEditSemEnd')?.value || '',
        registrationStart: document.getElementById('admEditSemRegS')?.value || '',
        registrationEnd: document.getElementById('admEditSemRegE')?.value || ''
      };
      const { ok, data } = await ctx.adminFetch(`/api/admin/academic/semesters/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify(payload) });
      closeModal();
      ctx.state.acadBanner = (data && data.message) || (ok ? 'Updated.' : 'Failed.');
      ctx.state.acadBannerType = ok ? 'success' : 'error';
      await loadRoute('academic', 'semesters');
    },
    searchSec(q) {
      ctx.state.secQuery.q = String(q || '').trim();
      ctx.state.secQuery.page = 1;
      loadRoute('security', ctx.state.secTab || 'admin-activity');
    }
  };

  global.SCFCAdminSections = api;
})(window);
