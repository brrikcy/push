// Small helpers shared by the pages. Nothing here uses innerHTML: every value from the server is set as text.
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const ROLE_LABEL = { admin: 'Administrator', pm: 'Project manager', stakeholder: 'Stakeholder', member: 'Team member' };

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const k in props || {}) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

/** Like el.append, but skips null/false and flattens arrays (native append would print them as text). */
export function add(el, ...kids) {
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

const NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  flag: 'M1.5 0.5v9M1.5 1h6.5l-1.6 2.2L8 5.4H1.5',
  tick: 'M2 6.5l2.6 2.6L10 3.4',
};
export function icon(name, size = 10) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', name === 'tick' ? '0 0 12 12' : '0 0 10 10');
  s.setAttribute('width', size); s.setAttribute('height', size); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICONS[name]);
  p.setAttribute('fill', name === 'flag' ? 'currentColor' : 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', name === 'flag' ? '1' : '1.8');
  s.append(p);
  return s;
}

/* ----- dates (all calendar days are plain YYYY-MM-DD strings in the viewer's own time zone) ----- */
export const pad = (n) => String(n).padStart(2, '0');
export const keyOf = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
export const parseKey = (k) => { const p = k.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
export const todayKey = () => keyOf(new Date());
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export function relDays(k) {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((parseKey(k) - t) / 864e5);
}
export function longDate(k) {
  const d = parseKey(k);
  return DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
}
export function shortDate(k) { const d = parseKey(k); return d.getDate() + ' ' + MONTHS[d.getMonth()].slice(0, 3); }
export function fmtTime(ts) {
  return new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/* ----- server calls ----- */
let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) { onUnauthorized = fn; }

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw Object.assign(new Error('Cannot reach the server. Check your connection and try again.'), { status: 0 });
  }
  let data = {};
  try { data = await res.json(); } catch (e) { /* empty body */ }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/login') && !path.startsWith('/api/share/')) onUnauthorized();
    throw Object.assign(new Error(data.error || 'Something went wrong.'), { status: res.status });
  }
  return data;
}

/** Download a file from the API (a PDF report). Errors come back as the usual JSON message. */
export async function download(path) {
  let res;
  try { res = await fetch(path, { credentials: 'same-origin' }); }
  catch (e) { throw new Error('Cannot reach the server. Check your connection and try again.'); }
  if (!res.ok) {
    let msg = 'Could not create the report.';
    try { msg = (await res.json()).error || msg; } catch (e) { /* not json */ }
    throw new Error(msg);
  }
  const m = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '');
  const url = URL.createObjectURL(await res.blob());
  const a = h('a', { href: url, download: m ? m[1] : 'report.pdf' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/* ----- feedback ----- */
export function toast(text, kind) {
  const el = h('div', { class: 'toast' + (kind === 'error' ? ' err' : ''), role: kind === 'error' ? 'alert' : 'status', text });
  document.body.append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 5000 : 2800);
}

/** Button that asks twice: the first click arms it, the second does the thing. */
export function armedButton(label, armedLabel, onConfirm, cls = 'linkbtn') {
  const b = h('button', { type: 'button', class: cls, text: label });
  let t = null;
  b.addEventListener('click', () => {
    if (b.classList.contains('armed')) { clearTimeout(t); onConfirm(); return; }
    b.classList.add('armed'); b.textContent = armedLabel;
    t = setTimeout(() => { b.classList.remove('armed'); b.textContent = label; }, 3500);
  });
  return b;
}

export function modal({ title, body, actions, onClose }) {
  const layer = document.getElementById('layer');
  const close = () => { scrim.remove(); document.removeEventListener('keydown', key); if (onClose) onClose(); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  const box = h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    h('h2', { text: title }), body, h('div', { class: 'dialog-actions' }, (actions || []).map((a) => h('button', { type: 'button', class: 'btn' + (a.primary ? ' primary' : ''), text: a.label, onclick: () => { if (a.onClick) a.onClick(); if (a.close !== false) close(); } }))));
  const scrim = h('div', { class: 'scrim', onmousedown: (e) => { if (e.target === scrim) close(); } }, box);
  layer.append(scrim);
  document.addEventListener('keydown', key);
  box.focus();
  return close;
}

/** Shows a one-time password to whoever just created or reset an account. */
export function showCredentials({ name, email, password, heading }) {
  const field = h('input', { type: 'text', class: 'mono-field', readonly: true, value: password, 'aria-label': 'Temporary password' });
  const copyBtn = h('button', { type: 'button', class: 'btn', text: 'Copy', onclick: async () => {
    try { await navigator.clipboard.writeText(password); copyBtn.textContent = 'Copied'; } catch (e) { field.select(); copyBtn.textContent = 'Press Ctrl+C'; }
  } });
  modal({
    title: heading || 'Account ready',
    body: h('div', { class: 'stack' },
      h('p', { text: 'Share these sign-in details with ' + name + '. The password is shown only now, and they will be asked to choose their own at first sign-in.' }),
      h('dl', { class: 'kv' }, h('dt', { text: 'Email' }), h('dd', { text: email }), h('dt', { text: 'Temporary password' }), h('dd', { class: 'row' }, field, copyBtn))),
    actions: [{ label: 'Done', primary: true }],
  });
}

export function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'field-label', text: label }), input, hint ? h('span', { class: 'hint', text: hint }) : null);
}

export function empty(text) { return h('p', { class: 'empty', text }); }
export function badge(text, cls) { return h('span', { class: 'badge ' + (cls || ''), text }); }
/** Day tags are set per workspace by the administrator; these turn the server's list into pills. */
export const TAG_COLORS = ['cyan', 'violet', 'blue', 'amber', 'pink', 'green', 'slate', 'red', 'orange', 'teal'];
export const tagDefs = (list) => new Map((list || []).map((t) => [t.slug, t]));
export function tagPillFor(defs) {
  return (slug) => {
    const t = defs.get(slug);
    return h('span', { class: 'pill tg-' + (t ? t.color : 'slate'), text: t ? t.label : slug });
  };
}
/** Stable colour for each team member, by id. */
export function memberStyle(id) { return '--c:var(--mc' + (Number(id) % 8) + ')'; }
