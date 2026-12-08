const API = '/api';
let currentView = 'stats';
let projects = [];
let projectByIdMap = {};

const RECURRENCE_UNIT_PLURAL = { daily: 'days', weekly: 'weeks', monthly: 'months', yearly: 'years' };

const STATUS_LABELS = {
    backlog: 'Backlog',
    todo: 'To do',
    in_progress: 'In progress',
    blocked: 'Blocked',
    done: 'Done',
    cancelled: 'Cancelled',
};

const PRIORITY_LABELS = {
    critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', someday: 'Someday',
};

const VALID_VIEWS = ['stats', 'board', 'list', 'review', 'projects', 'inbox', 'export', 'calendar', 'telegram'];

function formatRecurrence(recurrence, interval) {
    if (!recurrence) return '';
    if (!interval || interval <= 1) return recurrence;
    return `every ${interval} ${RECURRENCE_UNIT_PLURAL[recurrence] || recurrence}`;
}

// Dates: always the local calendar day. toISOString() is UTC, which east of Greenwich is
// still "yesterday" between midnight and 1 am (2 am in summer).
function localYmd(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function todayStr() { return localYmd(new Date()); }
function daysAgoStr(days) { const d = new Date(); d.setDate(d.getDate() - days); return localYmd(d); }
function daysFromNowStr(days) { const d = new Date(); d.setDate(d.getDate() + days); return localYmd(d); }
function parseYmd(s) { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); }
// Calendar days from today to a YYYY-MM-DD date (negative = in the past)
function dayDiff(ymd) { return Math.round((parseYmd(ymd) - parseYmd(todayStr())) / 86400000); }

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function fullDate(ymd) {
    const d = parseYmd(ymd);
    return `${WEEKDAY_SHORT[d.getDay()]} ${d.getDate()} ${MONTH_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}
function shortDate(ymd) {
    const d = parseYmd(ymd);
    const s = `${MONTH_SHORT[d.getMonth()]} ${d.getDate()}`;
    return d.getFullYear() === new Date().getFullYear() ? s : `${s}, ${d.getFullYear()}`;
}
// Due dates read relative within a week ("Tomorrow", "Fri", "2 days late"), short beyond ("Dec 18").
function fmtDue(ymd, finished = false) {
    if (!ymd) return null;
    const n = dayDiff(ymd);
    let text, cls = '';
    if (n < 0 && !finished) { text = n === -1 ? '1 day late' : `${-n} days late`; cls = 'late'; }
    else if (n === 0) { text = 'Today'; cls = finished ? '' : 'soon'; }
    else if (n === 1) text = 'Tomorrow';
    else if (n === -1) text = 'Yesterday';
    else if (n > 1 && n <= 6) text = WEEKDAY_SHORT[parseYmd(ymd).getDay()];
    else text = shortDate(ymd);
    return { text, cls, title: fullDate(ymd) };
}
function dueHtml(ymd, finished = false, extraClass = '') {
    const f = fmtDue(ymd, finished);
    if (!f) return '';
    return `<span class="due ${f.cls} ${extraClass}" title="${f.title}">${f.text}</span>`;
}
function plural(n, word, many) { return `${n} ${n === 1 ? word : (many || word + 's')}`; }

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
// Whole phrases: "today", "yesterday", "12 days ago", "3 months ago"
function agoPhrase(dateStr) {
    const d = daysSince(dateStr);
    if (d <= 0) return 'today';
    if (d === 1) return 'yesterday';
    if (d < 30) return `${d} days ago`;
    if (d < 365) return `${plural(Math.floor(d / 30), 'month')} ago`;
    return `${plural(Math.floor(d / 365), 'year')} ago`;
}

// --- Theme & Density ---
function applyTheme(dark) {
    document.documentElement.classList.toggle('dark', dark);
    document.querySelectorAll('.theme-use').forEach(u => u.setAttribute('href', dark ? '#i-sun' : '#i-moon'));
    document.querySelectorAll('.theme-label').forEach(l => { l.textContent = dark ? 'Light mode' : 'Dark mode'; });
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
    document.querySelectorAll('.density-label').forEach(dl => { dl.textContent = density === 'comfortable' ? 'Comfortable' : 'Compact'; });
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

    // Sort headers (mouse and keyboard)
    document.querySelectorAll('#view-list th.sortable').forEach(th => {
        th.addEventListener('click', () => onSortHeaderClick(th.dataset.sort));
        th.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSortHeaderClick(th.dataset.sort); }
        });
    });

    // Dialogs: close on a real backdrop click or Esc, then give focus back to what opened them
    const DIALOG_CLOSERS = { 'task-modal': () => closeModal(), 'project-modal': () => closeProjectModal(), 'shortcuts-modal': () => closeShortcutsHelp() };
    Object.entries(DIALOG_CLOSERS).forEach(([id, close]) => {
        const d = document.getElementById(id);
        if (!d) return;
        let downOnBackdrop = false;
        d.addEventListener('mousedown', e => { downOnBackdrop = e.target === d; });
        d.addEventListener('click', e => { if (e.target === d && downOnBackdrop) close(); });
        d.addEventListener('cancel', e => { e.preventDefault(); close(); });
        d.addEventListener('close', restoreFocusAfterDialog);
    });
    document.getElementById('task-title').addEventListener('input', () => setFieldError('task-title', false));
    document.getElementById('project-name').addEventListener('input', () => setFieldError('project-name', false));
    document.querySelectorAll('textarea.desc-input').forEach(t => t.addEventListener('input', () => autoGrow(t)));

    // Toast stays while the pointer or focus is on it
    const toastEl = document.getElementById('toast');
    ['mouseenter', 'focusin'].forEach(ev => toastEl.addEventListener(ev, () => { toastHovered = true; }));
    ['mouseleave', 'focusout'].forEach(ev => toastEl.addEventListener(ev, () => { toastHovered = false; }));

    // Popovers close on an outside click
    document.addEventListener('click', e => {
        if (!e.target.closest('#card-menu, .card-menu-btn')) closeCardMenu();
        if (!e.target.closest('#sync-panel, #sync-status, #mobile-sync')) closeSyncPanel();
    });
    document.getElementById('card-menu').addEventListener('keydown', cardMenuKeydown);

    // Phone and desktop layouts render the list differently
    PHONE_MQ.addEventListener('change', () => { applyPhonePlaceholders(); if (currentView === 'list') renderList(listAllTasks); });
    BOARD_MQ.addEventListener('change', () => { if (currentView === 'board') loadBoard(); });
    applyPhonePlaceholders();
    const kb = document.getElementById('kanban-board');
    kb.addEventListener('scroll', () => requestAnimationFrame(syncBoardSegFromScroll), { passive: true });

    // Offline layer tells us when a view shows the copy saved on this device
    window.addEventListener('tt-cache', e => {
        const b = document.getElementById('cache-banner');
        if (b) b.hidden = !(e.detail && e.detail.fromCache);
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
    document.getElementById('list-sort-select').addEventListener('change', e => {
        listSortFromString(e.target.value);
        persistAndReload('list');
    });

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
    // A debounced search can fire after you switched views: save it, but stay where you are
    if (currentView !== view) return;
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
        const sortSel = document.getElementById('list-sort-select');
        sortSel.value = [...sortSel.options].some(o => o.value === (params.sort || '')) ? (params.sort || '') : '';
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

let previousView = null;
function switchView(view, params = {}) {
    if (currentView !== view) previousView = currentView;
    currentView = view;
    document.querySelectorAll('.main > section').forEach(s => s.style.display = 'none');
    const el = document.getElementById(`view-${view}`);
    if (el) el.style.display = '';
    document.querySelectorAll('.sidebar nav a, #more-sheet a[data-view]').forEach(a => {
        const on = a.dataset.view === view;
        a.classList.toggle('active', on);
        if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    closeCardMenu();
    // On mobile, highlight the "More" tab when the active view lives inside the sheet
    const moreBtn = document.querySelector('.nav-more');
    if (moreBtn) {
        moreBtn.classList.toggle('active', !!document.querySelector(`#more-sheet a[data-view="${view}"]`));
    }

    applyFiltersToView(view, params);
    clearSelection();
    updateFilterCounts();

    if (view === 'board') loadBoard();
    else if (view === 'list') loadList();
    else if (view === 'projects') { resetProjectKanbanView(); loadProjectsList(); }
    else if (view === 'inbox') loadInbox();
    else if (view === 'telegram') loadTelegramFeed();
    else if (view === 'stats') loadStats();
    else if (view === 'calendar') loadCalendar();
    else if (view === 'review') {
        loadReviewFilters(params);
        startReview();
    }
}

// --- Shared view helpers ---
const PHONE_MQ = window.matchMedia('(max-width: 640px)');
const BOARD_MQ = window.matchMedia('(max-width: 768px)');

function stateHtml(kind, text, actionLabel, actionJs) {
    return `<div class="view-state view-state-${kind}"><p>${text}</p>${actionLabel ? `<button type="button" class="btn btn-sm btn-outline" onclick="${actionJs}">${esc(actionLabel)}</button>` : ''}</div>`;
}

function applyPhonePlaceholders() {
    const qa = document.getElementById('quick-add-input');
    if (qa) qa.placeholder = PHONE_MQ.matches ? 'Quick add a task' : 'Quick add: "Buy milk @perso !high tomorrow #shopping +garden"';
}

function toggleFilters(id, btn) {
    const el = document.getElementById(id);
    if (!el) return;
    const open = !el.classList.contains('open');
    el.classList.toggle('open', open);
    if (btn) btn.setAttribute('aria-expanded', String(open));
}

// "Filters · 2" on phones, so hidden filters are never forgotten
function updateFilterCounts() {
    [['board-filters'], ['list-filters']].forEach(([id]) => {
        const box = document.getElementById(id);
        if (!box) return;
        const n = [...box.querySelectorAll('select')].filter(s => s.id !== 'list-sort-select' && s.value).length;
        const btn = document.querySelector(`.filter-toggle[aria-controls="${id}"] .filter-count`);
        if (btn) btn.textContent = n ? ` · ${n}` : '';
    });
}

function setFieldError(id, on) {
    const input = document.getElementById(id);
    const err = document.getElementById(`${id}-error`);
    if (err) err.hidden = !on;
    if (input) { if (on) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
}

function autoGrow(t) {
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight + 2, 320) + 'px';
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
let calSelected = null;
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
    let tasks;
    try {
        tasks = await api(`/tasks?due_after=${first}&due_before=${last}&limit=1000`);
    } catch (e) {
        grid.innerHTML = '';
        document.getElementById('cal-day-panel').innerHTML = stateHtml('error', 'Could not load the calendar.', 'Retry', 'loadCalendar()');
        return;
    }
    const byDay = {};
    tasks.forEach(t => {
        if (!t.due_date || t.status === 'cancelled') return;
        (byDay[t.due_date] = byDay[t.due_date] || []).push(t);
    });
    window._calByDay = byDay;
    const today = todayStr();
    if (!calSelected || calSelected.slice(0, 7) !== first.slice(0, 7)) {
        calSelected = today.slice(0, 7) === first.slice(0, 7) ? today : first;
    }
    const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const firstDow = (new Date(calYear, calMonth, 1).getDay() + 6) % 7; // 0 = Monday
    let cells = '';
    for (let i = 0; i < firstDow; i++) cells += '<div class="cal-cell cal-empty" aria-hidden="true"></div>';
    for (let d = 1; d <= daysInMonth; d++) {
        const ds = calYmd(calYear, calMonth, d);
        const dayTasks = byDay[ds] || [];
        const open = dayTasks.filter(t => t.status !== 'done').length;
        const chips = dayTasks.slice(0, 4).map(t => {
            const done = t.status === 'done';
            return `<button type="button" class="cal-chip cal-ctx-${esc(t.context)}${done ? ' cal-chip-done' : ''}" onclick="event.stopPropagation(); openEditTaskModal(${t.id})" title="${esc(t.title)}">${esc(t.title)}</button>`;
        }).join('');
        const more = dayTasks.length > 4 ? `<button type="button" class="cal-more" onclick="event.stopPropagation(); selectCalDay('${ds}')">+${dayTasks.length - 4} more</button>` : '';
        const dots = dayTasks.length ? `<span class="cal-count${open ? '' : ' all-done'}">${dayTasks.length}</span>` : '';
        cells += `<div class="cal-cell${ds === today ? ' cal-today' : ''}${ds === calSelected ? ' cal-selected' : ''}" data-date="${ds}" onclick="selectCalDay('${ds}')">
            <button type="button" class="cal-daynum" onclick="event.stopPropagation(); selectCalDay('${ds}')" aria-label="${fullDate(ds)}, ${plural(dayTasks.length, 'task')}">${d}</button>${dots}${chips}${more}</div>`;
    }
    grid.innerHTML = wd.map(w => `<div class="cal-wd">${w}</div>`).join('') + cells;
    renderCalDay();
}

function selectCalDay(ds) {
    calSelected = ds;
    document.querySelectorAll('.cal-cell[data-date]').forEach(c => c.classList.toggle('cal-selected', c.dataset.date === ds));
    renderCalDay();
}

function renderCalDay() {
    const panel = document.getElementById('cal-day-panel');
    if (!panel || !calSelected) return;
    const list = ((window._calByDay || {})[calSelected] || []).slice()
        .sort((a, b) => (a.status === 'done') - (b.status === 'done'));
    const n = dayDiff(calSelected);
    const rel = n === 0 ? 'Today, ' : n === 1 ? 'Tomorrow, ' : n === -1 ? 'Yesterday, ' : '';
    panel.innerHTML = `<h3>${rel}${fullDate(calSelected)}</h3>` + (list.length
        ? `<ul class="day-list">${list.map(t => `<li><button type="button" class="day-task${t.status === 'done' ? ' is-done' : ''}" onclick="openEditTaskModal(${t.id})">
                ${ctxBadge(t.context)}<span class="day-task-title">${esc(t.title)}</span>${prioFlag(t.priority)}<span class="card-id">#${t.id}</span></button></li>`).join('')}</ul>`
        : '<p class="muted">Nothing due.</p>');
}
// --- Mobile "More" sheet ---
function toggleMoreSheet() {
    const s = document.getElementById('more-sheet');
    if (!s) return;
    const open = !s.classList.contains('open');
    s.classList.toggle('open', open);
    s.inert = !open;
    const btn = document.querySelector('.nav-more');
    if (btn) btn.setAttribute('aria-expanded', String(open));
    if (open) { renderSavedViews(); const first = s.querySelector('a, button'); if (first) first.focus(); }
}
function closeMoreSheet() {
    const s = document.getElementById('more-sheet');
    if (!s) return;
    s.classList.remove('open');
    s.inert = true;
    const btn = document.querySelector('.nav-more');
    if (btn) btn.setAttribute('aria-expanded', 'false');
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
    const doFetch = async () => {
        try { return await fetch(`${API}${path}`, { ...opts, headers }); }
        catch (e) { const err = new Error(e.message || 'Network error'); err.network = true; throw err; }
    };
    let resp = await doFetch();
    if (resp.status === 401 && !token) {
        token = promptApiToken();
        if (token) { headers['Authorization'] = 'Bearer ' + token; resp = await doFetch(); }
    }
    if (!resp.ok) {
        const body = await resp.json().catch(() => ({ detail: resp.statusText }));
        const detail = typeof body.detail === 'string' ? body.detail : (body.detail && body.detail.error) || resp.statusText;
        const err = new Error(detail || `HTTP ${resp.status}`);
        err.status = resp.status;
        throw err;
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

function duplicateProjectNames(list = projects) {
    const seen = new Set(), dup = new Set();
    list.forEach(p => { const k = (p.name || '').toLowerCase(); if (seen.has(k)) dup.add(k); seen.add(k); });
    return dup;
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
        const dup = duplicateProjectNames();
        projects.forEach(p => {
            sel.innerHTML += `<option value="${p.id}">${esc(p.name)}${dup.has(p.name.toLowerCase()) ? ` #${p.id}` : ''} (${esc(CTX_LABELS[p.context] || p.context)})</option>`;
        });
        sel.value = val;
    });
    // Bulk project select
    const bulkSel = document.getElementById('bulk-project');
    if (bulkSel) {
        bulkSel.innerHTML = '<option value="">Set project...</option><option value="__none__">None</option>';
        const dup = duplicateProjectNames();
        projects.forEach(p => {
            bulkSel.innerHTML += `<option value="${p.id}">${esc(p.name)}${dup.has(p.name.toLowerCase()) ? ` #${p.id}` : ''}</option>`;
        });
    }
}

// --- Search Operator Parser ---
// Returns { apiParams: {...}, clientFilters: {...}, freeText: '...' }
function parseSearchSyntax(input) {
    const apiParams = {};
    const clientFilters = {};
    const freeTokens = [];
    const ignored = [];

    if (!input) return { apiParams, clientFilters, freeText: '', ignored };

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
                else ignored.push(tok);
                continue;
            }
            if (key === 'priority') {
                if (PRIORITY_LABELS[val]) apiParams.priority = val; else ignored.push(tok);
                continue;
            }
            if (key === 'status') {
                if (STATUS_LABELS[val]) apiParams.status = val; else ignored.push(tok);
                continue;
            }
            if (key === 'context') {
                if (CTX_LABELS[val]) apiParams.context = val; else ignored.push(tok);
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
                if (found) apiParams.project_id = String(found.id); else ignored.push(tok);
                continue;
            }
        }
        freeTokens.push(tok);
    }
    const freeText = freeTokens.join(' ').trim();
    if (freeText) apiParams.search = freeText;
    return { apiParams, clientFilters, freeText, ignored };
}

function showSearchHint(id, ignored) {
    const el = document.getElementById(id);
    if (!el) return;
    el.hidden = !ignored.length;
    el.textContent = ignored.length ? `Not understood, ignored: ${ignored.join(' ')}. Press ? for the search syntax.` : '';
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
    { key: 'todo', label: 'To do' },
    { key: 'in_progress', label: 'In progress' },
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

let boardSeq = 0;
const BOARD_SEG_LABELS = { backlog: 'Backlog', todo: 'To do', in_progress: 'Doing', blocked: 'Blocked', done: 'Done' };
let boardSegIndex = 1;   // phones open on To do

async function loadBoard() {
    const ctx = document.getElementById('filter-context').value;
    const proj = document.getElementById('filter-project').value;
    const searchInput = document.getElementById('filter-search').value;

    const { apiParams, clientFilters, ignored } = parseSearchSyntax(searchInput);
    showSearchHint('board-search-hint', ignored);

    let params = new URLSearchParams();
    if (ctx) params.set('context', ctx);
    if (proj) params.set('project_id', proj);
    Object.entries(apiParams).forEach(([k, v]) => params.set(k, v));
    params.set('limit', '10000');

    const board = document.getElementById('kanban-board');
    const seq = ++boardSeq;
    board.setAttribute('aria-busy', 'true');
    let tasks;
    try {
        tasks = await api(`/tasks?${params}`);
    } catch (e) {
        if (seq !== boardSeq) return;
        board.removeAttribute('aria-busy');
        board.innerHTML = stateHtml('error', 'Could not load tasks.', 'Retry', 'loadBoard()');
        return;
    }
    if (seq !== boardSeq) return;   // a newer search already answered
    board.removeAttribute('aria-busy');
    tasks = applyClientFilters(tasks, clientFilters);

    const MAX_VISIBLE = 50;
    const collapsedCols = JSON.parse(localStorage.getItem('collapsedCols') || '[]');
    const expandedCols = JSON.parse(localStorage.getItem('expandedCols') || '[]');
    const scrollSnap = captureBoardScroll(board);
    const filtered = !!(ctx || proj || searchInput.trim());
    const onBoard = tasks.filter(t => BOARD_COLUMNS.some(c => c.key === t.status));

    if (!onBoard.length) {
        board.innerHTML = filtered
            ? stateHtml('empty', 'No matching tasks.', 'Clear filters', 'clearBoardFilters()')
            : stateHtml('empty', 'No tasks yet. Type one in quick add above, or press n.');
        renderBoardSeg([]);
        window._boardTasks = tasks;
        return;
    }

    board.innerHTML = BOARD_COLUMNS.map(col => {
        const colTasks = tasks.filter(t => t.status === col.key);
        const isCollapsed = collapsedCols.includes(col.key) && !BOARD_MQ.matches;
        const isExpanded = expandedCols.includes(col.key);
        const showAll = isExpanded || shownAllCols.has(col.key);
        const visibleTasks = showAll ? colTasks : colTasks.slice(0, MAX_VISIBLE);
        const hiddenCount = colTasks.length - visibleTasks.length;
        const expandIcon = isExpanded ? '»' : '«';
        const expandTitle = isExpanded ? 'Show only the first 50' : 'Show all (kept across reloads)';
        return `
            <div class="column ${isCollapsed ? 'collapsed' : ''}" data-col-key="${col.key}">
                <div class="column-header">
                    <button type="button" class="column-title" onclick="toggleColumn('${col.key}')" aria-expanded="${!isCollapsed}">${col.label}</button>
                    <div class="col-actions">
                        ${colTasks.length > MAX_VISIBLE ? `<button type="button" class="column-expand-toggle ${isExpanded ? 'expanded' : ''}" onclick="toggleExpandColumn('${col.key}')" title="${expandTitle}" aria-label="${expandTitle}">${expandIcon}</button>` : ''}
                        <span class="count">${colTasks.length}</span>
                    </div>
                </div>
                <div class="column-body" data-status="${col.key}">
                    ${visibleTasks.map(t => renderCard(t)).join('') || '<div class="column-empty">Nothing here</div>'}
                    ${hiddenCount > 0 ? `<button type="button" class="show-more-btn" onclick="expandColumn('${col.key}')">Show ${hiddenCount} more</button>` : ''}
                </div>
            </div>`;
    }).join('');

    restoreBoardScroll(board, scrollSnap);
    window._boardTasks = tasks;
    initBoardDragDrop();
    renderBoardSeg(tasks);
    if (BOARD_MQ.matches) scrollBoardTo(boardSegIndex, false);
}

function clearBoardFilters() {
    document.getElementById('filter-context').value = '';
    document.getElementById('filter-project').value = '';
    document.getElementById('filter-search').value = '';
    persistAndReload('board');
}

// Phones: one column at a time, a segmented control on top, swipe between columns
function renderBoardSeg(tasks) {
    const seg = document.getElementById('board-seg');
    if (!seg) return;
    if (!tasks.length) { seg.innerHTML = ''; return; }
    seg.innerHTML = BOARD_COLUMNS.map((c, i) => {
        const n = tasks.filter(t => t.status === c.key).length;
        return `<button type="button" role="tab" class="seg-btn${i === boardSegIndex ? ' active' : ''}" aria-selected="${i === boardSegIndex}" onclick="scrollBoardTo(${i})">${BOARD_SEG_LABELS[c.key]}<span class="seg-count">${n}</span></button>`;
    }).join('');
}

function setBoardSeg(i) {
    boardSegIndex = i;
    document.querySelectorAll('#board-seg .seg-btn').forEach((b, j) => {
        b.classList.toggle('active', j === i);
        b.setAttribute('aria-selected', String(j === i));
    });
}

function scrollBoardTo(i, smooth = true) {
    const board = document.getElementById('kanban-board');
    const col = board && board.children[i];
    if (!col || !col.classList.contains('column')) return;
    board.scrollTo({ left: col.offsetLeft - board.children[0].offsetLeft, behavior: smooth ? 'smooth' : 'auto' });
    setBoardSeg(i);
}

function syncBoardSegFromScroll() {
    if (!BOARD_MQ.matches) return;
    const board = document.getElementById('kanban-board');
    if (!board || !board.children.length || !board.children[0].classList.contains('column')) return;
    const w = board.children[0].getBoundingClientRect().width || board.clientWidth;
    const i = Math.max(0, Math.min(BOARD_COLUMNS.length - 1, Math.round(board.scrollLeft / (w + 10))));
    if (i !== boardSegIndex) setBoardSeg(i);
}

const CTX_LABELS = { pro: 'Pro', perso: 'Perso', family: 'Family', community: 'Community' };
function ctxBadge(ctx) {
    return `<span class="badge badge-${esc(ctx)}">${esc(CTX_LABELS[ctx] || ctx)}</span>`;
}
// Priority reads as a flag only when it matters: medium shows nothing on cards
function prioFlag(p, { showMedium = false } = {}) {
    if (!p || (p === 'medium' && !showMedium)) return '';
    return `<span class="prio prio-${esc(p)}">${esc(PRIORITY_LABELS[p] || p)}</span>`;
}
function recurHtml(task) {
    if (!task.recurrence) return '';
    const r = formatRecurrence(task.recurrence, task.recurrence_interval);
    return `<span class="meta-recur" title="Repeats ${esc(r)}"><svg class="ico" aria-hidden="true"><use href="#i-repeat"/></svg>${esc(r)}</span>`;
}
function tagsHtml(tags, max = 2) {
    if (!tags || !tags.length) return '';
    const shown = tags.slice(0, max).map(t => `<span class="tag">${esc(t)}</span>`).join('');
    const more = tags.length > max ? `<span class="tag tag-more" title="${esc(tags.slice(max).join(', '))}">+${tags.length - max}</span>` : '';
    return `<div class="card-tags">${shown}${more}</div>`;
}
function checkBtn(task) {
    const done = task.status === 'done';
    const action = done ? `reopenTask(${task.id})` : `markDoneWithUndo(${task.id})`;
    return `<button type="button" class="check${done ? ' is-done' : ''}" aria-label="${done ? 'Reopen' : 'Complete'} #${task.id}" title="${done ? 'Reopen' : 'Mark done'}" onclick="event.stopPropagation(); ${action}"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg></button>`;
}

function renderCard(task) {
    const finished = task.status === 'done' || task.status === 'cancelled';
    const desc = task.description ? `<div class="card-desc-preview">${esc(task.description)}</div>` : '';
    const age = `<span class="card-age">${daysSince(task.created_at) === 0 ? 'new today' : formatAge(task.created_at) + ' old'}</span>`;
    return `
        <div class="card${finished ? ' is-finished' : ''}" draggable="true" tabindex="0" role="group" data-task-id="${task.id}" data-status="${task.status}"
             aria-label="#${task.id} ${esc(task.title)}" onclick="openEditTaskModal(${task.id})" onkeydown="cardKeydown(event, ${task.id})">
            ${checkBtn(task)}
            <div class="card-main">
                <div class="card-title">${esc(task.title)}</div>
                ${desc}
                <div class="card-meta">
                    ${ctxBadge(task.context)}
                    ${prioFlag(task.priority)}
                    ${dueHtml(task.due_date, finished)}
                    ${recurHtml(task)}
                    ${task.project_name ? `<span class="card-project">${esc(task.project_name)}</span>` : ''}
                    ${age}
                    <span class="card-id">#${task.id}</span>
                </div>
                ${tagsHtml(task.tags)}
            </div>
            <button type="button" class="card-menu-btn" aria-label="Actions for #${task.id}" aria-haspopup="menu" onclick="event.stopPropagation(); openCardMenu(this, ${task.id})"><svg class="ico" aria-hidden="true"><use href="#i-dots"/></svg></button>
        </div>`;
}

// Keyboard on a focused card: Enter opens, x completes, arrows move between cards
function cardKeydown(e, id) {
    if (e.target !== e.currentTarget) return;   // keys on the inner buttons belong to the buttons
    const card = e.currentTarget;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEditTaskModal(id); return; }
    if ((e.key === 'x' || e.key === 'X') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        if (card.dataset.status !== 'done') markDoneWithUndo(id);
        return;
    }
    const dirs = { ArrowDown: 1, ArrowUp: -1, ArrowRight: 'right', ArrowLeft: 'left' };
    const dir = dirs[e.key];
    if (dir === undefined) return;
    e.preventDefault();
    const body = card.closest('.column-body');
    const cards = body ? [...body.querySelectorAll('.card')] : [];
    const idx = cards.indexOf(card);
    let target = null;
    if (typeof dir === 'number') target = cards[idx + dir] || null;
    else {
        let col = card.closest('.column');
        do { col = dir === 'right' ? col.nextElementSibling : col.previousElementSibling; }
        while (col && (col.classList.contains('collapsed') || !col.querySelector('.card')));
        if (col) {
            const other = [...col.querySelectorAll('.card')];
            target = other[Math.min(idx, other.length - 1)];
            if (BOARD_MQ.matches) scrollBoardTo([...col.parentNode.children].indexOf(col));
        }
    }
    if (target) { target.focus(); target.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
}

// --- Card actions menu: move without dragging (touch, keyboard), snooze, cancel ---
let cardMenuFor = null, cardMenuOpener = null;
function openCardMenu(btn, id) {
    const menu = document.getElementById('card-menu');
    if (cardMenuFor === id && !menu.hidden) { closeCardMenu(); return; }
    const task = findTaskLocal(id);
    const status = task ? task.status : null;
    const moves = BOARD_COLUMNS.filter(c => c.key !== status)
        .map(c => `<button type="button" role="menuitem" onclick="cardMenuAction('move', ${id}, '${c.key}')">Move to ${c.label}</button>`).join('');
    menu.innerHTML = `<div class="menu-label">#${id}</div>${moves}<hr>
        <button type="button" role="menuitem" onclick="cardMenuAction('snooze', ${id}, 1)">Snooze 1 day</button>
        <button type="button" role="menuitem" onclick="cardMenuAction('snooze', ${id}, 7)">Snooze 1 week</button><hr>
        <button type="button" role="menuitem" class="danger" onclick="cardMenuAction('cancel', ${id})">Cancel task</button>`;
    menu.hidden = false;
    const r = btn.getBoundingClientRect();
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    let left = Math.min(r.right - mw, window.innerWidth - mw - 8);
    let top = r.bottom + 4;
    if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${top}px`;
    cardMenuFor = id;
    cardMenuOpener = btn;
    btn.setAttribute('aria-expanded', 'true');
    const first = menu.querySelector('button');
    if (first) first.focus();
}
function closeCardMenu() {
    const menu = document.getElementById('card-menu');
    if (!menu || menu.hidden) return false;
    menu.hidden = true;
    if (cardMenuOpener) {
        cardMenuOpener.setAttribute('aria-expanded', 'false');
        if (menu.contains(document.activeElement) && document.contains(cardMenuOpener)) cardMenuOpener.focus();
    }
    cardMenuFor = null;
    cardMenuOpener = null;
    return true;
}
function cardMenuKeydown(e) {
    const items = [...e.currentTarget.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Tab') closeCardMenu();
}
async function cardMenuAction(kind, id, arg) {
    closeCardMenu();
    try {
        if (kind === 'move') await moveTask(id, arg);
        else if (kind === 'snooze') await snoozeTask(id, arg);
        else if (kind === 'cancel') await cancelTaskWithUndo(id);
    } catch (e) {
        showToast({ message: `Could not update #${id}: ${e.message}`, tone: 'error' });
    }
}

function findTaskLocal(id) {
    const pools = [window._boardTasks, listAllTasks, window._projectTasks, reviewQueue, window._focusTasks];
    for (const pool of pools) {
        const t = (pool || []).find(x => x.id === id);
        if (t) return t;
    }
    return null;
}

// One path for drag and drop and the "Move to" menu
async function moveTask(taskId, newStatus) {
    const prevTask = findTaskLocal(taskId);
    const prevStatus = prevTask ? prevTask.status : null;
    if (prevStatus === newStatus) return;
    if (newStatus === 'done') { await markDoneWithUndo(taskId, prevStatus); return; }
    await api(`/tasks/${taskId}`, { method: 'PUT', body: JSON.stringify({ status: newStatus }) });
    pushUndo(`Moved #${taskId} back`, async () => {
        if (prevStatus) {
            await api(`/tasks/${taskId}`, { method: 'PUT', body: JSON.stringify({ status: prevStatus }) });
            reloadCurrentView();
        }
    }, { message: `#${taskId} moved to ${STATUS_LABELS[newStatus]}`, after: `#${taskId} back in ${STATUS_LABELS[prevStatus] || 'its column'}` });
    reloadCurrentView();
}

async function snoozeTask(id, days) {
    const prev = findTaskLocal(id);
    const prevDue = prev ? prev.due_date : null;
    const res = await api(`/tasks/${id}/snooze`, { method: 'POST', body: JSON.stringify({ days }) });
    const f = res && res.due_date ? fmtDue(res.due_date) : null;
    pushUndo(`Snooze of #${id} undone`, async () => {
        await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ due_date: prevDue }) });
        reloadCurrentView();
    }, { message: `#${id} snoozed${f ? ' to ' + f.text : ''}`, after: `#${id} back to ${prevDue ? fmtDue(prevDue).text : 'no date'}` });
    reloadCurrentView();
}

// --- Column collapse & show more ---
function toggleColumn(key) {
    if (BOARD_MQ.matches) return;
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
            try {
                await moveTask(taskId, newStatus);
            } catch (err) {
                showToast({ message: `Could not move #${taskId}: ${err.message}`, tone: 'error' });
            }
        });
    });
}

// --- Quick Add (with natural-language parsing) ---
function bindQuickAdd() {
    const input = document.getElementById('quick-add-input');
    if (!input) return;
    input.addEventListener('keydown', e => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        submitQuickAdd();
    });
}

let quickAddBusy = false;
async function submitQuickAdd() {
    const input = document.getElementById('quick-add-input');
    const text = input.value.trim();
    if (!text || quickAddBusy) return;
    const parsed = parseQuickAdd(text);
    if (!parsed.title) { showToast({ message: 'Add a few words for the title', tone: 'warning' }); return; }
    quickAddBusy = true;
    try {
        const created = await api('/tasks', { method: 'POST', body: JSON.stringify(parsed) });
        input.value = '';
        const id = created && created.id;
        showToast({ message: id > 0 ? `Created #${id}` : 'Created (saved on this device)', tone: 'success',
            action: id > 0 ? { label: 'Open', fn: () => openEditTaskModal(id) } : null });
        loadBoard();
    } catch (err) {
        showToast({ message: 'Could not create the task: ' + err.message, tone: 'error' });
    } finally {
        quickAddBusy = false;
    }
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
        const on = th.dataset.sort === listSort.column;
        if (ind) ind.textContent = on ? (listSort.direction === 'asc' ? '▲' : '▼') : '';
        th.setAttribute('aria-sort', on ? (listSort.direction === 'asc' ? 'ascending' : 'descending') : 'none');
    });
}

let listSeq = 0;
async function loadList() {
    const ctx = document.getElementById('list-filter-context').value;
    const status = document.getElementById('list-filter-status').value;
    const priority = document.getElementById('list-filter-priority').value;
    const missing = document.getElementById('list-filter-missing').value;
    const searchInput = document.getElementById('list-search').value;

    const { apiParams, clientFilters, ignored } = parseSearchSyntax(searchInput);

    let params = new URLSearchParams();
    if (ctx) params.set('context', ctx);
    // "Active tasks" (the default) really means active: done and cancelled stay out
    if (status === 'all') { /* every status */ }
    else if (status) params.set('status', status);
    else params.set('active_only', 'true');
    if (priority) params.set('priority', priority);
    if (listOverdueFilter) params.set('overdue', 'true');
    if (listCompletedAfter) params.set('completed_after', listCompletedAfter);
    if (listDueBefore) params.set('due_before', listDueBefore);
    if (listDueAfter) params.set('due_after', listDueAfter);
    if (listActiveOnly && !status) params.set('active_only', 'true');
    Object.entries(apiParams).forEach(([k, v]) => params.set(k, v));
    params.set('limit', '10000');

    const container = document.getElementById('list-container');
    const seq = ++listSeq;
    container.setAttribute('aria-busy', 'true');
    let tasks;
    try {
        tasks = await api(`/tasks?${params}`);
    } catch (e) {
        if (seq !== listSeq) return;
        container.removeAttribute('aria-busy');
        listAllTasks = [];
        renderListState(stateHtml('error', 'Could not load tasks.', 'Retry', 'loadList()'));
        return;
    }
    if (seq !== listSeq) return;   // a newer search already answered
    container.removeAttribute('aria-busy');

    // Client-side: missing-fields filter
    if (missing === 'due') tasks = tasks.filter(t => !t.due_date);
    else if (missing === 'project') tasks = tasks.filter(t => !t.project_id);
    else if (missing === 'tags') tasks = tasks.filter(t => !t.tags || t.tags.length === 0);

    tasks = applyClientFilters(tasks, clientFilters);
    tasks = applyListSort(tasks);

    listAllTasks = tasks;
    renderList(tasks);
    renderSortIndicators();
    updateListMeta(tasks.length, ignored);
}

function hasListFilters() {
    return !!(listOverdueFilter || listCompletedAfter || listDueBefore || listDueAfter ||
        document.getElementById('list-filter-context').value ||
        document.getElementById('list-filter-status').value ||
        document.getElementById('list-filter-priority').value ||
        document.getElementById('list-filter-missing').value ||
        document.getElementById('list-search').value);
}

// Every active filter as a removable chip, so nothing hides behind a collapsed panel
function updateListMeta(count, ignored = []) {
    const meta = document.getElementById('list-count');
    if (meta) meta.textContent = plural(count, 'task');
    const chips = [];
    const sel = id => document.getElementById(id);
    const optText = id => { const s = sel(id); return s.options[s.selectedIndex] ? s.options[s.selectedIndex].text : s.value; };
    if (sel('list-filter-context').value) chips.push([`Context: ${optText('list-filter-context')}`, `clearListFilter('context')`]);
    if (sel('list-filter-status').value) chips.push([sel('list-filter-status').value === 'all' ? 'All statuses' : `Status: ${optText('list-filter-status')}`, `clearListFilter('status')`]);
    if (sel('list-filter-priority').value) chips.push([`Priority: ${optText('list-filter-priority')}`, `clearListFilter('priority')`]);
    if (sel('list-filter-missing').value) chips.push([optText('list-filter-missing'), `clearListFilter('missing')`]);
    if (sel('list-search').value.trim()) chips.push([`Search: ${sel('list-search').value.trim()}`, `clearListFilter('search')`]);
    if (listOverdueFilter) chips.push(['Overdue', `clearListFilter('overdue')`]);
    if (listDueAfter && listDueBefore) chips.push([`Due ${shortDate(listDueAfter)} to ${shortDate(listDueBefore)}`, `clearListFilter('due')`]);
    else if (listDueBefore) chips.push([`Due by ${shortDate(listDueBefore)}`, `clearListFilter('due')`]);
    else if (listDueAfter) chips.push([`Due from ${shortDate(listDueAfter)}`, `clearListFilter('due')`]);
    if (listCompletedAfter) chips.push([`Completed since ${shortDate(listCompletedAfter)}`, `clearListFilter('completed')`]);
    const box = document.getElementById('list-chips');
    if (box) {
        box.innerHTML = chips.map(([label, js]) =>
            `<span class="fchip">${esc(label)}<button type="button" aria-label="Remove filter ${esc(label)}" onclick="${js}"><svg class="ico" aria-hidden="true"><use href="#i-x"/></svg></button></span>`).join('') +
            (ignored.length ? `<span class="fchip fchip-warn" title="Press ? for the search syntax">Not understood: ${esc(ignored.join(' '))}</span>` : '');
    }
    const clear = document.getElementById('list-clear-filters');
    if (clear) clear.hidden = chips.length < 2;
    updateFilterCounts();
}

function clearListFilter(key) {
    const ids = { context: 'list-filter-context', status: 'list-filter-status', priority: 'list-filter-priority', missing: 'list-filter-missing', search: 'list-search' };
    if (ids[key]) document.getElementById(ids[key]).value = '';
    if (key === 'overdue') listOverdueFilter = false;
    if (key === 'due') { listDueBefore = null; listDueAfter = null; }
    if (key === 'completed') listCompletedAfter = null;
    if (key === 'status') listActiveOnly = false;
    persistAndReload('list');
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

function renderListState(html) {
    const phone = PHONE_MQ.matches;
    document.getElementById('list-table').hidden = phone;
    document.getElementById('task-rows').hidden = !phone;
    if (phone) {
        document.getElementById('task-rows').innerHTML = html;
        document.getElementById('task-table-body').innerHTML = '';
    } else {
        document.getElementById('task-table-body').innerHTML = `<tr class="empty-row"><td colspan="9">${html}</td></tr>`;
        document.getElementById('task-rows').innerHTML = '';
    }
}

function renderList(tasks) {
    const tbody = document.getElementById('task-table-body');
    const rows = document.getElementById('task-rows');
    const phone = PHONE_MQ.matches;
    document.getElementById('list-table').hidden = phone;
    rows.hidden = !phone;

    if (!tasks.length) {
        renderListState(hasListFilters()
            ? stateHtml('empty', 'No matching tasks.', 'Clear filters', 'clearListFilters()')
            : stateHtml('empty', 'No tasks yet. Press n to add one.'));
        return;
    }
    // Only one layout is in the DOM at a time, so no control id or label is duplicated
    if (phone) {
        tbody.innerHTML = '';
        rows.innerHTML = tasks.map(renderTaskRow).join('');
        return;
    }
    rows.innerHTML = '';
    tbody.innerHTML = tasks.map(t => {
        const finished = t.status === 'done' || t.status === 'cancelled';
        const isSelected = listSelected.has(t.id);
        const f = fmtDue(t.due_date, finished);
        const dueBtn = `<button type="button" class="due-cell ${f ? f.cls : 'is-empty'}" ${f ? `title="${f.title}"` : ''} aria-label="Due date of #${t.id}: ${f ? f.text : 'none'}" onclick="editDueInline(this, ${t.id}, '${t.due_date || ''}')">${f ? f.text : 'Add date'}</button>`;
        return `<tr class="${isSelected ? 'selected' : ''}${finished ? ' is-finished' : ''}" data-task-id="${t.id}">
            <td class="col-select"><input type="checkbox" ${isSelected ? 'checked' : ''} aria-label="Select #${t.id}" onclick="toggleRowSelect(${t.id}, this.checked); event.stopPropagation();"></td>
            <td class="col-check">${checkBtn(t)}</td>
            <td class="col-id">#${t.id}</td>
            <td class="col-title"><button type="button" class="title-link" onclick="openEditTaskModal(${t.id})">${esc(t.title)}</button>${recurHtml(t)}${tagsHtml(t.tags, 3)}</td>
            <td>${ctxBadge(t.context)}</td>
            <td class="col-inline-edit">
                <select class="inline-edit-cell" aria-label="Status of #${t.id}" onchange="inlineUpdate(${t.id}, 'status', this.value, '${t.status}')" onclick="event.stopPropagation()">
                    ${Object.entries(STATUS_LABELS).map(([k, v]) =>
                        `<option value="${k}" ${k === t.status ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
            </td>
            <td class="col-inline-edit">
                <select class="inline-edit-cell prio-select prio-${t.priority}" aria-label="Priority of #${t.id}" onchange="inlineUpdate(${t.id}, 'priority', this.value, '${t.priority}')" onclick="event.stopPropagation()">
                    ${Object.entries(PRIORITY_LABELS).map(([k, v]) =>
                        `<option value="${k}" ${k === t.priority ? 'selected' : ''}>${v}</option>`).join('')}
                </select>
            </td>
            <td class="col-due">${dueBtn}</td>
            <td class="col-project">${t.project_name ? esc(t.project_name) : ''}</td>
        </tr>`;
    }).join('');
}

// Phone layout: one row per task (check, title, one meta line), tap to open
function renderTaskRow(t) {
    const finished = t.status === 'done' || t.status === 'cancelled';
    const isSelected = listSelected.has(t.id);
    const statusTxt = t.status !== 'todo' ? `<span class="row-status status-${t.status}">${STATUS_LABELS[t.status] || t.status}</span>` : '';
    return `<div class="task-row${isSelected ? ' selected' : ''}${finished ? ' is-finished' : ''}" data-task-id="${t.id}" tabindex="0" role="group" aria-label="#${t.id} ${esc(t.title)}"
            onclick="openEditTaskModal(${t.id})" onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();openEditTaskModal(${t.id});}">
        ${checkBtn(t)}
        <div class="task-row-main">
            <div class="task-row-title">${esc(t.title)}</div>
            <div class="card-meta">${ctxBadge(t.context)}${prioFlag(t.priority)}${dueHtml(t.due_date, finished)}${statusTxt}${recurHtml(t)}${t.project_name ? `<span class="card-project">${esc(t.project_name)}</span>` : ''}<span class="card-id">#${t.id}</span></div>
        </div>
        <input type="checkbox" class="row-select" ${isSelected ? 'checked' : ''} aria-label="Select #${t.id}" onclick="event.stopPropagation(); toggleRowSelect(${t.id}, this.checked)">
    </div>`;
}

// The due date reads as text; the date picker appears only when you click it
function editDueInline(btn, id, prev) {
    const input = document.createElement('input');
    input.type = 'date';
    input.value = prev || '';
    input.className = 'inline-edit-cell';
    input.setAttribute('aria-label', `Due date of #${id}`);
    let changed = false;
    input.addEventListener('change', () => { changed = true; inlineUpdate(id, 'due_date', input.value || null, prev); });
    input.addEventListener('blur', () => { if (!changed && input.isConnected) input.replaceWith(btn); });
    input.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); input.blur(); } });
    input.addEventListener('click', e => e.stopPropagation());
    btn.replaceWith(input);
    input.focus();
    try { input.showPicker(); } catch (e) { /* not every browser has showPicker */ }
}

async function inlineUpdate(taskId, field, newValue, prevValue) {
    try {
        await api(`/tasks/${taskId}`, {
            method: 'PUT',
            body: JSON.stringify({ [field]: newValue }),
        });
        const FIELD = { status: 'Status', priority: 'Priority', due_date: 'Due date' };
        pushUndo(`${FIELD[field] || field} of #${taskId} restored`, async () => {
            await api(`/tasks/${taskId}`, {
                method: 'PUT',
                body: JSON.stringify({ [field]: prevValue || null }),
            });
            reloadCurrentView();
        }, { message: `${FIELD[field] || field} of #${taskId} updated` });
        reloadCurrentView();
    } catch (err) {
        showToast({ message: `Could not update #${taskId}: ${err.message}`, tone: 'error' });
        reloadCurrentView();
    }
}

// --- Selection / Bulk ---
function toggleRowSelect(taskId, checked) {
    if (checked) listSelected.add(taskId);
    else listSelected.delete(taskId);
    updateBulkBar();
    const row = document.querySelector(`#list-container [data-task-id="${taskId}"]`);
    if (row) row.classList.toggle('selected', checked);
}

function toggleSelectAll(checkbox) {
    if (checkbox.checked) {
        listAllTasks.forEach(t => listSelected.add(t.id));
    } else {
        listSelected.clear();
    }
    document.querySelectorAll('#list-container [data-task-id]').forEach(r => {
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
    document.querySelectorAll('#list-container [data-task-id]').forEach(r => {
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
        document.body.classList.remove('bulk-visible');
        return;
    }
    count.textContent = `${listSelected.size} selected`;
    bar.classList.add('visible');
    document.body.classList.add('bulk-visible');
}

async function bulkApplyUpdate(updateFn, label) {
    const ids = Array.from(listSelected);
    if (!ids.length) return;
    // Snapshot for undo
    const idToTask = {};
    listAllTasks.forEach(t => { if (listSelected.has(t.id)) idToTask[t.id] = t; });
    try {
        await Promise.all(ids.map(id => updateFn(id, idToTask[id])));
        // Undo reverts every task to its snapshot
        pushUndo(`${plural(ids.length, 'task')} restored`, async () => {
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
        }, { message: `${label}: ${plural(ids.length, 'task')}` });
        clearSelection();
        reloadCurrentView();
    } catch (err) {
        showToast({ message: 'Bulk change failed: ' + err.message, tone: 'error' });
        reloadCurrentView();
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
    if (currentView === 'projects' && currentProjectId) openProjectKanban(currentProjectId);
    else if (currentView === 'board') loadBoard();
    else if (currentView === 'list') loadList();
    else if (currentView === 'projects') loadProjectsList();
    else if (currentView === 'stats') loadStats();
    else if (currentView === 'calendar') loadCalendar();
    else if (currentView === 'inbox') loadInbox();
    else if (currentView === 'telegram') loadTelegramFeed();
    else if (currentView === 'review') refreshReviewItem();
}

async function cancelTaskWithUndo(id) {
    const prev = findTaskLocal(id);
    const prevStatus = prev ? prev.status : null;
    await api(`/tasks/${id}`, { method: 'DELETE' });
    pushUndo(`#${id} restored`, async () => {
        if (prevStatus) {
            await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ status: prevStatus }) });
            reloadCurrentView();
        }
    }, { message: `#${id} cancelled` });
    reloadCurrentView();
}

// "Cancel task" in the dialog: no confirm box, the toast offers Undo instead
async function cancelTaskFromModal() {
    const id = parseInt(document.getElementById('task-edit-id').value, 10);
    if (!id) return;
    const prev = await api(`/tasks/${id}`).catch(() => findTaskLocal(id));
    try {
        await api(`/tasks/${id}`, { method: 'DELETE' });
    } catch (e) {
        showToast({ message: `Could not cancel #${id}: ${e.message}`, tone: 'error' });
        return;
    }
    closeModal();
    pushUndo(`#${id} restored`, async () => {
        if (prev) {
            await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ status: prev.status }) });
            reloadCurrentView();
        }
    }, { message: `#${id} cancelled` });
    reloadCurrentView();
}
function deleteTask() { return cancelTaskFromModal(); }

function doneMessage(result, id) {
    let msg = `#${id} done`;
    if (result && result.next_task_id) msg += `, next one is #${result.next_task_id}`;
    if (result && result.advanced_parent_id) msg += `, parent #${result.advanced_parent_id} closed too`;
    else if (result && result.parent_ready_id) msg += `, all subtasks of #${result.parent_ready_id} done`;
    if (result && result.unblocked_ids && result.unblocked_ids.length) msg += `, unblocked ${result.unblocked_ids.map(i => '#' + i).join(', ')}`;
    return msg;
}

function doneToast(result) {
    const id = result && result.task ? result.task.id : '';
    showToast({ message: doneMessage(result, id), tone: 'success' });
}

async function markDone(id) {
    const result = await api(`/tasks/${id}/done`, { method: 'POST' });
    doneToast(result);
    reloadCurrentView();
}

// Completing can create things (the next recurrence, an auto-closed parent, unblocked
// tasks). The toast button only puts this task back, so it says Reopen, not Undo.
async function markDoneWithUndo(id, prevStatus = null) {
    if (!prevStatus) {
        const prev = findTaskLocal(id);
        prevStatus = prev && prev.status !== 'done' ? prev.status : 'todo';
    }
    let result;
    try {
        result = await api(`/tasks/${id}/done`, { method: 'POST' });
    } catch (e) {
        showToast({ message: `Could not complete #${id}: ${e.message}`, tone: 'error' });
        return;
    }
    pushUndo(`#${id} reopened`, async () => {
        await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ status: prevStatus }) });
        reloadCurrentView();
    }, { message: doneMessage(result, id), actionLabel: 'Reopen', tone: 'success' });
    reloadCurrentView();
}

async function reopenTask(id) {
    try {
        await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ status: 'todo' }) });
    } catch (e) {
        showToast({ message: `Could not reopen #${id}: ${e.message}`, tone: 'error' });
        return;
    }
    pushUndo(`#${id} done again`, async () => {
        await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ status: 'done' }) });
        reloadCurrentView();
    }, { message: `#${id} reopened` });
    reloadCurrentView();
}

// --- Snooze ---
async function snoozeTaskModal(days) {
    const id = document.getElementById('task-edit-id').value;
    if (!id) return;
    closeModal();
    try { await snoozeTask(parseInt(id, 10), days); }
    catch (e) { showToast({ message: 'Snooze failed: ' + e.message, tone: 'error' }); }
}

// --- Inbox View ---
async function loadInbox() {
    const list = document.getElementById('inbox-list');
    let items;
    try {
        items = await api('/inbox');
    } catch (e) {
        list.innerHTML = e.offline
            ? stateHtml('info', 'The inbox is not available offline. It loads again when you are back online.')
            : stateHtml('error', 'Could not load the inbox.', 'Retry', 'loadInbox()');
        return;
    }
    if (!items.length) {
        list.innerHTML = stateHtml('empty', 'Inbox is empty. Telegram messages the bot is unsure about wait here.');
        return;
    }
    list.innerHTML = items.map(item => {
        let p = null;
        try { p = item.parsed_json ? JSON.parse(item.parsed_json) : null; } catch { p = null; }
        const title = p && p.title ? p.title : item.raw_message;
        const field = (k, v) => `<span class="inbox-field"><span class="k">${k}</span>${v}</span>`;
        const fields = p ? [
            field('Context', p.context ? ctxBadge(p.context) : '<span class="muted">none</span>'),
            field('Priority', p.priority ? prioFlag(p.priority, { showMedium: true }) : '<span class="muted">none</span>'),
            field('Due', p.due_date ? dueHtml(p.due_date) : '<span class="muted">none</span>'),
            p.project_name ? field('Project', esc(p.project_name)) : '',
        ].join('') : '<span class="muted">Not parsed yet</span>';
        const status = { failed: 'Parsing failed', manual_review: 'Needs your review', pending: 'Waiting' }[item.processing_status] || item.processing_status;
        const conf = p && typeof p.confidence === 'number' ? `${Math.round(p.confidence * 100)}% sure` : '';
        return `<article class="inbox-item">
            <h3 class="inbox-title">${esc(title)}</h3>
            <div class="inbox-fields">${fields}</div>
            <blockquote class="inbox-raw">${esc(item.raw_message)}</blockquote>
            <div class="inbox-foot"><span>${esc(status)}</span>${conf ? `<span>${conf}</span>` : ''}<span>${activityWhen(item.created_at)}</span></div>
            <div class="inbox-actions">
                <button type="button" class="btn btn-sm" onclick="approveInbox(${item.id}, this)"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg>Approve</button>
                <button type="button" class="btn btn-sm btn-outline" onclick="dismissInbox(${item.id}, this)">Dismiss</button>
            </div>
        </article>`;
    }).join('');
}

function lockInboxItem(btn) {
    const box = btn && btn.closest('.inbox-actions');
    if (box) box.querySelectorAll('button').forEach(b => { b.disabled = true; });
}

async function approveInbox(id, btn) {
    lockInboxItem(btn);
    try {
        const r = await api(`/inbox/${id}/approve`, { method: 'POST' });
        showToast({ message: r && r.task_id ? `Task #${r.task_id} created` : 'Task created', tone: 'success',
            action: r && r.task_id ? { label: 'Open', fn: () => openEditTaskModal(r.task_id) } : null });
    } catch (e) {
        showToast({ message: 'Approve failed: ' + e.message, tone: 'error' });
    }
    loadInbox();
}

async function dismissInbox(id, btn) {
    lockInboxItem(btn);
    try {
        await api(`/inbox/${id}/dismiss`, { method: 'POST' });
        showToast('Dismissed');
    } catch (e) {
        showToast({ message: 'Dismiss failed: ' + e.message, tone: 'error' });
    }
    loadInbox();
}

async function reprocessInbox(btn) {
    if (btn) btn.disabled = true;
    try {
        const r = await api('/inbox/reprocess', { method: 'POST' });
        showToast(r && r.detail ? r.detail : 'Retried');
    } catch (e) {
        showToast({ message: 'Retry failed: ' + e.message, tone: 'error' });
    } finally {
        if (btn) btn.disabled = false;
    }
    loadInbox();
}

// --- Telegram Feed View ---
function parseServerTs(ts) {
    if (!ts) return null;
    const iso = String(ts).replace(' ', 'T');
    const d = new Date(/[Zz+]/.test(iso) || /T\d\d:\d\d:\d\d[+-]/.test(iso) ? iso : iso + 'Z');
    return isNaN(d.getTime()) ? null : d;
}
function dayLabel(ymd) {
    const n = dayDiff(ymd);
    return n === 0 ? 'Today' : n === -1 ? 'Yesterday' : fullDate(ymd);
}

async function loadTelegramFeed() {
    const list = document.getElementById('telegram-list');
    let items;
    try {
        items = await api('/telegram-log?limit=100');
    } catch (e) {
        list.innerHTML = e.offline
            ? stateHtml('info', 'The Telegram feed is not available offline.')
            : stateHtml('error', 'Could not load the feed.', 'Retry', 'loadTelegramFeed()');
        return;
    }
    if (!items.length) {
        list.innerHTML = stateHtml('empty', 'No Telegram messages logged yet.');
        return;
    }
    let lastDay = '';
    list.innerHTML = items.map(m => {
        const d = parseServerTs(m.created_at);
        const day = d ? localYmd(d) : '';
        const sep = day && day !== lastDay ? `<div class="tg-day">${dayLabel(day)}</div>` : '';
        lastDay = day || lastDay;
        const inbound = m.direction === 'in';
        const time = d ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        return `${sep}<div class="tg-msg ${inbound ? 'tg-in' : 'tg-out'}">
                <div class="tg-meta">
                    <span class="tg-who">${inbound ? 'You' : 'Bot'}</span>
                    <span class="tg-time">${time}</span>
                    ${m.handler ? `<details class="tg-tech"><summary>Details</summary><span>Handler: ${esc(m.handler)}</span></details>` : ''}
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
        ${gridLines}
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
    web: { short: 'W', label: 'You (web)' },
    telegram: { short: 'T', label: 'You (Telegram)' },
    claude: { short: 'C', label: 'Claude' },
    device: { short: 'D', label: 'Device' },
    lan: { short: 'L', label: 'LAN' },
    anon: { short: '?', label: 'Unknown' },
    system: { short: 'S', label: 'System' },
    cron: { short: 'R', label: 'Cron' },
};
function actorMeta(actor) {
    if (!actor) return { key: 'system', ...ACTOR_META.system };
    if (actor.startsWith('cf:')) return { key: 'cf', short: (actor[3] || '?').toUpperCase(), label: actor.slice(3) };
    if (ACTOR_META[actor]) return { key: actor, ...ACTOR_META[actor] };
    return { key: 'other', short: actor[0].toUpperCase(), label: actor };
}
function activityWhen(ts) {
    const d = parseServerTs(ts);
    if (!d) return '';
    const diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    if (diff < 604800) return Math.floor(diff / 86400) + 'd ago';
    return shortDate(localYmd(d));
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
        ? `<button type="button" class="activity-task" onclick="openEditTaskModal(${a.task_id})">${title}</button>`
        : `<span class="activity-task">${title}</span>`;
    return `<div class="activity-row">
        <span class="actor-chip actor-${m.key}" title="${esc(m.label)}" aria-hidden="true">${esc(m.short)}</span>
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
                <h4>Recent activity <span class="muted">· who changed what</span></h4>
                <div class="activity-list">${acts.map(activityLine).join('')}</div>
            </div>`;
    } catch (e) {
        box.innerHTML = '';
    }
}

async function loadStats() {
    loadActivityFeed();
    const grid = document.getElementById('stats-grid');
    let stats, velocity;
    try {
        [stats, velocity] = await Promise.all([api('/stats'), api('/stats/velocity')]);
    } catch (e) {
        grid.innerHTML = stateHtml('error', 'Could not load the dashboard.', 'Retry', 'loadStats()');
        return;
    }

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

    const inProgress = stats.by_status.in_progress || 0;
    const kpi = (value, label, js, cls = '') =>
        `<button type="button" class="kpi ${cls}" onclick="${js}"><span class="kpi-value">${value}</span><span class="kpi-label">${label}</span></button>`;
    grid.innerHTML =
        kpi(stats.overdue_count, 'Overdue', "navigateTo('list', { overdue: '1' })", stats.overdue_count ? 'kpi-alert' : '') +
        kpi(stats.due_this_week, 'Due this week', `navigateTo('list', { due_after: '${today}', due_before: '${weekEnd}' })`) +
        kpi(inProgress, 'In progress', "navigateTo('list', { status: 'in_progress' })") +
        kpi(stats.completed_this_week, 'Done this week', `navigateTo('list', { status: 'done', completed_after: '${weekAgoCompleted}' })`);
    document.getElementById('stats-quiet').innerHTML =
        `<button type="button" class="btn-text" onclick="navigateTo('list', {})">${active} active</button>` +
        ` · ${velDay.toFixed(1)} done a day (7-day average) · streak ${plural(velocity.current_streak || 0, 'day')}` +
        ` · cycle time ${plural(velocity.avg_cycle_days || 0, 'day')} · ${completionRate}% of all tasks done`;

    // Today's focus: overdue first, then due this week; titles wrap, completion is a check
    const focusEl = document.getElementById('stats-focus');
    if (stats.overdue_count > 0 || stats.due_this_week > 0) {
        let overdueTasks = [], dueSoon = [];
        try {
            [overdueTasks, dueSoon] = await Promise.all([
                api(`/tasks?overdue=true&limit=10`),
                api(`/tasks?due_after=${today}&due_before=${weekEnd}&active_only=true&limit=20`),
            ]);
        } catch (e) { /* the panel is optional */ }
        const seen = new Set(overdueTasks.map(t => t.id));
        const soon = dueSoon.filter(t => !seen.has(t.id) && t.status !== 'done' && t.status !== 'cancelled')
            .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || '')).slice(0, 6);
        const late = overdueTasks.slice(0, 6);
        window._focusTasks = late.concat(soon);
        const row = t => `<li class="focus-row" data-task-id="${t.id}">${checkBtn(t)}
            <div class="focus-main"><button type="button" class="title-link" onclick="openEditTaskModal(${t.id})">${esc(t.title)}</button>
            <div class="card-meta">${dueHtml(t.due_date)}${prioFlag(t.priority)}${ctxBadge(t.context)}<span class="card-id">#${t.id}</span></div></div></li>`;
        focusEl.innerHTML = `
            <div class="focus-panel">
                <div class="focus-panel-header">
                    <h3>Today's focus</h3>
                    <button type="button" class="btn-text" onclick="navigateTo('review', { status: 'all_active' })">Start review →</button>
                </div>
                ${late.length ? `<h4 class="focus-group">Overdue</h4><ul class="focus-list">${late.map(row).join('')}</ul>` : ''}
                ${soon.length ? `<h4 class="focus-group">Due this week</h4><ul class="focus-list">${soon.map(row).join('')}</ul>` : ''}
            </div>`;
    } else {
        window._focusTasks = [];
        focusEl.innerHTML = `<div class="focus-panel focus-calm">Nothing overdue and nothing due in the next 7 days.</div>`;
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

    // Weekly totals for the data table and the screen-reader summary
    const weekRows = [];
    for (let w = 0; w < weeksBack; w++) {
        const slice = days.slice(w * 7, w * 7 + 7);
        weekRows.push({ from: slice[0].date, created: slice.reduce((s, d) => s + d.created, 0), completed: slice.reduce((s, d) => s + d.completed, 0) });
    }
    const totCreated = weekRows.reduce((s, w) => s + w.created, 0), totCompleted = weekRows.reduce((s, w) => s + w.completed, 0);
    const chartSummary = `Over the last 8 weeks, ${plural(totCreated, 'task')} created and ${totCompleted} completed.`;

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
        const ds = localYmd(d);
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
            <span class="metric-label">${ctxBadge(k)}</span>
            <span class="metric-value">${plural(v, 'task')}</span>
        </div>
        <div class="progress-bar-bg">
            <div class="progress-bar-fill" style="width:${(v / ctxTotal * 100).toFixed(0)}%;background:${ctxColors[k] || 'var(--accent)'}"></div>
        </div>`
    ).join('');

    charts.innerHTML = `
        <div class="charts-row">
            <div class="chart-card chart-card--line">
                <h4>Created and completed, last 8 weeks</h4>
                <p class="sr-only">${chartSummary}</p>
                <div class="line-plot" aria-hidden="true"></div>
                <div class="velocity-legend">
                    <span class="leg-completed">Completed</span>
                    <span class="leg-created">Created</span>
                    ${trueMax > yMax ? `<span class="leg-note">A spike above ${yMax} is cut off at the top</span>` : ''}
                    <span class="leg-totals">This week ${velWeek} · this month ${velMonth}</span>
                </div>
                <details class="chart-data">
                    <summary>Show the numbers</summary>
                    <table class="data-table"><thead><tr><th>Week from</th><th>Created</th><th>Completed</th></tr></thead>
                    <tbody>${weekRows.map(w => `<tr><td>${shortDate(w.from)}</td><td>${w.created}</td><td>${w.completed}</td></tr>`).join('')}</tbody></table>
                </details>
            </div>
            <div class="chart-card">
                <h4>Completed per day, 8 weeks</h4>
                <div class="heatmap-grid">${heatDays.join('')}</div>
                <div class="heatmap-legend">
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
    const statusColors = { todo: 'var(--status-todo)', in_progress: 'var(--status-in-progress)', backlog: 'var(--status-backlog)', blocked: 'var(--status-blocked)', done: 'var(--done)', cancelled: 'var(--status-cancelled)' };

    const PRIO_ORDER = ['critical', 'high', 'medium', 'low', 'someday'];
    details.innerHTML = `
        <div class="details-grid">
            <div class="chart-card">
                <h4>By status</h4>
                ${statusOrder.filter(s => stats.by_status[s]).map(s =>
                    `<button type="button" class="metric-row metric-btn" onclick="navigateTo('list', { status: '${s}' })">
                        <span class="metric-label">${STATUS_LABELS[s]}</span>
                        <span class="metric-value">${stats.by_status[s]}</span>
                    </button>
                    <div class="progress-bar-bg">
                        <div class="progress-bar-fill" style="width:${(stats.by_status[s] / stats.total_tasks * 100).toFixed(0)}%;background:${statusColors[s] || 'var(--accent)'}"></div>
                    </div>`
                ).join('')}
            </div>
            <div class="chart-card">
                <h4>Completed by context, 30 days</h4>
                ${ctxBars || '<div class="muted">Nothing completed in the last 30 days.</div>'}
            </div>
            <div class="chart-card">
                <h4>Open tasks by priority</h4>
                ${PRIO_ORDER.filter(k => stats.by_priority[k]).map(k =>
                    `<button type="button" class="metric-row metric-btn" onclick="navigateTo('list', { priority: '${k}' })">
                        <span class="metric-label">${prioFlag(k, { showMedium: true })}</span>
                        <span class="metric-value">${stats.by_priority[k]}</span>
                    </button>`
                ).join('')}
            </div>
        </div>
    `;
}

// --- Export ---
let exportContent = '';

function setExportButtons(on) {
    ['export-copy-btn', 'export-download-btn'].forEach(id => { const b = document.getElementById(id); if (b) b.disabled = !on; });
}

async function generateExport(btn) {
    const pre = document.getElementById('export-preview');
    if (btn) btn.disabled = true;
    pre.textContent = 'Generating…';
    try {
        const data = await api('/export/summary');
        exportContent = data.summary;
        pre.textContent = exportContent;
        setExportButtons(true);
    } catch (e) {
        exportContent = '';
        pre.textContent = e.offline ? 'The summary needs a connection.' : `Could not generate the summary: ${e.message}`;
        setExportButtons(false);
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function copyExport() {
    if (!exportContent) return;
    try {
        await navigator.clipboard.writeText(exportContent);
        showToast({ message: 'Copied to the clipboard', tone: 'success' });
    } catch (e) {
        showToast({ message: 'Copy failed: ' + e.message, tone: 'error' });
    }
}

function downloadExport() {
    if (!exportContent) return;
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
        showToast({ message: 'Markdown vault downloaded', tone: 'success' });
    } catch (e) {
        showToast({ message: 'Export failed: ' + e.message, tone: 'error' });
    }
}

// --- Dialogs (native <dialog>: focus stays inside, Esc and the backdrop close it) ---
let modalReturnFocus = null;
function activeModal() { return document.querySelector('dialog.modal[open]'); }
function openDialog(id) {
    const d = document.getElementById(id);
    if (!d || d.open) return;
    const a = document.activeElement;
    const holder = a && a.closest ? a.closest('[data-task-id]') : null;
    modalReturnFocus = a && a !== document.body ? { el: a, taskId: holder ? holder.dataset.taskId : null } : null;
    d.showModal();
}
function closeDialog(id) {
    const d = document.getElementById(id);
    if (d && d.open) d.close();
}
// After a save the board re-renders, so the card that opened the dialog may be a new
// element: fall back to the card with the same task number.
function restoreFocusAfterDialog() {
    const r = modalReturnFocus;
    modalReturnFocus = null;
    if (!r || activeModal()) return;
    setTimeout(() => {
        if (r.el && r.el.isConnected) { r.el.focus(); return; }
        if (r.taskId) {
            const el = document.querySelector(`.card[data-task-id="${r.taskId}"], .task-row[data-task-id="${r.taskId}"], tr[data-task-id="${r.taskId}"] .title-link`);
            if (el) el.focus();
        }
    }, 60);
}

function syncRecurrenceUI() {
    const rec = document.getElementById('task-recurrence').value;
    const every = document.getElementById('recur-every');
    if (every) every.hidden = !rec;
    const n = parseInt(document.getElementById('task-recurrence-interval').value || '1', 10);
    const unit = RECURRENCE_UNIT_PLURAL[rec] || '';
    document.getElementById('recur-unit').textContent = n > 1 ? unit : unit.replace(/s$/, '');
}

function fillTaskForm(t) {
    document.getElementById('task-edit-id').value = t.id || '';
    document.getElementById('task-title').value = t.title || '';
    document.getElementById('task-description').value = t.description || '';
    document.getElementById('task-context').value = t.context || 'perso';
    document.getElementById('task-priority').value = t.priority || 'medium';
    document.getElementById('task-status').value = t.status || 'backlog';
    document.getElementById('task-due-date').value = t.due_date || '';
    document.getElementById('task-project').value = t.project_id || '';
    document.getElementById('task-assigned').value = t.assigned_to || '';
    document.getElementById('task-tags').value = (t.tags || []).join(', ');
    document.getElementById('task-recurrence').value = t.recurrence || '';
    document.getElementById('task-recurrence-interval').value = t.recurrence_interval || '';
    setFieldError('task-title', false);
    syncRecurrenceUI();
    autoGrow(document.getElementById('task-description'));
}

function openNewTaskModal() {
    closeCardMenu();
    fillTaskForm({});
    document.getElementById('modal-title').textContent = 'New task';
    ['task-notes-section', 'task-links-section', 'task-snooze-row'].forEach(id => {
        document.getElementById(id).style.display = 'none';
    });
    document.getElementById('task-notes-list').innerHTML = '';
    document.getElementById('task-note-input').value = '';
    document.getElementById('modal-delete-btn').hidden = true;
    openDialog('task-modal');
    document.getElementById('task-modal-body').scrollTop = 0;
    document.getElementById('task-title').focus();
}

async function openEditTaskModal(id) {
    closeCardMenu();
    let task = null;
    try {
        task = await api(`/tasks/${id}`);
    } catch (e) {
        task = findTaskLocal(id);
        if (!task) { showToast({ message: `Could not open #${id}: ${e.message}`, tone: 'error' }); return; }
    }
    fillTaskForm(task);
    document.getElementById('modal-title').textContent = `Task #${id}`;
    ['task-notes-section', 'task-links-section'].forEach(s => { document.getElementById(s).style.display = ''; });
    document.getElementById('task-snooze-row').style.display = '';
    document.getElementById('task-notes-list').innerHTML = '<p class="muted small">Loading notes…</p>';
    document.getElementById('task-links-list').innerHTML = '';
    document.getElementById('task-note-input').value = '';
    document.getElementById('task-link-target').value = '';
    document.getElementById('modal-delete-btn').hidden = task.status === 'cancelled';
    openDialog('task-modal');
    document.getElementById('task-modal-body').scrollTop = 0;
    // On a phone, focusing the title would pop the keyboard over the task
    const titleEl = document.getElementById('modal-title');
    titleEl.tabIndex = -1;
    if (PHONE_MQ.matches) titleEl.focus(); else document.getElementById('task-title').focus();
    // The dialog is usable at once; notes and links fill in as they arrive
    loadNotes(id).catch(() => { document.getElementById('task-notes-list').innerHTML = '<p class="muted small">Notes are not available right now.</p>'; });
    loadTaskLinks(id).catch(() => {});
}

function closeModal() {
    closeDialog('task-modal');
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
        list.innerHTML = '<p class="muted small">No links yet.</p>';
        return;
    }
    list.innerHTML = links.map(l => {
        const verb = l.direction === 'outgoing'
            ? (LINK_VERB[l.link_type] || l.link_type)
            : (LINK_VERB_IN[l.link_type] || l.link_type);
        const done = l.other_status === 'done' || l.other_status === 'cancelled';
        return `<div class="link-item">
            <span class="link-verb">${verb}</span>
            <button type="button" class="link-target${done ? ' link-done' : ''}" onclick="openEditTaskModal(${l.other_task_id})">#${l.other_task_id} ${esc(l.other_title || '')}</button>
            <button type="button" class="note-delete" onclick="removeLink(${l.id})" aria-label="Remove link to #${l.other_task_id}"><svg class="ico" aria-hidden="true"><use href="#i-x"/></svg></button>
        </div>`;
    }).join('');
}
async function addLink() {
    const taskId = document.getElementById('task-edit-id').value;
    const target = parseInt(document.getElementById('task-link-target').value, 10);
    const type = document.getElementById('task-link-type').value;
    if (!taskId || !target) { showToast({ message: 'Type the number of the task to link', tone: 'warning' }); return; }
    try {
        await api(`/tasks/${taskId}/links`, { method: 'POST', body: JSON.stringify({ to_task_id: target, link_type: type }) });
        document.getElementById('task-link-target').value = '';
        await loadTaskLinks(taskId);
        showToast('Linked');
    } catch (e) { showToast({ message: 'Link failed: ' + e.message, tone: 'error' }); }
}
async function removeLink(linkId) {
    const taskId = document.getElementById('task-edit-id').value;
    try {
        await api(`/tasks/${taskId}/links/${linkId}`, { method: 'DELETE' });
        await loadTaskLinks(taskId);
    } catch (e) { showToast({ message: 'Remove failed: ' + e.message, tone: 'error' }); }
}

// --- Notes ---
async function loadNotes(taskId) {
    const notes = await api(`/notes?task_id=${taskId}`);
    const list = document.getElementById('task-notes-list');
    if (!notes.length) {
        list.innerHTML = '<p class="muted small">No notes yet.</p>';
        return;
    }
    list.innerHTML = notes.map(n => noteHtml(n, 'deleteNote')).join('');
}

function noteHtml(n, deleteFn) {
    const d = parseServerTs(n.created_at);
    const date = d ? `${shortDate(localYmd(d))}, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    return `<div class="note-item">
        <div>
            <div class="note-content">${esc(n.content)}</div>
            <div class="note-meta">${date} · ${esc(n.source)}</div>
        </div>
        <button type="button" class="note-delete" onclick="${deleteFn}(${n.id})" aria-label="Delete note"><svg class="ico" aria-hidden="true"><use href="#i-x"/></svg></button>
    </div>`;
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

let savingTask = false;
async function saveTask() {
    if (savingTask) return;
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
    if (!body.recurrence) body.recurrence_interval = null;

    if (!body.title) {
        setFieldError('task-title', true);
        document.getElementById('task-title').focus();
        return;
    }

    const btn = document.getElementById('task-save-btn');
    savingTask = true;
    btn.disabled = true;
    try {
        if (id) {
            await api(`/tasks/${id}`, { method: 'PUT', body: JSON.stringify(body) });
            showToast({ message: `#${id} saved`, tone: 'success' });
        } else {
            const created = await api('/tasks', { method: 'POST', body: JSON.stringify(body) });
            showToast({ message: created && created.id > 0 ? `Created #${created.id}` : 'Created (saved on this device)', tone: 'success' });
        }
        closeModal();
        reloadCurrentView();   // in Review this refreshes the item in place, no restart
    } catch (e) {
        showToast({ message: 'Save failed: ' + e.message, tone: 'error' });
    } finally {
        savingTask = false;
        btn.disabled = false;
    }
}

// --- Projects View ---
let currentProjectId = null;

function renderProjectCard(p, dup = new Set()) {
    const total = p.total_tasks || 0;
    const done = p.done_tasks || 0;
    const active = p.task_count || 0;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    const progress = total
        ? `<div class="project-progress">
               <div class="progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}" aria-label="${done} of ${total} done">
                   <div class="progress-bar-fill${pct === 100 ? ' complete' : ''}" style="width:${pct}%"></div>
               </div>
               <span class="project-counts">${done}/${total} done · ${active} active</span>
           </div>`
        : `<div class="project-progress project-empty">No tasks yet · <button type="button" class="btn-text" onclick="event.stopPropagation(); openNewTaskInProjectId(${p.id})">Add a task</button></div>`;
    return `
    <div class="project-card" tabindex="0" role="group" aria-label="${esc(p.name)}" onclick="openProjectKanban(${p.id})"
         onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();openProjectKanban(${p.id});}">
        <div class="project-card-main">
            <div class="project-card-header">
                <span class="project-card-name">${esc(p.name)}${dup.has((p.name || '').toLowerCase()) ? ` <span class="card-id">#${p.id}</span>` : ''}</span>
                ${ctxBadge(p.context)}
            </div>
            ${p.description ? `<div class="project-card-desc">${esc(p.description)}</div>` : ''}
        </div>
        ${progress}
        <button type="button" class="btn btn-sm btn-outline project-edit" onclick="openEditProjectModal(${p.id}); event.stopPropagation();" aria-label="Edit ${esc(p.name)}">Edit</button>
    </div>`;
}

function renderProjectGroup(title, projs, dup) {
    if (!projs.length) return '';
    return `
    <div class="project-group">
        <h3 class="project-group-title">${title} <span class="project-group-count">${projs.length}</span></h3>
        ${projs.map(p => renderProjectCard(p, dup)).join('')}
    </div>`;
}

async function loadProjectsList() {
    const ctx = document.getElementById('projects-filter-context').value;
    const statusFilter = document.getElementById('projects-filter-status').value;

    let params = new URLSearchParams();
    if (ctx) params.set('context', ctx);
    if (statusFilter) params.set('status', statusFilter);

    const container = document.getElementById('projects-list');
    let projs;
    try {
        projs = await api(`/projects?${params}`);
    } catch (e) {
        container.innerHTML = stateHtml('error', 'Could not load projects.', 'Retry', 'loadProjectsList()');
        return;
    }

    if (!projs.length) {
        container.innerHTML = (ctx || statusFilter)
            ? stateHtml('empty', 'No projects match these filters.')
            : stateHtml('empty', 'No projects yet.', 'New project', 'openNewProjectModal()');
        return;
    }
    const dup = duplicateProjectNames(projs);

    const active = projs.filter(p => p.status === 'active');
    const onHold = projs.filter(p => p.status === 'on_hold');
    const sustainment = projs.filter(p => p.status === 'sustainment');
    const completed = projs.filter(p => p.status === 'completed');
    const archived = projs.filter(p => p.status === 'archived');

    container.innerHTML =
        renderProjectGroup('Active', active, dup) +
        renderProjectGroup('On hold', onHold, dup) +
        renderProjectGroup('Sustainment', sustainment, dup) +
        renderProjectGroup('Completed', completed, dup) +
        renderProjectGroup('Archived', archived, dup);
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
    window._projectTasks = tasks;
    const statuses = ['backlog', 'todo', 'in_progress', 'blocked', 'done'];
    const labels = { backlog: 'Backlog', todo: 'To do', in_progress: 'In progress', blocked: 'Blocked', done: 'Done' };

    const board = document.getElementById('project-kanban-board');
    // Keep the place only when re-rendering the same project (a change made on it).
    const scrollSnap = board.dataset.projectId === String(projectId) ? captureBoardScroll(board) : null;
    board.dataset.projectId = String(projectId);
    board.innerHTML = statuses.map(s => {
        const col = tasks.filter(t => t.status === s);
        return `
            <div class="column">
                <div class="column-header"><span class="column-title">${labels[s]}</span><span class="count">${col.length}</span></div>
                <div class="column-body" data-status="${s}">
                    ${col.map(t => renderCard(t)).join('') || '<div class="column-empty">Nothing here</div>'}
                </div>
            </div>`;
    }).join('');

    if (scrollSnap) restoreBoardScroll(board, scrollSnap);
    initBoardDragDrop();
}

function openNewTaskInProject() { openNewTaskInProjectId(currentProjectId); }

function openNewTaskInProjectId(pid) {
    openNewTaskModal();
    document.getElementById('task-project').value = pid;
    const proj = projects.find(p => p.id === pid);
    if (proj) document.getElementById('task-context').value = proj.context;
    document.getElementById('task-status').value = 'todo';
}

function resetProjectKanbanView() {
    document.getElementById('project-kanban').style.display = 'none';
    document.getElementById('projects-list').style.display = '';
    document.querySelector('#view-projects > .toolbar').style.display = '';
    currentProjectId = null;
}

function closeProjectKanban() {
    resetProjectKanbanView();
    loadProjectsList();
}

function openNewProjectModal() {
    document.getElementById('project-modal-title').textContent = 'New project';
    document.getElementById('project-edit-id').value = '';
    document.getElementById('project-name').value = '';
    document.getElementById('project-description').value = '';
    document.getElementById('project-context').value = 'perso';
    document.getElementById('project-status').value = 'active';
    document.getElementById('project-notes-section').style.display = 'none';
    document.getElementById('project-notes-list').innerHTML = '';
    document.getElementById('project-note-input').value = '';
    setFieldError('project-name', false);
    openDialog('project-modal');
    document.getElementById('project-name').focus();
}

async function openEditProjectModal(id) {
    const projs = await api('/projects');
    const proj = projs.find(p => p.id === id);
    if (!proj) return;

    document.getElementById('project-modal-title').textContent = 'Edit project';
    document.getElementById('project-edit-id').value = id;
    document.getElementById('project-name').value = proj.name;
    document.getElementById('project-description').value = proj.description || '';
    document.getElementById('project-context').value = proj.context;
    document.getElementById('project-status').value = proj.status;
    document.getElementById('project-notes-section').style.display = '';
    document.getElementById('project-note-input').value = '';
    setFieldError('project-name', false);
    autoGrow(document.getElementById('project-description'));
    document.getElementById('project-notes-list').innerHTML = '<p class="muted small">Loading notes…</p>';
    openDialog('project-modal');
    loadProjectNotes(id).catch(() => {});
}

function closeProjectModal() {
    closeDialog('project-modal');
}

async function saveProject() {
    const id = document.getElementById('project-edit-id').value;
    const body = {
        name: document.getElementById('project-name').value.trim(),
        description: document.getElementById('project-description').value.trim() || null,
        context: document.getElementById('project-context').value,
        status: document.getElementById('project-status').value,
    };

    if (!body.name) { setFieldError('project-name', true); document.getElementById('project-name').focus(); return; }

    const btn = document.getElementById('project-save-btn');
    btn.disabled = true;
    try {
        if (id) {
            await api(`/projects/${id}`, { method: 'PUT', body: JSON.stringify(body) });
        } else {
            await api('/projects', { method: 'POST', body: JSON.stringify(body) });
        }
        showToast({ message: `Project ${id ? 'saved' : 'created'}`, tone: 'success' });
        closeProjectModal();
        if (currentProjectId) openProjectKanban(currentProjectId); else loadProjectsList();
        loadProjects();
    } catch (e) {
        showToast({ message: 'Save failed: ' + e.message, tone: 'error' });
    } finally {
        btn.disabled = false;
    }
}

async function loadProjectNotes(projectId) {
    const notes = await api(`/notes?project_id=${projectId}`);
    const list = document.getElementById('project-notes-list');
    if (!notes.length) {
        list.innerHTML = '<p class="muted small">No notes yet.</p>';
        return;
    }
    list.innerHTML = notes.map(n => noteHtml(n, 'deleteProjectNote')).join('');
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

function loadReviewFilters(params = {}) {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem('reviewFilters') || '{}'); } catch { saved = {}; }
    document.getElementById('review-filter-context').value = params.context ?? saved.context ?? '';
    document.getElementById('review-filter-status').value = params.status ?? saved.status ?? 'backlog';
    document.getElementById('review-filter-age').value = params.age ?? saved.age ?? '';
    // A link such as the dashboard's "Start review" sets the filter, and it sticks
    if (params.context !== undefined || params.status !== undefined || params.age !== undefined) saveReviewFilters();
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
            `Reviewed ${plural(total, 'task')}: ${reviewStats.keep} kept, ${reviewStats.someday} moved to someday, ${reviewStats.snooze} snoozed, ${reviewStats.dismiss} dismissed, ${reviewStats.done} done.`;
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
        <h3 class="review-card-title">${esc(t.title)}</h3>
        ${t.description ? `<div class="review-card-desc">${esc(t.description)}</div>` : ''}
        <div class="review-card-meta">
            ${ctxBadge(t.context)}
            ${prioFlag(t.priority, { showMedium: true })}
            <span class="status-chip status-${t.status}">${STATUS_LABELS[t.status] || t.status}</span>
            ${projName ? `<span class="card-project">${projName}</span>` : ''}
            ${dueHtml(t.due_date)}
            ${tags}
        </div>
        <div class="review-card-stats">
            Created ${agoPhrase(t.created_at)}
            ${t.updated_at && t.updated_at !== t.created_at ? `&middot; updated ${agoPhrase(t.updated_at)}` : ''}
        </div>
    `;

    document.getElementById('review-progress-text').textContent =
        `${reviewIndex + 1} of ${reviewQueue.length} · ${reviewStats.keep + reviewStats.someday + reviewStats.snooze + reviewStats.dismiss + reviewStats.done} decided · ${reviewStats.skipped} skipped`;
    updateReviewUndoBtn();
    const pct = ((reviewIndex) / reviewQueue.length * 100).toFixed(1);
    document.getElementById('review-progress-fill').style.width = `${pct}%`;
}

let reviewBusy = false;
function setReviewBusy(b) {
    reviewBusy = b;
    document.querySelectorAll('#review-actions button, .review-secondary button').forEach(x => {
        if (x.id !== 'review-undo-btn') x.disabled = b;
    });
    updateReviewUndoBtn();
}
function updateReviewUndoBtn() {
    const u = document.getElementById('review-undo-btn');
    if (u) u.disabled = reviewBusy || !reviewLastDecision;
}

async function reviewDecide(action) {
    if (reviewBusy || reviewIndex >= reviewQueue.length) return;
    const task = reviewQueue[reviewIndex];
    if (action === 'edit') { openEditTaskModal(task.id); return; }
    if (action === 'skip') {
        reviewStats.skipped++;
        reviewIndex++;
        renderReview();
        return;
    }
    const prev = { status: task.status, priority: task.priority, due_date: task.due_date };
    setReviewBusy(true);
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
            showToast(`#${task.id} moved to someday`);
        } else if (action === 'snooze') {
            await api(`/tasks/${task.id}/snooze`, { method: 'POST', body: JSON.stringify({ days: 30 }) });
            reviewStats.snooze++;
            showToast(`#${task.id} snoozed 30 days`);
        } else if (action === 'dismiss') {
            await api(`/tasks/${task.id}`, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) });
            reviewStats.dismiss++;
            showToast(`#${task.id} dismissed`);
        } else if (action === 'done') {
            const result = await api(`/tasks/${task.id}/done`, { method: 'POST' });
            reviewStats.done++;
            showToast({ message: doneMessage(result, task.id), tone: 'success' });
        }
        // Recorded only once the decision went through, so Undo never steps back over nothing
        reviewLastDecision = { taskId: task.id, action, prev };
        reviewIndex++;
        renderReview();
    } catch (err) {
        showToast({ message: 'Action failed: ' + err.message, tone: 'error' });
    } finally {
        setReviewBusy(false);
    }
}

async function reviewUndo() {
    if (reviewBusy) return;
    if (!reviewLastDecision) {
        showToast('Nothing to undo');
        return;
    }
    const { taskId, prev, action } = reviewLastDecision;
    setReviewBusy(true);
    try {
        await api(`/tasks/${taskId}`, { method: 'PUT', body: JSON.stringify({
            status: prev.status,
            priority: prev.priority,
            due_date: prev.due_date,
        })});
        if (reviewStats[action] > 0) reviewStats[action]--;
        reviewIndex = Math.max(0, reviewIndex - 1);
        reviewLastDecision = null;
        showToast('Undone');
        const fresh = await api(`/tasks/${taskId}`);
        reviewQueue[reviewIndex] = fresh;
        renderReview();
    } catch (err) {
        showToast({ message: 'Undo failed: ' + err.message, tone: 'error' });
    } finally {
        setReviewBusy(false);
    }
}

// After an edit, refresh the item on screen instead of restarting the queue
async function refreshReviewItem(id) {
    const cur = reviewQueue[reviewIndex];
    const targetId = id || (cur && cur.id);
    if (targetId) {
        try {
            const fresh = await api(`/tasks/${targetId}`);
            const i = reviewQueue.findIndex(x => x.id === targetId);
            if (i >= 0) reviewQueue[i] = fresh;
        } catch (e) { /* keep what we have */ }
    }
    renderReview();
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
    showToast({ message: `Saved view: ${name}`, tone: 'success' });
}

function renderSavedViews() {
    const views = loadSavedViews();
    const html = views.length
        ? views.map((v, i) => `
            <div class="saved-view">
                <button type="button" class="saved-view-name" onclick="openSavedView(${i})">${esc(v.name)}</button>
                <button type="button" class="saved-view-delete" onclick="deleteSavedView(loadSavedViews()[${i}].name)" aria-label="Delete saved view ${esc(v.name)}"><svg class="ico" aria-hidden="true"><use href="#i-x"/></svg></button>
            </div>`).join('')
        : '<div class="saved-views-empty">Filter tasks, then use + to save the view.</div>';
    document.querySelectorAll('.saved-views-list').forEach(c => { c.innerHTML = html; });
}

function openSavedView(i) {
    const v = loadSavedViews()[i];
    if (!v) return;
    closeMoreSheet();
    window.location.hash = v.hash.replace(/^#/, '');
}

function deleteSavedView(name) {
    const views = loadSavedViews().filter(v => v.name !== name);
    persistSavedViews(views);
    renderSavedViews();
}

// --- Shortcuts Help ---
function showShortcutsHelp() {
    openDialog('shortcuts-modal');
}

function closeShortcutsHelp() {
    closeDialog('shortcuts-modal');
}

// --- Keyboard Shortcuts ---
function bindKeyboardShortcuts() {
    document.addEventListener('keydown', e => {
        // Don't trigger when typing in inputs (or composing an accented character)
        const inField = e.target.matches('input, textarea, select, [contenteditable], [contenteditable] *') || e.isComposing;
        const modalOpen = activeModal();

        // Esc closes whatever is open, then leaves Review (as its help line says)
        if (e.key === 'Escape') {
            if (closeCardMenu()) { e.preventDefault(); return; }
            if (modalOpen) {
                if (modalOpen.id === 'task-modal') closeModal();
                else if (modalOpen.id === 'project-modal') closeProjectModal();
                else if (modalOpen.id === 'shortcuts-modal') closeShortcutsHelp();
                e.preventDefault();
            } else if (currentView === 'review' && !inField) {
                navigateTo(previousView && previousView !== 'review' ? previousView : 'stats', loadPersistedFilters(previousView || 'stats'));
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

        // Cmd/Ctrl+Z = global undo. Handled before the single-letter keys so that
        // Cmd+Z, Cmd+S or Cmd+D can never fire a Review decision.
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
            if (!inField && undoQueue.length > 0) { performUndo(); e.preventDefault(); }
            return;
        }
        if (inField || modalOpen) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;   // leave browser and OS shortcuts alone

        // Review mode shortcuts (a held key does not repeat a decision)
        if (currentView === 'review') {
            if (e.repeat) return;
            if (['k', 'K'].includes(e.key)) { reviewDecide('keep'); e.preventDefault(); return; }
            if (['s', 'S'].includes(e.key)) { reviewDecide('someday'); e.preventDefault(); return; }
            if (['z', 'Z'].includes(e.key)) { reviewDecide('snooze'); e.preventDefault(); return; }
            if (['d', 'D'].includes(e.key)) { reviewDecide('dismiss'); e.preventDefault(); return; }
            if (['x', 'X'].includes(e.key)) { reviewDecide('done'); e.preventDefault(); return; }
            if (['e', 'E'].includes(e.key)) { reviewDecide('edit'); e.preventDefault(); return; }
            if (e.key === 'ArrowRight') { reviewDecide('skip'); e.preventDefault(); return; }
            if (['u', 'U'].includes(e.key)) { reviewUndo(); e.preventDefault(); return; }
        }

        // Global: "/" focuses the visible search, switching to List when the view has none
        if (e.key === '/') {
            e.preventDefault();
            if (currentView === 'board') { document.getElementById('filter-search').focus(); return; }
            if (currentView !== 'list') navigateTo('list', loadPersistedFilters('list'));
            setTimeout(() => document.getElementById('list-search').focus(), 0);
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
    });
}

// --- Toast & Undo ---
let toastTimer;
let toastHovered = false;
const undoQueue = [];

// showToast('text') | showToast('text', fn, 'Label') | showToast({ message, tone, action: { label, fn }, persist })
// Older callers passed a tone ('success', 'warning') as the second argument: that is
// read as a tone now, so it can never put a stray Undo button on screen.
function showToast(msg, actionFn = null, actionLabel = 'Undo') {
    const o = (msg && typeof msg === 'object') ? { ...msg } : { message: String(msg) };
    if (typeof actionFn === 'function') o.action = { label: actionLabel, fn: actionFn };
    else if (typeof actionFn === 'string') o.tone = actionFn;
    const el = document.getElementById('toast');
    const msgEl = document.getElementById('toast-msg');
    const actEl = document.getElementById('toast-action');
    const closeEl = document.getElementById('toast-close');
    if (!el || !msgEl) return;
    const tone = o.tone || 'info';
    const persist = !!o.persist || tone === 'error';
    el.className = `toast visible tone-${tone}`;
    el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    msgEl.textContent = o.message || '';
    if (o.action && actEl) {
        actEl.textContent = o.action.label;
        actEl.hidden = false;
        actEl.onclick = async () => {
            hideToast();
            try { await o.action.fn(); }
            catch (e) { showToast({ message: 'That did not work: ' + e.message, tone: 'error' }); }
        };
    } else if (actEl) {
        actEl.hidden = true;
        actEl.onclick = null;
    }
    if (closeEl) closeEl.hidden = !persist;
    clearTimeout(toastTimer);
    if (!persist) scheduleToastHide(o.action ? 9000 : 5000);
}
function scheduleToastHide(ms) {
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (toastHovered) scheduleToastHide(1500); else hideToast(); }, ms);
}
function hideToast() {
    const el = document.getElementById('toast');
    if (el) el.classList.remove('visible');
}

// label: what to say once undone. opts.message: what to say now. opts.actionLabel: button text.
function pushUndo(label, action, opts = {}) {
    const item = { label, action, ts: Date.now() };
    undoQueue.push(item);
    if (undoQueue.length > 10) undoQueue.shift();
    showToast({
        message: opts.message || label,
        tone: opts.tone,
        action: { label: opts.actionLabel || 'Undo', fn: () => runUndoItem(item) },
    });
}
async function runUndoItem(item) {
    const i = undoQueue.indexOf(item);
    if (i >= 0) undoQueue.splice(i, 1);
    await item.action();
    showToast(item.label);
}
async function performUndo() {
    if (!undoQueue.length) {
        showToast('Nothing to undo');
        return;
    }
    const item = undoQueue.pop();
    try {
        await item.action();
        showToast(item.label);
    } catch (err) {
        showToast({ message: 'Undo failed: ' + err.message, tone: 'error' });
    }
}

// --- Sync status panel (data comes from offline-store.js through window.ttSync) ---
function closeSyncPanel() {
    const panel = document.getElementById('sync-panel');
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    document.getElementById('sync-status').setAttribute('aria-expanded', 'false');
}
async function toggleSyncPanel(e) {
    if (e) e.stopPropagation();
    const panel = document.getElementById('sync-panel');
    if (!panel.hidden) { closeSyncPanel(); return; }
    const anchor = (e && e.currentTarget) || document.getElementById('sync-status');
    await renderSyncPanel();
    panel.hidden = false;
    const r = anchor.getBoundingClientRect();
    const w = panel.offsetWidth;
    panel.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    panel.style.top = `${r.bottom + 6}px`;
    document.getElementById('sync-status').setAttribute('aria-expanded', 'true');
    const first = panel.querySelector('button');
    if (first) first.focus();
}
async function renderSyncPanel() {
    const panel = document.getElementById('sync-panel');
    const st = window.ttSync ? await window.ttSync.state() : null;
    if (!st) { panel.innerHTML = '<p>Offline support is not loaded.</p>'; return; }
    const when = st.lastSync ? new Date(st.lastSync) : null;
    const whenTxt = when ? `${dayLabel(localYmd(when))}, ${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'not yet';
    const item = m => `<li><span class="sync-method">${esc(m.method)}</span> ${esc(m.summary)}${m.reason ? ` <span class="muted">(${esc(m.reason)})</span>` : ''}</li>`;
    panel.innerHTML = `
        <h4>${esc(st.label)}</h4>
        <p class="muted small">${st.online ? 'Online' : 'Offline'} · last full sync ${whenTxt}${st.lastError ? ` · last problem: ${esc(st.lastError)}` : ''}</p>
        ${st.pending.length ? `<p class="sync-sub">Waiting to sync (${st.pending.length})</p><ul class="sync-list">${st.pending.slice(0, 8).map(item).join('')}</ul>` : ''}
        ${st.rejected.length ? `<p class="sync-sub">Refused by the server (${st.rejected.length})</p><ul class="sync-list">${st.rejected.slice(0, 8).map(item).join('')}</ul>` : ''}
        <div class="sync-actions">
            <button type="button" class="btn btn-sm" onclick="closeSyncPanel(); manualSync()" ${st.online ? '' : 'disabled'}>Sync now</button>
            ${st.rejected.length ? '<button type="button" class="btn btn-sm btn-outline" onclick="window.ttSync.clearRejected().then(renderSyncPanel)">Clear refused</button>' : ''}
            <button type="button" class="btn-text" onclick="closeSyncPanel()">Close</button>
        </div>`;
}

// --- Util ---
function esc(str) {
    if (str == null) return '';
    const d = document.createElement('div');
    d.textContent = String(str);
    return d.innerHTML;
}
