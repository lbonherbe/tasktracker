const API = '/api';
let currentView = 'board';
let projects = [];

// --- Theme ---
function applyTheme(dark) {
    document.documentElement.classList.toggle('dark', dark);
    document.getElementById('theme-icon').innerHTML = dark ? '&#9788;' : '&#9790;';
    document.getElementById('theme-label').textContent = dark ? 'Light mode' : 'Dark mode';
}

function toggleTheme() {
    const isDark = document.documentElement.classList.contains('dark');
    localStorage.setItem('theme', isDark ? 'light' : 'dark');
    applyTheme(!isDark);
}

// Apply saved theme immediately
if (localStorage.getItem('theme') === 'dark') {
    document.documentElement.classList.add('dark');
}

// --- Init ---
document.addEventListener('DOMContentLoaded', () => {
    applyTheme(localStorage.getItem('theme') === 'dark');
    loadProjects();
    switchView('board');

    // Sidebar navigation
    document.querySelectorAll('.sidebar nav a').forEach(a => {
        a.addEventListener('click', e => {
            e.preventDefault();
            switchView(a.dataset.view);
        });
    });

    // Filter listeners
    document.getElementById('filter-context').addEventListener('change', loadBoard);
    document.getElementById('filter-project').addEventListener('change', loadBoard);
    document.getElementById('filter-search').addEventListener('input', debounce(loadBoard, 300));
    document.getElementById('list-filter-context').addEventListener('change', loadList);
    document.getElementById('list-filter-status').addEventListener('change', loadList);
    document.getElementById('list-search').addEventListener('input', debounce(loadList, 300));

    // Project filter listeners
    document.getElementById('projects-filter-context').addEventListener('change', loadProjectsList);
    document.getElementById('projects-filter-status').addEventListener('change', loadProjectsList);

    // Close modal on overlay click
    document.getElementById('task-modal').addEventListener('click', e => {
        if (e.target === e.currentTarget) closeModal();
    });
    document.getElementById('project-modal').addEventListener('click', e => {
        if (e.target === e.currentTarget) closeProjectModal();
    });
});

function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function switchView(view) {
    currentView = view;
    document.querySelectorAll('.main > section').forEach(s => s.style.display = 'none');
    document.getElementById(`view-${view}`).style.display = '';
    document.querySelectorAll('.sidebar nav a').forEach(a => {
        a.classList.toggle('active', a.dataset.view === view);
    });

    if (view === 'board') loadBoard();
    else if (view === 'list') loadList();
    else if (view === 'projects') loadProjectsList();
    else if (view === 'inbox') loadInbox();
    else if (view === 'stats') loadStats();
}

// --- API helpers ---
async function api(path, opts = {}) {
    const resp = await fetch(`${API}${path}`, {
        headers: { 'Content-Type': 'application/json', ...opts.headers },
        ...opts,
    });
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({ detail: resp.statusText }));
        throw new Error(err.detail || resp.statusText);
    }
    return resp.json();
}

// --- Projects ---
async function loadProjects() {
    projects = await api('/projects');
    const selects = ['filter-project', 'task-project'];
    selects.forEach(id => {
        const sel = document.getElementById(id);
        const val = sel.value;
        sel.innerHTML = '<option value="">None</option>';
        projects.forEach(p => {
            sel.innerHTML += `<option value="${p.id}">${p.name} (${p.context})</option>`;
        });
        sel.value = val;
    });
}

// --- Board View ---
const BOARD_COLUMNS = [
    { key: 'backlog', label: 'Backlog' },
    { key: 'todo', label: 'To Do' },
    { key: 'in_progress', label: 'In Progress' },
    { key: 'blocked', label: 'Blocked' },
    { key: 'done', label: 'Done' },
];

async function loadBoard() {
    const ctx = document.getElementById('filter-context').value;
    const proj = document.getElementById('filter-project').value;
    const search = document.getElementById('filter-search').value;

    let params = new URLSearchParams();
    if (ctx) params.set('context', ctx);
    if (proj) params.set('project_id', proj);
    if (search) params.set('search', search);
    params.set('limit', '500');

    const tasks = await api(`/tasks?${params}`);
    const board = document.getElementById('kanban-board');

    board.innerHTML = BOARD_COLUMNS.map(col => {
        const colTasks = tasks.filter(t => t.status === col.key);
        return `
            <div class="column">
                <div class="column-header">
                    ${col.label}
                    <span class="count">${colTasks.length}</span>
                </div>
                <div class="column-body" data-status="${col.key}">
                    ${colTasks.map(t => renderCard(t)).join('')}
                </div>
            </div>`;
    }).join('');

    // Attach drag-and-drop handlers
    initBoardDragDrop();
}

function renderCard(task) {
    const today = new Date().toISOString().split('T')[0];
    const isOverdue = task.due_date && task.due_date < today && task.status !== 'done';
    const tags = task.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('');
    const doneBtn = task.status !== 'done'
        ? `<button class="btn-done-small" onclick="markDone(${task.id}); event.stopPropagation();">Done</button>`
        : '';
    const delBtn = `<button class="btn-delete-small" onclick="deleteTask(${task.id}); event.stopPropagation();" title="Delete">&times;</button>`;

    return `
        <div class="card" draggable="true" data-task-id="${task.id}" onclick="openEditTaskModal(${task.id})">
            <div class="card-actions">
                ${doneBtn}
                ${delBtn}
            </div>
            <div class="card-title">${esc(task.title)}</div>
            <div class="card-meta">
                <span class="badge badge-${task.context}">${task.context}</span>
                <span class="badge badge-${task.priority}">${task.priority}</span>
                ${task.recurrence ? `<span class="badge-recurrence">\u{1F501} ${esc(task.recurrence)}</span>` : ''}
                ${task.due_date ? `<span class="due ${isOverdue ? 'overdue' : ''}">${task.due_date}</span>` : ''}
                ${task.project_name ? `<span class="card-project">${esc(task.project_name)}</span>` : ''}
                ${tags}
            </div>
        </div>`;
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

            try {
                if (newStatus === 'done') {
                    await markDone(parseInt(draggedTaskId));
                } else {
                    await api(`/tasks/${draggedTaskId}`, {
                        method: 'PUT',
                        body: JSON.stringify({ status: newStatus }),
                    });
                    showToast(`Moved to ${newStatus.replace('_', ' ')}`);
                    reloadCurrentView();
                }
            } catch (err) {
                showToast('Failed to move task');
            }
        });
    });
}

// --- Quick Add ---
document.addEventListener('DOMContentLoaded', () => {
    const input = document.getElementById('quick-add-input');
    if (input) {
        input.addEventListener('keydown', async e => {
            if (e.key !== 'Enter') return;
            const title = input.value.trim();
            if (!title) return;

            const context = document.getElementById('quick-add-context').value;
            const status = document.getElementById('quick-add-status').value;

            try {
                await api('/tasks', {
                    method: 'POST',
                    body: JSON.stringify({ title, context, status, priority: 'medium', tags: [] }),
                });
                input.value = '';
                showToast('Task created');
                loadBoard();
            } catch (err) {
                showToast('Failed to create task');
            }
        });
    }
});

// --- List View ---
async function loadList() {
    const ctx = document.getElementById('list-filter-context').value;
    const status = document.getElementById('list-filter-status').value;
    const search = document.getElementById('list-search').value;

    let params = new URLSearchParams();
    if (ctx) params.set('context', ctx);
    if (status) {
        params.set('status', status);
    }
    if (search) params.set('search', search);
    params.set('limit', '200');

    const tasks = await api(`/tasks?${params}`);
    const tbody = document.getElementById('task-table-body');
    const today = new Date().toISOString().split('T')[0];

    tbody.innerHTML = tasks.map(t => {
        const isOverdue = t.due_date && t.due_date < today && t.status !== 'done';
        const recBadge = t.recurrence ? `<span class="badge-recurrence">\u{1F501} ${esc(t.recurrence)}</span>` : '';
        return `<tr>
            <td>#${t.id}</td>
            <td><a href="#" onclick="openEditTaskModal(${t.id}); return false;">${esc(t.title)}</a> ${recBadge}</td>
            <td><span class="badge badge-${t.context}">${t.context}</span></td>
            <td>${t.status}</td>
            <td><span class="badge badge-${t.priority}">${t.priority}</span></td>
            <td class="${isOverdue ? 'due overdue' : ''}">${t.due_date || '-'}</td>
            <td>${t.project_name ? esc(t.project_name) : '-'}</td>
            <td>
                ${t.status !== 'done' ? `<button class="btn btn-sm btn-success" onclick="markDone(${t.id}); event.stopPropagation();">Done</button>` : ''}
            </td>
        </tr>`;
    }).join('');
}

function reloadCurrentView() {
    if (currentProjectId) openProjectKanban(currentProjectId);
    else if (currentView === 'board') loadBoard();
    else if (currentView === 'list') loadList();
    else if (currentView === 'projects') loadProjectsList();
}

async function deleteTask(id) {
    if (!confirm('Delete this task?')) return;
    await api(`/tasks/${id}`, { method: 'DELETE' });
    showToast('Task deleted');
    closeModal();
    reloadCurrentView();
}

async function markDone(id) {
    const result = await api(`/tasks/${id}/done`, { method: 'POST' });
    showToast(result.next_task_id
        ? `Task done! Next recurrence: #${result.next_task_id}`
        : 'Task marked as done!');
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

// --- Stats View ---
async function loadStats() {
    const stats = await api('/stats');
    const grid = document.getElementById('stats-grid');

    grid.innerHTML = `
        <div class="stat-card">
            <div class="value">${stats.total_tasks}</div>
            <div class="label">Total Tasks</div>
        </div>
        <div class="stat-card danger">
            <div class="value">${stats.overdue_count}</div>
            <div class="label">Overdue</div>
        </div>
        <div class="stat-card warning">
            <div class="value">${stats.due_this_week}</div>
            <div class="label">Due This Week</div>
        </div>
        <div class="stat-card">
            <div class="value">${stats.completed_this_week}</div>
            <div class="label">Completed This Week</div>
        </div>
        <div class="stat-card">
            <div class="value">${stats.inbox_pending}</div>
            <div class="label">Inbox Pending</div>
        </div>
    `;

    const details = document.getElementById('stats-details');
    details.innerHTML = `
        <div style="display:grid; grid-template-columns: 1fr 1fr 1fr; gap: 16px; margin-top: 16px;">
            <div class="stat-card">
                <h4 style="margin-bottom:8px; color:var(--text-muted);">By Status</h4>
                ${Object.entries(stats.by_status).map(([k,v]) => `<div>${k}: ${v}</div>`).join('')}
            </div>
            <div class="stat-card">
                <h4 style="margin-bottom:8px; color:var(--text-muted);">By Context</h4>
                ${Object.entries(stats.by_context).map(([k,v]) =>
                    `<div><span class="badge badge-${k}">${k}</span> ${v}</div>`
                ).join('')}
            </div>
            <div class="stat-card">
                <h4 style="margin-bottom:8px; color:var(--text-muted);">By Priority</h4>
                ${Object.entries(stats.by_priority).map(([k,v]) =>
                    `<div><span class="badge badge-${k}">${k}</span> ${v}</div>`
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
    a.download = `tasktracker-review-${new Date().toISOString().split('T')[0]}.md`;
    a.click();
    URL.revokeObjectURL(url);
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
    document.getElementById('task-notes-section').style.display = 'none';
    document.getElementById('task-notes-list').innerHTML = '';
    document.getElementById('task-note-input').value = '';
    document.getElementById('modal-delete-btn').style.display = 'none';
    document.getElementById('task-modal').classList.add('active');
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
    document.getElementById('task-tags').value = task.tags.join(', ');
    document.getElementById('task-recurrence').value = task.recurrence || '';
    document.getElementById('task-notes-section').style.display = '';
    document.getElementById('task-note-input').value = '';
    document.getElementById('modal-delete-btn').style.display = 'inline-block';
    await loadNotes(id);
    document.getElementById('task-modal').classList.add('active');
}

function closeModal() {
    document.getElementById('task-modal').classList.remove('active');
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
    if (currentView === 'projects' && currentProjectId) openProjectKanban(currentProjectId);
    else if (currentView === 'board') loadBoard();
    else if (currentView === 'list') loadList();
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

    // Group by status in display order
    const active = projs.filter(p => p.status === 'active');
    const onHold = projs.filter(p => p.status === 'on_hold');
    const completed = projs.filter(p => p.status === 'completed');
    const cancelled = projs.filter(p => p.status === 'cancelled');

    container.innerHTML =
        renderProjectGroup('Active', active) +
        renderProjectGroup('On Hold', onHold) +
        renderProjectGroup('Completed', completed) +
        renderProjectGroup('Cancelled', cancelled);
}

// --- Project Kanban (drill-down) ---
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
    board.innerHTML = statuses.map(s => {
        const col = tasks.filter(t => t.status === s);
        return `
            <div class="column">
                <div class="column-header">${labels[s]} <span class="column-count">${col.length}</span></div>
                <div class="column-body" data-status="${s}">
                    ${col.map(t => renderCard(t)).join('')}
                </div>
            </div>`;
    }).join('');

    initBoardDragDrop();
}

function openNewTaskInProject() {
    openNewTaskModal();
    document.getElementById('task-project').value = currentProjectId;
    // Also set context from project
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
    loadProjects(); // refresh project dropdowns
}

// --- Project Notes ---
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

// --- Toast Notification ---
let toastTimer;
function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('visible'), 2500);
}

// --- Util ---
function esc(str) {
    if (!str) return '';
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
}
