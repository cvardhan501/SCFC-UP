/* =========================================================
   SCFC StudentOS - Offline-First Engine & IndexedDB Storage
   Version: 3.0.0
========================================================= */

(function (window) {
  'use strict';

  const DB_NAME = 'SCFC_StudentOS_DB';
  const DB_VERSION = 1;

  class SCFCDB {
    constructor() {
      this.db = null;
      this.isReady = false;
      this.initPromise = this.init();
    }

    init() {
      return new Promise((resolve, reject) => {
        if (!window.indexedDB) {
          console.warn('[IndexedDB] IndexedDB not supported in this browser. Falling back to local state.');
          resolve(false);
          return;
        }

        const request = window.indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = (event) => {
          const db = event.target.result;
          console.log('[IndexedDB] Creating object stores...');

          if (!db.objectStoreNames.contains('userData')) {
            db.createObjectStore('userData', { keyPath: 'usn' });
          }
          if (!db.objectStoreNames.contains('syncQueue')) {
            const queueStore = db.createObjectStore('syncQueue', { keyPath: 'id', autoIncrement: true });
            queueStore.createIndex('usn', 'usn', { unique: false });
            queueStore.createIndex('status', 'status', { unique: false });
          }
          if (!db.objectStoreNames.contains('appSettings')) {
            db.createObjectStore('appSettings', { keyPath: 'key' });
          }
        };

        request.onsuccess = (event) => {
          this.db = event.target.result;
          this.isReady = true;
          console.log('[IndexedDB] SCFC Local Database ready.');
          resolve(true);
        };

        request.onerror = (event) => {
          console.error('[IndexedDB] Database error:', event.target.error);
          resolve(false);
        };
      });
    }

    async ensureReady() {
      if (!this.isReady) {
        await this.initPromise;
      }
    }

    // User Data CRUD Operations
    async saveUserData(usn, data) {
      await this.ensureReady();
      if (!this.db || !usn) return false;

      const cleanUsn = String(usn).toUpperCase();
      try {
        const existing = await this.getUserData(cleanUsn);
        if (existing && JSON.stringify(existing) === JSON.stringify(data)) {
          return true;
        }
      } catch (e) { }

      return new Promise((resolve) => {
        const transaction = this.db.transaction(['userData'], 'readwrite');
        const store = transaction.objectStore('userData');
        const record = {
          usn: cleanUsn,
          data: data,
          updatedAt: Date.now()
        };

        const req = store.put(record);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
      });
    }

    async getUserData(usn) {
      await this.ensureReady();
      if (!this.db || !usn) return null;

      return new Promise((resolve) => {
        const transaction = this.db.transaction(['userData'], 'readonly');
        const store = transaction.objectStore('userData');
        const req = store.get(String(usn).toUpperCase());

        req.onsuccess = () => {
          resolve(req.result ? req.result.data : null);
        };
        req.onerror = () => resolve(null);
      });
    }

    // Sync Queue Operations
    async addToSyncQueue(usn, entityType, entityId, operation, payload) {
      await this.ensureReady();
      if (!this.db || !usn) return false;

      const cleanUsn = String(usn).toUpperCase();
      const dirtySections = Array.isArray(payload && payload._dirtySections) ? payload._dirtySections : [];
      const dirtySemesters = Array.isArray(payload && payload._dirtySemesters) ? payload._dirtySemesters : [];

      return new Promise((resolve) => {
        const transaction = this.db.transaction(['syncQueue'], 'readwrite');
        const store = transaction.objectStore('syncQueue');
        const index = store.index('usn');
        const getReq = index.getAll(cleanUsn);

        getReq.onsuccess = () => {
          const pending = (getReq.result || []).filter(i => i.status === 'pending' && i.entityType === entityType && i.operation === operation);
          if (pending.length > 0 && operation === 'UPDATE') {
            const existing = pending[0];
            const prevDirty = Array.isArray(existing.dirtySections) ? existing.dirtySections : [];
            const prevSems = Array.isArray(existing.dirtySemesters) ? existing.dirtySemesters : [];
            existing.dirtySections = Array.from(new Set([...prevDirty, ...dirtySections]));
            existing.dirtySemesters = Array.from(new Set([...prevSems, ...dirtySemesters]));
            existing.payload = payload;
            existing.timestamp = Date.now();
            const putReq = store.put(existing);
            putReq.onsuccess = () => resolve(existing.id);
            putReq.onerror = () => resolve(false);
            return;
          }

          const item = {
            usn: cleanUsn,
            entityType,
            entityId: String(entityId),
            operation, // 'CREATE' | 'UPDATE' | 'DELETE'
            payload,
            dirtySections,
            dirtySemesters,
            timestamp: Date.now(),
            retryCount: 0,
            status: 'pending'
          };

          const addReq = store.add(item);
          addReq.onsuccess = () => resolve(addReq.result);
          addReq.onerror = () => resolve(false);
        };
        getReq.onerror = () => resolve(false);
      });
    }

    async getPendingQueue(usn) {
      await this.ensureReady();
      if (!this.db || !usn) return [];

      return new Promise((resolve) => {
        const transaction = this.db.transaction(['syncQueue'], 'readonly');
        const store = transaction.objectStore('syncQueue');
        const index = store.index('usn');
        const req = index.getAll(String(usn).toUpperCase());

        req.onsuccess = () => {
          const items = (req.result || []).filter(i => i.status === 'pending');
          resolve(items);
        };
        req.onerror = () => resolve([]);
      });
    }

    async removeQueueItem(id) {
      await this.ensureReady();
      if (!this.db || !id) return false;

      return new Promise((resolve) => {
        const transaction = this.db.transaction(['syncQueue'], 'readwrite');
        const store = transaction.objectStore('syncQueue');
        const req = store.delete(id);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
      });
    }

    async updateQueueItem(item) {
      await this.ensureReady();
      if (!this.db || !item.id) return false;

      return new Promise((resolve) => {
        const transaction = this.db.transaction(['syncQueue'], 'readwrite');
        const store = transaction.objectStore('syncQueue');
        const req = store.put(item);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
      });
    }

    // App Settings Store (Theme, Scale, Background)
    async saveSetting(key, val) {
      await this.ensureReady();
      if (!this.db) return false;

      return new Promise((resolve) => {
        const transaction = this.db.transaction(['appSettings'], 'readwrite');
        const store = transaction.objectStore('appSettings');
        const req = store.put({ key, val, updatedAt: Date.now() });
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
      });
    }

    async getSetting(key, defaultVal = null) {
      await this.ensureReady();
      if (!this.db) return defaultVal;

      return new Promise((resolve) => {
        const transaction = this.db.transaction(['appSettings'], 'readonly');
        const store = transaction.objectStore('appSettings');
        const req = store.get(key);
        req.onsuccess = () => resolve(req.result ? req.result.val : defaultVal);
        req.onerror = () => resolve(defaultVal);
      });
    }

    // Migration from localStorage to IndexedDB
    async migrateFromLocalStorage(usn) {
      if (!usn) return;
      try {
        const key = `scfc_exam_config_${usn}`;
        const savedExam = localStorage.getItem(key);
        if (savedExam) {
          const parsedExam = JSON.parse(savedExam);
          let existingData = await this.getUserData(usn) || {};
          existingData.examConfig = parsedExam;
          await this.saveUserData(usn, existingData);
          console.log('[IndexedDB] Migrated examConfig from localStorage for USN:', usn);
        }
      } catch (err) {
        console.warn('[IndexedDB] Migration warning:', err);
      }
    }
  }

  // Global IndexedDB Instance
  const scfcDB = new SCFCDB();

  // Sync Engine Class
  class SCFCSyncEngine {
    constructor(db) {
      this.db = db;
      this.isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
      this.isSyncing = false;
      this.listeners = [];
      this.remoteUpdateListeners = [];
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        this.init();
      }
    }

    static reconcileStudentData(localData = {}, serverStudent = {}, dirtySections = [], dirtySemesters = []) {
      const merged = JSON.parse(JSON.stringify(serverStudent || {}));
      const sectionSet = new Set(Array.isArray(dirtySections) ? dirtySections : []);
      const semSet = new Set(Array.isArray(dirtySemesters) ? dirtySemesters : []);
      const hasGranular = sectionSet.size > 0;

      if (sectionSet.has('activeSemesterId') && localData.activeSemesterId) {
        merged.activeSemesterId = localData.activeSemesterId;
        if (localData.currentSemester !== undefined) merged.currentSemester = localData.currentSemester;
        if (localData.semesterPreferenceSet !== undefined) merged.semesterPreferenceSet = localData.semesterPreferenceSet;
      }

      if (sectionSet.has('semesters') || !hasGranular) {
        if (!merged.semesters || typeof merged.semesters !== 'object') merged.semesters = {};
        const localSems = (localData.semesters && typeof localData.semesters === 'object') ? localData.semesters : {};
        if (semSet.size > 0) {
          semSet.forEach(sKey => {
            if (Array.isArray(localSems[sKey])) {
              merged.semesters[sKey] = JSON.parse(JSON.stringify(localSems[sKey]));
            }
          });
        } else if (sectionSet.has('semesters')) {
          merged.semesters = JSON.parse(JSON.stringify(localSems));
        }
      }

      if (sectionSet.has('nptelCourses') && Array.isArray(localData.nptelCourses)) {
        const capped = [];
        const seenCodes = new Set();
        let completedSum = 0;
        for (const item of localData.nptelCourses) {
          if (!item) continue;
          const st = String(item.status || '').trim().toLowerCase();
          const isCompleted = st === 'completed (passed)' || st === 'completed' || st === 'passed';
          const cr = Number(item.credits || 0);
          const norm = String(item.normalizedCode || item.courseCode || '').trim().replace(/\s+/g, '').toUpperCase();
          if (norm) {
            if (seenCodes.has(norm)) continue;
            seenCodes.add(norm);
          }
          if (isCompleted) {
            if (completedSum + cr > 6) continue;
            completedSum = Math.round((completedSum + cr) * 100) / 100;
          }
          capped.push(JSON.parse(JSON.stringify(item)));
        }
        merged.nptelCourses = capped;
      }

      if (sectionSet.has('examConfig') && localData.examConfig) {
        merged.examConfig = JSON.parse(JSON.stringify(localData.examConfig));
      }
      if (sectionSet.has('timetable') && localData.timetable) {
        merged.timetable = JSON.parse(JSON.stringify(localData.timetable));
      }
      if (sectionSet.has('trackerConfig') && localData.trackerConfig) {
        merged.trackerConfig = JSON.parse(JSON.stringify(localData.trackerConfig));
      }
      if (sectionSet.has('tasks') && Array.isArray(localData.tasks)) {
        merged.tasks = JSON.parse(JSON.stringify(localData.tasks));
      }
      if (sectionSet.has('theme') && localData.theme) {
        merged.theme = localData.theme;
        merged.themePreferenceSet = Boolean(localData.themePreferenceSet);
      }

      merged.syncRevision = Number(serverStudent.syncRevision || 0);
      return merged;
    }

    onRemoteUpdate(fn) {
      if (typeof fn === 'function') {
        this.remoteUpdateListeners.push(fn);
      }
    }

    notifyRemoteUpdate(student, meta = {}) {
      this.remoteUpdateListeners.forEach(fn => {
        try {
          fn(student, meta);
        } catch (e) {
          console.error('[SyncEngine] Remote update listener error:', e);
        }
      });
    }

    init() {
      window.addEventListener('online', () => {
        console.log('[SyncEngine] Network ONLINE detected.');
        this.isOnline = true;
        this.notifyStatus('syncing', 'Connection restored. Syncing changes...');
        this.triggerSync();
      });

      window.addEventListener('offline', () => {
        console.log('[SyncEngine] Network OFFLINE detected.');
        this.isOnline = false;
        this.notifyStatus('offline', 'Operating in offline mode.');
      });

      // Periodic Sync Check every 30 seconds if online
      setInterval(() => {
        if (this.isOnline && !this.isSyncing) {
          this.triggerSync();
        }
      }, 30000);
    }

    onStatusChange(fn) {
      if (typeof fn === 'function') {
        this.listeners.push(fn);
      }
    }

    notifyStatus(status, text, count = 0) {
      this.listeners.forEach(fn => {
        try {
          fn({ status, text, count, isOnline: this.isOnline });
        } catch (e) {
          console.error('[SyncEngine] Status listener error:', e);
        }
      });
    }

    getActiveUSN() {
      if (typeof state !== 'undefined' && state && state.usn) {
        return String(state.usn).trim().toUpperCase();
      }
      return '';
    }

    getSessionToken() {
      if (typeof localStorage !== 'undefined') {
        return localStorage.getItem('scfc_session_token') || '';
      }
      return '';
    }

    async enqueueChange(entityType, entityId, operation, payload) {
      const usn = this.getActiveUSN();
      if (!usn) return;

      console.log(`[SyncEngine] Enqueuing offline change: ${operation} ${entityType} ${entityId}`);
      await this.db.addToSyncQueue(usn, entityType, entityId, operation, payload);

      if (this.isOnline) {
        this.triggerSync();
      } else {
        const pending = await this.db.getPendingQueue(usn);
        this.notifyStatus('pending', `${pending.length} change${pending.length > 1 ? 's' : ''} pending sync`, pending.length);
      }
    }

    async triggerSync() {
      const usn = this.getActiveUSN();
      if (!usn || this.isSyncing) return;

      const token = this.getSessionToken();
      if (!token) return;

      if (!navigator.onLine) {
        this.isOnline = false;
        const pending = await this.db.getPendingQueue(usn);
        this.notifyStatus('offline', pending.length ? `${pending.length} change${pending.length > 1 ? 's' : ''} pending` : 'Offline Mode', pending.length);
        return;
      }

      this.isSyncing = true;
      const pendingItems = await this.db.getPendingQueue(usn);

      if (pendingItems.length === 0) {
        // No pending offline changes -> Pull latest state from database if online
        this.notifyStatus('synced', 'All changes saved');
        this.isSyncing = false;
        await this.pullServerState(usn);
        return;
      }

      this.notifyStatus('syncing', `Syncing ${pendingItems.length} change${pendingItems.length > 1 ? 's' : ''}...`, pendingItems.length);

      try {
        // Fetch current local state to sync with backend database
        const localData = await this.db.getUserData(usn);
        if (!localData) {
          this.isSyncing = false;
          return;
        }

        const dirtySections = Array.from(new Set(pendingItems.flatMap(i => Array.isArray(i.dirtySections) ? i.dirtySections : [])));
        const dirtySemesters = Array.from(new Set(pendingItems.flatMap(i => Array.isArray(i.dirtySemesters) ? i.dirtySemesters : [])));

        const buildPutPayload = (docData, rev) => ({
          ...(rev !== undefined && rev !== null ? { expectedRevision: Number(rev) } : {}),
          activeSemesterId: docData.activeSemesterId,
          currentSemester: docData.currentSemester,
          semesterPreferenceSet: Boolean(docData.semesterPreferenceSet),
          semesters: docData.semesters || {},
          examConfig: docData.examConfig || {},
          timetable: docData.timetable || [],
          trackerConfig: docData.trackerConfig || {},
          nptelCourses: Array.isArray(docData.nptelCourses) ? docData.nptelCourses : []
        });

        const sendPut = async (docData, rev) => {
          return fetch(`/api/student/${encodeURIComponent(usn)}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`,
              'X-Session-Token': token
            },
            body: JSON.stringify(buildPutPayload(docData, rev))
          });
        };

        let res = await sendPut(localData, localData.syncRevision);

        if (res.status === 409) {
          const ct409 = res.headers.get('content-type') || '';
          if (ct409.includes('application/json')) {
            const conflictJson = await res.json();
            if (conflictJson && conflictJson.serverStudent) {
              const reconciled = SCFCSyncEngine.reconcileStudentData(localData, conflictJson.serverStudent, dirtySections, dirtySemesters);
              await this.db.saveUserData(usn, reconciled);
              this.notifyRemoteUpdate(reconciled, { isReconciliation: true });
              res = await sendPut(reconciled, conflictJson.serverStudent.syncRevision);
            }
          }
        }

        if (res.ok) {
          const contentType = res.headers.get('content-type') || '';
          if (!contentType.includes('application/json')) {
            console.warn('[SyncEngine] Non-JSON response received during sync');
            await this.handleSyncFailure(pendingItems);
            return;
          }
          const json = await res.json();
          console.log('[SyncEngine] Backend sync SUCCESS for USN:', usn);

          // Clear processed items from syncQueue
          for (let item of pendingItems) {
            await this.db.removeQueueItem(item.id);
          }

          // Update local data with confirmed server response if matching USN
          if (json.student && json.student.usn && json.student.usn.toUpperCase() === usn) {
            await this.db.saveUserData(usn, json.student);
            this.notifyRemoteUpdate(json.student, { isAck: true });
          }

          this.notifyStatus('synced', 'Saved & Synced to Database');
        } else if (res.status === 401) {
          console.warn('[SyncEngine] Backend sync unauthorized (401). Pausing sync until re-authenticated.');
          this.notifyStatus('unauthenticated', 'Session unauthenticated');
        } else if (res.status === 409) {
          this.notifyStatus('conflict', 'Sync conflict detected — retry needed');
          await this.handleSyncFailure(pendingItems);
        } else {
          console.warn('[SyncEngine] Backend sync server returned error status:', res.status);
          await this.handleSyncFailure(pendingItems);
        }
      } catch (err) {
        console.warn('[SyncEngine] Network request failed during sync:', err);
        await this.handleSyncFailure(pendingItems);
      } finally {
        this.isSyncing = false;
      }
    }

    async handleSyncFailure(pendingItems) {
      for (let item of pendingItems) {
        item.retryCount = (item.retryCount || 0) + 1;
        if (item.retryCount >= 5) {
          item.status = 'failed';
        }
        await this.db.updateQueueItem(item);
      }
      const activePending = pendingItems.filter(i => i.status === 'pending');
      this.notifyStatus('pending', activePending.length ? `${activePending.length} change${activePending.length > 1 ? 's' : ''} pending sync (will retry)` : 'Offline Mode', activePending.length);
    }

    async pullServerState(usn) {
      if ((typeof navigator !== 'undefined' && !navigator.onLine) || !usn) return;
      const currentUsn = this.getActiveUSN();
      if (!currentUsn || currentUsn !== usn) return;

      if (typeof window !== 'undefined' && typeof window.__scfcHasPendingLocalAutoSave === 'function' && window.__scfcHasPendingLocalAutoSave()) {
        return;
      }
      const queued = await this.db.getPendingQueue(usn);
      if (queued.length > 0) return;

      const token = this.getSessionToken();
      if (!token) return;

      try {
        const res = await fetch(`/api/student/${encodeURIComponent(usn)}`, {
          headers: {
            'Authorization': `Bearer ${token}`,
            'X-Session-Token': token
          }
        });
        if (res.ok) {
          const contentType = res.headers.get('content-type') || '';
          if (!contentType.includes('application/json')) return;
          const json = await res.json();
          if (json.student && json.student.usn && json.student.usn.toUpperCase() === usn) {
            if (typeof window !== 'undefined' && typeof window.__scfcHasPendingLocalAutoSave === 'function' && window.__scfcHasPendingLocalAutoSave()) {
              return;
            }
            const existingLocal = await this.db.getUserData(usn);
            const serverStr = JSON.stringify(json.student);
            const localStr = JSON.stringify(existingLocal);
            if (serverStr !== localStr) {
              await this.db.saveUserData(usn, json.student);
              this.notifyRemoteUpdate(json.student, { isPull: true });
              console.log('[SyncEngine] Updated local IndexedDB & memory state with latest MongoDB state for USN:', usn);
            }
          }
        } else if (res.status === 401) {
          console.warn('[SyncEngine] Server pull unauthorized (401). Pausing sync.');
        }
      } catch (err) {
        console.log('[SyncEngine] Offline pull fallback:', err);
      }
    }
  }

  // Initialize Global Instances in browser context
  if (typeof document !== 'undefined' && window) {
    window.scfcDB = scfcDB;
    window.scfcSyncEngine = new SCFCSyncEngine(scfcDB);
    window.SCFCSyncEngine = SCFCSyncEngine;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { SCFCDB, SCFCSyncEngine };
  }

})(typeof window !== 'undefined' ? window : globalThis);
