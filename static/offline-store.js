// offline-store.js — IndexedDB cache + mutation queue + sync for offline-first PWA

(function () {
    'use strict';

    const DB_NAME = 'tasktracker-offline';
    const DB_VERSION = 1;
    let db = null;
    let syncInProgress = false;

    // ---- IndexedDB Setup ----

    function openDB() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = e => {
                const d = e.target.result;
                if (!d.objectStoreNames.contains('tasks')) {
                    const ts = d.createObjectStore('tasks', { keyPath: 'id' });
                    ts.createIndex('status', 'status');
                    ts.createIndex('context', 'context');
                    ts.createIndex('project_id', 'project_id');
                }
                if (!d.objectStoreNames.contains('projects')) {
                    d.createObjectStore('projects', { keyPath: 'id' });
                }
                if (!d.objectStoreNames.contains('notes')) {
                    const ns = d.createObjectStore('notes', { keyPath: 'id' });
                    ns.createIndex('task_id', 'task_id');
                }
                if (!d.objectStoreNames.contains('mutationQueue')) {
                    const mq = d.createObjectStore('mutationQueue', { keyPath: 'queueId', autoIncrement: true });
                    mq.createIndex('timestamp', 'timestamp');
                }
                if (!d.objectStoreNames.contains('syncMeta')) {
                    d.createObjectStore('syncMeta', { keyPath: 'key' });
                }
            };
            req.onsuccess = () => { db = req.result; resolve(db); };
            req.onerror = () => reject(req.error);
        });
    }

    function idbGet(store, key) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readonly');
            const req = tx.objectStore(store).get(key);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    function idbGetAll(store) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readonly');
            const req = tx.objectStore(store).getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
    }

    function idbPut(store, value) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readwrite');
            const req = tx.objectStore(store).put(value);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    function idbDelete(store, key) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readwrite');
            const req = tx.objectStore(store).delete(key);
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
    }

    function idbClear(store) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readwrite');
            const req = tx.objectStore(store).clear();
            req.onsuccess = () => resolve();
            req.onerror = () => reject(req.error);
        });
    }

    function idbAdd(store, value) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(store, 'readwrite');
            const req = tx.objectStore(store).add(value);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    // ---- Cache helpers ----

    async function cacheTaskList(tasks) {
        const tx = db.transaction('tasks', 'readwrite');
        const store = tx.objectStore('tasks');
        // Don't clear — merge. Server data is authoritative for synced items.
        for (const t of tasks) store.put(t);
        return new Promise((resolve, reject) => {
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
        });
    }

    async function cacheProjectList(projects) {
        const tx = db.transaction('projects', 'readwrite');
        const store = tx.objectStore('projects');
        for (const p of projects) store.put(p);
        return new Promise((resolve, reject) => {
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
        });
    }

    // ---- URL Parsing ----

    function parseApiPath(path) {
        // /tasks?context=pro&status=todo  => { entity: 'tasks', id: null, action: null, params: {...} }
        // /tasks/5                        => { entity: 'tasks', id: 5, action: null }
        // /tasks/5/done                   => { entity: 'tasks', id: 5, action: 'done' }
        // /tasks/5/snooze                 => { entity: 'tasks', id: 5, action: 'snooze' }
        // /projects/3/tasks               => { entity: 'projects', id: 3, action: 'tasks' }
        // /notes?task_id=1                => { entity: 'notes', id: null, params: {...} }
        const [pathPart, queryPart] = path.split('?');
        const segments = pathPart.replace(/^\//, '').split('/');
        const params = {};
        if (queryPart) {
            new URLSearchParams(queryPart).forEach((v, k) => { params[k] = v; });
        }
        return {
            entity: segments[0],
            id: segments[1] ? parseInt(segments[1]) : null,
            action: segments[2] || null,
            params,
        };
    }

    // ---- Offline GET handlers ----

    async function handleOfflineGet(path) {
        const { entity, id, action, params } = parseApiPath(path);

        if (entity === 'tasks' && !id) {
            let tasks = await idbGetAll('tasks');
            // Apply filters
            if (params.context) tasks = tasks.filter(t => t.context === params.context);
            if (params.status) tasks = tasks.filter(t => t.status === params.status);
            if (params.project_id) tasks = tasks.filter(t => String(t.project_id) === params.project_id);
            if (params.search) {
                const q = params.search.toLowerCase();
                tasks = tasks.filter(t => (t.title || '').toLowerCase().includes(q) || (t.description || '').toLowerCase().includes(q));
            }
            if (params.overdue === 'true') {
                const today = new Date().toISOString().split('T')[0];
                tasks = tasks.filter(t => t.due_date && t.due_date < today && t.status !== 'done' && t.status !== 'cancelled');
            }
            // Exclude cancelled by default (matching server behavior)
            if (!params.status) {
                tasks = tasks.filter(t => t.status !== 'cancelled');
            }
            const limit = parseInt(params.limit) || 200;
            return tasks.slice(0, limit);
        }

        if (entity === 'tasks' && id && !action) {
            const task = await idbGet('tasks', id);
            if (task) return task;
            throw new Error('Task not found (offline)');
        }

        if (entity === 'projects' && !id) {
            return await idbGetAll('projects');
        }

        if (entity === 'projects' && id && action === 'tasks') {
            let tasks = await idbGetAll('tasks');
            return tasks.filter(t => t.project_id === id && t.status !== 'cancelled');
        }

        if (entity === 'projects' && id && !action) {
            const proj = await idbGet('projects', id);
            if (proj) return proj;
            throw new Error('Project not found (offline)');
        }

        if (entity === 'notes') {
            let notes = await idbGetAll('notes');
            if (params.task_id) notes = notes.filter(n => String(n.task_id) === params.task_id);
            return notes;
        }

        if (entity === 'stats') {
            return computeOfflineStats();
        }

        if (entity === 'stats' && action === 'velocity') {
            return computeOfflineVelocity();
        }

        if (entity === 'inbox') {
            return []; // Inbox requires server
        }

        throw new Error('Offline: cannot serve this request');
    }

    async function computeOfflineStats() {
        const tasks = await idbGetAll('tasks');
        const today = new Date().toISOString().split('T')[0];
        const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString().split('T')[0];
        const weekEnd = new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0];

        const active = tasks.filter(t => t.status !== 'cancelled');
        const byStatus = {}, byContext = {}, byPriority = {};
        let overdue = 0, dueWeek = 0, doneWeek = 0;

        active.forEach(t => {
            byStatus[t.status] = (byStatus[t.status] || 0) + 1;
            if (t.status !== 'done') {
                byContext[t.context] = (byContext[t.context] || 0) + 1;
                byPriority[t.priority] = (byPriority[t.priority] || 0) + 1;
                if (t.due_date && t.due_date < today) overdue++;
                if (t.due_date && t.due_date >= today && t.due_date <= weekEnd) dueWeek++;
            }
            if (t.status === 'done' && t.completed_at && t.completed_at >= weekAgo) doneWeek++;
        });

        return {
            total_tasks: active.length,
            by_status: byStatus,
            by_context: byContext,
            by_priority: byPriority,
            overdue_count: overdue,
            due_this_week: dueWeek,
            completed_this_week: doneWeek,
            inbox_pending: 0,
        };
    }

    async function computeOfflineVelocity() {
        const tasks = await idbGetAll('tasks');
        const start = new Date(Date.now() - 90 * 86400000).toISOString().split('T')[0];
        const completed = {}, created = {};

        tasks.forEach(t => {
            if (t.status === 'done' && t.completed_at) {
                const d = t.completed_at.split('T')[0];
                if (d >= start) completed[d] = (completed[d] || 0) + 1;
            }
            if (t.created_at) {
                const d = t.created_at.split('T')[0];
                if (d >= start) created[d] = (created[d] || 0) + 1;
            }
        });

        return {
            completed: Object.entries(completed).sort().map(([d, c]) => ({ date: d, count: c })),
            created: Object.entries(created).sort().map(([d, c]) => ({ date: d, count: c })),
            avg_cycle_days: 0,
            current_streak: 0,
            by_context_30d: {},
        };
    }

    // ---- Mutation handling ----

    async function handleOfflineMutation(path, opts, method) {
        const { entity, id, action } = parseApiPath(path);
        const body = opts.body ? JSON.parse(opts.body) : null;
        const now = new Date().toISOString();

        // Queue the mutation
        const mutation = {
            timestamp: Date.now(),
            method,
            path,
            body: opts.body || null,
            entityType: entity,
            entityId: id,
            status: 'pending',
        };

        // Optimistic local update
        let result;

        if (entity === 'tasks' && method === 'POST' && !id) {
            // Create task
            const tempId = -Date.now();
            mutation.tempId = tempId;
            result = {
                id: tempId, ...body,
                tags: body.tags || [],
                project_name: null,
                parent_task_id: null,
                created_at: now, updated_at: now, completed_at: null,
            };
            await idbPut('tasks', result);
        } else if (entity === 'tasks' && method === 'PUT' && id) {
            // Update task
            const existing = await idbGet('tasks', id);
            if (existing) {
                result = { ...existing, ...body, updated_at: now };
                await idbPut('tasks', result);
            } else {
                result = { id, ...body };
            }
        } else if (entity === 'tasks' && method === 'DELETE' && id) {
            // Delete (soft-delete)
            const existing = await idbGet('tasks', id);
            if (existing) {
                existing.status = 'cancelled';
                existing.updated_at = now;
                await idbPut('tasks', existing);
            }
            result = { status: 'deleted' };
        } else if (entity === 'tasks' && method === 'POST' && id && action === 'done') {
            // Mark done
            const existing = await idbGet('tasks', id);
            if (existing) {
                existing.status = 'done';
                existing.completed_at = now;
                existing.updated_at = now;
                await idbPut('tasks', existing);
                result = existing;
            } else {
                result = { id, status: 'done' };
            }
        } else if (entity === 'tasks' && method === 'POST' && id && action === 'snooze') {
            const existing = await idbGet('tasks', id);
            if (existing && body) {
                const d = new Date();
                d.setDate(d.getDate() + (body.days || 1));
                existing.due_date = d.toISOString().split('T')[0];
                existing.updated_at = now;
                await idbPut('tasks', existing);
                result = existing;
            }
        } else if (entity === 'notes' && method === 'POST') {
            const tempId = -Date.now();
            mutation.tempId = tempId;
            result = { id: tempId, ...body, source: 'web', created_at: now };
            await idbPut('notes', result);
        } else if (entity === 'projects' && method === 'POST' && !id) {
            const tempId = -Date.now();
            mutation.tempId = tempId;
            result = { id: tempId, ...body, created_at: now, updated_at: now, task_count: 0, total_tasks: 0, done_tasks: 0 };
            await idbPut('projects', result);
        } else if (entity === 'projects' && method === 'PUT' && id) {
            const existing = await idbGet('projects', id);
            if (existing) {
                result = { ...existing, ...body, updated_at: now };
                await idbPut('projects', result);
            }
        } else {
            // Unknown mutation — queue it but no optimistic update
            result = { queued: true };
        }

        await idbAdd('mutationQueue', mutation);
        updateSyncUI();

        // Try to send immediately if online
        if (navigator.onLine) {
            trySyncSoon();
        }

        return result;
    }

    // ---- Sync Logic ----

    let syncTimer = null;
    function trySyncSoon() {
        if (syncTimer) return;
        syncTimer = setTimeout(() => {
            syncTimer = null;
            syncPendingMutations();
        }, 1000);
    }

    // Bearer token for direct LAN access when auth is enabled (same token the
    // main app stores). Remote access via the tunnel uses the Access cookie.
    function authHeaders() {
        const t = localStorage.getItem('apiToken');
        const h = { 'X-Actor': 'web' };
        if (t) h['Authorization'] = 'Bearer ' + t;
        return h;
    }

    async function syncPendingMutations() {
        if (syncInProgress || !navigator.onLine) return;
        syncInProgress = true;
        updateSyncUI();

        try {
            const queue = await idbGetAll('mutationQueue');
            const pending = queue.filter(m => m.status === 'pending').sort((a, b) => a.timestamp - b.timestamp);
            const tempIdMap = {};

            for (const mutation of pending) {
                let path = mutation.path;
                let body = mutation.body;

                // Remap temp IDs in path
                if (mutation.entityId && mutation.entityId < 0 && tempIdMap[mutation.entityId]) {
                    path = path.replace(String(mutation.entityId), String(tempIdMap[mutation.entityId]));
                }

                // Remap temp IDs in body (e.g., project_id reference)
                if (body) {
                    let parsed = JSON.parse(body);
                    for (const [tempId, realId] of Object.entries(tempIdMap)) {
                        for (const key of Object.keys(parsed)) {
                            if (parsed[key] === parseInt(tempId)) parsed[key] = realId;
                        }
                    }
                    body = JSON.stringify(parsed);
                }

                try {
                    const resp = await fetch(`/api${path}`, {
                        method: mutation.method,
                        headers: { 'Content-Type': 'application/json', ...authHeaders() },
                        body: mutation.method === 'GET' ? undefined : body,
                    });

                    if (resp.ok) {
                        const serverResult = await resp.json().catch(() => null);
                        // Map temp ID to real ID
                        if (mutation.tempId && serverResult && serverResult.id) {
                            tempIdMap[mutation.tempId] = serverResult.id;
                            // Update local store: remove temp, add real
                            const store = mutation.entityType === 'notes' ? 'notes' :
                                          mutation.entityType === 'projects' ? 'projects' : 'tasks';
                            await idbDelete(store, mutation.tempId);
                            await idbPut(store, serverResult);
                        } else if (serverResult && serverResult.id) {
                            const store = mutation.entityType === 'notes' ? 'notes' :
                                          mutation.entityType === 'projects' ? 'projects' : 'tasks';
                            await idbPut(store, serverResult);
                        }
                        await idbDelete('mutationQueue', mutation.queueId);
                    } else if (resp.status === 404 || resp.status === 409) {
                        // Entity gone or conflict — server wins, discard mutation
                        await idbDelete('mutationQueue', mutation.queueId);
                    } else {
                        // Server error — stop syncing, retry later
                        break;
                    }
                } catch (err) {
                    // Network error — stop syncing
                    console.warn('Sync failed, will retry:', err);
                    break;
                }
            }

            // Full pull after mutations are synced
            const remaining = (await idbGetAll('mutationQueue')).filter(m => m.status === 'pending');
            if (remaining.length === 0) {
                await fullPull();
            }
        } catch (err) {
            console.error('Sync error:', err);
        } finally {
            syncInProgress = false;
            updateSyncUI();
        }
    }

    async function fullPull() {
        try {
            const [tasks, projects] = await Promise.all([
                fetch('/api/tasks?limit=2000', { headers: authHeaders() }).then(r => r.ok ? r.json() : []),
                fetch('/api/projects', { headers: authHeaders() }).then(r => r.ok ? r.json() : []),
            ]);
            if (tasks.length) {
                await idbClear('tasks');
                await cacheTaskList(tasks);
            }
            if (projects.length) {
                await idbClear('projects');
                await cacheProjectList(projects);
            }
            await idbPut('syncMeta', { key: 'lastSync', timestamp: Date.now() });
        } catch (err) {
            console.warn('Full pull failed:', err);
        }
    }

    // ---- Sync UI ----

    function updateSyncUI() {
        const icon = document.getElementById('sync-icon');
        const label = document.getElementById('sync-label');
        const container = document.getElementById('sync-status');
        if (!icon || !label || !container) return;

        if (syncInProgress) {
            container.className = 'sync-status syncing';
            icon.innerHTML = '&#8635;';
            label.textContent = 'Syncing...';
            return;
        }

        if (!navigator.onLine) {
            container.className = 'sync-status offline';
            icon.innerHTML = '&#9679;';
            label.textContent = 'Offline';
            // Show pending count
            idbGetAll('mutationQueue').then(q => {
                const pending = q.filter(m => m.status === 'pending').length;
                if (pending > 0) label.textContent = `Offline (${pending} pending)`;
            });
            return;
        }

        idbGetAll('mutationQueue').then(q => {
            const pending = q.filter(m => m.status === 'pending').length;
            if (pending > 0) {
                container.className = 'sync-status pending';
                icon.innerHTML = '&#9679;';
                label.textContent = `${pending} pending`;
            } else {
                container.className = 'sync-status synced';
                icon.innerHTML = '&#9679;';
                label.textContent = 'Synced';
            }
        });
    }

    // ---- API Interception ----

    // Capture the original api function defined in app.js
    const _networkApi = api;

    // Replace global api with offline-aware wrapper
    api = async function offlineApi(path, opts = {}) {
        const method = (opts.method || 'GET').toUpperCase();

        if (method === 'GET') {
            // Try network first
            if (navigator.onLine) {
                try {
                    const result = await _networkApi(path, opts);
                    // Cache successful GETs
                    try { await cacheGetResult(path, result); } catch (e) { /* ignore cache errors */ }
                    return result;
                } catch (err) {
                    // Network failed — fall through to offline
                    console.warn('Network GET failed, using offline cache:', err.message);
                }
            }
            // Offline fallback
            return handleOfflineGet(path);
        } else {
            // Mutations: try network, fall back to queue
            if (navigator.onLine) {
                try {
                    const result = await _networkApi(path, opts);
                    // Also update local cache with result
                    try { await cacheGetResult(path, result); } catch (e) {}
                    return result;
                } catch (err) {
                    if (err.message && !err.message.includes('Failed to fetch')) {
                        // Server returned an error (validation, etc.) — don't queue
                        throw err;
                    }
                    // Network error — queue offline
                    console.warn('Network mutation failed, queueing offline:', err.message);
                }
            }
            return handleOfflineMutation(path, opts, method);
        }
    };

    async function cacheGetResult(path, result) {
        if (!db) return;
        const { entity, id, action } = parseApiPath(path);
        if (entity === 'tasks' && !id && Array.isArray(result)) {
            await cacheTaskList(result);
        } else if (entity === 'tasks' && id && !action && result && result.id) {
            await idbPut('tasks', result);
        } else if (entity === 'projects' && !id && Array.isArray(result)) {
            await cacheProjectList(result);
        } else if (entity === 'projects' && id && action === 'tasks' && Array.isArray(result)) {
            await cacheTaskList(result);
        } else if (entity === 'projects' && id && !action && result && result.id) {
            await idbPut('projects', result);
        } else if (entity === 'notes' && Array.isArray(result)) {
            for (const n of result) await idbPut('notes', n);
        }
    }

    // ---- Connectivity listeners ----

    window.addEventListener('online', () => {
        updateSyncUI();
        trySyncSoon();
    });

    window.addEventListener('offline', () => {
        updateSyncUI();
    });

    // Listen for service worker sync messages
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', event => {
            if (event.data && event.data.type === 'sync-now') {
                syncPendingMutations();
            }
        });
    }

    // ---- Manual sync (exposed globally) ----

    window.manualSync = async function () {
        if (!navigator.onLine) {
            if (typeof showToast === 'function') showToast('No network — sync will happen when you reconnect', 'warning');
            return;
        }
        await syncPendingMutations();
        if (typeof reloadCurrentView === 'function') reloadCurrentView();
        if (typeof showToast === 'function') showToast('Synced!', 'success');
    };

    // ---- Init ----

    async function init() {
        await openDB();
        updateSyncUI();
        // Do a full pull on first load if online
        if (navigator.onLine) {
            fullPull().then(updateSyncUI);
        }
    }

    init().catch(err => console.error('Offline store init failed:', err));

})();
