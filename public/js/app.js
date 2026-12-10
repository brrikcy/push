import {
  h, api, setUnauthorizedHandler, toast, armedButton, showCredentials, field, empty, badge, tagDefs, tagPillFor, TAG_COLORS, ROLE_LABEL,
  todayKey, shortDate, longDate, relDays, fmtTime,
} from './util.js';
import { mountDashboard } from './calendar.js';

const app = document.getElementById('app');
let me = null;
let dash = null;
let routeSeq = 0;
let tagsOpenFor = null; // workspace id whose "Day tags" panel the admin has expanded

setUnauthorizedHandler(() => { if (me) { me = null; renderLogin('Your session ended. Please sign in again.'); } });

/* ---------- boot ---------- */
async function boot() {
  const share = location.pathname.match(/^\/s\/([^/]+)/);
  if (share) return renderPublic(decodeURIComponent(share[1]));
  try { me = await api('GET', '/api/me'); } catch (e) { me = null; }
  if (!me) return renderLogin();
  if (me.must_change) return renderChangePassword(true);
  route();
}
window.addEventListener('hashchange', route);
const clearHash = () => { if (location.hash) history.replaceState(null, '', location.pathname); };

/* ---------- sign in / password ---------- */
function authShell(title, ...kids) {
  app.textContent = '';
  app.append(h('div', { class: 'auth' }, h('div', { class: 'auth-card' },
    h('p', { class: 'auth-brand' }, h('strong', { text: 'Push' }), h('span', { text: 'Daily task tracker' })), h('h2', { text: title }), kids)));
}

function renderLogin(notice) {
  const err = h('p', { class: 'form-error', role: 'alert' });
  const email = h('input', { type: 'email', id: 'email', autocomplete: 'username', required: true });
  const pw = h('input', { type: 'password', id: 'password', autocomplete: 'current-password', required: true });
  const btn = h('button', { class: 'btn primary wide', type: 'submit', text: 'Sign in' });
  const form = h('form', { class: 'stack', novalidate: true }, field('Email', email), field('Password', pw), err, btn);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault(); err.textContent = '';
    if (!email.value.trim() || !pw.value) { err.textContent = 'Enter your email and password.'; return; }
    btn.disabled = true;
    try {
      me = await api('POST', '/api/login', { email: email.value, password: pw.value });
      if (me.must_change) return renderChangePassword(true);
      clearHash(); route();
    } catch (e) { err.textContent = e.message; btn.disabled = false; }
  });
  authShell('Sign in', notice ? h('p', { class: 'notice', text: notice }) : null, form,
    h('p', { class: 'hint', text: 'Accounts are created by your administrator or project manager.' }));
  email.focus();
}

function renderChangePassword(forced) {
  const err = h('p', { class: 'form-error', role: 'alert' });
  const cur = h('input', { type: 'password', id: 'cur', autocomplete: 'current-password', required: true });
  const nw = h('input', { type: 'password', id: 'new', autocomplete: 'new-password', required: true, minlength: '8' });
  const again = h('input', { type: 'password', id: 'again', autocomplete: 'new-password', required: true });
  const btn = h('button', { class: 'btn primary wide', type: 'submit', text: 'Save new password' });
  const form = h('form', { class: 'stack', novalidate: true },
    field(forced ? 'Temporary password' : 'Current password', cur), field('New password', nw, 'At least 8 characters.'), field('Repeat new password', again), err, btn,
    forced ? null : h('button', { class: 'linkbtn', type: 'button', text: 'Cancel', onclick: route }));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault(); err.textContent = '';
    if (nw.value !== again.value) { err.textContent = 'The two new passwords do not match.'; return; }
    btn.disabled = true;
    try {
      await api('POST', '/api/password', { current: cur.value, next: nw.value });
      me.must_change = false; toast('Password updated.');
      clearHash(); route();
    } catch (e) { err.textContent = e.message; btn.disabled = false; }
  });
  authShell(forced ? 'Choose your own password' : 'Change password',
    forced ? h('p', { class: 'notice', text: 'Welcome, ' + me.name + '. Replace the temporary password you were given before you continue.' }) : null, form);
  cur.focus();
}

/* ---------- shell and routing ---------- */
function navLinks() {
  if (me.role === 'admin') return [['#/workspaces', 'Workspaces']];
  if (me.role === 'stakeholder') return [['#/overview', 'Projects']];
  return [['#/projects', me.role === 'pm' ? 'My projects' : 'My projects']];
}
function shell(content) {
  const here = location.hash || '#/';
  app.textContent = '';
  app.append(
    h('header', { class: 'topbar' }, h('div', { class: 'topbar-in' },
      h('a', { class: 'brand', href: '#/' }, 'Push', h('span', { class: 'tagline', text: 'Daily task tracker' })),
      h('nav', { class: 'topnav', 'aria-label': 'Main' }, navLinks().map(([href, label]) => h('a', { href, text: label, 'aria-current': here.startsWith(href) ? 'page' : null }))),
      h('div', { class: 'me' },
        me.workspace_name ? h('span', { class: 'ws', text: me.workspace_name }) : null,
        h('span', { class: 'who-me' }, h('strong', { text: me.name }), h('small', { text: ROLE_LABEL[me.role] })),
        h('button', { class: 'linkbtn', type: 'button', text: 'Change password', onclick: () => renderChangePassword(false) }),
        h('button', { class: 'linkbtn', type: 'button', text: 'Sign out', onclick: signOut })))),
    h('main', { class: 'page', id: 'main' }, content));
}
async function signOut() {
  try { await api('POST', '/api/logout', {}); } catch (e) { /* ignore */ }
  me = null; clearHash(); renderLogin();
}
const home = () => (!me ? '#/' : me.role === 'admin' ? '#/workspaces' : me.role === 'stakeholder' ? '#/overview' : '#/projects');

async function route() {
  if (!me || me.must_change) return;
  const seq = ++routeSeq;
  if (dash) { dash.destroy(); dash = null; }
  const parts = (location.hash.replace(/^#\/?/, '') || '').split('/').filter(Boolean);
  const [a, b, c] = parts;
  if (!(a === 'workspaces' && b && Number(b) === tagsOpenFor)) tagsOpenFor = null;
  const content = h('div', { class: 'loading', text: 'Loading…' });
  shell(content);
  const mount = (node) => { if (seq !== routeSeq) return; const m = document.getElementById('main'); m.textContent = ''; m.append(node); };
  try {
    if (!a) { location.hash = home(); return; }
    if (a === 'workspaces' && me.role === 'admin') return mount(b ? await workspacePage(b, seq) : await workspacesPage());
    if (a === 'projects' && me.role !== 'stakeholder') {
      if (!b) return mount(await projectsPage());
      return mount(await projectPage(b, c || 'calendar', seq));
    }
    if (a === 'projects' && b) return mount(await projectPage(b, 'calendar', seq));
    if (a === 'overview' && me.role === 'stakeholder') return mount(await overviewPage());
    location.hash = home();
  } catch (e) {
    if (!me) return; // the session ended while loading; the sign-in screen is already showing
    mount(h('div', { class: 'panel' }, h('h2', { text: e.status === 404 ? 'Not found' : 'Something went wrong' }), h('p', { text: e.message }), h('a', { class: 'btn', href: home(), text: 'Back to start' })));
  }
}

/* ---------- shared pieces ---------- */
function pageHead(title, sub, ...right) {
  return h('div', { class: 'page-head' }, h('div', {}, h('h1', { text: title }), sub ? h('p', { class: 'sub', text: sub }) : null), h('div', { class: 'row wrap' }, right));
}

function projectCard(p) {
  const mgr = me.role === 'admin' || me.role === 'pm';
  const stats = [];
  if (mgr && p.pending_count) stats.push(badge(p.pending_count + ' to review', 'warn'));
  if (me.role === 'member' && p.my_rejected) stats.push(badge(p.my_rejected + ' need changes', 'bad'));
  if (p.overdue) stats.push(badge(p.overdue + ' overdue', 'bad'));
  if (p.archived) stats.push(badge('Archived', ''));
  const nd = p.next_deadline;
  return h('a', { class: 'pcard', href: '#/projects/' + p.id },
    h('div', { class: 'pc-top' }, h('h3', { text: p.name }), h('div', { class: 'row wrap' }, stats)),
    p.description ? h('p', { class: 'pc-desc', text: p.description }) : null,
    h('dl', { class: 'pc-meta' },
      h('div', {}, h('dt', { text: 'Manager' }), h('dd', { text: p.pm_name })),
      h('div', {}, h('dt', { text: 'Team' }), h('dd', { text: String(p.member_count) })),
      h('div', {}, h('dt', { text: 'Updates, 7 days' }), h('dd', { text: String(p.updates_7d) })),
      h('div', {}, h('dt', { text: 'Last update' }), h('dd', { text: p.last_update ? shortDate(p.last_update) : 'None yet' })),
      h('div', { class: 'wide' }, h('dt', { text: 'Next deadline' }), h('dd', { text: nd ? nd.title + ' · ' + shortDate(nd.date) : 'None' }))));
}
const projectGrid = (list, emptyText) => (list.length ? h('div', { class: 'pgrid' }, list.map(projectCard)) : empty(emptyText));

/* ---------- admin: workspaces ---------- */
async function workspacesPage() {
  const { workspaces } = await api('GET', '/api/workspaces');
  const name = h('input', { type: 'text', id: 'wsname', maxlength: '80', placeholder: 'e.g. Acme Corp', required: true });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const form = h('form', { class: 'inline-form', novalidate: true }, field('New workspace', name), h('button', { class: 'btn primary', type: 'submit', text: 'Create workspace' }), err);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault(); err.textContent = '';
    try { const w = await api('POST', '/api/workspaces', { name: name.value }); location.hash = '#/workspaces/' + w.id; }
    catch (e) { err.textContent = e.message; }
  });
  return h('div', { class: 'stack-lg' },
    pageHead('Workspaces', 'One workspace per organisation. Stakeholders see every project inside theirs.'),
    h('section', { class: 'panel' }, form),
    workspaces.length ? h('div', { class: 'pgrid' }, workspaces.map((w) => h('a', { class: 'pcard', href: '#/workspaces/' + w.id },
      h('div', { class: 'pc-top' }, h('h3', { text: w.name })),
      h('dl', { class: 'pc-meta' },
        h('div', {}, h('dt', { text: 'Projects' }), h('dd', { text: String(w.projects) })),
        h('div', {}, h('dt', { text: 'Managers' }), h('dd', { text: String(w.pms) })),
        h('div', {}, h('dt', { text: 'Stakeholders' }), h('dd', { text: String(w.stakeholders) })),
        h('div', {}, h('dt', { text: 'Team members' }), h('dd', { text: String(w.members) })))))) : empty('No workspaces yet. Create the first one above.'));
}

async function workspacePage(idParam, seq) {
  const id = Number(idParam);
  const [{ workspace }, { users }, { projects }, tagData] = await Promise.all([
    api('GET', '/api/workspaces/' + id), api('GET', '/api/workspaces/' + id + '/users'),
    api('GET', '/api/projects?workspace_id=' + id + '&today=' + todayKey()),
    api('GET', '/api/workspaces/' + id + '/tags'),
  ]);
  const reload = () => { if (seq === routeSeq) route(); };

  // people
  const name = h('input', { type: 'text', id: 'pname', maxlength: '80', required: true });
  const email = h('input', { type: 'email', id: 'pemail', maxlength: '200', required: true });
  const role = h('select', { id: 'prole' }, h('option', { value: 'pm', text: 'Project manager' }), h('option', { value: 'stakeholder', text: 'Stakeholder (view only)' }));
  const err = h('p', { class: 'form-error', role: 'alert' });
  const addForm = h('form', { class: 'inline-form', novalidate: true }, field('Name', name), field('Email', email), field('Role', role),
    h('button', { class: 'btn primary', type: 'submit', text: 'Create account' }), err);
  addForm.addEventListener('submit', async (ev) => {
    ev.preventDefault(); err.textContent = '';
    try {
      const r = await api('POST', '/api/users', { workspace_id: id, name: name.value, email: email.value, role: role.value });
      showCredentials({ name: r.user.name, email: r.user.email, password: r.temp_password, heading: ROLE_LABEL[r.user.role] + ' account created' });
      reload();
    } catch (e) { err.textContent = e.message; }
  });
  const rows = users.map((u) => h('tr', {},
    h('td', { text: u.name }), h('td', { class: 'mono', text: u.email }), h('td', { text: ROLE_LABEL[u.role] }),
    h('td', {}, u.active ? (u.must_change ? badge('Not signed in yet', 'warn') : badge('Active', 'ok')) : badge('Deactivated', 'bad')),
    h('td', { class: 'right' }, h('div', { class: 'row wrap end' },
      armedButton('Reset password', 'Click to confirm', async () => {
        try { const r = await api('POST', '/api/users/' + u.id + '/reset-password', {}); showCredentials({ name: u.name, email: u.email, password: r.temp_password, heading: 'Password reset' }); reload(); } catch (e) { toast(e.message, 'error'); }
      }),
      u.active
        ? armedButton('Deactivate', 'Click to confirm', async () => { try { await api('PATCH', '/api/users/' + u.id, { active: false }); reload(); } catch (e) { toast(e.message, 'error'); } })
        : h('button', { class: 'linkbtn', type: 'button', text: 'Reactivate', onclick: async () => { try { await api('PATCH', '/api/users/' + u.id, { active: true }); reload(); } catch (e) { toast(e.message, 'error'); } } })))));

  // new project
  const pms = users.filter((u) => u.role === 'pm' && u.active);
  const pname = h('input', { type: 'text', id: 'projname', maxlength: '100', required: true });
  const pdesc = h('input', { type: 'text', id: 'projdesc', maxlength: '500' });
  const pmSel = h('select', { id: 'projpm' }, pms.map((u) => h('option', { value: u.id, text: u.name })));
  const perr = h('p', { class: 'form-error', role: 'alert' });
  const projForm = h('form', { class: 'inline-form', novalidate: true }, field('Project name', pname), field('Description', pdesc), field('Project manager', pmSel),
    h('button', { class: 'btn primary', type: 'submit', text: 'Create project' }), perr);
  projForm.addEventListener('submit', async (ev) => {
    ev.preventDefault(); perr.textContent = '';
    try { const p = await api('POST', '/api/projects', { workspace_id: id, pm_id: Number(pmSel.value), name: pname.value, description: pdesc.value }); location.hash = '#/projects/' + p.id; }
    catch (e) { perr.textContent = e.message; }
  });

  return h('div', { class: 'stack-lg' },
    h('a', { class: 'back', href: '#/workspaces', text: '← All workspaces' }),
    pageHead(workspace.name, 'Give people access here. Project managers create their own projects and team accounts.'),
    h('section', { class: 'panel' }, h('h2', { text: 'Add a project manager or stakeholder' }), addForm),
    tagsPanel(id, tagData.tags, reload),
    h('section', { class: 'panel' }, h('h2', { text: 'People' }),
      users.length ? h('div', { class: 'tablewrap' }, h('table', { class: 'data' },
        h('thead', {}, h('tr', {}, ['Name', 'Email', 'Role', 'Status', ''].map((t) => h('th', { text: t })))), h('tbody', {}, rows))) : empty('No accounts in this workspace yet.')),
    h('section', { class: 'panel' }, h('h2', { text: 'Projects' }),
      pms.length ? projForm : empty('Create a project manager account first, then you can start a project for them here.'),
      projectGrid(projects, 'No projects yet.')));
}

/* ---------- admin: day tags for a workspace ---------- */
function tagsPanel(wsId, tags, reload) {
  const colorSelect = (value, id) => h('select', { id, 'aria-label': 'Colour' }, TAG_COLORS.map((c) => h('option', { value: c, selected: c === value, text: c[0].toUpperCase() + c.slice(1) })));
  const call = async (method, path, body) => {
    try { const r = await api(method, '/api/workspaces/' + wsId + '/tags' + path, body); toast('Saved.'); return r; }
    catch (e) { toast(e.message, 'error'); return null; }
  };
  const rows = tags.map((t, i) => {
    const label = h('input', { type: 'text', id: 'tl-' + t.slug, maxlength: '24', value: t.label, 'aria-label': 'Tag name' });
    const color = colorSelect(t.color, 'tc-' + t.slug);
    const preview = h('span', { class: 'pill tg-' + t.color, text: t.label });
    color.addEventListener('change', () => { preview.className = 'pill tg-' + color.value; });
    label.addEventListener('input', () => { preview.textContent = label.value || t.label; });
    const save = h('button', { class: 'btn', type: 'button', text: 'Save', onclick: async () => { if (await call('PATCH', '/' + t.slug, { label: label.value, color: color.value })) reload(); } });
    const move = (dir) => async () => { if (await call('PATCH', '/' + t.slug, { move: dir })) reload(); };
    return h('div', { class: 'tagrow' + (t.active ? '' : ' off') },
      h('div', {}, preview, t.active ? null : h('small', { class: 'hint', text: ' Hidden from the team' })),
      label, color,
      h('div', { class: 'row wrap end' }, save,
        h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Move ' + t.label + ' up', text: '\u2191', disabled: i === 0, onclick: move('up') }),
        h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Move ' + t.label + ' down', text: '\u2193', disabled: i === tags.length - 1, onclick: move('down') }),
        h('button', { class: 'linkbtn', type: 'button', text: t.active ? 'Hide' : 'Show again', onclick: async () => { if (await call('PATCH', '/' + t.slug, { active: !t.active })) reload(); } })));
  });
  const name = h('input', { type: 'text', id: 'newtag', maxlength: '24', placeholder: 'e.g. Training', required: true });
  const color = colorSelect('teal', 'newtagcolor');
  const err = h('p', { class: 'form-error', role: 'alert' });
  const form = h('form', { class: 'inline-form', novalidate: true }, field('New tag', name), field('Colour', color), h('button', { class: 'btn primary', type: 'submit', text: 'Add tag' }), err);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault(); err.textContent = '';
    if (!name.value.trim()) { err.textContent = 'Enter a name for the tag.'; return; }
    try { await api('POST', '/api/workspaces/' + wsId + '/tags', { label: name.value, color: color.value }); reload(); }
    catch (e) { err.textContent = e.message; }
  });
  // Collapsed by default. It stays open across the reloads that follow a save, and resets when you leave the page.
  let open = tagsOpenFor === wsId;
  const hiddenCount = tags.filter((t) => !t.active).length;
  const body = h('div', { class: 'collapse-body', id: 'tags-body' },
    h('p', { class: 'sub', text: 'Team members must pick at least one of these tags whenever they submit a day. Rename, recolour and reorder them, or hide ones you no longer want. Hiding keeps the tag on past entries.' }),
    h('div', {}, rows), form);
  const head = h('button', { class: 'collapse-head', type: 'button', 'aria-controls': 'tags-body' },
    h('span', { class: 'chev', 'aria-hidden': 'true' }), h('span', { class: 'ch-title', text: 'Day tags' }),
    h('span', { class: 'ch-meta', text: tags.length + (tags.length === 1 ? ' tag' : ' tags') + (hiddenCount ? ' · ' + hiddenCount + ' hidden' : '') }));
  const section = h('section', { class: 'panel collapsible' }, h('h2', {}, head), body);
  const apply = () => { head.setAttribute('aria-expanded', String(open)); body.hidden = !open; section.classList.toggle('open', open); };
  head.addEventListener('click', () => { open = !open; tagsOpenFor = open ? wsId : null; apply(); });
  apply();
  return section;
}

/* ---------- project lists ---------- */
async function projectsPage() {
  const { projects } = await api('GET', '/api/projects?today=' + todayKey());
  const box = h('div', { class: 'stack-lg' });
  if (me.role === 'pm') {
    const name = h('input', { type: 'text', id: 'projname', maxlength: '100', required: true, placeholder: 'e.g. Website relaunch' });
    const desc = h('input', { type: 'text', id: 'projdesc', maxlength: '500', placeholder: 'What is this project about?' });
    const err = h('p', { class: 'form-error', role: 'alert' });
    const form = h('form', { class: 'inline-form', novalidate: true }, field('Project name', name), field('Description', desc), h('button', { class: 'btn primary', type: 'submit', text: 'Create project' }), err);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault(); err.textContent = '';
      try { const p = await api('POST', '/api/projects', { name: name.value, description: desc.value }); location.hash = '#/projects/' + p.id + '/team'; }
      catch (e) { err.textContent = e.message; }
    });
    box.append(pageHead('My projects', 'Projects you manage. Open one to review updates and manage the team.'), h('section', { class: 'panel' }, form));
  } else {
    box.append(pageHead('My projects', me.role === 'member' ? 'Projects you are part of. Open one to log your day.' : 'All projects'));
  }
  box.append(projectGrid(projects, me.role === 'member' ? 'You have not been added to a project yet. Ask your project manager.' : 'No projects yet. Create the first one above.'));
  return box;
}

async function overviewPage() {
  const { projects } = await api('GET', '/api/projects?today=' + todayKey());
  const late = projects.reduce((n, p) => n + p.overdue, 0);
  return h('div', { class: 'stack-lg' },
    pageHead('Projects', projects.length + ' project' + (projects.length === 1 ? '' : 's') + ' in ' + me.workspace_name + (late ? ' · ' + late + ' overdue deadline' + (late === 1 ? '' : 's') : '')),
    projectGrid(projects, 'No projects in this workspace yet.'));
}

/* ---------- a project ---------- */
async function projectPage(idParam, tab, seq) {
  const id = Number(idParam);
  const info = await api('GET', '/api/projects/' + id);
  const p = info.project, mode = info.mode, mgr = mode === 'manager';
  const tabs = [['calendar', 'Calendar']];
  let queue = [], tagList = [];
  if (mgr) { const rv = await api('GET', '/api/projects/' + id + '/review'); queue = rv.entries; tagList = rv.tags; tabs.push(['review', 'Review', queue.length], ['team', 'Team'], ['settings', 'Settings & sharing']); }
  if (!tabs.some((t) => t[0] === tab)) tab = 'calendar';
  const body = h('div', { class: 'tabbody' });
  const reload = () => { if (seq === routeSeq) route(); };

  const head = h('div', { class: 'stack-lg' },
    h('a', { class: 'back', href: me.role === 'stakeholder' ? '#/overview' : me.role === 'admin' ? '#/workspaces/' + p.workspace_id : '#/projects', text: '← Back' }),
    pageHead(p.name, (p.description ? p.description + ' · ' : '') + 'Managed by ' + p.pm_name + (p.archived ? ' · Archived' : '')),
    tabs.length > 1 ? h('nav', { class: 'tabs', 'aria-label': 'Project sections' }, tabs.map(([key, label, n]) =>
      h('a', { href: '#/projects/' + id + (key === 'calendar' ? '' : '/' + key), 'aria-current': key === tab ? 'page' : null }, label, n ? h('span', { class: 'count-badge', text: String(n) }) : null))) : null,
    body);

  if (tab === 'calendar') {
    // mount after the page is in the DOM
    setTimeout(() => {
      if (seq !== routeSeq) return;
      const t = todayKey();
      dash = mountDashboard(body, {
        mode, me, load: (from, to) => api('GET', '/api/projects/' + id + '/calendar?from=' + from + '&to=' + to + '&today=' + todayKey() + '&tzo=' + new Date().getTimezoneOffset()),
        actions: mgr ? {
          review: (eid, action, remark) => api('POST', '/api/entries/' + eid + '/review', { action, remark }),
          addDeadline: (date, title, note) => api('POST', '/api/projects/' + id + '/deadlines', { date, title, note }),
          patchDeadline: (did, patch) => api('PATCH', '/api/deadlines/' + did, patch),
          deleteDeadline: (did) => api('DELETE', '/api/deadlines/' + did),
        } : mode === 'member' ? {
          saveEntry: (date, data) => api('PUT', '/api/projects/' + id + '/entries/' + date + '?today=' + t, data),
          deleteEntry: (date) => api('DELETE', '/api/projects/' + id + '/entries/' + date),
          setTimeOff: ({ kind, from, to, note }) => api('PUT', '/api/time-off?today=' + t, { kind, from, to: to || undefined, note }),
          clearTimeOff: (from, to) => api('DELETE', '/api/time-off/' + from + '?today=' + t + (to ? '&to=' + to : '')),
        } : {},
      });
    }, 0);
  } else if (tab === 'review') body.append(reviewTab(id, queue, tagList, reload));
  else if (tab === 'team') body.append(teamTab(id, info, reload));
  else body.append(settingsTab(id, info, reload));
  return head;
}

function reviewTab(id, queue, tagList, reload) {
  const pill = tagPillFor(tagDefs(tagList));
  if (!queue.length) return h('section', { class: 'panel' }, h('h2', { text: 'Waiting for review' }), empty('Nothing is waiting for review. New submissions will appear here.'));
  return h('div', { class: 'stack' }, h('p', { class: 'sub', text: 'Approved updates appear on the calendar for the whole team, stakeholders and the public link. Remarks stay internal.' }),
    queue.map((e) => {
      const rem = h('textarea', { id: 'rv-' + e.id, rows: '2', maxlength: '1000', placeholder: 'Remark (required when asking for changes)', 'aria-label': 'Remark for ' + e.member_name });
      const go = (action) => async () => {
        if (action === 'reject' && !rem.value.trim()) { rem.focus(); toast('Add a remark so ' + e.member_name + ' knows what to change.', 'error'); return; }
        try { await api('POST', '/api/entries/' + e.id + '/review', { action, remark: rem.value.trim() }); toast(action === 'approve' ? 'Approved.' : 'Sent back.'); reload(); }
        catch (er) { toast(er.message, 'error'); }
      };
      return h('section', { class: 'card review-card' },
        h('div', { class: 'who-line' }, h('span', { class: 'nm', text: e.member_name }), h('span', { class: 'meta', text: longDate(e.date) + ' · submitted ' + fmtTime(e.submitted_at) })),
        e.tags.length ? h('div', { class: 'rowtags' }, e.tags.map((t) => pill(t))) : null,
        e.summary ? h('p', { class: 'read-sum', text: e.summary }) : null,
        e.description ? h('p', { class: 'read-desc', text: e.description }) : null,
        e.reviews && e.reviews.length ? h('ul', { class: 'thread' }, e.reviews.map((r) => h('li', { class: 'r-' + r.action }, h('span', { class: 'who2', text: r.reviewer + ' · ' + fmtTime(r.created_at) }), r.remark ? h('span', { class: 'rem', text: r.remark }) : null))) : null,
        h('div', { class: 'review' }, rem, h('div', { class: 'acts' },
          h('button', { class: 'btn primary', type: 'button', text: 'Approve', onclick: go('approve') }),
          h('button', { class: 'btn', type: 'button', text: 'Request changes', onclick: go('reject') }))));
    }));
}

function teamTab(id, info, reload) {
  const name = h('input', { type: 'text', id: 'mname', maxlength: '80', required: true });
  const email = h('input', { type: 'email', id: 'memail', maxlength: '200', required: true });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const form = h('form', { class: 'inline-form', novalidate: true }, field('Name', name), field('Email', email), h('button', { class: 'btn primary', type: 'submit', text: 'Create account and add' }), err);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault(); err.textContent = '';
    try {
      const r = await api('POST', '/api/projects/' + id + '/new-member', { name: name.value, email: email.value });
      showCredentials({ name: name.value.trim(), email: email.value.trim().toLowerCase(), password: r.temp_password, heading: 'Team member account created' });
      reload();
    } catch (e) { err.textContent = e.message; }
  });

  const sel = h('select', { id: 'existing' }, h('option', { value: '', text: info.available.length ? 'Choose a person…' : 'No one else in this workspace' }), info.available.map((u) => h('option', { value: u.id, text: u.name + ' (' + u.email + ')' })));
  const addBtn = h('button', { class: 'btn', type: 'button', text: 'Add to project', onclick: async () => {
    if (!sel.value) { sel.focus(); return; }
    try { await api('POST', '/api/projects/' + id + '/members', { user_id: Number(sel.value) }); reload(); } catch (e) { toast(e.message, 'error'); }
  } });

  const rows = info.members.map((u) => h('tr', {},
    h('td', { text: u.name }), h('td', { class: 'mono', text: u.email }),
    h('td', {}, u.active ? (u.must_change ? badge('Not signed in yet', 'warn') : badge('Active', 'ok')) : badge('Deactivated', 'bad')),
    h('td', { class: 'right' }, h('div', { class: 'row wrap end' },
      armedButton('Reset password', 'Click to confirm', async () => {
        try { const r = await api('POST', '/api/users/' + u.id + '/reset-password', {}); showCredentials({ name: u.name, email: u.email, password: r.temp_password, heading: 'Password reset' }); reload(); } catch (e) { toast(e.message, 'error'); }
      }),
      armedButton('Remove from project', 'Click to confirm', async () => { try { await api('DELETE', '/api/projects/' + id + '/members/' + u.id); reload(); } catch (e) { toast(e.message, 'error'); } }),
      u.active ? armedButton('Deactivate account', 'Click to confirm', async () => { try { await api('PATCH', '/api/users/' + u.id, { active: false }); reload(); } catch (e) { toast(e.message, 'error'); } })
        : h('button', { class: 'linkbtn', type: 'button', text: 'Reactivate', onclick: async () => { try { await api('PATCH', '/api/users/' + u.id, { active: true }); reload(); } catch (e) { toast(e.message, 'error'); } } })))));

  return h('div', { class: 'stack-lg' },
    h('section', { class: 'panel' }, h('h2', { text: 'Create a team member account' }),
      h('p', { class: 'sub', text: 'They get a temporary password to sign in with, then choose their own.' }), form),
    info.available.length ? h('section', { class: 'panel' }, h('h2', { text: 'Add someone who already has an account' }), h('div', { class: 'row wrap' }, field('Team member', sel), addBtn)) : null,
    h('section', { class: 'panel' }, h('h2', { text: 'Team (' + info.members.length + ')' }),
      info.members.length ? h('div', { class: 'tablewrap' }, h('table', { class: 'data' }, h('thead', {}, h('tr', {}, ['Name', 'Email', 'Status', ''].map((t) => h('th', { text: t })))), h('tbody', {}, rows))) : empty('No one on this project yet. Create the first account above.')));
}

function settingsTab(id, info, reload) {
  const p = info.project;
  const name = h('input', { type: 'text', id: 'sname', maxlength: '100', value: p.name, required: true });
  const desc = h('input', { type: 'text', id: 'sdesc', maxlength: '500', value: p.description });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const form = h('form', { class: 'inline-form', novalidate: true }, field('Project name', name), field('Description', desc), h('button', { class: 'btn primary', type: 'submit', text: 'Save' }), err);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault(); err.textContent = '';
    try { await api('PATCH', '/api/projects/' + id, { name: name.value, description: desc.value }); toast('Saved.'); reload(); } catch (e) { err.textContent = e.message; }
  });

  const share = async (action) => { try { await api('POST', '/api/projects/' + id + '/share', { action }); reload(); } catch (e) { toast(e.message, 'error'); } };
  let shareBox;
  if (p.archived) shareBox = empty('Archived projects cannot have a public link.');
  else if (info.share_token) {
    const url = location.origin + '/s/' + info.share_token;
    const input = h('input', { type: 'text', class: 'mono-field', readonly: true, value: url, id: 'shareurl', 'aria-label': 'Public dashboard link' });
    const copy = h('button', { class: 'btn', type: 'button', text: 'Copy link', onclick: async () => {
      try { await navigator.clipboard.writeText(url); copy.textContent = 'Copied'; } catch (e) { input.select(); copy.textContent = 'Press Ctrl+C'; }
    } });
    shareBox = h('div', { class: 'stack' },
      h('div', { class: 'row wrap grow' }, input, copy, h('a', { class: 'btn', href: '/s/' + info.share_token, target: '_blank', rel: 'noopener noreferrer', text: 'Open' })),
      h('div', { class: 'row wrap' },
        armedButton('Generate a new link', 'Old link will stop working. Click to confirm', () => share('rotate')),
        armedButton('Turn off public link', 'Click to confirm', () => share('disable'))));
  } else {
    shareBox = h('button', { class: 'btn primary', type: 'button', text: 'Create public link', onclick: () => share('enable') });
  }

  return h('div', { class: 'stack-lg' },
    h('section', { class: 'panel' }, h('h2', { text: 'Project details' }), form),
    h('section', { class: 'panel' }, h('h2', { text: 'Public dashboard link' }),
      h('p', { class: 'sub', text: 'Anyone with this link can view the calendar without signing in. It shows approved one-line summaries, tags and deadlines. Details, remarks and email addresses are never shown. The link keeps working until you turn it off or generate a new one.' }),
      shareBox),
    h('section', { class: 'panel' }, h('h2', { text: p.archived ? 'Archived project' : 'Archive project' }),
      h('p', { class: 'sub', text: p.archived ? 'This project is read-only.' : 'Archiving stops new updates and switches off the public link.' }),
      p.archived ? h('button', { class: 'btn', type: 'button', text: 'Restore project', onclick: async () => { try { await api('PATCH', '/api/projects/' + id, { archived: false }); reload(); } catch (e) { toast(e.message, 'error'); } } })
        : armedButton('Archive project', 'Click to confirm', async () => { try { await api('PATCH', '/api/projects/' + id, { archived: true }); reload(); } catch (e) { toast(e.message, 'error'); } }, 'btn')));
}

/* ---------- public dashboard (no account) ---------- */
function renderPublic(token) {
  app.textContent = '';
  const title = h('h1', { text: 'Project dashboard' });
  const root = h('div', {});
  app.append(
    h('header', { class: 'topbar' }, h('div', { class: 'topbar-in' }, h('span', { class: 'brand' }, 'Push', h('span', { class: 'tagline', text: 'Daily task tracker' })), h('span', { class: 'ro', text: 'Read-only view' }))),
    h('main', { class: 'page' }, h('div', { class: 'stack-lg' }, h('div', { class: 'page-head' }, h('div', {}, title, h('p', { class: 'sub', id: 'pubsub', text: 'Approved updates and deadlines' }))), root)));
  mountDashboard(root, {
    mode: 'public', me: { id: 0 },
    load: (from, to) => api('GET', '/api/share/' + encodeURIComponent(token) + '/calendar?from=' + from + '&to=' + to),
    onLoaded: (d) => { title.textContent = d.project.name; document.title = d.project.name + ' · Push'; document.getElementById('pubsub').textContent = (d.project.description ? d.project.description + ' · ' : '') + 'Managed by ' + d.project.pm_name; },
  });
}

boot();
