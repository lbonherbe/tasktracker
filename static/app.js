const API = '/api';
let currentView = 'stats';
let projects = [];
let projectByIdMap = {};

const RECURRENCE_UNIT_PLURAL = { daily: 'days', weekly: 'weeks', monthly: 'months', yearly: 'years' };

const STATUS_LABELS = {
    backlog: 'Backlog',
    todo: 'To Do',
    in_progress: 'In Progress',
    blocked: 'Blocked',
    done: 'Done',
    cancelled: 'Cancelled',
};

const PRIORITY_LABELS = {
    critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', someday: 'Someday',
};

const VALID_VIEWS = ['stats', 'board', 'list', 'review', 'projects', 'inbox', 'export'];

function formatRecurrence(recurrence, interval) {
    if (!recurrence) return '';
    if (!interval || interval <= 1) return recurrence;
    return `every ${interval} ${RECURRENCE_UNIT_PLURAL[recurrence] || recurrence}`;
}

function todayStr() {
    return new Date().toISOString().split('T')[0];
}

function daysAgoStr(days) {
    return new Date(Date.now() - days * 86400000).toISOString().split('T')[0];
}

function daysFromNowStr(days) {
    return new Date(Date.now() + days * 86400000).toISOString().split('T')[0];
}

function daysSince(dateStr) {
    if (!dateStr) return 0;
    const ms = Date.now() - new Date(dateStr).getTime();
    return Math.floor(ms / 86400000);
}

function formatAge(dateStr) {
    const d = daysSince(dateStr);
    if (d === 0) return 'today';
    if (d === 1) return '1 day';
    if (d < 30) return `${d} days`;
    if (d < 365) return `${Math.floor(d / 30)} mo`;
    return `${Math.floor(d / 365)}y`;
}

// --- Theme & Density ---
function applyTheme(dark) {
    document.documentElement.classList.toggle('dark', dark);
    const ti = document.getElementById('theme-icon');
    const tl = document.getElementById('theme-label');
    if (ti) ti.innerHTML = dark ? '&#9788;' : '&#9790;';
    if (tl) tl.textContent = dark ? 'Light mode' : 'Dark mode';
}

function toggleTheme() {
    const isDark = document.documentElement.classList.contains('dark');
    localStorage.setItem('theme', isDark ? 'light' : 'dark');
    applyTheme(!isDark);
}

if (localStorage.getItem('theme') === 'dark') {
    document.documentElement.classList.add('dark');
}

function applyDensity(density) {
    document.documentElement.classList.toggle('density-compact', density === 'compact');
    document.documentElement.classList.toggle('density-comfortable', density === 'comfortable');
    const dl = document.getElementById('density-label');
    if (dl) dl.textContent = density === 'comfortable' ? 'Comfortable' : 'Compact';
}

function toggleDensity() {
    const cur = localStorage.getItem('density') || 'compact';
    const next = cur === 'compact' ? 'comfortable' : 'compact';
    localStorage.setItem('density', next);
    applyDensity(next);
    if (currentView === 'board') loadBoard();
    else if (currentView === 'list') loadList();
}

applyDensity(localStorage.getItem('density') || 'compact');

// --- URL Hash State ---
// Format: #view?key=value&key=value
function parseHash() {
    const hash = window.location.hash.replace(/^#/, '');
    if (!hash) return { view: 'stats', params: {} };
    const [view, queryStr] = hash.split('?');
    const params = {};
    if (queryStr) {
        new URLSearchParams(queryStr).forEach((v, k) => { params[k] = v; });
    }
    return {
        view: VALID_VIEWS.includes(view) ? view : 'stats',
        params,
    };
}

function buildHash(view, params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
        if (v !== '' && v !== null && v !== undefined) qs.set(k, v);
    }
    const qsStr = qs.toString();
    return `#${view}${qsStr ? '?' + qsStr : ''}`;
}

function navigateTo(view, params = {}) {
    const newHash = buildHash(view, params);
    if (window.location.hash !== newHash) {
        window.location.hash = newHash;
    } else {
        switchView(view, params);
    }
}

// --- Filter Persistence ---
function loadPersistedFilters(view) {
    try {
        return JSON.parse(localStorage.getItem(`filters_${view}`) || '{}');
    } catch { return {}; }
}

function savePersistedFilters(view, filters) {
    const clean = {};
    for (const [k, v] of Object.entries(filters)) {
        if (v !== '' && v !== null && v !== undefined) clean[k] = v;
    }
    localStorage.setItem(`filters_${view}`, JSON.stringify(clean));
}

// --- Init ---
document.addEventListener('DOMContentLoaded', () => {
    applyTheme(localStorage.getItem('theme') === 'dark');
    applyDensity(localStorage.getItem('density') || 'compact');
    loadProjects().then(() => {
        // Initial view from URL hash, or default to stats
        const { view, params } = parseHash();
        switchView(view, params);
        renderSavedViews();
    });

    // Hash change listener
    window.addEventListener('hashchange', () => {
        const { view, params } = parseHash();
        switchView(view, params);
    });

    // Sidebar navigation (+ the mobile "More" sheet links)
    document.querySelectorAll('.sidebar nav a, #more-sheet a[data-view]').forEach(a => {
        a.addEventListener('click', e => {
            e.preventDefault();
            const view = a.dataset.view;
            const persisted = loadPersistedFilters(view);
            closeMoreSheet();
            navigateTo(view, persisted);
        });
    });

    // Filter listeners
    bindFilterListeners();

    // Sort headers
    document.querySelectorAll('#view-list th.sortable').forEach(th => {
        th.addEventListener('click', () => onSortHeaderClick(th.dataset.sort));
    });

    // Modal close on overlay click
    document.getElementById('task-modal').addEventListener('click', e => {
        if (e.target === e.currentTarget) closeModal();
    });
    document.getElementById('project-modal').addEventListener('click', e => {
        if (e.target === e.currentTarget) closeProjectModal();
    });
    document.getElementById('shortcuts-modal').addEventListener('click', e => {
        if (e.target === e.currentTarget) closeShortcutsHelp();
    });

    // Quick add (board)
    bindQuickAdd();

    // Keyboard shortcuts
    bindKeyboardShortcuts();

    // Review mode filter listeners
    ['review-filter-context', 'review-filter-status', 'review-filter-age'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', () => {
            saveReviewFilters();
            startReview();
        });
    });

    // Bulk-bar project options (after projects load)
});

function bindFilterListeners() {
    const debounced = (fn) => debounce(fn, 300);

    // Board
    ['filter-context', 'filter-project'].forEach(id => {
        document.getElementById(id).addEventListener('change', () => {
            persistAndReload('board');
        });
    });
    document.getElementById('filter-search').addEventListener('input', debounced(() => persistAndReload('board')));

    // List
    ['list-filter-context', 'list-filter-status', 'list-filter-priority', 'list-filter-missing'].forEach(id => {
        document.getElementById(id).addEventListener('change', () => {
            persistAndReload('list');
        });
    });
    document.getElementById('list-search').addEventListener('input', debounced(() => persistAndReload('list')));

    // Projects
    ['projects-filter-context', 'projects-filter-status'].forEach(id => {
        document.getElementById(id).addEventListener('change', () => {
            persistAndReload('projects');
        });
    });
}

function persistAndReload(view) {
    const filters = readFiltersForView(view);
    savePersistedFilters(view, filters);
    navigateTo(view, filters);
}

function readFiltersForView(view) {
    if (view === 'board') {
        return {
            context: document.getElementById('filter-context').value,
            project_id: document.getElementById('filter-project').value,
            search: document.getElementById('filter-search').value,
        };
    }
    if (view === 'list') {
        return {
            context: document.getElementById('list-filter-context').value,
            status: document.getElementById('list-filter-status').value,
            priority: document.getElementById('list-filter-priority').value,
            missing: document.getElementById('list-filter-missing').value,
            search: document.getElementById('list-search').value,
            sort: listSortToString(),
            overdue: listOverdueFilter ? '1' : '',
            completed_after: listCompletedAfter || '',
            due_before: listDueBefore || '',
            due_after: listDueAfter || '',
            active_only: listActiveOnly ? '1' : '',
        };
    }
    if (view === 'projects') {
        return {
            context: document.getElementById('projects-filter-context').value,
            status: document.getElementById('projects-filter-status').value,
        };
    }
    return {};
}

function applyFiltersToView(view, params) {
    if (view === 'board') {
        document.getElementById('filter-context').value = params.context || '';
        document.getElementById('filter-project').value = params.project_id || '';
        document.getElementById('filter-search').value = params.search || '';
    } else if (view === 'list') {
        document.getElementById('list-filter-context').value = params.context || '';
        document.getElementById('list-filter-status').value = params.status || '';
        document.getElementById('list-filter-priority').value = params.priority || '';
        document.getElementById('list-filter-missing').value = params.missing || '';
        document.getElementById('list-search').value = params.search || '';
        if (params.sort) listSortFromString(params.sort);
        else listSort = { column: null, direction: 'asc' };
        listOverdueFilter = params.overdue === '1' || params.overdue === 'true';
        listCompletedAfter = params.completed_after || null;
        listDueBefore = params.due_before || null;
        listDueAfter = params.due_after || null;
        listActiveOnly = params.active_only === '1' || params.active_only === 'true';
    } else if (view === 'projects') {
        document.getElementById('projects-filter-context').value = params.context || '';
        document.getElementById('projects-filter-status').value = params.status || '';
    }
}

function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function switchView(view, params = {}) {
    currentView = view;
    document.querySelectorAll('.main > section').forEach(s => s.style.display = 'none');
    const el = document.getElementById(`view-${view}`);
    if (el) el.style.display = '';
    document.querySelectorAll('.sidebar nav a, #more-sheet a[data-view]').forEach(a => {
        a.classList.toggle('active', a.dataset.view === view);
    });
    // On mobile, highlight the "More" tab when the active view lives inside the sheet
    const moreBtn = document.querySelector('.nav-more');
    if (moreBtn) {
        moreBtn.classList.toggle('active', !!document.querySelector(`#more-sheet a[data-view="${view}"]`));
    }

    applyFiltersToView(view, params);
    clearSelection();

    if (view === 'board') loadBoard();
    else if (view === 'list') loadList();
    else if (view === 'projects') loadProjectsList();
    else if (view === 'inbox') loadInbox();
    else if (view === 'telegram') loadTelegramFeed();
    else if (view === 'stats') loadStats();
    else if (view === 'calendar') loadCalendar();
    else if (view === 'review') {
        loadReviewFilters();
        startReview();
    }
}

// --- Calendar view ---
let calYear = null, calMonth = null; // calMonth is 0-based
function calInit() {
    if (calYear === null) {
        const now = new Date();
        calYear = now.getFullYear();
        calMonth = now.getMonth();
    }
}
function calShift(delta) {
    calInit();
    calMonth += delta;
    if (calMonth < 0) { calMonth = 11; calYear--; }
    else if (calMonth > 11) { calMonth = 0; calYear++; }
    loadCalendar();
}
function calToday() {
    const now = new Date();
    calYear = now.getFullYear();
    calMonth = now.getMonth();
    loadCalendar();
}
function calYmd(y, m, d) {
    return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
async function loadCalendar() {
    calInit();
    const grid = document.getElementById('calendar-grid');
    const label = document.getElementById('cal-month-label');
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December'];
    label.textContent = `${monthNames[calMonth]} ${calYear}`;
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const first = calYmd(calYear, calMonth, 1);
    const last = calYmd(calYear, calMonth, daysInMonth);
    let tasks = [];
    try {
        tasks = await api(`/tasks?due_after=${first}&due_before=${last}&limit=1000`);
    } catch (e) { tasks = []; }
    const byDay = {};
    tasks.forEach(t => {
        if (!t.due_date) return;
        (byDay[t.due_date] = byDay[t.due_date] || []).push(t);
    });
    const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const firstDow = (new Date(calYear, calMonth, 1).getDay() + 6) % 7; // 0 = Monday
    const now = new Date();
    const todayStr = calYmd(now.getFullYear(), now.getMonth(), now.getDate());
    let cells = '';
    for (let i = 0; i < firstDow; i++) cells += '<div class="cal-cell cal-empty"></div>';
    for (let d = 1; d <= daysInMonth; d++) {
        const ds = calYmd(calYear, calMonth, d);
        const dayTasks = byDay[ds] || [];
        const chips = dayTasks.slice(0, 4).map(t => {
            const done = t.status === 'done' || t.status === 'cancelled';
            return `<div class="cal-chip cal-ctx-${esc(t.context)}${done ? ' cal-chip-done' : ''}" onclick="openEditTaskModal(${t.id})" title="${esc(t.title)}">${esc(t.title)}</div>`;
        }).join('');
        const more = dayTasks.length > 4 ? `<div class="cal-more">+${dayTasks.length - 4} more</div>` : '';
        cells += `<div class="cal-cell${ds === todayStr ? ' cal-today' : ''}">
            <div class="cal-daynum">${d}</div>${chips}${more}</div>`;
    }
    grid.innerHTML = wd.map(w => `<div class="cal-wd">${w}</div>`).join('') + cells;
}

// --- Mobile "More" sheet ---
function toggleMoreSheet() {
    const s = document.getElementById('more-sheet');
    if (s) s.classList.toggle('open');
}
function closeMoreSheet() {
    const s = document.getElementById('more-sheet');
    if (s) s.classList.remove('open');
}
window.toggleMoreSheet = toggleMoreSheet;
window.closeMoreSheet = closeMoreSheet;

// --- API helpers ---
// Optional bearer token, stored on this device only. Needed only for direct
// LAN access once TASKTRACKER_REQUIRE_AUTH is on. Remote access via the
// Cloudflare tunnel authenticates through the Access cookie, so no token there.
function getApiToken() { return localStorage.getItem('apiToken') || ''; }
function setApiToken(t) { if (t && t.trim()) localStorage.setItem('apiToken', t.trim()); }
function clearApiToken() { localStorage.removeItem('apiToken'); }
function promptApiToken() {
    const t = window.prompt('TaskTracker needs an API token for direct LAN access.\nPaste it (stored on this device only):');
    if (t && t.trim()) { setApiToken(t); return t.trim(); }
    return null;
}
window.setApiToken = setApiToken;
window.clearApiToken = clearApiToken;

var api = async function(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', 'X-Actor': 'web', ...opts.headers };
    let token = getApiToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    // Note: headers last so it is never clobbered by ...opts.
    const doFetch = () => fetch(`${API}${path}`, { ...opts, headers });
    let resp = await doFetch();
    if (resp.status === 401 && !token) {
        token = promptApiToken();
        if (token) { headers['Authorization'] = 'Bearer ' + token; resp = await doFetch(); }
    }
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({ detail: resp.statusText }));
        throw new Error(err.detail || resp.statusText);
    }
    return resp.json();
}

// --- Projects ---
async function loadProjects() {
    projects = await api('/projects');
    projectByIdMap = {};
    projects.forEach(p => { projectByIdMap[p.id] = p; });
    refreshProjectSelects();
}

function refreshProjectSelects() {
    const selects = ['filter-project', 'task-project'];
    selects.forEach(id => {
        const sel = document.getElementById(id);
        if (!sel) return;
        const val = sel.value;
        sel.innerHTML = id === 'task-project'
            ? '<option value="">None</option>'
            : '<option value="">All projects</option>';
        projects.forEach(p => {
            sel.innerHTML += `<option value="${p.id}">${esc(p.name)} (${esc(p.context)})</option>`;
        });
        sel.value = val;
    });
    // Bulk project select
    const bulkSel = document.getElementById('bulk-project');
    if (bulkSel) {
        bulkSel.innerHTML = '<option value="">Set project...</option><option value="__none__">None</option>';
        projects.forEach(p => {
            bulkSel.innerHTML += `<option value="${p.id}">${esc(p.name)}</option>`;
        });
    }
}

// --- Search Operator Parser ---
// Returns { apiParams: {...}, clientFilters: {...}, freeText: '...' }
function parseSearchSyntax(input) {
    const apiParams = {};
    const clientFilters = {};
    const freeTokens = [];

    if (!input) return { apiParams, clientFilters, freeText: '' };

    const tokens = input.trim().split(/\s+/);
    for (const tok of tokens) {
        if (!tok) continue;
        if (tok.startsWith('#') && /^#\d+$/.test(tok)) {
            apiParams.search = tok;
            continue;
        }
        const colonIdx = tok.indexOf(':');
        if (colonIdx > 0) {
            const key = tok.slice(0, colonIdx).toLowerCase();
            const val = tok.slice(colonIdx + 1).toLowerCase();
            if (key === 'is') {
                if (val === 'overdue') apiParams.overdue = 'true';
                else if (val === 'recurring') clientFilters.recurring = true;
                else if (val === 'no-due') clientFilters.no_due = true;
                else if (val === 'no-project') clientFilters.no_project = true;
                else if (val === 'no-tags') clientFilters.no_tags = true;
                continue;
            }
            if (key === 'priority' && PRIORITY_LABELS[val]) {
                apiParams.priority = val;
                continue;
            }
            if (key === 'status' && STATUS_LABELS[val]) {
                apiParams.status = val;
                continue;
            }
            if (key === 'context' && ['pro', 'perso', 'family', 'community'].includes(val)) {
                apiParams.context = val;
                continue;
            }
            if (key === 'tag') {
                apiParams.tag = val;
                continue;
            }
            if (key === 'project') {
                const found = projects.find(p =>
                    p.name.toLowerCase() === val ||
                    p.name.toLowerCase().includes(val)
                );
                if (found) apiParams.project_id = String(found.id);
                continue;
            }
        }
        freeTokens.push(tok);
    }
    const freeText = freeTokens.join(' ').trim();
    if (freeText) apiParams.search = freeText;
    return { apiParams, clientFilters, freeText };
}

function applyClientFilters(tasks, clientFilters) {
    let out = tasks;
    if (clientFilters.no_due) out = out.filter(t => !t.due_date);
    if (clientFilters.no_project) out = out.filter(t => !t.project_id);
    if (clientFilters.no_tags) out = out.filter(t => !t.tags || t.tags.length === 0);
    if (clientFilters.recurring) out = out.filter(t => !!t.recurrence);
    return out;
}

// --- Board View ---
const BOARD_COLUMNS = [
    { key: 'backlog', label: 'Backlog' },
    { key: 'todo', label: 'To Do' },
    { key: 'in_progress', label: 'In Progress' },
    { key: 'blocked', label: 'Blocked' },
    { key: 'done', label: 'Done' },
];

// --- Keep the reader's place across a board re-render ---
// Every change (done, cancel, edit, drag, undo) re-fetches and rebuilds the whole
// board, which used to throw every column back to its top: painful when grooming a
// long backlog. Just before the rebuild we note which cards are on screen and where;
// right after it we scroll so those cards sit where they were. Each surviving card
// votes for how far the content shifted, so the card that was just edited and
// re-sorted (or removed) is outvoted by its neighbours that stayed put.
const SCROLL_ANCHORS_PER_VIEW = 12;

function visibleCardAnchors(root, viewTop, viewBottom) {
    const anchors = [];
    for (const card of root.querySelectorAll('.card[data-task-id]')) {
        const r = card.getBoundingClientRect();
        if (r.height === 0 || r.bottom <= viewTop || r.top >= viewBottom) continue;
        anchors.push({ id: card.dataset.taskId, top: r.top - viewTop });
        if (anchors.length >= SCROLL_ANCHORS_PER_VIEW) break;
    }
    return anchors;
}

// How far the anchored cards moved: the most common shift wins, a tie goes to the smaller one.
function anchorDrift(root, viewTop, anchors) {
    const votes = new Map();
    for (const a of anchors) {
        const card = root.querySelector(`.card[data-task-id="${a.id}"]`);
        if (!card) continue;
        const d = Math.round(card.getBoundingClientRect().top - viewTop - a.top);
        votes.set(d, (votes.get(d) || 0) + 1);
    }
    let best = null, bestN = 0;
    for (const [d, n] of votes) {
        if (n > bestN || (n === bestN && Math.abs(d) < Math.abs(best))) { best = d; bestN = n; }
    }
    return best;
}

function captureBoardScroll(board) {
    const cols = {};
    board.querySelectorAll('.column-body[data-status]').forEach(body => {
        const r = body.getBoundingClientRect();
        cols[body.dataset.status] = { scrollTop: body.scrollTop, anchors: visibleCardAnchors(body, r.top, r.bottom) };
    });
    return { cols, page: visibleCardAnchors(board, 0, window.innerHeight) };
}

function restoreBoardScroll(board, snap) {
    board.querySelectorAll('.column-body[data-status]').forEach(body => {
        const s = snap.cols[body.dataset.status];
        if (!s) return;
        body.scrollTop = s.scrollTop;
        const drift = anchorDrift(body, body.getBoundingClientRect().top, s.anchors);
        if (drift) body.scrollTop += drift;
    });
    // On phones the columns are stacked and the page scrolls instead of each column.
    const drift = anchorDrift(board, 0, snap.page);
    if (drift) window.scrollBy(0, drift);
}

// Columns opened with "Show N more" stay fully shown until the page is reloaded,
// so a re-render does not cut the list back to 50 under the card you were on.
const shownAllCols = new Set();

async function loadBoard() {
    const ctx = document.getElementById('filter-context').value;
    const proj = document.getElementById('filter-project').value;
    const searchInput = document.getElementById('filter-search').value;

    const { apiParams, clientFilters } = parseSearchSyntax(searchInput);

    let params = new URLSearchParams();
    if (ctx) params.set('context', ctx);
    if (proj) params.set('project_id', proj);
    Object.entries(apiParams).forEach(([k, v]) => params.set(k, v));
    params.set('limit', '10000');

    let tasks = await api(`/tasks?${params}`);
    tasks = applyClientFilters(tasks, clientFilters);

    const board = document.getElementById('kanban-board');
    const MAX_VISIBLE = 50;
    const collapsedCols = JSON.parse(localStorage.getItem('collapsedCols') || '[]');
    const expandedCols = JSON.parse(localStorage.getItem('expandedCols') || '[]');
    const scrollSnap = captureBoardScroll(board);

    board.innerHTML = BOARD_COLUMNS.map(col => {
        const colTasks = tasks.filter(t => t.status === col.key);
        const isCollapsed = collapsedCols.includes(col.key);
        const isExpanded = expandedCols.includes(col.key);
        const showAll = isExpanded || shownAllCols.has(col.key);
        const visibleTasks = showAll ? colTasks : colTasks.slice(0, MAX_VISIBLE);
        const hiddenCount = colTasks.length - visibleTasks.length;
        const expandIcon = isExpanded ? '»' : '«';
        const expandTitle = isExpanded ? 'Show only first 50' : 'Show all (saved across reloads)';
        return `
            <div class="column ${isCollapsed ? 'collapsed' : ''}" data-col-key="${col.key}">
                <div class="column-header" onclick="toggleColumn('${col.key}')">
                    <span>${col.label}</span>
                    <div class="col-actions">
                        ${colTasks.length > MAX_VISIBLE ? `<button class="column-expand-toggle ${isExpanded ? 'expanded' : ''}" onclick="toggleExpandColumn('${col.key}'); event.stopPropagation();" title="${expandTitle}">${expandIcon}</button>` : ''}
                        <span class="count">${colTasks.length}</span>
                    </div>
                </div>
                <div class="column-body" data-status="${col.key}">
                    ${visibleTasks.map(t => renderCard(t)).join('')}
                    ${hiddenCount > 0 ? `<button class="show-more-btn" onclick="expandColumn('${col.key}'); event.stopPropagation();">Show ${hiddenCount} more (or pin via &laquo;)</button>` : ''}
                </div>
            </div>`;
    }).join('');

    restoreBoardScroll(board, scrollSnap);
    window._boardTasks = tasks;
    initBoardDragDrop();
}

function renderCard(task) {
    const today = todayStr();
    const isOverdue = task.due_date && task.due_date < today && task.status !== 'done';
    const tags = (task.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('');
    const doneBtn = task.status !== 'done'
        ? `<button class="btn-done-small" onclick="markDoneWithUndo(${task.id}); event.stopPropagation();">Done</button>`
        : '';
    const delBtn = `<button class="btn-delete-small" onclick="cancelTaskWithUndo(${task.id}); event.stopPropagation();" title="Cancel">&times;</button>`;
    const desc = task.description ? `<div class="card-desc-preview">${esc(task.description)}</div>` : '';
    const age = `<span class="card-age">${formatAge(task.created_at)} old</span>`;

    return `
        <div class="card" draggable="true" data-task-id="${task.id}" onclick="openEditTaskModal(${task.id})">
            <div class="card-actions">
                ${doneBtn}
                ${delBtn}
            </div>
            <div class="card-title"><span class="card-id">#${task.id}</span>${esc(task.title)}</div>
            ${desc}
            <div class="card-meta">
                <span class="badge badge-${task.context}">${task.context}</span>
                <span class="badge badge-${task.priority}">${task.priority}</span>
                ${task.recurrence ? `<span class="badge-recurrence">\u{1F501} ${esc(formatRecurrence(task.recurrence, task.recurrence_interval))}</span>` : ''}
                ${task.due_date ? `<span class="due ${isOverdue ? 'overdue' : ''}">${task.due_date}</span>` : ''}
                ${task.project_name ? `<span class="card-project">${esc(task.project_name)}</span>` : ''}
                ${tags}
                ${age}
            </div>
        </div>`;
}

// --- Column collapse & show more ---
function toggleColumn(key) {
    let collapsed = JSON.parse(localStorage.getItem('collapsedCols') || '[]');
    if (collapsed.includes(key)) collapsed = collapsed.filter(k => k !== key);
    else collapsed.push(key);
    localStorage.setItem('collapsedCols', JSON.stringify(collapsed));
    const col = document.querySelector(`.column[data-col-key="${key}"]`);
    if (col) col.classList.toggle('collapsed');
}

function expandColumn(key) {
    // Shows the whole column until the page is reloaded (the « pin keeps it across reloads).
    // Goes through loadBoard so drag-and-drop is bound once on fresh elements; re-binding the
    // existing columns here used to fire every later drop twice.
    shownAllCols.add(key);
    loadBoard();
}

function toggleExpandColumn(key) {
    let expanded = JSON.parse(localStorage.getItem('expandedCols') || '[]');
    if (expanded.includes(key)) {
        expanded = expanded.filter(k => k !== key);
        shownAllCols.delete(key);
    }
    else expanded.push(key);
    localStorage.setItem('expandedCols', JSON.stringify(expanded));
    loadBoard();
}

// --- Drag & Drop ---
let draggedTaskId = null;

function initBoardDragDrop() {
    document.querySelectorAll('.card[draggable]').forEach(card => {
        card.addEventListener('dragstart', e => {
            draggedTaskId = card.dataset.taskId;
            card.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
        });
        card.addEventListener('dragend', () => {
            card.classList.remove('dragging');
            draggedTaskId = null;
            document.querySelectorAll('.column-body').forEach(cb => cb.classList.remove('drag-over'));
        });
    });

    document.querySelectorAll('.column-body').forEach(colBody => {
        colBody.addEventListener('dragover', e => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            colBody.classList.add('drag-over');
        });
        colBody.addEventListener('dragleave', () => {
            colBody.classList.remove('drag-over');
        });
        colBody.addEventListener('drop', async e => {
            e.preventDefault();
            colBody.classList.remove('drag-over');
            const newStatus = colBody.dataset.status;
            if (!draggedTaskId || !newStatus) return;
            const taskId = parseInt(draggedTaskId);
            const prevTask = (window._boardTasks || []).find(t => t.id === taskId);
            const prevStatus = prevTask ? prevTask.status : null;

            try {
                if (newStatus === 'done') {
                    await markDoneWithUndo(taskId, prevStatus);
                } else {
                    await api(`/tasks/${taskId}`, {
                        method: 'PUT',
                        body: JSON.stringify({ status: newStatus }),
                    });
                    pushUndo(`Moved to ${STATUS_LABELS[newStatus]}`, async () => {
                        if (prevStatus) {
                            await api(`/tasks/${taskId}`, { method: 'PUT', body: JSON.stringify({ status: prevStatus }) });
                            reloadCurrentView();
                        }
                    });
                    reloadCurrentView();
                }
            } catch (err) {
                showToast('Failed to move task');
            }
        });
    });
}

// --- Quick Add (with natural-language parsing) ---
function bindQuickAdd() {
    const input = document.getElementById('quick-add-input');
    if (!input) return;
    input.addEventListener('keydown', async e => {
        if (e.key !== 'Enter') return;
        const text = input.value.trim();
        if (!text) return;
        const parsed = parseQuickAdd(text);
        if (!parsed.title) return;
        try {
            await api('/tasks', { method: 'POST', body: JSON.stringify(parsed) });
            input.value = '';
            showToast('Task created');
            loadBoard();
        } catch (err) {
            showToast('Failed to create task: ' + err.message);
        }
    });
}

// Parse: "Buy milk @perso !high tomorrow #shopping +garden"
function parseQuickAdd(text) {
    const result = {
        title: '',
        context: 'perso',
        priority: 'medium',
        status: 'todo',
        tags: [],
        project_id: null,
        due_date: null,
    };
    const tokens = text.split(/\s+/);
    const titleParts = [];
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (tok.startsWith('@')) {
            const c = tok.slice(1).toLowerCase();
            if (['pro', 'perso', 'family', 'community'].includes(c)) { result.context = c; continue; }
        }
        if (tok.startsWith('!')) {
            const p = tok.slice(1).toLowerCase();
            if (PRIORITY_LABELS[p]) { result.priority = p; continue; }
        }
        if (tok.startsWith('#')) {
            const tag = tok.slice(1).toLowerCase();
            if (tag) { result.tags.push(tag); continue; }
        }
        if (tok.startsWith('+')) {
            const projName = tok.slice(1).toLowerCase();
            const found = projects.find(p =>
                p.name.toLowerCase() === projName ||
                p.name.toLowerCase().replace(/\s+/g, '') === projName ||
                p.name.toLowerCase().includes(projName)
            );
            if (found) { result.project_id = found.id; continue; }
        }
        // Date keywords
        const dateGuess = parseDateToken(tok);
        if (dateGuess && !result.due_date) {
            result.due_date = dateGuess;
            continue;
        }
        titleParts.push(tok);
    }
    result.title = titleParts.join(' ').trim();
    return result;
}

function parseDateToken(tok) {
    const lower = tok.toLowerCase();
    const today = new Date();
    if (lower === 'today') return todayStr();
    if (lower === 'tomorrow') return daysFromNowStr(1);
    if (lower === 'yesterday') return daysAgoStr(1);
    // Day names
    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const shortDays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    let target = -1;
    if (days.includes(lower)) target = days.indexOf(lower);
    else if (shortDays.includes(lower)) target = shortDays.indexOf(lower);
    if (target >= 0) {
        const cur = today.getDay();
        const diff = (target - cur + 7) % 7 || 7;
        return daysFromNowStr(diff);
    }
    // ISO date YYYY-MM-DD
    if (/^\d{4}-\d{2}-\d{2}$/.test(lower)) return lower;
    return null;
}

// --- List View ---
let listSort = { column: null, direction: 'asc' };
let listSelected = new Set();
let listAllTasks = [];
let listOverdueFilter = false;
let listCompletedAfter = null;
let listDueBefore = null;
let listDueAfter = null;
let listActiveOnly = false;

function listSortToString() {
    if (!listSort.column) return '';
    return `${listSort.column}:${listSort.direction}`;
}

function listSortFromString(s) {
    if (!s) { listSort = { column: null, direction: 'asc' }; return; }
    const [column, direction] = s.split(':');
    listSort = { column, direction: direction === 'desc' ? 'desc' : 'asc' };
}

function onSortHeaderClick(column) {
    if (listSort.column === column) {
        if (listSort.direction === 'asc') listSort.direction = 'desc';
        else { listSort.column = null; listSort.direction = 'asc'; }
    } else {
        listSort = { column, direction: 'asc' };
    }
    persistAndReload('list');
}

function applyListSort(tasks) {
    if (!listSort.column) return tasks;
    const col = listSort.column;
    const dir = listSort.direction === 'desc' ? -1 : 1;
    const priorityOrder = { critical: 0, high: 1, medium: 2, low: 3, someday: 4 };
    const statusOrder = { in_progress: 0, todo: 1, blocked: 2, backlog: 3, done: 4, cancelled: 5 };

    return [...tasks].sort((a, b) => {
        let av, bv;
        if (col === 'id') { av = a.id; bv = b.id; }
        else if (col === 'title') { av = (a.title || '').toLowerCase(); bv = (b.title || '').toLowerCase(); }
        else if (col === 'context') { av = a.context; bv = b.context; }
        else if (col === 'status') { av = statusOrder[a.status] ?? 99; bv = statusOrder[b.status] ?? 99; }
        else if (col === 'priority') { av = priorityOrder[a.priority] ?? 99; bv = priorityOrder[b.priority] ?? 99; }
        else if (col === 'due_date') {
            // null due dates sort last in asc, first in desc
            if (!a.due_date && !b.due_date) return 0;
            if (!a.due_date) return dir === 1 ? 1 : -1;
            if (!b.due_date) return dir === 1 ? -1 : 1;
            av = a.due_date; bv = b.due_date;
        }
        else if (col === 'project') { av = (a.project_name || '').toLowerCase(); bv = (b.project_name || '').toLowerCase(); }
        if (av < bv) return -1 * dir;
        if (av > bv) return 1 * dir;
        return 0;
    });
}

function renderSortIndicators() {
    document.querySelectorAll('#view-list th.sortable').forEach(th => {
        const ind = th.querySelector('.sort-ind');
        if (!ind) return;
        if (th.dataset.sort === listSort.column) {
            ind.textContent = listSort.direction === 'asc' ? '▲' : '▼';
        } else {
            ind.textContent = '';
        }
    });
}

async function loadList() {
    const ctx = document.getElementById('list-filter-context').value;
    const status = document.getElementById('list-filter-status').value;
    const priority = document.getElementById('list-filter-priority').value;
    const missing = document.getElementById('list-filter-missing').value;
    const searchInput = document.getElementById('list-search').value;

    const { apiParams, clientFilters } = parseSearchSyntax(searchInput);

    let params = new URLSearchParams();
    if (ctx) params.set('context', ctx);
    if (status) params.set('status', status);
    if (priority) params.set('priority', priority);
    if (listOverdueFilter) params.set('overdue', 'true');
    if (listCompletedAfter) params.set('completed_after', listCompletedAfter);
    if (listDueBefore) params.set('due_before', listDueBefore);
    if (listDueAfter) params.set('due_after', listDueAfter);
    if (listActiveOnly) params.set('active_only', 'true');
    Object.entries(apiParams).forEach(([k, v]) => params.set(k, v));
    params.set('limit', '10000');

    let tasks = await api(`/tasks?${params}`);

    // Client-side: missing-fields filter
    if (missing === 'due') tasks = tasks.filter(t => !t.due_date);
    else if (missing === 'project') tasks = tasks.filter(t => !t.project_id);
    else if (missing === 'tags') tasks = tasks.filter(t => !t.tags || t.tags.length === 0);

    tasks = applyClientFilters(tasks, clientFilters);
    tasks = applyListSort(tasks);

    listAllTasks = tasks;
    renderList(tasks);
    renderSortIndicators();
    updateListMeta(tasks.length);
}

function updateListMeta(count) {
    const meta = document.getElementById('list-count');
    if (meta) {
        const tags = [];
        if (listOverdueFilter) tags.push('overdue');
        if (listActiveOnly) tags.push('active only');
        if (listDueBefore && listDueAfter) tags.push(`due ${listDueAfter} → ${listDueBefore}`);
        else if (listDueBefore) tags.push(`due before ${listDueBefore}`);
        else if (listDueAfter) tags.push(`due after ${listDueAfter}`);
        if (listCompletedAfter) tags.push(`completed since ${listCompletedAfter}`);
        meta.textContent = `${count} task${count === 1 ? '' : 's'}` + (tags.length ? ` (${tags.join(', ')})` : '');
    }
    const clear = document.getElementById('list-clear-filters');
    const hasFilters = listOverdueFilter || listCompletedAfter || listDueBefore || listDueAfter || listActiveOnly ||
        document.getElementById('list-filter-context').value ||
        document.getElementById('list-filter-status').value ||
        document.getElementById('list-filter-priority').value ||
        document.getElementById('list-filter-missing').value ||
        document.getElementById('list-search').value;
    if (clear) clear.style.display = hasFilters ? '' : 'none';
}

function clearListFilters() {
    listOverdueFilter = false;
    listCompletedAfter = null;
    listDueBefore = null;
    listDueAfter = null;
    listActiveOnly = false;
    document.getElementById('list-filter-context').value = '';
    document.getElementById('list-filter-status').value = '';
    document.getElementById('list-filter-priority').value = '';
    document.getElementById('list-filter-missing').value = '';
    document.getElementById('list-search').value = '';
    listSort = { column: null, direction: 'asc' };
    persistAndReload('list');
}

function renderList(tasks) {
    const tbody = document.getElementById('task-table-body');
    const today = todayStr();

    tbody.innerHTML = tasks.map(t => {
        const isOverdue = t.due_date && t.due_date < today && t.status !== 'done';
        const recBadge = t.recurrence ? `<span class="badge-recurrence">\u{1F501} ${esc(formatRecurrence(t.recurrence, t.recurrence_interval))}</span>` : '';
        const isSelected = listSelected.has(t.id);
        const projectOpts = ['<option value="">None</option>']
            .concat(projects.map(p => `<option value="${p.id}" ${t.project_id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`)).join('');
        return `<tr class="${isSelected ? 'selected' : ''}" data-task-id="${t.id}">
            <td class="col-select"><input type="checkbox" ${isSelected ? 'checked' : ''} onclick="toggleRowSelect(${t.id}, this.checked); event.stopPropagation();"></td>
            <td>#${t.id}</td>
            <td><a href="#" onclick="openEditTaskModal(${t.id}); return false;">${esc(t.title)}</a> ${recBadge}</td>
            <td><span class="badge badge-${t.context}">${t.context}</span></td>
            <td class="col-inline-edit">
                <select class="inline-edit-cell" onchange="inlineUpdate(${t.id}, 'status', this.value, '${t.status}')" onclick="event.stopPropagation()">
                    ${Object.entries(STATUS_LABELS).map(([k, v]) =>
                        `<option value="${k}" ${k === t.status ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
            </td>
            <td class="col-inline-edit">
                <select class="inline-edit-cell" onchange="inlineUpdate(${t.id}, 'priority', this.value, '${t.priority}')" onclick="event.stopPropagation()">
                    ${Object.entries(PRIORITY_LABELS).map(([k, v]) =>
                        `<option value="${k}" ${k === t.priority ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
            </td>
            <td class="col-inline-edit">
                <input type="date" class="inline-edit-cell ${isOverdue ? 'due overdue' : ''}" value="${t.due_date || ''}"
                    onchange="inlineUpdate(${t.id}, 'due_date', this.value || null, '${t.due_date || ''}')"
                    onclick="event.stopPropagation()">
            </td>
            <td>${t.project_name ? esc(t.project_name) : '-'}</td>
            <td>
                ${t.status !== 'done' ? `<button class="btn btn-sm btn-success" onclick="markDoneWithUndo(${t.id}); event.stopPropagation();">Done</button>` : ''}
            </td>
        </tr>`;
    }).join('');
}

async function inlineUpdate(taskId, field, newValue, prevValue) {
    try {
        await api(`/tasks/${taskId}`, {
            method: 'PUT',
            body: JSON.stringify({ [field]: newValue }),
        });
        showToast(`Updated ${field}`);
        pushUndo(`Updated ${field}`, async () => {
            await api(`/tasks/${taskId}`, {
                method: 'PUT',
                body: JSON.stringify({ [field]: prevValue || null }),
            });
            reloadCurrentView();
        });
        reloadCurrentView();
    } catch (err) {
        showToast('Failed: ' + err.message);
        reloadCurrentView();
    }
}

// --- Selection / Bulk ---
function toggleRowSelect(taskId, checked) {
    if (checked) listSelected.add(taskId);
    else listSelected.delete(taskId);
    updateBulkBar();
    const row = document.querySelector(`#task-table-body tr[data-task-id="${taskId}"]`);
    if (row) row.classList.toggle('selected', checked);
}

function toggleSelectAll(checkbox) {
    if (checkbox.checked) {
        listAllTasks.forEach(t => listSelected.add(t.id));
    } else {
        listSelected.clear();
    }
    document.querySelectorAll('#task-table-body tr').forEach(r => {
        const id = parseInt(r.dataset.taskId);
        const cb = r.querySelector('input[type="checkbox"]');
        if (cb) cb.checked = listSelected.has(id);
        r.classList.toggle('selected', listSelected.has(id));
    });
    updateBulkBar();
}

function clearSelection() {
    listSelected.clear();
    const sa = document.getElementById('list-select-all');
    if (sa) sa.checked = false;
    document.querySelectorAll('#task-table-body tr').forEach(r => {
        r.classList.remove('selected');
        const cb = r.querySelector('input[type="checkbox"]');
        if (cb) cb.checked = false;
    });
    updateBulkBar();
}

function updateBulkBar() {
    const bar = document.getElementById('bulk-bar');
    const count = document.getElementById('bulk-count');
    if (!bar || !count) return;
    if (listSelected.size === 0) {
        bar.classList.remove('visible');
        return;
    }
    count.textContent = `${listSelected.size} selected`;
    bar.classList.add('visible');
}

async function bulkApplyUpdate(updateFn, label) {
    const ids = Array.from(listSelected);
    if (!ids.length) return;
    // Snapshot for undo
    const idToTask = {};
    listAllTasks.forEach(t => { if (listSelected.has(t.id)) idToTask[t.id] = t; });
    try {
        await Promise.all(ids.map(id => updateFn(id, idToTask[id])));
        showToast(`${label} ${ids.length} task${ids.length === 1 ? '' : 's'}`);
        // Push undo: revert to snapshot
        pushUndo(`${label} ${ids.length}`, async () => {
            await Promise.all(ids.map(async id => {
                const prev = idToTask[id];
                if (!prev) return;
                await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({
                    status: prev.status,
                    priority: prev.priority,
                    project_id: prev.project_id,
                })});
            }));
            reloadCurrentView();
        });
        clearSelection();
        reloadCurrentView();
    } catch (err) {
        showToast('Bulk failed: ' + err.message);
    }
}

async function bulkMarkDone() {
    await bulkApplyUpdate(
        async (id) => api(`/tasks/${id}/done`, { method: 'POST' }),
        'Marked done'
    );
}

async function bulkSetStatus(status) {
    if (!status) return;
    await bulkApplyUpdate(
        async (id) => api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ status }) }),
        `Set status to ${STATUS_LABELS[status] || status}`
    );
}

async function bulkSetPriority(priority) {
    if (!priority) return;
    await bulkApplyUpdate(
        async (id) => api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ priority }) }),
        `Set priority to ${PRIORITY_LABELS[priority] || priority}`
    );
}

async function bulkSetProject(projectVal) {
    if (!projectVal) return;
    const project_id = projectVal === '__none__' ? null : parseInt(projectVal);
    const projName = project_id ? (projectByIdMap[project_id]?.name || project_id) : 'None';
    await bulkApplyUpdate(
        async (id) => api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ project_id }) }),
        `Set project to ${projName}`
    );
}

async function bulkCancel() {
    if (!confirm(`Cancel ${listSelected.size} task${listSelected.size === 1 ? '' : 's'}?`)) return;
    await bulkApplyUpdate(
        async (id) => api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) }),
        'Cancelled'
    );
}

function reloadCurrentView() {
    if (currentProjectId) openProjectKanban(currentProjectId);
    else if (currentView === 'board') loadBoard();
    else if (currentView === 'list') loadList();
    else if (currentView === 'projects') loadProjectsList();
    else if (currentView === 'stats') loadStats();
    else if (currentView === 'review') startReview();
}

async function deleteTask(id) {
    if (!confirm('Cancel this task?')) return;
    const prevTask = await api(`/tasks/${id}`).catch(() => null);
    await api(`/tasks/${id}`, { method: 'DELETE' });
    showToast('Task cancelled');
    if (prevTask) {
        pushUndo('Cancelled', async () => {
            await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ status: prevTask.status }) });
            reloadCurrentView();
        });
    }
    closeModal();
    reloadCurrentView();
}

async function cancelTaskWithUndo(id) {
    const prev = (window._boardTasks || []).find(t => t.id === id) || listAllTasks.find(t => t.id === id);
    const prevStatus = prev ? prev.status : null;
    await api(`/tasks/${id}`, { method: 'DELETE' });
    showToast('Task cancelled');
    pushUndo('Cancelled', async () => {
        if (prevStatus) {
            await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ status: prevStatus }) });
            reloadCurrentView();
        }
    });
    reloadCurrentView();
}

function doneToast(result) {
    let msg = result.next_task_id
        ? `Task done! Next recurrence: #${result.next_task_id}`
        : 'Task done';
    if (result.advanced_parent_id) msg += ` · parent #${result.advanced_parent_id} auto-closed (auto-close tag)`;
    else if (result.parent_ready_id) msg += ` · all subtasks of #${result.parent_ready_id} done, parent left open`;
    showToast(msg);
}

async function markDone(id) {
    const result = await api(`/tasks/${id}/done`, { method: 'POST' });
    doneToast(result);
    reloadCurrentView();
}

async function markDoneWithUndo(id, prevStatus = null) {
    if (!prevStatus) {
        const prev = (window._boardTasks || []).find(t => t.id === id) || listAllTasks.find(t => t.id === id);
        prevStatus = prev ? prev.status : 'todo';
    }
    const result = await api(`/tasks/${id}/done`, { method: 'POST' });
    doneToast(result);
    pushUndo('Marked done', async () => {
        await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ status: prevStatus }) });
        reloadCurrentView();
    });
    reloadCurrentView();
}

// --- Snooze ---
async function snoozeTaskModal(days) {
    const id = document.getElementById('task-edit-id').value;
    if (!id) return;
    await api(`/tasks/${id}/snooze`, { method: 'POST', body: JSON.stringify({ days }) });
    showToast(`Snoozed ${days} day${days === 1 ? '' : 's'}`);
    closeModal();
    reloadCurrentView();
}

// --- Inbox View ---
async function loadInbox() {
    const items = await api('/inbox');
    const list = document.getElementById('inbox-list');

    if (!items.length) {
        list.innerHTML = '<p style="color:var(--text-muted)">Inbox is empty!</p>';
        return;
    }

    list.innerHTML = items.map(item => {
        let parsed = '';
        if (item.parsed_json) {
            try {
                const p = JSON.parse(item.parsed_json);
                parsed = `<div class="parsed">
                    <strong>Parsed:</strong> ${esc(p.title || '?')} |
                    Context: ${p.context || '?'} |
                    Priority: ${p.priority || '?'} |
                    Confidence: ${(p.confidence * 100).toFixed(0)}%
                </div>`;
            } catch {}
        }
        return `
            <div class="inbox-item">
                <div class="raw">"${esc(item.raw_message)}"</div>
                ${parsed}
                <div style="display:flex; gap:8px;">
                    <button class="btn btn-sm btn-success" onclick="approveInbox(${item.id})">Approve</button>
                    <button class="btn btn-sm btn-outline" onclick="dismissInbox(${item.id})">Dismiss</button>
                </div>
            </div>`;
    }).join('');
}

async function approveInbox(id) {
    await api(`/inbox/${id}/approve`, { method: 'POST' });
    loadInbox();
}

async function dismissInbox(id) {
    await api(`/inbox/${id}/dismiss`, { method: 'POST' });
    loadInbox();
}

async function reprocessInbox() {
    await api('/inbox/reprocess', { method: 'POST' });
    loadInbox();
}

// --- Telegram Feed View ---
async function loadTelegramFeed() {
    const items = await api('/telegram-log?limit=100');
    const list = document.getElementById('telegram-list');
    if (!items.length) {
        list.innerHTML = '<p style="color:var(--text-muted)">No Telegram messages logged yet.</p>';
        return;
    }
    list.innerHTML = items.map(m => {
        const inbound = m.direction === 'in';
        const arrow = inbound ? '←' : '→';
        const cls = inbound ? 'tg-msg tg-in' : 'tg-msg tg-out';
        return `
            <div class="${cls}">
                <div class="tg-meta">
                    <span class="tg-arrow">${arrow}</span>
                    <span class="tg-time">${esc(m.created_at || '')}</span>
                    ${m.handler ? `<span class="tg-handler">${esc(m.handler)}</span>` : ''}
                </div>
                <div class="tg-body">${esc(m.message_text || '')}</div>
            </div>`;
    }).join('');
}

// --- Stats View ---
// Instant hover tooltip for the activity heatmap (day + completed-task count).
function attachHeatmapTooltip() {
    const grid = document.querySelector('.heatmap-grid');
    if (!grid) return;
    let tip = document.getElementById('heatmap-tooltip');
    if (!tip) {
        tip = document.createElement('div');
        tip.id = 'heatmap-tooltip';
        tip.className = 'heatmap-tooltip';
        document.body.appendChild(tip);
    }
    const fmtDate = (ds) => {
        const [y, m, d] = ds.split('-').map(Number);
        return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    };
    const show = (cell) => {
        const ds = cell.dataset.date;
        const count = Number(cell.dataset.count || 0);
        const body = cell.dataset.future ? 'upcoming' : `${count} task${count === 1 ? '' : 's'} completed`;
        const todayTag = cell.classList.contains('today') ? ' · today' : '';
        tip.innerHTML = `<strong>${fmtDate(ds)}${todayTag}</strong><span>${body}</span>`;
        tip.classList.add('visible');
        const r = cell.getBoundingClientRect();
        const tr = tip.getBoundingClientRect();
        let left = r.left + r.width / 2 - tr.width / 2;
        let top = r.top - tr.height - 8;
        left = Math.max(6, Math.min(left, window.innerWidth - tr.width - 6));
        if (top < 6) top = r.bottom + 8; // flip below the cell when there's no room above
        tip.style.left = `${left}px`;
        tip.style.top = `${top}px`;
    };
    grid.addEventListener('mouseover', (e) => {
        const cell = e.target.closest('.heatmap-cell');
        if (cell) show(cell);
    });
    grid.addEventListener('mouseout', (e) => {
        if (e.target.closest('.heatmap-cell')) tip.classList.remove('visible');
    });
}

// Interactive hover for the Created vs Completed line chart: vertical guide,
// dots on both series, and a tooltip with the date + exact daily counts.
function attachLineChartHover(svg, days, g) {
    if (!svg) return;
    const guide = svg.querySelector('.hover-guide');
    const dotC = svg.querySelector('.dot-completed');
    const dotR = svg.querySelector('.dot-created');
    const capture = svg.querySelector('.hover-capture');
    let tip = document.getElementById('linechart-tooltip');
    if (!tip) {
        tip = document.createElement('div');
        tip.id = 'linechart-tooltip';
        tip.className = 'chart-tooltip';
        document.body.appendChild(tip);
    }
    const xAt = (i) => g.padL + (i / (days.length - 1)) * g.innerW;
    const yAt = (v) => g.baseY - (Math.min(v, g.yMax) / g.yMax) * g.innerH;
    const fmtDate = (ds) => {
        const [y, m, d] = ds.split('-').map(Number);
        return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    };
    const move = (e) => {
        const rect = svg.getBoundingClientRect();
        if (!rect.width) return;
        const vbX = (e.clientX - rect.left) / rect.width * g.vbW;
        let i = Math.round((vbX - g.padL) / g.innerW * (days.length - 1));
        i = Math.max(0, Math.min(days.length - 1, i));
        const d = days[i], gx = xAt(i);
        const toScreenY = (vbY) => rect.top + vbY / g.vbH * rect.height;
        guide.setAttribute('x1', gx); guide.setAttribute('x2', gx);
        dotC.setAttribute('cx', gx); dotC.setAttribute('cy', yAt(d.completed));
        dotR.setAttribute('cx', gx); dotR.setAttribute('cy', yAt(d.created));
        svg.classList.add('hovering');
        const off = (v) => v > g.yMax ? ' <span class="off">spike</span>' : '';
        tip.innerHTML = `<strong>${fmtDate(d.date)}</strong>` +
            `<span class="row"><span class="k k-completed">Completed</span><span class="v">${d.completed}${off(d.completed)}</span></span>` +
            `<span class="row"><span class="k k-created">Created</span><span class="v">${d.created}${off(d.created)}</span></span>`;
        tip.classList.add('visible');
        const tr = tip.getBoundingClientRect();
        let left = e.clientX - tr.width / 2;
        let top = toScreenY(Math.min(yAt(d.completed), yAt(d.created))) - tr.height - 14;
        left = Math.max(6, Math.min(left, window.innerWidth - tr.width - 6));
        if (top < 6) top = e.clientY + 18;
        tip.style.left = `${left}px`;
        tip.style.top = `${top}px`;
    };
    const hide = () => { tip.classList.remove('visible'); svg.classList.remove('hovering'); };
    capture.addEventListener('mousemove', move);
    capture.addEventListener('mouseleave', hide);
}

// Build the Created-vs-Completed SVG at a given pixel size. viewBox == pixel dims,
// so the chart fills its container 1:1 (round dots, crisp text). Returns {html, geom}.
function buildVelocityChart(days, yMax, chartW, chartH) {
    const padL = 36, padR = 14, padT = 16, padB = 28;
    const innerW = chartW - padL - padR;
    const innerH = chartH - padB - padT;
    const baseY = padT + innerH;
    const xAt = (i) => padL + (i / (days.length - 1)) * innerW;
    const yAt = (v) => baseY - (Math.min(v, yMax) / yMax) * innerH;
    const geom = { padL, innerW, innerH, baseY, padT, yMax, vbW: chartW, vbH: chartH };

    // Monotone-cubic smoothing (Fritsch-Carlson) -> SVG path, no overshoot below 0.
    const smoothLine = (pts) => {
        const n = pts.length;
        if (n < 2) return n ? `M${pts[0][0]},${pts[0][1]}` : '';
        const dx = [], dy = [], m = [];
        for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0]; dy[i] = pts[i + 1][1] - pts[i][1]; m[i] = dy[i] / dx[i]; }
        const t = [m[0]];
        for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
        t[n - 1] = m[n - 2];
        let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
        for (let i = 0; i < n - 1; i++) {
            const x1 = pts[i][0] + dx[i] / 3, y1 = pts[i][1] + t[i] * dx[i] / 3;
            const x2 = pts[i + 1][0] - dx[i] / 3, y2 = pts[i + 1][1] - t[i + 1] * dx[i] / 3;
            d += ` C${x1.toFixed(1)},${y1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)} ${pts[i + 1][0].toFixed(1)},${pts[i + 1][1].toFixed(1)}`;
        }
        return d;
    };
    const lineCompletedPath = smoothLine(days.map((d, i) => [xAt(i), yAt(d.completed)]));
    const lineCreatedPath = smoothLine(days.map((d, i) => [xAt(i), yAt(d.created)]));
    const lastX = xAt(days.length - 1).toFixed(1);
    const areaCompletedPath = `${lineCompletedPath} L${lastX},${baseY} L${padL},${baseY} Z`;
    const areaCreatedPath = `${lineCreatedPath} L${lastX},${baseY} L${padL},${baseY} Z`;

    // Horizontal gridlines at nice integer steps -> clean y-axis labels
    const tickStep = yMax <= 5 ? 1 : yMax <= 10 ? 2 : yMax <= 20 ? 5 : yMax <= 50 ? 10 : yMax <= 100 ? 20 : Math.ceil(yMax / 50) * 10;
    const ticks = [];
    for (let v = 0; v <= yMax + 0.001; v += tickStep) ticks.push(v);
    const gridLines = ticks.map((v) => {
        const y = yAt(v).toFixed(1);
        return `<line class="grid${v === 0 ? ' grid-base' : ''}" x1="${padL}" y1="${y}" x2="${padL + innerW}" y2="${y}"></line>` +
            `<text class="ylabel" x="${padL - 7}" y="${(yAt(v) + 3.5).toFixed(1)}" text-anchor="end">${v}</text>`;
    }).join('');

    // Off-scale markers: a small chevron at the top for any clamped (spike) day
    const capChevron = (i) => `M${(xAt(i) - 4).toFixed(1)},${padT + 7} L${xAt(i).toFixed(1)},${padT + 1.5} L${(xAt(i) + 4).toFixed(1)},${padT + 7}`;
    const capMarkers = days.map((d, i) => {
        let s = '';
        if (d.created > yMax) s += `<path class="cap-mark cap-created" d="${capChevron(i)}"></path>`;
        if (d.completed > yMax) s += `<path class="cap-mark cap-completed" d="${capChevron(i)}"></path>`;
        return s;
    }).join('');

    // X-axis: label every 14 days + the last day
    const xLabels = days.map((d, i) => {
        if (i % 14 !== 0 && i !== days.length - 1) return '';
        const [yy, mm, dd] = d.date.split('-').map(Number);
        const lbl = new Date(yy, mm - 1, dd).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
        return `<text class="xlabel" x="${xAt(i).toFixed(1)}" y="${chartH - 8}" text-anchor="middle">${lbl}</text>`;
    }).join('');

    const html = `<svg class="line-chart" viewBox="0 0 ${chartW} ${chartH}">
        <defs>
            <linearGradient id="grad-completed" x1="0" y1="0" x2="0" y2="1">
                <stop class="stop-acc" offset="0%" stop-opacity="0.30"></stop>
                <stop class="stop-acc" offset="100%" stop-opacity="0"></stop>
            </linearGradient>
            <linearGradient id="grad-created" x1="0" y1="0" x2="0" y2="1">
                <stop class="stop-mut" offset="0%" stop-opacity="0.14"></stop>
                <stop class="stop-mut" offset="100%" stop-opacity="0"></stop>
            </linearGradient>
        </defs>
        ${gridLines}
        <path class="area" d="${areaCreatedPath}" fill="url(#grad-created)"></path>
        <path class="area" d="${areaCompletedPath}" fill="url(#grad-completed)"></path>
        <path class="line-created" d="${lineCreatedPath}"></path>
        <path class="line-completed" d="${lineCompletedPath}"></path>
        ${capMarkers}
        ${xLabels}
        <line class="hover-guide" y1="${padT}" y2="${baseY}"></line>
        <circle class="hover-dot dot-created" r="3.5"></circle>
        <circle class="hover-dot dot-completed" r="3.5"></circle>
        <rect class="hover-capture" x="${padL}" y="${padT}" width="${innerW}" height="${innerH}" fill="transparent"></rect>
    </svg>`;
    return { html, geom };
}

// The velocity chart is sized to fill the card's leftover height (the heatmap card
// drives the row height). A ResizeObserver re-fits it on any plot-box change (window
// resize, scrollbar appearing, layout shift). Pixel-space viewBox = no distortion.
let _velocityDays = null, _velocityYMax = 5, _velocityRO = null;
function fitVelocityChart() {
    const plot = document.querySelector('.line-plot');
    if (!plot || _velocityDays == null) return;
    const W = Math.max(280, Math.round(plot.clientWidth));
    const H = Math.max(140, Math.round(plot.clientHeight));
    // Skip if nothing changed (guards against redundant rebuilds + observer feedback loops).
    if (plot._lastW === W && plot._lastH === H && plot.querySelector('.line-chart')) return;
    plot._lastW = W; plot._lastH = H;
    const { html, geom } = buildVelocityChart(_velocityDays, _velocityYMax, W, H);
    plot.innerHTML = html;
    attachLineChartHover(plot.querySelector('.line-chart'), _velocityDays, geom);
}
function observeVelocityPlot() {
    const plot = document.querySelector('.line-plot');
    if (!plot || typeof ResizeObserver === 'undefined') return;
    if (!_velocityRO) _velocityRO = new ResizeObserver(() => fitVelocityChart());
    _velocityRO.disconnect();
    _velocityRO.observe(plot);
}

// --- Activity feed (attribution: who changed what) ---
const ACTOR_META = {
    web: { icon: '🧑', label: 'You (web)' },
    telegram: { icon: '💬', label: 'You (Telegram)' },
    claude: { icon: '🤖', label: 'Claude' },
    device: { icon: '📱', label: 'Device' },
    lan: { icon: '🏠', label: 'LAN' },
    anon: { icon: '•', label: 'Unattributed' },
    system: { icon: '⚙️', label: 'System' },
};
function actorMeta(actor) {
    if (!actor) return ACTOR_META.system;
    if (actor.startsWith('cf:')) return { icon: '🔑', label: actor.slice(3) };
    return ACTOR_META[actor] || { icon: '🤖', label: actor };
}
function activityWhen(ts) {
    if (!ts) return '';
    const iso = ts.replace(' ', 'T');
    const d = new Date(/[Zz+]/.test(iso) ? iso : iso + 'Z');
    const diff = (Date.now() - d.getTime()) / 1000;
    if (isNaN(diff)) return '';
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    if (diff < 604800) return Math.floor(diff / 86400) + 'd ago';
    return d.toLocaleDateString();
}
function activityLine(a) {
    const m = actorMeta(a.actor);
    let what;
    switch (a.action) {
        case 'created': what = 'created'; break;
        case 'completed': what = 'completed'; break;
        case 'cancelled': what = 'cancelled'; break;
        case 'snoozed': what = 'snoozed to ' + esc(a.new_value || ''); break;
        case 'recurring_cloned': what = 'recurred'; break;
        case 'auto_completed': what = 'auto-closed (all subtasks done)'; break;
        case 'subtasks_done': what = 'finished the last subtask of'; break;
        case 'updated':
            if (a.field === 'status') what = 'set status → ' + esc(a.new_value || '');
            else if (a.field === 'tags') what = 'changed tags';
            else what = 'changed ' + esc(a.field || 'a field');
            break;
        default: what = esc(a.action);
    }
    const title = a.task_title ? esc(a.task_title) : (a.task_id ? '#' + a.task_id : '');
    const taskSpan = a.task_id
        ? `<span class="activity-task" onclick="navigateTo('list',{search:'#${a.task_id}'})">${title}</span>`
        : `<span class="activity-task">${title}</span>`;
    return `<div class="activity-row">
        <span class="activity-actor" title="${esc(m.label)}">${m.icon}</span>
        <span class="activity-text"><b>${esc(m.label)}</b> ${what} ${taskSpan}</span>
        <span class="activity-when">${activityWhen(a.created_at)}</span>
    </div>`;
}
async function loadActivityFeed() {
    const box = document.getElementById('stats-activity');
    if (!box) return;
    try {
        const acts = await api('/activity?limit=25');
        if (!acts.length) { box.innerHTML = ''; return; }
        box.innerHTML = `
            <div class="chart-card" style="margin-top:16px">
                <h4>Recent activity <span style="font-weight:400;color:var(--text-muted)">— who changed what</span></h4>
                <div class="activity-list">${acts.map(activityLine).join('')}</div>
            </div>`;
    } catch (e) {
        box.innerHTML = '';
    }
}

async function loadStats() {
    loadActivityFeed();
    const [stats, velocity] = await Promise.all([api('/stats'), api('/stats/velocity')]);
    const grid = document.getElementById('stats-grid');

    const active = stats.total_tasks - (stats.by_status.done || 0);
    const completionRate = stats.total_tasks > 0 ? Math.round(((stats.by_status.done || 0) / stats.total_tasks) * 100) : 0;

    const last7 = velocity.completed.filter(d => d.date >= daysAgoStr(7));
    const last30 = velocity.completed.filter(d => d.date >= daysAgoStr(30));
    const velDay = last7.reduce((s, d) => s + d.count, 0) / 7;
    const velWeek = last7.reduce((s, d) => s + d.count, 0);
    const velMonth = last30.reduce((s, d) => s + d.count, 0);

    const today = todayStr();
    const weekEnd = daysFromNowStr(7);
    const weekAgoCompleted = daysAgoStr(7);

    grid.innerHTML = `
        <div class="stat-card clickable" onclick="navigateTo('list', { active_only: '1' })">
            <div class="value">${active}</div>
            <div class="label">Active Tasks</div>
        </div>
        <div class="stat-card danger clickable" onclick="navigateTo('list', { overdue: '1' })">
            <div class="value">${stats.overdue_count}</div>
            <div class="label">Overdue</div>
        </div>
        <div class="stat-card warning clickable" onclick="navigateTo('list', { due_after: '${today}', due_before: '${weekEnd}', active_only: '1' })">
            <div class="value">${stats.due_this_week}</div>
            <div class="label">Due This Week</div>
        </div>
        <div class="stat-card success clickable" onclick="navigateTo('list', { status: 'done', completed_after: '${weekAgoCompleted}' })">
            <div class="value">${stats.completed_this_week}</div>
            <div class="label">Done This Week</div>
        </div>
        <div class="stat-card">
            <div class="value">${velDay.toFixed(1)}</div>
            <div class="label">Tasks/Day (7d avg)</div>
        </div>
        <div class="stat-card">
            <div class="value">${velocity.current_streak}d</div>
            <div class="label">Streak</div>
        </div>
        <div class="stat-card">
            <div class="value">${velocity.avg_cycle_days}d</div>
            <div class="label">Avg Cycle Time</div>
        </div>
        <div class="stat-card">
            <div class="value">${completionRate}%</div>
            <div class="label">Completion Rate</div>
        </div>
    `;

    // Today's focus panel
    const focusEl = document.getElementById('stats-focus');
    if (stats.overdue_count > 0 || stats.due_this_week > 0) {
        const focusTasks = await api(`/tasks?overdue=true&limit=10`);
        const dueSoon = await api(`/tasks?due_before=${weekEnd}&limit=10`);
        const seen = new Set(focusTasks.map(t => t.id));
        const dueFiltered = dueSoon.filter(t => !seen.has(t.id) && t.status !== 'done' && t.status !== 'cancelled' && t.due_date >= today).slice(0, 5);
        const items = focusTasks.slice(0, 5).concat(dueFiltered);
        focusEl.innerHTML = `
            <div class="focus-panel">
                <div class="focus-panel-header">
                    <h3>Today's focus</h3>
                    <a href="#" onclick="navigateTo('review', { status: 'all_active' }); return false;" style="font-size:12px; color:var(--accent);">Start review &rarr;</a>
                </div>
                <ul class="focus-list">
                    ${items.map(t => {
                        const overdue = t.due_date && t.due_date < today;
                        return `<li onclick="openEditTaskModal(${t.id})">
                            <span class="focus-id">#${t.id}</span>
                            <span class="focus-title">${esc(t.title)}</span>
                            <span class="badge badge-${t.priority}">${t.priority}</span>
                            ${t.due_date ? `<span class="focus-due ${overdue ? 'overdue' : ''}">${t.due_date}</span>` : ''}
                            <button class="btn btn-sm btn-success focus-done" onclick="markDoneWithUndo(${t.id}); event.stopPropagation();">Done</button>
                        </li>`;
                    }).join('')}
                </ul>
            </div>
        `;
    } else {
        focusEl.innerHTML = '';
    }

    // Charts: created vs completed line over 8 weeks
    const charts = document.getElementById('stats-charts');
    const weeksBack = 8;
    const dayCount = weeksBack * 7;
    const completedMap = {};
    const createdMap = {};
    velocity.completed.forEach(d => { completedMap[d.date] = d.count; });
    velocity.created.forEach(d => { createdMap[d.date] = d.count; });

    const days = [];
    for (let i = dayCount - 1; i >= 0; i--) {
        const d = daysAgoStr(i);
        days.push({ date: d, completed: completedMap[d] || 0, created: createdMap[d] || 0 });
    }
    // Robust y-axis: cap near the 95th percentile so the everyday rhythm fills
    // the chart and a one-off bulk spike (e.g. a 390-task import day) can't flatten
    // everything into a line at the bottom. Outliers clamp to the top with a marker;
    // hover always shows the true value.
    const allVals = days.flatMap(d => [d.completed, d.created]);
    const trueMax = Math.max(...allVals, 1);
    const percentile = (arr, p) => {
        const a = [...arr].sort((x, y) => x - y);
        const k = (a.length - 1) * p / 100, f = Math.floor(k);
        return a[f] + (a[Math.min(f + 1, a.length - 1)] - a[f]) * (k - f);
    };
    const niceCeil = (v) => {
        if (v <= 5) return 5;
        const mag = Math.pow(10, Math.floor(Math.log10(v))), n = v / mag;
        return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
    };
    const yMax = Math.max(Math.min(trueMax, niceCeil(percentile(allVals, 95))), 5);

    // Velocity line chart is built by fitVelocityChart() after layout (below),
    // sized to fill the card's available height. yMax/trueMax (data-only) feed the legend.

    // Heatmap: 8 weeks ending with the CURRENT week, so today's week is always visible.
    // Start from the Monday (weeksBack - 1) weeks before this week's Monday.
    const heatDays = [];
    const todayDs = todayStr();
    const startDay = new Date();
    startDay.setDate(startDay.getDate() - ((weeksBack - 1) * 7) + (1 - (startDay.getDay() || 7)));
    for (let i = 0; i < dayCount; i++) {
        const d = new Date(startDay);
        d.setDate(d.getDate() + i);
        const ds = d.toISOString().split('T')[0];
        const isFuture = ds > todayDs;
        const isToday = ds === todayDs;
        const count = completedMap[ds] || 0;
        const lvl = isFuture ? '' : count === 0 ? '' : count <= 2 ? 'l1' : count <= 5 ? 'l2' : count <= 10 ? 'l3' : 'l4';
        const cls = ['heatmap-cell', lvl, isFuture ? 'future' : '', isToday ? 'today' : ''].filter(Boolean).join(' ');
        const label = isFuture ? `${ds}: upcoming` : `${ds}: ${count} task${count === 1 ? '' : 's'} completed`;
        heatDays.push(`<div class="${cls}"${isFuture ? ' data-future="1"' : ''} data-date="${ds}" data-count="${count}" aria-label="${label}"></div>`);
    }

    // Context velocity
    const ctxVel = velocity.by_context_30d || {};
    const ctxTotal = Object.values(ctxVel).reduce((a, b) => a + b, 0) || 1;
    const ctxColors = { pro: 'var(--pro)', perso: 'var(--perso)', family: 'var(--family)', community: 'var(--community)' };
    const ctxBars = Object.entries(ctxVel).map(([k, v]) =>
        `<div class="metric-row">
            <span class="metric-label"><span class="badge badge-${k}">${k}</span></span>
            <span class="metric-value">${v} tasks</span>
        </div>
        <div class="progress-bar-bg">
            <div class="progress-bar-fill" style="width:${(v / ctxTotal * 100).toFixed(0)}%;background:${ctxColors[k] || 'var(--accent)'}"></div>
        </div>`
    ).join('');

    charts.innerHTML = `
        <div class="charts-row">
            <div class="chart-card chart-card--line">
                <h4>Created vs Completed (last 8 weeks)</h4>
                <div class="line-plot"></div>
                <div class="velocity-legend">
                    <span class="leg-completed">Completed</span>
                    <span class="leg-created">Created</span>
                    ${trueMax > yMax ? `<span class="leg-note">▲ spike clamped (axis max ${yMax})</span>` : ''}
                    <span style="margin-left:auto; font-weight:600;">Week: ${velWeek} &nbsp; Month: ${velMonth}</span>
                </div>
            </div>
            <div class="chart-card">
                <h4>Activity Heatmap (8 weeks)</h4>
                <div class="heatmap-grid">${heatDays.join('')}</div>
                <div style="display:flex;justify-content:space-between;margin-top:8px;font-size:10px;color:var(--text-muted);">
                    <span>Less</span>
                    <div style="display:flex;gap:3px;">
                        <div class="heatmap-cell" style="width:12px;height:12px;"></div>
                        <div class="heatmap-cell l1" style="width:12px;height:12px;"></div>
                        <div class="heatmap-cell l2" style="width:12px;height:12px;"></div>
                        <div class="heatmap-cell l3" style="width:12px;height:12px;"></div>
                        <div class="heatmap-cell l4" style="width:12px;height:12px;"></div>
                    </div>
                    <span>More</span>
                </div>
            </div>
        </div>
    `;

    attachHeatmapTooltip();
    _velocityDays = days;
    _velocityYMax = yMax;
    fitVelocityChart();      // immediate build so there's no flash of empty space
    observeVelocityPlot();   // re-fit on any later plot-box change (scrollbar, resize, layout)

    const details = document.getElementById('stats-details');
    const statusOrder = ['todo', 'in_progress', 'backlog', 'blocked', 'done', 'cancelled'];
    const statusColors = { todo: 'var(--accent)', in_progress: 'var(--high)', backlog: 'var(--text-muted)', blocked: 'var(--critical)', done: 'var(--done)', cancelled: 'var(--low)' };

    details.innerHTML = `
        <div style="display:grid; grid-template-columns: 1fr 1fr 1fr; gap: 16px; margin-top: 16px;">
            <div class="chart-card">
                <h4>By Status</h4>
                ${statusOrder.filter(s => stats.by_status[s]).map(s =>
                    `<div class="metric-row" style="cursor:pointer" onclick="navigateTo('list', { status: '${s}' })">
                        <span class="metric-label">${STATUS_LABELS[s]}</span>
                        <span class="metric-value">${stats.by_status[s]}</span>
                    </div>
                    <div class="progress-bar-bg">
                        <div class="progress-bar-fill" style="width:${(stats.by_status[s] / stats.total_tasks * 100).toFixed(0)}%;background:${statusColors[s] || 'var(--accent)'}"></div>
                    </div>`
                ).join('')}
            </div>
            <div class="chart-card">
                <h4>Completed by Context (30d)</h4>
                ${ctxBars || '<div style="color:var(--text-muted);font-size:13px;">No completions in last 30 days</div>'}
            </div>
            <div class="chart-card">
                <h4>By Priority (active)</h4>
                ${Object.entries(stats.by_priority).map(([k, v]) =>
                    `<div class="metric-row" style="cursor:pointer" onclick="navigateTo('list', { priority: '${k}' })">
                        <span class="metric-label"><span class="badge badge-${k}">${k}</span></span>
                        <span class="metric-value">${v}</span>
                    </div>`
                ).join('')}
            </div>
        </div>
    `;
}

// --- Export ---
let exportContent = '';

async function generateExport() {
    const data = await api('/export/summary');
    exportContent = data.summary;
    document.getElementById('export-preview').textContent = exportContent;
}

function copyExport() {
    if (!exportContent) { showToast('Generate a summary first'); return; }
    navigator.clipboard.writeText(exportContent);
    showToast('Copied to clipboard!');
}

function downloadExport() {
    if (!exportContent) { showToast('Generate a summary first'); return; }
    const blob = new Blob([exportContent], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tasktracker-review-${todayStr()}.md`;
    a.click();
    URL.revokeObjectURL(url);
}

async function downloadVaultZip() {
    showToast('Preparing Markdown export...');
    try {
        const headers = {};
        const token = getApiToken();
        if (token) headers['Authorization'] = 'Bearer ' + token;
        const resp = await fetch(`${API}/export/markdown`, { headers });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `tasktracker-vault-${todayStr()}.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast('Downloaded Markdown vault');
    } catch (e) {
        showToast('Export failed: ' + e.message);
    }
}

// --- Task Modal ---
function openNewTaskModal() {
    document.getElementById('modal-title').textContent = 'New Task';
    document.getElementById('task-edit-id').value = '';
    document.getElementById('task-title').value = '';
    document.getElementById('task-description').value = '';
    document.getElementById('task-context').value = 'perso';
    document.getElementById('task-priority').value = 'medium';
    document.getElementById('task-status').value = 'backlog';
    document.getElementById('task-due-date').value = '';
    document.getElementById('task-project').value = '';
    document.getElementById('task-assigned').value = '';
    document.getElementById('task-tags').value = '';
    document.getElementById('task-recurrence').value = '';
    document.getElementById('task-recurrence-interval').value = '';
    document.getElementById('task-notes-section').style.display = 'none';
    document.getElementById('task-links-section').style.display = 'none';
    document.getElementById('task-snooze-row').style.display = 'none';
    document.getElementById('task-notes-list').innerHTML = '';
    document.getElementById('task-note-input').value = '';
    document.getElementById('modal-delete-btn').style.display = 'none';
    document.getElementById('task-modal').classList.add('active');
    setTimeout(() => document.getElementById('task-title').focus(), 0);
}

async function openEditTaskModal(id) {
    const task = await api(`/tasks/${id}`);
    document.getElementById('modal-title').textContent = `Edit Task #${id}`;
    document.getElementById('task-edit-id').value = id;
    document.getElementById('task-title').value = task.title;
    document.getElementById('task-description').value = task.description || '';
    document.getElementById('task-context').value = task.context;
    document.getElementById('task-priority').value = task.priority;
    document.getElementById('task-status').value = task.status;
    document.getElementById('task-due-date').value = task.due_date || '';
    document.getElementById('task-project').value = task.project_id || '';
    document.getElementById('task-assigned').value = task.assigned_to || '';
    document.getElementById('task-tags').value = (task.tags || []).join(', ');
    document.getElementById('task-recurrence').value = task.recurrence || '';
    document.getElementById('task-recurrence-interval').value = task.recurrence_interval || '';
    document.getElementById('task-notes-section').style.display = '';
    document.getElementById('task-links-section').style.display = '';
    document.getElementById('task-snooze-row').style.display = '';
    document.getElementById('task-note-input').value = '';
    document.getElementById('task-link-target').value = '';
    document.getElementById('modal-delete-btn').style.display = 'inline-block';
    await loadNotes(id);
    await loadTaskLinks(id);
    document.getElementById('task-modal').classList.add('active');
}

function closeModal() {
    document.getElementById('task-modal').classList.remove('active');
}

// --- Task links / dependencies ---
const LINK_VERB = { blocks: 'blocks', related: 'related to', duplicate: 'duplicate of' };
const LINK_VERB_IN = { blocks: 'blocked by', related: 'related to', duplicate: 'duplicate of' };
async function loadTaskLinks(taskId) {
    const list = document.getElementById('task-links-list');
    let links;
    try { links = await api(`/tasks/${taskId}/links`); }
    catch (e) { list.innerHTML = ''; return; }
    if (!links.length) {
        list.innerHTML = '<p style="color:var(--text-muted); font-size:12px; margin-bottom:8px;">No links yet.</p>';
        return;
    }
    list.innerHTML = links.map(l => {
        const verb = l.direction === 'outgoing'
            ? (LINK_VERB[l.link_type] || l.link_type)
            : (LINK_VERB_IN[l.link_type] || l.link_type);
        const done = l.other_status === 'done' || l.other_status === 'cancelled';
        return `<div class="link-item">
            <span class="link-verb">${verb}</span>
            <span class="link-target${done ? ' link-done' : ''}" onclick="navigateTo('list',{search:'#${l.other_task_id}'})">#${l.other_task_id} ${esc(l.other_title || '')}</span>
            <button class="note-delete" onclick="removeLink(${l.id})" title="Remove">&times;</button>
        </div>`;
    }).join('');
}
async function addLink() {
    const taskId = document.getElementById('task-edit-id').value;
    const target = parseInt(document.getElementById('task-link-target').value, 10);
    const type = document.getElementById('task-link-type').value;
    if (!taskId || !target) { showToast('Enter a task #id to link'); return; }
    try {
        await api(`/tasks/${taskId}/links`, { method: 'POST', body: JSON.stringify({ to_task_id: target, link_type: type }) });
        document.getElementById('task-link-target').value = '';
        await loadTaskLinks(taskId);
        showToast('Linked');
    } catch (e) { showToast('Link failed: ' + e.message); }
}
async function removeLink(linkId) {
    const taskId = document.getElementById('task-edit-id').value;
    try {
        await api(`/tasks/${taskId}/links/${linkId}`, { method: 'DELETE' });
        await loadTaskLinks(taskId);
    } catch (e) { showToast('Remove failed: ' + e.message); }
}

// --- Notes ---
async function loadNotes(taskId) {
    const notes = await api(`/notes?task_id=${taskId}`);
    const list = document.getElementById('task-notes-list');
    if (!notes.length) {
        list.innerHTML = '<p style="color:var(--text-muted); font-size:12px; margin-bottom:8px;">No notes yet.</p>';
        return;
    }
    list.innerHTML = notes.map(n => {
        const date = new Date(n.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        return `<div class="note-item">
            <div>
                <div class="note-content">${esc(n.content)}</div>
                <div class="note-meta">${date} &middot; ${n.source}</div>
            </div>
            <button class="note-delete" onclick="deleteNote(${n.id})" title="Delete">&times;</button>
        </div>`;
    }).join('');
}

async function addNote() {
    const taskId = document.getElementById('task-edit-id').value;
    const input = document.getElementById('task-note-input');
    const content = input.value.trim();
    if (!content || !taskId) return;
    await api('/notes', {
        method: 'POST',
        body: JSON.stringify({ content, task_id: parseInt(taskId), source: 'web' }),
    });
    input.value = '';
    await loadNotes(taskId);
}

async function deleteNote(noteId) {
    await api(`/notes/${noteId}`, { method: 'DELETE' });
    const taskId = document.getElementById('task-edit-id').value;
    if (taskId) await loadNotes(taskId);
}

async function saveTask() {
    const id = document.getElementById('task-edit-id').value;
    const body = {
        title: document.getElementById('task-title').value.trim(),
        description: document.getElementById('task-description').value.trim() || null,
        context: document.getElementById('task-context').value,
        priority: document.getElementById('task-priority').value,
        status: document.getElementById('task-status').value,
        due_date: document.getElementById('task-due-date').value || null,
        project_id: document.getElementById('task-project').value ? parseInt(document.getElementById('task-project').value) : null,
        assigned_to: document.getElementById('task-assigned').value.trim() || null,
        tags: document.getElementById('task-tags').value.split(',').map(t => t.trim()).filter(Boolean),
        recurrence: document.getElementById('task-recurrence').value || null,
        recurrence_interval: document.getElementById('task-recurrence-interval').value ? parseInt(document.getElementById('task-recurrence-interval').value) : null,
    };

    if (!body.title) { showToast('Title is required'); return; }

    if (id) {
        await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify(body) });
        showToast('Task updated');
    } else {
        await api('/tasks', { method: 'POST', body: JSON.stringify(body) });
        showToast('Task created');
    }

    closeModal();
    reloadCurrentView();
}

// --- Projects View ---
let currentProjectId = null;

function renderProjectCard(p) {
    const total = p.total_tasks || 0;
    const done = p.done_tasks || 0;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    const isComplete = pct === 100 && total > 0;

    return `
    <div class="project-card" onclick="openProjectKanban(${p.id}); event.stopPropagation();">
        <div class="project-card-header">
            <span class="project-card-name">${esc(p.name)}</span>
            <span class="badge badge-${p.context}">${p.context}</span>
            <button class="btn btn-sm btn-outline" onclick="openEditProjectModal(${p.id}); event.stopPropagation();" title="Edit">Edit</button>
        </div>
        ${p.description ? `<div class="project-card-desc">${esc(p.description)}</div>` : ''}
        <div class="progress-bar">
            <div class="progress-bar-fill${isComplete ? ' complete' : ''}" style="width:${pct}%"></div>
        </div>
        <div class="project-card-stats">
            <span>${done}/${total} tasks done &middot; ${p.task_count} active</span>
            <span class="pct">${pct}%</span>
        </div>
    </div>`;
}

function renderProjectGroup(title, projs) {
    if (!projs.length) return '';
    return `
    <div class="project-group">
        <h3 class="project-group-title">${title} <span class="project-group-count">${projs.length}</span></h3>
        ${projs.map(renderProjectCard).join('')}
    </div>`;
}

async function loadProjectsList() {
    const ctx = document.getElementById('projects-filter-context').value;
    const statusFilter = document.getElementById('projects-filter-status').value;

    let params = new URLSearchParams();
    if (ctx) params.set('context', ctx);
    if (statusFilter) params.set('status', statusFilter);

    const projs = await api(`/projects?${params}`);
    const container = document.getElementById('projects-list');

    if (!projs.length) {
        container.innerHTML = '<p style="color:var(--text-muted)">No projects found.</p>';
        return;
    }

    const active = projs.filter(p => p.status === 'active');
    const onHold = projs.filter(p => p.status === 'on_hold');
    const sustainment = projs.filter(p => p.status === 'sustainment');
    const completed = projs.filter(p => p.status === 'completed');
    const archived = projs.filter(p => p.status === 'archived');

    container.innerHTML =
        renderProjectGroup('Active', active) +
        renderProjectGroup('On Hold', onHold) +
        renderProjectGroup('Sustainment', sustainment) +
        renderProjectGroup('Completed', completed) +
        renderProjectGroup('Archived', archived);
}

async function openProjectKanban(projectId) {
    currentProjectId = projectId;
    const projs = await api('/projects');
    const proj = projs.find(p => p.id === projectId);
    if (!proj) return;

    document.getElementById('projects-list').style.display = 'none';
    document.querySelector('#view-projects > .toolbar').style.display = 'none';
    document.getElementById('project-kanban').style.display = '';
    document.getElementById('project-kanban-title').textContent = proj.name;

    const tasks = await api(`/projects/${projectId}/tasks`);
    const statuses = ['backlog', 'todo', 'in_progress', 'blocked', 'done'];
    const labels = { backlog: 'Backlog', todo: 'To Do', in_progress: 'In Progress', blocked: 'Blocked', done: 'Done' };

    const board = document.getElementById('project-kanban-board');
    // Keep the place only when re-rendering the same project (a change made on it).
    const scrollSnap = board.dataset.projectId === String(projectId) ? captureBoardScroll(board) : null;
    board.dataset.projectId = String(projectId);
    board.innerHTML = statuses.map(s => {
        const col = tasks.filter(t => t.status === s);
        return `
            <div class="column">
                <div class="column-header">${labels[s]} <span class="count">${col.length}</span></div>
                <div class="column-body" data-status="${s}">
                    ${col.map(t => renderCard(t)).join('')}
                </div>
            </div>`;
    }).join('');

    if (scrollSnap) restoreBoardScroll(board, scrollSnap);
    initBoardDragDrop();
}

function openNewTaskInProject() {
    openNewTaskModal();
    document.getElementById('task-project').value = currentProjectId;
    const proj = projects.find(p => p.id === currentProjectId);
    if (proj) document.getElementById('task-context').value = proj.context;
    document.getElementById('task-status').value = 'todo';
}

function closeProjectKanban() {
    document.getElementById('project-kanban').style.display = 'none';
    document.getElementById('projects-list').style.display = '';
    document.querySelector('#view-projects > .toolbar').style.display = '';
    currentProjectId = null;
    loadProjectsList();
}

function openNewProjectModal() {
    document.getElementById('project-modal-title').textContent = 'New Project';
    document.getElementById('project-edit-id').value = '';
    document.getElementById('project-name').value = '';
    document.getElementById('project-description').value = '';
    document.getElementById('project-context').value = 'perso';
    document.getElementById('project-status').value = 'active';
    document.getElementById('project-notes-section').style.display = 'none';
    document.getElementById('project-notes-list').innerHTML = '';
    document.getElementById('project-note-input').value = '';
    document.getElementById('project-modal').classList.add('active');
}

async function openEditProjectModal(id) {
    const projs = await api('/projects');
    const proj = projs.find(p => p.id === id);
    if (!proj) return;

    document.getElementById('project-modal-title').textContent = `Edit: ${proj.name}`;
    document.getElementById('project-edit-id').value = id;
    document.getElementById('project-name').value = proj.name;
    document.getElementById('project-description').value = proj.description || '';
    document.getElementById('project-context').value = proj.context;
    document.getElementById('project-status').value = proj.status;
    document.getElementById('project-notes-section').style.display = '';
    document.getElementById('project-note-input').value = '';
    await loadProjectNotes(id);
    document.getElementById('project-modal').classList.add('active');
}

function closeProjectModal() {
    document.getElementById('project-modal').classList.remove('active');
}

async function saveProject() {
    const id = document.getElementById('project-edit-id').value;
    const body = {
        name: document.getElementById('project-name').value.trim(),
        description: document.getElementById('project-description').value.trim() || null,
        context: document.getElementById('project-context').value,
        status: document.getElementById('project-status').value,
    };

    if (!body.name) { showToast('Name is required'); return; }

    if (id) {
        await api(`/projects/${id}`, { method: 'PUT', body: JSON.stringify(body) });
    } else {
        await api('/projects', { method: 'POST', body: JSON.stringify(body) });
    }

    closeProjectModal();
    loadProjectsList();
    loadProjects();
}

async function loadProjectNotes(projectId) {
    const notes = await api(`/notes?project_id=${projectId}`);
    const list = document.getElementById('project-notes-list');
    if (!notes.length) {
        list.innerHTML = '<p style="color:var(--text-muted); font-size:12px; margin-bottom:8px;">No notes yet.</p>';
        return;
    }
    list.innerHTML = notes.map(n => {
        const date = new Date(n.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        return `<div class="note-item">
            <div>
                <div class="note-content">${esc(n.content)}</div>
                <div class="note-meta">${date} &middot; ${n.source}</div>
            </div>
            <button class="note-delete" onclick="deleteProjectNote(${n.id})" title="Delete">&times;</button>
        </div>`;
    }).join('');
}

async function addProjectNote() {
    const projectId = document.getElementById('project-edit-id').value;
    const input = document.getElementById('project-note-input');
    const content = input.value.trim();
    if (!content || !projectId) return;
    await api('/notes', {
        method: 'POST',
        body: JSON.stringify({ content, project_id: parseInt(projectId), source: 'web' }),
    });
    input.value = '';
    await loadProjectNotes(projectId);
}

async function deleteProjectNote(noteId) {
    await api(`/notes/${noteId}`, { method: 'DELETE' });
    const projectId = document.getElementById('project-edit-id').value;
    if (projectId) await loadProjectNotes(projectId);
}

// --- Backlog Review Mode ---
let reviewQueue = [];
let reviewIndex = 0;
let reviewStats = { keep: 0, someday: 0, snooze: 0, dismiss: 0, done: 0, skipped: 0 };
let reviewLastDecision = null; // { taskId, action, prevState }

function loadReviewFilters() {
    try {
        const saved = JSON.parse(localStorage.getItem('reviewFilters') || '{}');
        document.getElementById('review-filter-context').value = saved.context || '';
        document.getElementById('review-filter-status').value = saved.status || 'backlog';
        document.getElementById('review-filter-age').value = saved.age || '';
    } catch {}
}

function saveReviewFilters() {
    const f = {
        context: document.getElementById('review-filter-context').value,
        status: document.getElementById('review-filter-status').value,
        age: document.getElementById('review-filter-age').value,
    };
    localStorage.setItem('reviewFilters', JSON.stringify(f));
}

async function startReview() {
    const ctx = document.getElementById('review-filter-context').value;
    const statusVal = document.getElementById('review-filter-status').value;
    const age = parseInt(document.getElementById('review-filter-age').value || '0');

    let params = new URLSearchParams();
    if (ctx) params.set('context', ctx);
    if (statusVal === 'someday') params.set('priority', 'someday');
    else if (statusVal === 'all_active') {
        // No status filter, but exclude done/cancelled by client
    }
    else params.set('status', statusVal);
    params.set('limit', '10000');

    let tasks = await api(`/tasks?${params}`);
    if (statusVal === 'all_active') {
        tasks = tasks.filter(t => t.status !== 'done' && t.status !== 'cancelled');
    }
    if (age > 0) {
        tasks = tasks.filter(t => daysSince(t.created_at) >= age);
    }
    // Order: oldest first (most stale first - usually what you want to triage)
    tasks.sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
    reviewQueue = tasks;
    reviewIndex = 0;
    reviewStats = { keep: 0, someday: 0, snooze: 0, dismiss: 0, done: 0, skipped: 0 };
    reviewLastDecision = null;

    renderReview();
}

function restartReview() { startReview(); }

function renderReview() {
    const empty = document.getElementById('review-empty');
    const done = document.getElementById('review-done');
    const cardArea = document.getElementById('review-card-area');

    if (!reviewQueue.length) {
        empty.style.display = '';
        done.style.display = 'none';
        cardArea.style.display = 'none';
        return;
    }

    if (reviewIndex >= reviewQueue.length) {
        empty.style.display = 'none';
        cardArea.style.display = 'none';
        done.style.display = '';
        const total = reviewStats.keep + reviewStats.someday + reviewStats.snooze + reviewStats.dismiss + reviewStats.done;
        document.getElementById('review-done-stats').textContent =
            `Reviewed ${total} task${total === 1 ? '' : 's'}: ${reviewStats.keep} kept, ${reviewStats.someday} → someday, ${reviewStats.snooze} snoozed, ${reviewStats.dismiss} dismissed, ${reviewStats.done} done.`;
        return;
    }

    empty.style.display = 'none';
    done.style.display = 'none';
    cardArea.style.display = '';

    const t = reviewQueue[reviewIndex];
    const card = document.getElementById('review-card');
    const projName = t.project_name ? esc(t.project_name) : null;
    const tags = (t.tags || []).map(tag => `<span class="tag">${esc(tag)}</span>`).join('');
    card.innerHTML = `
        <div class="review-card-id">#${t.id}</div>
        <div class="review-card-title">${esc(t.title)}</div>
        ${t.description ? `<div class="review-card-desc">${esc(t.description)}</div>` : ''}
        <div class="review-card-meta">
            <span class="badge badge-${t.context}">${t.context}</span>
            <span class="badge badge-${t.priority}">${t.priority}</span>
            <span class="badge badge-status-${t.status}">${STATUS_LABELS[t.status] || t.status}</span>
            ${projName ? `<span class="card-project">${projName}</span>` : ''}
            ${t.due_date ? `<span class="due">${t.due_date}</span>` : ''}
            ${tags}
        </div>
        <div class="review-card-stats">
            Created ${formatAge(t.created_at)} ago
            ${t.updated_at && t.updated_at !== t.created_at ? `&middot; Updated ${formatAge(t.updated_at)} ago` : ''}
        </div>
    `;

    document.getElementById('review-progress-text').textContent =
        `${reviewIndex + 1} of ${reviewQueue.length}  ·  ${reviewStats.keep + reviewStats.someday + reviewStats.snooze + reviewStats.dismiss + reviewStats.done} decided  ·  ${reviewStats.skipped} skipped`;
    const pct = ((reviewIndex) / reviewQueue.length * 100).toFixed(1);
    document.getElementById('review-progress-fill').style.width = `${pct}%`;
}

async function reviewDecide(action) {
    if (reviewIndex >= reviewQueue.length) return;
    const task = reviewQueue[reviewIndex];
    const prev = { status: task.status, priority: task.priority, due_date: task.due_date };
    reviewLastDecision = { taskId: task.id, action, prev };

    try {
        if (action === 'keep') {
            if (task.status !== 'todo') {
                await api(`/tasks/${task.id}`, { method: 'PUT', body: JSON.stringify({ status: 'todo' }) });
            }
            reviewStats.keep++;
            showToast(`#${task.id} kept`);
        } else if (action === 'someday') {
            await api(`/tasks/${task.id}`, { method: 'PUT', body: JSON.stringify({ priority: 'someday', status: 'backlog' }) });
            reviewStats.someday++;
            showToast(`#${task.id} → someday`);
        } else if (action === 'snooze') {
            await api(`/tasks/${task.id}/snooze`, { method: 'POST', body: JSON.stringify({ days: 30 }) });
            reviewStats.snooze++;
            showToast(`#${task.id} snoozed 30d`);
        } else if (action === 'dismiss') {
            await api(`/tasks/${task.id}`, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) });
            reviewStats.dismiss++;
            showToast(`#${task.id} dismissed`);
        } else if (action === 'done') {
            const result = await api(`/tasks/${task.id}/done`, { method: 'POST' });
            reviewStats.done++;
            showToast(result.next_task_id
                ? `#${task.id} done · next recurrence #${result.next_task_id}`
                : `#${task.id} done`);
        } else if (action === 'edit') {
            openEditTaskModal(task.id);
            return;
        } else if (action === 'skip') {
            reviewStats.skipped++;
            reviewLastDecision = null;
        }
        reviewIndex++;
        renderReview();
    } catch (err) {
        showToast('Action failed: ' + err.message);
    }
}

async function reviewUndo() {
    if (!reviewLastDecision) {
        showToast('Nothing to undo');
        return;
    }
    const { taskId, prev } = reviewLastDecision;
    try {
        await api(`/tasks/${taskId}`, { method: 'PUT', body: JSON.stringify({
            status: prev.status,
            priority: prev.priority,
            due_date: prev.due_date,
        })});
        // Decrement the stat that was just incremented
        const last = reviewLastDecision.action;
        if (reviewStats[last] > 0) reviewStats[last]--;
        reviewIndex--;
        reviewLastDecision = null;
        showToast('Undone');
        // Refresh task in queue
        const fresh = await api(`/tasks/${taskId}`);
        reviewQueue[reviewIndex] = fresh;
        renderReview();
    } catch (err) {
        showToast('Undo failed: ' + err.message);
    }
}

// --- Saved Views ---
function loadSavedViews() {
    try { return JSON.parse(localStorage.getItem('savedViews') || '[]'); }
    catch { return []; }
}

function persistSavedViews(views) {
    localStorage.setItem('savedViews', JSON.stringify(views));
}

function saveCurrentView() {
    const name = prompt('Save this view as:');
    if (!name) return;
    const hash = window.location.hash || '#stats';
    const views = loadSavedViews();
    if (views.find(v => v.name === name)) {
        if (!confirm(`Overwrite "${name}"?`)) return;
        const idx = views.findIndex(v => v.name === name);
        views[idx] = { name, hash };
    } else {
        views.push({ name, hash });
    }
    persistSavedViews(views);
    renderSavedViews();
    showToast(`Saved view: ${name}`);
}

function renderSavedViews() {
    const container = document.getElementById('saved-views-list');
    if (!container) return;
    const views = loadSavedViews();
    if (!views.length) {
        container.innerHTML = '<div class="saved-views-empty">Filter tasks then click + to save</div>';
        return;
    }
    container.innerHTML = views.map(v => `
        <div class="saved-view" onclick="window.location.hash = '${v.hash.replace(/^#/, '')}'">
            <span class="saved-view-name">${esc(v.name)}</span>
            <button class="saved-view-delete" onclick="deleteSavedView('${esc(v.name).replace(/'/g, '&#39;')}'); event.stopPropagation();" title="Delete">&times;</button>
        </div>
    `).join('');
}

function deleteSavedView(name) {
    const views = loadSavedViews().filter(v => v.name !== name);
    persistSavedViews(views);
    renderSavedViews();
}

// --- Shortcuts Help ---
function showShortcutsHelp() {
    document.getElementById('shortcuts-modal').classList.add('active');
}

function closeShortcutsHelp() {
    document.getElementById('shortcuts-modal').classList.remove('active');
}

// --- Keyboard Shortcuts ---
function bindKeyboardShortcuts() {
    document.addEventListener('keydown', e => {
        // Don't trigger when typing in inputs
        const inField = e.target.matches('input, textarea, select');
        const modalOpen = document.querySelector('.modal-overlay.active');

        // Esc closes whatever is open
        if (e.key === 'Escape') {
            if (modalOpen) {
                if (modalOpen.id === 'task-modal') closeModal();
                else if (modalOpen.id === 'project-modal') closeProjectModal();
                else if (modalOpen.id === 'shortcuts-modal') closeShortcutsHelp();
                e.preventDefault();
            }
            return;
        }

        // Cmd/Ctrl+Enter saves modal
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            if (modalOpen && modalOpen.id === 'task-modal') {
                saveTask();
                e.preventDefault();
                return;
            }
            if (modalOpen && modalOpen.id === 'project-modal') {
                saveProject();
                e.preventDefault();
                return;
            }
        }

        if (inField || modalOpen) return;

        // Review mode shortcuts
        if (currentView === 'review') {
            if (['k', 'K'].includes(e.key)) { reviewDecide('keep'); e.preventDefault(); return; }
            if (['s', 'S'].includes(e.key)) { reviewDecide('someday'); e.preventDefault(); return; }
            if (['z', 'Z'].includes(e.key)) { reviewDecide('snooze'); e.preventDefault(); return; }
            if (['d', 'D'].includes(e.key)) { reviewDecide('dismiss'); e.preventDefault(); return; }
            if (['x', 'X'].includes(e.key)) { reviewDecide('done'); e.preventDefault(); return; }
            if (['e', 'E'].includes(e.key)) { reviewDecide('edit'); e.preventDefault(); return; }
            if (e.key === 'ArrowRight') { reviewDecide('skip'); e.preventDefault(); return; }
            if (['u', 'U'].includes(e.key)) { reviewUndo(); e.preventDefault(); return; }
        }

        // Global
        if (e.key === '/') {
            const search = currentView === 'list'
                ? document.getElementById('list-search')
                : document.getElementById('filter-search');
            if (search) { search.focus(); e.preventDefault(); }
            return;
        }
        if (e.key === '?') { showShortcutsHelp(); e.preventDefault(); return; }
        if (e.key === 'n') { openNewTaskModal(); e.preventDefault(); return; }

        const numMap = { '1': 'stats', '2': 'board', '3': 'list', '4': 'review', '5': 'projects' };
        if (numMap[e.key]) {
            const view = numMap[e.key];
            const persisted = loadPersistedFilters(view);
            navigateTo(view, persisted);
            e.preventDefault();
            return;
        }

        // Cmd/Ctrl+Z = global undo
        if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey) {
            if (undoQueue.length > 0) { performUndo(); e.preventDefault(); }
        }
    });
}

// --- Toast & Undo ---
let toastTimer;
const undoQueue = [];

function showToast(msg, undoAction = null, undoLabel = 'Undo') {
    const el = document.getElementById('toast');
    const msgEl = document.getElementById('toast-msg');
    const undoEl = document.getElementById('toast-undo');
    if (!el || !msgEl) return;

    msgEl.textContent = msg;
    if (undoAction && undoEl) {
        undoEl.style.display = '';
        undoEl.textContent = undoLabel;
    } else if (undoEl) {
        undoEl.style.display = 'none';
    }

    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('visible'), 8000);
}

function pushUndo(label, action) {
    undoQueue.push({ label, action, ts: Date.now() });
    if (undoQueue.length > 10) undoQueue.shift();
    showToast(label, true);
}

async function performUndo() {
    if (!undoQueue.length) {
        showToast('Nothing to undo');
        return;
    }
    const item = undoQueue.pop();
    try {
        await item.action();
        showToast('Undone: ' + item.label);
    } catch (err) {
        showToast('Undo failed: ' + err.message);
    }
}

// --- Util ---
function esc(str) {
    if (str == null) return '';
    const d = document.createElement('div');
    d.textContent = String(str);
    return d.innerHTML;
}
