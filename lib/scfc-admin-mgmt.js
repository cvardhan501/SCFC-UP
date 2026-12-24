/* =========================================================
   SCFC StudentOS — Admin Panel Extensions (Responsive & Standardized):
   1. Student Management (All Students, Details, Suspension, Activity, Deletion)
   2. Course Management (Dashboard, Catalogue, Add, Open Electives,
      Categories, Semester Assignment, Archived Courses)
   ========================================================= */
(function (global) {
  'use strict';

  const VALID_SEMESTERS = ['1', '2', '3', '4', '5', '6', '7', '8', 'S1', 'S2', 'S3', 'S4'];
  const COURSE_TYPES = ['Core', 'Theory', 'Lab', 'Theory + Lab', 'Elective', 'Open Elective', 'Ability Enhancement', 'Project', 'Internship', 'Mandatory Non-Credit'];

  let ctx = null;
  let escBound = false;

  function ensureMgmtState() {
    if (!ctx) return null;
    const s = ctx.state;
    if (!s.smQuery) {
      s.smQuery = {
        q: '',
        semester: 'all',
        department: 'all',
        accountStatus: 'all',
        regFrom: '',
        regTo: '',
        sortBy: 'createdAt',
        sortDir: 'desc',
        page: 1,
        limit: 20
      };
    }
    if (s.smData === undefined) s.smData = null;
    if (s.smSelectedUsn === undefined) s.smSelectedUsn = '';
    if (s.smDetailData === undefined) s.smDetailData = null;
    if (!s.smProfileTab) s.smProfileTab = 'overview'; // overview | academic | activity | security | actions
    if (!s.smDeletedQuery) s.smDeletedQuery = { q: '', recoveryState: 'all', page: 1 };
    if (s.smDeletedData === undefined) s.smDeletedData = null;
    if (!s.smSuspensionQuery) s.smSuspensionQuery = { q: '', filter: 'suspended' };
    if (s.smSuspensionData === undefined) s.smSuspensionData = null;
    if (!s.smActivityFilter) s.smActivityFilter = { q: '', usn: '', category: 'all', status: 'all', from: '', to: '', page: 1 };
    if (s.smActivityData === undefined) s.smActivityData = null;
    if (s.smBanner === undefined) s.smBanner = '';
    if (s.smBannerType === undefined) s.smBannerType = 'info';

    if (s.cmDashboardData === undefined) s.cmDashboardData = null;
    if (!s.cmQuery) s.cmQuery = { q: '', semester: 'all', category: 'all', status: 'active', page: 1, limit: 20 };
    if (s.cmCatalogueData === undefined) s.cmCatalogueData = null;
    if (s.cmArchivedData === undefined) s.cmArchivedData = null;
    if (!s.cmOeQuery) s.cmOeQuery = { q: '', status: 'all' };
    if (s.cmOeData === undefined) s.cmOeData = null;
    if (s.cmCategoriesData === undefined) s.cmCategoriesData = null;
    if (!s.cmSemesterSelected) s.cmSemesterSelected = '1';
    if (s.cmSemesterData === undefined) s.cmSemesterData = null;
    if (s.cmSemesterSearch === undefined) s.cmSemesterSearch = '';
    if (s.cmBanner === undefined) s.cmBanner = '';
    if (s.cmBannerType === undefined) s.cmBannerType = 'info';
    if (!s.cmAddDraft) {
      s.cmAddDraft = {
        courseName: '',
        courseCode: '',
        credits: '3',
        category: 'Program Core',
        courseType: 'Core',
        description: '',
        semesters: [],
        status: 'active'
      };
    }
    return s;
  }

  function accountBadge(status) {
    const st = String(status || 'active').toLowerCase();
    if (st === 'deleted') return '<span class="adm-badge error">Deleted (Recovery)</span>';
    if (st === 'suspended') return '<span class="adm-badge error">Suspended</span>';
    if (st === 'archived') return '<span class="adm-badge warn">Archived</span>';
    return '<span class="adm-badge healthy">Active</span>';
  }

  function formatRemainingRecovery(ms, isExpired) {
    if (isExpired || !ms || ms <= 0) return 'Expired (Purge Eligible)';
    const totalHours = Math.floor(ms / 3600000);
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    if (days > 0) return `${days}d ${hours}h remaining`;
    const mins = Math.max(1, Math.floor((ms % 3600000) / 60000));
    return hours > 0 ? `${hours}h ${mins}m remaining` : `${mins}m remaining`;
  }

  function courseStatusBadge(status) {
    return status === 'archived'
      ? '<span class="adm-badge warn">Archived</span>'
      : '<span class="adm-badge healthy">Active</span>';
  }

  function formatSemLabel(s) {
    const str = String(s || '').trim().toUpperCase();
    return str.startsWith('S') ? `Summer ${str}` : `Sem ${str}`;
  }

  function formatSemFullLabel(s) {
    const str = String(s || '').trim().toUpperCase();
    if (/^S([1-4])$/.test(str)) return `Summer Semester ${str.slice(1)}`;
    return `Semester ${str}`;
  }

  function renderFeedbackBanner(msg, type, clearFn) {
    if (!msg) return '';
    const cls = type === 'error' ? 'error' : (type === 'success' ? 'success' : '');
    return `
      <div class="adm-banner show ${cls}" style="display:flex; justify-content:space-between; align-items:center; gap:10px;">
        <span style="min-width:0; word-break:break-word;">${ctx.escHtml(msg)}</span>
        <button type="button" class="adm-pill-btn" style="padding:4px 10px; font-size:11px; flex-shrink:0;" onclick="${clearFn}">✕</button>
      </div>
    `;
  }

  function renderPaginationBar(page, totalPages, total, fnName) {
    if (totalPages <= 1 && total <= 10) return '';
    const pages = [];
    const startP = Math.max(1, page - 2);
    const endP = Math.min(totalPages, page + 2);
    for (let p = startP; p <= endP; p++) pages.push(p);

    return `
      <div class="adm-pagination">
        <span>Showing page ${page} of ${totalPages} (${total} total)</span>
        <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
          <button type="button" class="adm-pill-btn" ${page <= 1 ? 'disabled' : ''} onclick="${fnName}(${page - 1})">← Prev</button>
          ${startP > 1 ? `<button type="button" class="adm-pill-btn" onclick="${fnName}(1)">1</button>${startP > 2 ? '<span style="color:var(--adm-muted);">…</span>' : ''}` : ''}
          ${pages.map(p => `<button type="button" class="adm-pill-btn ${p === page ? 'active' : ''}" onclick="${fnName}(${p})">${p}</button>`).join('')}
          ${endP < totalPages ? `${endP < totalPages - 1 ? '<span style="color:var(--adm-muted);">…</span>' : ''}<button type="button" class="adm-pill-btn" onclick="${fnName}(${totalPages})">${totalPages}</button>` : ''}
          <button type="button" class="adm-pill-btn" ${page >= totalPages ? 'disabled' : ''} onclick="${fnName}(${page + 1})">Next →</button>
        </div>
      </div>
    `;
  }

  /* =========================================================
     DATA LOADERS
  ========================================================= */
  async function loadRoute(route, tab) {
    const s = ensureMgmtState();
    if (!s) return;

    if (route === 'student-mgmt' || route === 'students' || route === 'student-profile') {
      if (tab === 'details' || route === 'student-profile') {
        const targetUsn = s.smSelectedUsn || s.selectedUsn;
        if (targetUsn) {
          s.smSelectedUsn = targetUsn;
          const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/students/${encodeURIComponent(targetUsn)}`);
          if (ok && data.success) s.smDetailData = data;
          else {
            s.smDetailData = null;
            s.errorBanner = (data && data.message) || `Failed to load profile for ${targetUsn}.`;
          }
        } else {
          const { ok, data } = await ctx.adminFetch('/api/admin/student-management/students?limit=8&page=1');
          if (ok && data.success) s.smData = data;
        }
      } else if (tab === 'deleted') {
        const dq = s.smDeletedQuery;
        const qs = new URLSearchParams({
          q: dq.q,
          recoveryState: dq.recoveryState,
          page: String(dq.page),
          limit: '20'
        });
        const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/deleted?${qs.toString()}`);
        if (ok && data.success) s.smDeletedData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load deleted students.';
      } else if (tab === 'suspension') {
        const sq = s.smSuspensionQuery;
        const qs = new URLSearchParams({
          q: sq.q,
          accountStatus: sq.filter === 'all' ? 'all' : 'suspended',
          page: '1',
          limit: '30'
        });
        const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/students?${qs.toString()}`);
        if (ok && data.success) s.smSuspensionData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load suspension list.';
      } else if (tab === 'activity') {
        const af = s.smActivityFilter;
        const qs = new URLSearchParams({
          q: af.q,
          usn: af.usn,
          category: af.category,
          status: af.status,
          from: af.from || '',
          to: af.to || '',
          page: String(af.page),
          limit: '25'
        });
        const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/activity?${qs.toString()}`);
        if (ok && data.success) s.smActivityData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load student activity.';
      } else {
        const q = s.smQuery;
        const qs = new URLSearchParams({
          q: q.q,
          semester: q.semester,
          department: q.department || 'all',
          accountStatus: q.accountStatus,
          regFrom: q.regFrom || '',
          regTo: q.regTo || '',
          sortBy: q.sortBy || 'createdAt',
          sortDir: q.sortDir || 'desc',
          page: String(q.page),
          limit: String(q.limit)
        });
        const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/students?${qs.toString()}`);
        if (ok && data.success) s.smData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load students.';
      }
      ctx.render();
      return;
    }

    if (route === 'course-mgmt') {
      if (tab === 'dashboard') {
        const { ok, data } = await ctx.adminFetch('/api/admin/course-management/dashboard');
        if (ok && data.success) s.cmDashboardData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load course dashboard.';
      } else if (tab === 'catalogue') {
        const cq = s.cmQuery;
        const qs = new URLSearchParams({
          q: cq.q,
          semester: cq.semester,
          category: cq.category,
          status: cq.status,
          page: String(cq.page),
          limit: String(cq.limit)
        });
        const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/courses?${qs.toString()}`);
        if (ok && data.success) s.cmCatalogueData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load course catalogue.';
      } else if (tab === 'add') {
        const { ok, data } = await ctx.adminFetch('/api/admin/course-management/categories');
        if (ok && data.success) s.cmCategoriesData = data;
      } else if (tab === 'open-electives') {
        const oq = s.cmOeQuery;
        const qs = new URLSearchParams({ q: oq.q, status: oq.status });
        const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/open-electives?${qs.toString()}`);
        if (ok && data.success) s.cmOeData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load Open Electives.';
      } else if (tab === 'categories') {
        const [catsRes, coursesRes] = await Promise.all([
          ctx.adminFetch('/api/admin/course-management/categories'),
          ctx.adminFetch('/api/admin/course-management/courses?limit=100&status=active')
        ]);
        if (catsRes.ok && catsRes.data.success) s.cmCategoriesData = catsRes.data;
        if (coursesRes.ok && coursesRes.data.success) s.cmCatalogueData = coursesRes.data;
      } else if (tab === 'semester-assignment') {
        const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/semester-assignments?semester=${encodeURIComponent(s.cmSemesterSelected)}`);
        if (ok && data.success) s.cmSemesterData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load semester assignments.';
      } else if (tab === 'archived') {
        const { ok, data } = await ctx.adminFetch('/api/admin/course-management/courses?status=archived&limit=100');
        if (ok && data.success) s.cmArchivedData = data;
        else s.errorBanner = (data && data.message) || 'Failed to load archived courses.';
      }
      ctx.render();
    }
  }

  /* =========================================================
     UNIFIED STUDENTS VIEWS (DIRECTORY, 5-TAB PROFILE, ACTIVITY, 7-DAY RECOVERY)
  ========================================================= */
  function renderStudentAllView() {
    const s = ensureMgmtState();
    const d = s.smData;
    const q = s.smQuery;
    const counts = (d && d.counts) || { total: 0, active: 0, suspended: 0, archived: 0, deletedAwaitingRecovery: 0 };
    const students = (d && d.students) || [];
    const depts = (d && d.departments) || [];

    return `
      ${renderFeedbackBanner(s.smBanner, s.smBannerType, 'window.SCFCAdminMgmt.clearSmBanner()')}

      <div class="adm-kpi-row-4">
        <div class="adm-stat-card"><div class="adm-stat-icon blue">👥</div><div class="adm-stat-meta"><div class="adm-stat-label">Registered Students</div><div class="adm-stat-value">${counts.total}</div><div class="adm-stat-sub">Complete non-deleted directory</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon green">✓</div><div class="adm-stat-meta"><div class="adm-stat-label">Active Accounts</div><div class="adm-stat-value">${counts.active}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon red">⛔</div><div class="adm-stat-meta"><div class="adm-stat-label">Suspended Accounts</div><div class="adm-stat-value">${counts.suspended}</div></div></div>
        <div class="adm-stat-card" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/students/deleted')"><div class="adm-stat-icon amber">🕒</div><div class="adm-stat-meta"><div class="adm-stat-label">Deleted (7-Day Recovery)</div><div class="adm-stat-value">${counts.deletedAwaitingRecovery || 0}</div><div class="adm-stat-sub">Click to view recovery queue →</div></div></div>
      </div>

      <section class="adm-card">
        <div class="adm-controls">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">All Students Directory</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Complete paginated student database — search across name, USN, email, department, and semester</p>
          </div>
          <div class="adm-search-bar">
            <input class="adm-input adm-search-input" id="admSmSearchInput" placeholder="Search name, USN, email, dept, semester..."
              value="${ctx.escHtml(q.q)}" onkeydown="if(event.key==='Enter') window.SCFCAdminMgmt.applySmSearch(this.value)" />
            <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.applySmSearch(document.getElementById('admSmSearchInput').value)">Search</button>
          </div>
        </div>

        <div class="adm-filter-bar" style="margin-bottom:14px;">
          <select class="adm-select" onchange="window.SCFCAdminMgmt.setSmFilter('semester', this.value)" aria-label="Filter by semester">
            <option value="all" ${q.semester === 'all' ? 'selected' : ''}>All Semesters</option>
            ${VALID_SEMESTERS.map(sem => `<option value="${sem}" ${q.semester === sem ? 'selected' : ''}>${ctx.escHtml(formatSemLabel(sem))}</option>`).join('')}
          </select>
          <select class="adm-select" onchange="window.SCFCAdminMgmt.setSmFilter('department', this.value)" aria-label="Filter by department">
            <option value="all" ${(q.department || 'all') === 'all' ? 'selected' : ''}>All Departments</option>
            ${depts.map(dp => `<option value="${ctx.escHtml(dp)}" ${q.department === dp ? 'selected' : ''}>${ctx.escHtml(dp)}</option>`).join('')}
          </select>
          <select class="adm-select" onchange="window.SCFCAdminMgmt.setSmFilter('accountStatus', this.value)" aria-label="Filter by account status">
            <option value="all" ${q.accountStatus === 'all' ? 'selected' : ''}>All Account Statuses</option>
            <option value="active" ${q.accountStatus === 'active' ? 'selected' : ''}>Active</option>
            <option value="suspended" ${q.accountStatus === 'suspended' ? 'selected' : ''}>Suspended</option>
            <option value="archived" ${q.accountStatus === 'archived' ? 'selected' : ''}>Archived</option>
          </select>
          <select class="adm-select" onchange="window.SCFCAdminMgmt.setSmSort(this.value)" aria-label="Sort students">
            <option value="createdAt:desc" ${(q.sortBy === 'createdAt' && q.sortDir === 'desc') ? 'selected' : ''}>Newest Registered</option>
            <option value="createdAt:asc" ${(q.sortBy === 'createdAt' && q.sortDir === 'asc') ? 'selected' : ''}>Oldest Registered</option>
            <option value="name:asc" ${(q.sortBy === 'name' && q.sortDir === 'asc') ? 'selected' : ''}>Name (A–Z)</option>
            <option value="name:desc" ${(q.sortBy === 'name' && q.sortDir === 'desc') ? 'selected' : ''}>Name (Z–A)</option>
            <option value="semester:asc" ${(q.sortBy === 'semester' && q.sortDir === 'asc') ? 'selected' : ''}>Semester (Low–High)</option>
            <option value="semester:desc" ${(q.sortBy === 'semester' && q.sortDir === 'desc') ? 'selected' : ''}>Semester (High–Low)</option>
          </select>
          <select class="adm-select" onchange="window.SCFCAdminMgmt.setSmFilter('limit', Number(this.value))" aria-label="Page size">
            ${[10, 20, 50, 100].map(sz => `<option value="${sz}" ${Number(q.limit) === sz ? 'selected' : ''}>${sz} / page</option>`).join('')}
          </select>
          <input type="date" class="adm-input" style="max-width:160px;" title="Registered From" value="${ctx.escHtml(q.regFrom || '')}" onchange="window.SCFCAdminMgmt.setSmFilter('regFrom', this.value)" />
          <input type="date" class="adm-input" style="max-width:160px;" title="Registered To" value="${ctx.escHtml(q.regTo || '')}" onchange="window.SCFCAdminMgmt.setSmFilter('regTo', this.value)" />
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.resetSmFilters()">Reset</button>
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead>
              <tr>
                <th>Student Name</th>
                <th>USN</th>
                <th>Email</th>
                <th>Department</th>
                <th>Semester</th>
                <th>Registered</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${students.length ? students.map(st => `
                <tr>
                  <td><strong>${ctx.escHtml(st.name || '—')}</strong></td>
                  <td><code>${ctx.escHtml(st.usn)}</code></td>
                  <td style="word-break:break-word;">${ctx.escHtml(st.email || '—')}</td>
                  <td>${ctx.escHtml(st.department || '—')}</td>
                  <td>${ctx.escHtml(formatSemLabel(st.semester))}</td>
                  <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(st.registrationDate))}</td>
                  <td>${accountBadge(st.accountStatus)}</td>
                  <td>
                    <div class="adm-table-actions">
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openStudentDetails('${ctx.escHtml(st.usn)}')">Open Profile</button>
                      ${st.accountStatus === 'suspended'
                        ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.reactivateStudentPrompt('${ctx.escHtml(st.usn)}')">Reactivate</button>`
                        : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openSuspendModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}')">Suspend</button>`}
                      <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.openDeleteModal('${ctx.escHtml(st.usn)}')">Delete</button>
                    </div>
                  </td>
                </tr>
              `).join('') : `<tr><td colspan="8" style="color:var(--adm-muted); text-align:center; padding:22px;">No students matched your search/filter criteria.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${students.length ? students.map(st => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                <div style="min-width:0;">
                  <strong>${ctx.escHtml(st.name || '—')}</strong>
                  <div style="font-size:12px; color:var(--adm-muted);"><code>${ctx.escHtml(st.usn)}</code> · ${ctx.escHtml(formatSemLabel(st.semester))}${st.department ? ` · ${ctx.escHtml(st.department)}` : ''}</div>
                </div>
                ${accountBadge(st.accountStatus)}
              </div>
              <div style="font-size:12px; color:var(--adm-muted); word-break:break-all;">${ctx.escHtml(st.email || 'No email')}</div>
              <div style="font-size:11.5px; color:var(--adm-muted);">Registered: ${ctx.escHtml(ctx.fmtDate(st.registrationDate))}</div>
              <div class="adm-table-actions" style="margin-top:2px;">
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openStudentDetails('${ctx.escHtml(st.usn)}')">Open Profile</button>
                ${st.accountStatus === 'suspended'
                  ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.reactivateStudentPrompt('${ctx.escHtml(st.usn)}')">Reactivate</button>`
                  : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openSuspendModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}')">Suspend</button>`}
                <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.openDeleteModal('${ctx.escHtml(st.usn)}')">Delete</button>
              </div>
            </div>
          `).join('') : `<div style="color:var(--adm-muted); padding:16px;">No students matched your filter.</div>`}
        </div>

        ${d ? renderPaginationBar(d.page, d.totalPages, d.total, 'window.SCFCAdminMgmt.setSmPage') : ''}
      </section>
    `;
  }

  function renderStudentDetailsView() {
    const s = ensureMgmtState();
    const detail = s.smDetailData;
    const recentList = (s.smData && s.smData.students) || [];

    if (!s.smSelectedUsn || !detail || !detail.student) {
      return `
        ${renderFeedbackBanner(s.smBanner, s.smBannerType, 'window.SCFCAdminMgmt.clearSmBanner()')}
        <section class="adm-card">
          <div class="adm-card-head">
            <div>
              <h2 style="margin:0; font-size:18px; font-family:'Outfit',sans-serif;">Student Profile Lookup</h2>
              <p style="margin:3px 0 0; font-size:12px; color:var(--adm-muted);">Enter a student USN or select a student from the directory.</p>
            </div>
          </div>
          <div class="adm-search-bar" style="max-width:540px; margin-bottom:18px;">
            <input class="adm-input adm-search-input" id="admDetailUsnInput" placeholder="Enter exact USN (e.g. 1BM23CS001)..."
              onkeydown="if(event.key==='Enter') window.SCFCAdminMgmt.openStudentDetails(this.value)" />
            <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.openStudentDetails(document.getElementById('admDetailUsnInput').value)">Load Profile</button>
          </div>
          ${recentList.length ? `
            <h4 style="margin:0 0 10px;">Recent Students</h4>
            <div class="adm-grid-3-sm">
              ${recentList.map(st => `
                <button type="button" class="adm-quick-btn" style="justify-content:space-between;" onclick="window.SCFCAdminMgmt.openStudentDetails('${ctx.escHtml(st.usn)}')">
                  <span style="min-width:0;"><strong>${ctx.escHtml(st.name || st.usn)}</strong><br/><small style="color:var(--adm-muted);">${ctx.escHtml(st.usn)} · ${ctx.escHtml(formatSemLabel(st.semester))}</small></span>
                  ${accountBadge(st.accountStatus)}
                </button>
              `).join('')}
            </div>
          ` : ''}
        </section>
      `;
    }

    const st = detail.student;
    const ac = detail.academic || { totalSubjects: 0, totalCredits: 0, earnedCredits: 0, openElectiveSubjects: 0, nptelCoursesCount: 0, nptelCourses: [], semesterBreakdown: [], courses: [] };
    const susHistory = Array.isArray(st.suspensionHistory) ? st.suspensionHistory : [];
    const recentAct = Array.isArray(detail.recentActivity) ? detail.recentActivity : [];
    const loginEvents = Array.isArray(detail.loginEvents) ? detail.loginEvents : [];
    const secEvents = Array.isArray(detail.securityEvents) ? detail.securityEvents : [];
    const knownDevices = Array.isArray(st.knownDevices) ? st.knownDevices : [];
    const activeTab = s.smProfileTab || 'overview';

    const profileTabs = [
      { id: 'overview', label: 'Overview' },
      { id: 'academic', label: 'Academic' },
      { id: 'activity', label: 'Activity' },
      { id: 'security', label: 'Account & Security' },
      { id: 'actions', label: 'Actions' }
    ];

    let tabBody = '';
    if (activeTab === 'academic') {
      tabBody = `
        <div class="adm-kpi-row-4" style="margin-bottom:14px;">
          <div class="adm-stat-card"><div class="adm-stat-icon blue">📚</div><div class="adm-stat-meta"><div class="adm-stat-label">Tracked Subjects</div><div class="adm-stat-value">${ac.totalSubjects}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon purple">🎓</div><div class="adm-stat-meta"><div class="adm-stat-label">Registered / Earned Credits</div><div class="adm-stat-value">${ac.totalCredits} / ${ac.earnedCredits || 0}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon green">🌐</div><div class="adm-stat-meta"><div class="adm-stat-label">Open Electives</div><div class="adm-stat-value">${ac.openElectiveSubjects}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon amber">🏅</div><div class="adm-stat-meta"><div class="adm-stat-label">NPTEL Courses</div><div class="adm-stat-value">${ac.nptelCoursesCount}</div></div></div>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:12px;">
          ${(ac.semesterBreakdown || []).map(sb => `<span class="adm-badge info">${ctx.escHtml(formatSemLabel(sb.semester))}: ${sb.subjectCount} subj (${sb.credits} Cr)</span>`).join('')}
        </div>
        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Semester</th><th>Code</th><th>Course Name</th><th>Credits</th><th>Basket</th><th>Grade</th></tr></thead>
            <tbody>
              ${(ac.courses || []).length ? ac.courses.map(c => `
                <tr>
                  <td>${ctx.escHtml(formatSemLabel(c.semester))}</td>
                  <td><code>${ctx.escHtml(c.code)}</code></td>
                  <td style="word-break:break-word;">${ctx.escHtml(c.name)} ${c.isManual ? '<span class="adm-badge info">Manual</span>' : ''}</td>
                  <td>${c.credits}</td>
                  <td>${ctx.escHtml(c.basket)}</td>
                  <td><strong>${ctx.escHtml(c.grade)}</strong></td>
                </tr>
              `).join('') : `<tr><td colspan="6" style="color:var(--adm-muted);">No semester courses recorded yet.</td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="adm-mobile-cards">
          ${(ac.courses || []).length ? ac.courses.map(c => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <div><strong>${ctx.escHtml(c.name)}</strong><div style="font-size:12px; color:var(--adm-muted);"><code>${ctx.escHtml(c.code)}</code> · ${ctx.escHtml(formatSemLabel(c.semester))} · ${c.credits} Cr</div></div>
                <span class="adm-badge info">${ctx.escHtml(c.grade)}</span>
              </div>
              <div style="font-size:11.5px; color:var(--adm-muted);">Basket: ${ctx.escHtml(c.basket)}</div>
            </div>
          `).join('') : `<div style="color:var(--adm-muted);">No semester courses recorded yet.</div>`}
        </div>
        ${(st.legacyHistory && st.legacyHistory.length) ? `
          <h4 style="margin:18px 0 8px;">Academic History Log</h4>
          <div class="adm-activity-list">
            ${st.legacyHistory.slice(0, 12).map(h => `<div class="adm-activity-row"><span>${ctx.escHtml(h.text || '—')}</span><span style="font-size:11px; color:var(--adm-muted); white-space:nowrap;">${ctx.escHtml(h.timestamp || '')}</span></div>`).join('')}
          </div>
        ` : ''}
      `;
    } else if (activeTab === 'activity') {
      tabBody = `
        <div class="adm-kpi-row-4" style="margin-bottom:14px;">
          <div class="adm-stat-card"><div class="adm-stat-icon blue">🔑</div><div class="adm-stat-meta"><div class="adm-stat-label">Total Logins</div><div class="adm-stat-value">${st.loginCount}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon green">🕒</div><div class="adm-stat-meta"><div class="adm-stat-label">Last Login</div><div class="adm-stat-value" style="font-size:13px;">${ctx.escHtml(ctx.fmtDate(st.lastLoginAt))}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon purple">🚪</div><div class="adm-stat-meta"><div class="adm-stat-label">Last Logout</div><div class="adm-stat-value" style="font-size:13px;">${ctx.escHtml(ctx.fmtDate(st.lastLogoutAt))}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon amber">⚡</div><div class="adm-stat-meta"><div class="adm-stat-label">Last Active</div><div class="adm-stat-value" style="font-size:13px;">${ctx.escHtml(ctx.fmtRelative(st.lastActivityAt))}</div></div></div>
        </div>
        <h4 style="margin:0 0 10px;">Recent Login &amp; Usage Activity</h4>
        ${(recentAct.length || loginEvents.length) ? `
          <div class="adm-table-wrap adm-desktop-only">
            <table class="adm-table">
              <thead><tr><th>Time</th><th>Category</th><th>Event</th><th>Outcome</th><th>Summary</th></tr></thead>
              <tbody>
                ${recentAct.map(a => `
                  <tr>
                    <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(a.createdAt))}</td>
                    <td>${ctx.escHtml(a.category)}</td>
                    <td><code>${ctx.escHtml(a.eventType)}</code></td>
                    <td><span class="adm-badge ${a.status === 'failed' ? 'error' : (a.status === 'warning' ? 'warn' : 'healthy')}">${ctx.escHtml(a.status)}</span></td>
                    <td>${ctx.escHtml(a.summary)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <div class="adm-mobile-cards">
            ${recentAct.map(a => `
              <div class="adm-mobile-card">
                <div style="display:flex; justify-content:space-between; gap:8px;"><code>${ctx.escHtml(a.eventType)}</code><span class="adm-badge info">${ctx.escHtml(a.status)}</span></div>
                <div style="font-size:12px;">${ctx.escHtml(a.summary)}</div>
                <div style="font-size:11px; color:var(--adm-muted);">${ctx.escHtml(ctx.fmtDate(a.createdAt))}</div>
              </div>
            `).join('')}
          </div>
        ` : `<p style="color:var(--adm-muted); margin:0;">No activity recorded yet.</p>`}
      `;
    } else if (activeTab === 'security') {
      tabBody = `
        <div class="adm-notice" style="margin-bottom:14px;">Security guarantee: Passwords, cryptographic hashes, session signatures, and verification/reset tokens are never exposed.</div>
        <div class="adm-kv-grid" style="margin-bottom:16px;">
          <div class="adm-kv-row"><span>Account Status</span><span>${accountBadge(st.accountStatus)}</span></div>
          <div class="adm-kv-row"><span>Email Verified</span><span><span class="adm-badge ${st.emailVerified ? 'healthy' : 'warn'}">${st.emailVerified ? 'Verified ✓' : 'Unverified'}</span></span></div>
          <div class="adm-kv-row"><span>Failed Login Attempts</span><span>${Number(st.failedLoginCount || 0)}</span></div>
          <div class="adm-kv-row"><span>Password Reset Requests</span><span>${Number(st.passwordResetRequestCount || 0)}</span></div>
          <div class="adm-kv-row"><span>Known Device Profiles</span><span>${knownDevices.length}</span></div>
          <div class="adm-kv-row"><span>Soft Deletion Status</span><span>${st.isDeleted ? `Deleted until ${ctx.escHtml(ctx.fmtDate(st.restoreUntil))}` : 'Active Record'}</span></div>
        </div>
        <h4 style="margin:0 0 8px;">Suspension History</h4>
        ${susHistory.length ? `
          <div class="adm-table-wrap">
            <table class="adm-table adm-table-compact">
              <thead><tr><th style="width:110px;">Action</th><th>Reason</th><th style="width:85px;">Actor</th><th style="width:150px;">Time</th></tr></thead>
              <tbody>
                ${susHistory.map(h => `
                  <tr>
                    <td><span class="adm-badge ${h.action === 'suspended' ? 'error' : 'healthy'}">${ctx.escHtml(h.action)}</span></td>
                    <td>${ctx.escHtml(h.reason || '—')}</td>
                    <td>${ctx.escHtml(h.actor || 'admin')}</td>
                    <td>${ctx.escHtml(ctx.fmtDate(h.at))}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : `<p style="color:var(--adm-muted); margin:0 0 16px;">No suspension history recorded.</p>`}
        ${secEvents.length ? `
          <h4 style="margin:16px 0 8px;">Security &amp; Credential Events</h4>
          <div class="adm-activity-list">
            ${secEvents.slice(0, 10).map(se => `<div class="adm-activity-row"><span><code>${ctx.escHtml(se.eventType)}</code> · ${ctx.escHtml(se.summary)}</span><span style="font-size:11px; color:var(--adm-muted); white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(se.createdAt))}</span></div>`).join('')}
          </div>
        ` : ''}
      `;
    } else if (activeTab === 'actions') {
      tabBody = `
        <div class="adm-grid-main-side">
          <section class="adm-card" style="margin:0; background:var(--adm-surface-2);">
            <h3 style="margin:0 0 6px; font-size:16px;">Account Access Control</h3>
            <p style="margin:0 0 14px; font-size:12.5px; color:var(--adm-muted);">
              ${st.isDeleted
                ? 'This account is currently in the 7-day soft-deletion recovery queue.'
                : (st.accountStatus === 'suspended'
                  ? 'Account is currently suspended on the server. Reactivating restores login and student API access.'
                  : 'Suspend the account immediately to block student login, API sync, course changes, and password resets.')}
            </p>
            <div class="adm-table-actions">
              ${st.isDeleted
                ? (!st.isExpiredForRecovery
                  ? `<button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.openRestoreModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}', '${ctx.escHtml(st.preDeletionStatus || 'active')}')">♻ Restore Student Account</button>`
                  : `<button type="button" class="adm-btn-danger-solid" onclick="window.SCFCAdminMgmt.openPurgeModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}')">🗑 Permanently Purge Expired</button>`)
                : (st.accountStatus === 'suspended'
                  ? `<button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.reactivateStudentPrompt('${ctx.escHtml(st.usn)}')">✓ Reactivate Account</button>`
                  : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openSuspendModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}')">⛔ Suspend Account</button>`)}
            </div>
          </section>

          <section class="adm-card" style="margin:0; background:var(--adm-surface-2);">
            <h3 style="margin:0 0 6px; font-size:16px; color:#f87171;">Soft Deletion &amp; Recovery</h3>
            <p style="margin:0 0 14px; font-size:12.5px; color:var(--adm-muted);">
              ${st.isDeleted
                ? `Deleted on ${ctx.escHtml(ctx.fmtDate(st.deletedAt))}. Recovery expires: ${ctx.escHtml(ctx.fmtDate(st.restoreUntil))}.`
                : 'Moves the account to Deleted Students for 7 days while preserving all grades, credits, Open Electives, NPTEL, and activity history.'}
            </p>
            ${!st.isDeleted
              ? `<button type="button" class="adm-btn-danger-solid" onclick="window.SCFCAdminMgmt.openDeleteModal('${ctx.escHtml(st.usn)}')">🗑 Delete Account (7-Day Recovery)</button>`
              : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/students/deleted')">View Deleted Students →</button>`}
          </section>
        </div>
      `;
    } else {
      tabBody = `
        <div class="adm-kv-grid">
          <div class="adm-kv-row"><span>Full Name</span><span>${ctx.escHtml(st.name || '—')}</span></div>
          <div class="adm-kv-row"><span>USN</span><span><code>${ctx.escHtml(st.usn)}</code></span></div>
          <div class="adm-kv-row"><span>Primary Email</span><span>${ctx.escHtml(st.email || 'Not configured')}</span></div>
          <div class="adm-kv-row"><span>Recovery Email</span><span>${ctx.escHtml(st.recoveryEmail || '—')}</span></div>
          <div class="adm-kv-row"><span>Department</span><span>${ctx.escHtml(st.department || 'Not specified')}</span></div>
          <div class="adm-kv-row"><span>Active Semester</span><span>${ctx.escHtml(formatSemLabel(st.semester))}</span></div>
          <div class="adm-kv-row"><span>Account Status</span><span>${accountBadge(st.accountStatus)}</span></div>
          <div class="adm-kv-row"><span>Registration Date</span><span>${ctx.escHtml(ctx.fmtDate(st.registrationDate))}</span></div>
          <div class="adm-kv-row"><span>First Login</span><span>${ctx.escHtml(ctx.fmtDate(st.firstLoginAt))}</span></div>
          <div class="adm-kv-row"><span>Last Login / Active</span><span>${ctx.escHtml(ctx.fmtDate(st.lastLoginAt))} · ${ctx.escHtml(ctx.fmtRelative(st.lastActivityAt))}</span></div>
        </div>
      `;
    }

    return `
      ${renderFeedbackBanner(s.smBanner, s.smBannerType, 'window.SCFCAdminMgmt.clearSmBanner()')}

      <section class="adm-card">
        <div class="adm-controls" style="margin-bottom:16px;">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/students/all')">← Back to All Students</button>
          <div class="adm-table-actions">
            <a class="adm-pill-btn" style="text-decoration:none;" href="/api/admin/students/${encodeURIComponent(st.usn)}/export" target="_blank" rel="noopener">⬇ Export JSON</a>
          </div>
        </div>

        <div class="adm-profile-header">
          <div style="display:flex; align-items:center; gap:14px; min-width:0;">
            <span class="adm-avatar" style="width:52px; height:52px; font-size:20px; flex-shrink:0;">${ctx.escHtml((st.name || 'S')[0].toUpperCase())}</span>
            <div style="min-width:0;">
              <h2 style="margin:0; font-family:'Outfit',sans-serif; font-size:22px; word-break:break-word;">${ctx.escHtml(st.name || st.usn)}</h2>
              <div style="font-size:13px; color:var(--adm-muted); margin-top:3px; display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <code>${ctx.escHtml(st.usn)}</code> · ${accountBadge(st.accountStatus)} · <span>${ctx.escHtml(formatSemLabel(st.semester))}</span>
              </div>
            </div>
          </div>
          <div class="adm-profile-meta">
            <div><strong>Registered:</strong> ${ctx.escHtml(ctx.fmtDate(st.registrationDate))}</div>
            <div style="margin-top:4px;"><strong>Last Login:</strong> ${ctx.escHtml(ctx.fmtDate(st.lastLoginAt))}</div>
          </div>
        </div>

        ${st.isDeleted ? `
          <div class="adm-banner show error" style="margin-bottom:14px;">
            <strong>In 7-Day Recovery Queue:</strong> Deleted on ${ctx.escHtml(ctx.fmtDate(st.deletedAt))} (${ctx.escHtml(st.deletionReason || 'No reason')}) ·
            ${ctx.escHtml(formatRemainingRecovery(st.remainingMs, st.isExpiredForRecovery))}
          </div>
        ` : (st.accountStatus === 'suspended' ? `
          <div class="adm-banner show error" style="margin-bottom:14px;">
            <strong>Account Suspended:</strong> ${ctx.escHtml(st.suspensionReason || 'Suspended by administrator')}
            ${st.suspendedAt ? ` (since ${ctx.escHtml(ctx.fmtDate(st.suspendedAt))})` : ''}
          </div>
        ` : '')}

        <div class="adm-tabs adm-tabs-scroll" style="margin-bottom:16px;">
          ${profileTabs.map(t => `
            <button type="button" class="adm-tab-btn ${activeTab === t.id ? 'active' : ''}"
              onclick="window.SCFCAdminMgmt.setProfileTab('${t.id}')">${ctx.escHtml(t.label)}</button>
          `).join('')}
        </div>

        ${tabBody}
      </section>
    `;
  }

  function renderDeletedStudentsView() {
    const s = ensureMgmtState();
    const dq = s.smDeletedQuery;
    const d = s.smDeletedData;
    const list = (d && d.deletedStudents) || [];
    const counts = (d && d.counts) || { total: 0, recoverable: 0, expired: 0 };

    return `
      ${renderFeedbackBanner(s.smBanner, s.smBannerType, 'window.SCFCAdminMgmt.clearSmBanner()')}

      <div class="adm-kpi-row-3">
        <div class="adm-stat-card"><div class="adm-stat-icon amber">🕒</div><div class="adm-stat-meta"><div class="adm-stat-label">Deleted Records Total</div><div class="adm-stat-value">${counts.total}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon green">♻</div><div class="adm-stat-meta"><div class="adm-stat-label">Recoverable (&lt; 7 Days)</div><div class="adm-stat-value">${counts.recoverable}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon red">⏳</div><div class="adm-stat-meta"><div class="adm-stat-label">Expired (Purge Eligible)</div><div class="adm-stat-value">${counts.expired}</div></div></div>
      </div>

      <section class="adm-card">
        <div class="adm-controls">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Deleted Students — 7-Day Account Recovery</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Deleted accounts stay blocked from login/APIs while preserving all academic records for 7 days.</p>
          </div>
          <div class="adm-search-bar">
            <input class="adm-input adm-search-input" id="admDelSearch" placeholder="Search deleted USN, name, email..."
              value="${ctx.escHtml(dq.q)}" onkeydown="if(event.key==='Enter') window.SCFCAdminMgmt.filterDeleted({q:this.value, page:1})" />
            <select class="adm-select" onchange="window.SCFCAdminMgmt.filterDeleted({recoveryState:this.value, page:1})">
              <option value="all" ${dq.recoveryState === 'all' ? 'selected' : ''}>All Deleted</option>
              <option value="recoverable" ${dq.recoveryState === 'recoverable' ? 'selected' : ''}>Within 7-Day Window</option>
              <option value="expired" ${dq.recoveryState === 'expired' ? 'selected' : ''}>Expired Recovery</option>
            </select>
            ${counts.expired > 0 ? `<button type="button" class="adm-btn-danger-solid" onclick="window.SCFCAdminMgmt.cleanupExpiredPrompt()">Purge Expired (${counts.expired})</button>` : ''}
          </div>
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Student</th><th>USN</th><th>Deleted On</th><th>Recovery Deadline</th><th>Remaining</th><th>Reason</th><th>Actions</th></tr></thead>
            <tbody>
              ${list.length ? list.map(st => `
                <tr>
                  <td><strong>${ctx.escHtml(st.name || '—')}</strong><br/><small style="color:var(--adm-muted);">${ctx.escHtml(st.email || '—')}</small></td>
                  <td><code>${ctx.escHtml(st.usn)}</code></td>
                  <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(st.deletedAt))}</td>
                  <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(st.restoreUntil))}</td>
                  <td><span class="adm-badge ${st.isExpiredForRecovery ? 'error' : 'warn'}">${ctx.escHtml(formatRemainingRecovery(st.remainingMs, st.isExpiredForRecovery))}</span></td>
                  <td style="word-break:break-word;">${ctx.escHtml(st.deletionReason || '—')}</td>
                  <td>
                    <div class="adm-table-actions">
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openStudentDetails('${ctx.escHtml(st.usn)}')">Inspect</button>
                      ${!st.isExpiredForRecovery
                        ? `<button type="button" class="adm-btn-violet" style="padding:6px 12px; font-size:12px;" onclick="window.SCFCAdminMgmt.openRestoreModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}', '${ctx.escHtml(st.preDeletionStatus || 'active')}')">Restore</button>`
                        : `<button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.openPurgeModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}')">Purge Expired</button>`}
                    </div>
                  </td>
                </tr>
              `).join('') : `<tr><td colspan="7" style="color:var(--adm-muted); text-align:center; padding:22px;">No deleted student accounts in recovery queue.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${list.length ? list.map(st => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <div><strong>${ctx.escHtml(st.name || '—')}</strong><div style="font-size:12px; color:var(--adm-muted);"><code>${ctx.escHtml(st.usn)}</code></div></div>
                <span class="adm-badge ${st.isExpiredForRecovery ? 'error' : 'warn'}">${ctx.escHtml(formatRemainingRecovery(st.remainingMs, st.isExpiredForRecovery))}</span>
              </div>
              <div style="font-size:12px; color:var(--adm-muted);">Reason: ${ctx.escHtml(st.deletionReason || '—')}</div>
              <div style="font-size:11.5px; color:var(--adm-muted);">Expires: ${ctx.escHtml(ctx.fmtDate(st.restoreUntil))}</div>
              <div class="adm-table-actions">
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openStudentDetails('${ctx.escHtml(st.usn)}')">Inspect</button>
                ${!st.isExpiredForRecovery
                  ? `<button type="button" class="adm-btn-violet" style="padding:6px 12px; font-size:12px;" onclick="window.SCFCAdminMgmt.openRestoreModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}', '${ctx.escHtml(st.preDeletionStatus || 'active')}')">Restore</button>`
                  : `<button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.openPurgeModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}')">Purge Expired</button>`}
              </div>
            </div>
          `).join('') : `<div style="color:var(--adm-muted); padding:16px;">No deleted student accounts in recovery queue.</div>`}
        </div>

        ${d ? renderPaginationBar(d.page, d.totalPages, d.total, 'window.SCFCAdminMgmt.setDeletedPage') : ''}
      </section>
    `;
  }

  function renderStudentSuspensionView() {
    const s = ensureMgmtState();
    const sq = s.smSuspensionQuery;
    const list = (s.smSuspensionData && s.smSuspensionData.students) || [];
    const counts = (s.smSuspensionData && s.smSuspensionData.counts) || { active: 0, suspended: 0 };

    return `
      ${renderFeedbackBanner(s.smBanner, s.smBannerType, 'window.SCFCAdminMgmt.clearSmBanner()')}

      <div class="adm-grid-main-side">
        <section class="adm-card">
          <div class="adm-card-head">
            <div>
              <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Suspend Student Account</h2>
              <p style="margin:3px 0 0; font-size:12px; color:var(--adm-muted);">Suspended students are blocked on the server from logging in, syncing data, requesting password resets, and accessing courses.</p>
            </div>
          </div>

          <div class="adm-form-grid">
            <div class="adm-form-group">
              <label class="adm-form-label" for="admSuspendFormUsn">Student USN <span class="adm-form-req">*</span></label>
              <input class="adm-input" id="admSuspendFormUsn" placeholder="e.g. 1BM23CS001" style="text-transform:uppercase;" />
            </div>

            <div class="adm-form-group">
              <span class="adm-form-label">Enforcement Scope (Server-Side)</span>
              <div class="adm-info-box" aria-label="Server-side enforcement scope">
                <span>🛡</span>
                <span>Blocks Student Login, API Sync, Course Selection &amp; Password Resets</span>
              </div>
            </div>

            <div class="adm-form-group adm-form-group-full">
              <label class="adm-form-label" for="admSuspendFormReason">Suspension Reason <span class="adm-form-req">*</span></label>
              <textarea class="adm-input adm-textarea" id="admSuspendFormReason" rows="3"
                placeholder="Explain the administrative or disciplinary reason for suspension..."></textarea>
            </div>
          </div>

          <div class="adm-form-actions">
            <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.submitDirectSuspend()">⛔ Suspend Account</button>
          </div>
        </section>

        <section class="adm-card">
          <div class="adm-card-head"><h3 class="adm-card-title">Status Summary</h3></div>
          <div class="adm-kpi-row-2">
            <div class="adm-stat-card"><div class="adm-stat-icon red">⛔</div><div class="adm-stat-meta"><div class="adm-stat-label">Currently Suspended</div><div class="adm-stat-value">${counts.suspended}</div></div></div>
            <div class="adm-stat-card"><div class="adm-stat-icon green">✓</div><div class="adm-stat-meta"><div class="adm-stat-label">Active Accounts</div><div class="adm-stat-value">${counts.active}</div></div></div>
          </div>
        </section>
      </div>

      <section class="adm-card">
        <div class="adm-controls">
          <div>
            <h3 style="margin:0; font-size:16px;">Suspension Directory &amp; Reactivation</h3>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Manage suspended students or inspect any student's suspension history</p>
          </div>
          <div class="adm-search-bar">
            <input class="adm-input adm-search-input" id="admSusSearch" placeholder="Search USN or name..."
              value="${ctx.escHtml(sq.q)}" onkeydown="if(event.key==='Enter') window.SCFCAdminMgmt.searchSuspension(this.value)" />
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.setSusFilter('${sq.filter === 'suspended' ? 'all' : 'suspended'}')">
              ${sq.filter === 'suspended' ? 'Show All Students' : 'Show Suspended Only'}
            </button>
          </div>
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Student</th><th>USN</th><th>Status</th><th>Suspension Reason</th><th>Suspended At</th><th>Actions</th></tr></thead>
            <tbody>
              ${list.length ? list.map(st => `
                <tr>
                  <td><strong>${ctx.escHtml(st.name || '—')}</strong></td>
                  <td><code>${ctx.escHtml(st.usn)}</code></td>
                  <td>${accountBadge(st.accountStatus)}</td>
                  <td style="word-break:break-word;">${ctx.escHtml(st.suspensionReason || '—')}</td>
                  <td style="white-space:nowrap;">${st.suspendedAt ? ctx.escHtml(ctx.fmtDate(st.suspendedAt)) : '—'}</td>
                  <td>
                    <div class="adm-table-actions">
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openStudentDetails('${ctx.escHtml(st.usn)}')">History &amp; Details</button>
                      ${st.accountStatus === 'suspended'
                        ? `<button type="button" class="adm-btn-violet" style="padding:6px 12px; font-size:12px;" onclick="window.SCFCAdminMgmt.reactivateStudentPrompt('${ctx.escHtml(st.usn)}')">Reactivate</button>`
                        : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openSuspendModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}')">Suspend</button>`}
                    </div>
                  </td>
                </tr>
              `).join('') : `<tr><td colspan="6" style="color:var(--adm-muted); text-align:center; padding:20px;">No students in this view.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${list.length ? list.map(st => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start;">
                <div><strong>${ctx.escHtml(st.name || '—')}</strong><div style="font-size:12px; color:var(--adm-muted);"><code>${ctx.escHtml(st.usn)}</code></div></div>
                ${accountBadge(st.accountStatus)}
              </div>
              ${st.suspensionReason ? `<div style="font-size:12.5px;">Reason: ${ctx.escHtml(st.suspensionReason)}</div>` : ''}
              ${st.suspendedAt ? `<div style="font-size:11.5px; color:var(--adm-muted);">Suspended: ${ctx.escHtml(ctx.fmtDate(st.suspendedAt))}</div>` : ''}
              <div class="adm-table-actions">
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openStudentDetails('${ctx.escHtml(st.usn)}')">History &amp; Details</button>
                ${st.accountStatus === 'suspended'
                  ? `<button type="button" class="adm-btn-violet" style="padding:6px 12px; font-size:12px;" onclick="window.SCFCAdminMgmt.reactivateStudentPrompt('${ctx.escHtml(st.usn)}')">Reactivate</button>`
                  : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openSuspendModal('${ctx.escHtml(st.usn)}', '${ctx.escHtml(st.name)}')">Suspend</button>`}
              </div>
            </div>
          `).join('') : `<div style="color:var(--adm-muted); padding:16px;">No students in this view.</div>`}
        </div>
      </section>
    `;
  }

  function renderStudentActivityView() {
    const s = ensureMgmtState();
    const af = s.smActivityFilter;
    const d = s.smActivityData;
    const items = (d && d.items) || [];
    const audits = (d && d.recentAdminActions) || [];

    return `
      <section class="adm-card">
        <div class="adm-controls">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Student Activity &amp; Security Stream</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Filterable chronological student authentication, profile, academic, and security events</p>
          </div>
          <div class="adm-search-bar">
            <input class="adm-input adm-search-input" id="admActSearchInput" placeholder="Search USN, event type, summary..."
              value="${ctx.escHtml(af.q)}" onkeydown="if(event.key==='Enter') window.SCFCAdminMgmt.applyActFilter({q:this.value, page:1})" />
            <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.applyActFilter({q:document.getElementById('admActSearchInput').value, page:1})">Filter</button>
          </div>
        </div>

        <div class="adm-filter-bar" style="margin-bottom:14px;">
          <input class="adm-input" style="max-width:190px;" placeholder="Exact USN..." value="${ctx.escHtml(af.usn)}"
            onchange="window.SCFCAdminMgmt.applyActFilter({usn:this.value.trim().toUpperCase(), page:1})" />
          <select class="adm-select" onchange="window.SCFCAdminMgmt.applyActFilter({category:this.value, page:1})">
            <option value="all" ${af.category === 'all' ? 'selected' : ''}>All Categories</option>
            ${['auth', 'password', 'email', 'profile', 'academic', 'security', 'session'].map(c => `<option value="${c}" ${af.category === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
          <select class="adm-select" onchange="window.SCFCAdminMgmt.applyActFilter({status:this.value, page:1})">
            <option value="all" ${af.status === 'all' ? 'selected' : ''}>All Outcomes</option>
            ${['success', 'failed', 'warning', 'info'].map(st => `<option value="${st}" ${af.status === st ? 'selected' : ''}>${st}</option>`).join('')}
          </select>
          <input type="date" class="adm-input" style="max-width:155px;" title="From Date" value="${ctx.escHtml(af.from || '')}" onchange="window.SCFCAdminMgmt.applyActFilter({from:this.value, page:1})" />
          <input type="date" class="adm-input" style="max-width:155px;" title="To Date" value="${ctx.escHtml(af.to || '')}" onchange="window.SCFCAdminMgmt.applyActFilter({to:this.value, page:1})" />
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Time</th><th>USN</th><th>Category</th><th>Event</th><th>Outcome</th><th>Summary</th></tr></thead>
            <tbody>
              ${items.length ? items.map(it => `
                <tr>
                  <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(it.createdAt))}</td>
                  <td><button type="button" class="adm-pill-btn" style="padding:3px 8px; font-size:11.5px;" onclick="window.SCFCAdminMgmt.openStudentDetails('${ctx.escHtml(it.usn)}')"><code>${ctx.escHtml(it.usn)}</code></button></td>
                  <td>${ctx.escHtml(it.category)}</td>
                  <td><code>${ctx.escHtml(it.eventType)}</code></td>
                  <td><span class="adm-badge ${it.status === 'failed' ? 'error' : (it.status === 'warning' ? 'warn' : 'healthy')}">${ctx.escHtml(it.status)}</span></td>
                  <td style="word-break:break-word;">${ctx.escHtml(it.summary)}</td>
                </tr>
              `).join('') : `<tr><td colspan="6" style="color:var(--adm-muted); text-align:center; padding:20px;">No student activity events match your filter.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${items.length ? items.map(it => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px; align-items:center;">
                <button type="button" class="adm-pill-btn" style="padding:3px 9px; font-size:11.5px;" onclick="window.SCFCAdminMgmt.openStudentDetails('${ctx.escHtml(it.usn)}')"><code>${ctx.escHtml(it.usn)}</code></button>
                <span class="adm-badge ${it.status === 'failed' ? 'error' : (it.status === 'warning' ? 'warn' : 'healthy')}">${ctx.escHtml(it.status)}</span>
              </div>
              <div style="font-size:12.5px;"><strong>${ctx.escHtml(it.eventType)}</strong> · ${ctx.escHtml(it.summary)}</div>
              <div style="font-size:11.5px; color:var(--adm-muted);">${ctx.escHtml(it.category)} · ${ctx.escHtml(ctx.fmtDate(it.createdAt))}</div>
            </div>
          `).join('') : `<div style="color:var(--adm-muted); padding:16px;">No student activity events match your filter.</div>`}
        </div>

        ${d ? renderPaginationBar(d.page, d.totalPages, d.total, 'window.SCFCAdminMgmt.setActPage') : ''}
      </section>

      ${audits.length ? `
        <section class="adm-card">
          <div class="adm-card-head"><h3 class="adm-card-title">Recent Administrative Student Actions (Audit Log)</h3></div>
          <div class="adm-table-wrap adm-desktop-only">
            <table class="adm-table">
              <thead><tr><th>Time</th><th>Action</th><th>Target USN</th><th>Status</th><th>Details</th></tr></thead>
              <tbody>
                ${audits.map(au => `
                  <tr>
                    <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(au.createdAt))}</td>
                    <td><code>${ctx.escHtml(au.action)}</code></td>
                    <td><code>${ctx.escHtml(au.targetUsn || '—')}</code></td>
                    <td><span class="adm-badge ${au.status === 'success' ? 'healthy' : 'warn'}">${ctx.escHtml(au.status)}</span></td>
                    <td style="font-size:12px; color:var(--adm-muted); word-break:break-word;">${ctx.escHtml((au.details && au.details.reason) || (au.details && au.details.deletedName) || 'Recorded')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <div class="adm-mobile-cards">
            ${audits.map(au => `
              <div class="adm-mobile-card">
                <div style="display:flex; justify-content:space-between; gap:8px;">
                  <code>${ctx.escHtml(au.action)}</code>
                  <span class="adm-badge ${au.status === 'success' ? 'healthy' : 'warn'}">${ctx.escHtml(au.status)}</span>
                </div>
                <div style="font-size:12px;">Target: <code>${ctx.escHtml(au.targetUsn || '—')}</code> · ${ctx.escHtml((au.details && au.details.reason) || (au.details && au.details.deletedName) || 'Recorded')}</div>
                <div style="font-size:11px; color:var(--adm-muted);">${ctx.escHtml(ctx.fmtDate(au.createdAt))}</div>
              </div>
            `).join('')}
          </div>
        </section>
      ` : ''}
    `;
  }

  /* =========================================================
     COURSE MANAGEMENT VIEWS
  ========================================================= */
  function renderCourseDashboardView() {
    const s = ensureMgmtState();
    const d = s.cmDashboardData;
    const stats = (d && d.stats) || {
      totalCourses: 0, activeCourses: 0, archivedCourses: 0,
      openElectiveCount: 0, categoriesActive: 0, unassignedActiveCourses: 0
    };
    const bySem = (d && d.bySemester) || [];
    const recent = (d && d.recentCourses) || [];
    const catBreak = (d && d.categoryBreakdown) || [];

    return `
      ${renderFeedbackBanner(s.cmBanner, s.cmBannerType, 'window.SCFCAdminMgmt.clearCmBanner()')}

      <div class="adm-kpi-row-6">
        <div class="adm-stat-card"><div class="adm-stat-icon blue">📚</div><div class="adm-stat-meta"><div class="adm-stat-label">Total Courses</div><div class="adm-stat-value">${stats.totalCourses}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon green">✓</div><div class="adm-stat-meta"><div class="adm-stat-label">Active Courses</div><div class="adm-stat-value">${stats.activeCourses}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon amber">📦</div><div class="adm-stat-meta"><div class="adm-stat-label">Archived Courses</div><div class="adm-stat-value">${stats.archivedCourses}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon purple">🌐</div><div class="adm-stat-meta"><div class="adm-stat-label">Open Electives</div><div class="adm-stat-value">${stats.openElectiveCount}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon blue">🏷</div><div class="adm-stat-meta"><div class="adm-stat-label">Active Categories</div><div class="adm-stat-value">${stats.categoriesActive}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon amber">📌</div><div class="adm-stat-meta"><div class="adm-stat-label">Unassigned</div><div class="adm-stat-value">${stats.unassignedActiveCourses}</div></div></div>
      </div>

      <div class="adm-grid-main-side">
        <section class="adm-card">
          <div class="adm-card-head">
            <div>
              <h3 class="adm-card-title">Courses by Semester (Regular 1–8 &amp; Summer S1–S4)</h3>
              <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Click any semester to manage assigned courses</p>
            </div>
            <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminApp.navigate('/admin/course-management/add')">+ Add New Course</button>
          </div>
          <div class="adm-sem-cards-grid">
            ${bySem.map(sem => `
              <button type="button" class="adm-stat-card" style="cursor:pointer; text-align:left; flex-direction:column; align-items:flex-start; gap:4px; min-width:0;"
                onclick="window.SCFCAdminMgmt.openSemesterAssign('${ctx.escHtml(sem.semester)}')">
                <div style="font-size:12px; color:var(--adm-muted); font-weight:600;">${ctx.escHtml(sem.label)}</div>
                <div style="font-size:20px; font-weight:700;">${sem.count} <span style="font-size:12px; font-weight:500; color:var(--adm-muted);">courses</span></div>
                <div style="font-size:11px; color:var(--adm-muted);">${sem.credits} Credits</div>
              </button>
            `).join('')}
          </div>
        </section>

        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Active Categories</h3>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/course-management/categories')">Manage</button>
          </div>
          <div style="display:flex; flex-direction:column; gap:8px;">
            ${catBreak.slice(0, 10).map(cb => `
              <div class="adm-kv-row" style="padding:7px 10px;">
                <span>${ctx.escHtml(cb.category)}</span>
                <span class="adm-badge info">${cb.count}</span>
              </div>
            `).join('')}
          </div>
        </section>
      </div>

      <section class="adm-card">
        <div class="adm-card-head">
          <h3 class="adm-card-title">Recently Added or Updated Courses</h3>
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/course-management/catalogue')">Open Full Catalogue →</button>
        </div>
        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Code</th><th>Course Name</th><th>Credits</th><th>Category</th><th>Semesters</th><th>Status</th><th>Updated</th></tr></thead>
            <tbody>
              ${recent.length ? recent.map(c => `
                <tr>
                  <td><code>${ctx.escHtml(c.courseCode)}</code></td>
                  <td style="word-break:break-word;"><strong>${ctx.escHtml(c.courseName)}</strong></td>
                  <td>${c.credits}</td>
                  <td>${ctx.escHtml(c.category)}</td>
                  <td>${(c.semesters && c.semesters.length) ? ctx.escHtml(c.semesters.join(', ')) : '<span style="color:var(--adm-muted);">Unassigned</span>'}</td>
                  <td>${courseStatusBadge(c.status)}</td>
                  <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtRelative(c.updatedAt || c.createdAt))}</td>
                </tr>
              `).join('') : `<tr><td colspan="7" style="color:var(--adm-muted);">No courses found in database.</td></tr>`}
            </tbody>
          </table>
        </div>
        <div class="adm-mobile-cards">
          ${recent.map(c => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start;">
                <div><strong>${ctx.escHtml(c.courseName)}</strong><div style="font-size:12px; color:var(--adm-muted);"><code>${ctx.escHtml(c.courseCode)}</code> · ${c.credits} Cr · ${ctx.escHtml(c.category)}</div></div>
                ${courseStatusBadge(c.status)}
              </div>
              <div style="font-size:11.5px; color:var(--adm-muted);">Semesters: ${(c.semesters && c.semesters.length) ? ctx.escHtml(c.semesters.join(', ')) : 'Unassigned'} · ${ctx.escHtml(ctx.fmtRelative(c.updatedAt || c.createdAt))}</div>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  }

  function renderCourseCatalogueView() {
    const s = ensureMgmtState();
    const cq = s.cmQuery;
    const d = s.cmCatalogueData;
    const courses = (d && d.courses) || [];
    const cats = (d && d.categories) || [];

    return `
      ${renderFeedbackBanner(s.cmBanner, s.cmBannerType, 'window.SCFCAdminMgmt.clearCmBanner()')}

      <section class="adm-card">
        <div class="adm-controls">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Course Catalogue</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Manage active &amp; archived courses, edit details, or archive/restore courses safely</p>
          </div>
          <div class="adm-search-bar">
            <input class="adm-input adm-search-input" id="admCmSearchInput" placeholder="Search course code or name..."
              value="${ctx.escHtml(cq.q)}" onkeydown="if(event.key==='Enter') window.SCFCAdminMgmt.applyCmFilter({q:this.value, page:1})" />
            <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.applyCmFilter({q:document.getElementById('admCmSearchInput').value, page:1})">Search</button>
            <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminApp.navigate('/admin/course-management/add')">+ Add New Course</button>
          </div>
        </div>

        <div class="adm-filter-bar" style="margin-bottom:14px;">
          <select class="adm-select" onchange="window.SCFCAdminMgmt.applyCmFilter({semester:this.value, page:1})">
            <option value="all" ${cq.semester === 'all' ? 'selected' : ''}>All Semesters</option>
            <option value="UNASSIGNED" ${cq.semester === 'UNASSIGNED' ? 'selected' : ''}>Unassigned</option>
            ${VALID_SEMESTERS.map(sem => `<option value="${sem}" ${cq.semester === sem ? 'selected' : ''}>${ctx.escHtml(formatSemLabel(sem))}</option>`).join('')}
          </select>
          <select class="adm-select" onchange="window.SCFCAdminMgmt.applyCmFilter({category:this.value, page:1})">
            <option value="all" ${cq.category === 'all' ? 'selected' : ''}>All Categories</option>
            ${cats.map(c => `<option value="${ctx.escHtml(c.name)}" ${cq.category === c.name ? 'selected' : ''}>${ctx.escHtml(c.name)}</option>`).join('')}
          </select>
          <select class="adm-select" onchange="window.SCFCAdminMgmt.applyCmFilter({status:this.value, page:1})">
            <option value="all" ${cq.status === 'all' ? 'selected' : ''}>All Statuses</option>
            <option value="active" ${cq.status === 'active' ? 'selected' : ''}>Active Only</option>
            <option value="archived" ${cq.status === 'archived' ? 'selected' : ''}>Archived Only</option>
          </select>
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Code</th><th>Course Name</th><th>Credits</th><th>Category</th><th>Type</th><th>Semesters</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${courses.length ? courses.map(c => `
                <tr>
                  <td><code>${ctx.escHtml(c.courseCode)}</code></td>
                  <td style="word-break:break-word;"><strong>${ctx.escHtml(c.courseName)}</strong></td>
                  <td>${c.credits}</td>
                  <td>${ctx.escHtml(c.category)}</td>
                  <td>${ctx.escHtml(c.courseType)}</td>
                  <td>${(c.semesters && c.semesters.length) ? ctx.escHtml(c.semesters.join(', ')) : '—'}</td>
                  <td>${courseStatusBadge(c.status)}</td>
                  <td>
                    <div class="adm-table-actions">
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openCourseDetailModal('${ctx.escHtml(c.id)}')">View</button>
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openEditCourseModal('${ctx.escHtml(c.id)}')">Edit</button>
                      ${c.status === 'archived'
                        ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.toggleCourseArchive('${ctx.escHtml(c.id)}', 'restore')">Restore</button>`
                        : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.toggleCourseArchive('${ctx.escHtml(c.id)}', 'archive')">Archive</button>`}
                      <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.openDeleteCourseModal('${ctx.escHtml(c.id)}', '${ctx.escHtml(c.courseCode)}', '${ctx.escHtml(c.courseName)}')">Delete</button>
                    </div>
                  </td>
                </tr>
              `).join('') : `<tr><td colspan="8" style="color:var(--adm-muted); text-align:center; padding:22px;">No courses matched your filters.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${courses.length ? courses.map(c => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start;">
                <div style="min-width:0;"><strong>${ctx.escHtml(c.courseName)}</strong><div style="font-size:12px; color:var(--adm-muted);"><code>${ctx.escHtml(c.courseCode)}</code> · ${c.credits} Cr · ${ctx.escHtml(c.category)}</div></div>
                ${courseStatusBadge(c.status)}
              </div>
              <div style="font-size:11.5px; color:var(--adm-muted);">${ctx.escHtml(c.courseType)} · Semesters: ${(c.semesters && c.semesters.length) ? ctx.escHtml(c.semesters.join(', ')) : 'Unassigned'}</div>
              <div class="adm-table-actions">
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openCourseDetailModal('${ctx.escHtml(c.id)}')">View</button>
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openEditCourseModal('${ctx.escHtml(c.id)}')">Edit</button>
                ${c.status === 'archived'
                  ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.toggleCourseArchive('${ctx.escHtml(c.id)}', 'restore')">Restore</button>`
                  : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.toggleCourseArchive('${ctx.escHtml(c.id)}', 'archive')">Archive</button>`}
                <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.openDeleteCourseModal('${ctx.escHtml(c.id)}', '${ctx.escHtml(c.courseCode)}', '${ctx.escHtml(c.courseName)}')">Delete</button>
              </div>
            </div>
          `).join('') : `<div style="color:var(--adm-muted); padding:16px;">No courses matched your filters.</div>`}
        </div>

        ${d ? renderPaginationBar(d.page, d.totalPages, d.total, 'window.SCFCAdminMgmt.setCmPage') : ''}
      </section>
    `;
  }

  function renderCourseAddView() {
    const s = ensureMgmtState();
    const cats = (s.cmCategoriesData && s.cmCategoriesData.categories) || [];
    const draft = s.cmAddDraft;

    return `
      ${renderFeedbackBanner(s.cmBanner, s.cmBannerType, 'window.SCFCAdminMgmt.clearCmBanner()')}

      <section class="adm-card" style="max-width:920px;">
        <div class="adm-card-head">
          <div>
            <h2 style="margin:0; font-size:18px; font-family:'Outfit',sans-serif;">Add New Course</h2>
            <p style="margin:3px 0 0; font-size:12px; color:var(--adm-muted);">Create a normalized curriculum or elective course. Active courses appear in student subject selection.</p>
          </div>
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/course-management/catalogue')">← Catalogue</button>
        </div>

        <div class="adm-form-grid">
          <div class="adm-form-group">
            <label class="adm-form-label" for="admAddCourseName">Course Name <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admAddCourseName" value="${ctx.escHtml(draft.courseName)}" placeholder="e.g. Distributed Cloud Systems" />
          </div>

          <div class="adm-form-group">
            <label class="adm-form-label" for="admAddCourseCode">Course Code (Unique) <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admAddCourseCode" value="${ctx.escHtml(draft.courseCode)}" placeholder="e.g. CSE3099" style="text-transform:uppercase;" />
          </div>

          <div class="adm-form-group">
            <label class="adm-form-label" for="admAddCourseCredits">Credits (0–20) <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admAddCourseCredits" type="number" step="0.5" min="0" max="20" value="${ctx.escHtml(draft.credits)}" />
          </div>

          <div class="adm-form-group">
            <label class="adm-form-label" for="admAddCourseCategory">Category / Basket <span class="adm-form-req">*</span></label>
            <select class="adm-select" id="admAddCourseCategory">
              ${cats.length
                ? cats.map(c => `<option value="${ctx.escHtml(c.name)}" ${draft.category === c.name ? 'selected' : ''}>${ctx.escHtml(c.name)}</option>`).join('')
                : `<option value="Program Core">Program Core</option><option value="Open Elective">Open Elective</option>`}
            </select>
          </div>

          <div class="adm-form-group">
            <label class="adm-form-label" for="admAddCourseType">Course Type</label>
            <select class="adm-select" id="admAddCourseType">
              ${COURSE_TYPES.map(t => `<option value="${t}" ${draft.courseType === t ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
          </div>

          <div class="adm-form-group">
            <label class="adm-form-label" for="admAddCourseStatus">Initial Status</label>
            <select class="adm-select" id="admAddCourseStatus">
              <option value="active" ${draft.status === 'active' ? 'selected' : ''}>Active (Visible to students)</option>
              <option value="archived" ${draft.status === 'archived' ? 'selected' : ''}>Archived (Hidden from new selection)</option>
            </select>
          </div>

          <div class="adm-form-group adm-form-group-full">
            <span class="adm-form-label">Assigned Semesters (Optional — Regular Semesters 1–8 &amp; Summer Semesters 1–4)</span>
            <div class="adm-checkbox-grid">
              ${VALID_SEMESTERS.map(sem => `
                <label class="adm-checkbox-card">
                  <input type="checkbox" class="adm-add-sem-cb" value="${sem}" ${(draft.semesters || []).includes(sem) ? 'checked' : ''} />
                  <span>${ctx.escHtml(formatSemFullLabel(sem))}</span>
                </label>
              `).join('')}
            </div>
          </div>

          <div class="adm-form-group adm-form-group-full">
            <label class="adm-form-label" for="admAddCourseDesc">Description (Optional)</label>
            <textarea class="adm-input adm-textarea" id="admAddCourseDesc" rows="3" placeholder="Brief syllabus overview or prerequisites...">${ctx.escHtml(draft.description)}</textarea>
          </div>
        </div>

        <div class="adm-form-actions">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/course-management/catalogue')">Cancel</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.submitAddCourse()">+ Create Course</button>
        </div>
      </section>
    `;
  }

  function renderCourseOpenElectivesView() {
    const s = ensureMgmtState();
    const oq = s.cmOeQuery;
    const list = (s.cmOeData && s.cmOeData.openElectives) || [];

    return `
      ${renderFeedbackBanner(s.cmBanner, s.cmBannerType, 'window.SCFCAdminMgmt.clearCmBanner()')}

      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Add Open Elective to Global Catalogue</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Extends the shared Open Elective global catalogue while preserving student 18-credit &amp; permanent passed-course rules.</p>
          </div>
        </div>
        <div class="adm-form-grid">
          <div class="adm-form-group">
            <label class="adm-form-label" for="admOeName">Course Name <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admOeName" placeholder="e.g. Sustainable Design Thinking" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admOeCode">Course Code <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admOeCode" placeholder="e.g. OEC3042" style="text-transform:uppercase;" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admOeCredits">Credits <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admOeCredits" type="number" step="0.5" min="0" max="20" value="3" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admOeDesc">Description (Optional)</label>
            <input class="adm-input" id="admOeDesc" placeholder="Optional course summary" />
          </div>
        </div>
        <div class="adm-form-actions">
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.submitAddOpenElective()">+ Add Open Elective</button>
        </div>
      </section>

      <section class="adm-card">
        <div class="adm-controls">
          <h3 style="margin:0; font-size:16px;">Open Electives Global Catalogue (${list.length})</h3>
          <div class="adm-search-bar">
            <input class="adm-input adm-search-input" id="admOeSearchInput" placeholder="Search code or name..."
              value="${ctx.escHtml(oq.q)}" onkeydown="if(event.key==='Enter') window.SCFCAdminMgmt.filterOpenElectives(this.value, '${ctx.escHtml(oq.status)}')" />
            <select class="adm-select" onchange="window.SCFCAdminMgmt.filterOpenElectives(document.getElementById('admOeSearchInput').value, this.value)">
              <option value="all" ${oq.status === 'all' ? 'selected' : ''}>All Statuses</option>
              <option value="active" ${oq.status === 'active' ? 'selected' : ''}>Active</option>
              <option value="archived" ${oq.status === 'archived' ? 'selected' : ''}>Archived</option>
            </select>
          </div>
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Code</th><th>Course Name</th><th>Credits</th><th>Source</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${list.length ? list.map(oe => `
                <tr>
                  <td><code>${ctx.escHtml(oe.courseCode)}</code></td>
                  <td style="word-break:break-word;"><strong>${ctx.escHtml(oe.courseName)}</strong></td>
                  <td>${oe.credits}</td>
                  <td><span class="adm-badge info">${ctx.escHtml(oe.source)}</span></td>
                  <td>${courseStatusBadge(oe.status)}</td>
                  <td>
                    <div class="adm-table-actions">
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openEditOeModal('${ctx.escHtml(oe.id)}')">Edit</button>
                      ${oe.status === 'archived'
                        ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.toggleOeArchive('${ctx.escHtml(oe.id)}', 'restore')">Restore</button>`
                        : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.toggleOeArchive('${ctx.escHtml(oe.id)}', 'archive')">Archive</button>`}
                    </div>
                  </td>
                </tr>
              `).join('') : `<tr><td colspan="6" style="color:var(--adm-muted); text-align:center;">No Open Electives found.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${list.length ? list.map(oe => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start;">
                <div><strong>${ctx.escHtml(oe.courseName)}</strong><div style="font-size:12px; color:var(--adm-muted);"><code>${ctx.escHtml(oe.courseCode)}</code> · ${oe.credits} Cr · ${ctx.escHtml(oe.source)}</div></div>
                ${courseStatusBadge(oe.status)}
              </div>
              <div class="adm-table-actions">
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openEditOeModal('${ctx.escHtml(oe.id)}')">Edit</button>
                ${oe.status === 'archived'
                  ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.toggleOeArchive('${ctx.escHtml(oe.id)}', 'restore')">Restore</button>`
                  : `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.toggleOeArchive('${ctx.escHtml(oe.id)}', 'archive')">Archive</button>`}
              </div>
            </div>
          `).join('') : `<div style="color:var(--adm-muted); padding:16px;">No Open Electives found.</div>`}
        </div>
      </section>
    `;
  }

  function renderCourseCategoriesView() {
    const s = ensureMgmtState();
    const cats = (s.cmCategoriesData && s.cmCategoriesData.categories) || [];

    return `
      ${renderFeedbackBanner(s.cmBanner, s.cmBannerType, 'window.SCFCAdminMgmt.clearCmBanner()')}

      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Add Course Category (Basket)</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Add new baskets, configure target credits, enable/disable categories, or assign courses.</p>
          </div>
        </div>
        <div class="adm-form-grid-3">
          <div class="adm-form-group">
            <label class="adm-form-label" for="admCatName">Category Name <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admCatName" placeholder="e.g. Honours Minor" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admCatCredits">Target Credits</label>
            <input class="adm-input" id="admCatCredits" type="number" min="0" max="100" value="0" />
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admCatDesc">Description (Optional)</label>
            <input class="adm-input" id="admCatDesc" placeholder="Optional category notes" />
          </div>
        </div>
        <div class="adm-form-actions">
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.submitCreateCategory()">+ Add Category</button>
        </div>
      </section>

      <section class="adm-card">
        <div class="adm-card-head"><h3 class="adm-card-title">Configured Categories (${cats.length})</h3></div>
        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Category Name</th><th>Target Credits</th><th>Courses</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${cats.map(cat => `
                <tr>
                  <td><strong>${ctx.escHtml(cat.name)}</strong> ${cat.isSystem ? '<span class="adm-badge info">Curriculum</span>' : ''}</td>
                  <td>${cat.requiredCredits} Cr</td>
                  <td>${cat.courseCount} (${cat.activeCourseCount} active)</td>
                  <td><span class="adm-badge ${cat.isActive ? 'healthy' : 'warn'}">${cat.isActive ? 'Enabled' : 'Disabled'}</span></td>
                  <td>
                    <div class="adm-table-actions">
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openEditCategoryModal('${ctx.escHtml(cat.id)}')">Edit</button>
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.toggleCategoryActive('${ctx.escHtml(cat.id)}', ${cat.isActive ? 'false' : 'true'})">${cat.isActive ? 'Disable' : 'Enable'}</button>
                      <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openAssignCategoryCoursesModal('${ctx.escHtml(cat.id)}', '${ctx.escHtml(cat.name)}')">Assign Courses</button>
                      <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.openDeleteCategoryModal('${ctx.escHtml(cat.id)}', '${ctx.escHtml(cat.name)}', ${Number(cat.courseCount || 0)})">Delete</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${cats.map(cat => `
            <div class="adm-mobile-card">
              <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start;">
                <div><strong>${ctx.escHtml(cat.name)}</strong><div style="font-size:12px; color:var(--adm-muted);">${cat.requiredCredits} Cr · ${cat.courseCount} courses (${cat.activeCourseCount} active)</div></div>
                <span class="adm-badge ${cat.isActive ? 'healthy' : 'warn'}">${cat.isActive ? 'Enabled' : 'Disabled'}</span>
              </div>
              <div class="adm-table-actions">
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openEditCategoryModal('${ctx.escHtml(cat.id)}')">Edit</button>
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.toggleCategoryActive('${ctx.escHtml(cat.id)}', ${cat.isActive ? 'false' : 'true'})">${cat.isActive ? 'Disable' : 'Enable'}</button>
                <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.openAssignCategoryCoursesModal('${ctx.escHtml(cat.id)}', '${ctx.escHtml(cat.name)}')">Assign</button>
                <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.openDeleteCategoryModal('${ctx.escHtml(cat.id)}', '${ctx.escHtml(cat.name)}', ${Number(cat.courseCount || 0)})">Delete</button>
              </div>
            </div>
          `).join('')}
        </div>
      </section>
    `;
  }

  function renderSemesterAssignmentView() {
    const s = ensureMgmtState();
    const sem = s.cmSemesterSelected || '1';
    const d = s.cmSemesterData || { assignmentsBySemester: {}, activeCourses: [] };
    const assigned = (d.assignmentsBySemester && d.assignmentsBySemester[sem]) || [];
    const assignedIds = new Set(assigned.map(c => c.id));
    const q = (s.cmSemesterSearch || '').trim().toLowerCase();
    const available = (d.activeCourses || []).filter(c => {
      if (assignedIds.has(c.id)) return false;
      if (!q) return true;
      return c.courseCode.toLowerCase().includes(q) || c.courseName.toLowerCase().includes(q) || c.category.toLowerCase().includes(q);
    }).slice(0, 40);

    const totalSemCredits = assigned.reduce((acc, c) => acc + Number(c.credits || 0), 0);

    return `
      ${renderFeedbackBanner(s.cmBanner, s.cmBannerType, 'window.SCFCAdminMgmt.clearCmBanner()')}

      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Semester Assignment (Regular 1–8 &amp; Summer S1–S4)</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Assign or remove active courses per semester. Duplicate assignments in the same semester are blocked, and student historical records remain intact.</p>
          </div>
        </div>

        <div class="adm-tabs adm-tabs-scroll" style="margin-bottom:16px;">
          ${VALID_SEMESTERS.map(k => `
            <button type="button" class="adm-tab-btn ${sem === k ? 'active' : ''}" onclick="window.SCFCAdminMgmt.openSemesterAssign('${k}')">
              ${ctx.escHtml(formatSemLabel(k))} (${((d.assignmentsBySemester && d.assignmentsBySemester[k]) || []).length})
            </button>
          `).join('')}
        </div>

        <div class="adm-grid-main-side">
          <div class="adm-card" style="margin:0; background:var(--adm-surface-2);">
            <div class="adm-card-head">
              <h3 class="adm-card-title">Assigned to ${ctx.escHtml(formatSemFullLabel(sem))} (${assigned.length} courses · ${totalSemCredits} Credits)</h3>
            </div>
            <div class="adm-table-wrap adm-desktop-only">
              <table class="adm-table adm-table-compact">
                <thead><tr><th style="width:105px;">Code</th><th>Course Name</th><th style="width:70px;">Cr</th><th style="width:120px;">Category</th><th style="width:95px;">Action</th></tr></thead>
                <tbody>
                  ${assigned.length ? assigned.map(c => `
                    <tr>
                      <td><code>${ctx.escHtml(c.courseCode)}</code></td>
                      <td>${ctx.escHtml(c.courseName)}</td>
                      <td>${c.credits}</td>
                      <td>${ctx.escHtml(c.category)}</td>
                      <td><button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.toggleSemesterAssign('${ctx.escHtml(c.id)}', '${ctx.escHtml(sem)}', 'unassign')">Remove</button></td>
                    </tr>
                  `).join('') : `<tr><td colspan="5" style="color:var(--adm-muted);">No courses assigned to ${ctx.escHtml(formatSemFullLabel(sem))} yet.</td></tr>`}
                </tbody>
              </table>
            </div>
            <div class="adm-mobile-cards">
              ${assigned.length ? assigned.map(c => `
                <div class="adm-mobile-card">
                  <div style="display:flex; justify-content:space-between; gap:8px; align-items:flex-start;">
                    <div><strong>${ctx.escHtml(c.courseName)}</strong><div style="font-size:12px; color:var(--adm-muted);"><code>${ctx.escHtml(c.courseCode)}</code> · ${c.credits} Cr · ${ctx.escHtml(c.category)}</div></div>
                    <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.toggleSemesterAssign('${ctx.escHtml(c.id)}', '${ctx.escHtml(sem)}', 'unassign')">Remove</button>
                  </div>
                </div>
              `).join('') : `<div style="color:var(--adm-muted);">No courses assigned to ${ctx.escHtml(formatSemFullLabel(sem))} yet.</div>`}
            </div>
          </div>

          <div class="adm-card" style="margin:0; background:var(--adm-surface-2);">
            <div class="adm-card-head"><h3 class="adm-card-title">Assign Active Course</h3></div>
            <div class="adm-form-group" style="margin-bottom:10px;">
              <input class="adm-input" placeholder="Search active courses to assign..."
                value="${ctx.escHtml(s.cmSemesterSearch)}" oninput="window.SCFCAdminMgmt.setSemSearch(this.value)" />
            </div>
            <div style="max-height:360px; overflow-y:auto; display:flex; flex-direction:column; gap:8px;">
              ${available.length ? available.map(c => `
                <div class="adm-activity-row" style="align-items:center;">
                  <div style="min-width:0;">
                    <strong style="word-break:break-word;"><code>${ctx.escHtml(c.courseCode)}</code> · ${ctx.escHtml(c.courseName)}</strong>
                    <div style="font-size:11.5px; color:var(--adm-muted);">${c.credits} Cr · ${ctx.escHtml(c.category)}</div>
                  </div>
                  <button type="button" class="adm-btn-violet" style="padding:5px 11px; font-size:12px; flex-shrink:0;"
                    onclick="window.SCFCAdminMgmt.toggleSemesterAssign('${ctx.escHtml(c.id)}', '${ctx.escHtml(sem)}', 'assign')">+ Assign</button>
                </div>
              `).join('') : `<div style="color:var(--adm-muted); font-size:12.5px;">No matching unassigned active courses.</div>`}
            </div>
          </div>
        </div>
      </section>
    `;
  }

  function renderArchivedCoursesView() {
    const s = ensureMgmtState();
    const list = (s.cmArchivedData && s.cmArchivedData.courses) || [];

    return `
      ${renderFeedbackBanner(s.cmBanner, s.cmBannerType, 'window.SCFCAdminMgmt.clearCmBanner()')}

      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">Archived Courses (${list.length})</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Archived courses are hidden from new student subject selection while keeping existing student historical grades and transcripts intact.</p>
          </div>
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/course-management/catalogue')">Open Active Catalogue →</button>
        </div>

        <div class="adm-table-wrap adm-desktop-only">
          <table class="adm-table">
            <thead><tr><th>Code</th><th>Course Name</th><th>Credits</th><th>Category</th><th>Archived At</th><th>Actions</th></tr></thead>
            <tbody>
              ${list.length ? list.map(c => `
                <tr>
                  <td><code>${ctx.escHtml(c.courseCode)}</code></td>
                  <td style="word-break:break-word;"><strong>${ctx.escHtml(c.courseName)}</strong></td>
                  <td>${c.credits}</td>
                  <td>${ctx.escHtml(c.category)}</td>
                  <td style="white-space:nowrap;">${ctx.escHtml(ctx.fmtDate(c.archivedAt || c.updatedAt))}</td>
                  <td>
                    <div class="adm-table-actions">
                      <button type="button" class="adm-btn-violet" style="padding:6px 12px; font-size:12px;" onclick="window.SCFCAdminMgmt.toggleCourseArchive('${ctx.escHtml(c.id)}', 'restore')">Restore</button>
                      <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.openDeleteCourseModal('${ctx.escHtml(c.id)}', '${ctx.escHtml(c.courseCode)}', '${ctx.escHtml(c.courseName)}')">Delete Permanently</button>
                    </div>
                  </td>
                </tr>
              `).join('') : `<tr><td colspan="6" style="color:var(--adm-muted); text-align:center; padding:22px;">No archived courses right now.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards">
          ${list.length ? list.map(c => `
            <div class="adm-mobile-card">
              <div><strong>${ctx.escHtml(c.courseName)}</strong><div style="font-size:12px; color:var(--adm-muted);"><code>${ctx.escHtml(c.courseCode)}</code> · ${c.credits} Cr · ${ctx.escHtml(c.category)}</div></div>
              <div style="font-size:11.5px; color:var(--adm-muted);">Archived: ${ctx.escHtml(ctx.fmtDate(c.archivedAt || c.updatedAt))}</div>
              <div class="adm-table-actions">
                <button type="button" class="adm-btn-violet" style="padding:6px 12px; font-size:12px;" onclick="window.SCFCAdminMgmt.toggleCourseArchive('${ctx.escHtml(c.id)}', 'restore')">Restore</button>
                <button type="button" class="adm-pill-btn adm-btn-danger-outline" onclick="window.SCFCAdminMgmt.openDeleteCourseModal('${ctx.escHtml(c.id)}', '${ctx.escHtml(c.courseCode)}', '${ctx.escHtml(c.courseName)}')">Delete Permanently</button>
              </div>
            </div>
          `).join('') : `<div style="color:var(--adm-muted); padding:16px;">No archived courses right now.</div>`}
        </div>
      </section>
    `;
  }

  /* =========================================================
     STANDARDIZED MODALS & MUTATION ACTIONS
  ========================================================= */
  function ensureModalRoot() {
    const adminRoot = document.getElementById('scfcAdminRoot') || document.body;
    let m = document.getElementById('admMgmtModal');
    if (m && m.parentElement !== adminRoot) {
      adminRoot.appendChild(m);
    }
    if (!m) {
      m = document.createElement('div');
      m.id = 'admMgmtModal';
      m.className = 'modal-overlay';
      m.addEventListener('click', (e) => {
        if (e.target === m) closeMgmtModal();
      });
      adminRoot.appendChild(m);
    }
    return m;
  }

  function openModalHtml(html, maxWidthPx = 660) {
    const m = ensureModalRoot();
    m.innerHTML = `<div class="adm-modal-card" style="width:min(94vw, ${maxWidthPx}px);">${html}</div>`;
    m.classList.add('open');
    document.documentElement.classList.add('adm-modal-open');
  }

  function closeMgmtModal() {
    const m = document.getElementById('admMgmtModal');
    if (m) m.classList.remove('open');
    document.documentElement.classList.remove('adm-modal-open');
  }

  const mgmtApi = {
    init(context) {
      ctx = context;
      ensureMgmtState();
      if (!escBound) {
        escBound = true;
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && document.documentElement.classList.contains('adm-modal-open')) {
            closeMgmtModal();
          }
        });
      }
    },
    loadRoute,
    renderView(route, tab) {
      if (!document.getElementById('admMgmtModal') || !document.getElementById('admMgmtModal').classList.contains('open')) {
        document.documentElement.classList.remove('adm-modal-open');
      }
      if (route === 'student-mgmt' || route === 'students' || route === 'student-profile') {
        if (tab === 'details' || route === 'student-profile') return renderStudentDetailsView();
        if (tab === 'deleted') return renderDeletedStudentsView();
        if (tab === 'suspension') return renderStudentSuspensionView();
        if (tab === 'activity') return renderStudentActivityView();
        return renderStudentAllView();
      }
      if (route === 'course-mgmt') {
        if (tab === 'catalogue') return renderCourseCatalogueView();
        if (tab === 'add') return renderCourseAddView();
        if (tab === 'open-electives') return renderCourseOpenElectivesView();
        if (tab === 'categories') return renderCourseCategoriesView();
        if (tab === 'semester-assignment') return renderSemesterAssignmentView();
        if (tab === 'archived') return renderArchivedCoursesView();
        return renderCourseDashboardView();
      }
      return '';
    },
    _openRawModal: openModalHtml,

    // --- Unified Students handlers ---
    clearSmBanner() { ctx.state.smBanner = ''; ctx.render(); },
    applySmSearch(q) { ctx.state.smQuery.q = String(q || '').trim(); ctx.state.smQuery.page = 1; loadRoute('students', 'all'); },
    setSmFilter(k, v) { ctx.state.smQuery[k] = v; ctx.state.smQuery.page = 1; loadRoute('students', 'all'); },
    setSmSort(val) {
      const [by, dir] = String(val || 'createdAt:desc').split(':');
      ctx.state.smQuery.sortBy = by || 'createdAt';
      ctx.state.smQuery.sortDir = dir || 'desc';
      ctx.state.smQuery.page = 1;
      loadRoute('students', 'all');
    },
    resetSmFilters() {
      ctx.state.smQuery = { q: '', semester: 'all', department: 'all', accountStatus: 'all', regFrom: '', regTo: '', sortBy: 'createdAt', sortDir: 'desc', page: 1, limit: 20 };
      loadRoute('students', 'all');
    },
    setSmPage(p) { ctx.state.smQuery.page = Math.max(1, p); loadRoute('students', 'all'); },
    setProfileTab(tab) { ctx.state.smProfileTab = tab; ctx.render(); },
    openStudentDetails(usn) {
      const clean = String(usn || '').trim().toUpperCase();
      if (!clean) return;
      ctx.state.smSelectedUsn = clean;
      ctx.state.smProfileTab = 'overview';
      ctx.navigate(`/admin/students/${encodeURIComponent(clean)}`);
    },
    filterDeleted(patch) { Object.assign(ctx.state.smDeletedQuery, patch); loadRoute('students', 'deleted'); },
    setDeletedPage(p) { ctx.state.smDeletedQuery.page = Math.max(1, p); loadRoute('students', 'deleted'); },
    openRestoreModal(usn, name, preStatus) {
      openModalHtml(`
        <div class="adm-modal-header">
          <h3>Restore Deleted Student Account</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <p style="margin:0; font-size:13px;">
            Restore <strong>${ctx.escHtml(name || usn)}</strong> (<code>${ctx.escHtml(usn)}</code>) with all preserved academic records, grades, credits, Open Electives, NPTEL courses, and activity history.
          </p>
          <div class="adm-notice" style="margin:0;">
            Restored account status will return to: <strong>${ctx.escHtml(preStatus === 'suspended' ? 'Suspended (previous restriction preserved)' : 'Active')}</strong>.
          </div>
          <div id="admRestoreErr" class="adm-banner" style="margin:0;"></div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.confirmRestore('${ctx.escHtml(usn)}')">Confirm Restore</button>
        </div>
      `, 560);
    },
    async confirmRestore(usn) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/deleted/${encodeURIComponent(usn)}/restore`, {
        method: 'POST',
        body: '{}'
      });
      if (!ok || !data.success) {
        const eb = document.getElementById('admRestoreErr');
        if (eb) { eb.textContent = (data && data.message) || 'Restore failed.'; eb.className = 'adm-banner show error'; }
        return;
      }
      closeMgmtModal();
      ctx.state.smBanner = data.message;
      ctx.state.smBannerType = 'success';
      if (ctx.state.route === 'student-profile' && global.SCFCAdminApp) {
        await global.SCFCAdminApp.loadRouteData();
      } else {
        await loadRoute(ctx.state.route, 'deleted');
      }
    },
    openPurgeModal(usn, name) {
      openModalHtml(`
        <div class="adm-modal-header">
          <h3 style="color:#f87171;">Permanent Purge (Expired Recovery)</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <div class="adm-banner show error" style="margin:0;">
            The 7-day recovery window for <strong>${ctx.escHtml(name || usn)}</strong> (<code>${ctx.escHtml(usn)}</code>) has expired. Permanent purge removes the student account and linked student-specific logs while keeping an Admin Audit record.
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admPurgeConfirmUsn">Type exact USN (<code>${ctx.escHtml(usn)}</code>) to confirm permanent purge <span class="adm-form-req">*</span></label>
            <input class="adm-input" id="admPurgeConfirmUsn" placeholder="${ctx.escHtml(usn)}" style="text-transform:uppercase;" />
          </div>
          <div id="admPurgeErr" class="adm-banner" style="margin:0;"></div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-danger-solid" onclick="window.SCFCAdminMgmt.confirmPurge('${ctx.escHtml(usn)}')">Confirm Permanent Purge</button>
        </div>
      `, 560);
    },
    async confirmPurge(usn) {
      const confirmUsn = String(document.getElementById('admPurgeConfirmUsn')?.value || '').trim().toUpperCase();
      const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/deleted/${encodeURIComponent(usn)}/purge`, {
        method: 'POST',
        body: JSON.stringify({ confirmUsn })
      });
      if (!ok || !data.success) {
        const eb = document.getElementById('admPurgeErr');
        if (eb) { eb.textContent = (data && data.message) || 'Purge blocked.'; eb.className = 'adm-banner show error'; }
        return;
      }
      closeMgmtModal();
      ctx.state.smBanner = data.message;
      ctx.state.smBannerType = 'success';
      if (ctx.state.route === 'student-profile') {
        ctx.navigate('/admin/students/deleted');
      } else {
        await loadRoute('students', 'deleted');
      }
    },
    async cleanupExpiredPrompt() {
      const { ok, data } = await ctx.adminFetch('/api/admin/student-management/deleted/cleanup-expired', {
        method: 'POST',
        body: '{}'
      });
      ctx.state.smBanner = (data && data.message) || (ok ? 'Cleanup finished.' : 'Cleanup failed.');
      ctx.state.smBannerType = ok ? 'success' : 'error';
      await loadRoute('students', 'deleted');
    },
    openSuspendModal(usn, name) {
      openModalHtml(`
        <div class="adm-modal-header">
          <h3>Suspend Student Account</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <p style="font-size:13px; color:var(--adm-muted); margin:0;">
            Suspending <strong>${ctx.escHtml(name || usn)}</strong> (<code>${ctx.escHtml(usn)}</code>) immediately blocks student login, API sync, password resets, and course actions.
          </p>
          <div class="adm-form-group">
            <span class="adm-form-label">Enforcement Scope (Server-Side)</span>
            <div class="adm-info-box"><span>🛡</span><span>Blocks Student Login, API Sync, Course Selection &amp; Password Resets</span></div>
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admModalSusReason">Reason for Suspension <span class="adm-form-req">*</span></label>
            <textarea class="adm-input adm-textarea" id="admModalSusReason" rows="3" placeholder="Enter reason (minimum 3 characters)..."></textarea>
          </div>
          <div id="admModalErr" class="adm-banner"></div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.confirmSuspend('${ctx.escHtml(usn)}')">⛔ Confirm Suspend</button>
        </div>
      `, 560);
    },
    async confirmSuspend(usn) {
      const reason = String(document.getElementById('admModalSusReason')?.value || '').trim();
      const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/students/${encodeURIComponent(usn)}/suspend`, {
        method: 'POST',
        body: JSON.stringify({ reason })
      });
      if (!ok || !data.success) {
        const eb = document.getElementById('admModalErr');
        if (eb) { eb.textContent = (data && data.message) || 'Suspension failed.'; eb.className = 'adm-banner show error'; }
        return;
      }
      closeMgmtModal();
      ctx.state.smBanner = data.message;
      ctx.state.smBannerType = 'success';
      if (ctx.state.route === 'student-profile' && global.SCFCAdminApp) {
        await global.SCFCAdminApp.loadRouteData();
      } else {
        await loadRoute(ctx.state.route, ctx.state.smTab || 'all');
      }
    },
    async submitDirectSuspend() {
      const usn = String(document.getElementById('admSuspendFormUsn')?.value || '').trim().toUpperCase();
      const reason = String(document.getElementById('admSuspendFormReason')?.value || '').trim();
      const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/students/${encodeURIComponent(usn)}/suspend`, {
        method: 'POST',
        body: JSON.stringify({ reason })
      });
      ctx.state.smBanner = (data && data.message) || (ok ? 'Suspended.' : 'Suspension failed.');
      ctx.state.smBannerType = ok ? 'success' : 'error';
      await loadRoute('students', 'suspension');
    },
    reactivateStudentPrompt(usn, name) {
      openModalHtml(`
        <div class="adm-modal-header">
          <h3>Reactivate Student Account</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <p style="font-size:13px; color:var(--adm-muted); margin:0;">
            Reactivating <strong>${ctx.escHtml(name || usn)}</strong> (<code>${ctx.escHtml(usn)}</code>) will restore the account to active status and re-enable login, API sync, password resets, and elective operations while preserving all academic and activity history.
          </p>
          <div class="adm-form-group">
            <label class="adm-form-label" for="admModalReactivateReason">Reactivation Note (Optional)</label>
            <textarea class="adm-input adm-textarea" id="admModalReactivateReason" rows="2" placeholder="e.g. Cleared administrative hold / verified by coordinator..."></textarea>
          </div>
          <div id="admReactivateErr" class="adm-banner" style="margin:0;"></div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.confirmReactivate('${ctx.escHtml(usn)}')">✓ Confirm Reactivation</button>
        </div>
      `, 560);
    },
    async confirmReactivate(usn) {
      const reason = String(document.getElementById('admModalReactivateReason')?.value || '').trim() || 'Reactivated by administrator';
      const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/students/${encodeURIComponent(usn)}/reactivate`, {
        method: 'POST',
        body: JSON.stringify({ reason })
      });
      if (!ok || !data.success) {
        const eb = document.getElementById('admReactivateErr');
        if (eb) { eb.textContent = (data && data.message) || 'Reactivation failed.'; eb.className = 'adm-banner show error'; }
        return;
      }
      closeMgmtModal();
      ctx.state.smBanner = data.message;
      ctx.state.smBannerType = 'success';
      if (ctx.state.route === 'student-profile' && global.SCFCAdminApp) {
        await global.SCFCAdminApp.loadRouteData();
      } else {
        await loadRoute(ctx.state.route, ctx.state.smTab || 'all');
      }
    },
    searchSuspension(q) { ctx.state.smSuspensionQuery.q = String(q || '').trim(); loadRoute('students', 'suspension'); },
    setSusFilter(f) { ctx.state.smSuspensionQuery.filter = f; loadRoute('students', 'suspension'); },
    applyActFilter(patch) { Object.assign(ctx.state.smActivityFilter, patch); loadRoute('students', 'activity'); },
    setActPage(p) { ctx.state.smActivityFilter.page = Math.max(1, p); loadRoute('students', 'activity'); },

    async openDeleteModal(usn) {
      openModalHtml(`
        <div class="adm-modal-header">
          <h3 style="color:#f87171;">Permanent Account Deletion</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <p style="margin:0; font-size:13px; color:var(--adm-muted);">Inspecting related academic and activity records for <code>${ctx.escHtml(usn)}</code>...</p>
        </div>
      `, 680);

      const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/students/${encodeURIComponent(usn)}/deletion-impact`);
      if (!ok || !data.success) {
        openModalHtml(`
          <div class="adm-modal-header">
            <h3 style="color:#f87171;">Permanent Account Deletion</h3>
            <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
          </div>
          <div class="adm-modal-body">
            <div class="adm-banner show error">${ctx.escHtml((data && data.message) || 'Could not inspect deletion impact.')}</div>
          </div>
          <div class="adm-modal-footer">
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Close</button>
          </div>
        `, 560);
        return;
      }

      const imp = data.impact;
      const items = imp.affectedItems || [];

      openModalHtml(`
        <div class="adm-modal-header">
          <h3 style="color:#f87171;">Delete Student Account (7-Day Recovery)</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>

        <div class="adm-modal-body">
          <div class="adm-banner show error" style="margin:0;">${ctx.escHtml(imp.warning)}</div>

          <div style="font-size:13px;">
            Student: <strong>${ctx.escHtml(imp.student.name)}</strong> (<code>${ctx.escHtml(imp.student.usn)}</code>)
          </div>

          <div class="adm-table-wrap adm-desktop-only" style="overflow-x:hidden; border:1px solid var(--adm-border); border-radius:12px;">
            <table class="adm-table adm-table-compact">
              <thead>
                <tr>
                  <th>Associated Record Category (Preserved 7 Days)</th>
                  <th style="width:120px; text-align:right;">Count Affected</th>
                </tr>
              </thead>
              <tbody>
                ${items.map(it => `
                  <tr>
                    <td>${ctx.escHtml(it.label)}</td>
                    <td style="text-align:right;"><strong>${it.count}</strong></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>

          <div class="adm-mobile-cards">
            ${items.map(it => `
              <div class="adm-mobile-kv-row">
                <span>${ctx.escHtml(it.label)}</span>
                <strong>${it.count}</strong>
              </div>
            `).join('')}
          </div>

          <div class="adm-form-grid">
            <div class="adm-form-group adm-form-group-full">
              <label class="adm-form-label" for="admDelConfirmUsn">
                Type exact USN (<code>${ctx.escHtml(usn)}</code>) to confirm soft deletion <span class="adm-form-req">*</span>
              </label>
              <input class="adm-input" id="admDelConfirmUsn" placeholder="${ctx.escHtml(usn)}" style="text-transform:uppercase;" autocomplete="off" />
            </div>

            <div class="adm-form-group adm-form-group-full">
              <label class="adm-form-label" for="admDelReason">Audit Reason (Required, min 3 chars) <span class="adm-form-req">*</span></label>
              <textarea class="adm-input adm-textarea" id="admDelReason" rows="3" placeholder="Explain why this account is being moved to 7-day recovery..."></textarea>
            </div>
          </div>

          <div id="admDelModalErr" class="adm-banner" style="margin:0;"></div>
        </div>

        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-danger-solid" onclick="window.SCFCAdminMgmt.confirmDelete('${ctx.escHtml(usn)}')">Move to Deleted Students (7-Day Recovery)</button>
        </div>
      `, 680);
    },
    async confirmDelete(usn) {
      const confirmUsn = String(document.getElementById('admDelConfirmUsn')?.value || '').trim().toUpperCase();
      const reason = String(document.getElementById('admDelReason')?.value || '').trim();
      const { ok, data } = await ctx.adminFetch(`/api/admin/student-management/students/${encodeURIComponent(usn)}/delete`, {
        method: 'POST',
        body: JSON.stringify({ confirmUsn, reason })
      });
      if (!ok || !data.success) {
        const eb = document.getElementById('admDelModalErr');
        if (eb) { eb.textContent = (data && data.message) || 'Deletion rejected.'; eb.className = 'adm-banner show error'; }
        return;
      }
      closeMgmtModal();
      ctx.state.smBanner = data.message;
      ctx.state.smBannerType = 'success';
      if (ctx.state.route === 'student-profile' && global.SCFCAdminApp) {
        await global.SCFCAdminApp.loadRouteData();
      } else if (ctx.state.smTab === 'details') {
        await loadRoute('student-profile', 'details');
      } else {
        await loadRoute('students', 'all');
      }
    },

    // --- Course Management handlers ---
    clearCmBanner() { ctx.state.cmBanner = ''; ctx.render(); },
    applyCmFilter(patch) { Object.assign(ctx.state.cmQuery, patch); loadRoute('course-mgmt', 'catalogue'); },
    setCmPage(p) { ctx.state.cmQuery.page = Math.max(1, p); loadRoute('course-mgmt', 'catalogue'); },
    openSemesterAssign(sem) {
      ctx.state.cmSemesterSelected = String(sem || '1');
      ctx.navigate('/admin/course-management/semester-assignment');
    },
    setSemSearch(v) { ctx.state.cmSemesterSearch = v; ctx.render(); },
    async submitAddCourse() {
      const semesters = Array.from(document.querySelectorAll('.adm-add-sem-cb:checked')).map(el => el.value);
      const payload = {
        courseName: document.getElementById('admAddCourseName')?.value || '',
        courseCode: document.getElementById('admAddCourseCode')?.value || '',
        credits: document.getElementById('admAddCourseCredits')?.value || '',
        category: document.getElementById('admAddCourseCategory')?.value || '',
        courseType: document.getElementById('admAddCourseType')?.value || 'Theory',
        status: document.getElementById('admAddCourseStatus')?.value || 'active',
        description: document.getElementById('admAddCourseDesc')?.value || '',
        semesters
      };
      ctx.state.cmAddDraft = { ...payload };
      const { ok, data } = await ctx.adminFetch('/api/admin/course-management/courses', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      ctx.state.cmBanner = (data && data.message) || (ok ? 'Course created.' : 'Failed to create course.');
      ctx.state.cmBannerType = ok ? 'success' : 'error';
      if (ok) {
        ctx.state.cmAddDraft = { courseName: '', courseCode: '', credits: '3', category: 'Program Core', courseType: 'Core', description: '', semesters: [], status: 'active' };
        ctx.navigate('/admin/course-management/catalogue');
      } else {
        ctx.render();
      }
    },
    async openCourseDetailModal(id) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/courses/${encodeURIComponent(id)}`);
      if (!ok || !data.success) return;
      const c = data.course;
      openModalHtml(`
        <div class="adm-modal-header">
          <h3>${ctx.escHtml(c.courseCode)} — Course Details</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <div class="adm-kv-grid">
            <div class="adm-kv-row"><span>Course Name</span><span>${ctx.escHtml(c.courseName)}</span></div>
            <div class="adm-kv-row"><span>Course Code</span><span><code>${ctx.escHtml(c.courseCode)}</code></span></div>
            <div class="adm-kv-row"><span>Credits</span><span>${c.credits}</span></div>
            <div class="adm-kv-row"><span>Category</span><span>${ctx.escHtml(c.category)}</span></div>
            <div class="adm-kv-row"><span>Course Type</span><span>${ctx.escHtml(c.courseType)}</span></div>
            <div class="adm-kv-row"><span>Status</span><span>${courseStatusBadge(c.status)}</span></div>
            <div class="adm-kv-row"><span>Semesters</span><span>${(c.semesters && c.semesters.length) ? ctx.escHtml(c.semesters.join(', ')) : 'Unassigned'}</span></div>
            <div class="adm-kv-row"><span>Referenced by Students</span><span><strong>${c.referencedByStudentsCount}</strong> student record(s)</span></div>
          </div>
          ${c.description ? `<p style="margin:0; font-size:13px; color:var(--adm-muted);">${ctx.escHtml(c.description)}</p>` : ''}
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Close</button>
        </div>
      `, 620);
    },
    async openEditCourseModal(id) {
      const [cRes, catRes] = await Promise.all([
        ctx.adminFetch(`/api/admin/course-management/courses/${encodeURIComponent(id)}`),
        ctx.adminFetch('/api/admin/course-management/categories')
      ]);
      if (!cRes.ok || !cRes.data.success) return;
      const c = cRes.data.course;
      const cats = (catRes.ok && catRes.data.categories) || [];
      openModalHtml(`
        <div class="adm-modal-header">
          <h3>Edit Course: ${ctx.escHtml(c.courseCode)}</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <div class="adm-form-grid">
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditCName">Course Name <span class="adm-form-req">*</span></label>
              <input class="adm-input" id="admEditCName" value="${ctx.escHtml(c.courseName)}" />
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditCCode">Course Code <span class="adm-form-req">*</span></label>
              <input class="adm-input" id="admEditCCode" value="${ctx.escHtml(c.courseCode)}" style="text-transform:uppercase;" />
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditCCredits">Credits <span class="adm-form-req">*</span></label>
              <input class="adm-input" id="admEditCCredits" type="number" step="0.5" min="0" max="20" value="${c.credits}" />
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditCCat">Category <span class="adm-form-req">*</span></label>
              <select class="adm-select" id="admEditCCat">
                ${cats.map(cat => `<option value="${ctx.escHtml(cat.name)}" ${cat.name === c.category ? 'selected' : ''}>${ctx.escHtml(cat.name)}</option>`).join('')}
              </select>
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditCType">Course Type</label>
              <select class="adm-select" id="admEditCType">
                ${COURSE_TYPES.map(t => `<option value="${t}" ${t === c.courseType ? 'selected' : ''}>${t}</option>`).join('')}
              </select>
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditCStatus">Status</label>
              <select class="adm-select" id="admEditCStatus">
                <option value="active" ${c.status === 'active' ? 'selected' : ''}>Active</option>
                <option value="archived" ${c.status === 'archived' ? 'selected' : ''}>Archived</option>
              </select>
            </div>
            <div class="adm-form-group adm-form-group-full">
              <label class="adm-form-label" for="admEditCDesc">Description</label>
              <textarea class="adm-input adm-textarea" id="admEditCDesc" rows="3">${ctx.escHtml(c.description || '')}</textarea>
            </div>
          </div>
          <div id="admEditCourseErr" class="adm-banner" style="margin:0;"></div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.saveCourseEdit('${ctx.escHtml(c.id)}')">Save Changes</button>
        </div>
      `, 660);
    },
    async saveCourseEdit(id) {
      const payload = {
        courseName: document.getElementById('admEditCName')?.value || '',
        courseCode: document.getElementById('admEditCCode')?.value || '',
        credits: document.getElementById('admEditCCredits')?.value || '',
        category: document.getElementById('admEditCCat')?.value || '',
        courseType: document.getElementById('admEditCType')?.value || 'Theory',
        status: document.getElementById('admEditCStatus')?.value || 'active',
        description: document.getElementById('admEditCDesc')?.value || ''
      };
      const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/courses/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      if (!ok || !data.success) {
        const eb = document.getElementById('admEditCourseErr');
        if (eb) { eb.textContent = (data && data.message) || 'Update failed.'; eb.className = 'adm-banner show error'; }
        return;
      }
      closeMgmtModal();
      ctx.state.cmBanner = data.message;
      ctx.state.cmBannerType = 'success';
      await loadRoute('course-mgmt', ctx.state.cmTab || 'catalogue');
    },
    async toggleCourseArchive(id, op) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/courses/${encodeURIComponent(id)}/${op}`, {
        method: 'POST',
        body: '{}'
      });
      ctx.state.cmBanner = (data && data.message) || (ok ? 'Updated.' : 'Operation failed.');
      ctx.state.cmBannerType = ok ? 'success' : 'error';
      await loadRoute('course-mgmt', ctx.state.cmTab || 'catalogue');
    },
    openDeleteCourseModal(id, code, name) {
      openModalHtml(`
        <div class="adm-modal-header">
          <h3 style="color:#f87171;">Delete Course Permanently</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <p style="margin:0; font-size:13px;">
            You are about to permanently remove <code>${ctx.escHtml(code)}</code>${name ? ` (<strong>${ctx.escHtml(name)}</strong>)` : ''}.
          </p>
          <div class="adm-notice" style="margin:0;">
            Courses referenced by existing student academic records cannot be deleted and must be archived instead to preserve transcripts.
          </div>
          <div id="admDelCourseErr" class="adm-banner" style="margin:0;"></div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-danger-solid" onclick="window.SCFCAdminMgmt.deleteCourse('${ctx.escHtml(id)}', '${ctx.escHtml(code)}')">Confirm Delete</button>
        </div>
      `, 520);
    },
    async deleteCourse(id, code) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/courses/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      if (!ok || !data.success) {
        const eb = document.getElementById('admDelCourseErr');
        if (eb) {
          eb.textContent = (data && data.message) || `Cannot delete ${code}.`;
          eb.className = 'adm-banner show error';
          return;
        }
      }
      closeMgmtModal();
      ctx.state.cmBanner = (data && data.message) || (ok ? `Deleted ${code}.` : `Cannot delete ${code}.`);
      ctx.state.cmBannerType = ok ? 'success' : 'error';
      await loadRoute('course-mgmt', ctx.state.cmTab || 'catalogue');
    },
    async submitAddOpenElective() {
      const payload = {
        courseName: document.getElementById('admOeName')?.value || '',
        courseCode: document.getElementById('admOeCode')?.value || '',
        credits: document.getElementById('admOeCredits')?.value || '',
        description: document.getElementById('admOeDesc')?.value || ''
      };
      const { ok, data } = await ctx.adminFetch('/api/admin/course-management/open-electives', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      ctx.state.cmBanner = (data && data.message) || (ok ? 'Added.' : 'Failed.');
      ctx.state.cmBannerType = ok ? 'success' : 'error';
      await loadRoute('course-mgmt', 'open-electives');
    },
    filterOpenElectives(q, status) {
      ctx.state.cmOeQuery = { q: String(q || '').trim(), status: status || 'all' };
      loadRoute('course-mgmt', 'open-electives');
    },
    openEditOeModal(id) {
      const list = (ctx.state.cmOeData && ctx.state.cmOeData.openElectives) || [];
      const oe = list.find(x => x.id === id);
      if (!oe) return;
      openModalHtml(`
        <div class="adm-modal-header">
          <h3>Edit Open Elective: ${ctx.escHtml(oe.courseCode)}</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <div class="adm-form-grid">
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditOeName">Course Name <span class="adm-form-req">*</span></label>
              <input class="adm-input" id="admEditOeName" value="${ctx.escHtml(oe.courseName)}" />
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditOeCode">Course Code <span class="adm-form-req">*</span></label>
              <input class="adm-input" id="admEditOeCode" value="${ctx.escHtml(oe.courseCode)}" style="text-transform:uppercase;" />
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditOeCredits">Credits <span class="adm-form-req">*</span></label>
              <input class="adm-input" id="admEditOeCredits" type="number" step="0.5" min="0" max="20" value="${oe.credits}" />
            </div>
            <div class="adm-form-group adm-form-group-full">
              <label class="adm-form-label" for="admEditOeDesc">Description</label>
              <textarea class="adm-input adm-textarea" id="admEditOeDesc" rows="3">${ctx.escHtml(oe.description || '')}</textarea>
            </div>
          </div>
          <div id="admEditOeErr" class="adm-banner" style="margin:0;"></div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.saveOeEdit('${ctx.escHtml(oe.id)}')">Save Changes</button>
        </div>
      `, 620);
    },
    async saveOeEdit(id) {
      const payload = {
        courseName: document.getElementById('admEditOeName')?.value || '',
        courseCode: document.getElementById('admEditOeCode')?.value || '',
        credits: document.getElementById('admEditOeCredits')?.value || '',
        description: document.getElementById('admEditOeDesc')?.value || ''
      };
      const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/open-electives/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      if (!ok || !data.success) {
        const eb = document.getElementById('admEditOeErr');
        if (eb) { eb.textContent = (data && data.message) || 'Update failed.'; eb.className = 'adm-banner show error'; }
        return;
      }
      closeMgmtModal();
      ctx.state.cmBanner = data.message;
      ctx.state.cmBannerType = 'success';
      await loadRoute('course-mgmt', 'open-electives');
    },
    async toggleOeArchive(id, op) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/open-electives/${encodeURIComponent(id)}/${op}`, {
        method: 'POST',
        body: '{}'
      });
      ctx.state.cmBanner = (data && data.message) || (ok ? 'Updated.' : 'Failed.');
      ctx.state.cmBannerType = ok ? 'success' : 'error';
      await loadRoute('course-mgmt', 'open-electives');
    },
    async submitCreateCategory() {
      const payload = {
        name: document.getElementById('admCatName')?.value || '',
        requiredCredits: document.getElementById('admCatCredits')?.value || 0,
        description: document.getElementById('admCatDesc')?.value || ''
      };
      const { ok, data } = await ctx.adminFetch('/api/admin/course-management/categories', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      ctx.state.cmBanner = (data && data.message) || (ok ? 'Category created.' : 'Failed.');
      ctx.state.cmBannerType = ok ? 'success' : 'error';
      await loadRoute('course-mgmt', 'categories');
    },
    openEditCategoryModal(id) {
      const cats = (ctx.state.cmCategoriesData && ctx.state.cmCategoriesData.categories) || [];
      const cat = cats.find(c => c.id === id);
      if (!cat) return;
      openModalHtml(`
        <div class="adm-modal-header">
          <h3>Edit Category</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <div class="adm-form-grid">
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditCatName">Category Name <span class="adm-form-req">*</span></label>
              <input class="adm-input" id="admEditCatName" value="${ctx.escHtml(cat.name)}" />
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label" for="admEditCatCred">Target Credits</label>
              <input class="adm-input" id="admEditCatCred" type="number" min="0" max="100" value="${cat.requiredCredits}" />
            </div>
            <div class="adm-form-group adm-form-group-full">
              <label class="adm-form-label" for="admEditCatDesc">Description</label>
              <textarea class="adm-input adm-textarea" id="admEditCatDesc" rows="2">${ctx.escHtml(cat.description || '')}</textarea>
            </div>
          </div>
          <div id="admEditCatErr" class="adm-banner" style="margin:0;"></div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.saveCategoryEdit('${ctx.escHtml(cat.id)}')">Save Changes</button>
        </div>
      `, 580);
    },
    async saveCategoryEdit(id) {
      const payload = {
        name: document.getElementById('admEditCatName')?.value || '',
        requiredCredits: document.getElementById('admEditCatCred')?.value || 0,
        description: document.getElementById('admEditCatDesc')?.value || ''
      };
      const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/categories/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      if (!ok || !data.success) {
        const eb = document.getElementById('admEditCatErr');
        if (eb) { eb.textContent = (data && data.message) || 'Update failed.'; eb.className = 'adm-banner show error'; }
        return;
      }
      closeMgmtModal();
      ctx.state.cmBanner = data.message;
      ctx.state.cmBannerType = 'success';
      await loadRoute('course-mgmt', 'categories');
    },
    async toggleCategoryActive(id, isActive) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/categories/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ isActive: Boolean(isActive) })
      });
      ctx.state.cmBanner = (data && data.message) || (ok ? 'Updated.' : 'Failed.');
      ctx.state.cmBannerType = ok ? 'success' : 'error';
      await loadRoute('course-mgmt', 'categories');
    },
    openDeleteCategoryModal(id, name, courseCount) {
      openModalHtml(`
        <div class="adm-modal-header">
          <h3 style="color:#f87171;">Delete Course Category</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <p style="margin:0; font-size:13px;">Category: <strong>${ctx.escHtml(name)}</strong> (${courseCount} linked course(s))</p>
          <div class="adm-notice" style="margin:0;">Categories currently referenced by courses cannot be deleted until courses are reassigned or removed.</div>
          <div id="admDelCatErr" class="adm-banner" style="margin:0;"></div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-danger-solid" onclick="window.SCFCAdminMgmt.deleteCategory('${ctx.escHtml(id)}')">Confirm Delete</button>
        </div>
      `, 500);
    },
    async deleteCategory(id) {
      const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/categories/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      if (!ok || !data.success) {
        const eb = document.getElementById('admDelCatErr');
        if (eb) {
          eb.textContent = (data && data.message) || 'Cannot delete category.';
          eb.className = 'adm-banner show error';
          return;
        }
      }
      closeMgmtModal();
      ctx.state.cmBanner = (data && data.message) || (ok ? 'Category deleted.' : 'Cannot delete category.');
      ctx.state.cmBannerType = ok ? 'success' : 'error';
      await loadRoute('course-mgmt', 'categories');
    },
    openAssignCategoryCoursesModal(catId, catName) {
      const courses = (ctx.state.cmCatalogueData && ctx.state.cmCatalogueData.courses) || [];
      openModalHtml(`
        <div class="adm-modal-header">
          <h3>Assign Courses to "${ctx.escHtml(catName)}"</h3>
          <button type="button" class="adm-pill-btn" aria-label="Close" onclick="window.SCFCAdminMgmt.closeModal()">✕</button>
        </div>
        <div class="adm-modal-body">
          <div style="display:flex; flex-direction:column; gap:8px;">
            ${courses.length ? courses.map(c => `
              <label class="adm-checkbox-card">
                <input type="checkbox" class="adm-assign-cat-cb" value="${ctx.escHtml(c.id)}" ${c.category === catName ? 'checked disabled' : ''} />
                <span><code>${ctx.escHtml(c.courseCode)}</code> · ${ctx.escHtml(c.courseName)} <small style="color:var(--adm-muted);">(${ctx.escHtml(c.category)})</small></span>
              </label>
            `).join('') : `<div style="color:var(--adm-muted); font-size:13px;">No active courses available to assign.</div>`}
          </div>
        </div>
        <div class="adm-modal-footer">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminMgmt.closeModal()">Cancel</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminMgmt.submitAssignCategoryCourses('${ctx.escHtml(catId)}')">Assign Selected</button>
        </div>
      `, 620);
    },
    async submitAssignCategoryCourses(catId) {
      const courseIds = Array.from(document.querySelectorAll('.adm-assign-cat-cb:checked:not(:disabled)')).map(el => el.value);
      const { ok, data } = await ctx.adminFetch(`/api/admin/course-management/categories/${encodeURIComponent(catId)}/assign-courses`, {
        method: 'POST',
        body: JSON.stringify({ courseIds })
      });
      closeMgmtModal();
      ctx.state.cmBanner = (data && data.message) || (ok ? 'Assigned.' : 'Failed.');
      ctx.state.cmBannerType = ok ? 'success' : 'error';
      await loadRoute('course-mgmt', 'categories');
    },
    async toggleSemesterAssign(courseId, semester, action) {
      const { ok, data } = await ctx.adminFetch('/api/admin/course-management/semester-assignments', {
        method: 'POST',
        body: JSON.stringify({ courseId, semester, action })
      });
      ctx.state.cmBanner = (data && data.message) || (ok ? 'Updated.' : 'Failed.');
      ctx.state.cmBannerType = ok ? 'success' : 'error';
      await loadRoute('course-mgmt', 'semester-assignment');
    },
    closeModal: closeMgmtModal
  };

  global.SCFCAdminMgmt = mgmtApi;
})(window);
