'use strict';
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
function ic(n, z = 17) {
  return `<svg class="ic" width="${z}" height="${z}" viewBox="0 0 24 24" aria-hidden="true">${icons[n] || ''}</svg>`;
}
function attrs(a, v = '') {
  return `data-a="${a}" data-v="${esc(v)}"`;
}
function icon(n, a, t, v = '', cls = '', size = 17) {
  return `<button class="icon ${cls}" ${attrs(a, v)} title="${esc(t)}" aria-label="${esc(t)}">${ic(n, size)}</button>`;
}
function btn(t, a, n = '', cls = '', v = '') {
  return `<button class="btn ${cls}" ${attrs(a, v)}>${n ? ic(n, 16) : ''}${esc(t)}</button>`;
}
function empty(t, d = '') {
  return `<div class="empty"><b>${esc(t)}</b>${esc(d)}</div>`;
}
// Writes only what is different now, as the browser lays out and draws anew all that is written. After every save this
// is asked of the whole screen.
function put(el, html) {
  if (!el || el.put === html) return;
  el.innerHTML = html;
  el.put = html;
}
// The same for a list whose rows are one element each: those before and after the change stay.
function putRows(el, rows) {
  const was = el.rows || [],
    most = Math.min(rows.length, was.length);
  let from = 0,
    end = 0;
  while (from < most && rows[from] === was[from]) from++;
  while (end < most - from && rows.at(-1 - end) === was.at(-1 - end)) end++;
  for (let i = was.length - end; i > from; i--) el.children[from].remove();
  const html = rows.slice(from, rows.length - end).join('');
  if (el.children[from]) el.children[from].insertAdjacentHTML('beforebegin', html);
  else el.insertAdjacentHTML('beforeend', html);
  el.rows = rows;
}
function segment(k, options, value) {
  return `<div class="segment">${options.map(([v, n, t]) => `<button ${attrs(k, v)} class="${value === v ? 'current' : ''}" aria-pressed="${value === v}" aria-label="${t}">${n ? ic(n, 15) : ''}<span>${t}</span></button>`).join('')}</div>`;
}
// Views are redrawn as a whole, also while the user types, so movement starts from the action that
// caused it and never from CSS. It runs once and costs nothing afterwards.
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const ease = 'cubic-bezier(.2,0,0,1)';
// A spring that settles without swinging, and one with a little life for small things.
const spring = (curve) => (CSS.supports('animation-timing-function', curve) ? curve : ease);
const smooth = spring('linear(0,.068,.208,.363,.505,.625,.721,.796,.852,.894,.924,.946,.962,.974,.982,.987,.991,.994,.996,.997,1)');
const lively = spring('linear(0,.065,.206,.37,.526,.659,.766,.847,.906,.946,.973,.989,.999,1.004,1.006,1.006,1.006,1.005,1.004,1.003,1)');
function appear(el, from, ms = 400, easing = smooth) {
  if (!el || (calm.matches && from.opacity === undefined)) return;
  if (calm.matches) from = { opacity: from.opacity };
  el.animate([from, {}], { duration: ms, easing });
}
async function vanish(el, to, ms = 120) {
  if (!el || calm.matches) return el?.remove();
  el.inert = true;
  // A page in the background does not finish its animations.
  await Promise.race([
    el.animate([{}, to], { duration: ms, easing: ease, fill: 'forwards' }).finished,
    new Promise((done) => setTimeout(done, ms + 100)),
  ]);
  el.remove();
}
function toast(t, err = false, more = '') {
  if (!err) $$('.toast:not(.err)').forEach((t) => t.remove());
  let el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.innerHTML = (err ? ic('circle-alert') : '') + `<span>${esc(t)}</span>` + more;
  const out = () => vanish(el, { opacity: 0, transform: 'translateY(-10px)' }, 160);
  el.onclick = out;
  $('#toasts').append(el);
  appear(el, { opacity: 0, transform: 'translateY(-14px)' }, 450, lively);
  setTimeout(out, err ? 10000 : more ? 8000 : 3300);
}
let opener = null;
function closeModal(replaced = false) {
  if ($('#overlay [data-a=applySlack]')) currentSlack = null;
  const veil = $('#overlay .veil');
  $('#overlay').replaceChildren();
  $$('body > .veil').forEach((e) => e.remove());
  if (veil && !replaced && !calm.matches) {
    // Only its picture stays for a moment. Nothing may find its fields any more.
    veil.querySelectorAll('[id],[data-a]').forEach((e) => (e.removeAttribute('id'), e.removeAttribute('data-a')));
    document.body.append(veil);
    vanish(veil, { opacity: 0 }, 130);
  }
  document.body.classList.remove('modalOn');
  $$('#shell, #pdfReader').forEach((e) => (e.inert = false));
  if (opener?.isConnected) opener.focus({ preventScroll: true });
  opener = null;
}
function modal(t, body, foot = '', sz = '') {
  const from = opener || document.activeElement,
    replaced = !!$('#overlay .modal');
  closeModal(true);
  opener = from;
  document.body.classList.add('modalOn');
  $$('#shell, #pdfReader').forEach((e) => (e.inert = true));
  $('#overlay').innerHTML =
    `<div class="veil"><section role="dialog" tabindex="-1" aria-modal="true" class="modal ${sz}" aria-label="${esc(t)}"><div class="row modalHead"><h2>${esc(t)}</h2>${icon('x', 'close', '닫기')}</div><div class="modalBody">${body}</div>${foot ? `<div class="modalFoot">${foot}</div>` : ''}</section></div>`;
  if (!replaced && !sz.startsWith('menu')) {
    appear($('#overlay .veil'), { opacity: 0 }, 160, ease);
    appear($('#overlay .modal'), { transform: 'translateY(8px) scale(.97)' });
  }
  ($('#overlay [autofocus]') || $('#overlay .modal')).focus();
}
// A menu next to the button that opened it. From the macOS menu bar there is no button.
function menu(button, title, body, foot = '', cls = '') {
  const at = button?.isConnected && button.getBoundingClientRect();
  modal(title, body, foot, at ? 'menu ' + cls : 'compact');
  if (!at) return;
  const m = $('#overlay .modal');
  m.parentNode.classList.add('clear');
  m.style.maxHeight = innerHeight - 16 + 'px';
  // Above the button when there is only room there, so that it stays in sight.
  const below = at.bottom + 5,
    above = at.top - 5 - m.offsetHeight,
    up = below + m.offsetHeight + 8 > innerHeight && above >= 8;
  if (up) m.style.bottom = innerHeight - at.top + 5 + 'px'; // what is added to it goes upwards
  else m.style.top = Math.max(8, Math.min(below, innerHeight - m.offsetHeight - 8)) + 'px';
  m.style.left = Math.max(8, Math.min(at.left, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.transformOrigin = `${at.left + at.width / 2 - m.offsetLeft}px ${up ? '100%' : '0'}`;
  appear(m, { opacity: 0, transform: 'scale(.95)' }, 260, lively);
}
// Each system draws the choices of a list in its own way, so they open as a menu of the app instead. The
// <select> keeps the focus and the value, and tells about a change as usual.
let picker = null;
// Outside an open dialog VoiceOver would not reach the choices.
const pickerHome = (field) => field.closest('[aria-modal]') || document.body;
function closePicker() {
  picker?.box.remove();
  picker?.list.removeAttribute('aria-activedescendant');
  picker?.list.setAttribute('aria-expanded', 'false');
  picker = null;
}
function openPicker(list) {
  const at = list.getBoundingClientRect(),
    box = document.createElement('div');
  box.id = 'picker';
  // A project shows its mark behind the spaces that indent it.
  const words = (o) => esc(o.text).replace(/^\s*/, (s) => s + dot(project(o.dataset.project)));
  box.innerHTML = `<div class="modal menu" role="listbox">${[...list.options].map((o, i) => `<div class="menuitem" role="option" id="option${i}" data-pick="${i}" aria-selected="${o.selected}">${ic('check', 14)}<span class="grow truncate">${words(o)}</span></div>`).join('')}</div>`;
  pickerHome(list).append(box);
  picker = { list, box, on: -1 };
  list.setAttribute('aria-expanded', 'true');
  box.firstChild.style.minWidth = at.width + 'px';
  placePicker(box.firstChild, at);
  lightPick(Math.max(0, list.selectedIndex));
  appear(box.firstChild, { opacity: 0, transform: 'scale(.97)' }, 180);
}
// It never covers its field, so the release of the same click picks nothing.
function placePicker(m, at, most = Infinity) {
  picker.top = at.top;
  const below = innerHeight - at.bottom - 13,
    under = Math.min(m.offsetHeight, most) <= below || below >= at.top - 13;
  m.style.maxHeight = Math.min(most, under ? below : at.top - 13) + 'px';
  m.style.top = (under ? at.bottom + 5 : at.top - 5 - m.offsetHeight) + 'px';
  m.style.left = Math.max(8, Math.min(at.left, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.transformOrigin = `${at.left + at.width / 2 - m.offsetLeft}px ${under ? '0' : '100%'}`;
}
// A text field with suggestions under it, in the same kind of menu. draw() is called when the field is
// entered or typed in, and shows them with showSuggestions.
function suggest(field, draw) {
  field.setAttribute('role', 'combobox');
  field.setAttribute('aria-autocomplete', 'list');
  field.setAttribute('aria-expanded', 'false');
  field.onfocus = field.onclick = () => picker?.list !== field && draw(false);
  field.oninput = () => draw(true);
}
// rows: { icon, text, pick } · note: what to say below them, as HTML.
function showSuggestions(field, rows, note = '') {
  const fresh = picker?.list !== field;
  closePicker();
  if (!rows.length && !note) return;
  const box = document.createElement('div');
  box.id = 'picker';
  box.className = 'suggest';
  box.innerHTML = `<div class="modal menu"><div role="listbox" id="suggestions" aria-label="${esc(field.labels[0]?.textContent)}">${rows.map((r, i) => `<div class="menuitem" role="option" id="option${i}" data-pick="${i}" aria-selected="false">${ic(r.icon, 15)}<span class="grow truncate">${esc(r.text)}</span></div>`).join('')}</div>${note && `<div class="note" role="status">${note}</div>`}</div>`;
  pickerHome(field).append(box);
  picker = { list: field, box, on: -1, rows, choose: (i) => rows[i].pick() };
  field.setAttribute('aria-expanded', 'true');
  field.setAttribute('aria-controls', 'suggestions');
  const at = field.getBoundingClientRect();
  box.firstChild.style.width = at.width + 'px';
  placePicker(box.firstChild, at, 280);
  if (fresh) appear(box.firstChild, { opacity: 0, transform: 'scale(.97)' }, 180);
}
function lightPick(i) {
  picker.box.querySelector('.on')?.classList.remove('on');
  const el = picker.box.querySelector(`[data-pick="${i}"]`);
  if (!el) return;
  picker.on = i;
  el.classList.add('on');
  if (picker.choose) {
    picker.box.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
    el.setAttribute('aria-selected', 'true');
  }
  // scrollIntoView() would scroll the dialog around the list as well, and that closes the list.
  const m = picker.box.firstChild;
  m.scrollTop = Math.min(el.offsetTop - 5, Math.max(m.scrollTop, el.offsetTop + el.offsetHeight + 5 - m.clientHeight));
  picker.list.setAttribute('aria-activedescendant', el.id);
}
function pick(i) {
  const { list, choose } = picker;
  if (choose) return choose(i); // what is chosen decides what is listed next
  closePicker();
  if (i === list.selectedIndex || !list.isConnected) return;
  list.selectedIndex = i;
  list.dispatchEvent(new Event('change', { bubbles: true }));
}
document.addEventListener(
  'mousedown',
  (e) => {
    // Outside its suggestions a text field behaves as always.
    if (picker && (!picker.choose || picker.box.contains(e.target))) {
      e.preventDefault(); // the list keeps the focus
      if (e.target === picker.box) closePicker();
    } else if (e.button === 0 && e.target.matches('select:enabled')) {
      e.preventDefault();
      e.target.focus();
      e.target.classList.add('clicked'); // focus() from a script counts as the keyboard's
      openPicker(e.target);
    }
  },
  true,
);
document.addEventListener('mouseup', (e) => {
  const o = picker && e.target.closest('[data-pick]');
  if (o) pick(+o.dataset.pick);
});
document.addEventListener('mousemove', (e) => {
  const o = picker && e.target.closest('[data-pick]');
  if (o && +o.dataset.pick !== picker.on) lightPick(+o.dataset.pick);
});
document.addEventListener(
  'keydown',
  (e) => {
    // A key that is only held, as for a picture of the screen, does not move the focus.
    if (!/^(Shift|Control|Alt|Meta)$/.test(e.key)) $$('select.clicked').forEach((x) => x.classList.remove('clicked'));
    // The keys that compose Hangul belong to the input method.
    if (picker?.choose && (e.isComposing || e.keyCode === 229)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return closePicker();
    if (picker?.choose) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key],
        count = picker.rows.length;
      if (e.key === 'Tab' || (e.key === 'Enter' && picker.on < 0)) return closePicker();
      if (!step && e.key !== 'Enter' && e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation(); // Escape closes the suggestions and not the dialog
      if (step && count) lightPick(picker.on < 0 && step < 0 ? count - 1 : (picker.on + step + count) % count);
      else if (e.key === 'Enter') pick(picker.on);
      else if (e.key === 'Escape') closePicker();
      return;
    }
    if (e.key === 'ArrowDown' && e.target.matches('[role=combobox]')) {
      e.preventDefault();
      return e.target.oninput();
    }
    if (!picker) {
      if (![' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(e.key) || !e.target.matches('select')) return;
      e.preventDefault();
      return openPicker(e.target);
    }
    e.stopImmediatePropagation(); // Escape closes this menu and not the dialog or the sheet under it
    if (e.key === 'Tab') return closePicker();
    e.preventDefault();
    const last = picker.list.length - 1;
    const to = { ArrowDown: Math.min(last, picker.on + 1), ArrowUp: Math.max(0, picker.on - 1), Home: 0, End: last }[e.key];
    if (to !== undefined) lightPick(to);
    else if (e.key === 'Enter' || e.key === ' ') pick(picker.on);
    else if (e.key === 'Escape') closePicker();
  },
  true,
);
document.addEventListener('focusout', closePicker);
addEventListener('resize', closePicker);
// Only when the field moves away. A long text also scrolls inside its field, while the dialog around it may still be
// opening, and the event of a scroll that ended before the list opened can come after it.
addEventListener('scroll', (e) => picker && e.target !== picker.list && !picker.box.contains(e.target) && Math.abs(picker.list.getBoundingClientRect().top - picker.top) > 1 && closePicker(), true);
function confirmBox(title, detail, action, label = '삭제', v = '', warn = true) {
  modal(
    title,
    `<p class="detail">${esc(detail)}</p>`,
    btn('취소', 'close') + btn(label, action, '', warn ? 'warn' : 'primary', v),
    'compact',
  );
}
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
const dt = (s) => new Date(s + 'T12:00:00');
function offset(s, i) {
  let d = dt(s);
  d.setDate(d.getDate() + i);
  return iso(d);
}
const weekdays = '일월화수목금토';
const short = (s) => `${+s.slice(5, 7)}월 ${+s.slice(8, 10)}일`;
const weekday = (s) => weekdays[dt(s).getDay()] + '요일';
const long = (s) => s.slice(0, 4) + '년 ' + short(s);
const monthLabel = (s) => s.slice(0, 4) + '년 ' + Number(s.slice(5, 7)) + '월';
const dayNow = () => iso(new Date());
const monday = (s) => offset(s, -((dt(s).getDay() + 6) % 7));
function plusMonth(m, n) {
  let d = dt(m + '-01');
  d.setMonth(d.getMonth() + n);
  return iso(d).slice(0, 7);
}
function bytes(n) {
  if (n < 1024) return n + ' B';
  let i = Math.floor(Math.log(n) / Math.log(1024));
  return (n / 1024 ** i).toFixed(1) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i];
}
const kinds = { paper: '논문·자료', note: '내 노트', result: '실험 결과', other: '기타' };
const tabs = {
  home: ['calendar-days', '연구 일지'],
  assistant: ['messages-square', '연구 도우미'],
  // The files of the project chosen on the left. It has no entry of its own in the sidebar.
  project: ['folder-open', '자료'],
  archive: ['folder-open', '자료 보관함'],
  stats: ['chart-no-axes-column', '연구 통계'],
  reports: ['notebook-text', '보고서'],
  spaces: ['users', '공동 공간'],
  general: ['monitor', '일반'],
  models: ['messages-square', 'AI 모델'],
  connect: ['blocks', '외부 연동'],
  backup: ['hard-drive', '백업 및 동기화'],
  keys: ['command', '단축키'],
};
const settingsTabs = ['general', 'models', 'connect', 'backup', 'keys'];
const settingsOpen = () => settingsTabs.includes(view);
let app,
  state,
  prefs,
  items = [],
  view = 'home',
  lastView = 'home', // where settings lead back to
  lastSetting = 'general',
  selected = dayNow(),
  month = selected.slice(0, 7),
  mode = 'month',
  filter = '',
  draft,
  // The day as this window last read or saved it. A save sends it along, so that the app can join
  // what changed elsewhere in the meantime.
  draftBase,
  elsewhere = false,
  staleTimer;
let version = 0,
  saved = 0,
  timer,
  pending = Promise.resolve(),
  failed = '',
  locked = false,
  uploadKind = '',
  reportStart = monday(selected),
  reportEnd = offset(reportStart, 6),
  reportKind = 'weekly',
  archKind = '',
  query = '',
  statsYear = +selected.slice(0, 4);
const uid = () =>
  crypto.randomUUID?.() ||
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
const project = (k) => state.projects.find((p) => p.id === k);
// A light colour of one's own needs more of the dark tone to stay readable.
const share = (c) => ([0.3, 0.59, 0.11].reduce((s, w, i) => s + w * parseInt(c.substr(1 + 2 * i, 2), 16), 0) > 180 ? 25 : 55);
// The projects in the order of their tree, each with its depth.
function tree(parent = '', depth = 0) {
  return state.projects
    .filter((p) => (p.parent || '') === parent)
    .flatMap((p) => [{ ...p, depth }, ...tree(p.id, depth + 1)]);
}
// A group only holds projects together and is never put on a day. Its id tells it apart, so versions before
// 1.10 keep it as it is.
const isGroup = (id) => id.startsWith('group-');
// The projects that a day can have, with their depth below each other.
function taggable(parent = '', depth = 0) {
  return state.projects
    .filter((p) => (p.parent || '') === parent)
    .flatMap((p) => (isGroup(p.id) ? taggable(p.id, depth) : [{ ...p, depth }, ...taggable(p.id, depth + 1)]));
}
// The project that a new day gets while the calendar shows only this one.
const filterTag = () => (isGroup(filter) ? '' : filter);
// Tells whether a day belongs to the project or to one below it.
function within(id) {
  const ids = new Set([id, ...tree(id).map((p) => p.id)]);
  return (v) => !!v?.projects?.some((p) => ids.has(p));
}
const indent = (p) => '\u00a0\u00a0\u00a0'.repeat(p.depth);
const projectOptions = (chosen, list = tree()) =>
  list
    .map((p) => `<option value="${p.id}" data-project="${p.id}" ${chosen === p.id ? 'selected' : ''}>${indent(p)}${esc(p.name)}</option>`)
    .join('');
const tag = (p) =>
  p
    ? `<span class="tag" style="--tone:color-mix(in srgb,${p.color} ${share(p.color)}%,#142724);--bg:${p.color}16"><i class="dot" style="--color:${p.color}"></i><span class="truncate">${esc(p.name)}</span></span>`
    : '';
const dot = (p) =>
  p && isGroup(p.id) ? ic('folder', 15) : p ? `<span class="dot" title="${esc(p.name)}" style="--color:${p.color}"></span>` : '';
const entry = (d) => state.entries[d];
// The list that all days follow, while nobody changed it.
const standardSections = [
  { id: 'work', title: '오늘 한 일' },
  { id: 'learn', title: '배운 점과 질문' },
  { id: 'tasks', title: '다음 할 일' },
  { id: 'lectures', title: '강의' },
  { id: 'files', title: '첨부 자료' },
];
const isTemplate = (x) => x.id.startsWith('template-');
const itemList = () => (state.sections?.length ? state.sections.filter((x) => !isTemplate(x)) : standardSections);
// A template names the items of the days that chose it. The day keeps the choice as a part.
const templates = () => (state.sections || []).filter(isTemplate);
// With a text it is one of version 1.9, which took the template for an item.
const isChoice = (p) => isTemplate(p) && !p.text;
const templateOf = (v) => templates().find((t) => t.items && v.parts?.some((p) => p.id === t.id && isChoice(p)));
// The items as a template has them: its own in that order, and the others off.
function arranged(t) {
  const list = itemList();
  if (!t) return list;
  const ids = (t.items || '').split(' '),
    own = ids.map((id) => list.find((x) => x.id === id)).filter(Boolean);
  return [...own.map((x) => ({ ...x, off: false })), ...list.filter((x) => !own.includes(x)).map((x) => ({ ...x, off: true }))];
}
// A text that version 1.9 wrote in the place of a template or label moves into an item of its own.
function freeText(v, id) {
  const p = partOf(v, id);
  if (p?.text) Object.assign(p, { id: 'x' + uid(), title: titleFor(id, v), off: false });
}
const sectionList = (v) => arranged(templateOf(v));
function setTemplate(v, id) {
  v.parts = clean(v).parts.filter((p) => !isChoice(p));
  freeText(v, id);
  if (id) addPart(v, id).off = true;
}
// A label of one's own on a file. Its kind stays ‘other’, which every version knows, and the day keeps the
// name in a part.
const labelID = (f) => 'label-' + materialID(f).slice(0, 32);
const labelOf = (v, f) => partOf(v, labelID(f))?.title || '';
const kindName = (v, f) => labelOf(v, f) || kinds[f.kind];
const kindValue = (v, f) => (labelOf(v, f) ? 'label:' + labelOf(v, f) : f.kind);
const labels = () => [...new Set([draft, ...Object.values(state.entries)].flatMap((v) => (v.files || []).map((f) => labelOf(v, f))))].filter(Boolean).sort((a, b) => a.localeCompare(b, 'ko'));
const kindChoices = () => [...Object.entries(kinds), ...labels().map((l) => ['label:' + l, l])];
function setKind(f, kind) {
  const own = kind.startsWith('label:');
  f.kind = own ? 'other' : kind;
  freeText(draft, labelID(f));
  draft.parts = draft.parts.filter((p) => p.id !== labelID(f));
  if (own) Object.assign(addPart(draft, labelID(f)), { title: kind.slice(6), off: true });
}
// Which of the day's projects a file belongs to, kept in the same way. Without a choice it belongs to all of them.
const ownerID = (f) => 'of-' + materialID(f).slice(0, 32);
function ownersOf(v, f) {
  const own = partOf(v, ownerID(f))?.title;
  return own && v.projects.includes(own) ? [own] : v.projects || [];
}
function setOwner(v, f, project) {
  freeText(v, ownerID(f));
  v.parts = v.parts.filter((p) => p.id !== ownerID(f));
  if (project) Object.assign(addPart(v, ownerID(f)), { title: project, off: true });
}
// The files of a day that belong to the project chosen on the left.
const filesOf = (v) => v.files.filter((f) => !filter || within(filter)({ projects: ownersOf(v, f) }));
// A new file on a day with several projects belongs to the one that is chosen on the left.
function ownByFilter(v, f) {
  const mine = filter ? v.projects.filter((p) => within(filter)({ projects: [p] })) : [];
  if (v.projects.length < 2 || mine.length !== 1) return false;
  setOwner(v, f, mine[0]);
  return true;
}
// A note on a paper is a part of the day and none of its items, see notes.js.
const onPaper = (p) => /^(note|cut|own)-[0-9a-f]{12}-/.test(p.id);
// Nor is a table of contents, see outline.js.
const isOutline = (p) => p.id.startsWith('outline-');
const apart = (p) => onPaper(p) || isOutline(p);
const isText = (id) => !['tasks', 'lectures', 'files'].includes(id);
const partOf = (v, id) => v.parts?.find((p) => p.id === id);
const textOf = (v, k) => (k === 'work' || k === 'learn' ? v[k] : partOf(v, k)?.text) || '';
function addPart(v, id) {
  let p = partOf(v, id);
  if (!p) (v.parts ||= []).push((p = { id, title: '', text: '', off: false }));
  return p;
}
function setText(v, k, s) {
  if (k === 'work' || k === 'learn') v[k] = s;
  else addPart(v, k).text = s;
}
const titleFor = (id, v) => (v && partOf(v, id)?.title) || [...itemList(), ...templates()].find((x) => x.id === id)?.title || '이름 없는 항목';
const holds = (v, id) =>
  isText(id) ? !!textOf(v, id).trim() : id === 'tasks' ? !!v.tasks?.some((t) => t.text.trim()) : !!v[id]?.length;
// The sections of a day in their order. One that holds something is always among them.
function dayLayout(v) {
  const list = sectionList(v);
  return [
    ...list.filter((x) => holds(v, x.id) || !(partOf(v, x.id) || x).off),
    ...(v.parts || []).filter((p) => !apart(p) && !list.some((x) => x.id === p.id) && (!p.off || p.text)),
  ].map((x) => ({ id: x.id, title: titleFor(x.id, v) }));
}
// The text boxes of a day. textOf and setText reach one by its key.
const dayTexts = (v = draft) =>
  dayLayout(v)
    .filter((x) => isText(x.id))
    .map((x) => ({ key: x.id, title: x.title, text: textOf(v, x.id) }));
const textBoxes = '#work, #learn, md-text[id^=part-]';
const boxKey = (el) => el.id.replace('part-', '');
const boxOf = (k) => document.getElementById(k === 'work' || k === 'learn' ? k : 'part-' + k);
function normalize(v = {}) {
  return {
    work: v.work || '',
    learn: v.learn || '',
    parts: (v.parts || []).map((x) => ({ id: x.id, title: x.title || '', text: x.text || '', off: !!x.off })),
    tasks: (v.tasks || []).map((x) => ({ ...x })),
    projects: [...(v.projects || [])],
    lectures: (v.lectures || []).map((x) => ({ ...x })),
    files: (v.files || []).map((x) => ({ ...x })),
  };
}
function clean(v) {
  let x = normalize(v);
  x.tasks = x.tasks.filter((t) => t.text.trim());
  // A part that says what the list says goes, and the label of a file that is gone.
  const list = sectionList(x),
    named = new Set(x.files.flatMap((f) => [labelID(f), ownerID(f)]));
  x.parts = x.parts.filter((p) =>
    /^(label|of)-/.test(p.id) ? named.has(p.id) || p.text : p.title || p.text || p.off || !list.some((s) => s.id === p.id && !s.off),
  );
  return x;
}
// A day on which only the items were arranged has nothing to read, and counts as empty.
const blank = (v) =>
  ![v?.work, v?.learn, ...(v?.parts || []).map((p) => p.text)].join('').trim() &&
  !['tasks', 'projects', 'lectures', 'files'].some((k) => v?.[k]?.length);
// What is left of days that are deleted: tables of contents, the notes on papers and the papers they are on. A paper with notes on another
// day only stays when no other day keeps it.
function emptied(days, all) {
  const noted = (f, list) => list.some(([d, v]) => notesIn(d, v).some((n) => materialID(f).startsWith(n.sha))),
    kept = (f) => all.some(([d, v]) => v.files?.some((x) => materialID(x) === materialID(f)) && (!days.includes(d) || noted(f, [[d, v]])));
  return Object.fromEntries(
    all
      .filter(([d]) => days.includes(d))
      .map(([d, v]) => [
        d,
        normalize({
          parts: v.parts?.filter((p) => apart(p) || /^(label|of)-/.test(p.id)),
          files: v.files?.filter((f) => noted(f, [[d, v]]) || (noted(f, all) && !kept(f))),
        }),
      ]),
  );
}
const writtenDays = () => Object.keys(state.entries).filter((d) => !blank(entry(d)));
function sameDay(a, b) {
  const plain = (v) => {
    const x = normalize(v);
    return JSON.stringify([
      x.work,
      x.learn,
      x.parts.map((p) => [p.id, p.title, p.text, p.off]),
      x.projects,
      x.tasks.map((t) => [t.text, !!t.done]),
      x.lectures.map((l) => [l.url, l.title, l.progress]),
      x.files.map((f) => [f.id, f.kind]),
    ]);
  };
  return plain(a) === plain(b);
}
// The other days on which a note was changed beside its paper: as they are here, and as they were last read or saved.
const others = new Map();
function dayDraft(d, read = entry(d)) {
  if (d === selected) return draft;
  if (!others.has(d)) others.set(d, { now: normalize(read), base: normalize(read) });
  return others.get(d).now;
}
const typing = () => document.activeElement?.matches('input,textarea,select,[contenteditable]');
// What is typed, selected or open on the page would be lost if it was drawn anew.
const inUse = () => typing() || picker || (!getSelection().isCollapsed && $('#main').contains(getSelection().anchorNode));
function resetDraft() {
  clearTimeout(timer);
  draft = normalize(entry(selected));
  draftBase = normalize(entry(selected));
  others.clear();
  elsewhere = false;
  failed = '';
  version = saved = 0;
}
function days() {
  const mine = filter && within(filter);
  return writtenDays()
    .sort()
    .filter((d) => !mine || mine(entry(d)));
}
function daysIn(m = month) {
  return days().filter((d) => d.startsWith(m));
}
const firstWords = new Map(); // by the text, as each save asks for those of every day
const summary = (v) => summarySource(v).text;
function summarySource(v) {
  const texts = [...dayTexts(v).map((t) => t.text), ...(v.lectures || []).map((l) => l.title), ...(v.tasks || []).map((t) => t.text)].map((text) => ({ text }));
  texts.push(...outlinesIn(v).map((p) => ({ text: p.text, outline: p.id })));
  if (firstWords.size > 5000) firstWords.clear();
  for (const source of texts) {
    const words = firstWords.get(source.text) ?? plainText(source.text || '');
    firstWords.set(source.text, words);
    if (words) return { ...source, text: words };
  }
  return { text: v.files?.[0]?.name || '' };
}
function previewText(source, d, cls, limit) {
  const text = esc((source.text || '제목 없는 기록').slice(0, limit));
  return source.outline
    ? `<button class="${cls} outlinePreview" ${attrs('previewOutline', source.outline)} data-day="${d}" aria-label="목차 열기: ${text}">${text}</button>`
    : `<span class="${cls}">${text}</span>`;
}
const previewDayButton = (d) => `<button class="previewDayTarget" ${attrs('day', d)} aria-label="${long(d)} 일지 보기"></button>`;
function fileURL(d, f, open = false) {
  return `file?date=${d}&id=${f.id}${open ? '&view=1' : ''}`;
}
async function api(key, body = {}, bin = null, qs = {}) {
  const res = await fetch('api/' + key + '?' + new URLSearchParams(qs), {
    method: 'POST',
    headers: {
      'X-Dayfolio': '1',
      // A form sets its own type and boundary.
      ...(bin instanceof FormData ? {} : { 'Content-Type': bin ? 'application/octet-stream' : 'application/json' }),
    },
    body: bin || JSON.stringify(body),
  });
  let v;
  try {
    v = await res.json();
  } catch {
    throw Error('앱을 다시 실행하고 연결을 확인해 주세요.');
  }
  if (!res.ok || v.error) throw Error(v.error || '실행할 수 없습니다.');
  return v;
}
async function reloadData() {
  app = await api('status');
  state = app.state;
  items = app.items;
  prefs = app.settings;
  if (!project(filter)) filter = '';
  resetDraft();
  for (const sha of paperTalks.keys()) hearTalks(sha);
}
function queue(f) {
  const p = pending.then(f, f);
  pending = p.catch(() => {});
  return p;
}
async function saveNow() {
  clearTimeout(timer);
  return queue(async () => {
    if (version === saved) return;
    const n = version,
      d = selected,
      x = clean(draft);
    if (
      blank(entry(d)) &&
      filterTag() &&
      !x.projects.length &&
      (x.work || x.learn || x.parts.some((p) => p.text) || x.tasks.length || x.lectures.length)
    ) {
      x.projects = [filter];
      draft.projects = [filter];
      if ($('#book .projectLine'))
        $('#book .projectLine').insertAdjacentHTML(
          'afterbegin',
          projectChip(filter),
        );
    }
    try {
      const changed = [...others].filter(([, v]) => !sameDay(v.now, v.base));
      for (const [d, v] of changed) {
        const now = normalize(v.now);
        state = (await api('save', { date: d, entry: now, base: v.base })).state;
        v.base = now;
        elsewhere ||= !sameDay(entry(d), now);
      }
      if (!changed.length || !sameDay(x, draftBase)) {
        state = (await api('save', { date: d, entry: x, base: draftBase })).state;
        if (d === selected) draftBase = x;
        elsewhere ||= !sameDay(entry(d), x);
      }
      saved = n;
      if (elsewhere) refresh();
      failed = '';
      keepList(refreshCalendar);
      if (reader) notesChanged();
      drawSide();
      countTodos();
      if (view === 'project') drawOverview(), drawArchive(), showBacklinks($('#study .tools h2'), 'project:' + filter);
      if (reader && !reader.paper.shared) showBacklinks(reader.el.querySelector('.pdfName'), 'paper:' + reader.paper.sha);
    } catch (e) {
      failed = e.message;
      throw e;
    } finally {
      showStatus();
    }
  });
}
function mark() {
  version++;
  clearTimeout(timer);
  showStatus();
  timer = setTimeout(() => saveNow().catch((e) => toast(e.message, true)), 500);
}
function showStatus() {
  put(
    $('#saved'),
    failed
      ? `<button class="status fail" data-a="retry">${ic('circle-alert', 16)}저장 실패 · 다시 시도</button>`
      : version !== saved
        ? `<span class="status">${ic('loader', 16)}저장 중…</span>`
        : `<span class="status">${ic('cloud-check', 17)}${entry(selected) ? '저장됨' : '자동 저장'}</span>`,
  );
}
async function run(f, msg = '처리하고 있습니다.') {
  if (locked) return;
  locked = true;
  let el = document.createElement('div');
  el.className = 'lock';
  el.innerHTML = `<div class="spinner" role="status">${ic('loader-circle', 20)}${esc(msg)}</div>`;
  document.body.append(el);
  if (typing()) document.activeElement.blur();
  lockOutline();
  try {
    await saveNow();
    await f();
  } catch (e) {
    toast(e.message || '저장하지 못했습니다.', true);
    console.error(e);
  } finally {
    locked = false;
    lockOutline();
    el.remove();
  }
}
// The calendar stands above the day and not beside it.
const stacked = () => $('#desk').clientWidth < 600;
// The list of the same month stays where it was scrolled to.
function keepList(draw) {
  const shown = $('.cal')?.dataset.month,
    top = $('.timeline')?.scrollTop;
  draw();
  if (top && $('.cal')?.dataset.month === shown && $('.timeline')) $('.timeline').scrollTop = top;
}
// Redraws a calendar and lets the frame of the chosen day slide over from the old one.
function moveDay(draw, book) {
  const old = $('.cal .ring')?.getBoundingClientRect(),
    shown = $('.cal')?.dataset.month,
    day = $('.cal .chosen')?.dataset.v;
  keepList(draw);
  const cal = $('.cal'),
    ring = $('.cal .ring');
  if (!cal || !shown || $('.cal .chosen')?.dataset.v === day) return;
  if (cal.dataset.month !== shown)
    appear(cal, { opacity: 0, transform: `translateX(${cal.dataset.month > shown ? 24 : -24}px)` });
  else if (ring && old?.width) {
    const now = ring.getBoundingClientRect();
    appear(ring, { transform: `translate(${old.x - now.x}px,${old.y - now.y}px)` });
  }
  appear($(book), { opacity: 0.35 }, 180, ease);
}
// A click in a project's calendar stays in it; a day reached from elsewhere may leave it.
function goDate(d, stay) {
  if (!/^\d{4}-\d\d-\d\d$/.test(d) || isNaN(+dt(d))) return;
  selected = d;
  month = d.slice(0, 7);
  if (view === 'project') projectAt = scrollY;
  if (view !== 'assistant') view = 'home';
  if (!stay && filter && !blank(entry(d)) && !within(filter)(entry(d))) filter = '';
  resetDraft();
  closeModal();
  moveDay(render, '#book');
  if (stacked()) $('#book').scrollIntoView();
  else window.scrollTo(0, 0);
}
// The page of the chosen project, or its large calendar.
let projectAt = 0; // where its page was left for a day or the calendar
function openProject(page = '', back) {
  if (view === 'project') projectAt = scrollY;
  if (!back) archKind = '';
  if (page === 'calendar') {
    view = 'home';
    const match = !within(filter)(draft) && (daysIn().at(-1) || days().at(-1));
    if (match) {
      selected = match;
      month = selected.slice(0, 7);
      resetDraft();
    }
  } else {
    view = 'project';
    // What is read and written from here belongs to today and not to the day that was last looked at.
    if (selected !== dayNow()) {
      selected = dayNow();
      if (!back) month = selected.slice(0, 7);
      resetDraft();
    }
  }
  render();
  window.scrollTo(0, back && view === 'project' ? projectAt : 0);
}
// Puts a file that was attached from a project's page into that project, also when the day has others.
function joinProject(v, f, id, added) {
  if (!v.projects.includes(id)) {
    // Files that were the only project's stay only its own.
    if (v.projects.length === 1) for (const x of v.files) if (materialID(x) !== materialID(f) && !partOf(v, ownerID(x))) setOwner(v, x, v.projects[0]);
    v.projects.push(id);
  }
  if (added && v.projects.length > 1) setOwner(v, f, id);
  else if (!ownersOf(v, f).includes(id)) setOwner(v, f, '');
}
function goView(v) {
  const other = view !== v;
  if (view === 'project') projectAt = scrollY;
  if (!settingsOpen()) lastView = view;
  if (settingsTabs.includes(v)) lastSetting = v;
  view = v;
  closeModal();
  if (v === 'reports') {
    reportStart = monday(selected);
    reportEnd = offset(reportStart, 6);
  }
  if (v === 'stats') statsYear = +month.slice(0, 4);
  render();
  window.scrollTo(0, 0);
  // Only what was just drawn moves. Chromium keeps an old style of an element that moves again, and
  // #main then stayed inert after a dialog.
  if (other) for (const el of $('#main').children) appear(el, { opacity: 0, transform: 'translateY(6px)' }, 320);
  if (staleTimer) refresh();
}
function projectBranch(parent = '') {
  return state.projects
    .filter((p) => (p.parent || '') === parent)
    .map((p) => {
      const count = Object.values(state.entries).filter(within(p.id)).length,
        below = projectBranch(p.id),
        folded = !!prefs.folded?.[p.id];
      return `<div class="prjNode"><div class="prjRow" draggable="true" data-project="${p.id}">${below && `<button class="fold" data-fold="${p.id}" aria-expanded="${!folded}" aria-label="${esc(p.name)} 아래 보기">${ic('chevron-right', 13)}</button>`}<button class="nav projnav ${filter === p.id ? 'sel' : ''}" title="${esc(p.name)}" ${(view === 'home' || view === 'project') && filter === p.id ? 'aria-current="page"' : ''} ${attrs('filter', p.id)}>${dot(p)}<span class="truncate">${esc(p.name)}</span><span class="push count">${count}</span></button><span class="prjTools">${icon('plus', 'projectchild', '아래에 새 프로젝트', p.id, 'small', 15)}${icon('ellipsis', 'projectmenu', '프로젝트 메뉴', p.id, 'small', 15)}</span></div>${below && `<div class="prjSub" ${folded ? 'hidden' : ''}>${below}</div>`}</div>`;
    })
    .join('');
}
function drawSide() {
  const nav = (v, badge = '') => {
    // In a project's calendar the project is the selected entry.
    const on = view === v && !(v === 'home' && filter);
    return `<button class="nav ${on ? 'sel' : ''}" ${on ? 'aria-current="page"' : ''} ${attrs('view', v)}>${ic(tabs[v][0], 17)}${tabs[v][1]}${badge}</button>`;
  };
  const badge = (n, t, cls = '') => `<span class="push badge ${cls}" title="${t}" aria-label="${t}">${ic(n, 14)}</span>`,
    // What a setting has to say, a fault before the lock.
    mark = {
      connect: app.mirror?.on && app.mirror.error && !app.localOnly ? badge('circle-alert', 'Notion 동기화를 확인하세요', 'warn') : app.localOnly ? badge('lock', '외부 연동 잠김') : '',
      backup: app.sync?.error ? badge('circle-alert', '동기화를 확인하세요', 'warn') : '',
    },
    head = `<div class="sideTop">${native && app.os === 'darwin' ? '<span></span>' : '<button data-a="today" class="brand"><img src="logo.svg" alt="">Dayfolio</button>'}${icon('panel-left', 'sidebar', '사이드바 가리기')}</div>`;
  if (settingsOpen()) {
    put($('#side'), `${head}<nav><button class="nav" data-a="leaveSettings">${ic('chevron-left', 17)}${tabs[lastView][1]}</button></nav><div class="prjs"><div class="row">설정</div></div><nav>${settingsTabs.map((v) => nav(v, mark[v])).join('')}</nav>`);
    return;
  }
  put(
    $('#side'),
    `${head}
 <nav>${['home', 'assistant', 'archive', 'stats', 'reports'].map((v) => nav(v)).join('') + nav('spaces', team?.requests?.length ? `<span class="push badge warn" title="가입 신청 ${team.requests.length}건">${team.requests.length}</span>` : '')}</nav>
 ${
   view === 'spaces' && team
     ? roomNavigation()
     : `<div class="prjArea"><div class="prjs"><div class="row">프로젝트${icon('plus', 'projectmenu', '프로젝트나 분류 추가', '', 'small', 15)}</div></div>${projectBranch()}</div>`
 }
 <div class="sideBottom"><button class="nav" data-a="settings">${ic('settings', 17)}설정${mark.backup || mark.connect}</button></div>`,
  );
}
const onProject = () => !!filter && (view === 'home' || view === 'project');
function barTitle() {
  const name = settingsOpen() ? '설정' : tabs[view][1];
  // Statistics and reports say on their page which project they are of.
  if (!filter || ['spaces', 'stats', 'reports'].includes(view)) return name;
  const own = onProject();
  // From a day or the calendar of a project, its name leads back to its page.
  if (view === 'home')
    return `<button class="toProject" ${attrs('projectpage', '')} title="프로젝트 화면으로">${ic('chevron-left', 17)}${dot(project(filter))}<span class="truncate">${esc(project(filter)?.name)}</span></button>${icon('x', 'filter', '전체 달력 보기', '', 'small', 14)}`;
  return `${own ? '' : name}<button class="filterPill ${own ? 'ofProject' : ''}" title="${own ? '전체 달력 보기' : '모든 프로젝트 보기'}" data-a="filter" data-v="">${dot(project(filter))}<span class="truncate">${esc(project(filter)?.name)}</span>${ic('x', 13)}</button>`;
}
function header() {
  $('#bar').innerHTML = `${icon('panel-left', 'sidebar', '사이드바 보기', '', 'sideBtn')}
 <h1 class="barTitle">${barTitle()}</h1>
 <button class="searchbar push" data-a="search" aria-label="검색">${ic('search', 16)}<span>검색</span><kbd class="push">${keyText('search')}</kbd></button>
 ${scaleWindow ? zoomer() : ''}<div class="flex barTools"><button class="barBtn" id="todoBtn" data-a="todos"></button><div id="inboxBtn">${inboxButton()}</div>
 <button class="barBtn" data-a="import" title="가져오기">${ic('arrow-down-to-line', 17)}<span>가져오기</span></button></div>`;
  countTodos();
}
function zoomer() {
  const key = (id) => (keyText(id) ? ` (${keyText(id)})` : '');
  return `<div class="zoomer flex" role="group" aria-label="화면 크기"><button data-zoom="-1" title="화면 작게${key('zoomOut')}" aria-label="화면 작게">${ic('minus', 15)}</button><button data-zoom="0" class="zoomNow" title="원래 크기로${key('zoomReset')}">${Math.round((prefs.zoom || 1) * 100)}%</button><button data-zoom="1" title="화면 크게${key('zoomIn')}" aria-label="화면 크게">${ic('plus', 15)}</button></div>`;
}
const inboxButton = () => `<button class="barBtn" data-a="inbox" title="받은 초안 ${items.length}개" aria-label="받은 초안 ${items.length}개">${ic('inbox', 17)}<span>초안</span>${items.length ? `<b>${items.length}</b>` : ''}</button>`;
function render() {
  document.body.classList.remove('sideOpen');
  if (view === 'project' && !project(filter)) view = 'home';
  drawSide();
  header();
  if (view === 'home') {
    $('#main').innerHTML =
      `<div class="home"><section class="board" id="board"></section>${grip}<section id="book" class="book card"></section></div>`;
    refreshCalendar();
    drawBook();
  } else
    ({
      archive: archiveView,
      project: projectView,
      stats: statsView,
      reports: reportsView,
      spaces: spacesView,
      assistant: assistantView,
      general: generalView,
      models: modelsView,
      connect: connectView,
      backup: backupView,
      keys: keysView,
    })[view]();
  drawOutline();
}
function calendarTools(shown, display, shared = false) {
  return `<div class="flex monthbar"><h2><button data-a="${shared ? 'roomJump' : 'jump'}">${monthLabel(shown)}</button></h2><div class="pager">${icon('chevron-left', shared ? 'roomMonth' : 'month', '이전 달', '-1')}${icon('chevron-right', shared ? 'roomMonth' : 'month', '다음 달', '1')}</div><button data-a="${shared ? 'roomToday' : 'today'}" class="todayBtn">오늘</button>
 <div class="push">${segment(
   shared ? 'roomMode' : 'mode',
   [
     ['month', 'calendar-days', '월간'],
     ['list', 'list', '목록'],
   ],
   display,
 )}</div></div>`;
}
function refreshCalendar() {
  if (view !== 'home' || !$('#board')) return;
  $('#board').dataset.mode = mode;
  put(
    $('#board'),
    `${calendarTools(month, mode)}
 ${meetingLine()}${goalsPanel()}${calendarGrid()}${mode === 'list' ? timeline(daysIn().reverse()) : recentWork()}`,
  );
  fitBoard();
  bindGoals();
}
function calendarGrid(shown = month, chosen = selected, shared = null) {
  const first = shown + '-01',
    end = offset(plusMonth(shown, 1) + '-01', -1),
    start = offset(first, -dt(first).getDay()),
    n = Math.ceil((dt(first).getDay() + dt(end).getDate()) / 7),
    active = shared || new Set(days());
  let grid = `<div class="card cal" data-month="${shown}" style="--rows:${n}">`;
  for (let j = 0; j < 7; j++)
    grid += `<div class="dow ${!j ? 'sun' : j === 6 ? 'sat' : ''}">${weekdays[j]}</div>`;
  for (let j = 0; j < n * 7; j++) {
    let d = offset(start, j),
      v = shared ? shared.get(d) : active.has(d) ? entry(d) : null,
      count = v?.files?.length || 0,
      source = v && summarySource(v),
      outline = !shared && source?.outline,
      cell = outline ? 'div' : 'button';
    grid += `<${cell} class="cell ${outline ? 'previewDay' : ''} ${j % 7 === 0 ? 'sun' : j % 7 === 6 ? 'sat' : ''} ${d.startsWith(shown) ? '' : 'other'} ${d === chosen ? 'chosen' : ''} ${d === dayNow() ? 'now' : ''} ${!shared && dt(d).getDay() === meetingDay() ? 'meetingDay' : ''}" ${outline ? '' : attrs(shared ? 'roomDay' : 'day', d)} ${outline ? '' : `aria-pressed="${d === chosen}"`} aria-label="${esc(short(d) + ' ' + weekday(d) + (!shared && dt(d).getDay() === meetingDay() ? ', 랩미팅' : '') + (v ? ', ' + summary(v).slice(0, 60) + (count ? ', 첨부 ' + count + '개' : '') : ''))}" title="${esc(v ? summary(v).slice(0, 120) : d)}">${outline ? previewDayButton(d) : ''}${d === chosen ? '<i class="ring"></i>' : ''}<span class="num">${Number(d.slice(8))}</span>${
      v
        ? ` ${outline ? previewText(source, d, 'snip', 60) : `<span class="snip">${esc(source.text.slice(0, 60))}</span>`}<span class="flex marks">${
            shared
              ? roomMarks(v)
              : v.projects?.length
                ? v.projects
                    .slice(0, 4)
                    .map((x) => dot(project(x)))
                    .join('')
                : '<i class="dot"></i>'
          }${count ? `<span class="flex paperCount">${ic('paperclip', 11)}${count}</span>` : ''}</span>`
        : ''
    }</${cell}>`;
  }
  return grid + '</div>';
}
function landscape() {
  // Layered, deterministic ridgelines in a single scalable drawing.
  let seed = 13443;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  let svg = `<svg viewBox="0 0 480 140" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="sky" x2=".1" y2="1"><stop stop-color="#c5e5df"/><stop offset=".72" stop-color="#f4f1d7"/><stop offset="1" stop-color="#d1e6ce"/></linearGradient><radialGradient id="glow"><stop stop-color="#ffe6af"/><stop offset="1" stop-color="#fff3ca" stop-opacity="0"/></radialGradient></defs><path fill="url(#sky)" d="M0 0H480V140H0z"/><ellipse fill="url(#glow)" cx="365" cy="57" rx="98" ry="81"/>`;
  const lines = [
    [95, 94, 97, 91, 96, 94, 80, 88, 73, 64, 74, 83, 72, 83, 61, 49, 64],
    [94, 97, 100, 100, 110, 102, 99, 93, 83, 97, 92, 83, 78, 70, 77, 72, 62],
    [108, 113, 107, 103, 98, 103, 108, 113, 99, 91, 81, 88, 98, 88, 80, 63, 72],
    [104, 101, 114, 118, 119, 124, 114, 108, 111, 110, 104, 99, 97, 89, 86, 81, 73],
    [105, 117, 125, 121, 128, 135, 137, 126, 129, 126, 121, 112, 110, 106, 91, 90, 82],
    [120, 129, 131, 138, 139, 147, 148, 150, 142, 138, 134, 130, 118, 116, 112, 102, 94],
  ];
  lines.forEach((ys, l) => {
    let points = [],
      trees = '';
    for (let j = 0; j <= 480; j += 2) {
      let k = Math.floor(j / 30),
        q = j / 30 - k;
      let y =
        ys[k] +
        ((ys[k + 1] || ys[k]) - ys[k]) * q +
        Math.sin(j / 9 + l * 30) * 1.5 +
        Math.sin(j / 3) * 0.6 +
        rand() * 2;
      points.push(j + ',' + y.toFixed(1));
      if (l >= 3 && rand() < 0.68) {
        let h = +(rand() * (l - 2) * 3 + 3 + (j > 400 || j < 42 ? rand() * (l - 2) * 6 : 0)).toFixed(1);
        trees += `<path d="M${j} ${(y - h).toFixed(1)}l${h * 0.16} ${h * 0.58}h-${h * 0.07}l${h * 0.14} ${h * 0.54}h-${h * 0.46}l${h * 0.14} -${h * 0.54}h-${h * 0.07}z"/>`;
      }
    }
    svg += `<g fill="${['#b0d3c2', '#91c3b4', '#67ab9c', '#418f81', '#28756b', '#135852'][l]}"><path d="M0 150L${points.join(' ')}V150Z"/>${trees}</g>`;
  });
  return (
    svg +
    '<path d="M284 39q4-1 7 3 2-5 7-6m-31 17q3-1 5 1 1-3 4-4m35-22q3-1 5 2 1-4 5-5" stroke="#35625a" stroke-width="1.2" fill="none"/></svg>'
  );
}
const art = landscape();
function taskLine(t, i) {
  return `<div class="task flex ${t.done ? 'done' : ''}"><input aria-label="완료" type="checkbox" data-check="${i}" ${t.done ? 'checked' : ''}><md-text oneline placeholder="할 일 추가" aria-label="할 일" class="taskinput" data-task="${i}" value="${esc(t.text)}"></md-text>${icon('x', 'taskremove', '할 일 삭제', i, 'small', 14)}</div>`;
}
function drawTasks(focus = false) {
  if (!$('#tasks')) return;
  $('#tasks').innerHTML = (draft.tasks.length ? draft.tasks : [{ text: '', done: false }])
    .map(taskLine)
    .join('');
  if (focus) $$('.taskinput').at(-1)?.focus();
}
function field(t) {
  return `<div class="fieldTitle">${t}</div>`;
}
function dateBanner(d, tools) {
  return `<div class="banner">${art}<div class="bannerInfo"><div class="flex year">${d.slice(0, 4)}년 ${d === dayNow() ? '<span class="tag">오늘</span>' : ''}</div><h2>${short(d)}<span>${weekday(d)}</span></h2></div>${tools}</div>`;
}
const hints = { work: '진행한 일, 결과', learn: '새로 안 것, 남은 질문' };
function textTitle(x, count = 0) {
  return `<button class="fieldTitle titleBtn" data-a="title" data-v="${x.id}" title="항목 바꾸기"><span>${esc(x.title)}${count ? ` · ${count}` : ''}</span>${ic('pencil', 12)}</button>`;
}
function sectionField(x) {
  if (x.id === 'tasks')
    return `<div class="field"><div class="row">${textTitle(x)}${icon('plus', 'taskadd', '할 일 추가', '', 'small', 17)}</div><div class="tasks" id="tasks"></div></div>`;
  if (x.id === 'lectures') return studyField(textTitle(x));
  if (x.id === 'files') return dayFiles(x);
  const standard = standardSections.find((s) => s.id === x.id)?.title === x.title;
  return `<div class="field ${x.id === 'work' ? 'mainText' : ''}"><div class="row">${textTitle(x)}${x.id !== 'work' || view === 'assistant' ? '' : '<button class="link" data-a="dailyDraft">초안 만들기</button>'}</div><md-text class="write" id="${x.id === 'work' || x.id === 'learn' ? x.id : 'part-' + x.id}" aria-label="${esc(x.title)}" placeholder="${standard ? hints[x.id] : ''}" value="${esc(textOf(draft, x.id))}"></md-text></div>`;
}
// The day that a file was just attached to shows its files, whatever was folded.
let justAttached = '';
const projectChip = (id) => `<button ${attrs('openproject', id)} title="${esc(project(id)?.name)} 자료 보기">${tag(project(id))}</button>`;
// The files of the day and the papers it has notes on, as one row that unfolds. drawDayNotes writes what the row
// says. Without the item of files (x) only the papers are left.
function dayFiles(x) {
  const older = allFiles().some(({ f }) => !draft.files.some((x) => materialID(x) === materialID(f)));
  const tools = x
    ? `<div class="zoneRow"><div class="flex wrap">${older ? `<button data-a="reuseBox" class="link">${ic('files', 14)}이전 자료</button>` : ''}
 <button data-a="deck" class="link" title="${esc(deckStatus(selected))}">${ic('presentation', 15)}발표 PPT</button></div></div>${slackHint()}`
    : '';
  return `<div class="field dayFiles"><details ${prefs.dayFiles || justAttached === selected ? 'open' : ''}>
 <summary>${ic('chevron-right', 14)}<span class="fileSum" data-name="${esc(x?.title || '')}"></span></summary>
 ${x ? draft.files.map((f) => fileLine(selected, f)).join('') : ''}<div id="dayNotes"></div>${tools}</details>
 ${x ? `<div class="fileActions flex">${icon('pencil', 'title', x.title + ' 항목 바꾸기', x.id, 'small', 13)}<button class="link attach" data-a="upload">${ic('paperclip', 14)}첨부</button></div>` : ''}</div>`;
}
function drawBook() {
  const outside = filter && !blank(entry(selected)) && !within(filter)(draft),
    book = $('#book'),
    old = book.dataset.day === selected ? $$('#book md-text') : [];
  book.dataset.day = selected;
  // An empty list of lectures takes no room. ‘항목 추가’ has it.
  const layout = dayLayout(draft).filter((x) => x.id !== 'lectures' || draft.lectures.length);
  book.innerHTML = `${dateBanner(selected, icon('ellipsis', 'daymenu', '일지 메뉴', '', '', 19))}
 <div class="editor"><div class="flex wrap projectLine">${draft.projects.map(projectChip).join('')}<button class="addTag flex" data-a="pickprojects">${ic('plus', 14)}${draft.projects.length ? '프로젝트' : '프로젝트 선택'}</button><span class="flex push">${templates().length ? `<select class="kindSelect" id="dayTemplate" aria-label="이날의 템플릿"><option value="">기본</option>${templates().map((t) => `<option value="${t.id}" ${t.id === templateOf(draft)?.id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select><button class="addTag" data-a="sections" data-v="${templateOf(draft)?.id || ''}" title="템플릿 편집">편집</button>` : `<button class="addTag flex" data-a="sections" title="일지 템플릿">${ic('list', 14)}<span>템플릿</span></button>`}</span></div>
 ${outside ? `<p class="hint outside">‘${esc(project(filter).name)}’에 없는 날의 기록입니다 ${isGroup(filter) ? '<button class="link" data-a="pickprojects">프로젝트 고르기</button>' : '<button class="link" data-a="tagfilter">이 프로젝트에 추가</button>'}</p>` : ''}
 ${layout.map(sectionField).join('')}${layout.some((x) => x.id === 'files') ? '' : dayFiles()}
 <div class="field"><button class="addTag flex" data-a="addsection">${ic('plus', 14)}일지 항목 추가</button></div></div>
 <div class="row editorFooter"><span id="saved"></span><button class="link push" data-a="shareDay">${ic('users', 15)}공동 공간에 공유</button><button class="link" data-a="dayreport">${ic('notebook-text', 15)}이날 보고서</button></div>`;
  // A box that still says the same stays, with its cursor and what can be undone.
  for (const was of old) {
    const box = document.getElementById(was.id);
    if (box?.value === was.value && box.getAttribute('aria-label') === was.getAttribute('aria-label')) box.replaceWith(was);
  }
  drawTasks();
  notesChanged();
  showStatus();
}
const everyDay = (text = '모든 날짜에 적용') => `<label class="choice"><input type="checkbox" id="titleAll">${esc(text)}</label>`;
function titleMenu(button, id) {
  const full = holds(draft, id);
  menu(
    button,
    '항목 바꾸기',
    `<div class="col"><label>이름<input class="txt" id="titleText" autofocus maxlength="40" value="${esc(titleFor(id, draft))}"></label>${everyDay()}<button class="btn" ${attrs('partoff', id)} ${full ? 'disabled aria-describedby="offHint"' : ''}>이 날짜에서 빼기</button>${full ? '<p class="hint" id="offHint">내용이 있는 항목은 뺄 수 없습니다.</p>' : ''}</div>`,
    `<button class="link" style="margin-right:auto" data-a="sections" data-v="${templateOf(draft)?.id || ''}">템플릿 편집</button>` + btn('저장', 'titlesave', '', 'primary', id),
  );
}
function addSectionMenu(button) {
  const shown = new Set(dayLayout(draft).map((x) => x.id)),
    list = sectionList(draft),
    own = draft.parts.filter((p) => !/^(template|label|of)-/.test(p.id) && !apart(p) && !list.some((x) => x.id === p.id)),
    off = [...list, ...own].filter((x) => !shown.has(x.id) && x.id !== 'lectures'),
    t = templateOf(draft),
    lecture = draft.lectures.length
      ? ''
      : `<button class="menuitem" data-a="lecture">${ic('plus')}${esc(titleFor('lectures', draft))} 추가</button>${earlierLectures().length ? `<button class="menuitem" data-a="resume">${ic('circle-play')}이전 강의 이어서</button>` : ''}`;
  menu(
    button,
    '항목 추가',
    `<div class="col">${off.length || lecture ? `<div class="stack">${off.map((x) => `<button class="menuitem" ${attrs('parton', x.id)}>${ic('plus')}${esc(titleFor(x.id, draft))}</button>`).join('')}${lecture}</div>` : ''}<label>새 항목 이름<input class="txt" id="newSection" autofocus maxlength="40"></label>${everyDay(t && `‘${t.title}’ 템플릿에도 넣기`)}</div>`,
    btn('추가', 'sectionnew', '', 'primary'),
  );
}
async function saveSections(list, own = templates()) {
  state = (await api('sections', { sections: [...list, ...own], knownSections: state.sections || [] })).state;
}
const listCopy = () => itemList().map((x) => ({ ...x }));
// The templates with one more item in the one that the open day follows.
const withItem = (id) => templates().map((t) => (t.id === templateOf(draft)?.id ? { ...t, items: [...new Set([...t.items.split(' '), id])].join(' ') } : t));
function roomFor(list) {
  if (list.length >= 20) throw Error('항목은 20개까지 만들 수 있습니다.');
}
// What was chosen for this day is saved and drawn, and the keyboard goes on there.
async function changedSection(id) {
  closeModal();
  mark();
  await saveNow();
  drawBook();
  countTodos();
  const box = boxOf(id);
  if (box) box.focus();
  else ($(`#book [data-a=title][data-v="${id}"]`) || $('#book [data-a=addsection]')).focus();
}
async function saveTitle(id, text) {
  const all = $('#titleAll').checked,
    list = listCopy(),
    own = list.find((x) => x.id === id),
    title = text.trim() || own?.title || titleFor(id, draft);
  if (all) {
    if (own) own.title = title;
    else {
      roomFor(list);
      list.push({ id, title });
    }
    await saveSections(list);
  }
  const mine = all || title === itemList().find((x) => x.id === id)?.title ? '' : title;
  if (mine || partOf(draft, id)) addPart(draft, id).title = mine;
  closeModal();
  mark();
  await saveNow();
  drawBook();
  $(`#book [data-a=title][data-v="${id}"]`).focus();
}
async function partOff(id) {
  const own = sectionList(draft).find((x) => x.id === id);
  if (own && !own.off) addPart(draft, id).off = true;
  else draft.parts = draft.parts.filter((p) => p.id !== id);
  await changedSection(id);
}
async function partOn(id) {
  const list = listCopy(),
    own = list.find((x) => x.id === id);
  if ($('#titleAll').checked && own) {
    if (!templateOf(draft)) delete own.off;
    await saveSections(list, withItem(id));
  }
  addPart(draft, id).off = false;
  await changedSection(id);
}
async function newSection(name) {
  const title = name.trim(),
    id = 'x' + uid();
  if (!title) throw Error('항목 이름을 입력해 주세요.');
  if ($('#titleAll').checked) {
    const list = listCopy();
    roomFor(list);
    await saveSections([...list, { id, title, off: !!templateOf(draft) }], withItem(id));
  } else {
    roomFor(dayLayout(draft));
    addPart(draft, id).title = title;
  }
  await changedSection(id);
}
// The dialog of templates: the titles of all items, and for every day and each template the rows in their order.
let editing = null;
const shownList = () => editing.lists[editing.at];
function readSections() {
  const { rows } = shownList();
  for (const el of $$('[data-section]')) editing.titles[rows[el.dataset.section].id] = el.value;
  for (const el of $$('[data-shown]')) rows[el.dataset.shown].off = !el.checked;
  if ($('#templateName')) shownList().name = $('#templateName').value;
}
function sectionsBox(focus) {
  const { id, name, rows } = shownList();
  modal(
    '일지 템플릿',
    `<div class="flex wrap templateTabs">${segment('sectiontab', editing.lists.map((t, i) => [String(i), '', esc(t.id ? t.name.trim() || '새 템플릿' : '기본')]), String(editing.at))}<button class="link" data-a="templateadd">${ic('plus', 14)}새 템플릿</button></div>
 ${id ? `<label>템플릿 이름<input class="txt" id="templateName" maxlength="40" placeholder="예) 논문 읽는 날" value="${esc(name)}"></label>` : ''}
 <p class="hint">${id ? '이 템플릿을 고른 날에 켜 둔 항목만 보입니다. 항목 이름은 모든 템플릿에서 같습니다.' : '템플릿을 고르지 않은 모든 날에 적용됩니다. 한 날짜에서만 바꾼 것은 그대로입니다.'} 내용이 있는 항목은 그날에 계속 보입니다.</p><div class="col">${rows
      .map((x, i) => {
        const title = editing.titles[x.id],
          named = title || '새 항목',
          own = !id && !standardSections.some((s) => s.id === x.id);
        return `<div class="flex sectionRow"><input class="txt grow" data-section="${i}" aria-label="항목 이름 ${i + 1}" placeholder="항목 이름" maxlength="40" value="${esc(title)}">${icon('chevron-up', 'sectionup', named + ' 위로', i, 'small', 15)}${icon('chevron-down', 'sectiondown', named + ' 아래로', i, 'small', 15)}<input type="checkbox" class="switch" data-shown="${i}" aria-label="${esc(named)} 보이기" ${x.off ? '' : 'checked'}>${own ? icon('x', 'sectiondrop', named + ' 삭제', i, 'small', 15) : '<span class="dropGap"></span>'}</div>`;
      })
      .join('')}</div><div class="row"><button class="link" data-a="sectionadd">${ic('plus', 14)}항목 추가</button>${id ? '<button class="link danger" data-a="templatedrop">템플릿 삭제</button>' : '<button class="link" data-a="sectionreset">기본값으로</button>'}</div>`,
    btn('취소', 'close') + btn('저장', 'sectionssave', '', 'primary'),
  );
  if (focus) $(focus)?.focus();
}
// Removes the items for which test is true from every list.
function dropItems(test) {
  for (const t of editing.lists) t.rows = t.rows.filter((x) => !test(x.id));
}
async function sectionsAction(a, v) {
  if (a === 'sections') {
    const rows = (list) => list.map((x) => ({ id: x.id, off: !!x.off })),
      own = templates();
    editing = {
      titles: Object.fromEntries(itemList().map((x) => [x.id, x.title])),
      lists: [{ id: '', rows: rows(itemList()) }, ...own.map((t) => ({ id: t.id, name: t.title, rows: rows(arranged(t)) }))],
      at: own.findIndex((t) => t.id === v) + 1,
    };
    closeModal();
    sectionsBox();
    return;
  }
  readSections();
  const i = +v,
    { rows } = shownList();
  if (a === 'sectiontab') {
    editing.at = i;
    sectionsBox(`[data-a=sectiontab][data-v="${i}"]`);
  } else if (a === 'templateadd') {
    editing.at = editing.lists.push({ id: 'template-' + uid(), name: '', rows: rows.map((x) => ({ ...x })), fresh: true }) - 1;
    sectionsBox('#templateName');
  } else if (a === 'templatedrop') {
    editing.lists.splice(editing.at, 1);
    editing.at = 0;
    sectionsBox('[data-a=templateadd]');
  } else if (a === 'sectionup' || a === 'sectiondown') {
    const to = i + (a === 'sectionup' ? -1 : 1);
    if (rows[to]) [rows[i], rows[to]] = [rows[to], rows[i]];
    sectionsBox(`[data-a=${a}][data-v="${rows[to] ? to : i}"]`);
  } else if (a === 'sectiondrop') {
    const { id } = rows[i];
    dropItems((x) => x === id);
    sectionsBox('[data-a=sectionadd]');
  } else if (a === 'sectionadd') {
    roomFor(rows);
    const id = 'x' + uid();
    editing.titles[id] = '';
    for (const t of editing.lists) t.rows.push({ id, off: t !== shownList() });
    sectionsBox(`[data-section="${rows.length - 1}"]`);
  } else if (a === 'sectionreset') {
    for (const x of standardSections) editing.titles[x.id] = x.title;
    dropItems((id) => !standardSections.some((x) => x.id === id));
    shownList().rows = standardSections.map((x) => ({ id: x.id, off: false }));
    sectionsBox('[data-a=sectionreset]');
  } else await sectionsSave();
}
async function sectionsSave() {
  const { titles, lists } = editing,
    [every, ...own] = lists,
    made = shownList().fresh ? shownList() : lists.findLast((t) => t.fresh);
  for (const id in titles) titles[id] = titles[id].trim();
  if (every.rows.some((x) => !titles[x.id])) throw Error('항목 이름을 입력해 주세요.');
  for (const t of own) {
    t.name = t.name.trim();
    if (t.name && t.rows.some((x) => !x.off)) continue;
    editing.at = lists.indexOf(t);
    sectionsBox('#templateName');
    throw Error(t.name ? '템플릿에서 보일 항목을 하나 이상 켜 주세요.' : '템플릿 이름을 입력해 주세요.');
  }
  draft.parts = clean(draft).parts; // what only repeats the list goes with it
  await saveSections(
    every.rows.map(({ id, off }) => ({ id, title: titles[id], off })),
    own.map((t) => ({ id: t.id, title: t.name, off: true, items: t.rows.filter((x) => !x.off).map((x) => x.id).join(' ') })),
  );
  closeModal();
  // The answer can bring what another window wrote on this day.
  if (!sameDay(entry(selected), draftBase)) resetDraft();
  // A template that was just made is for the day it was made on.
  if (made) {
    setTemplate(draft, made.id);
    mark();
    await saveNow();
    toast(`‘${made.name}’ 템플릿을 만들고 이 날짜에 적용했습니다.`);
  }
  if ($('#book')) drawBook();
  refreshCalendar();
  countTodos();
}
function kindOptions(chosen, list = Object.entries(kinds)) {
  return list.map(([k, t]) => `<option value="${esc(k)}" ${k === chosen ? 'selected' : ''}>${esc(t)}</option>`).join('');
}
function guess(name) {
  return /\.pdf$/i.test(name)
    ? 'paper'
    : /\.(md|txt|docx?|hwpx?|pages|goodnotes|pptx?|key)$/i.test(name)
      ? 'note'
      : /\.(csv|xlsx?|log|png|jpe?g|svg|jsonl?|npy|ipynb|webp)$/i.test(name)
        ? 'result'
        : 'other';
}
// Only a day with several projects asks to which one a file belongs.
const ownerDots = (f) => ownersOf(draft, f).map((p) => dot(project(p))).join('');
function ownerPick(f) {
  if (draft.projects.length < 2) return '';
  const own = ownersOf(draft, f);
  return `<span class="pop quiet ownerPick" title="어느 프로젝트의 파일인지"><span class="flex">${ownerDots(f)}</span><select aria-label="어느 프로젝트의 파일인지" data-owner="${f.id}"><option value="">모두</option>${projectOptions(own.length === 1 ? own[0] : '', draft.projects.map((p) => ({ ...project(p), depth: 0 })))}</select></span>`;
}
// The sign of a file, which is the picture itself for one, and where its link leads.
function fileSign(d, f) {
  const type = f.name.includes('.') ? f.name.split('.').pop().toLowerCase() : 'file',
    image = ['png', 'jpeg', 'jpg', 'webp', 'gif'].includes(type),
    opened = image || ['md', 'log', 'txt', 'csv', 'pdf', 'docx', 'hwp', 'hwpx'].includes(type);
  return {
    sign: `<span class="fileIcon ${type === 'pdf' ? 'pdf' : image ? 'img' : ''}">${image ? `<img alt="" loading="lazy" src="${fileURL(d, f, true)}">` : esc(type.slice(0, 4).toUpperCase())}</span>`,
    link: `title="${esc(f.name)}" href="${fileURL(d, f, opened)}" target="_blank" rel="noopener"`,
  };
}
// The sign and the link that opens it, with what stands below its name.
function fileName(d, f, below) {
  const { sign, link } = fileSign(d, f);
  return `${sign}<a class="grow" ${link}><span class="sm truncate strong">${esc(f.name)}</span>${below}</a>`;
}
const download1 = (d, f) => `<a class="icon small" title="원본 다운로드" href="${fileURL(d, f)}" download>${ic('download', 15)}</a>`;
const elsewhereOnly = (f) => (app.sync?.missing.includes(f.sha256) ? (f.size > app.sync.limit ? '다른 컴퓨터에만 있음' : '아직 받지 못함') : '');
// A file of the open day, with what can be done with it there.
function fileLine(d, f) {
  const about = [bytes(f.size), elsewhereOnly(f)].filter(Boolean).join(' · ') + linkInfo(f);
  return `<div class="fileline dayFile">${fileName(d, f, '')}
 <div class="fileMeta flex">${ownerPick(f)}
 <select class="kindSelect" aria-label="자료 분류" data-kind="${f.id}">${kindOptions(kindValue(draft, f), [...kindChoices(), ['+', '새 라벨…']])}</select>
 <span class="xs muted truncate" title="${esc(about)}">${esc(about)}</span></div>
 <div class="fileTools flex">${isDeck(f.name) ? icon('send', 'postDeck', 'Slack에 전송', f.id, 'small', 15) : ''}${download1(d, f)}${icon('x', 'rmfile', '첨부 해제', f.id, 'small', 15)}</div></div>`;
}
// How far a file was studied (see materials), its owners, and the day it was last studied on.
const studied = ({ f, notes }, more = []) => {
  const page = isPdf(f.name) && prefs.pdfPages?.[materialID(f).slice(0, 12)];
  return esc([page && `${page}쪽까지`, notes.length && `주석 ${notes.length}개`, elsewhereOnly(f), ...more].filter(Boolean).join(' · '));
};
function ownerTags(ids) {
  const owners = ids.map(project).filter(Boolean);
  return `<span class="owners" title="${esc(owners.map((p) => p.name).join(', '))}">${owners.map(tag).join('')}</span>`;
}
const lastDay = (d) => `<button class="link lastDay" ${attrs('day', d)} title="${long(d)} 일지 보기">${d.slice(0, 4) === dayNow().slice(0, 4) ? short(d) : long(d)}</button>`;
// Keep the date and the projects together, separate from the card's actions.
function cardDetails(day, owners, detail, actions) {
  return `<div class="cardDate">${lastDay(day)}${tree(filter).length ? ownerTags(owners) : ''}</div>
    <div class="cardActions"><span class="truncate grow" title="${detail}">${detail}</span>${actions}</div>`;
}
// A row of 자료 보관함: one file, however many days it is attached to.
function materialLine(m) {
  const { d, f, last, words } = m;
  return `<div class="fileline material">${fileName(d, f, `<span class="xs muted">${studied(m, [kindName(entry(d), f), bytes(f.size) + linkInfo(f)])}</span>${words ? `<span class="xs latest truncate">${esc(words)}</span>` : ''}`)}
 ${ownerTags(ownersOf(entry(d), f))}${lastDay(last)}${download1(d, f)}</div>`;
}
// The same on a project's page, below the top of its first page (drawCovers in pdf.js).
function materialCard(m) {
  const { d, f, last, words } = m,
    { sign, link } = fileSign(d, f),
    about = studied(m);
  return `<div class="material"><a ${link}><span class="sheet" data-sheet="${materialID(f)}">${covers.has(materialID(f)) ? `<img alt="" src="${covers.get(materialID(f))}">` : sign}</span><span class="name strong">${esc(f.name)}</span></a>
 ${cardDetails(last, ownersOf(entry(d), f), about || esc(kindName(entry(d), f)), download1(d, f))}
 ${words && `<span class="xs latest truncate" title="${esc(words)}">${esc(words)}</span>`}</div>`;
}
const listDate = (d) =>
  `<span class="miniDate"><span>${+d.slice(5, 7)}월 </span><span class="day">${+d.slice(8)}일</span><small>${d.slice(0, 4)} · ${weekday(d)}</small></span>`;
function timeline(ds) {
  return `<div class="card timeline">${ds.length ? ds.map((d) => entryLine(d)).join('') : empty('이달의 기록이 없습니다', '달력에서 날짜를 고르고 기록하세요.')}</div>`;
}
function entryLine(d, file) {
  let v = normalize(entry(d)), source = summarySource(v), row = source.outline ? 'div' : 'button';
  return `<${row} class="menuitem entryLine ${source.outline ? 'previewDay' : ''} ${d === selected ? 'on' : ''}" ${source.outline ? '' : attrs('day', d)}>${source.outline ? previewDayButton(d) : ''}${listDate(d)}<span class="grow">${previewText(source, d, 'truncate strong')}<span class="flex wrap xs muted">${v.projects.map((k) => tag(project(k))).join('')}${v.files.length ? ic('paperclip', 13) + (file ? `<span class="truncate">${esc(file)}</span>` : v.files.length) : ''}</span></span>${ic('chevron-right', 15)}</${row}>`;
}

function addTask() {
  let t = draft.tasks.at(-1);
  const fresh = !t || t.text.trim();
  if (fresh) draft.tasks.push({ text: '', done: false });
  drawTasks(true);
  if (fresh) appear($('.task:last-child'), { opacity: 0, transform: 'translateY(-6px)' }, 300);
}
function pickProjects() {
  modal(
    '프로젝트 선택',
    `<div class="stack">${tree().map((p) => isGroup(p.id) ? `<div class="choice groupName" style="--depth:${p.depth}">${dot(p)}<span class="truncate">${esc(p.name)}</span></div>` : `<label class="choice" style="--depth:${p.depth}"><input type="checkbox" data-choose="${p.id}" ${draft.projects.includes(p.id) ? 'checked' : ''}>${dot(p)}<span class="grow">${esc(p.name)}</span></label>`).join('')}<button class="menuitem accent" ${attrs('projectadd', 'pick')}>${ic('plus')}새 프로젝트</button></div>`,
    btn('취소', 'close') + btn('적용', 'picksave', '', 'primary'),
    'compact',
  );
}
const colors = [
  '#4782ea',
  '#9166d8',
  '#e89a43',
  '#17a48a',
  '#db668f',
  '#e57153',
  '#4968b2',
  '#80905e',
  '#78838c',
  '#b83b4b',
  '#c5a21c',
  '#35a3cc',
  '#5c9e3a',
  '#b455b0',
  '#96684a',
];
function editProject(id = '', select = false, parent = '', group = isGroup(id)) {
  const p = project(id),
    kind = group ? '분류' : '프로젝트',
    color = p?.color || colors[state.projects.length % colors.length],
    custom = !colors.includes(color),
    below = new Set(id ? [id, ...tree(id).map((x) => x.id)] : []);
  modal(
    p ? kind + ' 편집' : '새 ' + kind,
    `<div class="col"><label>${kind} 이름<input class="txt" id="pname" autofocus maxlength="44" value="${esc(p?.name)}" placeholder="${group ? '예) 논문' : '예) 논문 스터디'}"></label>${group ? '<p class="hint">프로젝트를 묶어 두는 폴더입니다. 날짜에는 붙지 않습니다.</p>' : ''}<label>상위 항목<select class="txt" id="pparent"><option value="">없음</option>${projectOptions(p?.parent || parent, tree().filter((x) => !below.has(x.id)))}</select></label>${group ? '' : `<div>표시 색상<div class="flex wrap palette">${colors.map((c) => `<label style="--color:${c}"><input type="radio" value="${c}" name="color" aria-label="색상 ${colors.indexOf(c) + 1}" ${color === c ? 'checked' : ''}><span>${ic('check', 16)}</span></label>`).join('')}<label class="own" style="--color:${color}" title="직접 고르기"><input type="radio" value="${color}" name="color" aria-label="직접 고른 색상" ${custom ? 'checked' : ''}><span class="swatch">${ic('check', 16)}</span><input type="color" id="pown" value="${color}" aria-label="색상 직접 고르기"></label></div></div>`}</div>`,
    (p
      ? `<button class="link danger" style="margin-right:auto" ${attrs('projectdelete', id)}>${kind} 삭제</button>`
      : '') +
      btn('취소', 'close') +
      btn('저장', select ? 'projectselect' : group ? 'groupsave' : 'projectsave', '', 'primary', id),
    'compact',
  );
  if (group) return;
  const own = $('#pown'),
    radio = $('.palette .own [type=radio]');
  own.onclick = own.oninput = () => {
    radio.checked = true;
    radio.value = own.value;
    own.parentElement.style.setProperty('--color', own.value);
  };
}
// The menu of a project, or of the free room below them. at is a button or the place of a right click.
function projectMenu(at, id = '') {
  const p = project(id),
    item = (n, t, a, red = '') => `<button class="menuitem ${red}" ${attrs(a, id)}>${ic(n, 17)}${t}</button>`;
  menu(
    at,
    p?.name || '프로젝트',
    p
      ? item('plus', '아래에 새 프로젝트', 'projectchild') +
          item('pencil', isGroup(id) ? '이름 바꾸기' : '이름·색 바꾸기', 'projectedit') +
          (siblings(id)[0] ? item('chevron-up', '위로 이동', 'projectup') : '') +
          (siblings(id)[1] ? item('chevron-down', '아래로 이동', 'projectdown') : '') +
          (p.parent ? item('corner-left-up', '맨 위로 꺼내기', 'projecttop') : '') +
          item('trash-2', '삭제', 'projectdelete', 'danger')
      : item('plus', '새 프로젝트', 'projectadd') + item('folder-plus', '새 분류', 'groupadd'),
  );
}
async function saveProjects(ps, more) {
  state = (await api('projects', { projects: ps, known: state.projects, ...more })).state;
  resetDraft();
}
// The projects right above and below one that have the same parent.
function siblings(id) {
  const list = state.projects.filter((p) => (p.parent || '') === (project(id).parent || '')),
    at = list.findIndex((p) => p.id === id);
  return [list[at - 1]?.id, list[at + 1]?.id, list[at + 2]?.id];
}
// Puts a project below a parent, in front of one that is there or at the end.
async function moveProject(id, parent, before) {
  const ps = state.projects.filter((p) => p.id !== id),
    at = ps.findIndex((p) => p.id === before);
  ps.splice(at < 0 ? ps.length : at, 0, { ...project(id), parent: parent || undefined });
  await saveProjects(ps);
  if (parent) fold(parent, false);
  closeModal();
  render();
}
function fold(id, on) {
  if (!!prefs.folded?.[id] === on) return;
  (prefs.folded ||= {})[id] = on;
  savePrefs({ folded: { [id]: on } }).catch((e) => toast(e.message, true));
}
// The days on which this is the only project. A group has no days. Versions before 1.10 could give it some.
const onlyIn = (id) => (isGroup(id) ? [] : Object.keys(state.entries).filter((d) => entry(d).projects?.join() === id));
async function projectSave(v, del, pick, group) {
  let ps = state.projects.slice(),
    p,
    more;
  if (del) {
    // Only what the dialog told of is deleted, so nothing may have changed since. The open day can lack what another
    // window added to it.
    if ($('#withDays')?.checked) more = { rev: $('#withDays').value, left: emptied(onlyIn(v), Object.entries(state.entries)) };
    const up = project(v).parent;
    ps = ps.filter((p) => p.id !== v).map((p) => (p.parent === v ? { ...p, parent: up } : p));
  } else {
    const name = $('#pname').value.trim();
    if (!name || ps.some((p) => p.id !== v && p.name === name))
      throw Error('중복되지 않는 이름을 입력하세요.');
    p = { id: v || (group ? 'group-' : 'p') + uid(), name, color: $('input[name=color]:checked')?.value || '#78838c' };
    if ($('#pparent').value) p.parent = $('#pparent').value;
    if (v) ps = ps.map((x) => (x.id === v ? p : x));
    else ps.push(p);
  }
  await saveProjects(ps, more);
  if (del && filter === v) filter = '';
  if (p?.parent) fold(p.parent, false);
  closeModal();
  if (pick) {
    draft.projects.push(p.id);
    version++;
    await saveNow();
  } else if (p && !v) toast(`‘${p.name}’ ${group ? '분류를' : '프로젝트를'} 만들었습니다.`);
  render();
}
function openSearch() {
  modal(
    '검색',
    `<div class="searchBox flex">${ic('search')}<input id="search" aria-label="일지 검색" placeholder="내용, 주석, 할 일, 강의, 파일 이름" autofocus></div><div id="found" class="stack"></div>`,
  );
  searchResults('');
}
function searchResults(q) {
  q = q.trim().toLowerCase();
  const matches = writtenDays()
    .sort()
    .reverse()
    .filter((d) => {
      let v = normalize(entry(d));
      return [
        d,
        ...dayTexts(v).map((t) => t.text),
        ...notesIn(d, v).flatMap((n) => [n.label, n.text, n.comment]),
        ...outlinesIn(v).map((p) => p.text),
        ...v.tasks.map((x) => x.text),
        ...v.lectures.flatMap((l) => [l.title, l.url, l.progress]),
        ...v.files.map((x) => x.name),
        ...v.projects.map((x) => project(x)?.name),
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  $('#found').innerHTML =
    `<p class="hint" style="padding:14px 5px">${q ? '검색 결과 ' + matches.length + '건' : '최근 기록'}</p>` +
    (matches
      .slice(0, 100)
      .map((d) => entryLine(d, q && normalize(entry(d)).files.find((f) => f.name.toLowerCase().includes(q))?.name))
      .join('') || empty('찾는 일지가 없습니다'));
}
function dayMenu(button) {
  const item = (n, t, a, red = '') =>
    `<button class="menuitem ${red}" data-a="${a}">${ic(n, 17)}${t}</button>`;
  menu(
    button,
    long(selected),
    item('notebook-text', '주간 보고서 보기', 'week') +
      item('list', '일지 템플릿', 'sections') +
      item('copy', '일지 텍스트 복사', 'daycopy') +
      item('users', '공동 공간에 공유', 'shareDay') +
      item('send', 'Notion으로 내보내기', 'daynotion') +
      item('trash-2', '이날의 일지 삭제', 'daydelete', 'danger'),
  );
}
// From a project's page files go to today and into that project.
const takingDay = () => (view === 'project' ? dayNow() : selected);
async function uploads(fs, deck = false) {
  if (!fs.length) return;
  const files = [...fs],
    d = takingDay(),
    into = view === 'project' ? filterTag() : '';
  await run(
    async () => {
      let i = 0,
        linked = 0,
        dupes = 0,
        sent = 0,
        already = 0;
      const sc = app.slack || {};
      try {
        for (let f of files) {
          if (f.size > 2147483648) throw Error('파일당 최대 크기는 2 GB입니다. ' + f.name);
          if (deck && !isDeck(f.name)) throw Error('발표용 파일은 PPT와 PPTX만 가능합니다.');
          let fresh = blank(entry(d));
          const r = await api('upload', {}, f, {
            date: d,
            name: f.name,
            kind: deck ? 'note' : uploadKind || guess(f.name),
          });
          state = r.state;
          let latest = r.added;
          if (latest) {
            i++;
            if (fileUses(latest) > 1) linked++;
          } else {
            dupes++;
          }
          const owned = normalize(entry(d));
          if (into) {
            const held = latest || owned.files.find((x) => x.name === f.name && x.size === f.size);
            if (held) joinProject(owned, held, into, !!latest);
          } else {
            if (fresh && filterTag()) owned.projects.push(filter);
            if (latest) ownByFilter(owned, latest);
          }
          if (!sameDay(owned, entry(d))) state = (await api('save', { date: d, entry: owned, base: entry(d) })).state;
          if (isDeck(f.name) && eligibleSlack(d, deck)) {
            if (!latest) {
              toast('이미 첨부된 PPT입니다. 보내려면 파일 옆의 전송 버튼을 이용하세요.', true);
            } else if (!sc.hasToken)
              toast('PPT는 저장했습니다. Slack을 연결한 뒤 전송 버튼을 누르세요.', true);
            else
              try {
                const result = await slackSend(d, latest, true, deck);
                if (result.sent) sent++;
                else already++;
              } catch (e) {
                toast('파일은 개인 일지에 저장했습니다. ' + e.message, true);
              }
          }
        }
      } finally {
        justAttached = d;
        resetDraft();
        render();
        if (i || dupes)
          toast(
            [
              i ? '첨부 ' + i + '개' : '',
              linked ? '원본 재사용 ' + linked + '개' : '',
              dupes ? '이미 첨부됨 ' + dupes + '개' : '',
              sent ? 'Slack 전송 ' + sent + '개' : '',
              already ? 'Slack 중복 전송 생략 ' + already + '개' : '',
            ]
              .filter(Boolean)
              .join(' · '),
          );
      }
    },
    files.some((f) => isDeck(f.name) && eligibleSlack(d, deck) && app.slack.hasToken)
      ? '개인 일지에 저장하고 Slack으로 보냅니다.'
      : '원본 파일을 저장하고 있습니다.',
  );
}
async function copyText(s) {
  try {
    await navigator.clipboard.writeText(s);
    toast('클립보드에 복사했습니다.');
  } catch {
    modal('텍스트 복사', `<textarea class="txt longtext" id="copybox" readonly>${esc(s)}</textarea>`);
    $('#copybox').select();
  }
}
// data is text, or the bytes of a PDF.
function download(name, data) {
  if (native) return saveToDownloads(...(typeof data === 'string' ? [{ title: name, text: data }] : [null, data, { name }]));
  let u = URL.createObjectURL(new Blob([data], { type: typeof data === 'string' ? 'text/markdown;charset=utf-8' : 'application/pdf' }));
  let a = document.createElement('a');
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 15000);
}
function jump() {
  modal(
    '날짜로 이동',
    `<input class="txt" type="date" id="jump" value="${selected}" min="1000-01-01" max="9999-12-31">`,
    btn('취소', 'close') + btn('이동', 'jumpto', '', 'primary'),
    'compact',
  );
}
// From this width on, the sidebar stands beside the page. See app.css.
const sideInline = matchMedia('(min-width: 1000px)');
// Over the page, the open sidebar has the keyboard. It comes before its button in the page.
let beforeSide = null;
function toggleSide() {
  if (sideInline.matches) document.body.classList.toggle('noSide');
  else if (document.body.classList.toggle('sideOpen')) {
    beforeSide = document.activeElement;
    $('#side button').focus();
  } else beforeSide?.focus({ preventScroll: true });
}
// The key and the menu bar search in what is on the screen.
function search() {
  if (view !== 'spaces' || !team || !roomNow()) run(() => openSearch());
  else if (!$('#overlay .modal')) roomSearch();
}
async function action(a, v, el) {
  switch (a) {
    case 'sidebar':
      toggleSide();
      break;
    case 'view':
      if (v === 'spaces') {
        visitSpaces();
        break;
      }
      // ‘연구 일지’ is the calendar of everything.
      if (v === 'home' && filter) filter = '';
      goView(v);
      break;
    case 'tagfilter':
      draft.projects.push(filter);
      mark();
      await saveNow();
      drawBook();
      break;
    case 'title':
      titleMenu(el, v);
      break;
    case 'titlesave':
      await saveTitle(v, $('#titleText').value);
      break;
    case 'partoff':
      await partOff(v);
      break;
    case 'addsection':
      addSectionMenu(el);
      break;
    case 'parton':
      await partOn(v);
      break;
    case 'sectionnew':
      await newSection($('#newSection').value);
      break;
    case 'labelsave': {
      const name = $('#labelName').value.trim(),
        f = draft.files.find((x) => x.id === v);
      if (!name) throw Error('라벨 이름을 입력해 주세요.');
      setKind(f, Object.keys(kinds).find((k) => kinds[k] === name) || 'label:' + name);
      closeModal();
      mark();
      await saveNow();
      drawBook();
      $(`#book [data-kind="${v}"]`).focus();
      break;
    }
    case 'sections':
    case 'sectiontab':
    case 'templateadd':
    case 'templatedrop':
    case 'sectionup':
    case 'sectiondown':
    case 'sectiondrop':
    case 'sectionadd':
    case 'sectionreset':
    case 'sectionssave':
      await sectionsAction(a, v);
      break;
    case 'settings':
      if (!settingsOpen()) goView(lastSetting);
      break;
    case 'leaveSettings':
      goView(lastView);
      break;
    case 'filter':
      filter = v;
      if (v) return openProject();
      if (view === 'project' || view === 'spaces' || settingsOpen()) view = 'home';
      render();
      break;
    case 'openproject':
      filter = v;
      openProject('');
      break;
    case 'projectpage':
      openProject(v, true);
      break;
    case 'mode':
      mode = v;
      refreshCalendar();
      break;
    case 'month': {
      let x = plusMonth(month, +v);
      if (!/^\d{4}-\d\d$/.test(x)) return;
      month = x;
      if (view === 'project') return drawOverview();
      selected = month + '-01';
      resetDraft();
      moveDay(render, '#book');
      break;
    }
    case 'day':
      goDate(v, el?.closest('#board, #study'));
      break;
    case 'dayby':
      if (view === 'home' || view === 'assistant') goDate(offset(selected, +v), true);
      break;
    case 'shortcuts':
      if (view !== 'keys') goView('keys');
      break;
    case 'today':
      goDate(dayNow(), el?.closest('#board, #study'));
      break;
    case 'jump':
      jump();
      break;
    case 'jumpto':
      if ($('#jump').checkValidity()) goDate($('#jump').value);
      break;
    case 'search':
      openSearch();
      break;
    case 'retry':
      showStatus();
      break;
    case 'taskadd':
      addTask();
      break;
    case 'taskremove':
      draft.tasks.splice(+v, 1);
      await vanish(el.closest('.task'), { opacity: 0, transform: 'translateX(-8px)' });
      drawTasks();
      mark();
      break;
    case 'todos':
      todoMenu(el);
      break;
    case 'daymenu':
      dayMenu(el);
      break;
    case 'week':
      reportKind = 'weekly';
      goView('reports');
      break;
    case 'dayreport':
      if (blank(entry(selected))) {
        toast('먼저 일지를 작성해 주세요.');
        return;
      }
      reportStart = reportEnd = selected;
      reportKind = 'full';
      filter = '';
      view = 'reports';
      render();
      break;
    case 'daycopy':
      closeModal();
      await copyText(dailyText(selected));
      break;
    case 'daydelete': {
      const notes = notesIn(selected, draft).length;
      confirmBox(
        '일지를 삭제할까요?',
        long(selected) +
          '의 기록과 첨부 연결을 삭제합니다.' +
          (notes ? ` 논문에 쓴 주석 ${notes}개와 그 논문은 남깁니다.` : '') +
          ' 다른 날에 연결되지 않은 앱 내 원본도 삭제합니다. 이 작업은 되돌릴 수 없습니다.',
        'clearentry',
      );
      break;
    }
    case 'clearentry':
      draft = emptied([selected], journalDays())[selected];
      version++;
      await saveNow();
      closeModal();
      drawBook();
      break;
    case 'pickprojects':
      pickProjects();
      break;
    case 'picksave':
      draft.projects = $$('[data-choose]:checked').map((c) => c.dataset.choose);
      closeModal();
      mark();
      drawBook();
      break;
    case 'projectedit':
      editProject(v);
      break;
    case 'projectadd':
      editProject('', v === 'pick');
      break;
    case 'projectchild':
      editProject('', false, v);
      break;
    case 'groupadd':
      editProject('', false, '', true);
      break;
    case 'projectmenu':
      projectMenu(el, v);
      break;
    case 'projecttop':
      await moveProject(v, '');
      break;
    case 'projectup':
    case 'projectdown':
      await moveProject(v, project(v).parent, siblings(v)[a === 'projectup' ? 0 : 2]);
      break;
    case 'projectdelete': {
      await saveNow();
      const days = Object.values(state.entries).filter((x) => x.projects?.includes(v)).length,
        own = onlyIn(v).length;
      confirmBox(
        isGroup(v) ? '분류 삭제' : '프로젝트 삭제',
        (isGroup(v)
          ? project(v).name + ' 분류를 삭제합니다. 일지는 바뀌지 않습니다.'
          : `${project(v).name} 태그를 모든 날짜에서 제거합니다. 일지 내용과 첨부파일은 ${own ? '아래에서 고를 때만 지웁니다' : '유지됩니다'}.`) +
          (tree(v).length ? ' 그 아래 프로젝트는 한 단계 위로 옮깁니다.' : ''),
        'projectremove',
        '삭제',
        v,
      );
      if (!own) break;
      $('#overlay .detail').insertAdjacentHTML(
        'afterend',
        `<label class="choice withDays"><input type="checkbox" id="withDays" value="${state.rev}"><span class="grow"><b>일지 ${own}일도 함께 삭제</b><small>이 프로젝트만 붙은 날의 기록과 첨부파일을 지웁니다. ${days > own ? `다른 프로젝트도 붙은 ${days - own}일, ` : ''}논문에 쓴 주석과 그 논문은 남깁니다. 되돌릴 수 없습니다.</small></span></label>`,
      );
      $('#withDays').onchange = (e) => ($('#overlay .warn').textContent = e.target.checked ? `일지 ${own}일과 함께 삭제` : '삭제');
      break;
    }
    case 'projectsave':
    case 'projectremove':
    case 'projectselect':
    case 'groupsave':
      await projectSave(v, a === 'projectremove', a === 'projectselect', a === 'groupsave');
      break;

    case 'notedrop':
      dropNote(v);
      await saveNow();
      closeModal();
      break;
    case 'talkdrop':
      confirmBox('대화를 삭제할까요?', '질문과 답변을 삭제합니다. 동기화하는 다른 컴퓨터에서도 지워집니다. 주석에 저장한 답변은 남습니다. 이 작업은 되돌릴 수 없습니다.', 'talkdropped', '삭제', v);
      break;
    case 'talkdropped':
      await dropTalk(v);
      closeModal();
      break;
    case 'rmfile':
      confirmUnbind(v);
      break;
    case 'unbind':
      await unbindFile(v);
      break;
    default:
      if (
        !(await otherActions(a, v, el)) &&
        !(await extraActions(a, v, el)) &&
        !(await spaceActions(a, v, el)) &&
        !(await syncActions(a, v))
      )
        await connectActions(a, v, el);
  }
}
// In the desktop app, links and attachments open in the system's own programs.
const native = navigator.userAgent.includes('DayfolioApp');
// How the app's own window changes the size of its page. A browser has its own buttons for that.
const scaleWindow = window.webkit?.messageHandlers?.zoom
  ? (z) => webkit.messageHandlers.zoom.postMessage(z)
  : native && window.chrome?.webview
    ? (z) => chrome.webview.postMessage('zoom:' + Math.round(z * 100))
    : null;
let zoomTimer = 0;
function saveZoom() {
  clearTimeout(zoomTimer);
  zoomTimer = 0;
  return savePrefs({ zoom: prefs.zoom }).catch((e) => toast(e.message, true));
}
function setZoom(z) {
  prefs.zoom = Math.round(Math.min(Math.max(z, 0.5), 2) * 10) / 10;
  scaleWindow(prefs.zoom);
  $$('.zoomNow').forEach((e) => (e.textContent = Math.round(prefs.zoom * 100) + '%'));
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(saveZoom, 500);
}
const zoomBy = (step) => setZoom(step ? (prefs.zoom || 1) + step / 10 : 1);
const zoomSteps = { zoomOut: -1, zoomReset: 0, zoomIn: 1 };
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-zoom]');
  if (b) zoomBy(+b.dataset.zoom);
});
document.addEventListener(
  'wheel',
  (e) => {
    if (!scaleWindow || !e.ctrlKey || app.os === 'darwin') return;
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1 : -1);
  },
  { passive: false },
);
// Every key that can be changed: the action, its name and its usual key. A key is written as 'mod alt shift K', where
// mod is ⌘ or Ctrl, and only what differs from here is kept, in prefs.keys.
const shortcutGroups = [
  [
    '이동',
    [
      ['prev', '이전 (논문은 앞쪽, 일지는 전날)', '['],
      ['next', '다음 (논문은 뒤쪽, 일지는 다음 날)', ']'],
      ['tabLeft', '왼쪽 탭', 'shift ArrowLeft'],
      ['tabRight', '오른쪽 탭', 'shift ArrowRight'],
      ['projectUp', '위 프로젝트', 'shift ArrowUp'],
      ['projectDown', '아래 프로젝트', 'shift ArrowDown'],
      ['today', '오늘', 'mod T'],
      ['dayby:-1', '전날', 'mod alt ArrowLeft'],
      ['dayby:1', '다음 날', 'mod alt ArrowRight'],
    ],
  ],
  [
    '화면',
    [
      ['view:home', '연구 일지', 'mod 1'],
      ['view:assistant', '연구 도우미', 'mod 2'],
      ['view:archive', '자료 보관함', 'mod 3'],
      ['view:stats', '연구 통계', 'mod 4'],
      ['view:reports', '보고서', 'mod 5'],
      ['view:spaces', '공동 공간', 'mod 6'],
      ['sidebar', '왼쪽 사이드바 접고 펼치기', 'mod B'],
      ['readerSide', '논문 오른쪽 패널 접고 펼치기', 'L'],
      ['zoomIn', '화면 크게', 'mod +'],
      ['zoomOut', '화면 작게', 'mod -'],
      ['zoomReset', '원래 크기', 'mod 0'],
    ],
  ],
  [
    '작업',
    [
      ['search', '검색', 'mod K'],
      ['save', '바로 저장', 'mod S'],
      ['todos', '남은 할 일', 'mod shift T'],
      ['projectadd', '새 프로젝트', 'mod shift N'],
      ['settings', '설정', 'mod ,'],
      ['shortcuts', '단축키', 'mod /'],
    ],
  ],
  [
    '논문에서 고른 문장',
    [
      ['sel:box', '상자', 'B'],
      ['sel:strike', '취소선', 'S'],
      ['sel:mark', '형광펜', 'H'],
      ['sel:hide', '가리기', 'X'],
      ['sel:ask', '질문', 'A'],
      ['sel:korean', '번역', 'T'],
      ['sel:quote', '인용', 'Q'],
      ['sel:outline', '목차표에 넣기', 'O'],
    ],
  ],
];
const shortcuts = shortcutGroups.flatMap(([, list]) => list);
const keyFor = (id) => prefs.keys?.[id] ?? shortcuts.find((s) => s[0] === id)[2];
// Pane keys stay in the page so editor emphasis can keep its key. Other commands use the macOS menu bar.
const inMenu = (id) => !/^(sel:|prev$|next$|tab|project(Up|Down)$|search$|save$|sidebar$|readerSide$)/.test(id);
const codeKeys = { BracketLeft: '[', BracketRight: ']', Slash: '/', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", Backslash: '\\', Backquote: '`', Minus: '-', Equal: '=', NumpadAdd: '+', NumpadSubtract: '-' };
function keyOf(e) {
  const mod = e.metaKey || e.ctrlKey;
  // By the key's place, since Hangul and Shift change the letter.
  // The number pad has arrows as well, while Num Lock is off.
  let key = codeKeys[e.code] ?? (/^Numpad\d/.test(e.code) ? e.key : e.code.replace(/^(Key|Digit)(?=.$)/, '')),
    shift = e.shiftKey;
  // Larger goes by the sign: + and = are one key, with or without Shift.
  if (mod && (e.key === '+' || e.key === '=')) (key = '+'), (shift = false);
  return [mod && 'mod', e.altKey && 'alt', shift && 'shift', key].filter(Boolean).join(' ');
}
// The action of a key press. A key that was chosen wins over a usual one.
function keyed(e) {
  const key = keyOf(e);
  return (shortcuts.find(([id]) => prefs.keys?.[id] === key) || shortcuts.find(([id]) => keyFor(id) === key))?.[0]
    || (key === 'mod L' && keyFor('readerSide') === 'L' ? 'readerSide' : undefined);
}
// A key without ⌘ or Ctrl belongs to what is typed into or moved by arrows, to what lies over the page, and with
// Shift and an arrow to a selection.
const freeKey = (e) =>
  !e.defaultPrevented &&
  !picker &&
  !$('#overlay .modal, .drawModal') &&
  !(e.shiftKey && e.code.startsWith('Arrow') && !getSelection().isCollapsed) &&
  !e.target.closest?.('input:not([type=checkbox]), textarea, select, md-text, [contenteditable], .grip, [role=slider], [role=listbox], [role=menu], [role=radiogroup]');
function keyParts(keys) {
  if (!keys) return [];
  const mac = app.os === 'darwin',
    names = mac ? { mod: '⌘', alt: '⌥', shift: '⇧' } : { mod: 'Ctrl', alt: 'Alt', shift: 'Shift' },
    all = keys.split(' '),
    key = all.pop();
  return [
    ...(mac ? ['alt', 'shift', 'mod'] : ['mod', 'alt', 'shift']).filter((m) => all.includes(m)).map((m) => names[m]),
    { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', '-': '−' }[key] || key,
  ];
}
const keyText = (id) => keyParts(keyFor(id)).join(' ');
// The menu bar of the macOS window shows and uses the same keys. A key without ⌘ is the page's alone, and while a new
// key is recorded the menu holds none.
function tellMenu(recording) {
  const arrows = { ArrowLeft: '\uF702', ArrowRight: '\uF703', ArrowUp: '\uF700', ArrowDown: '\uF701' };
  const equivalent = (id) => {
    const all = recording ? [] : keyFor(id).split(' '),
      key = all.pop();
    return all.includes('mod') ? [...all, arrows[key] || key.toLowerCase()].join(' ') : '';
  };
  window.webkit?.messageHandlers?.keys?.postMessage(Object.fromEntries(shortcuts.filter(([id]) => inMenu(id)).map(([id]) => [id, equivalent(id)])));
}
// Does an action for its key. Nothing is returned when the key is not the page's to take.
function runKey(id, e) {
  const mod = e.metaKey || e.ctrlKey,
    step = /Left|Up|prev/.test(id) ? -1 : 1;
  if (id.startsWith('sel:') || (!mod && !freeKey(e)) || (mod && native && app.os === 'darwin' && inMenu(id))) return;
  if (e.defaultPrevented && (id === 'sidebar' || id === 'readerSide')) return;
  // Emphasis belongs to the editor even when the sidebar uses the same key.
  if (id === 'sidebar' && keyOf(e) === 'mod B' && e.target.closest?.('input, textarea, select, md-text, [contenteditable]')) return;
  if (id === 'readerSide' && !$('#pdfReader')) return;
  if (id in zoomSteps && !scaleWindow) return;
  if (id === 'search') search();
  else if (id === 'save') {
    if (view === 'spaces') toast('공동 기록은 공유 버튼으로 게시하세요.');
    else run(() => toast('저장했습니다.'));
  } else if (id === 'prev' || id === 'next') menuAction('dayby:' + step);
  else if (id === 'tabLeft' || id === 'tabRight') {
    if (!onProject()) menuAction('dayby:' + step);
    else if ((view === 'home') === step < 0) menuAction('projectpage:' + (step < 0 ? '' : 'calendar'));
  }
  else if (id === 'projectUp' || id === 'projectDown') {
    if ($('#overlay .modal')) return;
    // As the rows stand in the sidebar, without the folded ones.
    const rows = $$('#side .projnav').filter((b) => !b.closest('.prjSub[hidden]')),
      at = rows.findIndex((b) => b.matches('.sel'));
    rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : at + step]?.click();
  } else menuAction(id);
  return true;
}

// The edges between columns. A drag or the arrow keys move them, a double click gives the usual width back.
const grip = '<div class="grip" role="separator" aria-orientation="vertical" tabindex="0" aria-label="너비 조절"></div>';
function edge(el) {
  const desk = $('#desk').clientWidth;
  if (el.id === 'sideGrip') return { key: 'side', column: $('#side'), way: 1, least: 180, most: 400 };
  if (el.matches('.pinGrip'))
    return { key: el.closest('#pdfReader.cover') ? 'pinnedLow' : 'pinned', column: el.parentElement, way: 1, least: 90, most: el.closest('.paperAsk').offsetHeight * 0.6, size: 'offsetHeight', at: 'clientY' };
  if (el.matches('.low')) return { key: 'sheet', column: el.parentElement, way: -1, least: 230, most: $('#pdfReader').offsetHeight - 210, size: 'offsetHeight', at: 'clientY' };
  if (el.closest('#pdfReader')) return { key: 'notes', column: $('#main'), way: -1, least: 320, most: desk - 380 };
  const home = el.parentElement;
  return desk >= 900
    ? { key: 'book', column: home.lastElementChild, way: -1, least: 340, most: desk - 370 }
    : { key: home.matches('.aiHome') ? 'ai' : 'board', column: home.firstElementChild, way: 1, least: 220, most: desk - 390 };
}
// The width for screen readers, which read it on focus and after a key.
function tellWidth(el) {
  const { column, least, most, size = 'offsetWidth' } = edge(el);
  el.ariaValueMin = Math.round(least);
  el.ariaValueMax = Math.round(most);
  el.ariaValueNow = Math.round(column[size]);
}
document.addEventListener('focusin', (e) => e.target.matches?.('.grip') && tellWidth(e.target));
function setSize(key, width) {
  (prefs.sizes ||= {})[key] = width;
  document.body.style.setProperty('--' + key, width ? width + 'px' : '');
  if (key === 'notes') pdfPlace();
  fitBoard();
}
const saveSize = (key, width = prefs.sizes[key]) => savePrefs({ sizes: { [key]: width } }).catch((e) => toast(e.message, true));
const between = (x, least, most) => Math.round(Math.max(least, Math.min(x, most)));
function pullEdge(e) {
  const el = e.target.closest('.grip');
  if (!el || e.button) return;
  e.preventDefault();
  const { key, column, way, least, most, size = 'offsetWidth', at = 'clientX' } = edge(el),
    from = e[at],
    width = column[size];
  let to; // `prefs` can be replaced during the drag, by the answer to an earlier change
  el.setPointerCapture(e.pointerId || 1);
  document.body.classList.add('resizing');
  el.onpointermove = (e) => {
    if (to || Math.abs(e[at] - from) > 2) setSize(key, (to = between(width + way * (e[at] - from), least, most)));
  };
  el.onlostpointercapture = () => {
    el.onpointermove = el.onlostpointercapture = null;
    document.body.classList.remove('resizing');
    if (!to) return;
    saveSize(key, to);
    if (view === 'home') fitBoard();
  };
}
document.addEventListener('pointerdown', pullEdge);
// WebKit reports the first press after a project was dragged only as this one, of the mouse, whose id is 1.
document.addEventListener('mousedown', pullEdge);
document.addEventListener('dblclick', (e) => {
  const el = e.target.closest('.grip');
  if (!el) return;
  const { key } = edge(el);
  setSize(key, 0);
  saveSize(key);
});
// The menu bar of the macOS window calls this.
window.menuAction = (a) => {
  if (a in zoomSteps) return zoomBy(zoomSteps[a]);
  if (locked || $('#overlay .modal')) return;
  // Typing goes on when the sidebar beside the page comes or goes.
  if (a === 'sidebar') toggleSide();
  else if (a === 'readerSide') toggleReaderSide();
  else if (a === 'search') search();
  else {
    const [name, v = ''] = a.split(':');
    run(() => action(name, v, $(`#bar [data-a=${name}]`)));
  }
};
// A dialog closes when a click begins beside it, and not when text selected in it ends there. On macOS
// the top of the window is its title bar, also over a dialog.
let beside = false;
document.addEventListener('mousedown', (e) => {
  const onBar = native && app?.os === 'darwin' && e.clientY < $('#bar').offsetHeight && !$('#overlay .menu');
  beside = e.target.classList.contains('veil') && !onBar;
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-a]'),
    arrow = e.target.closest('[data-fold]');
  if (locked) return;
  if (arrow) {
    const open = arrow.getAttribute('aria-expanded') === 'false';
    arrow.setAttribute('aria-expanded', open);
    arrow.closest('.prjNode').querySelector('.prjSub').hidden = !open;
    $('#side').put = ''; // it no longer is what was put there
    fold(arrow.dataset.fold, !open);
    return;
  }
  if (!e.target.closest('#side, [data-a=sidebar]')) document.body.classList.remove('sideOpen');
  if ((beside && e.target.classList.contains('veil') && !$('#postText')) || b?.dataset.a === 'close') {
    closeModal();
    return;
  }
  const folding = e.target.closest('.dayFiles summary');
  if (folding) {
    // The click has not opened or closed it yet.
    prefs.dayFiles = !folding.parentNode.open;
    justAttached = '';
    savePrefs({ dayFiles: prefs.dayFiles }).catch((x) => toast(x.message, true));
    return;
  }
  if (!b) return;
  let { a, v = '' } = b.dataset;
  if (a === 'deck') {
    $('#decks').click();
    return;
  }
  if (a === 'previewOutline') return showOutline(v, b.dataset.day);
  if (a === 'outline') return showOutline(lastOutline(filterTag()));
  if (a === 'newOutline') return createOutline(filterTag());
  if (a === 'importOutline') return importOutline(filterTag());
  if (a === 'upload') {
    uploadKind = v;
    $('#files').click();
    return;
  }
  if (a === 'textfile') {
    $('#logfile').click();
    return;
  }
  if (a === 'restore') {
    $('#zip').click();
    return;
  }
  let msg = {
    savePost: '공동 공간에 올리고 있습니다. 큰 파일은 몇 분 걸릴 수 있습니다.',
    roomDownload: '자료를 받고 있습니다.',
    sendDeck: 'Slack에 전송합니다.',
    testNotion: 'Notion 읽기 권한을 확인합니다.',
    joinHub: '서버에 연결합니다.',
    enableRelay: '설정한 외부 주소로 연결을 확인합니다.',
    refreshSpace: '공동 공간을 불러옵니다.',
    applyUpdate: '새 버전을 내려받아 설치하고 있습니다.',
    savelocal: 'ZIP을 만들고 있습니다.',
    saveserver: '백업을 저장하고 서버로 전송합니다.',
    pull: '서버에서 초안을 확인하고 있습니다.',
    fetchgit: 'Git 기록을 찾고 있습니다.',
    attachremote: '서버 파일을 가져옵니다.',
    fetchremote: '서버 파일을 읽고 있습니다.',
    notionget: 'Notion 페이지를 읽고 있습니다.',
    notionpost: 'Notion에 새 페이지를 만듭니다.',
    restoreok: '백업을 확인하고 복원합니다.',
  }[a];
  run(() => action(a, v, b), msg);
});
document.addEventListener('input', (e) => {
  let t = e.target;
  if (t.matches(textBoxes)) {
    setText(draft, boxKey(t), t.value);
    if (filterTag() && blank(entry(selected)) && !draft.projects.length) {
      draft.projects = [filter];
      $('#book .projectLine').insertAdjacentHTML('afterbegin', projectChip(filter));
    }
    mark();
  } else if (t.dataset.task !== undefined) {
    let i = +t.dataset.task;
    draft.tasks[i] ??= { text: '', done: false };
    draft.tasks[i].text = t.value;
    mark();
  } else if (t.id === 'search') searchResults(t.value);
  else if (t.id === 'aq') {
    query = t.value;
    drawArchive();
  } else if (t.id === 'reportText') keepReport(t.value);
});
document.addEventListener('change', (e) => {
  let t = e.target;
  if (t.dataset.check !== undefined) {
    let i = +t.dataset.check;
    if (!draft.tasks[i]?.text?.trim()) {
      t.checked = false;
      $$('.taskinput')[i].focus();
      return;
    }
    draft.tasks[i].done = t.checked;
    t.closest('.task').classList.toggle('done', t.checked);
    appear(t, { transform: 'scale(.7)' }, 450, lively);
    mark();
  }
  if (t.dataset.todo) {
    t.closest('.todo').classList.toggle('done', t.checked);
    run(() =>
      checkTodo(JSON.parse(t.dataset.todo), t.checked).then(() => view === 'reports' && reportBody()).catch((e) => {
        todoMenu($('#todoBtn'));
        throw e;
      }),
    );
  }
  if (t.dataset.kind) {
    let f = draft.files.find((x) => x.id === t.dataset.kind);
    if (f && t.value === '+') {
      t.value = kindValue(draft, f);
      menu(t, '새 라벨', '<label>라벨 이름<input class="txt" id="labelName" autofocus maxlength="40"></label>', btn('적용', 'labelsave', '', 'primary', f.id));
    } else if (f) {
      setKind(f, t.value);
      mark();
    }
  }
  if (t.dataset.owner) {
    setOwner(draft, draft.files.find((x) => x.id === t.dataset.owner), t.value);
    mark();
    t.previousElementSibling.innerHTML = ownerDots(draft.files.find((x) => x.id === t.dataset.owner));
  }
  if (t.id === 'dayTemplate') {
    setTemplate(draft, t.value);
    mark();
    drawBook();
    $('#dayTemplate').focus();
  }
  if (t.id === 'updateCheck')
    savePrefs({ noUpdateCheck: !t.checked }).catch((e) => toast(e.message, true));
  if (t.id === 'decks') {
    uploads([...t.files], true);
    t.value = '';
  }
  if (t.id === 'files') {
    uploads([...t.files]);
    t.value = '';
  }
  if (t.id === 'rangeStart' || t.id === 'rangeEnd') {
    if (!t.value || !t.checkValidity()) return;
    if (t.id === 'rangeStart') reportStart = t.value;
    else reportEnd = t.value;
    reportBody();
  }
  if (t.id === 'onlyProject') {
    filter = t.value;
    if (view === 'stats') return render();
    drawSide();
    header();
    reportBody();
  }
  if (t.id === 'logfile' && t.files.length) {
    let fs = [...t.files];
    t.value = '';
    run(() => importTextFiles(fs), '선택한 파일을 읽고 있습니다.');
  }
  if (t.id === 'zip' && t.files.length) {
    restoreFile = t.files[0];
    t.value = '';
    run(async () => {
      // The restore replaces what is there now and nothing that arrives while the question is open.
      restoreRev = (await api('inbox')).rev;
      confirmBox(
        '이 백업으로 복원할까요?',
        restoreFile.name +
          ' 파일로 모든 일지와 프로젝트를 교체합니다. 복원 직전의 자료는 별도 ZIP으로 보관합니다.',
        'restoreok',
        '복원하기',
      );
    });
  }
});
document.addEventListener('keydown', (e) => {
  const pull = !e.metaKey && !e.ctrlKey && e.target.matches?.('.grip') && { ArrowLeft: -16, ArrowUp: -16, ArrowRight: 16, ArrowDown: 16 }[e.key];
  if (pull) {
    e.preventDefault();
    const { key, column, way, least, most, size = 'offsetWidth' } = edge(e.target);
    setSize(key, between(column[size] + way * pull, least, most));
    tellWidth(e.target);
    saveSize(key);
    return;
  }
  // Safari reports the Enter that ends Hangul composition only through keyCode 229.
  // Both keys together belong to the menu bar of macOS.
  if (e.isComposing || e.keyCode === 229 || locked || (e.metaKey && e.ctrlKey)) return;
  if (keyOf(e) === 'mod P') {
    // Only a report has a printed form.
    e.preventDefault();
    if (view === 'reports' && !$('#overlay .modal')) $('[data-a=print]').click();
    return;
  }
  // The browser's own dialog for saving a page never comes, whichever key saves now.
  if (keyOf(e) === 'mod S') e.preventDefault();
  const act = keyed(e);
  if (act && runKey(act, e)) {
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape') {
    // A post being written is closed only with its own button, as with a click outside.
    if ($('#postText')) return;
    if ($('#overlay .modal')) closeModal();
    else if ($('.sideOpen')) toggleSide();
  }
  if (e.key === 'Enter' && e.target.closest('.taskinput') && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    addTask();
  }
  if (e.key === 'Enter' && e.target.matches('#pname,#jump,#titleText,#newSection,#templateName,#labelName,#signPassAgain,#newPassAgain')) {
    $('.modalFoot .primary')?.click();
  }
  if (e.key === 'Enter' && e.target.id === 'search' && !e.isComposing && e.keyCode !== 229) $('#found .menuitem')?.click();
  if (e.key === 'Enter' && e.target.matches('#loginName,#loginPass')) $('[data-a="login"]').click();
});
// A project dragged onto the middle of another one goes below it, onto an edge of its row before or after it,
// and into the free room to the end of the top.
let dragged = '';
function dropPlace(e) {
  const area = e.target.closest('.prjArea');
  if (!area) return;
  const row = $$('.prjRow').find((r) => {
    const box = r.getBoundingClientRect();
    return box.height && e.clientY >= box.top && e.clientY < box.bottom;
  });
  if (!row) return { el: area, cls: 'dropInto', parent: '' };
  const to = row.dataset.project,
    box = row.getBoundingClientRect(),
    part = (e.clientY - box.top) / box.height,
    under = (parent) => state.projects.filter((p) => (p.parent || '') === parent && p.id !== dragged).map((p) => p.id);
  if (to === dragged || tree(dragged).some((p) => p.id === to)) return;
  const own = project(to).parent || '',
    list = under(own);
  if (part < 0.3) return { el: row, cls: 'dropBefore', parent: own, before: to };
  if (part < 0.7) return { el: row, cls: 'dropInto', parent: to };
  return row.parentElement.querySelector(':scope > .prjSub:not([hidden])')
    ? { el: row, cls: 'dropAfter', parent: to, before: under(to)[0] }
    : { el: row, cls: 'dropAfter', parent: own, before: list[list.indexOf(to) + 1] };
}
const dropMark = (place) => {
  $$('.dropInto, .dropBefore, .dropAfter').forEach((x) => x.classList.remove('dropInto', 'dropBefore', 'dropAfter'));
  place?.el.classList.add(place.cls);
};
document.addEventListener('dragstart', (e) => {
  dragged = e.target.closest?.('.prjRow')?.dataset.project || '';
  if (!dragged) return;
  e.dataTransfer.setData('application/x-dayfolio-project', dragged);
  e.dataTransfer.effectAllowed = 'move';
});
document.addEventListener('dragend', () => (dropMark(), (dragged = '')));
document.addEventListener('dragover', (e) => {
  if (!dragged) return;
  const place = dropPlace(e);
  if (place) e.preventDefault();
  dropMark(place);
});
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (!dragged) return;
  const place = dropPlace(e),
    id = dragged;
  dragged = '';
  if (place) run(() => moveProject(id, place.parent, place.before));
});
// Files from outside go to the day beside them, wherever they are let go. The place that takes them is marked,
// and a line names the day, which may be scrolled away or under a paper.
let filesOver = null;
const isDeckZone = (e) => !!e.target.closest?.('[data-a=deck]');
function fileMark(e) {
  // The day, or the page of a project that can hold files.
  const zone = $('#book') || (view === 'project' && filterTag() ? $('#study') : null),
    on = !!e && !!zone && !$('#overlay .modal'),
    deck = on && isDeckZone(e);
  zone?.classList.toggle('drag', on);
  zone?.querySelector('[data-a=upload]')?.classList.toggle('over', on && !deck);
  $('#book [data-a=deck]')?.classList.toggle('over', deck);
  if (!on) return $('#dropNote')?.remove();
  if (!$('#dropNote')) $('#toasts').insertAdjacentHTML('beforeend', '<div id="dropNote" class="toast"></div>');
  const text = `놓으면 ${short(takingDay())}${deck ? ' 발표 PPT로' : '에'} 첨부합니다`;
  if ($('#dropNote').textContent !== text) $('#dropNote').textContent = text;
}
const outside = (listen) => (e) => !dragged && e.dataTransfer?.types.includes('Files') && listen(e);
// WebKit never says where a drag went, so it has left only when no other element took it over.
document.addEventListener('dragenter', outside((e) => (filesOver = e.target)));
document.addEventListener('dragleave', outside((e) => e.target === filesOver && fileMark()));
document.addEventListener('dragover', outside((e) => (e.preventDefault(), fileMark(e))));
// Before the text editor, which would write the contents of a text file into the journal.
document.addEventListener(
  'drop',
  outside((e) => {
    e.preventDefault();
    e.stopPropagation();
    fileMark();
    if (!($('#book') || (view === 'project' && filterTag())) || $('#overlay .modal')) return;
    uploadKind = '';
    uploads(e.dataTransfer.files, isDeckZone(e));
  }),
  true,
);
window.addEventListener('beforeunload', (e) => {
  if (locked || version !== saved) {
    e.preventDefault();
    e.returnValue = '';
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveNow().catch(() => {});
});
// The desktop window asks before it closes. It stays open while something could be lost.
window.readyToClose = async () => {
  if (locked) return false;
  await Promise.all([saveNow(), zoomTimer && saveZoom(), saveLooks(), ...copying]);
  return saved === version && !unsent();
};
// A web page's own menu, with "Reload", has no place in an app. Text keeps the system's menu.
document.addEventListener('contextmenu', (e) => {
  const area = !locked && e.target.closest('.prjArea');
  if (area) {
    e.preventDefault();
    const at = new DOMRect(e.clientX, e.clientY - 5, 0, 0);
    projectMenu({ isConnected: true, getBoundingClientRect: () => at }, e.target.closest('.prjNode')?.firstElementChild.dataset.project);
    return;
  }
  if (native && !e.target.closest('input,textarea,a,[contenteditable]') && getSelection().isCollapsed) e.preventDefault();
});
// Files on their way to the Downloads folder or to a day. Closing the window waits for them.
const copying = new Set();
function copyJob(work) {
  const job = work.catch((e) => toast(e.message, true)).finally(() => copying.delete(job));
  copying.add(job);
  return job;
}
const saveToDownloads = (...what) =>
  copyJob(
    api('download', ...what).then((r) =>
      toast('다운로드 폴더에 저장했습니다. ' + r.path.split(/[\\/]/).at(-1), false, `<button data-a="showdownloads">${showFolder[app.os] || '폴더 열기'}</button>`),
    ),
  );
document.addEventListener('click', (e) => {
  // A link in a text box is not one of the page.
  const written = e.target.closest?.('.mdA')?.dataset.href;
  if (written && !native) window.open(written, '_blank', 'noopener');
  const link = native && (written ? { href: written } : e.target.closest?.('a[href]'));
  if (!link) return;
  e.preventDefault();
  const u = new URL(link.href);
  const file = u.origin === location.origin && u.pathname.endsWith('/file') && Object.fromEntries(u.searchParams);
  if (file && !file.view) saveToDownloads(file);
  else api('open', file || { link: u.href }).catch((x) => toast(x.message, true));
});
let offline = false,
  staleWarned = false;
// The app reports changes made in another window or by Codex and Claude Code. Nothing runs while it is quiet.
function listen() {
  const events = new EventSource('events');
  let lost;
  events.onmessage = refresh;
  events.onopen = () => {
    clearTimeout(lost);
    lost = 0;
    if (offline) toast('앱에 다시 연결했습니다.');
    offline = false;
    // Changes made while nobody listened were not reported.
    refresh();
  };
  events.onerror = () => {
    lost ||= setTimeout(() => {
      if (!offline && !locked)
        toast('앱 연결이 끊겼습니다. 입력한 내용을 복사한 후 앱을 다시 실행하세요.', true);
      offline = true;
    }, 5000);
  };
}
let refreshing = false,
  refreshAgain = false;
// One at a time, so that a slow old answer cannot replace a newer one.
async function refresh() {
  refreshAgain = true;
  if (refreshing) return;
  refreshing = true;
  while (refreshAgain) {
    if (locked) await new Promise((done) => setTimeout(done, 500));
    else {
      refreshAgain = false;
      await loadChanges();
    }
  }
  refreshing = false;
}
async function loadChanges() {
  try {
    const v = await api('inbox');
    if (v.links) applyLinks(v);
    applySync(v.sync);
    applyMirror(v.mirror);
    items = v.items;
    $('#inboxBtn').innerHTML = inboxButton();
    const newer = () => v.rev !== state.rev || elsewhere;
    if (newer() && !locked && saved === version && !$('#overlay .modal')) {
      const busy = () =>
        locked ||
        saved !== version ||
        $('#overlay .modal') ||
        (inUse() && !document.activeElement?.matches('#askText, #cardText')) ||
        view === 'reports' ||
        settingsOpen();
      if (!busy()) {
        const now = await api('status');
        // The reply can arrive after the user moved on to a form.
        if (!busy()) {
          state = now.state;
          items = now.items;
          prefs = now.settings;
          if (!project(filter)) filter = '';
          resetDraft();
          keepList(render);
          showPills();
          toast('다른 곳에서 바꾼 내용을 불러왔습니다.');
          staleWarned = false;
        }
      } else if (!staleWarned) {
        staleWarned = true;
        toast('다른 곳에서 일지를 바꿨습니다. 입력을 마치면 불러옵니다.');
      }
    }
    // Something here kept the newer journal from being shown. Look again soon.
    clearTimeout(staleTimer);
    staleTimer = newer() || syncHeld?.arrived || syncHeld?.turned ? setTimeout(refresh, 5000) : 0;
  } catch {
    // The open connection reports a lost app.
  }
}
window.addEventListener('DOMContentLoaded', async () => {
  try {
    await reloadData();
    if (scaleWindow && prefs.zoom) scaleWindow(prefs.zoom);
    for (const [key, width] of Object.entries(prefs.sizes || {})) if (width) document.body.style.setProperty('--' + key, width + 'px');
    render();
    tellMenu();
    if (!app.demo) listen();
    // A member's first answer can take seconds, so it is asked for before the page is opened.
    if (!app.demo) api('host').then((h) => h.ip && loadTeam(), () => {});
    const lookForUpdate = () => app.demo || prefs.noUpdateCheck || checkUpdate(true).catch(() => {});
    lookForUpdate();
    setInterval(lookForUpdate, 86400000);
    // The width also changes when the sidebar comes or goes.
    let width = 0;
    new ResizeObserver(([e]) => {
      if (e.contentRect.width === width) return;
      width = e.contentRect.width;
      // Changing the number of weeks can resize the observed container itself.
      requestAnimationFrame(() => {
        if (view === 'spaces' && team && spaceTab === 'log' && roomNow()) roomGrass();
        if (view === 'home') fitBoard();
      });
    }).observe($('#main'));
    window.addEventListener('resize', () => {
      fitBoard();
      // A menu belongs to the place where its button was.
      if ($('#overlay .menu[aria-modal]')) closeModal();
    });
    const scrolled = () => document.body.classList.toggle('scrolled', scrollY > 0);
    window.addEventListener('scroll', scrolled, { passive: true });
  } catch (e) {
    $('#main').innerHTML = empty('연구 일지를 열 수 없습니다.', e.message);
    console.error(e);
  }
});
