/* =========================================================
   SCFC StudentOS — Integrated Admin Panel Client App
   Layouts: Website Monitoring, Student Monitoring,
   Communication Center, Individual Student Profiles
   ========================================================= */
(function (global) {
  'use strict';

  const NAV_STORAGE_KEY = 'scfc_admin_open_group';
  function getStoredNavGroup() {
    try {
      const saved = sessionStorage.getItem(NAV_STORAGE_KEY) || 'site';
      return saved === 'student-mgmt' ? 'student-monitoring' : saved;
    } catch (_) { return 'site'; }
  }
  function saveNavGroup(g) {
    try { sessionStorage.setItem(NAV_STORAGE_KEY, g || ''); } catch (_) { }
  }

  const state = {
    authenticated: false,
    configured: true,
    setupEndpointAvailable: false,
    locked: false,
    lockedUntil: null,
    session: null,
    csrfToken: '',
    route: 'login', // login | dashboard | site-monitoring | student-mgmt | course-mgmt | communications | academic | security
    siteTab: 'overview', // overview | server | api | email | oauth | errors | logs
    siteRange: '24h',
    openNavGroup: getStoredNavGroup(), // 'site' | 'students' | 'courses' | 'communications' | 'academic' | 'security' | ''
    smTab: 'all',
    cmTab: 'dashboard',
    acadTab: 'dashboard',
    secTab: 'admin-activity',
    sidebarCollapsed: false,
    mobileSidebarOpen: false,
    menuOpen: false,
    dashboardData: null,
    siteData: null,
    healthCheckBanner: '',
    apiFilter: { q: '', method: 'all', page: 1 },
    errorsFilter: { category: 'all', severity: 'all', q: '', from: '', to: '', page: 1 },
    errorsData: null,
    logsFilter: { source: 'system', category: 'all', severity: 'all', q: '', from: '', to: '', page: 1 },
    logsData: null,
    studentsQuery: { q: '', status: 'all', activeDays: 7, inactiveDays: 30, chartDays: 7, page: 1, limit: 15 },
    studentsData: null,
    selectedUsn: '',
    profileTab: 'overview',
    profileData: null,
    profileLoading: false,
    loginFilter: { q: '', status: 'all', from: '', to: '', page: 1, limit: 15 },
    activityFilter: { filter: 'all', page: 1, limit: 20 },
    commsTab: 'campaigns', // campaigns | notifications | history | delivery
    commsData: null,
    commsNotifications: [],
    commsPolicy: null,
    commsPreviewMode: 'dashboard', // dashboard | email
    commsDraft: {
      title: '',
      emailSubject: '',
      category: 'General Announcement',
      htmlContent: '',
      actionText: '',
      actionUrl: '',
      publishAt: '',
      expiresAt: '',
      attachmentName: '',
      attachmentUrl: '',
      audienceType: 'all',
      audienceSemester: 'all',
      audienceDepartment: 'all',
      selectedUsns: [],
      selectedStudentsMeta: [],
      channels: 'both',
      scheduleMode: 'immediate',
      scheduledDate: '',
      scheduledTime: '',
      timezone: 'Asia/Kolkata'
    },
    commsStudentSearchResults: [],
    commsBanner: '',
    commsBannerType: 'info',
    selectedCampaignDetail: null,
    historyFilter: { q: '', category: 'all', status: 'all', mode: 'all', page: 1 },
    errorBanner: ''
  };

  function escHtml(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizePreviewHtml(raw) {
    if (!raw) return '<p style="color:#64748b;">This is a preview of how your announcement will appear to students.</p>';
    const doc = new DOMParser().parseFromString(String(raw), 'text/html');
    doc.querySelectorAll('script, style, iframe, object, embed').forEach(el => el.remove());
    doc.querySelectorAll('*').forEach(el => {
      for (const attr of Array.from(el.attributes)) {
        if (attr.name.toLowerCase().startsWith('on') || String(attr.value).toLowerCase().includes('javascript:')) {
          el.removeAttribute(attr.name);
        }
      }
    });
    return doc.body.innerHTML || '';
  }

  function fmtDate(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  }

  function fmtShortDate(val) {
    if (!val) return 'Today';
    const d = new Date(val);
    if (isNaN(d.getTime())) return 'Today';
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function fmtRelative(val) {
    if (!val) return '—';
    const d = new Date(val);
    if (isNaN(d.getTime())) return '—';
    const diffMs = Date.now() - d.getTime();
    if (diffMs < 60000) return 'Just now';
    if (diffMs < 3600000) return `${Math.floor(diffMs / 60000)}m ago`;
    if (diffMs < 86400000) return `${Math.floor(diffMs / 3600000)}h ago`;
    const days = Math.floor(diffMs / 86400000);
    if (days === 1) return 'Yesterday';
    return `${days}d ago`;
  }

  function statusLabel(status) {
    switch (status) {
      case 'active': return 'Active';
      case 'less_active': return 'Less Active';
      case 'inactive': return 'Inactive';
      case 'never_logged_in': return 'Never Logged In';
      case 'partially_failed': return 'Partially Failed';
      default: return String(status || 'Unknown').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    }
  }

  function historicalNoticeHtml(trackingStartedAt) {
    const dt = trackingStartedAt ? fmtDate(trackingStartedAt) : 'implementation';
    return `<div class="adm-notice">Historical telemetry prior to <strong>${escHtml(dt)}</strong> was not recorded. Live tracking started on <strong>${escHtml(dt)}</strong>.</div>`;
  }

  async function adminFetch(url, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (state.csrfToken && options.method && !['GET', 'HEAD', 'OPTIONS'].includes(options.method.toUpperCase())) {
      headers['X-Admin-CSRF'] = state.csrfToken;
    }
    const resp = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers
    });
    let json = {};
    try {
      json = await resp.json();
    } catch (_) {
      json = { success: false, message: 'Unexpected server response.' };
    }
    if (resp.status === 401 && url !== '/api/admin/login' && url !== '/api/admin/status' && url !== '/api/admin/change-pin') {
      state.authenticated = false;
      state.session = null;
      state.csrfToken = '';
      navigate('/admin', { replace: true });
    }
    return { ok: resp.ok, status: resp.status, data: json };
  }

  function parseRouteFromLocation() {
    const p = (window.location.pathname || '/admin').replace(/\/+$/, '') || '/admin';
    const params = new URLSearchParams(window.location.search);

    if (p === '/admin') {
      state.route = state.authenticated ? 'dashboard' : 'login';
    } else if (p === '/admin/dashboard') {
      state.route = 'dashboard';
    } else if (p === '/admin/communications' || p.startsWith('/admin/communications/')) {
      state.route = 'communications';
      state.openNavGroup = 'communications';
      saveNavGroup('communications');
      const seg = p.slice('/admin/communications'.length).replace(/^\/+/, '');
      const tab = seg || params.get('tab') || 'campaigns';
      if (tab === 'compose') state.commsTab = 'campaigns';
      else if (tab === 'maintenance') state.commsTab = 'notifications';
      else if (['campaigns', 'notifications', 'history', 'delivery'].includes(tab)) state.commsTab = tab;
      else state.commsTab = 'campaigns';
    } else if (p === '/admin/site-monitoring' || p.startsWith('/admin/site-monitoring/')) {
      state.route = 'site-monitoring';
      state.openNavGroup = 'site';
      saveNavGroup('site');
      const seg = p.slice('/admin/site-monitoring'.length).replace(/^\/+/, '');
      const tab = seg || params.get('tab') || 'overview';
      state.siteTab = ['overview', 'server', 'api', 'email', 'oauth', 'auth', 'errors', 'logs'].includes(tab)
        ? (tab === 'auth' ? 'oauth' : tab)
        : 'overview';
    } else if (p === '/admin/student-monitoring/overview') {
      state.route = 'students';
      state.openNavGroup = 'student-monitoring';
      saveNavGroup('student-monitoring');
      if (params.has('q')) state.studentsQuery.q = params.get('q') || '';
      if (params.has('status')) state.studentsQuery.status = params.get('status') || 'all';
      if (params.has('page')) state.studentsQuery.page = Math.max(1, Number(params.get('page')) || 1);
    } else if (p === '/admin/students' || p === '/admin/students/all') {
      state.route = 'students';
      state.openNavGroup = 'student-monitoring';
      saveNavGroup('student-monitoring');
      if (params.has('q')) state.studentsQuery.q = params.get('q') || '';
      if (params.has('status')) state.studentsQuery.status = params.get('status') || 'all';
      if (params.has('page')) state.studentsQuery.page = Math.max(1, Number(params.get('page')) || 1);
    } else if (p === '/admin/students/deleted') {
      state.route = 'student-mgmt';
      state.smTab = 'deleted';
      state.openNavGroup = 'student-monitoring';
      saveNavGroup('student-monitoring');
    } else if (p === '/admin/students/activity') {
      state.route = 'student-mgmt';
      state.smTab = 'activity';
      state.openNavGroup = 'student-monitoring';
      saveNavGroup('student-monitoring');
    } else if (p.startsWith('/admin/students/')) {
      const usn = decodeURIComponent(p.slice('/admin/students/'.length)).trim().toUpperCase();
      state.route = 'student-profile';
      state.openNavGroup = 'student-monitoring';
      saveNavGroup('student-monitoring');
      if (state.selectedUsn !== usn) {
        state.loginFilter = { q: '', status: 'all', from: '', to: '', page: 1, limit: 15 };
        state.activityFilter = { filter: 'all', page: 1, limit: 20 };
      }
      state.selectedUsn = usn;
      const tab = params.get('tab');
      state.profileTab = ['overview', 'loginHistory', 'passwordHistory', 'activityTimeline', 'security', 'devices'].includes(tab)
        ? tab
        : 'overview';
    } else if (p === '/admin/student-management' || p.startsWith('/admin/student-management/')) {
      state.route = 'student-mgmt';
      state.openNavGroup = 'student-monitoring';
      saveNavGroup('student-monitoring');
      const rest = p.slice('/admin/student-management'.length).replace(/^\/+/, '');
      if (rest.startsWith('details/')) {
        state.smTab = 'details';
        state.smSelectedUsn = decodeURIComponent(rest.slice('details/'.length)).trim().toUpperCase();
      } else if (['all', 'details', 'suspension', 'activity', 'deleted'].includes(rest)) {
        state.smTab = rest;
        if (rest === 'details' && params.get('usn')) {
          state.smSelectedUsn = String(params.get('usn')).trim().toUpperCase();
        }
      } else {
        state.smTab = 'all';
      }
    } else if (p === '/admin/course-management' || p.startsWith('/admin/course-management/')) {
      state.route = 'course-mgmt';
      state.openNavGroup = 'courses';
      saveNavGroup('courses');
      const seg = p.slice('/admin/course-management'.length).replace(/^\/+/, '');
      state.cmTab = ['dashboard', 'catalogue', 'add', 'open-electives', 'categories', 'semester-assignment', 'archived'].includes(seg)
        ? seg
        : 'dashboard';
    } else if (p === '/admin/academic' || p.startsWith('/admin/academic/')) {
      state.route = 'academic';
      state.openNavGroup = 'academic';
      saveNavGroup('academic');
      const seg = p.slice('/admin/academic'.length).replace(/^\/+/, '');
      state.acadTab = ['dashboard', 'calendar', 'holidays', 'exams', 'timetable', 'semesters'].includes(seg)
        ? seg
        : 'dashboard';
    } else if (p === '/admin/security' || p.startsWith('/admin/security/')) {
      state.route = 'security';
      state.openNavGroup = 'security';
      saveNavGroup('security');
      const seg = p.slice('/admin/security'.length).replace(/^\/+/, '');
      state.secTab = ['admin-activity', 'security-events', 'login-attempts', 'rate-limits', 'audit-history'].includes(seg)
        ? seg
        : 'admin-activity';
    } else {
      state.route = state.authenticated ? 'dashboard' : 'login';
    }
  }

  function navigate(path, { replace = false } = {}) {
    const prevRoute = state.route;
    if (window.location.pathname + window.location.search !== path) {
      if (replace) window.history.replaceState({}, '', path);
      else window.history.pushState({}, '', path);
    }
    state.mobileSidebarOpen = false;
    state.menuOpen = false;
    parseRouteFromLocation();
    if (!state.authenticated && state.route !== 'login') {
      window.history.replaceState({}, '', '/admin');
      state.route = 'login';
    }
    render();
    if (prevRoute !== state.route) {
      window.scrollTo(0, 0);
    }
    loadRouteData();
  }

  async function init() {
    window.addEventListener('popstate', () => {
      parseRouteFromLocation();
      if (!state.authenticated && state.route !== 'login') {
        state.route = 'login';
      }
      render();
      loadRouteData();
    });

    document.addEventListener('click', (e) => {
      if (state.menuOpen && !e.target.closest('.adm-dropdown-wrap')) {
        state.menuOpen = false;
        const menu = document.getElementById('admUserMenu');
        if (menu) menu.classList.remove('open');
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (state.mobileSidebarOpen) {
          state.mobileSidebarOpen = false;
          render();
        } else if (state.menuOpen) {
          state.menuOpen = false;
          const menu = document.getElementById('admUserMenu');
          if (menu) menu.classList.remove('open');
        }
      }
    });

    window.addEventListener('resize', () => {
      if (window.innerWidth > 1023 && state.mobileSidebarOpen) {
        state.mobileSidebarOpen = false;
        document.documentElement.classList.remove('adm-drawer-open');
        render();
      }
    });

    const { ok, data } = await adminFetch('/api/admin/status');
    if (ok && data) {
      state.configured = Boolean(data.configured);
      state.setupEndpointAvailable = Boolean(data.setupEndpointAvailable);
      state.locked = Boolean(data.locked);
      state.lockedUntil = data.lockedUntil || null;
      state.authenticated = Boolean(data.authenticated);
      state.session = data.session || null;
      state.csrfToken = (data.session && data.session.csrfToken) || '';
    }

    parseRouteFromLocation();
    if (state.authenticated && (window.location.pathname === '/admin' || window.location.pathname === '/admin/')) {
      window.history.replaceState({}, '', '/admin/dashboard');
      state.route = 'dashboard';
    } else if (!state.authenticated && window.location.pathname !== '/admin') {
      window.history.replaceState({}, '', '/admin');
      state.route = 'login';
    }

    const sectionCtx = { state, adminFetch, render, navigate, escHtml, fmtDate, fmtRelative };
    if (window.SCFCAdminMgmt && typeof window.SCFCAdminMgmt.init === 'function') {
      window.SCFCAdminMgmt.init(sectionCtx);
    }
    if (window.SCFCAdminSections && typeof window.SCFCAdminSections.init === 'function') {
      window.SCFCAdminSections.init(sectionCtx);
    }
    render();
    if (state.authenticated) {
      await loadRouteData();
    }
  }

  async function loadRouteData() {
    if (!state.authenticated) return;
    state.errorBanner = '';
    const sectionCtx = { state, adminFetch, render, navigate, escHtml, fmtDate, fmtRelative };
    if (state.route === 'dashboard') {
      const { ok, data } = await adminFetch(`/api/admin/dashboard?activeDays=${state.studentsQuery.activeDays}&inactiveDays=${state.studentsQuery.inactiveDays}`);
      if (ok && data.success) state.dashboardData = data;
      else state.errorBanner = (data && data.message) || 'Failed to load dashboard overview.';
      render();
    } else if (state.route === 'site-monitoring') {
      await loadSiteMonitoringData();
    } else if (state.route === 'students') {
      await loadStudentsData();
    } else if (state.route === 'student-profile' && state.selectedUsn) {
      await loadStudentProfileData(state.selectedUsn);
    } else if (state.route === 'communications') {
      await loadCommunicationsData();
    } else if (state.route === 'student-mgmt' && window.SCFCAdminMgmt) {
      window.SCFCAdminMgmt.init(sectionCtx);
      await window.SCFCAdminMgmt.loadRoute('student-mgmt', state.smTab || 'all');
    } else if (state.route === 'course-mgmt' && window.SCFCAdminMgmt) {
      window.SCFCAdminMgmt.init(sectionCtx);
      await window.SCFCAdminMgmt.loadRoute('course-mgmt', state.cmTab || 'dashboard');
    } else if (state.route === 'academic' && window.SCFCAdminSections) {
      window.SCFCAdminSections.init(sectionCtx);
      await window.SCFCAdminSections.loadRoute('academic', state.acadTab || 'dashboard');
    } else if (state.route === 'security' && window.SCFCAdminSections) {
      window.SCFCAdminSections.init(sectionCtx);
      await window.SCFCAdminSections.loadRoute('security', state.secTab || 'admin-activity');
    }
  }

  async function loadSiteMonitoringData() {
    if (state.siteTab === 'errors') {
      const f = state.errorsFilter;
      const qs = new URLSearchParams({
        category: f.category, severity: f.severity, q: f.q, from: f.from, to: f.to, page: String(f.page), limit: '20'
      });
      const { ok, data } = await adminFetch(`/api/admin/errors?${qs.toString()}`);
      if (ok && data.success) state.errorsData = data;
      else state.errorBanner = (data && data.message) || 'Failed to load error logs.';
    } else if (state.siteTab === 'logs') {
      const f = state.logsFilter;
      const qs = new URLSearchParams({
        source: f.source, category: f.category, severity: f.severity, q: f.q, from: f.from, to: f.to, page: String(f.page), limit: '25'
      });
      const { ok, data } = await adminFetch(`/api/admin/logs?${qs.toString()}`);
      if (ok && data.success) state.logsData = data;
      else state.errorBanner = (data && data.message) || 'Failed to load system logs.';
    } else {
      const { ok, data } = await adminFetch(`/api/admin/site-monitoring?range=${encodeURIComponent(state.siteRange)}`);
      if (ok && data.success) state.siteData = data;
      else state.errorBanner = (data && data.message) || 'Failed to load site monitoring metrics.';
    }
    render();
  }

  async function loadStudentsData() {
    const q = state.studentsQuery;
    const qs = new URLSearchParams({
      q: q.q, status: q.status, activeDays: String(q.activeDays), inactiveDays: String(q.inactiveDays), chartDays: String(q.chartDays), page: String(q.page), limit: String(q.limit)
    });
    const { ok, data } = await adminFetch(`/api/admin/students?${qs.toString()}`);
    if (ok && data.success) state.studentsData = data;
    else state.errorBanner = (data && data.message) || 'Failed to load students list.';
    render();
  }

  async function loadStudentProfileData(usn) {
    state.profileLoading = true;
    render();
    const lf = state.loginFilter || { q: '', status: 'all', from: '', to: '', page: 1, limit: 15 };
    const af = state.activityFilter || { filter: 'all', page: 1, limit: 20 };
    const qs = new URLSearchParams({
      activeDays: String(state.studentsQuery.activeDays),
      inactiveDays: String(state.studentsQuery.inactiveDays),
      loginPage: String(lf.page || 1),
      loginLimit: String(lf.limit || 15),
      loginStatus: lf.status || 'all',
      loginQ: lf.q || '',
      loginFrom: lf.from || '',
      loginTo: lf.to || '',
      actPage: String(af.page || 1),
      actLimit: String(af.limit || 20),
      actFilter: af.filter || 'all'
    });
    const { ok, data } = await adminFetch(`/api/admin/students/${encodeURIComponent(usn)}?${qs.toString()}`);
    state.profileLoading = false;
    if (ok && data.success) state.profileData = data.profile;
    else state.errorBanner = (data && data.message) || `Failed to load student profile for ${usn}.`;
    render();
  }

  async function loadCommunicationsData() {
    const hf = state.historyFilter;
    const qs = new URLSearchParams({
      q: hf.q, category: hf.category, status: hf.status, mode: hf.mode, page: String(hf.page), limit: '12'
    });
    const [{ ok, data }, notifRes] = await Promise.all([
      adminFetch(`/api/admin/communications/overview?${qs.toString()}`),
      adminFetch('/api/admin/communications/notifications')
    ]);
    if (ok && data.success) {
      state.commsData = data;
      state.commsPolicy = data.capability || { liveEmailCapable: false, gmailReady: false };
      if (state.commsDraft.selectedUsns.length > 0 && data.audienceCounts) {
        data.audienceCounts.selected = state.commsDraft.selectedUsns.length;
      }
    } else {
      state.errorBanner = (data && data.message) || 'Failed to load Communication Center.';
    }
    if (notifRes && notifRes.ok && notifRes.data && notifRes.data.success) {
      state.commsNotifications = notifRes.data.notifications || [];
    }
    render();
  }

  function toggleTheme() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (isDark) {
      document.documentElement.removeAttribute('data-theme');
      localStorage.setItem('scfc_theme', 'light');
    } else {
      document.documentElement.setAttribute('data-theme', 'dark');
      localStorage.setItem('scfc_theme', 'dark');
    }
    render();
  }

  /* =========================================================
     PIN LOGIN SCREEN
  ========================================================= */
  function renderLoginScreen() {
    const root = document.getElementById('scfcAdminRoot');
    if (!root) return;

    const lockText = state.locked && state.lockedUntil
      ? `Admin access is temporarily locked until ${fmtDate(state.lockedUntil)}.`
      : '';

    root.innerHTML = `
      <div class="adm-login-wrap">
        <div class="adm-login-card">
          <div class="adm-shield-badge">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
              <path d="M9 12l2 2 4-4"/>
            </svg>
          </div>
          <h1 class="adm-login-title">SCFC StudentOS Admin</h1>
          <p class="adm-login-sub">${state.configured
        ? 'Enter your 4-digit Administrator PIN to unlock monitoring &amp; communications.'
        : 'Administrator PIN has not been initialized on this database yet.'}</p>

          <div id="admLoginBanner" class="adm-banner ${lockText ? 'show warn' : ''}">${escHtml(lockText)}</div>

          ${state.configured ? `
            <form id="admPinForm" onsubmit="return false;">
              <div class="adm-pin-boxes">
                <input class="adm-pin-digit" type="password" inputmode="numeric" maxlength="1" pattern="[0-9]*" autocomplete="off" data-pin-idx="0" aria-label="PIN digit 1" />
                <input class="adm-pin-digit" type="password" inputmode="numeric" maxlength="1" pattern="[0-9]*" autocomplete="off" data-pin-idx="1" aria-label="PIN digit 2" />
                <input class="adm-pin-digit" type="password" inputmode="numeric" maxlength="1" pattern="[0-9]*" autocomplete="off" data-pin-idx="2" aria-label="PIN digit 3" />
                <input class="adm-pin-digit" type="password" inputmode="numeric" maxlength="1" pattern="[0-9]*" autocomplete="off" data-pin-idx="3" aria-label="PIN digit 4" />
              </div>
              <div style="margin-bottom:16px;">
                <label style="font-size:12px; color:var(--adm-muted); cursor:pointer; display:inline-flex; align-items:center; gap:6px;">
                  <input type="checkbox" id="admShowPinToggle" /> Show PIN digits
                </label>
              </div>
              <button type="submit" id="admUnlockBtn" class="adm-btn-violet" style="width:100%; justify-content:center; padding:12px 18px; font-size:14.5px;">
                Unlock Admin Panel
              </button>
            </form>
          ` : (state.setupEndpointAvailable ? `
            <form id="admSetupForm" onsubmit="return false;" style="text-align:left; display:flex; flex-direction:column; gap:10px;">
              <div>
                <label style="font-size:12px; color:var(--adm-muted); display:block; margin-bottom:4px;">Server Setup Secret</label>
                <input class="adm-input" type="password" id="admSetupSecret" style="width:100%;" placeholder="ADMIN_SETUP_SECRET" required />
              </div>
              <div>
                <label style="font-size:12px; color:var(--adm-muted); display:block; margin-bottom:4px;">New 4-Digit PIN</label>
                <input class="adm-input" type="password" inputmode="numeric" maxlength="4" id="admSetupPin" style="width:100%;" placeholder="4 digits" required />
              </div>
              <div>
                <label style="font-size:12px; color:var(--adm-muted); display:block; margin-bottom:4px;">Confirm 4-Digit PIN</label>
                <input class="adm-input" type="password" inputmode="numeric" maxlength="4" id="admSetupConfirmPin" style="width:100%;" placeholder="Confirm 4 digits" required />
              </div>
              <button type="submit" id="admSetupSubmitBtn" class="adm-btn-violet" style="width:100%; justify-content:center; padding:11px; margin-top:4px;">
                Initialize Admin PIN
              </button>
            </form>
          ` : `
            <div class="adm-notice" style="text-align:left;">
              Run the one-time server CLI setup command to initialize the 4-digit Admin PIN:<br/>
              <code style="display:block; margin-top:8px; padding:8px 10px; border-radius:8px; background:rgba(0,0,0,0.3);">node scripts/setup-admin-pin.js</code>
            </div>
          `)}

          <div style="margin-top:20px; padding-top:14px; border-top:1px solid var(--adm-border); display:flex; justify-content:space-between; align-items:center; font-size:12px; color:var(--adm-muted);">
            <a href="/" style="color:var(--adm-muted); text-decoration:none;">← Student Portal</a>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.toggleTheme()">Toggle Theme</button>
          </div>
        </div>
      </div>
    `;

    wireLoginInteractions();
  }

  function wireLoginInteractions() {
    const boxes = Array.from(document.querySelectorAll('.adm-pin-digit'));
    const showToggle = document.getElementById('admShowPinToggle');
    if (showToggle) {
      showToggle.addEventListener('change', () => {
        boxes.forEach(b => { b.type = showToggle.checked ? 'text' : 'password'; });
      });
    }

    boxes.forEach((box, idx) => {
      box.addEventListener('input', () => {
        box.value = box.value.replace(/\D/g, '').slice(0, 1);
        if (box.value && idx < boxes.length - 1) boxes[idx + 1].focus();
      });
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !box.value && idx > 0) boxes[idx - 1].focus();
      });
      box.addEventListener('paste', (e) => {
        const text = (e.clipboardData || window.clipboardData).getData('text') || '';
        const digits = text.replace(/\D/g, '').slice(0, 4);
        if (digits.length === 4) {
          e.preventDefault();
          digits.split('').forEach((d, i) => { if (boxes[i]) boxes[i].value = d; });
          boxes[3].focus();
        }
      });
    });

    if (boxes[0]) boxes[0].focus();

    const form = document.getElementById('admPinForm');
    if (form) {
      form.addEventListener('submit', async () => {
        const pin = boxes.map(b => b.value).join('');
        const banner = document.getElementById('admLoginBanner');
        const btn = document.getElementById('admUnlockBtn');
        if (!/^\d{4}$/.test(pin)) {
          banner.textContent = 'Please enter all 4 numeric digits.';
          banner.className = 'adm-banner show error';
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Verifying PIN...';
        const { ok, data } = await adminFetch('/api/admin/login', {
          method: 'POST',
          body: JSON.stringify({ pin })
        });
        btn.disabled = false;
        btn.textContent = 'Unlock Admin Panel';

        if (!ok || !data.success) {
          boxes.forEach(b => { b.value = ''; });
          if (boxes[0]) boxes[0].focus();
          banner.textContent = (data && data.message) || 'Invalid PIN.';
          banner.className = `adm-banner show ${data && data.locked ? 'warn' : 'error'}`;
          return;
        }

        state.authenticated = true;
        state.session = data.session;
        state.csrfToken = (data.session && data.session.csrfToken) || '';
        navigate('/admin/dashboard', { replace: true });
      });
    }

    const setupForm = document.getElementById('admSetupForm');
    if (setupForm) {
      setupForm.addEventListener('submit', async () => {
        const setupSecret = document.getElementById('admSetupSecret').value;
        const pin = document.getElementById('admSetupPin').value.trim();
        const confirmPin = document.getElementById('admSetupConfirmPin').value.trim();
        const banner = document.getElementById('admLoginBanner');
        const btn = document.getElementById('admSetupSubmitBtn');
        btn.disabled = true;
        const { ok, data } = await adminFetch('/api/admin/setup', {
          method: 'POST',
          body: JSON.stringify({ setupSecret, pin, confirmPin })
        });
        btn.disabled = false;
        if (!ok || !data.success) {
          banner.textContent = (data && data.message) || 'Setup failed.';
          banner.className = 'adm-banner show error';
          return;
        }
        state.configured = true;
        renderLoginScreen();
        const b = document.getElementById('admLoginBanner');
        if (b) {
          b.textContent = 'Admin PIN initialized! Enter your 4-digit PIN to unlock.';
          b.className = 'adm-banner show success';
        }
      });
    }
  }

  /* =========================================================
     SHARED SHELL, UNIFIED 7-SECTION SIDEBAR, BREADCRUMBS & TOPBAR
  ========================================================= */
  function renderPageMeta() {
    if (state.route === 'site-monitoring') {
      return { title: 'Site Monitoring', sub: 'Real-time insights into SCFC StudentOS infrastructure, APIs, Email & OAuth' };
    }
    if (state.route === 'students') {
      return { title: 'Student Monitoring', sub: 'Monitor student activity, engagement charts, and student directory' };
    }
    if (state.route === 'student-profile') {
      return { title: `Student Profile — ${state.selectedUsn}`, sub: 'Isolated student diagnostics, telemetry history & account actions' };
    }
    if (state.route === 'student-mgmt') {
      if (state.smTab === 'details' && state.smSelectedUsn) {
        return { title: `Student Details — ${state.smSelectedUsn}`, sub: 'Student diagnostics, suspension & recovery actions' };
      }
      if (state.smTab === 'deleted') {
        return { title: 'Deleted Students (7-Day Recovery)', sub: 'Restore soft-deleted student accounts within 7 days or purge expired accounts' };
      }
      if (state.smTab === 'activity') {
        return { title: 'Student Activity', sub: 'Audit student logins, academic edits, password resets & account events' };
      }
      return { title: 'Student Monitoring', sub: 'Monitor student accounts, suspensions & recovery lifecycle' };
    }
    if (state.route === 'course-mgmt') {
      return { title: 'Course Management', sub: 'Manage shared courses, categories, Open Electives, semesters, and archives' };
    }
    if (state.route === 'communications') {
      return { title: 'Communication Center', sub: 'Email campaigns, website notifications, delivery status & communication history' };
    }
    if (state.route === 'academic') {
      return { title: 'Academic Management', sub: 'Central academic calendar, holidays, exams, teaching timetables & semesters' };
    }
    if (state.route === 'security') {
      return { title: 'Security & Administration', sub: 'Admin activity logs, security events, login attempts & rate-limit enforcement' };
    }
    return { title: 'Admin Dashboard', sub: 'Monitor • Manage • Ensure a Better Student Experience' };
  }

  function renderBreadcrumbs() {
    const parts = [{ label: 'Admin Panel', path: '/admin/dashboard' }];
    if (state.route === 'dashboard') {
      parts.push({ label: 'Dashboard' });
    } else if (state.route === 'site-monitoring') {
      parts.push({ label: 'Site Monitoring', path: '/admin/site-monitoring/overview' });
      const labels = {
        overview: 'Website Overview', server: 'Server & Database', api: 'API Monitoring',
        email: 'Email Service', oauth: 'OAuth & Authentication', errors: 'Errors & Failures', logs: 'System Logs'
      };
      parts.push({ label: labels[state.siteTab] || 'Website Overview' });
    } else if (state.route === 'students') {
      parts.push({ label: 'Student Monitoring', path: '/admin/student-monitoring/overview' });
      parts.push({ label: window.location.pathname.includes('/students') ? 'All Students' : 'Overview' });
    } else if (state.route === 'student-profile') {
      parts.push({ label: 'Student Monitoring', path: '/admin/student-monitoring/overview' });
      parts.push({ label: 'All Students', path: '/admin/students' });
      parts.push({ label: `Profile (${state.selectedUsn})` });
    } else if (state.route === 'student-mgmt') {
      parts.push({ label: 'Student Monitoring', path: '/admin/student-monitoring/overview' });
      if (state.smTab === 'deleted') {
        parts.push({ label: 'Deleted Students' });
      } else if (state.smTab === 'details' && state.smSelectedUsn) {
        parts.push({ label: 'All Students', path: '/admin/students' });
        parts.push({ label: `Profile (${state.smSelectedUsn})` });
      } else if (state.smTab === 'activity') {
        parts.push({ label: 'Student Activity' });
      } else if (state.smTab === 'suspension') {
        parts.push({ label: 'Account Suspension' });
      } else {
        parts.push({ label: 'All Students' });
      }
    } else if (state.route === 'course-mgmt') {
      parts.push({ label: 'Course Management', path: '/admin/course-management/dashboard' });
      const labels = {
        dashboard: 'Course Dashboard', catalogue: 'Course Catalogue', add: 'Add Course',
        'open-electives': 'Open Electives', categories: 'Course Categories',
        'semester-assignment': 'Semester Assignments', archived: 'Archived Courses'
      };
      parts.push({ label: labels[state.cmTab] || 'Course Dashboard' });
    } else if (state.route === 'communications') {
      parts.push({ label: 'Communication Center', path: '/admin/communications/campaigns' });
      const labels = {
        campaigns: 'Email Campaigns', notifications: 'Website Notifications',
        history: 'Campaign History', delivery: 'Delivery Status'
      };
      parts.push({ label: labels[state.commsTab] || 'Email Campaigns' });
    } else if (state.route === 'academic') {
      parts.push({ label: 'Academic Management', path: '/admin/academic/dashboard' });
      const labels = {
        dashboard: 'Academic Dashboard', calendar: 'Academic Calendar',
        holidays: 'Holiday Management', exams: 'Examination Schedule',
        timetable: 'Timetable Management', semesters: 'Semester Management'
      };
      parts.push({ label: labels[state.acadTab] || 'Academic Dashboard' });
    } else if (state.route === 'security') {
      parts.push({ label: 'Security & Administration', path: '/admin/security/admin-activity' });
      const labels = {
        'admin-activity': 'Admin Activity Logs', 'security-events': 'Security Events',
        'login-attempts': 'Login Attempts', 'rate-limits': 'Rate Limit Monitoring',
        'audit-history': 'Administrative Audit History'
      };
      parts.push({ label: labels[state.secTab] || 'Admin Activity Logs' });
    }

    return `
      <nav class="adm-breadcrumb" aria-label="Breadcrumb">
        ${parts.map((pt, idx) => {
      const isLast = idx === parts.length - 1;
      const sep = idx > 0 ? '<span style="opacity:0.45;">/</span>' : '';
      return isLast || !pt.path
        ? `${sep}<span class="adm-breadcrumb-cur">${escHtml(pt.label)}</span>`
        : `${sep}<button type="button" class="adm-breadcrumb-link" onclick="window.SCFCAdminApp.navigate('${escHtml(pt.path)}')">${escHtml(pt.label)}</button>`;
    }).join('')}
      </nav>
    `;
  }

  function render() {
    const root = document.getElementById('scfcAdminRoot');
    if (!root) return;

    if (!state.authenticated || state.route === 'login') {
      document.documentElement.classList.remove('adm-drawer-open');
      renderLoginScreen();
      return;
    }

    document.documentElement.classList.toggle('adm-drawer-open', Boolean(state.mobileSidebarOpen && window.innerWidth <= 1023));

    const meta = renderPageMeta();
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';

    const navGroups = [
      {
        key: 'site',
        label: 'Site Monitoring',
        active: state.route === 'site-monitoring',
        icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
        items: [
          { id: 'overview', label: 'Website Overview', path: '/admin/site-monitoring/overview' },
          { id: 'server', label: 'Server & Database', path: '/admin/site-monitoring/server' },
          { id: 'api', label: 'API Monitoring', path: '/admin/site-monitoring/api' },
          { id: 'email', label: 'Email Service', path: '/admin/site-monitoring/email' },
          { id: 'oauth', label: 'OAuth & Authentication', path: '/admin/site-monitoring/auth' },
          { id: 'errors', label: 'Errors & Failures', path: '/admin/site-monitoring/errors' },
          { id: 'logs', label: 'System Logs', path: '/admin/site-monitoring/logs' }
        ],
        isItemActive: (it) => state.route === 'site-monitoring' && state.siteTab === it.id
      },
      {
        key: 'student-monitoring',
        label: 'Student Monitoring',
        active: state.route === 'students' || state.route === 'student-profile' || state.route === 'student-mgmt',
        icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
        items: [
          { id: 'overview', label: 'Overview', path: '/admin/student-monitoring/overview' },
          { id: 'all', label: 'All Students', path: '/admin/students' },
          { id: 'deleted', label: 'Deleted Students', path: '/admin/students/deleted' }
        ],
        isItemActive: (it) => {
          if (it.id === 'deleted') return state.route === 'student-mgmt' && state.smTab === 'deleted';
          if (it.id === 'overview') return state.route === 'students' && window.location.pathname.includes('/student-monitoring/');
          return (state.route === 'students' && !window.location.pathname.includes('/student-monitoring/')) ||
            state.route === 'student-profile' ||
            (state.route === 'student-mgmt' && state.smTab !== 'deleted');
        }
      },
      {
        key: 'courses',
        label: 'Course Management',
        active: state.route === 'course-mgmt',
        icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
        items: [
          { id: 'dashboard', label: 'Course Dashboard', path: '/admin/course-management/dashboard' },
          { id: 'catalogue', label: 'Course Catalogue', path: '/admin/course-management/catalogue' },
          { id: 'open-electives', label: 'Open Electives', path: '/admin/course-management/open-electives' },
          { id: 'categories', label: 'Course Categories', path: '/admin/course-management/categories' },
          { id: 'semester-assignment', label: 'Semester Assignments', path: '/admin/course-management/semester-assignment' },
          { id: 'archived', label: 'Archived Courses', path: '/admin/course-management/archived' }
        ],
        isItemActive: (it) => state.route === 'course-mgmt' && state.cmTab === it.id
      },
      {
        key: 'communications',
        label: 'Communication Center',
        active: state.route === 'communications',
        icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>',
        items: [
          { id: 'campaigns', label: 'Email Campaigns', path: '/admin/communications/campaigns' },
          { id: 'notifications', label: 'Website Notifications', path: '/admin/communications/notifications' },
          { id: 'history', label: 'Campaign History', path: '/admin/communications/history' },
          { id: 'delivery', label: 'Delivery Status', path: '/admin/communications/delivery' }
        ],
        isItemActive: (it) => state.route === 'communications' && state.commsTab === it.id
      },
      {
        key: 'academic',
        label: 'Academic Management',
        active: state.route === 'academic',
        icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
        items: [
          { id: 'dashboard', label: 'Academic Dashboard', path: '/admin/academic/dashboard' },
          { id: 'calendar', label: 'Academic Calendar', path: '/admin/academic/calendar' },
          { id: 'holidays', label: 'Holiday Management', path: '/admin/academic/holidays' },
          { id: 'exams', label: 'Examination Schedule', path: '/admin/academic/exams' },
          { id: 'timetable', label: 'Timetable Management', path: '/admin/academic/timetable' },
          { id: 'semesters', label: 'Semester Management', path: '/admin/academic/semesters' }
        ],
        isItemActive: (it) => state.route === 'academic' && state.acadTab === it.id
      },
      {
        key: 'security',
        label: 'Security & Administration',
        active: state.route === 'security',
        icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
        items: [
          { id: 'admin-activity', label: 'Admin Activity Logs', path: '/admin/security/admin-activity' },
          { id: 'security-events', label: 'Security Events', path: '/admin/security/security-events' },
          { id: 'login-attempts', label: 'Login Attempts', path: '/admin/security/login-attempts' },
          { id: 'rate-limits', label: 'Rate Limit Monitoring', path: '/admin/security/rate-limits' },
          { id: 'audit-history', label: 'Administrative Audit History', path: '/admin/security/audit-history' }
        ],
        isItemActive: (it) => state.route === 'security' && state.secTab === it.id
      }
    ];

    root.innerHTML = `
      <div class="adm-shell ${state.sidebarCollapsed ? 'sidebar-collapsed' : ''} ${state.mobileSidebarOpen ? 'mobile-open' : ''}">
        <div class="adm-mobile-backdrop" onclick="window.SCFCAdminApp.closeMobileSidebar()"></div>

        <aside class="adm-sidebar" aria-label="Admin Navigation">
          <div class="adm-brand" onclick="window.SCFCAdminApp.navigate('/admin/dashboard')" title="Admin Dashboard Overview">
            <div class="adm-brand-mark">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <path d="M12 2L2 7L12 12L22 7L12 2Z" stroke="white" stroke-width="1.8" stroke-linejoin="round" />
                <path d="M2 17L12 22L22 17" stroke="white" stroke-width="1.8" stroke-linejoin="round" />
                <path d="M2 12L12 17L22 12" stroke="white" stroke-width="1.8" stroke-linejoin="round" />
              </svg>
            </div>
            <div class="adm-brand-txt">
              <b>SCFC StudentOS</b>
              <span>Admin Panel</span>
            </div>
            <button type="button" class="adm-sidebar-close" aria-label="Close Navigation"
              onclick="event.stopPropagation(); window.SCFCAdminApp.closeMobileSidebar()">✕</button>
          </div>

          <!-- 1. TOP-LEVEL STANDALONE DASHBOARD -->
          <div class="adm-nav-group">
            <button type="button" class="adm-nav-parent ${state.route === 'dashboard' ? 'active' : ''}"
              onclick="window.SCFCAdminApp.navigate('/admin/dashboard')">
              <span class="adm-nav-parent-left">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <rect x="3" y="3" width="7" height="9" rx="1"/>
                  <rect x="14" y="3" width="7" height="5" rx="1"/>
                  <rect x="14" y="12" width="7" height="9" rx="1"/>
                  <rect x="3" y="16" width="7" height="5" rx="1"/>
                </svg>
                <span>Dashboard</span>
              </span>
            </button>
          </div>

          <!-- 2–7. SINGLE-ACTIVE COLLAPSIBLE SECTIONS -->
          ${navGroups.map(grp => {
      const isOpen = state.openNavGroup === grp.key;
      return `
              <div class="adm-nav-group">
                <button type="button" class="adm-nav-parent ${grp.active ? 'active' : ''}"
                  aria-expanded="${isOpen ? 'true' : 'false'}"
                  onclick="window.SCFCAdminApp.toggleNavGroup('${grp.key}')">
                  <span class="adm-nav-parent-left">
                    ${grp.icon}
                    <span>${escHtml(grp.label)}</span>
                  </span>
                  <span style="font-size:11px;">${isOpen ? '▾' : '▸'}</span>
                </button>
                <div class="adm-subnav ${isOpen ? '' : 'collapsed'}">
                  ${grp.items.map(item => `
                    <button type="button" class="adm-subnav-item ${grp.isItemActive(item) ? 'active' : ''}"
                      onclick="window.SCFCAdminApp.navigate('${item.path}')">
                      <span>•</span>
                      <span>${escHtml(item.label)}</span>
                    </button>
                  `).join('')}
                </div>
              </div>
            `;
    }).join('')}

          <div class="adm-sidebar-foot">
            <div>© 2026 SCFC StudentOS</div>
            <div>Session expires: ${escHtml(fmtDate(state.session && state.session.expiresAt))}</div>
          </div>
        </aside>

        <main class="adm-main">
          <header class="adm-topbar">
            <div class="adm-topbar-left">
              <button type="button" class="adm-pill-btn adm-sidebar-toggle" style="padding:7px 10px;" title="Toggle Navigation" aria-label="Toggle Navigation" aria-expanded="${state.mobileSidebarOpen ? 'true' : 'false'}" onclick="window.SCFCAdminApp.toggleSidebar()">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <line x1="3" y1="6" x2="21" y2="6"/>
                  <line x1="3" y1="12" x2="21" y2="12"/>
                  <line x1="3" y1="18" x2="21" y2="18"/>
                </svg>
              </button>
              <div class="adm-topbar-heading">
                <h1 class="adm-topbar-title">${escHtml(meta.title)}</h1>
                <p class="adm-topbar-sub">${escHtml(meta.sub)}</p>
              </div>
            </div>

            <div class="adm-topbar-right">
              <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.loadRouteData()">↻ Refresh</button>
              <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.toggleTheme()">${isDark ? '☀ Light' : '🌙 Dark'}</button>
              <button type="button" class="adm-pill-btn ${state.route === 'communications' ? 'active' : ''}" onclick="window.SCFCAdminApp.navigate('/admin/communications/campaigns')">📣 Communications</button>
              <span class="adm-access-pill">Admin Access</span>
              <div class="adm-dropdown-wrap">
                <button type="button" class="adm-user-btn" onclick="window.SCFCAdminApp.toggleUserMenu()">
                  <span class="adm-avatar">A</span>
                  <span>Administrator</span>
                  <span>▾</span>
                </button>
                <div id="admUserMenu" class="adm-menu ${state.menuOpen ? 'open' : ''}">
                  <div style="padding:7px 10px; border-bottom:1px solid var(--adm-border); margin-bottom:6px; font-size:11px; color:var(--adm-muted);">
                    <div><strong>Signed in:</strong> Administrator</div>
                    <div><strong>Issued:</strong> ${escHtml(fmtDate(state.session && state.session.issuedAt))}</div>
                  </div>
                  <button type="button" class="adm-menu-item" onclick="window.SCFCAdminApp.navigate('/admin/dashboard')">🏠 Dashboard</button>
                  <button type="button" class="adm-menu-item" onclick="window.SCFCAdminApp.navigate('/admin/communications/campaigns')">📣 Communication Center</button>
                  <button type="button" class="adm-menu-item" onclick="window.SCFCAdminApp.openChangePinModal()">🔑 Change Admin PIN</button>
                  <button type="button" class="adm-menu-item danger" onclick="window.SCFCAdminApp.logout()">🚪 Lock &amp; Logout</button>
                </div>
              </div>
            </div>
          </header>

          ${renderBreadcrumbs()}
          ${state.errorBanner ? `<div class="adm-banner show error">${escHtml(state.errorBanner)}</div>` : ''}

          ${renderActiveView()}
        </main>
      </div>

      ${renderChangePinModal()}
      <div class="modal-overlay" id="admCommsModal"></div>
    `;

    wireInteractiveCharts();
    wireComposerEditor();
  }

  function renderActiveView() {
    if (state.route === 'dashboard') return renderDashboardView();
    if (state.route === 'site-monitoring') return renderSiteMonitoringView();
    if (state.route === 'students') return renderStudentsView();
    if (state.route === 'student-profile') return renderStudentProfileView();
    if (state.route === 'communications') return renderCommunicationsView();
    if (state.route === 'student-mgmt' && window.SCFCAdminMgmt) {
      return window.SCFCAdminMgmt.renderView('student-mgmt', state.smTab || 'all');
    }
    if (state.route === 'course-mgmt' && window.SCFCAdminMgmt) {
      return window.SCFCAdminMgmt.renderView('course-mgmt', state.cmTab || 'dashboard');
    }
    if (state.route === 'academic' && window.SCFCAdminSections) {
      return window.SCFCAdminSections.renderView('academic', state.acadTab || 'dashboard');
    }
    if (state.route === 'security' && window.SCFCAdminSections) {
      return window.SCFCAdminSections.renderView('security', state.secTab || 'admin-activity');
    }
    return renderDashboardView();
  }

  /* =========================================================
     SVG CHART HELPERS (DUAL CURVE LINE & DONUT CHARTS)
  ========================================================= */
  function buildSmoothPath(points) {
    if (!points.length) return '';
    if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
    let d = `M ${points[0].x} ${points[0].y}`;
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[i];
      const p1 = points[i + 1];
      const cx = (p0.x + p1.x) / 2;
      d += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`;
    }
    return d;
  }

  function renderDualCurveSvgChart({ chartId, series, keyA, keyB, labelA, labelB, colorA, colorB, unitA = '', unitB = '' }) {
    if (!series || !series.length) {
      return `<div class="adm-notice" style="margin-top:10px;">No time-series metrics recorded in this time range yet.</div>`;
    }
    const W = 620;
    const H = 195;
    const padL = 38;
    const padR = 14;
    const padT = 16;
    const padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const maxVal = Math.max(1, ...series.map(s => Math.max(Number(s[keyA] || 0), Number(s[keyB] || 0))));
    const ptsA = series.map((s, i) => ({
      x: padL + (series.length === 1 ? innerW / 2 : (i / (series.length - 1)) * innerW),
      y: padT + innerH - (Number(s[keyA] || 0) / maxVal) * innerH,
      val: Number(s[keyA] || 0),
      label: s.label || s.bucket || s.date || ''
    }));
    const ptsB = series.map((s, i) => ({
      x: padL + (series.length === 1 ? innerW / 2 : (i / (series.length - 1)) * innerW),
      y: padT + innerH - (Number(s[keyB] || 0) / maxVal) * innerH,
      val: Number(s[keyB] || 0),
      label: s.label || s.bucket || s.date || ''
    }));

    const pathA = buildSmoothPath(ptsA);
    const pathB = buildSmoothPath(ptsB);
    const areaA = ptsA.length > 1 ? `${pathA} L ${ptsA[ptsA.length - 1].x} ${padT + innerH} L ${ptsA[0].x} ${padT + innerH} Z` : '';
    const areaB = ptsB.length > 1 ? `${pathB} L ${ptsB[ptsB.length - 1].x} ${padT + innerH} L ${ptsB[0].x} ${padT + innerH} Z` : '';

    const yTicks = [0, 0.33, 0.66, 1].map(f => ({
      y: padT + innerH * (1 - f),
      val: Math.round(maxVal * f)
    }));

    const stepX = Math.max(1, Math.ceil(series.length / 7));

    return `
      <div class="adm-svg-chart-box" data-chart-id="${escHtml(chartId)}">
        <div class="adm-chart-tooltip" id="${escHtml(chartId)}_tip"></div>
        <svg viewBox="0 0 ${W} ${H}" style="width:100%; height:auto; display:block; overflow:visible;">
          <defs>
            <linearGradient id="${escHtml(chartId)}_gradA" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${colorA}" stop-opacity="0.32"/>
              <stop offset="100%" stop-color="${colorA}" stop-opacity="0.01"/>
            </linearGradient>
            <linearGradient id="${escHtml(chartId)}_gradB" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${colorB}" stop-opacity="0.28"/>
              <stop offset="100%" stop-color="${colorB}" stop-opacity="0.01"/>
            </linearGradient>
          </defs>
          ${yTicks.map(t => `
            <line x1="${padL}" y1="${t.y}" x2="${W - padR}" y2="${t.y}" stroke="rgba(148,163,184,0.16)" stroke-dasharray="3 3"/>
            <text x="${padL - 6}" y="${t.y + 4}" text-anchor="end" fill="#94a3c4" font-size="10">${t.val}${escHtml(unitA)}</text>
          `).join('')}

          ${areaB ? `<path d="${areaB}" fill="url(#${escHtml(chartId)}_gradB)" />` : ''}
          ${areaA ? `<path d="${areaA}" fill="url(#${escHtml(chartId)}_gradA)" />` : ''}
          ${pathB ? `<path d="${pathB}" fill="none" stroke="${colorB}" stroke-width="2.4" stroke-linecap="round" />` : ''}
          ${pathA ? `<path d="${pathA}" fill="none" stroke="${colorA}" stroke-width="2.6" stroke-linecap="round" />` : ''}

          ${series.map((s, i) => (i % stepX === 0 || i === series.length - 1) ? `
            <text x="${ptsA[i].x}" y="${H - 6}" text-anchor="middle" fill="#94a3c4" font-size="10">${escHtml(String(ptsA[i].label).slice(-6))}</text>
          ` : '').join('')}

          ${ptsA.map((p, i) => `
            <g class="adm-chart-hover-pt"
               data-chart="${escHtml(chartId)}"
               data-label="${escHtml(p.label)}"
               data-a="${escHtml(labelA)}: ${p.val}${escHtml(unitA)}"
               data-b="${escHtml(labelB)}: ${ptsB[i].val}${escHtml(unitB)}">
              <circle cx="${p.x}" cy="${p.y}" r="3.8" fill="${colorA}" stroke="#0b1024" stroke-width="1.5"/>
              <circle cx="${ptsB[i].x}" cy="${ptsB[i].y}" r="3.5" fill="${colorB}" stroke="#0b1024" stroke-width="1.5"/>
              <rect x="${p.x - 10}" y="${padT}" width="20" height="${innerH}" fill="transparent" style="cursor:crosshair;"/>
            </g>
          `).join('')}
        </svg>
      </div>
    `;
  }

  function wireInteractiveCharts() {
    document.querySelectorAll('.adm-chart-hover-pt').forEach(pt => {
      const showTip = () => {
        const cid = pt.dataset.chart;
        const tip = document.getElementById(`${cid}_tip`);
        const box = pt.closest('.adm-svg-chart-box');
        if (!tip || !box) return;
        tip.innerHTML = `<strong>${escHtml(pt.dataset.label)}</strong><br/>${escHtml(pt.dataset.a)}<br/>${escHtml(pt.dataset.b)}`;
        tip.style.display = 'block';
        const rect = pt.getBoundingClientRect();
        const boxRect = box.getBoundingClientRect();
        tip.style.left = `${Math.max(8, Math.min(Math.max(8, boxRect.width - 155), rect.left - boxRect.left - 30))}px`;
        tip.style.top = '8px';
      };
      pt.addEventListener('mouseenter', showTip);
      pt.addEventListener('click', showTip);
      pt.addEventListener('mouseleave', () => {
        const tip = document.getElementById(`${pt.dataset.chart}_tip`);
        if (tip) tip.style.display = 'none';
      });
    });
  }

  function renderStudentCategoriesDonut(counts) {
    const total = Number(counts.all || 0);
    const segments = [
      { label: 'Active', val: Number(counts.active || 0), color: '#38bdf8' },
      { label: 'Less Active', val: Number(counts.less_active || 0), color: '#6366f1' },
      { label: 'Inactive', val: Number(counts.inactive || 0), color: '#f59e0b' },
      { label: 'Never Logged In', val: Number(counts.never_logged_in || 0), color: '#8b5cf6' }
    ];
    const r = 54;
    const circ = 2 * Math.PI * r;
    let offset = 0;

    return `
      <div class="adm-donut-wrap">
        <svg width="150" height="150" viewBox="0 0 140 140">
          <circle cx="70" cy="70" r="${r}" fill="none" stroke="rgba(148,163,184,0.16)" stroke-width="18"/>
          ${total > 0 ? segments.map(seg => {
      if (!seg.val) return '';
      const len = (seg.val / total) * circ;
      const dash = `${len} ${circ - len}`;
      const curOffset = offset;
      offset += len;
      return `<circle cx="70" cy="70" r="${r}" fill="none" stroke="${seg.color}" stroke-width="18"
              stroke-dasharray="${dash}" stroke-dashoffset="${-curOffset}" transform="rotate(-90 70 70)"/>`;
    }).join('') : ''}
          <text x="70" y="68" text-anchor="middle" fill="currentColor" font-family="Outfit, sans-serif" font-size="22" font-weight="800">${total}</text>
          <text x="70" y="86" text-anchor="middle" fill="#94a3c4" font-size="11">Total</text>
        </svg>

        <div class="adm-donut-legend">
          ${segments.map(seg => {
      const pct = total > 0 ? ((seg.val / total) * 100).toFixed(1) : '0.0';
      return `
              <div class="adm-donut-legend-row">
                <span style="display:inline-flex; align-items:center; gap:7px;">
                  <span style="width:9px; height:9px; border-radius:50%; background:${seg.color}; display:inline-block;"></span>
                  <span>${escHtml(seg.label)}</span>
                </span>
                <strong>${pct}% (${seg.val})</strong>
              </div>
            `;
    }).join('')}
        </div>
      </div>
    `;
  }

  /* =========================================================
     ADMIN DASHBOARD OVERVIEW (REAL LIVE DATABASE METRICS)
  ========================================================= */
  function renderDashboardView() {
    const d = state.dashboardData;
    if (!d) return `<div class="adm-card"><p style="color:var(--adm-muted);">Loading dashboard overview...</p></div>`;
    const k = d.kpis || {};
    const h = d.serviceHealth || {};
    const acad = d.academicStats || {};
    const exams = acad.upcomingExams || [];
    const holidays = acad.upcomingHolidays || [];
    const recentRegs = d.recentRegistrations || [];
    const recentSus = d.recentSuspensionsAndRestorations || [];
    const recentAudits = d.recentAdminActions || [];
    const recentErrs = d.recentErrors || [];

    const fmtVal = (v) => (v === null || v === undefined ? 'Unavailable' : String(v));

    return `
      <div class="adm-kpi-row-4">
        <div class="adm-stat-card clickable" onclick="window.SCFCAdminApp.navigate('/admin/students/all')">
          <div class="adm-stat-icon purple">👥</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Total Students</div>
            <div class="adm-stat-value">${fmtVal(k.totalStudents)}</div>
            <div class="adm-stat-sub ok">+${k.newRegistrationsMonth || 0} this month · ${k.activeToday || 0} active today</div>
          </div>
        </div>
        <div class="adm-stat-card clickable" onclick="window.SCFCAdminApp.navigate('/admin/students/all')">
          <div class="adm-stat-icon green">✓</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Active vs Suspended</div>
            <div class="adm-stat-value">${fmtVal(k.activeStudents)}</div>
            <div class="adm-stat-sub ${(k.suspendedStudents || 0) > 0 ? 'err' : ''}">${k.suspendedStudents || 0} suspended · ${k.neverLoggedIn || 0} never logged in</div>
          </div>
        </div>
        <div class="adm-stat-card clickable" onclick="window.SCFCAdminApp.navigate('/admin/students/deleted')">
          <div class="adm-stat-icon amber">🕒</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Deleted (7-Day Recovery)</div>
            <div class="adm-stat-value">${fmtVal(k.deletedAwaitingRecovery)}</div>
            <div class="adm-stat-sub">Awaiting restoration or expiry</div>
          </div>
        </div>
        <div class="adm-stat-card clickable" onclick="window.SCFCAdminApp.navigate('/admin/course-management/catalogue')">
          <div class="adm-stat-icon blue">📚</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Courses Overview</div>
            <div class="adm-stat-value">${fmtVal(k.totalCourses)}</div>
            <div class="adm-stat-sub">${fmtVal(k.activeCourses)} active · ${fmtVal(k.archivedCourses)} archived · ${fmtVal(k.openElectives)} OE</div>
          </div>
        </div>
      </div>

      ${historicalNoticeHtml(d.trackingStartedAt)}

      <!-- SERVICE & INFRASTRUCTURE HEALTH -->
      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h3 class="adm-card-title">System &amp; Infrastructure Health</h3>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Live operational metrics across website, server, database, APIs, email &amp; OAuth</p>
          </div>
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/site-monitoring/overview')">Full Site Monitoring →</button>
        </div>
        <div class="adm-health-grid">
          <div class="adm-service-row clickable" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/site-monitoring/overview')">
            <div><strong>Website</strong><div style="font-size:11.5px; color:var(--adm-muted);">${escHtml((h.website && h.website.detail) || 'Frontend & routes')}</div></div>
            <span class="adm-badge healthy">${escHtml((h.website && h.website.status) || 'Online')}</span>
          </div>
          <div class="adm-service-row clickable" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/site-monitoring/server')">
            <div><strong>Server &amp; Database</strong><div style="font-size:11.5px; color:var(--adm-muted);">${h.database && h.database.latencyMs !== null ? `${h.database.latencyMs}ms ping · ${(h.server && h.server.runtime) || ''}` : 'Latency unavailable'}</div></div>
            <span class="adm-badge ${h.database && h.database.state === 'healthy' ? 'healthy' : 'error'}">${escHtml((h.database && h.database.status) || 'Unknown')}</span>
          </div>
          <div class="adm-service-row clickable" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/site-monitoring/api')">
            <div><strong>API Gateway (24h)</strong><div style="font-size:11.5px; color:var(--adm-muted);">${h.api ? `${h.api.errors24h || 0} errors · ${h.api.avgLatencyMs !== null && h.api.avgLatencyMs !== undefined ? `${h.api.avgLatencyMs}ms avg` : 'No avg'}` : 'Monitoring'}</div></div>
            <span class="adm-badge ${escHtml((h.api && h.api.state) || 'healthy')}">${escHtml((h.api && h.api.status) || 'Monitoring Active')}</span>
          </div>
          <div class="adm-service-row clickable" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/site-monitoring/email')">
            <div><strong>Email Service</strong><div style="font-size:11.5px; color:var(--adm-muted);">Provider: ${escHtml((h.email && h.email.provider) || 'N/A')}</div></div>
            <span class="adm-badge ${escHtml((h.email && h.email.state) || 'warn')}">${escHtml((h.email && h.email.status) || 'Unknown')}</span>
          </div>
          <div class="adm-service-row clickable" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/site-monitoring/auth')">
            <div><strong>OAuth &amp; Auth</strong><div style="font-size:11.5px; color:var(--adm-muted);">Password resets (mo): ${k.passwordResetsMonth || 0}</div></div>
            <span class="adm-badge ${escHtml((h.oauth && h.oauth.state) || 'warn')}">${escHtml((h.oauth && h.oauth.status) || 'Unknown')}</span>
          </div>
          <div class="adm-service-row clickable" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/academic/dashboard')">
            <div><strong>Active Academic Term</strong><div style="font-size:11.5px; color:var(--adm-muted);">${k.upcomingExamsCount || 0} exams · ${k.upcomingHolidaysCount || 0} holidays upcoming</div></div>
            <span class="adm-badge info">${escHtml((acad.activeSemester && acad.activeSemester.name) || 'Not Set')}</span>
          </div>
        </div>
      </section>

      <div class="adm-split-2">
        <!-- UPCOMING EXAMS & HOLIDAYS -->
        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Upcoming Exams &amp; Holidays</h3>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/academic/calendar')">Calendar →</button>
          </div>
          ${exams.length ? `
            <div style="margin-bottom:12px;">
              <div style="font-size:11.5px; font-weight:700; color:var(--adm-muted); margin-bottom:6px;">EXAMINATIONS</div>
              <div class="adm-activity-list">
                ${exams.map(ex => `
                  <div class="adm-activity-row" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/academic/exams')">
                    <div><strong>${escHtml(ex.courseCode)} · ${escHtml(ex.courseName)}</strong> <span class="adm-badge warn">${escHtml(ex.examType)}</span></div>
                    <span style="font-size:11.5px; color:var(--adm-muted); white-space:nowrap;">${escHtml(ex.date)} ${escHtml(ex.startTime)}</span>
                  </div>
                `).join('')}
              </div>
            </div>
          ` : ''}
          <div>
            <div style="font-size:11.5px; font-weight:700; color:var(--adm-muted); margin-bottom:6px;">HOLIDAYS &amp; VACATIONS</div>
            ${holidays.length ? `
              <div class="adm-activity-list">
                ${holidays.map(hol => `
                  <div class="adm-activity-row" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/academic/holidays')">
                    <div><strong>${escHtml(hol.title)}</strong></div>
                    <span style="font-size:11.5px; color:var(--adm-muted); white-space:nowrap;">${escHtml(hol.startDate)}</span>
                  </div>
                `).join('')}
              </div>
            ` : `<p style="font-size:12.5px; color:var(--adm-muted); margin:0;">No upcoming holidays scheduled.</p>`}
          </div>
        </section>

        <!-- RECENT STUDENT REGISTRATIONS -->
        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Recent Student Registrations</h3>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/students/all')">All Students →</button>
          </div>
          ${recentRegs.length ? `
            <div class="adm-activity-list">
              ${recentRegs.map(st => `
                <div class="adm-activity-row" style="cursor:pointer;" onclick="window.SCFCAdminApp.navigate('/admin/students/${encodeURIComponent(st.usn)}')">
                  <div><strong>${escHtml(st.name || st.usn)}</strong> <code style="margin-left:4px;">${escHtml(st.usn)}</code></div>
                  <span style="font-size:11.5px; color:var(--adm-muted); white-space:nowrap;">${escHtml(fmtRelative(st.createdAt))}</span>
                </div>
              `).join('')}
            </div>
          ` : `<p style="font-size:12.5px; color:var(--adm-muted); margin:0;">No recent registrations found.</p>`}
        </section>
      </div>

      <div class="adm-split-2">
        <!-- RECENT ADMIN ACTIONS & SUSPENSIONS/RESTORATIONS -->
        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Recent Admin Actions &amp; Recovery Events</h3>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/security/audit-history')">Audit History →</button>
          </div>
          ${(recentSus.length || recentAudits.length) ? `
            <div class="adm-activity-list">
              ${(recentAudits.slice(0, 6)).map(a => `
                <div class="adm-activity-row">
                  <div style="min-width:0;"><strong>${escHtml(a.action)}</strong>${a.targetUsn ? ` · <code>${escHtml(a.targetUsn)}</code>` : ''}</div>
                  <span style="font-size:11.5px; color:var(--adm-muted); white-space:nowrap;">${escHtml(fmtRelative(a.createdAt))}</span>
                </div>
              `).join('')}
            </div>
          ` : `<p style="font-size:12.5px; color:var(--adm-muted); margin:0;">No recent admin actions logged yet.</p>`}
        </section>

        <!-- RECENT SYSTEM ERRORS -->
        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Recent Errors &amp; Alerts</h3>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/site-monitoring/errors')">Errors &amp; Failures →</button>
          </div>
          ${recentErrs.length ? `
            <div class="adm-activity-list">
              ${recentErrs.map(e => `
                <div class="adm-activity-row">
                  <div style="min-width:0;">
                    <span class="adm-badge error">${escHtml(e.severity || 'error')}</span>
                    <span style="margin-left:6px;">${escHtml(e.message || e.eventType || 'System error')}</span>
                  </div>
                  <span style="font-size:11.5px; color:var(--adm-muted); white-space:nowrap;">${escHtml(fmtRelative(e.createdAt))}</span>
                </div>
              `).join('')}
            </div>
          ` : `<p style="font-size:12.5px; color:var(--adm-muted); margin:0;">No recent system errors recorded.</p>`}
        </section>
      </div>
    `;
  }

  /* =========================================================
     LAYOUT 1 — WEBSITE MONITORING (/admin/site-monitoring/*)
  ========================================================= */
  function renderSiteMonitoringView() {
    const tab = state.siteTab;
    const tabs = [
      { id: 'overview', label: 'Website Overview', path: '/admin/site-monitoring/overview' },
      { id: 'server', label: 'Server & Database', path: '/admin/site-monitoring/server' },
      { id: 'api', label: 'API Monitoring', path: '/admin/site-monitoring/api' },
      { id: 'email', label: 'Email Service Monitoring', path: '/admin/site-monitoring/email' },
      { id: 'oauth', label: 'OAuth & Authentication', path: '/admin/site-monitoring/auth' },
      { id: 'errors', label: 'Errors & Failures', path: '/admin/site-monitoring/errors' },
      { id: 'logs', label: 'System Logs', path: '/admin/site-monitoring/logs' }
    ];

    const subNavHtml = `
      <div class="adm-controls" style="margin-bottom:2px;">
        <div class="adm-tabs adm-tabs-scroll">
          ${tabs.map(t => `
            <button type="button" class="adm-tab-btn ${tab === t.id ? 'active' : ''}" onclick="window.SCFCAdminApp.navigate('${t.path}')">${escHtml(t.label)}</button>
          `).join('')}
        </div>
        ${(tab !== 'errors' && tab !== 'logs') ? `
          <select class="adm-select" onchange="window.SCFCAdminApp.setSiteRange(this.value)">
            <option value="24h" ${state.siteRange === '24h' ? 'selected' : ''}>Last 24 Hours</option>
            <option value="7d" ${state.siteRange === '7d' ? 'selected' : ''}>Last 7 Days</option>
            <option value="30d" ${state.siteRange === '30d' ? 'selected' : ''}>Last 30 Days</option>
            <option value="all" ${state.siteRange === 'all' ? 'selected' : ''}>All Recorded</option>
          </select>
        ` : ''}
      </div>
    `;

    if (tab === 'errors') {
      return `${subNavHtml}<section class="adm-card">${renderErrorsSubView()}</section>`;
    }
    if (tab === 'logs') {
      return `${subNavHtml}<section class="adm-card">${renderLogsSubView()}</section>`;
    }
    if (!state.siteData) {
      return `${subNavHtml}<section class="adm-card"><p style="color:var(--adm-muted);">Loading site monitoring metrics...</p></section>`;
    }

    const s = state.siteData;
    if (tab === 'overview') {
      const w = s.websiteOverview;
      const sd = s.serverAndDatabase;
      const uptimeDisplay = sd.server.processUptimeSeconds >= 3600
        ? `${Math.floor(sd.server.processUptimeSeconds / 3600)}h ${Math.floor((sd.server.processUptimeSeconds % 3600) / 60)}m`
        : `${sd.server.processUptimeSeconds}s`;

      const services = [
        { name: 'Student Dashboard', status: w.frontendHealth ? 'Operational' : 'Degraded', state: 'healthy' },
        { name: 'Admin Panel', status: 'Operational', state: 'healthy' },
        { name: 'Database', status: w.dbConnected ? `Operational (${w.dbPingMs ?? 0}ms)` : 'Failed', state: w.dbConnected ? 'healthy' : 'error' },
        { name: 'Email Service', status: w.emailStatusText || (w.emailConfigured ? 'Operational' : 'Degraded'), state: !w.emailConfigured ? 'warn' : (w.emailStatusText === 'Degraded' ? 'warn' : 'healthy') }
      ];

      return `
        ${subNavHtml}
        ${state.healthCheckBanner ? `<div class="adm-banner show success" style="margin-bottom:0;">${escHtml(state.healthCheckBanner)}</div>` : ''}

        <!-- 4 METRIC CARDS MATCHING REFERENCE LAYOUT 1 -->
        <div class="adm-kpi-row-4">
          <div class="adm-stat-card">
            <div class="adm-stat-icon purple">🛡</div>
            <div class="adm-stat-meta">
              <div class="adm-stat-label">Uptime (Instance)</div>
              <div class="adm-stat-value">${escHtml(uptimeDisplay)}</div>
              <div class="adm-stat-sub ok">● ${escHtml(w.availability)} (${escHtml(w.environment)})</div>
            </div>
          </div>
          <div class="adm-stat-card">
            <div class="adm-stat-icon blue">👥</div>
            <div class="adm-stat-meta">
              <div class="adm-stat-label">Active Users (24h)</div>
              <div class="adm-stat-value">${w.activeUsers24h ?? 0}</div>
              <div class="adm-stat-sub">Real recorded activity</div>
            </div>
          </div>
          <div class="adm-stat-card">
            <div class="adm-stat-icon indigo">⚡</div>
            <div class="adm-stat-meta">
              <div class="adm-stat-label">Average Response Time</div>
              <div class="adm-stat-value">${w.avgResponseMs !== null && w.avgResponseMs !== undefined ? `${w.avgResponseMs}ms` : '—'}</div>
              <div class="adm-stat-sub">Error rate: ${w.apiErrorRatePct}%</div>
            </div>
          </div>
          <div class="adm-stat-card">
            <div class="adm-stat-icon ${w.dbConnected ? 'green' : 'red'}">🖥</div>
            <div class="adm-stat-meta">
              <div class="adm-stat-label">Server Status</div>
              <div class="adm-stat-value">${escHtml(w.backendHealth)}</div>
              <div class="adm-stat-sub ${w.dbConnected ? 'ok' : 'err'}">● ${w.dbConnected ? 'Online & DB Connected' : 'DB Disconnected'}</div>
            </div>
          </div>
        </div>

        <!-- MIDDLE 2-COLUMN: SYSTEM PERFORMANCE + SERVICES STATUS -->
        <div class="adm-grid-main-side">
          <section class="adm-card">
            <div class="adm-card-head">
              <div class="adm-card-title">System Performance <span class="adm-badge healthy">● Live</span></div>
              <div style="display:flex; align-items:center; gap:12px; font-size:12px; color:var(--adm-muted);">
                <span><span style="color:#8b5cf6;">●</span> Response Time</span>
                <span><span style="color:#38bdf8;">●</span> Active Users</span>
              </div>
            </div>
            ${renderDualCurveSvgChart({
        chartId: 'sitePerfChart',
        series: w.performanceSeries || [],
        keyA: 'avgLatencyMs',
        keyB: 'activeUsers',
        labelA: 'Response Time',
        labelB: 'Active Users',
        colorA: '#8b5cf6',
        colorB: '#38bdf8',
        unitA: 'ms',
        unitB: ''
      })}
          </section>

          <section class="adm-card">
            <div class="adm-card-head">
              <h3 class="adm-card-title">Services Status</h3>
              <span style="font-size:11.5px; color:var(--adm-muted);">${escHtml(fmtRelative(s.generatedAt))}</span>
            </div>
            <div class="adm-service-list">
              ${services.map(srv => `
                <div class="adm-service-row">
                  <div class="adm-service-left">
                    <span class="adm-dot ${srv.state}"></span>
                    <div>
                      <div style="font-size:13px; font-weight:700;">${escHtml(srv.name)}</div>
                      <div style="font-size:11.5px; color:var(--adm-muted);">${escHtml(srv.status)}</div>
                    </div>
                  </div>
                  <span class="adm-badge ${srv.state}">${srv.state === 'healthy' ? 'Healthy' : (srv.state === 'warn' ? 'Degraded' : 'Failed')}</span>
                </div>
              `).join('')}
            </div>
          </section>
        </div>

        <!-- BOTTOM 2-COLUMN: RECENT ACTIVITY + QUICK ACTIONS -->
        <div class="adm-grid-main-side">
          <section class="adm-card">
            <div class="adm-card-head">
              <h3 class="adm-card-title">Recent Activity</h3>
              <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.navigate('/admin/site-monitoring/logs')">View All →</button>
            </div>
            ${(w.recentActivity && w.recentActivity.length) ? w.recentActivity.slice(0, 6).map(ev => `
              <div class="adm-activity-row">
                <div style="display:flex; align-items:center; gap:9px; min-width:0;">
                  <span class="adm-dot ${ev.severity === 'error' || ev.severity === 'critical' ? 'error' : (ev.severity === 'warn' ? 'warn' : 'healthy')}"></span>
                  <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escHtml(ev.summary)}</span>
                </div>
                <span style="font-size:11.5px; color:var(--adm-muted); white-space:nowrap;">${escHtml(fmtRelative(ev.createdAt))}</span>
              </div>
            `).join('') : `<p style="font-size:13px; color:var(--adm-muted); margin:0;">No activity recorded yet.</p>`}
          </section>

          <section class="adm-card">
            <div class="adm-card-head">
              <h3 class="adm-card-title">Quick Actions</h3>
            </div>
            <div class="adm-quick-stack">
              <button type="button" class="adm-quick-btn" onclick="window.SCFCAdminApp.runHealthCheck()">🩺 Run Health Check</button>
              <button type="button" class="adm-quick-btn" onclick="window.SCFCAdminApp.navigate('/admin/site-monitoring/logs')">📜 View Logs</button>
              <button type="button" class="adm-quick-btn" onclick="window.SCFCAdminApp.navigate('/admin/site-monitoring/server')">🔧 Check Services</button>
            </div>
          </section>
        </div>

        <div class="adm-notice">${escHtml(w.historicalUptimeNotice)}</div>
      `;
    }

    if (tab === 'server') {
      const sd = s.serverAndDatabase;
      return `
        ${subNavHtml}
        <section class="adm-card">
          <div class="adm-split-2">
            <div>
              <h3 class="adm-card-title" style="margin-bottom:12px;">Database Health (MongoDB Atlas)</h3>
              <div class="adm-kv-row"><span>Connection Status</span><span><span class="adm-badge ${sd.database.connected ? 'healthy' : 'error'}">${sd.database.connected ? 'Connected' : 'Disconnected'}</span></span></div>
              <div class="adm-kv-row"><span>Measured Ping Latency</span><span>${sd.database.pingLatencyMs !== null ? `${sd.database.pingLatencyMs} ms` : 'Unavailable'}</span></div>
              <div class="adm-kv-row"><span>Students Collection</span><span>${sd.database.collections.students}</span></div>
              <div class="adm-kv-row"><span>Open Elective Catalogue</span><span>${sd.database.collections.openElectiveCatalogue}</span></div>
              <div class="adm-kv-row"><span>Student Activity Records</span><span>${sd.database.collections.studentActivities}</span></div>
              <div class="adm-kv-row"><span>System Event Records</span><span>${sd.database.collections.systemEvents}</span></div>
              <div class="adm-kv-row"><span>Admin Audit Logs</span><span>${sd.database.collections.adminAuditLogs}</span></div>
            </div>
            <div>
              <h3 class="adm-card-title" style="margin-bottom:12px;">Server Runtime &amp; Resources</h3>
              <div class="adm-kv-row"><span>Runtime Mode</span><span>${escHtml(sd.server.runtime)}</span></div>
              <div class="adm-kv-row"><span>Environment</span><span>${escHtml(sd.server.environment)}</span></div>
              <div class="adm-kv-row"><span>Node.js Version</span><span>${escHtml(sd.server.nodeVersion)}</span></div>
              <div class="adm-kv-row"><span>Platform</span><span>${escHtml(sd.server.platform)}</span></div>
              <div class="adm-kv-row"><span>Deployment Commit</span><span>${escHtml(sd.server.deploymentCommit || 'Local / Unset')}</span></div>
              <div class="adm-kv-row"><span>Process Uptime</span><span>${sd.server.processUptimeSeconds} s</span></div>
              <div class="adm-kv-row"><span>Memory (RSS / Heap)</span><span>${sd.server.memoryRssMb} MB / ${sd.server.memoryHeapUsedMb} MB</span></div>
            </div>
          </div>
          <div class="adm-notice" style="margin-top:14px;">Database connection strings and credentials are never exposed.</div>
        </section>
      `;
    }

    if (tab === 'api') {
      const api = s.apiMonitoring;
      const af = state.apiFilter;
      const filteredEps = (api.endpoints || []).filter(ep => {
        if (af.method !== 'all' && ep.method !== af.method) return false;
        if (af.q && !ep.endpoint.toLowerCase().includes(af.q.toLowerCase())) return false;
        return true;
      });
      const perPage = 10;
      const totalEpPages = Math.max(1, Math.ceil(filteredEps.length / perPage));
      const curEpPage = Math.min(af.page, totalEpPages);
      const pagedEps = filteredEps.slice((curEpPage - 1) * perPage, curEpPage * perPage);

      return `
        ${subNavHtml}
        <div class="adm-kpi-row-4">
          <div class="adm-stat-card"><div class="adm-stat-icon indigo">📡</div><div class="adm-stat-meta"><div class="adm-stat-label">Total Requests</div><div class="adm-stat-value">${api.summary.totalRequests}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon red">⚠</div><div class="adm-stat-meta"><div class="adm-stat-label">Failed Requests</div><div class="adm-stat-value">${api.summary.failedRequests}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon amber">📉</div><div class="adm-stat-meta"><div class="adm-stat-label">Error Rate</div><div class="adm-stat-value">${api.summary.errorRatePct}%</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon blue">⚡</div><div class="adm-stat-meta"><div class="adm-stat-label">Avg Latency</div><div class="adm-stat-value">${api.summary.avgLatencyMs !== null ? `${api.summary.avgLatencyMs} ms` : '—'}</div></div></div>
        </div>
        <section class="adm-card">
          <div class="adm-controls">
            <h3 class="adm-card-title">API Endpoint Metrics</h3>
            <div class="adm-filter-bar">
              <input class="adm-input" placeholder="Filter endpoint path..." value="${escHtml(af.q)}"
                oninput="window.SCFCAdminApp.updateApiFilter({ q: this.value, page: 1 })" />
              <select class="adm-select" onchange="window.SCFCAdminApp.updateApiFilter({ method: this.value, page: 1 })">
                ${['all', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(m => `<option value="${m}" ${af.method === m ? 'selected' : ''}>Method: ${m}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="adm-table-wrap">
            <table class="adm-table">
              <thead><tr><th>Method</th><th>Endpoint</th><th>Total</th><th>Success</th><th>Failed</th><th>Error Rate</th><th>Avg Latency</th><th>Max Latency</th></tr></thead>
              <tbody>
                ${pagedEps.length ? pagedEps.map(ep => `
                  <tr>
                    <td><code>${escHtml(ep.method)}</code></td>
                    <td><code>${escHtml(ep.endpoint)}</code></td>
                    <td>${ep.total}</td>
                    <td>${ep.successCount}</td>
                    <td>${ep.failedCount}</td>
                    <td>${ep.errorRatePct}%</td>
                    <td>${ep.avgLatencyMs} ms</td>
                    <td>${ep.maxLatencyMs} ms</td>
                  </tr>
                `).join('') : `<tr><td colspan="8" style="color:var(--adm-muted);">No matching API endpoints recorded yet.</td></tr>`}
              </tbody>
            </table>
          </div>
          <div class="adm-pagination">
            <span>Showing ${pagedEps.length} of ${filteredEps.length} endpoint(s)</span>
            <div style="display:flex; gap:6px;">
              <button type="button" class="adm-pill-btn" ${curEpPage <= 1 ? 'disabled' : ''} onclick="window.SCFCAdminApp.updateApiFilter({ page: ${curEpPage - 1} })">← Prev</button>
              <span style="padding:5px 8px;">Page ${curEpPage} / ${totalEpPages}</span>
              <button type="button" class="adm-pill-btn" ${curEpPage >= totalEpPages ? 'disabled' : ''} onclick="window.SCFCAdminApp.updateApiFilter({ page: ${curEpPage + 1} })">Next →</button>
            </div>
          </div>
        </section>
      `;
    }

    if (tab === 'email') {
      const em = s.emailMonitoring;
      return `
        ${subNavHtml}
        <section class="adm-card">
          <div class="adm-notice" style="margin-bottom:14px;">${escHtml(em.deliveryNotice)}</div>
          <div class="adm-kpi-row-4" style="margin-bottom:16px;">
            <div class="adm-stat-card"><div class="adm-stat-icon green">✉</div><div class="adm-stat-meta"><div class="adm-stat-label">Provider Accepted</div><div class="adm-stat-value">${em.stats.accepted}</div></div></div>
            <div class="adm-stat-card"><div class="adm-stat-icon blue">📬</div><div class="adm-stat-meta"><div class="adm-stat-label">Confirmed Delivered</div><div class="adm-stat-value">${em.config.deliveryWebhookConfigured ? em.stats.delivered : 'N/A'}</div></div></div>
            <div class="adm-stat-card"><div class="adm-stat-icon red">⚠</div><div class="adm-stat-meta"><div class="adm-stat-label">Failed Attempts</div><div class="adm-stat-value">${em.stats.failed}</div></div></div>
            <div class="adm-stat-card"><div class="adm-stat-icon purple">⚙</div><div class="adm-stat-meta"><div class="adm-stat-label">Primary Provider</div><div class="adm-stat-value" style="font-size:15px;">${escHtml(em.config.primaryProvider)}</div></div></div>
          </div>
          <div class="adm-kv-grid" style="margin-bottom:16px;">
            <div class="adm-kv-row"><span>Gmail API OAuth2 Config</span><span><span class="adm-badge ${em.config.gmail.configured ? 'healthy' : 'warn'}">${em.config.gmail.configured ? 'Configured' : 'Incomplete'}</span></span></div>
            <div class="adm-kv-row"><span>Gmail Sender Domain</span><span>${escHtml(em.config.gmail.senderDomain || 'Unset')}</span></div>
            <div class="adm-kv-row"><span>Last Accepted Send</span><span>${escHtml(fmtDate(em.stats.lastSuccessAt))}</span></div>
            <div class="adm-kv-row"><span>Last Failure</span><span>${escHtml(fmtDate(em.stats.lastFailureAt))}</span></div>
          </div>
          <h4 style="margin:0 0 8px;">Recent Email Dispatch Events</h4>
          <div class="adm-table-wrap">
            <table class="adm-table">
              <thead><tr><th>Timestamp</th><th>Provider</th><th>State</th><th>Details</th></tr></thead>
              <tbody>
                ${em.recentEvents.length ? em.recentEvents.map(ev => `
                  <tr>
                    <td>${escHtml(fmtDate(ev.createdAt))}</td>
                    <td>${escHtml(ev.provider || '—')}</td>
                    <td><span class="adm-badge ${ev.deliveryState === 'failed' ? 'error' : (ev.eventType.includes('dry_run') ? 'warn' : 'healthy')}">${escHtml(ev.eventType.includes('dry_run') ? 'simulated' : ev.deliveryState)}</span></td>
                    <td>${escHtml(ev.message)}</td>
                  </tr>
                `).join('') : `<tr><td colspan="4" style="color:var(--adm-muted);">No email dispatch attempts recorded yet.</td></tr>`}
              </tbody>
            </table>
          </div>
        </section>
      `;
    }

    // oauth
    const oa = s.oauthAndAuth;
    const cfg = oa.config;
    return `
      ${subNavHtml}
      <section class="adm-card">
        <div class="adm-notice" style="margin-bottom:14px;">${escHtml(oa.safetyNotice)}</div>
        <div class="adm-kv-grid" style="margin-bottom:16px;">
          <div class="adm-kv-row"><span>Student Session Secret</span><span><span class="adm-badge ${cfg.sessionSecretConfigured ? 'healthy' : 'warn'}">${cfg.sessionSecretConfigured ? 'Present' : 'Fallback'}</span></span></div>
          <div class="adm-kv-row"><span>Admin Session Secret</span><span><span class="adm-badge ${cfg.adminSessionSecretConfigured ? 'healthy' : 'warn'}">${cfg.adminSessionSecretConfigured ? 'Present' : 'Fallback'}</span></span></div>
          <div class="adm-kv-row"><span>Google Client ID &amp; Secret</span><span><span class="adm-badge ${(cfg.googleClientIdConfigured && cfg.googleClientSecretConfigured) ? 'healthy' : 'warn'}">${(cfg.googleClientIdConfigured && cfg.googleClientSecretConfigured) ? 'Present' : 'Missing'}</span></span></div>
          <div class="adm-kv-row"><span>Google Refresh Token</span><span><span class="adm-badge ${cfg.googleRefreshTokenConfigured ? 'healthy' : 'warn'}">${cfg.googleRefreshTokenConfigured ? 'Present' : 'Missing'}</span></span></div>
          <div class="adm-kv-row"><span>Last Auth Event</span><span>${escHtml(fmtDate(oa.lastAuthEventAt))}</span></div>
        </div>
        <h4 style="margin:0 0 8px;">Recent Authentication &amp; OAuth Events</h4>
        <div class="adm-table-wrap">
          <table class="adm-table">
            <thead><tr><th>Timestamp</th><th>Category</th><th>Severity</th><th>Event</th><th>Details</th></tr></thead>
            <tbody>
              ${oa.recentEvents.length ? oa.recentEvents.map(ev => `
                <tr>
                  <td>${escHtml(fmtDate(ev.createdAt))}</td>
                  <td>${escHtml(ev.category)}</td>
                  <td><span class="adm-badge ${escHtml(ev.severity)}">${escHtml(ev.severity)}</span></td>
                  <td><code>${escHtml(ev.eventType)}</code></td>
                  <td>${escHtml(ev.message)}</td>
                </tr>
              `).join('') : `<tr><td colspan="5" style="color:var(--adm-muted);">No auth or OAuth events recorded yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  function renderErrorsSubView() {
    const f = state.errorsFilter;
    const ed = state.errorsData || { items: [], total: 0, page: 1, totalPages: 1 };
    return `
      <div class="adm-controls">
        <div class="adm-filter-bar">
          <input class="adm-input" placeholder="Search error, endpoint, correlation ID..." value="${escHtml(f.q)}"
            oninput="window.SCFCAdminApp.updateErrorsFilter({ q: this.value, page: 1 })" />
          <select class="adm-select" onchange="window.SCFCAdminApp.updateErrorsFilter({ category: this.value, page: 1 }, true)">
            ${['all', 'frontend', 'api', 'auth', 'db', 'email', 'oauth', 'system'].map(c => `<option value="${c}" ${f.category === c ? 'selected' : ''}>Category: ${c}</option>`).join('')}
          </select>
          <select class="adm-select" onchange="window.SCFCAdminApp.updateErrorsFilter({ severity: this.value, page: 1 }, true)">
            ${['all', 'warn', 'error', 'critical'].map(s => `<option value="${s}" ${f.severity === s ? 'selected' : ''}>Severity: ${s}</option>`).join('')}
          </select>
          <input class="adm-input" type="date" value="${escHtml(f.from)}" onchange="window.SCFCAdminApp.updateErrorsFilter({ from: this.value, page: 1 }, true)" />
          <input class="adm-input" type="date" value="${escHtml(f.to)}" onchange="window.SCFCAdminApp.updateErrorsFilter({ to: this.value, page: 1 }, true)" />
        </div>
        <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminApp.loadSiteMonitoringData()">Apply Filters</button>
      </div>
      <div class="adm-table-wrap">
        <table class="adm-table">
          <thead><tr><th>Timestamp</th><th>Category</th><th>Severity</th><th>Source / Endpoint</th><th>Description</th><th>Correlation ID</th></tr></thead>
          <tbody>
            ${ed.items.length ? ed.items.map(item => `
              <tr>
                <td>${escHtml(fmtDate(item.createdAt))}</td>
                <td>${escHtml(item.category)}</td>
                <td><span class="adm-badge ${escHtml(item.severity)}">${escHtml(item.severity)}</span></td>
                <td><code>${escHtml(item.endpoint || item.eventType)}</code></td>
                <td>${escHtml(item.message)}</td>
                <td><code>${escHtml(item.correlationId || '—')}</code></td>
              </tr>
            `).join('') : `<tr><td colspan="6" style="color:var(--adm-muted);">No matching errors or warnings found.</td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="adm-pagination">
        <span>Total: ${ed.total} event(s)</span>
        <div style="display:flex; gap:6px;">
          <button type="button" class="adm-pill-btn" ${ed.page <= 1 ? 'disabled' : ''} onclick="window.SCFCAdminApp.updateErrorsFilter({ page: ${ed.page - 1} }, true)">← Prev</button>
          <span style="padding:5px 8px;">Page ${ed.page} / ${ed.totalPages}</span>
          <button type="button" class="adm-pill-btn" ${ed.page >= ed.totalPages ? 'disabled' : ''} onclick="window.SCFCAdminApp.updateErrorsFilter({ page: ${ed.page + 1} }, true)">Next →</button>
        </div>
      </div>
    `;
  }

  function renderLogsSubView() {
    const f = state.logsFilter;
    const ld = state.logsData || { items: [], total: 0, page: 1, totalPages: 1 };
    return `
      <div class="adm-controls">
        <div class="adm-filter-bar">
          <select class="adm-select" onchange="window.SCFCAdminApp.updateLogsFilter({ source: this.value, page: 1 }, true)">
            <option value="system" ${f.source === 'system' ? 'selected' : ''}>System Events</option>
            <option value="audit" ${f.source === 'audit' ? 'selected' : ''}>Admin Audit Logs</option>
          </select>
          <input class="adm-input" placeholder="Search logs, USN, correlation ID..." value="${escHtml(f.q)}"
            oninput="window.SCFCAdminApp.updateLogsFilter({ q: this.value, page: 1 })" />
          ${f.source === 'system' ? `
            <select class="adm-select" onchange="window.SCFCAdminApp.updateLogsFilter({ category: this.value, page: 1 }, true)">
              ${['all', 'api', 'email', 'oauth', 'auth', 'db', 'error', 'frontend', 'system'].map(c => `<option value="${c}" ${f.category === c ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
            <select class="adm-select" onchange="window.SCFCAdminApp.updateLogsFilter({ severity: this.value, page: 1 }, true)">
              ${['all', 'info', 'warn', 'error', 'critical'].map(s => `<option value="${s}" ${f.severity === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          ` : ''}
        </div>
        <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminApp.loadSiteMonitoringData()">Search Logs</button>
      </div>
      <div class="adm-table-wrap">
        <table class="adm-table">
          <thead>
            ${f.source === 'audit'
        ? '<tr><th>Timestamp</th><th>Admin</th><th>Action</th><th>Target USN</th><th>Status</th><th>Correlation ID</th></tr>'
        : '<tr><th>Timestamp</th><th>Module</th><th>Severity</th><th>USN</th><th>Diagnostic Details</th><th>Correlation ID</th></tr>'}
          </thead>
          <tbody>
            ${ld.items.length ? ld.items.map(item => f.source === 'audit' ? `
              <tr>
                <td>${escHtml(fmtDate(item.createdAt))}</td>
                <td>${escHtml(item.adminId || 'admin')}</td>
                <td><code>${escHtml(item.action)}</code></td>
                <td>${escHtml(item.targetUsn || '—')}</td>
                <td><span class="adm-badge ${item.status === 'success' ? 'healthy' : 'error'}">${escHtml(item.status)}</span></td>
                <td><code>${escHtml(item.correlationId || '—')}</code></td>
              </tr>
            ` : `
              <tr>
                <td>${escHtml(fmtDate(item.createdAt))}</td>
                <td>${escHtml(item.category)}</td>
                <td><span class="adm-badge ${escHtml(item.severity)}">${escHtml(item.severity)}</span></td>
                <td>${escHtml(item.usn || '—')}</td>
                <td>${escHtml(item.message)}</td>
                <td><code>${escHtml(item.correlationId || '—')}</code></td>
              </tr>
            `).join('') : `<tr><td colspan="6" style="color:var(--adm-muted);">No logs found for the current filters.</td></tr>`}
          </tbody>
        </table>
      </div>
      <div class="adm-pagination">
        <span>Total: ${ld.total} log(s)</span>
        <div style="display:flex; gap:6px;">
          <button type="button" class="adm-pill-btn" ${ld.page <= 1 ? 'disabled' : ''} onclick="window.SCFCAdminApp.updateLogsFilter({ page: ${ld.page - 1} }, true)">← Prev</button>
          <span style="padding:5px 8px;">Page ${ld.page} / ${ld.totalPages}</span>
          <button type="button" class="adm-pill-btn" ${ld.page >= ld.totalPages ? 'disabled' : ''} onclick="window.SCFCAdminApp.updateLogsFilter({ page: ${ld.page + 1} }, true)">Next →</button>
        </div>
      </div>
    `;
  }

  /* =========================================================
     LAYOUT 2 — STUDENT MONITORING (/admin/students)
  ========================================================= */
  function renderStudentsView() {
    const q = state.studentsQuery;
    const sd = state.studentsData;
    const counts = (sd && sd.summaryCounts) || { all: 0, active: 0, less_active: 0, inactive: 0, never_logged_in: 0 };
    const list = (sd && sd.students) || [];
    const topActive = (sd && sd.topActiveStudents) || [];

    const filters = [
      { id: 'all', label: `All (${counts.all})` },
      { id: 'active', label: `Active (${counts.active})` },
      { id: 'less_active', label: `Less Active (${counts.less_active})` },
      { id: 'inactive', label: `Inactive (${counts.inactive})` },
      { id: 'never_logged_in', label: `Never Logged In (${counts.never_logged_in})` }
    ];

    return `
      <!-- 4 SUMMARY CARDS MATCHING REFERENCE LAYOUT 2 -->
      <div class="adm-kpi-row-4">
        <div class="adm-stat-card">
          <div class="adm-stat-icon blue">👥</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Total Students</div>
            <div class="adm-stat-value">${counts.all}</div>
            <div class="adm-stat-sub">Registered accounts</div>
          </div>
        </div>
        <div class="adm-stat-card">
          <div class="adm-stat-icon green">✓</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Active Students</div>
            <div class="adm-stat-value">${counts.active}</div>
            <div class="adm-stat-sub ok">Within ${q.activeDays} days</div>
          </div>
        </div>
        <div class="adm-stat-card">
          <div class="adm-stat-icon amber">⏱</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Inactive Students</div>
            <div class="adm-stat-value">${counts.inactive}</div>
            <div class="adm-stat-sub warn">&gt;${q.inactiveDays} days idle</div>
          </div>
        </div>
        <div class="adm-stat-card">
          <div class="adm-stat-icon purple">👤</div>
          <div class="adm-stat-meta">
            <div class="adm-stat-label">Never Logged In</div>
            <div class="adm-stat-value">${counts.never_logged_in}</div>
            <div class="adm-stat-sub">No recorded login</div>
          </div>
        </div>
      </div>

      <!-- MIDDLE 2-COLUMN: STUDENT ACTIVITY OVERVIEW + STUDENT CATEGORIES DONUT -->
      <div class="adm-grid-main-side">
        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Student Activity Overview</h3>
            <div style="display:flex; align-items:center; gap:12px;">
              <span style="font-size:12px; color:var(--adm-muted);"><span style="color:#38bdf8;">●</span> Active &nbsp;<span style="color:#8b5cf6;">●</span> Inactive</span>
              <select class="adm-select" style="padding:5px 9px; font-size:12px;" onchange="window.SCFCAdminApp.setStudentChartDays(this.value)">
                <option value="7" ${q.chartDays === 7 ? 'selected' : ''}>Last 7 Days</option>
                <option value="14" ${q.chartDays === 14 ? 'selected' : ''}>Last 14 Days</option>
                <option value="30" ${q.chartDays === 30 ? 'selected' : ''}>Last 30 Days</option>
              </select>
            </div>
          </div>
          ${renderDualCurveSvgChart({
      chartId: 'stuActivityChart',
      series: (sd && sd.activitySeries) || [],
      keyA: 'active',
      keyB: 'inactive',
      labelA: 'Active Students',
      labelB: 'Inactive Students',
      colorA: '#38bdf8',
      colorB: '#8b5cf6'
    })}
        </section>

        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Student Categories</h3>
          </div>
          ${renderStudentCategoriesDonut(counts)}
        </section>
      </div>

      <!-- BOTTOM 2-COLUMN: TOP ACTIVE STUDENTS + QUICK ACTIONS -->
      <div class="adm-grid-main-side">
        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Top Active Students</h3>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.scrollToAllStudents()">View All →</button>
          </div>
          <div class="adm-table-wrap">
            <table class="adm-table">
              <thead><tr><th>Name</th><th>USN</th><th>Last Login</th></tr></thead>
              <tbody>
                ${topActive.length ? topActive.map(s => `
                  <tr style="cursor:pointer;" onclick="window.SCFCAdminApp.openStudentProfile('${escHtml(s.usn)}')">
                    <td>
                      <div style="display:flex; align-items:center; gap:9px;">
                        <span class="adm-avatar">${escHtml((s.name || 'S')[0].toUpperCase())}</span>
                        <strong>${escHtml(s.name)}</strong>
                      </div>
                    </td>
                    <td><code>${escHtml(s.usn)}</code></td>
                    <td>${s.lastLoginAt ? escHtml(fmtRelative(s.lastLoginAt)) : escHtml(fmtRelative(s.lastActivityAt))}</td>
                  </tr>
                `).join('') : `<tr><td colspan="3" style="color:var(--adm-muted);">No recorded student logins yet.</td></tr>`}
              </tbody>
            </table>
          </div>
        </section>

        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Quick Actions</h3>
          </div>
          <div class="adm-quick-stack">
            <button type="button" class="adm-quick-btn" onclick="window.SCFCAdminApp.scrollToAllStudents()">👥 View All Students</button>
            <a class="adm-quick-btn" style="text-decoration:none;" href="/api/admin/students/export-report" target="_blank" rel="noopener">⬇ Export Report</a>
            <button type="button" class="adm-quick-btn" onclick="window.SCFCAdminApp.sendNoticeForAudience('${escHtml(q.status)}')">📣 Send Notice</button>
          </div>
        </section>
      </div>

      <!-- PRESERVED ALL STUDENTS DIRECTORY TABLE -->
      <section class="adm-card" id="allStudentsDirectorySection">
        <div class="adm-controls">
          <div>
            <h2 style="margin:0; font-size:17px; font-family:'Outfit',sans-serif;">All Students Directory</h2>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Search by name, USN, or email and open isolated student monitoring profiles</p>
          </div>
          <div class="adm-search-bar">
            <input class="adm-input adm-search-input" id="admStudentSearchInput"
              placeholder="Search by name, USN, or email..." value="${escHtml(q.q)}"
              onkeydown="if(event.key==='Enter') window.SCFCAdminApp.applyStudentSearch(this.value)" />
            <button type="button" class="adm-btn-violet"
              onclick="window.SCFCAdminApp.applyStudentSearch(document.getElementById('admStudentSearchInput').value)">Search</button>
          </div>
        </div>

        <div class="adm-filter-row" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; justify-content:space-between; margin-bottom:14px;">
          <div class="adm-tabs adm-tabs-scroll">
            ${filters.map(f => `
              <button type="button" class="adm-tab-btn ${q.status === f.id ? 'active' : ''}"
                onclick="window.SCFCAdminApp.setStudentStatusFilter('${f.id}')">${escHtml(f.label)}</button>
            `).join('')}
          </div>
          <div style="display:flex; gap:8px; align-items:center; font-size:12px; color:var(--adm-muted);">
            <span>Active ≤</span>
            <select class="adm-select" style="padding:5px 8px; font-size:12px;" onchange="window.SCFCAdminApp.setThresholds(this.value, null)">
              ${[3, 7, 14].map(d => `<option value="${d}" ${q.activeDays === d ? 'selected' : ''}>${d}d</option>`).join('')}
            </select>
            <span>Inactive &gt;</span>
            <select class="adm-select" style="padding:5px 8px; font-size:12px;" onchange="window.SCFCAdminApp.setThresholds(null, this.value)">
              ${[14, 30, 60, 90].map(d => `<option value="${d}" ${q.inactiveDays === d ? 'selected' : ''}>${d}d</option>`).join('')}
            </select>
          </div>
        </div>

        ${sd ? historicalNoticeHtml(sd.trackingStartedAt) : ''}

        <div class="adm-table-wrap adm-desktop-only" style="margin-top:12px;">
          <table class="adm-table">
            <thead>
              <tr>
                <th>Student</th>
                <th>USN</th>
                <th>Email</th>
                <th>Account Status</th>
                <th>Activity</th>
                <th>Last Login</th>
                <th>Last Activity</th>
                <th>Logins</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${!sd ? `<tr><td colspan="9" style="color:var(--adm-muted);">Loading students...</td></tr>` :
        (list.length ? list.map(s => `
                  <tr style="cursor:pointer;" onclick="window.SCFCAdminApp.openStudentProfile('${escHtml(s.usn)}')">
                    <td>
                      <div style="display:flex; align-items:center; gap:9px;">
                        <span class="adm-avatar">${escHtml((s.name || 'S')[0].toUpperCase())}</span>
                        <strong>${escHtml(s.name)}</strong>
                      </div>
                    </td>
                    <td><code>${escHtml(s.usn)}</code></td>
                    <td>${escHtml(s.email || 'Not linked')} ${s.email ? `<span class="adm-badge ${s.emailVerified ? 'healthy' : 'warn'}" style="font-size:10px; padding:1px 6px;">${s.emailVerified ? 'Verified' : 'Unverified'}</span>` : ''}</td>
                    <td><span class="adm-badge ${s.accountStatus === 'suspended' ? 'error' : (s.accountStatus === 'archived' ? 'warn' : 'healthy')}">${escHtml(statusLabel(s.accountStatus || 'active'))}</span></td>
                    <td><span class="adm-badge ${escHtml(s.activityStatus)}">${escHtml(statusLabel(s.activityStatus))}</span></td>
                    <td>${s.lastLoginAt ? escHtml(fmtRelative(s.lastLoginAt)) : 'Not available'}</td>
                    <td>${s.lastActivityAt ? escHtml(fmtRelative(s.lastActivityAt)) : 'Not available'}</td>
                    <td>${s.loginCount}</td>
                    <td>
                      <button type="button" class="adm-pill-btn"
                        onclick="event.stopPropagation(); window.SCFCAdminApp.openStudentProfile('${escHtml(s.usn)}')">👁 View</button>
                    </td>
                  </tr>
                `).join('') : `<tr><td colspan="9" style="color:var(--adm-muted);">No students match your current search or filter.</td></tr>`)
      }
            </tbody>
          </table>
        </div>

        <div class="adm-mobile-cards" style="margin-top:12px;">
          ${!sd ? `<div class="adm-notice">Loading students...</div>` :
        (list.length ? list.map(s => `
              <article class="adm-student-card" onclick="window.SCFCAdminApp.openStudentProfile('${escHtml(s.usn)}')">
                <div class="adm-student-card-head">
                  <div style="display:flex; align-items:center; gap:10px; min-width:0;">
                    <span class="adm-avatar">${escHtml((s.name || 'S')[0].toUpperCase())}</span>
                    <div style="min-width:0;">
                      <div style="font-weight:700; font-size:14px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escHtml(s.name)}</div>
                      <div style="font-size:12px; color:var(--adm-muted);"><code>${escHtml(s.usn)}</code></div>
                    </div>
                  </div>
                  <div style="display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end;">
                    <span class="adm-badge ${s.accountStatus === 'suspended' ? 'error' : 'healthy'}">${escHtml(statusLabel(s.accountStatus || 'active'))}</span>
                    <span class="adm-badge ${escHtml(s.activityStatus)}">${escHtml(statusLabel(s.activityStatus))}</span>
                  </div>
                </div>
                <div class="adm-student-card-meta">
                  <div><strong>Email:</strong> ${escHtml(s.email || 'Not linked')} ${s.email ? (s.emailVerified ? '✓ Verified' : '(Unverified)') : ''}</div>
                  <div><strong>Last Login:</strong> ${s.lastLoginAt ? escHtml(fmtRelative(s.lastLoginAt)) : 'Not available'} · <strong>Last Activity:</strong> ${s.lastActivityAt ? escHtml(fmtRelative(s.lastActivityAt)) : 'Not available'} · <strong>Logins:</strong> ${s.loginCount}</div>
                </div>
                <div style="display:flex; justify-content:flex-end; margin-top:8px;">
                  <button type="button" class="adm-pill-btn"
                    onclick="event.stopPropagation(); window.SCFCAdminApp.openStudentProfile('${escHtml(s.usn)}')">👁 View Profile</button>
                </div>
              </article>
            `).join('') : `<div class="adm-notice">No students match your current search or filter.</div>`)
      }
        </div>

        ${sd ? `
          <div class="adm-pagination">
            <span>Showing ${list.length ? ((sd.page - 1) * sd.limit + 1) : 0}–${(sd.page - 1) * sd.limit + list.length} of ${sd.total} student(s)</span>
            <div style="display:flex; gap:6px;">
              <button type="button" class="adm-pill-btn" ${sd.page <= 1 ? 'disabled' : ''} onclick="window.SCFCAdminApp.setStudentsPage(${sd.page - 1})">← Prev</button>
              <span style="padding:5px 8px;">Page ${sd.page} / ${sd.totalPages}</span>
              <button type="button" class="adm-pill-btn" ${sd.page >= sd.totalPages ? 'disabled' : ''} onclick="window.SCFCAdminApp.setStudentsPage(${sd.page + 1})">Next →</button>
            </div>
          </div>
        ` : ''}
      </section>
    `;
  }

  /* =========================================================
     INDIVIDUAL STUDENT PROFILE (ENHANCED HEADER + QUICK ACTIONS + 6 TABS)
  ========================================================= */
  function fmtDateOrUnavailable(val) {
    if (!val) return 'Not available';
    const d = new Date(val);
    if (isNaN(d.getTime())) return 'Not available';
    return fmtDate(val);
  }

  function renderProfileBanner() {
    if (!state.smBanner) return '';
    const cls = state.smBannerType === 'error' ? 'error' : (state.smBannerType === 'success' ? 'success' : '');
    return `
      <div class="adm-banner show ${cls}" style="display:flex; justify-content:space-between; align-items:center; gap:10px; margin-bottom:14px;">
        <span>${escHtml(state.smBanner)}</span>
        <button type="button" class="adm-pill-btn" style="padding:3px 9px; font-size:11px;" onclick="window.SCFCAdminApp.clearSmBanner()">✕</button>
      </div>
    `;
  }

  function renderQuickActionsPanel(ov) {
    const isDel = Boolean(ov.isDeleted || ov.accountStatus === 'deleted');
    const isSus = !isDel && ov.accountStatus === 'suspended';
    const safeUsn = escHtml(ov.usn);
    const safeName = escHtml(ov.name || ov.usn);
    const safePre = escHtml(ov.preDeletionStatus || 'active');

    let actionsHtml = '';
    if (isDel) {
      actionsHtml = `
        <button type="button" class="adm-quick-action-btn success" ${ov.isRecoveryExpired ? 'disabled title="7-day recovery period has expired"' : ''}
          onclick="window.SCFCAdminMgmt && window.SCFCAdminMgmt.openRestoreModal('${safeUsn}', '${safeName}', '${safePre}')">♻ Restore Account</button>
        <button type="button" class="adm-quick-action-btn danger" ${!ov.canPurge ? 'disabled title="Permanent purge is locked until the 7-day recovery deadline passes"' : ''}
          onclick="window.SCFCAdminMgmt && window.SCFCAdminMgmt.openPurgeModal('${safeUsn}', '${safeName}')">⚠ Permanent Purge</button>
        <a class="adm-quick-action-btn" href="/api/admin/students/${encodeURIComponent(ov.usn)}/export" target="_blank" rel="noopener">⬇ Export Profile</a>
      `;
    } else if (isSus) {
      actionsHtml = `
        <button type="button" class="adm-quick-action-btn success"
          onclick="window.SCFCAdminMgmt && window.SCFCAdminMgmt.reactivateStudentPrompt('${safeUsn}', '${safeName}')">✅ Reactivate Account</button>
        <button type="button" class="adm-quick-action-btn danger"
          onclick="window.SCFCAdminMgmt && window.SCFCAdminMgmt.openDeleteModal('${safeUsn}')">🗑 Soft Delete</button>
        <button type="button" class="adm-quick-action-btn"
          onclick="window.SCFCAdminApp.sendNoticeForStudent('${safeUsn}', '${safeName}')">📣 Send Notice</button>
        <a class="adm-quick-action-btn" href="/api/admin/students/${encodeURIComponent(ov.usn)}/export" target="_blank" rel="noopener">⬇ Export Profile</a>
      `;
    } else {
      actionsHtml = `
        <button type="button" class="adm-quick-action-btn warn"
          onclick="window.SCFCAdminMgmt && window.SCFCAdminMgmt.openSuspendModal('${safeUsn}', '${safeName}')">⛔ Suspend Account</button>
        <button type="button" class="adm-quick-action-btn danger"
          onclick="window.SCFCAdminMgmt && window.SCFCAdminMgmt.openDeleteModal('${safeUsn}')">🗑 Soft Delete</button>
        <button type="button" class="adm-quick-action-btn"
          onclick="window.SCFCAdminApp.sendNoticeForStudent('${safeUsn}', '${safeName}')">📣 Send Notice</button>
        <a class="adm-quick-action-btn" href="/api/admin/students/${encodeURIComponent(ov.usn)}/export" target="_blank" rel="noopener">⬇ Export Profile</a>
      `;
    }

    return `
      <div class="adm-quick-panel" id="admStudentQuickActions">
        <div class="adm-quick-panel-head">
          <span class="adm-quick-panel-title">⚡ Account Quick Actions</span>
          <span style="font-size:11.5px; color:var(--adm-muted);">
            Current Status: <strong>${escHtml(statusLabel(ov.accountStatus || 'active'))}</strong>
          </span>
        </div>
        <div class="adm-quick-panel-grid">
          ${actionsHtml}
        </div>
      </div>
    `;
  }

  function renderStudentProfileView() {
    if (state.profileLoading || !state.profileData) {
      return `
        <section class="adm-card">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.backToAllStudents()">← Back to All Students</button>
          <p style="margin-top:16px; color:var(--adm-muted);">${state.profileLoading ? 'Loading student profile...' : 'Student profile unavailable.'}</p>
        </section>
      `;
    }

    const p = state.profileData;
    const ov = p.overview;
    const tabs = [
      { id: 'overview', label: 'Overview' },
      { id: 'loginHistory', label: 'Login History' },
      { id: 'passwordHistory', label: 'Password History' },
      { id: 'activityTimeline', label: 'Activity Timeline' },
      { id: 'security', label: 'Security' },
      { id: 'devices', label: 'Devices' }
    ];

    let tabHtml = '';
    if (state.profileTab === 'overview') {
      tabHtml = `
        <div class="adm-split-2">
          <div>
            <h4 style="margin:0 0 10px;">Account Overview</h4>
            <div class="adm-kv-row"><span>Full Name</span><span>${escHtml(ov.name)}</span></div>
            <div class="adm-kv-row"><span>USN</span><span><code>${escHtml(ov.usn)}</code></span></div>
            <div class="adm-kv-row"><span>Email</span><span>${escHtml(ov.email || 'Not linked')} ${ov.email ? (ov.emailVerified ? '(Verified)' : '(Unverified)') : ''}</span></div>
            <div class="adm-kv-row"><span>Registration Date</span><span>${escHtml(fmtDateOrUnavailable(ov.registrationDate))}</span></div>
            <div class="adm-kv-row"><span>First Login</span><span>${escHtml(fmtDateOrUnavailable(ov.firstLoginAt))}</span></div>
            <div class="adm-kv-row"><span>Last Login</span><span>${escHtml(fmtDateOrUnavailable(ov.lastLoginAt))}</span></div>
            <div class="adm-kv-row"><span>Last Activity</span><span>${escHtml(fmtDateOrUnavailable(ov.lastActivityAt))}</span></div>
            <div class="adm-kv-row"><span>Last Logout</span><span>${escHtml(fmtDateOrUnavailable(ov.lastLogoutAt))}</span></div>
          </div>
          <div>
            <h4 style="margin:0 0 10px;">Activity &amp; Security Summary</h4>
            <div class="adm-kpi-row-2" style="margin-bottom:14px;">
              <div class="adm-stat-card"><div class="adm-stat-icon blue">🔑</div><div class="adm-stat-meta"><div class="adm-stat-label">Total Logins</div><div class="adm-stat-value">${p.loginHistory.totalLogins}</div></div></div>
              <div class="adm-stat-card"><div class="adm-stat-icon amber">⚠</div><div class="adm-stat-meta"><div class="adm-stat-label">Failed Logins</div><div class="adm-stat-value">${p.loginHistory.failedLogins}</div></div></div>
              <div class="adm-stat-card"><div class="adm-stat-icon purple">🔁</div><div class="adm-stat-meta"><div class="adm-stat-label">Password Resets</div><div class="adm-stat-value">${p.passwordHistory.resetRequestsCount}</div></div></div>
              <div class="adm-stat-card"><div class="adm-stat-icon green">✓</div><div class="adm-stat-meta"><div class="adm-stat-label">Password Changes</div><div class="adm-stat-value">${p.passwordHistory.passwordChangesCount}</div></div></div>
            </div>
            <div class="adm-kv-row"><span>Active Semester</span><span>${escHtml(ov.activeSemesterId)}</span></div>
            <div class="adm-kv-row"><span>Total Subjects Tracked</span><span>${ov.totalSubjectsCount}</span></div>
            <div class="adm-kv-row"><span>NPTEL Courses Tracked</span><span>${ov.nptelCoursesCount}</span></div>
            <div class="adm-kv-row"><span>Account Age</span><span>${ov.registrationDate ? `${ov.accountAgeDays} day(s)` : 'Not available'}</span></div>
          </div>
        </div>
      `;
    } else if (state.profileTab === 'loginHistory') {
      const lh = p.loginHistory;
      const lf = state.loginFilter || { q: '', status: 'all', from: '', to: '', page: 1 };
      const events = lh.events || [];
      tabHtml = `
        <div class="adm-kpi-row-4" style="margin-bottom:14px;">
          <div class="adm-stat-card"><div class="adm-stat-icon blue">🔑</div><div class="adm-stat-meta"><div class="adm-stat-label">Successful Logins</div><div class="adm-stat-value">${lh.totalLogins}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon red">⚠</div><div class="adm-stat-meta"><div class="adm-stat-label">Failed Attempts</div><div class="adm-stat-value">${lh.failedLogins}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon green">🕒</div><div class="adm-stat-meta"><div class="adm-stat-label">Last Login</div><div class="adm-stat-value" style="font-size:13px;">${escHtml(fmtDateOrUnavailable(lh.lastLoginAt))}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon purple">🚪</div><div class="adm-stat-meta"><div class="adm-stat-label">Last Logout</div><div class="adm-stat-value" style="font-size:13px;">${escHtml(fmtDateOrUnavailable(lh.lastLogoutAt))}</div></div></div>
        </div>

        <div class="adm-controls" style="margin-bottom:12px;">
          <div class="adm-filter-bar">
            <input class="adm-input" placeholder="Search browser, OS, IP hash, reason..." value="${escHtml(lf.q)}"
              oninput="window.SCFCAdminApp.setLoginFilter({ q: this.value, page: 1 }, false)"
              onkeydown="if(event.key==='Enter') window.SCFCAdminApp.setLoginFilter({ page: 1 }, true)" />
            <select class="adm-select" onchange="window.SCFCAdminApp.setLoginFilter({ status: this.value, page: 1 }, true)">
              <option value="all" ${lf.status === 'all' ? 'selected' : ''}>All Login Events</option>
              <option value="login_success" ${lf.status === 'login_success' ? 'selected' : ''}>Successful Logins</option>
              <option value="login_failed" ${lf.status === 'login_failed' ? 'selected' : ''}>Failed Attempts</option>
              <option value="logout" ${lf.status === 'logout' ? 'selected' : ''}>Logouts</option>
              <option value="login_lockout" ${lf.status === 'login_lockout' ? 'selected' : ''}>Lockouts</option>
            </select>
            <input type="date" class="adm-input" value="${escHtml(lf.from)}" title="From Date"
              onchange="window.SCFCAdminApp.setLoginFilter({ from: this.value, page: 1 }, true)" />
            <input type="date" class="adm-input" value="${escHtml(lf.to)}" title="To Date"
              onchange="window.SCFCAdminApp.setLoginFilter({ to: this.value, page: 1 }, true)" />
          </div>
          <div style="display:flex; gap:8px;">
            <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminApp.setLoginFilter({ page: 1 }, true)">Apply Filters</button>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.loadRouteData()">↻ Refresh</button>
          </div>
        </div>

        ${events.length ? `
          <div class="adm-table-wrap adm-desktop-only">
            <table class="adm-table">
              <thead><tr><th>Date &amp; Time</th><th>Status</th><th>Device / OS</th><th>Browser</th><th>Masked IP</th><th>Session / Failure Details</th></tr></thead>
              <tbody>
                ${events.map(ev => `
                  <tr>
                    <td style="white-space:nowrap;">${escHtml(fmtDate(ev.createdAt))}</td>
                    <td><span class="adm-badge ${ev.status === 'failed' ? 'error' : (ev.status === 'warning' ? 'warn' : (ev.eventType === 'login_success' ? 'healthy' : 'info'))}">${escHtml(ev.eventType)}</span></td>
                    <td>${escHtml(ev.device ? `${ev.device.deviceType || 'Unknown'} · ${ev.device.os || 'Unknown'}` : 'Not available')}</td>
                    <td>${escHtml((ev.device && ev.device.browser) || 'Not available')}</td>
                    <td><code>${escHtml(ev.ipHash ? `${String(ev.ipHash).slice(0, 8)}…` : 'Not available')}</code></td>
                    <td>${escHtml((ev.metadata && ev.metadata.reason) || ev.summary)}${ev.correlationId ? ` <small style="color:var(--adm-muted);">(${escHtml(ev.correlationId)})</small>` : ''}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <div class="adm-mobile-cards">
            ${events.map(ev => `
              <div class="adm-mobile-card">
                <div style="display:flex; justify-content:space-between; gap:8px; align-items:center;">
                  <code>${escHtml(ev.eventType)}</code>
                  <span class="adm-badge ${ev.status === 'failed' ? 'error' : 'healthy'}">${escHtml(ev.status)}</span>
                </div>
                <div style="font-size:12px;">${escHtml((ev.metadata && ev.metadata.reason) || ev.summary)}</div>
                <div style="font-size:11.5px; color:var(--adm-muted);">${escHtml(ev.device ? `${ev.device.deviceType} · ${ev.device.browser} / ${ev.device.os}` : 'Device unknown')} · IP: ${escHtml(ev.ipHash ? `${String(ev.ipHash).slice(0, 8)}…` : '—')}</div>
                <div style="font-size:11px; color:var(--adm-muted);">${escHtml(fmtDate(ev.createdAt))}</div>
              </div>
            `).join('')}
          </div>
        ` : `<div class="adm-notice">No login events recorded matching these filters since tracking began (${escHtml(fmtDate(p.trackingStartedAt))}).</div>`}

        <div class="adm-pagination">
          <span>Total: ${Number(lh.total || events.length)} event(s)</span>
          <div style="display:flex; gap:6px;">
            <button type="button" class="adm-pill-btn" ${(lh.page || 1) <= 1 ? 'disabled' : ''} onclick="window.SCFCAdminApp.setLoginFilter({ page: ${(lh.page || 1) - 1} }, true)">← Prev</button>
            <span style="padding:5px 8px;">Page ${lh.page || 1} / ${lh.totalPages || 1}</span>
            <button type="button" class="adm-pill-btn" ${(lh.page || 1) >= (lh.totalPages || 1) ? 'disabled' : ''} onclick="window.SCFCAdminApp.setLoginFilter({ page: ${(lh.page || 1) + 1} }, true)">Next →</button>
          </div>
        </div>
      `;
    } else if (state.profileTab === 'passwordHistory') {
      const ph = p.passwordHistory;
      tabHtml = `
        <div class="adm-notice" style="margin-bottom:14px;">Security guarantee: Passwords, cryptographic hashes, password reset tokens, and session secrets are never stored in logs or exposed to administrators.</div>
        <div class="adm-kpi-row-6" style="margin-bottom:14px;">
          <div class="adm-stat-card"><div class="adm-stat-icon purple">📩</div><div class="adm-stat-meta"><div class="adm-stat-label">Reset Requests</div><div class="adm-stat-value">${ph.resetRequestsCount}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon green">✓</div><div class="adm-stat-meta"><div class="adm-stat-label">Successful Resets</div><div class="adm-stat-value">${Number(ph.successfulResetsCount || 0)}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon blue">🔐</div><div class="adm-stat-meta"><div class="adm-stat-label">Password Changes</div><div class="adm-stat-value">${ph.passwordChangesCount}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon red">✕</div><div class="adm-stat-meta"><div class="adm-stat-label">Failed Resets</div><div class="adm-stat-value">${ph.failedResetsCount}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon amber">⏳</div><div class="adm-stat-meta"><div class="adm-stat-label">Expired Links</div><div class="adm-stat-value">${Number(ph.expiredResetsCount || 0)}</div></div></div>
          <div class="adm-stat-card"><div class="adm-stat-icon indigo">🕒</div><div class="adm-stat-meta"><div class="adm-stat-label">Last Reset</div><div class="adm-stat-value" style="font-size:12px;">${escHtml(fmtDateOrUnavailable(ph.lastPasswordResetAt))}</div></div></div>
        </div>
        ${renderStudentEventsTable(ph.events, 'No password or recovery-email events recorded for this student yet.')}
      `;
    } else if (state.profileTab === 'activityTimeline') {
      const at = p.activityTimeline;
      const af = state.activityFilter || { filter: 'all', page: 1 };
      const actChips = [
        { id: 'all', label: 'All Activity' },
        { id: 'auth', label: 'Authentication' },
        { id: 'account', label: 'Account Changes' },
        { id: 'academic', label: 'Academic Activity' },
        { id: 'security', label: 'Security Events' },
        { id: 'admin', label: 'Administrative Actions' }
      ];
      const actEvents = at.events || [];
      tabHtml = `
        <div class="adm-tabs adm-tabs-scroll" style="margin-bottom:14px;">
          ${actChips.map(c => `
            <button type="button" class="adm-tab-btn ${(af.filter || 'all') === c.id ? 'active' : ''}"
              onclick="window.SCFCAdminApp.setActivityFilter({ filter: '${c.id}', page: 1 }, true)">${escHtml(c.label)}</button>
          `).join('')}
        </div>

        ${actEvents.length ? `
          <div class="adm-table-wrap adm-desktop-only">
            <table class="adm-table">
              <thead><tr><th>Timestamp</th><th>Category</th><th>Event</th><th>Status</th><th>Source</th><th>Description</th></tr></thead>
              <tbody>
                ${actEvents.map(ev => `
                  <tr>
                    <td style="white-space:nowrap;">${escHtml(fmtDate(ev.createdAt))}</td>
                    <td><span class="adm-badge info">${escHtml(ev.category || 'auth')}</span></td>
                    <td><code>${escHtml(ev.eventType)}</code></td>
                    <td><span class="adm-badge ${ev.status === 'failed' ? 'error' : (ev.status === 'warning' ? 'warn' : 'healthy')}">${escHtml(ev.status || 'info')}</span></td>
                    <td>${escHtml(ev.source || (ev.device ? `${ev.device.browser} / ${ev.device.os}` : 'Server'))}</td>
                    <td>${escHtml(ev.summary)}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <div class="adm-mobile-cards">
            ${actEvents.map(ev => `
              <div class="adm-mobile-card">
                <div style="display:flex; justify-content:space-between; gap:8px;">
                  <code>${escHtml(ev.eventType)}</code>
                  <span class="adm-badge info">${escHtml(ev.category || 'auth')}</span>
                </div>
                <div style="font-size:12.5px;">${escHtml(ev.summary)}</div>
                <div style="font-size:11px; color:var(--adm-muted);">${escHtml(fmtDate(ev.createdAt))} · ${escHtml(ev.source || (ev.device ? `${ev.device.browser}/${ev.device.os}` : 'Server'))}</div>
              </div>
            `).join('')}
          </div>
        ` : `<div class="adm-notice">No chronological activity events recorded for this filter since tracking began.</div>`}

        <div class="adm-pagination">
          <span>Total: ${Number(at.total || actEvents.length)} event(s)</span>
          <div style="display:flex; gap:6px;">
            <button type="button" class="adm-pill-btn" ${(at.page || 1) <= 1 ? 'disabled' : ''} onclick="window.SCFCAdminApp.setActivityFilter({ page: ${(at.page || 1) - 1} }, true)">← Prev</button>
            <span style="padding:5px 8px;">Page ${at.page || 1} / ${at.totalPages || 1}</span>
            <button type="button" class="adm-pill-btn" ${(at.page || 1) >= (at.totalPages || 1) ? 'disabled' : ''} onclick="window.SCFCAdminApp.setActivityFilter({ page: ${(at.page || 1) + 1} }, true)">Next →</button>
          </div>
        </div>

        ${(at.legacyHistory && at.legacyHistory.length) ? `
          <h4 style="margin:18px 0 8px;">Student Account History Log</h4>
          <div class="adm-table-wrap">
            <table class="adm-table">
              <thead><tr><th>Recorded Time</th><th>Summary</th></tr></thead>
              <tbody>
                ${at.legacyHistory.map(h => `<tr><td>${escHtml(h.timestamp || '—')}</td><td>${escHtml(h.text || '—')}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        ` : ''}
      `;
    } else if (state.profileTab === 'security') {
      const sec = p.security;
      const tier = sec.securityLevel || 'normal';
      const tierLabel = tier === 'critical' ? 'Critical Attention' : (tier === 'warning' ? 'Warning' : 'Normal');
      const susHist = sec.suspensionHistory || [];
      const alerts = sec.securityAlerts || [];
      const secEvents = sec.recentSecurityEvents || [];
      tabHtml = `
        <div class="adm-card-head" style="margin-bottom:14px;">
          <div>
            <h4 style="margin:0;">Account Security Posture</h4>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Based strictly on recorded verification, login lockouts, suspension state &amp; reset telemetry</p>
          </div>
          <span class="adm-sec-tier ${escHtml(tier)}">● ${escHtml(tierLabel)}</span>
        </div>

        <div class="adm-kv-grid" style="margin-bottom:16px;">
          <div class="adm-kv-row"><span>Email Verification Status</span><span><span class="adm-badge ${sec.emailVerified ? 'healthy' : 'warn'}">${sec.emailVerified ? 'Verified' : 'Unverified'}</span></span></div>
          <div class="adm-kv-row"><span>Account Status</span><span><span class="adm-badge ${sec.isDeleted || sec.accountStatus === 'suspended' ? 'error' : 'healthy'}">${escHtml(statusLabel(sec.accountStatus))}</span></span></div>
          <div class="adm-kv-row"><span>Total Failed Logins</span><span>${sec.failedLoginCount}</span></div>
          <div class="adm-kv-row"><span>Failed Logins (24h)</span><span><span class="adm-badge ${sec.repeatedFailureAlert ? 'error' : 'healthy'}">${sec.recentFailedLogins24h}</span></span></div>
          <div class="adm-kv-row"><span>Login Lockouts</span><span>${Number(sec.lockoutsCount || 0)}</span></div>
          <div class="adm-kv-row"><span>Suspicious Activity</span><span><span class="adm-badge ${sec.suspiciousActivityDetected ? 'error' : 'healthy'}">${sec.suspiciousActivityDetected ? 'Detected' : 'None Recorded'}</span></span></div>
          <div class="adm-kv-row"><span>Failed Reset Attempts</span><span>${sec.failedResetCount}</span></div>
          <div class="adm-kv-row"><span>Last Failed Login</span><span>${escHtml(fmtDateOrUnavailable(sec.lastFailedLoginAt))}</span></div>
          <div class="adm-kv-row"><span>Recorded Device Profiles</span><span>${sec.multiDeviceCount}</span></div>
          <div class="adm-kv-row"><span>Blocked Login Attempts</span><span>${Number(sec.blockedAttemptsCount || 0)}</span></div>
        </div>

        <h4 style="margin:0 0 8px;">Security Alerts</h4>
        ${alerts.length ? `
          <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:16px;">
            ${alerts.map(al => `
              <div class="adm-banner show ${al.level === 'critical' ? 'error' : 'warn'}" style="margin:0;">
                <strong>${escHtml(al.level.toUpperCase())}:</strong> ${escHtml(al.message)}
              </div>
            `).join('')}
          </div>
        ` : `<div class="adm-notice" style="margin-bottom:16px;">No active security alerts recorded for this student.</div>`}

        <h4 style="margin:0 0 8px;">Account Suspension &amp; Reactivation History</h4>
        ${susHist.length ? `
          <div class="adm-table-wrap" style="margin-bottom:16px;">
            <table class="adm-table">
              <thead><tr><th>Action</th><th>Reason</th><th>Actor</th><th>Timestamp</th></tr></thead>
              <tbody>
                ${susHist.map(h => `
                  <tr>
                    <td><span class="adm-badge ${h.action === 'suspended' ? 'error' : 'healthy'}">${escHtml(h.action)}</span></td>
                    <td>${escHtml(h.reason || '—')}</td>
                    <td>${escHtml(h.actor || 'admin')}</td>
                    <td style="white-space:nowrap;">${escHtml(fmtDate(h.at))}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : `<div class="adm-notice" style="margin-bottom:16px;">No suspension or reactivation actions recorded for this student.</div>`}

        <h4 style="margin:0 0 8px;">Recent Security Events</h4>
        ${renderStudentEventsTable(secEvents, 'No security incidents recorded for this student.')}
      `;
    } else if (state.profileTab === 'devices') {
      const devs = p.devices.knownDevices || [];
      tabHtml = `
        <div class="adm-notice" style="margin-bottom:14px;">${escHtml(p.devices.sessionArchitectureNote || 'Device telemetry reflects recorded HTTP user-agent headers without invasive fingerprinting.')}</div>
        ${devs.length ? `
          <div class="adm-table-wrap adm-desktop-only">
            <table class="adm-table">
              <thead><tr><th>Device Name / Type</th><th>Operating System</th><th>Browser</th><th>First Seen</th><th>Last Seen</th><th>Last Associated Login</th><th>Last Event</th></tr></thead>
              <tbody>
                ${devs.map(d => `
                  <tr>
                    <td>${escHtml(d.deviceType || 'Unknown')}</td>
                    <td>${escHtml(d.os || 'Unknown')}</td>
                    <td>${escHtml(d.browser || 'Unknown')}</td>
                    <td style="white-space:nowrap;">${escHtml(fmtDate(d.firstSeenAt))}</td>
                    <td style="white-space:nowrap;">${escHtml(fmtDate(d.lastSeenAt))}</td>
                    <td style="white-space:nowrap;">${escHtml(fmtDateOrUnavailable(d.lastLoginAt || ov.lastLoginAt))}</td>
                    <td><code>${escHtml(d.lastEvent || '—')}</code></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          <div class="adm-mobile-cards">
            ${devs.map(d => `
              <div class="adm-mobile-card">
                <div><strong>${escHtml(d.deviceType || 'Device')}</strong> · ${escHtml(d.browser)} on ${escHtml(d.os)}</div>
                <div style="font-size:12px; color:var(--adm-muted);">First Seen: ${escHtml(fmtDate(d.firstSeenAt))}</div>
                <div style="font-size:12px; color:var(--adm-muted);">Last Seen: ${escHtml(fmtDate(d.lastSeenAt))} · <code>${escHtml(d.lastEvent || '—')}</code></div>
              </div>
            `).join('')}
          </div>
        ` : `<div class="adm-notice">Device telemetry unavailable — no user-agent device records exist for this student since tracking began (${escHtml(fmtDate(p.trackingStartedAt))}).</div>`}
      `;
    }

    const acctBadgeCls = ov.isDeleted || ov.accountStatus === 'suspended' ? 'error' : (ov.accountStatus === 'archived' ? 'warn' : 'healthy');

    return `
      ${renderProfileBanner()}
      <section class="adm-card">
        <div class="adm-controls" style="margin-bottom:16px;">
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.backToAllStudents()">← Back to All Students</button>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.sendNoticeForStudent('${escHtml(ov.usn)}', '${escHtml(ov.name)}')">📣 Send Notice</button>
            <a class="adm-pill-btn" style="text-decoration:none;" href="/api/admin/students/${encodeURIComponent(ov.usn)}/export" target="_blank" rel="noopener">⬇ Export Profile</a>
          </div>
        </div>

        <div class="adm-profile-header">
          <div style="display:flex; align-items:center; gap:14px; min-width:0;">
            <span class="adm-avatar" style="width:52px; height:52px; font-size:20px;">${escHtml((ov.name || 'S')[0].toUpperCase())}</span>
            <div style="min-width:0;">
              <h2 style="margin:0; font-family:'Outfit',sans-serif; font-size:22px; word-break:break-word;">${escHtml(ov.name)}</h2>
              <div style="font-size:13px; color:var(--adm-muted); margin-top:4px; display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <code>${escHtml(ov.usn)}</code> ·
                <span>${escHtml(ov.email || 'No email linked')}</span>
                ${ov.email ? `<span class="adm-badge ${ov.emailVerified ? 'healthy' : 'warn'}">${ov.emailVerified ? 'Email Verified ✓' : 'Email Unverified'}</span>` : ''}
                <span class="adm-badge ${acctBadgeCls}">Status: ${escHtml(statusLabel(ov.accountStatus || 'active'))}</span>
                <span class="adm-badge ${escHtml(ov.activityStatus)}">${escHtml(statusLabel(ov.activityStatus))}</span>
              </div>
            </div>
          </div>
          <div class="adm-profile-meta">
            <div><strong>Registered On:</strong> ${escHtml(fmtDateOrUnavailable(ov.registrationDate))}</div>
            <div style="margin-top:3px;"><strong>First Login:</strong> ${escHtml(fmtDateOrUnavailable(ov.firstLoginAt))}</div>
            <div style="margin-top:3px;"><strong>Last Login:</strong> ${escHtml(fmtDateOrUnavailable(ov.lastLoginAt))}</div>
            <div style="margin-top:3px;"><strong>Last Activity:</strong> ${escHtml(fmtDateOrUnavailable(ov.lastActivityAt))}</div>
          </div>
        </div>

        ${ov.isDeleted ? `
          <div class="adm-banner show error" style="margin:12px 0;">
            <strong>Deleted (7-Day Recovery Queue):</strong> Deleted on ${escHtml(fmtDate(ov.deletedAt))} by ${escHtml(ov.deletedBy || 'admin')} —
            Reason: ${escHtml(ov.deletionReason || 'N/A')} ·
            ${ov.isRecoveryExpired ? 'Recovery deadline expired (eligible for permanent purge).' : `Recoverable until ${escHtml(fmtDate(ov.restoreUntil))}`}
          </div>
        ` : (ov.accountStatus === 'suspended' ? `
          <div class="adm-banner show error" style="margin:12px 0;">
            <strong>Account Suspended:</strong> ${escHtml(ov.suspensionReason || 'Suspended by administrator')}
            ${ov.suspendedAt ? ` (since ${escHtml(fmtDate(ov.suspendedAt))})` : ''}
          </div>
        ` : '')}

        ${historicalNoticeHtml(p.trackingStartedAt)}

        <div style="margin-top:14px;">
          ${renderQuickActionsPanel(ov)}
        </div>

        <div class="adm-tabs adm-tabs-scroll" style="margin:0 0 16px;">
          ${tabs.map(t => `
            <button type="button" class="adm-tab-btn ${state.profileTab === t.id ? 'active' : ''}"
              onclick="window.SCFCAdminApp.setProfileTab('${t.id}')">${escHtml(t.label)}</button>
          `).join('')}
        </div>

        ${tabHtml}
      </section>
    `;
  }

  function renderStudentEventsTable(events, emptyText) {
    if (!events || !events.length) {
      return `<div class="adm-notice">${escHtml(emptyText)}</div>`;
    }
    return `
      <div class="adm-table-wrap">
        <table class="adm-table">
          <thead><tr><th>Timestamp</th><th>Event</th><th>Status</th><th>Device</th><th>Summary</th></tr></thead>
          <tbody>
            ${events.map(ev => `
              <tr>
                <td>${escHtml(fmtDate(ev.createdAt))}</td>
                <td><code>${escHtml(ev.eventType)}</code></td>
                <td><span class="adm-badge ${escHtml(ev.status)}">${escHtml(ev.status)}</span></td>
                <td>${escHtml(ev.device ? `${ev.device.browser} / ${ev.device.os}` : '—')}</td>
                <td>${escHtml(ev.summary)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  /* =========================================================
     COMMUNICATION CENTER (/admin/communications/*)
  ========================================================= */
  function renderCommunicationsView() {
    const cd = state.commsData;
    const sum = (cd && cd.summary) || { totalStudents: 0, totalCampaigns: 0, completedCampaigns: 0, scheduledCampaigns: 0, failedCampaigns: 0, announcementsCount: 0 };
    const tabs = [
      { id: 'campaigns', label: 'Email Campaigns', icon: '✉', path: '/admin/communications/campaigns' },
      { id: 'notifications', label: 'Website Notifications', icon: '🔔', path: '/admin/communications/notifications' },
      { id: 'history', label: 'Campaign History', icon: '🕒', path: '/admin/communications/history' },
      { id: 'delivery', label: 'Delivery Status', icon: '📊', path: '/admin/communications/delivery' }
    ];

    return `
      <div class="adm-tabs adm-tabs-scroll">
        ${tabs.map(t => `
          <button type="button" class="adm-tab-btn ${state.commsTab === t.id ? 'active' : ''}"
            onclick="window.SCFCAdminApp.navigate('${t.path}')">${t.icon} ${escHtml(t.label)}</button>
        `).join('')}
      </div>

      ${state.commsBanner ? `<div class="adm-banner show ${escHtml(state.commsBannerType)}" style="margin-bottom:0;">${escHtml(state.commsBanner)}</div>` : ''}

      <div class="adm-kpi-row-6">
        <div class="adm-stat-card"><div class="adm-stat-icon purple">👥</div><div class="adm-stat-meta"><div class="adm-stat-label">Eligible Students</div><div class="adm-stat-value">${sum.totalStudents}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon blue">📨</div><div class="adm-stat-meta"><div class="adm-stat-label">Total Campaigns</div><div class="adm-stat-value">${sum.totalCampaigns}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon green">✓</div><div class="adm-stat-meta"><div class="adm-stat-label">Completed</div><div class="adm-stat-value">${sum.completedCampaigns}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon amber">🕒</div><div class="adm-stat-meta"><div class="adm-stat-label">Scheduled</div><div class="adm-stat-value">${sum.scheduledCampaigns}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon red">❗</div><div class="adm-stat-meta"><div class="adm-stat-label">Failed</div><div class="adm-stat-value">${sum.failedCampaigns}</div></div></div>
        <div class="adm-stat-card"><div class="adm-stat-icon indigo">🔔</div><div class="adm-stat-meta"><div class="adm-stat-label">Announcements</div><div class="adm-stat-value">${sum.announcementsCount}</div></div></div>
      </div>

      ${state.commsTab === 'campaigns' ? `${renderComposeTab()}${renderCampaignsTab()}` : ''}
      ${state.commsTab === 'notifications' ? renderWebsiteNotificationsTab() : ''}
      ${state.commsTab === 'history' ? renderHistoryTab() : ''}
      ${state.commsTab === 'delivery' ? renderCampaignsTab() : ''}
    `;
  }

  function computeSelectedAudienceCount() {
    const counts = (state.commsData && state.commsData.audienceCounts) || { all: 0, active: 0, less_active: 0, inactive: 0, never_logged_in: 0, selected: 0 };
    const t = state.commsDraft.audienceType;
    if (t === 'selected') return state.commsDraft.selectedUsns.length;
    return Number(counts[t] || 0);
  }

  function buildLivePreviewInnerHtml() {
    const d = state.commsDraft;
    const title = d.title.trim() || 'Your Announcement Title Here';
    const subj = d.emailSubject.trim() || title;
    const cat = d.category || 'General Announcement';
    const bodyHtml = sanitizePreviewHtml(d.htmlContent);
    const pubDate = fmtShortDate(d.publishAt);
    const actionBtn = d.actionText.trim()
      ? `<div style="margin-top:16px;"><span class="adm-btn-violet" style="display:inline-flex; pointer-events:none;">${escHtml(d.actionText.trim())} →</span></div>`
      : '';

    if (state.commsPreviewMode === 'email') {
      return `
        <div class="adm-preview-sheet" style="background:#0b1024; color:#f1f5f9; border-color:rgba(139,92,246,0.35);">
          <div class="adm-preview-sheet-head">
            <span style="font-weight:800;">SCFC StudentOS Email</span>
            <span class="adm-badge purple">${escHtml(cat)}</span>
          </div>
          <div class="adm-preview-sheet-body">
            <div style="font-size:11.5px; color:#94a3c4; margin-bottom:10px;">Subject: <strong style="color:#fff;">${escHtml(subj)}</strong></div>
            <h3 style="margin:0 0 8px; color:#fff; font-size:18px;">${escHtml(title)}</h3>
            <p style="margin:0 0 10px; color:#cbd5e1;">Dear <strong>Student</strong>,</p>
            <div style="color:#cbd5e1;">${bodyHtml}</div>
            ${actionBtn}
            <div style="margin-top:18px; padding-top:12px; border-top:1px solid rgba(255,255,255,0.1); font-size:11.5px; color:#94a3c4;">
              Published: ${escHtml(pubDate)} · SCFC StudentOS Official Communication
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="adm-preview-sheet">
        <div class="adm-preview-sheet-head">
          <div style="display:flex; align-items:center; gap:9px;">
            <span style="width:28px; height:28px; border-radius:8px; background:linear-gradient(135deg,#6366f1,#8b5cf6); display:inline-flex; align-items:center; justify-content:center; font-size:14px;">◆</span>
            <strong style="font-family:'Outfit',sans-serif;">SCFC StudentOS</strong>
          </div>
          <span style="padding:4px 10px; border-radius:999px; font-size:11px; font-weight:700; background:rgba(139,92,246,0.35); color:#e9d5ff;">${escHtml(cat)}</span>
        </div>
        <div class="adm-preview-sheet-body">
          <h3 style="margin:0 0 8px; font-size:18px; font-family:'Outfit',sans-serif; color:#1e1b4b;">${escHtml(title)}</h3>
          <p style="margin:0 0 8px; font-weight:600; color:#334155;">Dear Student,</p>
          <div style="color:#334155;">${bodyHtml}</div>
          ${actionBtn}
          <div style="margin-top:18px; padding-top:10px; border-top:1px solid #e2e8f0; display:flex; justify-content:space-between; font-size:11.5px; color:#64748b;">
            <span>Published: ${escHtml(pubDate)}</span>
            <span>SCFC StudentOS Notice</span>
          </div>
        </div>
      </div>
    `;
  }

  function updateLivePreviewOnly() {
    const mount = document.getElementById('admLivePreviewMount');
    if (mount) mount.innerHTML = buildLivePreviewInnerHtml();
  }

  function renderComposeTab() {
    const d = state.commsDraft;
    const counts = (state.commsData && state.commsData.audienceCounts) || { all: 0, active: 0, less_active: 0, inactive: 0, never_logged_in: 0, selected: 0 };
    const cap = state.commsPolicy || { liveEmailCapable: false, gmailReady: false };
    const finalCount = computeSelectedAudienceCount();

    const audienceOptions = [
      { id: 'all', label: 'All Registered Students', count: counts.all },
      { id: 'active', label: 'Active Students', count: counts.active },
      { id: 'less_active', label: 'Less Active Students', count: counts.less_active },
      { id: 'inactive', label: 'Inactive Students', count: counts.inactive },
      { id: 'never_logged_in', label: 'Never Logged In', count: counts.never_logged_in },
      { id: 'selected', label: 'Selected Students', count: d.selectedUsns.length }
    ];

    const channelOptions = [
      { id: 'email', label: 'Email', desc: 'Gmail API bulk dispatch' },
      { id: 'in_app', label: 'In-App', desc: 'Student dashboard notification' },
      { id: 'both', label: 'Both', desc: 'Email + In-App notification' }
    ];

    const categories = ['General Announcement', 'New Feature', 'Website Update', 'Important Notice', 'Maintenance'];

    return `
      <!-- TWO-COLUMN COMPOSER + LIVE PREVIEW MATCHING LAYOUT 3 -->
      <div class="adm-split-2">
        <section class="adm-card">
          <div class="adm-card-head" style="margin-bottom:12px;">
            <div>
              <h3 class="adm-card-title">📢 Compose Announcement</h3>
              <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Create and send an announcement to all or selected students</p>
            </div>
          </div>

          <div class="adm-field-grid">
            <label class="adm-field-label">Announcement Title *</label>
            <input class="adm-input" id="admAnnTitle" placeholder="Enter announcement title..." value="${escHtml(d.title)}"
              oninput="window.SCFCAdminApp.updateDraftField('title', this.value)" />

            <label class="adm-field-label">Email Subject *</label>
            <input class="adm-input" id="admAnnSubject" placeholder="Enter email subject..." value="${escHtml(d.emailSubject)}"
              oninput="window.SCFCAdminApp.updateDraftField('emailSubject', this.value)" />

            <label class="adm-field-label">Category *</label>
            <select class="adm-select" onchange="window.SCFCAdminApp.updateDraftField('category', this.value)">
              ${categories.map(c => `<option value="${escHtml(c)}" ${d.category === c ? 'selected' : ''}>${escHtml(c)}</option>`).join('')}
            </select>
          </div>

          <div style="margin-top:12px;">
            <label class="adm-field-label" style="display:block; margin-bottom:6px;">Message Content *</label>
            <div class="adm-editor-wrap">
              <div class="adm-editor-toolbar">
                <button type="button" class="adm-tool-btn" title="Bold" onclick="window.SCFCAdminApp.execEditorCmd('bold')"><b>B</b></button>
                <button type="button" class="adm-tool-btn" title="Italic" onclick="window.SCFCAdminApp.execEditorCmd('italic')"><i>I</i></button>
                <button type="button" class="adm-tool-btn" title="Underline" onclick="window.SCFCAdminApp.execEditorCmd('underline')"><u>U</u></button>
                <button type="button" class="adm-tool-btn" title="Bullet List" onclick="window.SCFCAdminApp.execEditorCmd('insertUnorderedList')">• List</button>
                <button type="button" class="adm-tool-btn" title="Numbered List" onclick="window.SCFCAdminApp.execEditorCmd('insertOrderedList')">1. List</button>
                <button type="button" class="adm-tool-btn" title="Insert Link" onclick="window.SCFCAdminApp.insertEditorLink()">🔗 Link</button>
              </div>
              <div id="admAnnouncementEditor" class="adm-editor-body" contenteditable="true" data-placeholder="Write your announcement here..."></div>
            </div>
          </div>

          <div class="adm-kv-grid" style="margin-top:12px; gap:10px;">
            <div>
              <label class="adm-field-label" style="display:block; margin-bottom:4px;">Action Button Text (Optional)</label>
              <input class="adm-input" style="width:100%;" placeholder="e.g. Open Dashboard" value="${escHtml(d.actionText)}"
                oninput="window.SCFCAdminApp.updateDraftField('actionText', this.value)" />
            </div>
            <div>
              <label class="adm-field-label" style="display:block; margin-bottom:4px;">Action URL (Optional)</label>
              <input class="adm-input" style="width:100%;" placeholder="https://... or /" value="${escHtml(d.actionUrl)}"
                oninput="window.SCFCAdminApp.updateDraftField('actionUrl', this.value)" />
            </div>
            <div>
              <label class="adm-field-label" style="display:block; margin-bottom:4px;">Publication Date</label>
              <input class="adm-input" type="date" style="width:100%;" value="${escHtml(d.publishAt)}"
                onchange="window.SCFCAdminApp.updateDraftField('publishAt', this.value)" />
            </div>
            <div>
              <label class="adm-field-label" style="display:block; margin-bottom:4px;">Expiry Date (Optional)</label>
              <input class="adm-input" type="date" style="width:100%;" value="${escHtml(d.expiresAt)}"
                onchange="window.SCFCAdminApp.updateDraftField('expiresAt', this.value)" />
            </div>
            <div>
              <label class="adm-field-label" style="display:block; margin-bottom:4px;">Attachment Label (Optional)</label>
              <input class="adm-input" style="width:100%;" placeholder="e.g. Schedule PDF" value="${escHtml(d.attachmentName)}"
                oninput="window.SCFCAdminApp.updateDraftField('attachmentName', this.value)" />
            </div>
            <div>
              <label class="adm-field-label" style="display:block; margin-bottom:4px;">Attachment URL (Optional)</label>
              <input class="adm-input" style="width:100%;" placeholder="https://..." value="${escHtml(d.attachmentUrl)}"
                oninput="window.SCFCAdminApp.updateDraftField('attachmentUrl', this.value)" />
            </div>
          </div>
        </section>

        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">👁 Live Preview</h3>
            <div class="adm-tabs">
              <button type="button" class="adm-tab-btn ${state.commsPreviewMode === 'dashboard' ? 'active' : ''}"
                onclick="window.SCFCAdminApp.setPreviewMode('dashboard')">Student Dashboard</button>
              <button type="button" class="adm-tab-btn ${state.commsPreviewMode === 'email' ? 'active' : ''}"
                onclick="window.SCFCAdminApp.setPreviewMode('email')">Email Preview</button>
            </div>
          </div>
          <div id="admLivePreviewMount">${buildLivePreviewInnerHtml()}</div>
        </section>
      </div>

      <!-- SELECT RECIPIENTS -->
      <section class="adm-card">
        <div class="adm-card-head">
          <div>
            <h3 class="adm-card-title">Select Recipients</h3>
            <p style="margin:2px 0 0; font-size:12px; color:var(--adm-muted);">Eligible recipient counts calculated on backend</p>
          </div>
          <span class="adm-badge purple">Final Recipient Count: ${finalCount}</span>
        </div>

        <div class="adm-select-cards-6">
          ${audienceOptions.map(opt => `
            <button type="button" class="adm-choice-card ${d.audienceType === opt.id ? 'selected' : ''}"
              onclick="window.SCFCAdminApp.setAudienceType('${opt.id}')">
              <div>
                <div style="font-size:13px; font-weight:700;">${escHtml(opt.label)}</div>
                <div style="font-size:11.5px; color:var(--adm-muted); margin-top:2px;">${opt.count} eligible</div>
              </div>
              <span class="adm-badge ${d.audienceType === opt.id ? 'purple' : 'neutral'}">${opt.count}</span>
            </button>
          `).join('')}
        </div>

        <div class="adm-form-grid" style="margin-top:12px;">
          <div class="adm-form-group">
            <label class="adm-form-label">Filter Audience by Semester</label>
            <select class="adm-select" onchange="window.SCFCAdminApp.setAudienceFilter('audienceSemester', this.value)">
              <option value="all" ${d.audienceSemester === 'all' ? 'selected' : ''}>All Semesters</option>
              ${['1', '2', '3', '4', '5', '6', '7', '8', 'S1', 'S2', 'S3', 'S4'].map(s => `<option value="${s}" ${d.audienceSemester === s ? 'selected' : ''}>${s.startsWith('S') ? `Summer ${s}` : `Semester ${s}`}</option>`).join('')}
            </select>
          </div>
          <div class="adm-form-group">
            <label class="adm-form-label">Filter Audience by Department</label>
            <input class="adm-input" placeholder="e.g. CSE, ECE, AI (optional)" value="${escHtml(d.audienceDepartment === 'all' ? '' : d.audienceDepartment)}"
              onchange="window.SCFCAdminApp.setAudienceFilter('audienceDepartment', this.value.trim() || 'all')" />
          </div>
        </div>

        ${d.audienceType === 'selected' ? `
          <div style="margin-top:14px; padding-top:14px; border-top:1px solid var(--adm-border);">
            <div class="adm-search-bar" style="margin-bottom:10px;">
              <input class="adm-input adm-search-input" id="admSelectedStudentSearch" placeholder="Search student by name, USN, or email..."
                onkeydown="if(event.key==='Enter') window.SCFCAdminApp.searchStudentsForAudience(this.value)" />
              <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.searchStudentsForAudience(document.getElementById('admSelectedStudentSearch').value)">Find Students</button>
            </div>
            ${d.selectedUsns.length ? `
              <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:10px;">
                ${d.selectedUsns.map(u => `
                  <span class="adm-badge purple" style="padding:5px 10px;">${escHtml(u)}
                    <button type="button" style="background:none; border:none; color:inherit; cursor:pointer; font-weight:700;" onclick="window.SCFCAdminApp.removeSelectedStudent('${escHtml(u)}')">×</button>
                  </span>
                `).join('')}
              </div>
            ` : `<p style="font-size:12px; color:var(--adm-muted);">No individual students selected yet.</p>`}

            ${state.commsStudentSearchResults.length ? `
              <div class="adm-table-wrap">
                <table class="adm-table">
                  <thead><tr><th>USN</th><th>Name</th><th>Email</th><th>Action</th></tr></thead>
                  <tbody>
                    ${state.commsStudentSearchResults.map(m => `
                      <tr>
                        <td><code>${escHtml(m.usn)}</code></td>
                        <td>${escHtml(m.name)}</td>
                        <td>${escHtml(m.email || 'None')}</td>
                        <td>
                          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.addSelectedStudent('${escHtml(m.usn)}')">
                            ${d.selectedUsns.includes(m.usn) ? '✓ Added' : '+ Select'}
                          </button>
                        </td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
            ` : ''}
          </div>
        ` : ''}
      </section>

      <!-- DELIVERY CHANNELS & SCHEDULING -->
      <div class="adm-split-2">
        <section class="adm-card">
          <h3 class="adm-card-title" style="margin-bottom:12px;">Delivery Channels</h3>
          <div class="adm-select-cards-3">
            ${channelOptions.map(ch => `
              <button type="button" class="adm-choice-card ${d.channels === ch.id ? 'selected' : ''}"
                onclick="window.SCFCAdminApp.setChannels('${ch.id}')">
                <div>
                  <div style="font-size:13.5px; font-weight:700;">${escHtml(ch.label)}</div>
                  <div style="font-size:11.5px; color:var(--adm-muted); margin-top:3px;">${escHtml(ch.desc)}</div>
                </div>
              </button>
            `).join('')}
          </div>
        </section>

        <section class="adm-card">
          <h3 class="adm-card-title" style="margin-bottom:12px;">Scheduling</h3>
          <div class="adm-schedule-toggle" style="margin-bottom:12px;">
            <button type="button" class="adm-choice-card ${d.scheduleMode === 'immediate' ? 'selected' : ''}" style="flex:1;"
              onclick="window.SCFCAdminApp.setScheduleMode('immediate')">⚡ Send Immediately</button>
            <button type="button" class="adm-choice-card ${d.scheduleMode === 'scheduled' ? 'selected' : ''}" style="flex:1;"
              onclick="window.SCFCAdminApp.setScheduleMode('scheduled')">🕒 Schedule for Later</button>
          </div>
          ${d.scheduleMode === 'scheduled' ? `
            <div class="adm-grid-3-sm">
              <input class="adm-input" type="date" value="${escHtml(d.scheduledDate)}" onchange="window.SCFCAdminApp.updateDraftField('scheduledDate', this.value)" />
              <input class="adm-input" type="time" value="${escHtml(d.scheduledTime)}" onchange="window.SCFCAdminApp.updateDraftField('scheduledTime', this.value)" />
              <input class="adm-input" value="${escHtml(d.timezone)}" onchange="window.SCFCAdminApp.updateDraftField('timezone', this.value)" placeholder="Asia/Kolkata" />
            </div>
          ` : `<p style="font-size:12px; color:var(--adm-muted); margin:0;">Persistent backend queue processes immediately after final admin confirmation.</p>`}
        </section>
      </div>

      <!-- BOTTOM ACTION BAR MATCHING REFERENCE LAYOUT 3 -->
      <div class="adm-bottom-bar">
        <div class="adm-notice" style="margin:0; flex:1 1 220px; min-width:0;">
          ${cap.liveEmailCapable
        ? '🟢 Gmail API delivery is enabled on the server. Review preview and confirm before sending.'
        : 'ℹ Email dispatch is currently in safe dry-run mode on the server. Drafts, dry-run simulations, and In-App announcements are available.'}
        </div>
        <div class="adm-bottom-actions">
          <button type="button" class="adm-pill-btn" style="padding:9px 15px;" onclick="window.SCFCAdminApp.saveCampaignDraft()">💾 Save Draft</button>
          <button type="button" class="adm-pill-btn" style="padding:9px 15px;" onclick="window.SCFCAdminApp.openFullPreviewModal()">👁 Preview</button>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminApp.openConfirmSendModal()">🚀 Preview &amp; Confirm Send</button>
        </div>
      </div>
    `;
  }

  function wireComposerEditor() {
    const editor = document.getElementById('admAnnouncementEditor');
    if (!editor) return;
    if (editor.innerHTML !== state.commsDraft.htmlContent) {
      editor.innerHTML = state.commsDraft.htmlContent || '';
    }
    editor.addEventListener('input', () => {
      state.commsDraft.htmlContent = editor.innerHTML;
      updateLivePreviewOnly();
    });
  }

  function renderCampaignsTab() {
    const campaigns = (state.commsData && state.commsData.campaigns) || [];
    const detail = state.selectedCampaignDetail;

    return `
      <section class="adm-card">
        <div class="adm-card-head">
          <h3 class="adm-card-title">Email &amp; In-App Campaigns</h3>
          <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.loadCommunicationsData()">↻ Refresh Progress</button>
        </div>
        <div class="adm-table-wrap">
          <table class="adm-table">
            <thead>
              <tr>
                <th>Campaign</th>
                <th>Mode</th>
                <th>Channel</th>
                <th>Status</th>
                <th>Processed / Total</th>
                <th>Accepted / Simulated</th>
                <th>Confirmed Delivered</th>
                <th>Failed</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${campaigns.length ? campaigns.map(c => `
                <tr>
                  <td><strong>${escHtml(c.title)}</strong><div style="font-size:11px; color:var(--adm-muted);">${escHtml(c.category)} · ${escHtml(fmtDate(c.createdAt))}</div></td>
                  <td><span class="adm-badge ${c.isDryRun ? 'warn' : 'healthy'}">${c.isDryRun ? 'Dry-Run' : 'Live'}</span></td>
                  <td>${escHtml(c.channels)}</td>
                  <td><span class="adm-badge ${escHtml(c.status)}">${escHtml(statusLabel(c.status))}</span></td>
                  <td>${c.processedCount} / ${c.totalRecipients}</td>
                  <td>${c.isDryRun ? `${c.simulatedCount} simulated` : `${c.acceptedCount} accepted`}</td>
                  <td>${c.deliveredCount > 0 ? c.deliveredCount : 'Webhook N/A'}</td>
                  <td>${c.failedCount}</td>
                  <td style="white-space:nowrap;">
                    <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.inspectCampaign('${escHtml(c._id)}')">Details</button>
                    ${c.failedCount > 0 && c.status !== 'cancelled' ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.retryCampaign('${escHtml(c._id)}')">Retry Failed</button>` : ''}
                    ${['scheduled', 'processing', 'draft'].includes(c.status) ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.cancelCampaign('${escHtml(c._id)}')">Cancel</button>` : ''}
                  </td>
                </tr>
              `).join('') : `<tr><td colspan="9" style="color:var(--adm-muted);">No campaigns created yet.</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>

      ${detail ? `
        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Campaign Recipients — ${escHtml(detail.campaign.title)}</h3>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.closeCampaignDetail()">Close</button>
          </div>
          <div class="adm-table-wrap">
            <table class="adm-table">
              <thead><tr><th>USN</th><th>Name</th><th>Email</th><th>Email Status</th><th>In-App Status</th><th>Attempts</th><th>Error</th></tr></thead>
              <tbody>
                ${detail.recipients.items.length ? detail.recipients.items.map(r => `
                  <tr>
                    <td><code>${escHtml(r.usn)}</code></td>
                    <td>${escHtml(r.name)}</td>
                    <td>${escHtml(r.emailMasked)}</td>
                    <td><span class="adm-badge ${escHtml(r.emailStatus)}">${escHtml(r.emailStatus)}</span></td>
                    <td><span class="adm-badge ${escHtml(r.inAppStatus)}">${escHtml(r.inAppStatus)}</span></td>
                    <td>${r.attempts}</td>
                    <td>${escHtml(r.lastError || '—')}</td>
                  </tr>
                `).join('') : `<tr><td colspan="7" style="color:var(--adm-muted);">No recipients recorded for this campaign.</td></tr>`}
              </tbody>
            </table>
          </div>
        </section>
      ` : ''}
    `;
  }

  function renderWebsiteNotificationsTab() {
    const notifs = state.commsNotifications || [];
    return `
      <div class="adm-split-2">
        <section class="adm-card">
          <h3 class="adm-card-title" style="margin-bottom:12px;">Create Website Notification</h3>
          <form onsubmit="return false;" class="adm-form-grid">
            <div class="adm-form-group adm-form-group-full">
              <label class="adm-form-label">Notification Title <span class="adm-form-req">*</span></label>
              <input class="adm-input" id="admWebNotifTitle" placeholder="e.g. Exam Registration Reminder" />
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label">Category</label>
              <select class="adm-select" id="admWebNotifCategory">
                <option value="General Announcement">General Announcement</option>
                <option value="Important Notice">Important Notice</option>
                <option value="Website Update">Website Update</option>
                <option value="New Feature">New Feature</option>
                <option value="Maintenance">Maintenance</option>
              </select>
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label">Target Audience</label>
              <select class="adm-select" id="admWebNotifAudience">
                <option value="all">All Active Students</option>
                <option value="active">Active Students</option>
                <option value="less_active">Less Active Students</option>
                <option value="inactive">Inactive Students</option>
              </select>
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label">Expiry Date (Optional)</label>
              <input type="date" class="adm-input" id="admWebNotifExpiry" />
            </div>
            <div class="adm-form-group">
              <label class="adm-form-label">Initial Visibility</label>
              <select class="adm-select" id="admWebNotifPublish">
                <option value="true" selected>Publish Immediately</option>
                <option value="false">Save as Draft</option>
              </select>
            </div>
            <div class="adm-form-group adm-form-group-full">
              <label class="adm-form-label">Message <span class="adm-form-req">*</span></label>
              <textarea class="adm-textarea" id="admWebNotifMsg" rows="3" placeholder="Enter website notification message for students..."></textarea>
            </div>
            <div class="adm-form-actions adm-form-group-full">
              <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminApp.submitWebsiteNotification()">🔔 Save Notification</button>
            </div>
          </form>
        </section>

        <section class="adm-card">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Published &amp; Draft Notifications (${notifs.length})</h3>
            <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.loadCommunicationsData()">↻ Refresh</button>
          </div>
          <div style="display:flex; flex-direction:column; gap:10px; max-height:460px; overflow-y:auto;">
            ${notifs.length ? notifs.map(n => `
              <div class="adm-service-row" style="flex-direction:column; align-items:stretch;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                  <strong>${escHtml(n.title)}</strong>
                  <span class="adm-badge ${n.status === 'published' ? 'healthy' : (n.status === 'archived' ? 'neutral' : 'warn')}">${escHtml(n.status)}</span>
                </div>
                <div style="font-size:12px; color:var(--adm-muted);">${escHtml(n.textContent || '')}</div>
                <div style="font-size:11px; color:var(--adm-muted);">${escHtml(n.category)} · Audience: ${escHtml(n.audienceType || 'all')} · ${escHtml(fmtDate(n.createdAt))}</div>
                <div style="display:flex; gap:6px; flex-wrap:wrap;">
                  ${n.status !== 'published' ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.patchWebsiteNotification('${escHtml(n.id || n._id)}', { status: 'published' })">Publish</button>` : ''}
                  ${n.status === 'published' ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.patchWebsiteNotification('${escHtml(n.id || n._id)}', { status: 'draft' })">Unpublish</button>` : ''}
                  ${n.status !== 'archived' ? `<button type="button" class="adm-btn-danger-outline" style="padding:5px 10px; font-size:11.5px;" onclick="window.SCFCAdminApp.patchWebsiteNotification('${escHtml(n.id || n._id)}', { status: 'archived' })">Archive</button>` : ''}
                </div>
              </div>
            `).join('') : `<p style="color:var(--adm-muted); font-size:13px; margin:0;">No website notifications created yet.</p>`}
          </div>
        </section>
      </div>
      ${renderMaintenanceTab()}
    `;
  }

  function renderMaintenanceTab() {
    const notices = (state.commsData && state.commsData.maintenanceNotices) || [];
    return `
      <div class="adm-split-2">
        <section class="adm-card">
          <h3 class="adm-card-title" style="margin-bottom:12px;">Create Maintenance Notice</h3>
          <div class="adm-notice" style="margin-bottom:12px;">Creating a maintenance notice publishes an in-app dashboard banner without shutting down the website.</div>
          <form id="admMaintForm" onsubmit="return false;" style="display:flex; flex-direction:column; gap:10px;">
            <input class="adm-input" id="admMaintTitle" placeholder="Maintenance Title *" required />
            <textarea class="adm-textarea" id="admMaintDesc" rows="3" placeholder="Describe the maintenance window and impact *" required></textarea>
            <div class="adm-grid-2-sm">
              <div>
                <label class="adm-field-label" style="display:block; margin-bottom:4px;">Start Date/Time</label>
                <input class="adm-input" type="datetime-local" id="admMaintStart" style="width:100%;" />
              </div>
              <div>
                <label class="adm-field-label" style="display:block; margin-bottom:4px;">Expected End Date/Time</label>
                <input class="adm-input" type="datetime-local" id="admMaintEnd" style="width:100%;" />
              </div>
            </div>
            <input class="adm-input" id="admMaintServices" placeholder="Affected Services (comma-separated, e.g. Timetable, Email Sync)" />
            <div class="adm-grid-3-sm">
              <select class="adm-select" id="admMaintPriority">
                <option value="low">Priority: Low</option>
                <option value="medium" selected>Priority: Medium</option>
                <option value="high">Priority: High</option>
                <option value="critical">Priority: Critical</option>
              </select>
              <select class="adm-select" id="admMaintStatus">
                <option value="scheduled">Status: Scheduled</option>
                <option value="ongoing">Status: Ongoing</option>
              </select>
              <select class="adm-select" id="admMaintChannels">
                <option value="in_app">Channel: In-App Banner</option>
                <option value="both">Channel: Both (Dry-Run Safe)</option>
              </select>
            </div>
            <input class="adm-input" id="admMaintInstructions" placeholder="Student instructions (optional)" />
            <button type="button" class="adm-btn-violet" style="justify-content:center;" onclick="window.SCFCAdminApp.submitMaintenanceNotice()">🛠 Publish Maintenance Notice</button>
          </form>
        </section>

        <section class="adm-card">
          <h3 class="adm-card-title" style="margin-bottom:12px;">Maintenance Notices</h3>
          <div style="display:flex; flex-direction:column; gap:10px;">
            ${notices.length ? notices.map(n => `
              <div class="adm-service-row" style="flex-direction:column; align-items:stretch;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                  <strong>${escHtml(n.title)}</strong>
                  <span class="adm-badge ${escHtml(n.maintenanceStatus)}">${escHtml(statusLabel(n.maintenanceStatus))}</span>
                </div>
                <div style="font-size:12px; color:var(--adm-muted);">${escHtml(n.textContent)}</div>
                <div style="font-size:11.5px; color:var(--adm-muted);">Priority: ${escHtml(n.priority)} · Services: ${escHtml((n.affectedServices || []).join(', ') || 'All')}</div>
                <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:4px;">
                  ${n.maintenanceStatus !== 'ongoing' ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.updateMaintenanceStatus('${escHtml(n._id)}', 'ongoing', false)">Mark Ongoing</button>` : ''}
                  ${n.maintenanceStatus !== 'completed' ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.updateMaintenanceStatus('${escHtml(n._id)}', 'completed', true)">Complete + Announce</button>` : ''}
                  ${n.maintenanceStatus !== 'postponed' ? `<button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.updateMaintenanceStatus('${escHtml(n._id)}', 'postponed', false)">Postpone</button>` : ''}
                </div>
              </div>
            `).join('') : `<p style="font-size:13px; color:var(--adm-muted);">No maintenance notices created yet.</p>`}
          </div>
        </section>
      </div>
    `;
  }

  function renderHistoryTab() {
    const hf = state.historyFilter;
    const h = (state.commsData && state.commsData.history) || { items: [], total: 0, page: 1, totalPages: 1 };

    return `
      <section class="adm-card">
        <div class="adm-controls">
          <div class="adm-filter-bar">
            <input class="adm-input" placeholder="Search announcement title or subject..." value="${escHtml(hf.q)}"
              oninput="window.SCFCAdminApp.updateHistoryFilter({ q: this.value, page: 1 })" />
            <select class="adm-select" onchange="window.SCFCAdminApp.updateHistoryFilter({ category: this.value, page: 1 }, true)">
              ${['all', 'General Announcement', 'New Feature', 'Website Update', 'Important Notice', 'Maintenance'].map(c => `<option value="${escHtml(c)}" ${hf.category === c ? 'selected' : ''}>${c === 'all' ? 'All Categories' : c}</option>`).join('')}
            </select>
            <select class="adm-select" onchange="window.SCFCAdminApp.updateHistoryFilter({ mode: this.value, page: 1 }, true)">
              <option value="all" ${hf.mode === 'all' ? 'selected' : ''}>All Modes</option>
              <option value="dry_run" ${hf.mode === 'dry_run' ? 'selected' : ''}>Dry-Run Only</option>
              <option value="live" ${hf.mode === 'live' ? 'selected' : ''}>Live Only</option>
            </select>
          </div>
          <button type="button" class="adm-btn-violet" onclick="window.SCFCAdminApp.loadCommunicationsData()">Filter History</button>
        </div>

        <div class="adm-table-wrap">
          <table class="adm-table">
            <thead><tr><th>Announcement</th><th>Category</th><th>Audience</th><th>Recipients</th><th>Channel</th><th>Created By</th><th>Date</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${h.items.length ? h.items.map(c => `
                <tr>
                  <td><strong>${escHtml(c.title)}</strong> <span class="adm-badge ${c.isDryRun ? 'warn' : 'healthy'}">${c.isDryRun ? 'Dry-Run' : 'Live'}</span></td>
                  <td>${escHtml(c.category)}</td>
                  <td>${escHtml(statusLabel(c.audienceType))}</td>
                  <td>${c.totalRecipients}</td>
                  <td>${escHtml(c.channels)}</td>
                  <td>${escHtml(c.createdBy || 'Administrator')}</td>
                  <td>${escHtml(fmtDate(c.createdAt))}</td>
                  <td><span class="adm-badge ${escHtml(c.status)}">${escHtml(statusLabel(c.status))}</span></td>
                  <td><button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.inspectCampaignFromHistory('${escHtml(c._id)}')">Inspect</button></td>
                </tr>
              `).join('') : `<tr><td colspan="9" style="color:var(--adm-muted);">No communication history matching filters.</td></tr>`}
            </tbody>
          </table>
        </div>

        <div class="adm-pagination">
          <span>Total: ${h.total} record(s)</span>
          <div style="display:flex; gap:6px;">
            <button type="button" class="adm-pill-btn" ${h.page <= 1 ? 'disabled' : ''} onclick="window.SCFCAdminApp.updateHistoryFilter({ page: ${h.page - 1} }, true)">← Prev</button>
            <span style="padding:5px 8px;">Page ${h.page} / ${h.totalPages}</span>
            <button type="button" class="adm-pill-btn" ${h.page >= h.totalPages ? 'disabled' : ''} onclick="window.SCFCAdminApp.updateHistoryFilter({ page: ${h.page + 1} }, true)">Next →</button>
          </div>
        </div>
      </section>
    `;
  }

  function renderChangePinModal() {
    return `
      <div class="modal-overlay" id="admChangePinModal">
        <div class="adm-card" style="width:420px; max-width:94vw; padding:24px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
            <h3 style="margin:0; font-size:18px;">Change Administrator PIN</h3>
            <button type="button" class="adm-pill-btn" style="padding:4px 9px;" onclick="window.SCFCAdminApp.closeChangePinModal()">✕</button>
          </div>
          <div id="admChangePinBanner" class="adm-banner"></div>
          <form id="admChangePinForm" onsubmit="return false;" style="display:flex; flex-direction:column; gap:12px;">
            <div>
              <label style="font-size:12px; color:var(--adm-muted); display:block; margin-bottom:4px;">Current 4-Digit PIN</label>
              <input class="adm-input" type="password" inputmode="numeric" maxlength="4" id="admCurrentPinInput" style="width:100%;" required />
            </div>
            <div>
              <label style="font-size:12px; color:var(--adm-muted); display:block; margin-bottom:4px;">New 4-Digit PIN</label>
              <input class="adm-input" type="password" inputmode="numeric" maxlength="4" id="admNewPinInput" style="width:100%;" required />
            </div>
            <div>
              <label style="font-size:12px; color:var(--adm-muted); display:block; margin-bottom:4px;">Confirm New 4-Digit PIN</label>
              <input class="adm-input" type="password" inputmode="numeric" maxlength="4" id="admConfirmPinInput" style="width:100%;" required />
            </div>
            <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:6px;">
              <button type="button" class="adm-pill-btn" onclick="window.SCFCAdminApp.closeChangePinModal()">Cancel</button>
              <button type="button" id="admSavePinBtn" class="adm-btn-violet" onclick="window.SCFCAdminApp.submitChangePin()">Update PIN</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  /* =========================================================
     PUBLIC CONTROLLER API
  ========================================================= */
  const api = {
    init,
    navigate,
    loadRouteData,
    loadSiteMonitoringData,
    loadCommunicationsData,
    toggleTheme,
    toggleNavGroup(groupKey) {
      state.openNavGroup = state.openNavGroup === groupKey ? '' : groupKey;
      saveNavGroup(state.openNavGroup);
      render();
    },
    toggleSiteNav() { api.toggleNavGroup('site'); },
    toggleStudentNav() { api.toggleNavGroup('student-monitoring'); },
    toggleCourseMgmtNav() { api.toggleNavGroup('courses'); },
    toggleSidebar() {
      if (window.innerWidth <= 1023) state.mobileSidebarOpen = !state.mobileSidebarOpen;
      else state.sidebarCollapsed = !state.sidebarCollapsed;
      render();
    },
    closeMobileSidebar() { state.mobileSidebarOpen = false; render(); },
    toggleUserMenu() {
      state.menuOpen = !state.menuOpen;
      const menu = document.getElementById('admUserMenu');
      if (menu) menu.classList.toggle('open', state.menuOpen);
    },
    setSiteRange(range) { state.siteRange = range; loadSiteMonitoringData(); },
    updateApiFilter(patch) { Object.assign(state.apiFilter, patch); render(); },
    updateErrorsFilter(patch, reloadNow = false) { Object.assign(state.errorsFilter, patch); if (reloadNow) loadSiteMonitoringData(); },
    updateLogsFilter(patch, reloadNow = false) { Object.assign(state.logsFilter, patch); if (reloadNow) loadSiteMonitoringData(); },
    async runHealthCheck() {
      const { ok, data } = await adminFetch('/api/admin/health-check', { method: 'POST', body: '{}' });
      if (ok && data.success) {
        state.healthCheckBanner = `Health check completed at ${fmtDate(data.checkedAt)} — Database: ${data.services.database.status}, Email: ${data.services.emailService.status}`;
        await loadSiteMonitoringData();
      }
    },
    openAllStudents() {
      const q = state.studentsQuery;
      const qs = new URLSearchParams({ q: q.q, status: q.status, page: String(q.page) });
      navigate(`/admin/students?${qs.toString()}`);
    },
    scrollToAllStudents() {
      const el = document.getElementById('allStudentsDirectorySection');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    applyStudentSearch(val) { state.studentsQuery.q = String(val || '').trim(); state.studentsQuery.page = 1; api.openAllStudents(); },
    setStudentStatusFilter(status) { state.studentsQuery.status = status; state.studentsQuery.page = 1; api.openAllStudents(); },
    setStudentChartDays(days) { state.studentsQuery.chartDays = Number(days) || 7; loadStudentsData(); },
    setThresholds(activeDays, inactiveDays) {
      if (activeDays !== null) state.studentsQuery.activeDays = Number(activeDays) || 7;
      if (inactiveDays !== null) state.studentsQuery.inactiveDays = Number(inactiveDays) || 30;
      state.studentsQuery.page = 1;
      loadStudentsData();
    },
    setStudentsPage(page) { state.studentsQuery.page = Math.max(1, Number(page) || 1); api.openAllStudents(); },
    openStudentProfile(usn) {
      const clean = String(usn).trim().toUpperCase();
      state.selectedUsn = clean;
      state.smSelectedUsn = clean;
      state.profileTab = 'overview';
      state.profileData = null;
      state.smBanner = '';
      state.loginFilter = { q: '', status: 'all', from: '', to: '', page: 1, limit: 15 };
      state.activityFilter = { filter: 'all', page: 1, limit: 20 };
      navigate(`/admin/students/${encodeURIComponent(clean)}`);
    },
    backToAllStudents() { api.openAllStudents(); },
    setProfileTab(tab) {
      state.profileTab = tab;
      if (state.selectedUsn) {
        window.history.replaceState({}, '', `/admin/students/${encodeURIComponent(state.selectedUsn)}?tab=${encodeURIComponent(tab)}`);
      }
      render();
    },
    setLoginFilter(patch, reloadNow = false) {
      Object.assign(state.loginFilter, patch || {});
      if (reloadNow && state.selectedUsn) loadStudentProfileData(state.selectedUsn);
    },
    setActivityFilter(patch, reloadNow = false) {
      Object.assign(state.activityFilter, patch || {});
      if (reloadNow && state.selectedUsn) loadStudentProfileData(state.selectedUsn);
    },
    clearSmBanner() {
      state.smBanner = '';
      render();
    },
    sendNoticeForAudience(audience) {
      state.commsTab = 'campaigns';
      state.commsDraft.audienceType = ['active', 'less_active', 'inactive', 'never_logged_in'].includes(audience) ? audience : 'all';
      navigate('/admin/communications/campaigns');
    },
    sendNoticeForStudent(usn) {
      const clean = String(usn || '').trim().toUpperCase();
      state.commsTab = 'campaigns';
      state.commsDraft.audienceType = 'selected';
      if (clean && !state.commsDraft.selectedUsns.includes(clean)) {
        state.commsDraft.selectedUsns.push(clean);
      }
      navigate('/admin/communications/campaigns');
    },
    setCommsTab(tab) {
      const normalized = tab === 'compose' ? 'campaigns' : (tab === 'maintenance' ? 'notifications' : tab);
      navigate(`/admin/communications/${encodeURIComponent(normalized)}`);
    },
    updateDraftField(field, val) {
      state.commsDraft[field] = val;
      updateLivePreviewOnly();
    },
    execEditorCmd(cmd) {
      const ed = document.getElementById('admAnnouncementEditor');
      if (ed) {
        ed.focus();
        document.execCommand(cmd, false, null);
        state.commsDraft.htmlContent = ed.innerHTML;
        updateLivePreviewOnly();
      }
    },
    insertEditorLink() {
      const url = window.prompt('Enter link URL (https://... or /):');
      if (!url) return;
      if (!/^(https?:\/\/|\/)/i.test(url.trim())) return;
      const ed = document.getElementById('admAnnouncementEditor');
      if (ed) {
        ed.focus();
        document.execCommand('createLink', false, url.trim());
        state.commsDraft.htmlContent = ed.innerHTML;
        updateLivePreviewOnly();
      }
    },
    setPreviewMode(mode) { state.commsPreviewMode = mode; render(); },
    setAudienceType(type) { state.commsDraft.audienceType = type; render(); },
    async setAudienceFilter(field, val) {
      state.commsDraft[field] = val;
      const { ok, data } = await adminFetch('/api/admin/communications/audience-preview', {
        method: 'POST',
        body: JSON.stringify({
          audienceType: state.commsDraft.audienceType,
          selectedUsns: state.commsDraft.selectedUsns,
          semester: state.commsDraft.audienceSemester,
          department: state.commsDraft.audienceDepartment
        })
      });
      if (ok && data.success && state.commsData) {
        state.commsData.audienceCounts = data.audienceCounts || state.commsData.audienceCounts;
      }
      render();
    },
    setChannels(ch) { state.commsDraft.channels = ch; render(); },
    setScheduleMode(m) { state.commsDraft.scheduleMode = m; render(); },
    async searchStudentsForAudience(q) {
      const { ok, data } = await adminFetch('/api/admin/communications/audience-preview', {
        method: 'POST',
        body: JSON.stringify({
          search: q,
          selectedUsns: state.commsDraft.selectedUsns,
          semester: state.commsDraft.audienceSemester,
          department: state.commsDraft.audienceDepartment
        })
      });
      if (ok && data.success) {
        state.commsStudentSearchResults = data.matches || [];
        render();
      }
    },
    addSelectedStudent(usn) {
      const clean = String(usn).trim().toUpperCase();
      if (!state.commsDraft.selectedUsns.includes(clean)) {
        state.commsDraft.selectedUsns.push(clean);
      }
      render();
    },
    removeSelectedStudent(usn) {
      state.commsDraft.selectedUsns = state.commsDraft.selectedUsns.filter(u => u !== usn);
      render();
    },
    async submitWebsiteNotification() {
      const title = document.getElementById('admWebNotifTitle')?.value || '';
      const category = document.getElementById('admWebNotifCategory')?.value || 'General Announcement';
      const audienceType = document.getElementById('admWebNotifAudience')?.value || 'all';
      const expiresAt = document.getElementById('admWebNotifExpiry')?.value || '';
      const publish = (document.getElementById('admWebNotifPublish')?.value || 'true') === 'true';
      const htmlContent = document.getElementById('admWebNotifMsg')?.value || '';
      const { ok, data } = await adminFetch('/api/admin/communications/notifications', {
        method: 'POST',
        body: JSON.stringify({ title, category, audienceType, expiresAt: expiresAt || undefined, publish, htmlContent })
      });
      state.commsBanner = (data && data.message) || (ok ? 'Notification saved.' : 'Failed to save notification.');
      state.commsBannerType = ok ? 'success' : 'error';
      await loadCommunicationsData();
    },
    async patchWebsiteNotification(id, patch) {
      const { ok, data } = await adminFetch(`/api/admin/communications/notifications/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch || {})
      });
      state.commsBanner = (data && data.message) || (ok ? 'Notification updated.' : 'Failed to update.');
      state.commsBannerType = ok ? 'success' : 'error';
      await loadCommunicationsData();
    },
    buildCampaignPayload(mode, { requestLiveEmail = false, confirmedByAdmin = false } = {}) {
      const d = state.commsDraft;
      const scheduledAt = (d.scheduleMode === 'scheduled' && d.scheduledDate && d.scheduledTime)
        ? new Date(`${d.scheduledDate}T${d.scheduledTime}:00`).toISOString()
        : null;
      return {
        mode,
        title: d.title,
        emailSubject: d.emailSubject,
        category: d.category,
        htmlContent: d.htmlContent,
        actionText: d.actionText,
        actionUrl: d.actionUrl,
        attachmentName: d.attachmentName,
        attachmentUrl: d.attachmentUrl,
        publishAt: d.publishAt || undefined,
        expiresAt: d.expiresAt || undefined,
        audienceType: d.audienceType,
        semester: d.audienceSemester,
        department: d.audienceDepartment,
        selectedUsns: d.selectedUsns,
        channels: d.channels,
        scheduleMode: d.scheduleMode,
        scheduledAt,
        timezone: d.timezone || 'Asia/Kolkata',
        requestLiveEmail,
        confirmedByAdmin
      };
    },
    async saveCampaignDraft() {
      const { ok, data } = await adminFetch('/api/admin/communications/campaigns', {
        method: 'POST',
        body: JSON.stringify(api.buildCampaignPayload('draft'))
      });
      state.commsBanner = (data && data.message) || (ok ? 'Draft saved.' : 'Failed to save draft.');
      state.commsBannerType = ok ? 'success' : 'error';
      if (ok) await loadCommunicationsData();
      else render();
    },
    openFullPreviewModal() {
      const m = document.getElementById('admCommsModal');
      if (!m) return;
      m.innerHTML = `
        <div class="adm-card" style="width:620px; max-width:94vw; max-height:88vh; overflow-y:auto;">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Full Announcement Preview (${escHtml(state.commsPreviewMode === 'email' ? 'Email' : 'Student Dashboard')})</h3>
            <button type="button" class="adm-pill-btn" onclick="document.getElementById('admCommsModal').classList.remove('open')">✕</button>
          </div>
          ${buildLivePreviewInnerHtml()}
        </div>
      `;
      m.classList.add('open');
    },
    openConfirmSendModal() {
      const m = document.getElementById('admCommsModal');
      if (!m) return;
      const d = state.commsDraft;
      const cap = state.commsPolicy || { liveEmailCapable: false, gmailReady: false };
      const count = computeSelectedAudienceCount();
      const includesEmail = d.channels === 'email' || d.channels === 'both';
      const prevMode = state.commsPreviewMode;
      state.commsPreviewMode = includesEmail ? 'email' : 'dashboard';
      const previewMarkup = buildLivePreviewInnerHtml();
      state.commsPreviewMode = prevMode;

      m.innerHTML = `
        <div class="adm-card" style="width:620px; max-width:94vw; max-height:90vh; overflow-y:auto;">
          <div class="adm-card-head">
            <h3 class="adm-card-title">Confirm Campaign Dispatch</h3>
            <button type="button" class="adm-pill-btn" onclick="document.getElementById('admCommsModal').classList.remove('open')">✕</button>
          </div>
          <div class="adm-kv-row"><span>Title</span><span>${escHtml(d.title || '—')}</span></div>
          <div class="adm-kv-row"><span>Email Subject</span><span>${escHtml(d.emailSubject || d.title || '—')}</span></div>
          <div class="adm-kv-row"><span>Category</span><span>${escHtml(d.category)}</span></div>
          <div class="adm-kv-row"><span>Audience</span><span>${escHtml(statusLabel(d.audienceType))} (${count} recipient(s))</span></div>
          <div class="adm-kv-row"><span>Delivery Channel</span><span>${escHtml(d.channels.toUpperCase())}</span></div>
          <div class="adm-kv-row"><span>Schedule</span><span>${d.scheduleMode === 'scheduled' ? escHtml(`${d.scheduledDate} ${d.scheduledTime} (${d.timezone})`) : 'Immediate'}</span></div>

          <div style="margin:14px 0;">
            <div style="font-size:12px; font-weight:700; color:var(--adm-muted); margin-bottom:8px;">Complete Preview</div>
            ${previewMarkup}
          </div>

          <div class="adm-notice" style="margin:14px 0;">
            ${!includesEmail
          ? 'In-App notification will be published inside the Student Dashboard only.'
          : (cap.liveEmailCapable
            ? 'Choose Dry-Run Simulation to test without emailing students, or Confirm & Send Live Emails to dispatch individually via Gmail API.'
            : 'Live email dispatch is not authorized on the server. Confirming will run a Dry-Run Simulation (no real emails sent).')}
          </div>

          <div style="display:flex; justify-content:flex-end; gap:10px; flex-wrap:wrap;">
            <button type="button" class="adm-pill-btn" onclick="document.getElementById('admCommsModal').classList.remove('open')">Cancel</button>
            ${includesEmail && cap.liveEmailCapable ? `
              <button type="button" class="adm-pill-btn" id="admConfirmDryRunBtn" onclick="window.SCFCAdminApp.confirmLaunchCampaign(false)">Run Dry-Run Simulation</button>
              <button type="button" class="adm-btn-violet" id="admConfirmDispatchBtn" onclick="window.SCFCAdminApp.confirmLaunchCampaign(true)">Confirm &amp; Send Live Emails</button>
            ` : `
              <button type="button" class="adm-btn-violet" id="admConfirmDispatchBtn" onclick="window.SCFCAdminApp.confirmLaunchCampaign(false)">
                ${includesEmail ? 'Run Dry-Run Simulation' : 'Confirm &amp; Publish Notice'}
              </button>
            `}
          </div>
        </div>
      `;
      m.classList.add('open');
    },
    async confirmLaunchCampaign(requestLiveEmail) {
      const btn = document.getElementById('admConfirmDispatchBtn');
      if (btn) { btn.disabled = true; btn.textContent = 'Processing...'; }
      const { ok, data } = await adminFetch('/api/admin/communications/campaigns', {
        method: 'POST',
        body: JSON.stringify(api.buildCampaignPayload('dispatch', { requestLiveEmail, confirmedByAdmin: true }))
      });
      const m = document.getElementById('admCommsModal');
      if (m) m.classList.remove('open');
      state.commsBanner = (data && data.message) || (ok ? 'Campaign queued.' : 'Campaign failed.');
      state.commsBannerType = ok ? 'success' : 'error';
      if (ok) {
        state.commsTab = 'campaigns';
        await loadCommunicationsData();
      } else {
        render();
      }
    },
    async inspectCampaign(id) {
      const { ok, data } = await adminFetch(`/api/admin/communications/campaigns/${encodeURIComponent(id)}`);
      if (ok && data.success) {
        state.selectedCampaignDetail = data;
        render();
      }
    },
    async inspectCampaignFromHistory(id) {
      state.commsTab = 'campaigns';
      await api.inspectCampaign(id);
    },
    closeCampaignDetail() { state.selectedCampaignDetail = null; render(); },
    async retryCampaign(id) {
      const { ok, data } = await adminFetch(`/api/admin/communications/campaigns/${encodeURIComponent(id)}/retry`, {
        method: 'POST', body: '{}'
      });
      state.commsBanner = (data && data.message) || 'Retry triggered.';
      state.commsBannerType = ok ? 'success' : 'error';
      await loadCommunicationsData();
    },
    async cancelCampaign(id) {
      const { ok, data } = await adminFetch(`/api/admin/communications/campaigns/${encodeURIComponent(id)}/cancel`, {
        method: 'POST', body: '{}'
      });
      state.commsBanner = (data && data.message) || 'Campaign cancelled.';
      state.commsBannerType = ok ? 'success' : 'error';
      await loadCommunicationsData();
    },
    async submitMaintenanceNotice() {
      const payload = {
        title: document.getElementById('admMaintTitle').value,
        description: document.getElementById('admMaintDesc').value,
        maintenanceStartAt: document.getElementById('admMaintStart').value || undefined,
        maintenanceEndAt: document.getElementById('admMaintEnd').value || undefined,
        affectedServices: document.getElementById('admMaintServices').value,
        priority: document.getElementById('admMaintPriority').value,
        maintenanceStatus: document.getElementById('admMaintStatus').value,
        channels: document.getElementById('admMaintChannels').value,
        instructions: document.getElementById('admMaintInstructions').value
      };
      const { ok, data } = await adminFetch('/api/admin/communications/maintenance', {
        method: 'POST', body: JSON.stringify(payload)
      });
      state.commsBanner = (data && data.message) || 'Maintenance notice saved.';
      state.commsBannerType = ok ? 'success' : 'error';
      await loadCommunicationsData();
    },
    async updateMaintenanceStatus(id, maintenanceStatus, sendCompletionAnnouncement) {
      const { ok, data } = await adminFetch(`/api/admin/communications/maintenance/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ maintenanceStatus, sendCompletionAnnouncement })
      });
      state.commsBanner = (data && data.message) || 'Maintenance notice updated.';
      state.commsBannerType = ok ? 'success' : 'error';
      await loadCommunicationsData();
    },
    updateHistoryFilter(patch, reloadNow = false) {
      Object.assign(state.historyFilter, patch);
      if (reloadNow) loadCommunicationsData();
    },
    openChangePinModal() {
      state.menuOpen = false;
      state.mobileSidebarOpen = false;
      const m = document.getElementById('admChangePinModal');
      if (m) m.classList.add('open');
    },
    closeChangePinModal() {
      const m = document.getElementById('admChangePinModal');
      if (m) m.classList.remove('open');
    },
    async submitChangePin() {
      const currentPin = document.getElementById('admCurrentPinInput').value.trim();
      const newPin = document.getElementById('admNewPinInput').value.trim();
      const confirmPin = document.getElementById('admConfirmPinInput').value.trim();
      const banner = document.getElementById('admChangePinBanner');
      const btn = document.getElementById('admSavePinBtn');
      btn.disabled = true;
      const { ok, data } = await adminFetch('/api/admin/change-pin', {
        method: 'POST',
        body: JSON.stringify({ currentPin, newPin, confirmPin })
      });
      btn.disabled = false;
      if (!ok || !data.success) {
        banner.textContent = (data && data.message) || 'Failed to update PIN.';
        banner.className = 'adm-banner show error';
        return;
      }
      if (data.session) {
        state.session = data.session;
        state.csrfToken = data.session.csrfToken || state.csrfToken;
      }
      banner.textContent = data.message || 'PIN updated!';
      banner.className = 'adm-banner show success';
      setTimeout(() => api.closeChangePinModal(), 900);
    },
    async logout() {
      await adminFetch('/api/admin/logout', { method: 'POST', body: '{}' });
      state.authenticated = false;
      state.session = null;
      state.csrfToken = '';
      state.dashboardData = null;
      state.siteData = null;
      state.studentsData = null;
      state.profileData = null;
      state.commsData = null;
      navigate('/admin', { replace: true });
    }
  };

  global.SCFCAdminApp = api;
})(window);
