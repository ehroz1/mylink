(() => {
'use strict';
const { SUPABASE_URL: BASE, SUPABASE_KEY: KEY, BUCKET, DOMAIN } = window.WL;
const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'wl:session';
const CROP_RATIO = 943 / 405; // пропорция обложки на странице

/* ---------- утилиты ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let toastT;
function toast(msg, bad) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast on' + (bad ? ' bad' : '');
  clearTimeout(toastT); toastT = setTimeout(() => (t.className = 'toast'), bad ? 5000 : 2200);
}
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}
const imgUrl = (p) => `${BASE}/storage/v1/object/public/${BUCKET}/${p}`;
const loginToEmail = (l) => (l.includes('@') ? l.trim() : `${l.trim().toLowerCase()}@${DOMAIN}`).toLowerCase();
const emailToLogin = (e) => (e || '').replace(new RegExp(`@${DOMAIN.replace(/\./g, '\\.')}$`), '');

function normUrl(raw) {
  try {
    const u = new URL(raw.trim());
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|yclid|_openstat)/i.test(k)) u.searchParams.delete(k);
    let s = u.href;
    return s;
  } catch { return null; }
}
const sameUrl = (a, b) => a.replace(/\/+$/, '').toLowerCase() === b.replace(/\/+$/, '').toLowerCase();

/* ---------- сессия и запросы ---------- */
let session = null;
function loadSession() { try { session = JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { session = null; } }
function saveSession(s) {
  session = s ? { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || Math.floor(Date.now() / 1000) + (s.expires_in || 3600), email: s.user?.email || session?.email } : null;
  if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session)); else localStorage.removeItem(SESSION_KEY);
}
async function authCall(path, body, grant) {
  const r = await fetch(`${BASE}/auth/v1/${path}${grant ? `?grant_type=${grant}` : ''}`, {
    method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error_description || j.msg || j.message || 'Ошибка входа'), { status: r.status });
  return j;
}
let refreshing = null;
async function ensureToken() {
  if (!session) throw Object.assign(new Error('Нужно войти'), { status: 401 });
  if (session.expires_at - 60 > Date.now() / 1000) return session.access_token;
  refreshing ||= authCall('token', { refresh_token: session.refresh_token }, 'refresh_token')
    .then((j) => { saveSession(j); return session.access_token; })
    .catch((e) => { saveSession(null); throw e; })
    .finally(() => (refreshing = null));
  return refreshing;
}
async function api(path, { method = 'GET', body, headers = {}, raw } = {}) {
  const token = await ensureToken();
  const r = await fetch(`${BASE}${path}`, {
    method, body: raw ? body : body === undefined ? undefined : JSON.stringify(body),
    headers: { apikey: KEY, Authorization: `Bearer ${token}`, ...(raw || body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
  });
  if (r.status === 401) { saveSession(null); showLogin('Сессия истекла — войдите заново'); throw new Error('Сессия истекла'); }
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch { /* не json */ }
  if (!r.ok) throw Object.assign(new Error(j?.error || j?.message || j?.msg || `Ошибка ${r.status}`), { status: r.status, code: j?.code });
  return j;
}
const fn = (name, body) => api(`/functions/v1/${name}`, { method: 'POST', body });

/* ---------- состояние ---------- */
let links = [];
let projects = [];
let curId = null;
let activeId = null;
let isOwner = false;
let me = '';

/* ---------- вход ---------- */
function showLogin(msg) {
  $('app').hidden = true; $('login').hidden = false; $('lErr').textContent = msg || '';
  setTimeout(() => $('lLogin').focus(), 50);
}
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.submitter; btn.disabled = true; $('lErr').textContent = '';
  try {
    const r = await fetch(`${BASE}/functions/v1/login`, {
      method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'login', login: $('lLogin').value, password: $('lPass').value }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.session) throw new Error(j.error || 'Не удалось войти, попробуйте позже');
    saveSession(j.session); $('lPass').value = '';
    await start();
  } catch (err) {
    $('lErr').textContent = err.message;
  } finally { btn.disabled = false; }
});
$('logout').addEventListener('click', () => { saveSession(null); showLogin(); });

async function start() {
  try {
    const email = session.email || (await api('/auth/v1/user')).email;
    me = email;
    const staff = await api(`/rest/v1/rpc/is_staff`, { method: 'POST', body: {} }).catch(() => false);
    if (staff !== true) { saveSession(null); showLogin('У этого пользователя нет доступа'); return; }
    // роль берём через функцию staff (только владельцу вернёт список)
    isOwner = await fn('staff', { action: 'list' }).then(() => true).catch(() => false);
  } catch (e) { saveSession(null); showLogin(e.message); return; }
  $('login').hidden = true; $('app').hidden = false;
  $('tabs').querySelector('[data-tab=links]').click();
  $('meLogin').textContent = emailToLogin(me);
  $('staffBox').hidden = !isOwner;
  $('stReset').hidden = !isOwner;
  try { localStorage.setItem('wl:nostat', '1'); } catch { /* ок */ }
  await loadProjects();
  await Promise.all([loadLinks(), loadSettings()]);
  if (isOwner) loadStaff();
}

/* ---------- вкладки ---------- */
$('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]'); if (!b) return;
  for (const x of $('tabs').children) x.classList.toggle('on', x === b);
  for (const t of ['links', 'stats', 'page', 'account']) $('tab-' + t).hidden = t !== b.dataset.tab;
  if (b.dataset.tab === 'stats') loadStats().catch((e) => toast(e.message, true));
});
$('openSite').href = location.pathname.replace(/dep\/?(index\.html)?$/, '');

/* ---------- ссылки: загрузка и список ---------- */
async function loadLinks() {
  if (!curId) { links = []; renderCards(); return; }
  links = await api(`/rest/v1/links?select=*&project_id=eq.${curId}&order=position.asc`);
  renderCards();
}

/* ---------- проекты ---------- */
async function loadProjects() {
  projects = await api('/rest/v1/projects?select=*&order=position.asc');
  const [s] = await api('/rest/v1/settings?select=active_project&id=eq.1');
  activeId = s?.active_project || null;
  if (!projects.some((p) => p.id === curId)) curId = activeId && projects.some((p) => p.id === activeId) ? activeId : projects[0]?.id || null;
  renderProjects();
}
function renderProjects() {
  const box = $('projChips'); box.textContent = '';
  for (const p of projects) {
    box.append(el('button', { class: 'chip' + (p.id === curId ? ' sel' : ''), type: 'button', onclick: async () => { curId = p.id; renderProjects(); await loadLinks(); } },
      p.id === activeId ? el('span', { class: 'dot', text: '●' }) : null, p.name));
  }
  $('projAct').hidden = !curId || curId === activeId;
  $('projRen').hidden = $('projDel').hidden = !curId;
}
$('projNew').addEventListener('click', async () => {
  const name = (prompt('Название проекта') || '').trim(); if (!name) return;
  try {
    const pos = projects.length ? Math.max(...projects.map((p) => p.position)) + 1 : 1;
    const [p] = await api('/rest/v1/projects', { method: 'POST', headers: { Prefer: 'return=representation' }, body: { name: name.slice(0, 80), position: pos } });
    projects.push(p); curId = p.id;
    if (!activeId) await setActive(p.id);
    renderProjects(); await loadLinks(); toast('Проект создан');
  } catch (e) { toast(e.message, true); }
});
async function setActive(id) {
  await api('/rest/v1/settings?id=eq.1', { method: 'PATCH', body: { active_project: id, updated_at: new Date().toISOString() } });
  activeId = id;
}
$('projAct').addEventListener('click', async () => {
  const p = projects.find((x) => x.id === curId); if (!p) return;
  if (!confirm(`Сделать «${p.name}» активным?\n\nИменно его материалы увидят посетители страницы.`)) return;
  try { await setActive(p.id); renderProjects(); toast('Активный проект: ' + p.name); } catch (e) { toast(e.message, true); }
});
$('projRen').addEventListener('click', async () => {
  const p = projects.find((x) => x.id === curId); if (!p) return;
  const name = (prompt('Новое название', p.name) || '').trim(); if (!name || name === p.name) return;
  try { await api(`/rest/v1/projects?id=eq.${p.id}`, { method: 'PATCH', body: { name: name.slice(0, 80) } }); p.name = name.slice(0, 80); renderProjects(); toast('Переименовано'); }
  catch (e) { toast(e.message, true); }
});
$('projDel').addEventListener('click', async () => {
  const p = projects.find((x) => x.id === curId); if (!p) return;
  if (projects.length < 2) { toast('Нельзя удалить единственный проект', true); return; }
  if (p.id === activeId) { toast('Сначала сделайте активным другой проект', true); return; }
  if (!confirm(`Удалить проект «${p.name}» вместе с ${links.length} материалами и его статистикой?\n\nЭто нельзя отменить.`)) return;
  try {
    const paths = links.map((x) => x.image_path).filter(Boolean);
    await api(`/rest/v1/projects?id=eq.${p.id}`, { method: 'DELETE' });
    for (let i = 0; i < paths.length; i += 50)
      api(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', body: { prefixes: paths.slice(i, i + 50) } }).catch(() => {});
    projects = projects.filter((x) => x !== p); curId = activeId; renderProjects(); await loadLinks(); toast('Проект удалён');
  } catch (e) { toast(e.message, true); }
});
window.addEventListener('focus', () => { if (!$('app').hidden && !$('tab-links').hidden && !document.querySelector('.item.busy')) loadLinks().catch(() => {}); });

function renderCards() {
  const box = $('cards'); box.textContent = '';
  $('count').textContent = links.length ? `· ${links.length}` : '';
  $('delAll').hidden = !links.length;
  $('emptyHint').hidden = links.length > 0;
  links.forEach((l, i) => box.append(cardEl(l, i)));
}

function cardEl(l, i) {
  if (l.kind === 'cta') return ctaItemEl(l, i);
  const pic = el('div', { class: 'pic' });
  if (l.image_path) {
    const im = el('img', { src: imgUrl(l.image_path), alt: '', loading: 'lazy' });
    im.style.objectPosition = `${l.focus_x}% ${l.focus_y}%`; pic.append(im);
  } else pic.append(el('div', { class: 'noimg', text: 'Нет обложки' }));
  pic.append(el('span', { class: 'pos', text: String(i + 1) }));

  const ttl = el('textarea', { class: 'ttl', rows: '1', spellcheck: 'false', 'aria-label': 'Заголовок' });
  ttl.value = l.title;
  const fit = () => { ttl.style.height = 'auto'; ttl.style.height = ttl.scrollHeight + 'px'; };
  ttl.addEventListener('input', fit);
  ttl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ttl.blur(); } });
  ttl.addEventListener('blur', async () => {
    const v = ttl.value.replace(/\s+/g, ' ').trim();
    if (!v) { ttl.value = l.title; fit(); return; }
    if (v === l.title) return;
    try { await patch(l, { title: v }); toast('Заголовок сохранён'); } catch (e) { ttl.value = l.title; fit(); toast(e.message, true); }
  });
  requestAnimationFrame(fit);

  let host = l.url; try { host = new URL(l.url).hostname.replace(/^www\./, ''); } catch { /* */ }
  const src = el('div', { class: 'src' }, el('a', { href: l.url, target: '_blank', rel: 'noopener', text: host + ' ↗' }));

  const mk = (txt, title, fnc, dis, cls = '') => el('button', { class: 'ico ' + cls, title, 'aria-label': title, text: txt, disabled: dis ? '' : false, onclick: fnc });
  const acts = el('div', { class: 'acts' },
    mk('↑', 'Выше', () => move(l, -1), i === 0),
    mk('↓', 'Ниже', () => move(l, 1), i === links.length - 1),
    mk('⤒', 'В начало', () => move(l, 'top'), i === 0),
    mk('⤓', 'В самый низ', () => move(l, 'bottom'), i === links.length - 1),
    mk('Кадр', 'Положение кадра', () => openFrame(l), !l.image_path),
    mk('Фото', 'Загрузить своё фото', () => pickPhoto(l)),
    mk('↻', 'Обновить заголовок и обложку из статьи', () => refresh(l)),
    mk('Удалить', 'Удалить', () => remove(l), false, 'del'),
  );
  const item = el('article', { class: 'item', 'data-id': l.id }, pic, el('div', { class: 'body' }, ttl, src, acts));
  return item;
}
/* ---------- CTA-блоки ---------- */
const CTA_STYLES = [['text', 'Текст'], ['image', 'С картинкой']];
const CTA_DEF = { bg: '#f2f2f2', fg: '#000000', btn: '#000000', btnfg: '#ffffff' };
const CTA_PRESETS = [
  ['#f2f2f2', '#000000', '#000000', '#ffffff'], ['#ffffff', '#0b0b0c', '#3d7bfa', '#ffffff'], ['#0b0b0c', '#ffffff', '#3d7bfa', '#ffffff'],
  ['#3d7bfa', '#ffffff', '#ffffff', '#2f67da'], ['#f4e6c3', '#2b2112', '#2b2112', '#ffffff'], ['#e9f7ee', '#0f3d22', '#1f9d55', '#ffffff'],
];
const isHex = (v) => /^#[0-9a-f]{6}$/i.test(v || '');
// общий вид блока для списка и предпросмотра: d — поля блока, src — адрес картинки (или '')
function ctaPreview(d, src) {
  const st = d.cta_style === 'image' ? 'image' : 'text';
  const a = el('div', { class: 'cta cta--' + st });
  for (const [k, v] of [['--bg', d.cta_bg], ['--fg', d.cta_fg], ['--btn', d.cta_btn], ['--btnfg', d.cta_btn_fg]]) if (isHex(v)) a.style.setProperty(k, v);
  const top = el('span', { class: 'cta__top' }), txt = el('span', { class: 'cta__txt' });
  if (st === 'image') {
    const box = el('span', { class: 'cta__img' });
    if (src) { const im = el('img', { src, alt: '' }); im.style.objectPosition = `${d.focus_x ?? 50}% ${d.focus_y ?? 35}%`; box.append(im); }
    top.append(box);
  }
  txt.append(el('span', { class: 'cta__t', text: d.title || 'Заголовок блока' }));
  if (d.cta_text) txt.append(el('span', { class: 'cta__d', text: d.cta_text }));
  top.append(txt); a.append(top, el('span', { class: 'cta__b', text: d.cta_button || 'Подробнее' }));
  return a;
}
function ctaItemEl(l, i) {
  const mk = (txt, title, fnc, dis, cls = '') => el('button', { class: 'ico ' + cls, title, 'aria-label': title, text: txt, disabled: dis ? '' : false, onclick: fnc });
  const host = (() => { try { return new URL(l.url).hostname.replace(/^www\./, ''); } catch { return l.url; } })();
  return el('article', { class: 'item cta-item', 'data-id': l.id },
    el('div', { class: 'ctabox' }, ctaPreview(l, l.image_path ? imgUrl(l.image_path) : '')),
    el('div', { class: 'body' },
      el('div', { class: 'tag', text: `CTA-блок · №${i + 1}` }),
      el('div', { class: 'src' }, el('a', { href: l.url, target: '_blank', rel: 'noopener', text: host + ' ↗' })),
      el('div', { class: 'acts' },
        mk('↑', 'Выше', () => move(l, -1), i === 0), mk('↓', 'Ниже', () => move(l, 1), i === links.length - 1),
        mk('⤒', 'В начало', () => move(l, 'top'), i === 0), mk('⤓', 'В самый низ', () => move(l, 'bottom'), i === links.length - 1),
        mk('Изменить', 'Изменить блок', () => openCta(l)), mk('Удалить', 'Удалить', () => remove(l), false, 'del'))));
}
let ctaEdit = null, ctaStyle = 'text', ctaFile = null, ctaFileUrl = '';
const CTA_COLORS = [['ctaBg', 'cta_bg', 'bg'], ['ctaFg', 'cta_fg', 'fg'], ['ctaBtnBg', 'cta_btn', 'btn'], ['ctaBtnFg', 'cta_btn_fg', 'btnfg']];
const ctaDraft = () => ({
  title: $('ctaTitle').value.trim(), cta_text: $('ctaText').value.trim(), cta_button: $('ctaBtn').value.trim(), cta_style: ctaStyle,
  cta_bg: $('ctaBg').value, cta_fg: $('ctaFg').value, cta_btn: $('ctaBtnBg').value, cta_btn_fg: $('ctaBtnFg').value,
  focus_x: ctaEdit?.focus_x, focus_y: ctaEdit?.focus_y,
});
function ctaRefresh() {
  const src = ctaFileUrl || (ctaEdit?.image_path ? imgUrl(ctaEdit.image_path) : '');
  $('ctaPrev').textContent = ''; $('ctaPrev').append(ctaPreview(ctaDraft(), src));
  for (const b of $('ctaStyles').children) b.classList.toggle('sel', b.dataset.s === ctaStyle);
  $('ctaImgRow').hidden = ctaStyle !== 'image';
  $('ctaImgName').textContent = ctaFile ? ctaFile.name : src ? 'Картинка выбрана' : 'Картинка не выбрана';
}
function ctaSetColors(c) { $('ctaBg').value = c.bg; $('ctaFg').value = c.fg; $('ctaBtnBg').value = c.btn; $('ctaBtnFg').value = c.btnfg; }
function openCta(l) {
  ctaEdit = l || null; ctaStyle = l?.cta_style === 'image' ? 'image' : 'text'; ctaFile = null;
  if (ctaFileUrl) URL.revokeObjectURL(ctaFileUrl); ctaFileUrl = '';
  $('ctaHead').textContent = l ? 'Изменить CTA-блок' : 'Новый CTA-блок';
  $('ctaTitle').value = l?.title || ''; $('ctaText').value = l?.cta_text || ''; $('ctaBtn').value = l?.cta_button || ''; $('ctaUrl').value = l?.url || '';
  ctaSetColors({ bg: isHex(l?.cta_bg) ? l.cta_bg : CTA_DEF.bg, fg: isHex(l?.cta_fg) ? l.cta_fg : CTA_DEF.fg, btn: isHex(l?.cta_btn) ? l.cta_btn : CTA_DEF.btn, btnfg: isHex(l?.cta_btn_fg) ? l.cta_btn_fg : CTA_DEF.btnfg });
  $('ctaErr').textContent = '';
  const box = $('ctaStyles'); box.textContent = '';
  for (const [k, n] of CTA_STYLES) box.append(el('button', { class: 'sw', type: 'button', 'data-s': k, text: n, onclick: () => { ctaStyle = k; ctaRefresh(); } }));
  const pr = $('ctaPresets'); pr.textContent = '';
  for (const p of CTA_PRESETS) {
    const b = el('button', { class: 'pre', type: 'button', title: 'Готовая палитра', onclick: () => { ctaSetColors({ bg: p[0], fg: p[1], btn: p[2], btnfg: p[3] }); ctaRefresh(); } });
    b.style.background = p[0]; b.style.color = p[1]; b.style.boxShadow = `inset 0 0 0 1.5px rgba(0,0,0,.12), inset -14px 0 0 ${p[2]}`; b.textContent = 'Aa';
    pr.append(b);
  }
  ctaRefresh(); $('ctaModal').hidden = false; document.body.style.overflow = 'hidden';
}
function closeCta() { $('ctaModal').hidden = true; document.body.style.overflow = ''; ctaEdit = null; if (ctaFileUrl) URL.revokeObjectURL(ctaFileUrl); ctaFileUrl = ''; ctaFile = null; }
for (const id of ['ctaTitle', 'ctaText', 'ctaBtn', 'ctaBg', 'ctaFg', 'ctaBtnBg', 'ctaBtnFg']) $(id).addEventListener('input', ctaRefresh);
$('ctaReset').addEventListener('click', () => { ctaSetColors(CTA_DEF); ctaRefresh(); });
$('ctaPick').addEventListener('click', () => $('ctaFile').click());
$('ctaFile').addEventListener('change', () => {
  const f = $('ctaFile').files[0]; if (!f) return;
  ctaFile = f; if (ctaFileUrl) URL.revokeObjectURL(ctaFileUrl); ctaFileUrl = URL.createObjectURL(f); ctaRefresh();
});
$('ctaNew').addEventListener('click', () => { if (!curId) { toast('Сначала создайте проект', true); return; } openCta(null); });
$('ctaCancel').addEventListener('click', closeCta);
$('ctaModal').addEventListener('pointerdown', (e) => { if (e.target === $('ctaModal')) closeCta(); });
$('ctaSave').addEventListener('click', async () => {
  const d = ctaDraft(), url = $('ctaUrl').value.trim();
  if (!d.title) { $('ctaErr').textContent = 'Введите заголовок'; return; }
  if (!/^https?:\/\/\S+$/i.test(url)) { $('ctaErr').textContent = 'Нужна ссылка вида https://…'; return; }
  if (d.cta_style === 'image' && !ctaFile && !ctaEdit?.image_path) { $('ctaErr').textContent = 'Выберите картинку или переключитесь на «Текст»'; return; }
  const fields = { title: d.title.slice(0, 120), url, cta_style: d.cta_style, cta_text: d.cta_text || null, cta_button: d.cta_button || null,
    cta_bg: d.cta_bg, cta_fg: d.cta_fg, cta_btn: d.cta_btn, cta_btn_fg: d.cta_btn_fg };
  $('ctaSave').disabled = true;
  try {
    let oldImg = null;
    if (ctaFile) { fields.image_path = await uploadImage(ctaFile); Object.assign(fields, await defaultFocus(ctaFile)); oldImg = ctaEdit?.image_path || null; }
    if (ctaEdit) { await patch(ctaEdit, fields); }
    else {
      const minPos = links.length ? links[0].position : 1;
      const [row] = await api('/rest/v1/links', { method: 'POST', headers: { Prefer: 'return=representation' }, body: { ...fields, kind: 'cta', project_id: curId, position: minPos - 1, created_by: emailToLogin(me) } });
      links.unshift(row);
    }
    if (oldImg) api(`/storage/v1/object/${BUCKET}/${oldImg}`, { method: 'DELETE' }).catch(() => {});
    renderCards(); closeCta(); toast('Блок сохранён');
  } catch (e) { $('ctaErr').textContent = e.message; } finally { $('ctaSave').disabled = false; }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('ctaModal').hidden) closeCta(); });

const busy = (id, on) => document.querySelector(`.item[data-id="${id}"]`)?.classList.toggle('busy', on);

async function patch(l, fields) {
  const rows = await api(`/rest/v1/links?id=eq.${l.id}`, { method: 'PATCH', body: { ...fields, updated_at: new Date().toISOString() }, headers: { Prefer: 'return=representation' } });
  if (!rows?.length) throw new Error('Не удалось сохранить');
  Object.assign(l, rows[0]);
  return rows[0];
}

/* ---------- порядок ---------- */
async function move(l, dir) {
  const i = links.indexOf(l);
  let pos;
  if (dir === 'top') pos = links[0].position - 1;
  else if (dir === 'bottom') pos = links[links.length - 1].position + 1;
  else {
    const j = i + dir;
    if (j < 0 || j >= links.length) return;
    const a = links[j], b = links[j + dir];
    pos = b ? (a.position + b.position) / 2 : a.position + dir;
  }
  busy(l.id, true);
  try {
    await patch(l, { position: pos });
    links.sort((x, y) => x.position - y.position);
    renderCards();
    document.querySelector(`.item[data-id="${l.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    // если зазор стал слишком мал — перенумеруем
    const p = links.map((x) => x.position);
    if (p.some((v, k) => k && v - p[k - 1] < 1e-6)) await renumber();
  } catch (e) { toast(e.message, true); busy(l.id, false); }
}
async function renumber() {
  await Promise.all(links.map((x, k) => api(`/rest/v1/links?id=eq.${x.id}`, { method: 'PATCH', body: { position: k + 1 } })));
  links.forEach((x, k) => (x.position = k + 1));
}

/* ---------- удаление ---------- */
async function remove(l) {
  if (!confirm(`Удалить из списка?\n\n${l.title}`)) return;
  busy(l.id, true);
  try {
    await api(`/rest/v1/links?id=eq.${l.id}`, { method: 'DELETE' });
    if (l.image_path) api(`/storage/v1/object/${BUCKET}/${l.image_path}`, { method: 'DELETE' }).catch(() => {});
    links = links.filter((x) => x !== l); renderCards(); toast('Удалено');
  } catch (e) { toast(e.message, true); busy(l.id, false); }
}

async function removeAll() {
  const n = links.length; if (!n) return;
  if (!confirm(`Удалить ВСЕ материалы (${n}) из выбранного проекта? Это нельзя отменить.`)) return;
  if (!confirm('Точно удалить всё? Подтвердите ещё раз.')) return;
  const btn = $('delAll'); btn.disabled = true;
  try {
    const paths = links.map((x) => x.image_path).filter(Boolean);
    await api(`/rest/v1/links?project_id=eq.${curId}`, { method: 'DELETE' });
    links = []; renderCards(); toast('Все материалы удалены');
    for (let i = 0; i < paths.length; i += 50)
      api(`/storage/v1/object/${BUCKET}`, { method: 'DELETE', body: { prefixes: paths.slice(i, i + 50) } }).catch(() => {});
  } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
}
$('delAll').addEventListener('click', removeAll);

/* ---------- картинки ---------- */
async function loadBitmap(blob) {
  if (window.createImageBitmap) { try { return await createImageBitmap(blob); } catch { /* ниже */ } }
  return new Promise((res, rej) => {
    const u = URL.createObjectURL(blob), im = new Image();
    im.onload = () => { URL.revokeObjectURL(u); res(im); }; im.onerror = () => rej(new Error('Не удалось открыть картинку'));
    im.src = u;
  });
}
// Ужимаем до 1100px по ширине и кодируем в WebP (или JPEG, если браузер не умеет WebP)
async function compress(blob, maxW = 1100) {
  const bmp = await loadBitmap(blob);
  const w = bmp.width, h = bmp.height, k = Math.min(1, maxW / w);
  const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const toBlob = (type, q) => new Promise((r) => c.toBlob(r, type, q));
  let out = await toBlob('image/webp', 0.82);
  if (!out || out.type !== 'image/webp') out = await toBlob('image/jpeg', 0.86);
  return { blob: out, ext: out.type === 'image/webp' ? 'webp' : 'jpg' };
}
async function uploadImage(blob, maxW) {
  if (blob.type === 'image/svg+xml' || /\.svg$/i.test(blob.name || '')) {
    const path = `${crypto.randomUUID()}.svg`;
    await api(`/storage/v1/object/${BUCKET}/${path}`, { method: 'POST', raw: true, body: blob, headers: { 'Content-Type': 'image/svg+xml', 'cache-control': 'max-age=31536000' } });
    return path;
  }
  const { blob: out, ext } = await compress(blob, maxW);
  const path = `${crypto.randomUUID()}.${ext}`;
  await api(`/storage/v1/object/${BUCKET}/${path}`, { method: 'POST', raw: true, body: out, headers: { 'Content-Type': out.type, 'cache-control': 'max-age=31536000' } });
  return path;
}
const b64ToBlob = (b64, type) => { const bin = atob(b64), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type }); };

// Умолчание для кадра: по горизонтали по центру; у высоких фото — чуть выше середины (там обычно лица)
async function defaultFocus(blob) {
  try { const b = await loadBitmap(blob); return { focus_x: 50, focus_y: b.height / b.width > 1.2 ? 28 : 40 }; } catch { return { focus_x: 50, focus_y: 35 }; }
}

function pickPhoto(l) {
  const inp = $('fileInput'); inp.value = '';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    busy(l.id, true);
    try {
      const path = await uploadImage(f);
      const old = l.image_path;
      await patch(l, { image_path: path, ...(await defaultFocus(f)) });
      if (old) api(`/storage/v1/object/${BUCKET}/${old}`, { method: 'DELETE' }).catch(() => {});
      renderCards(); toast('Фото заменено');
    } catch (e) { toast(e.message, true); busy(l.id, false); }
  };
  inp.click();
}

async function refresh(l) {
  busy(l.id, true);
  try {
    const d = await fn('fetch-article', { url: l.url });
    const fields = { title: d.title };
    let old = null;
    if (d.image_b64) {
      const blob = b64ToBlob(d.image_b64, d.image_type);
      fields.image_path = await uploadImage(blob); old = l.image_path;
      Object.assign(fields, await defaultFocus(blob));
    }
    await patch(l, fields);
    if (old) api(`/storage/v1/object/${BUCKET}/${old}`, { method: 'DELETE' }).catch(() => {});
    renderCards(); toast('Обновлено из статьи');
  } catch (e) { toast(e.message, true); busy(l.id, false); }
}

/* ---------- редактор кадра ---------- */
let frameLink = null;
function openFrame(l) {
  frameLink = l;
  const img = $('stageImg'), win = $('win'), stage = $('stage');
  $('frameModal').hidden = false; document.body.style.overflow = 'hidden';
  let fx = l.focus_x, fy = l.focus_y, W, H, cw, ch;
  const layout = () => {
    const nw = img.naturalWidth, nh = img.naturalHeight;
    const maxW = Math.min(window.innerWidth - 72, 560), maxH = window.innerHeight * 0.55;
    const s = Math.min(maxW / nw, maxH / nh);
    W = Math.round(nw * s); H = Math.round(nh * s);
    img.style.width = W + 'px'; img.style.height = H + 'px'; stage.style.width = W + 'px'; stage.style.height = H + 'px';
    if (W / H >= CROP_RATIO) { ch = H; cw = H * CROP_RATIO; } else { cw = W; ch = W / CROP_RATIO; }
    win.style.width = cw + 'px'; win.style.height = ch + 'px'; place();
  };
  const place = () => { win.style.left = (fx / 100) * (W - cw) + 'px'; win.style.top = (fy / 100) * (H - ch) + 'px'; };
  img.onload = layout; img.src = imgUrl(l.image_path); if (img.complete && img.naturalWidth) layout();

  let drag = null;
  win.onpointerdown = (e) => { win.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, l: parseFloat(win.style.left), t: parseFloat(win.style.top) }; };
  win.onpointermove = (e) => {
    if (!drag) return;
    const nl = Math.min(Math.max(0, drag.l + e.clientX - drag.x), W - cw);
    const nt = Math.min(Math.max(0, drag.t + e.clientY - drag.y), H - ch);
    fx = W - cw > 0.5 ? (nl / (W - cw)) * 100 : 50; fy = H - ch > 0.5 ? (nt / (H - ch)) * 100 : 50; place();
  };
  win.onpointerup = win.onpointercancel = () => (drag = null);
  $('frameSave').onclick = async () => {
    $('frameSave').disabled = true;
    try { await patch(l, { focus_x: Math.round(fx * 10) / 10, focus_y: Math.round(fy * 10) / 10 }); closeFrame(); renderCards(); toast('Кадр сохранён'); }
    catch (e) { toast(e.message, true); } finally { $('frameSave').disabled = false; }
  };
}
function closeFrame() { $('frameModal').hidden = true; document.body.style.overflow = ''; frameLink = null; }
$('frameCancel').addEventListener('click', closeFrame);
$('frameModal').addEventListener('pointerdown', (e) => { if (e.target === $('frameModal')) closeFrame(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('frameModal').hidden) closeFrame(); });

/* ---------- добавление ссылок ---------- */
const stRow = (u) => {
  const ic = el('span', { class: 'ic' }, el('span', { class: 'spin' }));
  const tx = el('span', { class: 'tx' }, el('span', { text: 'Читаю статью…' }), el('span', { class: 'u', text: u }));
  const li = el('li', {}, ic, tx);
  const set = (cls, icon, text) => { li.className = cls; ic.textContent = icon; tx.firstChild.textContent = text; };
  return { li, ok: (t) => set('ok', '✓', t), bad: (t) => set('bad', '✕', t), skip: (t) => set('', '•', t) };
};

$('addBtn').addEventListener('click', async () => {
  const found = $('urls').value.match(/https?:\/\/[^\s<>"'«»]+/gi) || [];
  const urls = [...new Set(found.map((u) => normUrl(u.replace(/[.,;)\]]+$/, ''))).filter(Boolean))];
  if (!urls.length) { toast('Не нашёл ссылок — вставьте адреса статей', true); return; }
  const btn = $('addBtn'); btn.disabled = true; btn.textContent = 'Добавляю…';
  $('status').textContent = '';
  const minPos = links.length ? links[0].position : 1;
  const failed = [];
  const rows = urls.map((u) => { const r = stRow(u); $('status').append(r.li); return r; });

  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const i = next++, u = urls[i], r = rows[i];
      if (links.some((x) => x.kind !== 'cta' && sameUrl(x.url, u))) { r.skip('Уже есть в списке'); continue; }
      try {
        const d = await fn('fetch-article', { url: u });
        let image_path = null, focus = { focus_x: 50, focus_y: 35 };
        if (d.image_b64) {
          try { const blob = b64ToBlob(d.image_b64, d.image_type); image_path = await uploadImage(blob); focus = await defaultFocus(blob); } catch { /* без обложки */ }
        }
        const rowsOut = await api('/rest/v1/links', {
          method: 'POST', headers: { Prefer: 'return=representation' },
          body: { project_id: curId, url: u, title: d.title, image_path, ...focus, position: minPos - urls.length + i, created_by: emailToLogin(me) },
        });
        links.push(rowsOut[0]);
        r.ok(d.title + (image_path ? '' : ' — без обложки (добавьте фото вручную)'));
      } catch (e) {
        failed.push(u);
        r.bad(e.code === '23505' ? 'Уже есть в списке' : e.message);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  links.sort((a, b) => a.position - b.position); renderCards();
  $('urls').value = failed.join('\n');
  btn.disabled = false; btn.textContent = 'Добавить';
  const okN = rows.filter((r) => r.li.classList.contains('ok')).length;
  if (okN) toast(`Добавлено: ${okN}`);
});

/* ---------- настройки страницы ---------- */
async function loadSettings() {
  const [s] = await api('/rest/v1/settings?select=*&id=eq.1');
  $('sNewTab').checked = s.new_tab !== false;
  $('sTitle').value = s.title.split('|').map((x) => x.trim()).join('\n');
  $('sSite').value = s.site; $('sSiteUrl').value = s.site_url;
  theme.path = s.bg_image || null; theme.file = null; theme.fileUrl = '';
  setTheme({ bg: s.page_bg || T_DEF.bg, tx: s.text_color || T_DEF.tx, pill: s.pill_bg || T_DEF.pill, pillfg: s.pill_fg || T_DEF.pillfg, card: s.card_bg || T_DEF.card });
}

/* ---------- оформление ---------- */
const T_DEF = { bg: '#ededed', tx: '#0b0b0c', pill: '#3d7bfa', pillfg: '#ffffff', card: '#ffffff' };
const theme = { path: null, file: null, fileUrl: '' };
const T_IDS = { bg: 'tBg', tx: 'tText', pill: 'tPill', pillfg: 'tPillFg', card: 'tCard' };
function setTheme(c) { for (const k in T_IDS) $(T_IDS[k]).value = c[k]; themePreview(); }
function themePreview() {
  const p = $('tPrev'), v = (k) => $(T_IDS[k]).value;
  p.style.setProperty('--pbg', v('bg')); p.style.setProperty('--ptx', v('tx')); p.style.setProperty('--ppill', v('pill')); p.style.setProperty('--ppillfg', v('pillfg')); p.style.setProperty('--pcard', v('card'));
  const n = parseInt(v('card').slice(1), 16), L = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  p.style.setProperty('--pcardfg', L > 0.55 ? '#0b0b0c' : '#ffffff');
  const src = theme.fileUrl || (theme.path ? imgUrl(theme.path) : '');
  p.style.backgroundImage = src ? `url("${src}")` : '';
  $('tImgDel').hidden = !src;
  $('tImgName').textContent = theme.file ? theme.file.name : theme.path ? 'Фон-картинка задана' : '';
}
for (const id of Object.values(T_IDS)) $(id).addEventListener('input', themePreview);
$('tImgPick').addEventListener('click', () => $('tImgFile').click());
$('tImgFile').addEventListener('change', () => {
  const f = $('tImgFile').files[0]; if (!f) return;
  theme.file = f; if (theme.fileUrl) URL.revokeObjectURL(theme.fileUrl); theme.fileUrl = URL.createObjectURL(f); themePreview();
});
$('tImgDel').addEventListener('click', () => { theme.file = null; if (theme.fileUrl) URL.revokeObjectURL(theme.fileUrl); theme.fileUrl = ''; theme.path = null; themePreview(); });
$('tReset').addEventListener('click', () => { theme.file = null; theme.fileUrl = ''; theme.path = null; setTheme(T_DEF); $('tMsg').textContent = 'Нажмите «Сохранить оформление»'; });
$('tSave').addEventListener('click', async () => {
  const btn = $('tSave'); btn.disabled = true; $('tMsg').textContent = '';
  try {
    const [cur] = await api('/rest/v1/settings?select=bg_image&id=eq.1');
    const old = cur?.bg_image || null;
    let path = theme.path;
    if (theme.file) path = await uploadImage(theme.file, 1800);
    const v = (k) => $(T_IDS[k]).value;
    await api('/rest/v1/settings?id=eq.1', { method: 'PATCH', body: { page_bg: v('bg'), text_color: v('tx'), pill_bg: v('pill'), pill_fg: v('pillfg'), card_bg: v('card'), bg_image: path, updated_at: new Date().toISOString() } });
    if (old && old !== path) api(`/storage/v1/object/${BUCKET}/${old}`, { method: 'DELETE' }).catch(() => {});
    theme.path = path; theme.file = null; if (theme.fileUrl) URL.revokeObjectURL(theme.fileUrl); theme.fileUrl = ''; themePreview();
    $('tMsg').textContent = 'Сохранено ✓'; toast('Оформление обновлено');
  } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
});
$('pageForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = $('sTitle').value.split(/\n+/).map((x) => x.trim()).filter(Boolean).join('|');
  try {
    await api('/rest/v1/settings?id=eq.1', { method: 'PATCH', body: { title, site: $('sSite').value.trim(), site_url: $('sSiteUrl').value.trim(), updated_at: new Date().toISOString() } });
    $('pageMsg').textContent = 'Сохранено ✓'; toast('Шапка обновлена');
  } catch (err) { $('pageMsg').textContent = ''; toast(err.message, true); }
});

$('sNewTab').addEventListener('change', async (e) => {
  try { await api('/rest/v1/settings?id=eq.1', { method: 'PATCH', body: { new_tab: e.target.checked, updated_at: new Date().toISOString() } }); toast(e.target.checked ? 'Откроется в новой вкладке' : 'Откроется в той же вкладке'); }
  catch (err) { e.target.checked = !e.target.checked; toast(err.message, true); }
});

/* ---------- статистика ---------- */
async function loadStats() {
  const sel = $('stProj'), keep = sel.value;
  sel.textContent = '';
  sel.append(el('option', { value: '', text: 'Все проекты' }));
  for (const p of projects) sel.append(el('option', { value: p.id, text: p.name + (p.id === activeId ? ' ●' : '') }));
  sel.value = keep || curId || '';
  await renderStats();
}
async function renderStats() {
  const d = await api('/rest/v1/rpc/stats', { method: 'POST', body: { p_project: $('stProj').value || null, p_days: +$('stDays').value } });
  const t = d.totals;
  $('stViews').textContent = t.views; $('stVis').textContent = t.visitors; $('stClicks').textContent = t.clicks;
  $('stCtr').textContent = t.views ? Math.round((t.clicks / t.views) * 100) + '%' : '—';
  const ch = $('stChart'); ch.textContent = '';
  const max = Math.max(1, ...d.daily.map((x) => x.views));
  if (!d.daily.length) ch.append(el('span', { class: 'hint', text: 'Пока нет данных' }));
  for (const x of d.daily) {
    const col = el('div', { class: 'col', title: `${x.d}: просмотров ${x.views}, кликов ${x.clicks}` });
    const v = el('div', { class: 'v' }), k = el('div', { class: 'k' });
    v.style.height = Math.round(((x.views - x.clicks > 0 ? x.views - x.clicks : 0) / max) * 100) + '%';
    k.style.height = Math.round((Math.min(x.clicks, x.views) / max) * 100) + '%';
    col.append(v, k); ch.append(col);
  }
  const fill = (box, rows, a, b) => { box.textContent = ''; if (!rows.length) box.append(el('span', { class: 'hint', text: 'Пока пусто' })); for (const r of rows) box.append(el('div', { class: 'r' }, el('span', { text: a(r) }), el('b', { text: b(r) }))); };
  fill($('stLinks'), d.links, (r) => r.title, (r) => r.clicks);
  fill($('stProjects'), d.projects, (r) => r.name + (r.id === activeId ? ' ●' : ''), (r) => `${r.views} / ${r.clicks}`);
}
$('stReset').addEventListener('click', async () => {
  const pid = $('stProj').value || null, name = pid ? `проекта «${projects.find((p) => p.id === pid)?.name}»` : 'ВСЕХ проектов';
  if (!confirm(`Сбросить статистику ${name}?\n\nПросмотры и клики будут удалены без возможности восстановления.`)) return;
  try { const n = await api('/rest/v1/rpc/reset_stats', { method: 'POST', body: { p_project: pid } }); toast(`Статистика сброшена (записей: ${n})`); await renderStats(); }
  catch (e) { toast(e.message === 'forbidden' ? 'Сбрасывать может только владелец' : e.message, true); }
});
$('stProj').addEventListener('change', () => renderStats().catch((e) => toast(e.message, true)));
$('stDays').addEventListener('change', () => renderStats().catch((e) => toast(e.message, true)));

/* ---------- мой пароль ---------- */
$('pwForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('pw1').value !== $('pw2').value) { $('pwMsg').textContent = 'Пароли не совпадают'; return; }
  try {
    await api('/functions/v1/login', { method: 'POST', body: { action: 'change_password', old_password: $('pw0').value, new_password: $('pw1').value } });
    $('pw0').value = $('pw1').value = $('pw2').value = ''; $('pwMsg').textContent = 'Пароль изменён ✓'; toast('Пароль изменён');
  } catch (err) { $('pwMsg').textContent = ''; toast(err.message, true); }
});

/* ---------- сотрудники (только владелец) ---------- */
const genPass = () => { const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const r = crypto.getRandomValues(new Uint32Array(12)); return [...r].map((x) => a[x % a.length]).join(''); };
async function loadStaff() {
  const { staff } = await fn('staff', { action: 'list' });
  const ul = $('staffList'); ul.textContent = '';
  for (const s of staff) {
    const li = el('li', {}, el('span', { class: 'nm' }, s.login, s.role === 'owner' ? el('span', { class: 'badge', text: 'владелец' }) : null));
    if (s.role !== 'owner') {
      li.append(
        el('button', { class: 'btn ghost sm', text: 'Новый пароль', onclick: async () => {
          const p = genPass();
          if (!confirm(`Задать новый пароль для «${s.login}»?\n\nНовый пароль: ${p}\n\nСтарый перестанет работать.`)) return;
          try { await fn('staff', { action: 'set_password', login: s.login, password: p }); showCred(s.login, p); } catch (e) { toast(e.message, true); }
        } }),
        el('button', { class: 'btn ghost sm danger', text: 'Удалить', onclick: async () => {
          if (!confirm(`Удалить доступ «${s.login}»?`)) return;
          try { await fn('staff', { action: 'delete', login: s.login }); toast('Доступ удалён'); loadStaff(); } catch (e) { toast(e.message, true); }
        } }),
      );
    }
    ul.append(li);
  }
}
function showCred(login, pass) {
  const site = location.origin + location.pathname.replace(/index\.html$/, '');
  $('credText').textContent = `Админка: ${site}\nЛогин: ${login}\nПароль: ${pass}`;
  $('cred').hidden = false;
}
$('genPass').addEventListener('click', () => ($('nuPass').value = genPass()));
$('copyCred').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('credText').textContent); toast('Скопировано'); } catch { toast('Выделите текст и скопируйте вручную', true); }
});
$('newUserForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const login = $('nuLogin').value.trim().toLowerCase(), pass = $('nuPass').value;
  try {
    await fn('staff', { action: 'create', login, password: pass });
    showCred(login, pass); $('nuMsg').textContent = 'Готово ✓ — отправьте данные ниже коллеге';
    $('nuLogin').value = $('nuPass').value = ''; loadStaff();
  } catch (err) { $('nuMsg').textContent = ''; toast(err.message, true); }
});

/* ---------- старт ---------- */
loadSession();
if (session) start(); else showLogin();
})();
