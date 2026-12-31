'use strict';
// A table of contents in own words, across the papers of a project. It is written beside them: in a window of its own
// (outline.html) or in the tab beside a paper. The text is Markdown, whose marks packaging/editor/outline.js turns into
// levels, and a part of the day on which it was begun, outline-<project> or outline-all. The window has no code of its
// own: this page draws both and is the only one that saves.
let outlineOn = { id: 'outline-all', day: '', title: '' }, // the one that is shown. A day is given only from the row on that day
  outlineWindow = null;
const outlineName = '목차표',
  outlineLevels = [
    ['주제', '큰 주제'],
    ['1.', '주제 아래의 절'],
    ['1)', '절 아래의 항목'],
    ['–', '항목의 세부 내용'],
    ['본문', '일지처럼 Markdown으로 쓰는 글'],
  ];
const outlinesIn = (v) => (v?.parts || []).filter((p) => isOutline(p) && p.text?.trim());
// The first of a project is outline-<project>, and the others have twelve letters of their own behind it.
const outlineOf = (id) => /^outline-(.*?)(?:_[0-9a-f]{12})?$/.exec(id)[1];
const outlineOwner = (id) => project(outlineOf(id));
const outlineTitle = (p) => p?.title || outlineName;
// Those of a project, the oldest first. One without words is among them as long as it has a name. Two computers can have
// begun the same one before they met: then the older counts, and the other can be opened from its day.
function outlinesOf(of) {
  const found = new Map();
  for (const [day, v] of journalDays().sort(([a], [b]) => a.localeCompare(b)))
    for (const p of v?.parts || []) {
      const text = p.text || ''; // the journal leaves empty ones out
      if (isOutline(p) && outlineOf(p.id) === of && !found.has(p.id) && (text.trim() || outlineTitle(p) !== outlineName)) found.set(p.id, { ...p, text, day });
    }
  return [...found.values()];
}
// The one that was open last, or the first
function lastOutline(of) {
  const all = outlinesOf(of);
  return (all.find((p) => p.id === prefs.outlines?.[of]) || all[0])?.id || 'outline-' + of;
}
// Those that belong to the project on the left or to one below it
const outlinesHere = () => (filter ? taggable().filter((p) => p.id === filter || tree(filter).some((x) => x.id === p.id)) : []).flatMap((p) => outlinesOf(p.id));
// One among the files of its project, with its first lines
function outlineCard(p) {
  const pages = outlinePages(p.text),
    lines = p.text.split('\n').filter((l) => outlineText(l) && plainText(outlineParts(l).words)).slice(0, 9);
  return `<div class="material"><button data-outline="${p.id}"><span class="sheet outlineSheet"><span>${lines.map((l) => `<span class="out${outlineParts(l).level ?? 0}">${esc(plainText(outlineParts(l).words))}</span>`).join('')}</span></span><span class="name strong">${esc(outlineTitle(p))}</span></button>
 <div class="row">${lastDay(p.day)}<span class="truncate grow">· ${outlineName}${pages.length > 1 ? ` ${pages.length}쪽` : ''}</span></div>${tree(filter).length ? `<span class="owners">${tag(outlineOwner(p.id))}</span>` : ''}</div>`;
}
function outlineNow() {
  const { id } = outlineOn,
    [day, v] = journalDays()
      .filter(([d, v]) => partOf(v, id) && (!outlineOn.day || d === outlineOn.day))
      .sort(([a], [b]) => a.localeCompare(b))[0] || [dayNow()],
    p = v && partOf(v, id);
  return { id, day, text: p?.text || '', title: outlineTitle(p || outlineOn) };
}
// A line of three dashes ends a page.
function outlinePages(text) {
  const pages = [[]];
  for (const l of text.split('\n')) l === '---' ? pages.push([]) : pages.at(-1).push(l);
  return pages.map((p) => p.join('\n'));
}
const joinPages = (pages) => pages.join('\n---\n');
// Lines and pages without a word are nothing yet.
const outlineText = (text) => (text.split('\n').some((l) => l !== '---' && (outlineParts(l).words.trim() || outlineParts(l).link)) ? text : '');
function writeOutline(text, name) {
  const { id, day, title } = outlineNow(),
    v = dayDraft(day);
  if (blank(v) && outlineOwner(id)) v.projects = [outlineOf(id)];
  Object.assign(addPart(v, id), { title: name || title, text: outlineText(text) });
  mark();
  drawDayNotes();
}
// The project chosen on the left, or that of the open paper
function outlineHere() {
  const f = reader && paperHere(),
    [, v] = (f && journalDays().find(([d]) => d === f.date)) || [];
  return filterTag() || (v && ownersOf(v, v.files.find((x) => x.id === f.id) || {})[0]) || 'all';
}
const outlineShown = () => outlineWindow && !outlineWindow.closed && outlineWindow.document.querySelector('.outlineBox');
const outlineBoxes = () => [outlineShown(), reader?.el.querySelector('.outlineBox')].filter(Boolean);
// As long as one is shown it stays, whatever paper is read beside it. Otherwise it is that of the page or paper.
function outlineOfHere() {
  if (!outlineBoxes().length) outlineOn = { id: lastOutline(outlineHere()) };
}
function turnOutline(id, title) {
  outlineOn = { id, title };
  const of = outlineOf(id);
  if (lastOutline(of) !== id) {
    (prefs.outlines ||= {})[of] = id;
    savePrefs({ outlines: { [of]: id } }).catch((e) => toast(e.message, true));
  }
  drawOutline();
}
function newOutline(of) {
  const names = outlinesOf(of).map(outlineTitle);
  let n = 1;
  while (names.includes(n > 1 ? `${outlineName} ${n}` : outlineName)) n++;
  turnOutline(names.length ? `outline-${of}_${uid().replace(/-/g, '').slice(0, 12)}` : 'outline-' + of, n > 1 ? `${outlineName} ${n}` : '');
}
function dropOutline(id) {
  for (const [day, v] of journalDays()) {
    if (!partOf(v, id)) continue;
    const d = dayDraft(day);
    d.parts = d.parts.filter((p) => p.id !== id);
  }
  mark();
  drawDayNotes();
  outlineOn = { id: lastOutline(outlineOf(id)) };
  drawOutline();
}
// While a longer task runs, the journal is read anew at its end, or the app starts again. So nothing can be written meanwhile.
function lockOutline() {
  const box = outlineShown();
  if (!box) return;
  const { body, activeElement } = box.ownerDocument;
  if (locked) box.back = activeElement;
  body.inert = locked;
  if (!locked) box.back?.focus();
}

const textsIn = (box) => [...box.querySelectorAll('md-text')];
// The page with the cursor. It stays that while a button or the paper is used.
const pageIn = (box) => (box.page?.isConnected ? box.page : textsIn(box).at(-1));
const outlineIn = (box) => joinPages(textsIn(box).map((el) => el.value));
function fillOutline(box) {
  const own = box.ownerDocument !== document,
    tool = (act, icon, name, title) => `<button class="quiet" data-do="${act}" title="${title}">${ic(icon, 14)}<span>${name}</span></button>`;
  box.className = 'outlineBox';
  box.innerHTML = `<div class="outlineHead"><button class="quiet outlinePick" data-do="pick" aria-expanded="false" title="다른 목차표 열기, 새로 만들기, 이름 바꾸기"></button><span class="grow"></span>${tool('looks', 'palette', '모양', '색, 글꼴, 들여쓰기, 용지')}${tool('copy', 'copy', '복사', 'Markdown으로 복사합니다')}${own ? '' : tool('window', 'app-window', '새 창', '논문 옆이나 다른 화면에 따로 띄웁니다')}</div>
  <div class="outlineTools"><div class="segment" role="group" aria-label="단계">${outlineLevels.map(([t, title], i) => `<button class="out${i}" data-level="${i}" title="${title}"><span>${t}</span></button>`).join('')}</div>${tool('strong', 'highlighter', '강조', `고른 글이나 줄 전체를 돋보이게 합니다 (${app.os === 'darwin' ? '⌘' : 'Ctrl+'}B)`)}${tool('page', 'file-plus-2', '새 쪽', '커서 아래의 줄을 새 쪽으로 옮깁니다. 끝에서 누르면 빈 쪽이 생깁니다')}<div class="segment across" role="group" aria-label="나란히 보는 쪽">${[1, 2, 3].map((n) => `<button data-across="${n}" title="${n}쪽씩 보기"><span>${n}</span></button>`).join('')}</div></div>
  <div class="outlineMenu" tabindex="-1" hidden></div>
  <div class="outlinePages"></div>`;
  const pages = box.querySelector('.outlinePages'),
    list = box.querySelector('.outlineMenu');
  pages.addEventListener('focusin', (e) => (box.page = e.target.closest('md-text')));
  pages.addEventListener('input', () => {
    if (box.filling) return;
    const text = outlineIn(box);
    if (outlineText(text) !== outlineNow().text) writeOutline(text);
    drawOutline();
  });
  pages.addEventListener('level', () => showLevel(box));
  // The keys lead from page to page, and Backspace at the beginning of one joins it with that before it.
  pages.addEventListener('turn', (e) => {
    const texts = textsIn(box),
      i = texts.indexOf(e.target),
      { way, join } = e.detail;
    if (!texts[i + way]) return;
    e.preventDefault();
    if (join) joinPage(box, i);
    else texts[i + way].enter(way < 0 ? Infinity : 0);
  });
  const open = (name) => openMenu(box, name);
  box.addEventListener('mousedown', (e) => e.target.closest('.outlineTools') && e.preventDefault()); // the cursor stays
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || list.hidden) return;
    e.stopPropagation();
    open('');
    pageIn(box).focus();
  });
  box.addEventListener('submit', (e) => {
    e.preventDefault();
    writeOutline(outlineNow().text, e.target.elements[0].value.trim() || outlineName);
    open('');
    drawOutline();
    pageIn(box).focus();
  });
  box.addEventListener('input', (e) => {
    const { name, value } = e.target;
    if (!e.target.matches('[type=range]')) return;
    e.target.style.setProperty('--at', value - e.target.min);
    setLook(name, +value);
  });
  box.addEventListener('click', (e) => {
    const at = (s) => e.target.closest(s),
      act = at('[data-do]')?.dataset.do,
      { level, across, to, of, look, v } = at('[data-level], [data-across], [data-to], [data-of], [data-look]')?.dataset || {},
      source = at('.outSource');
    if (source) return openSource(source);
    if (level) pageIn(box).level = +level;
    else if (across) (prefs.sizes ||= {}).outlineAcross = +across, saveSize('outlineAcross'), drawOutline();
    else if (look) return look === 'level' ? drawLooks(box, +v) : (setLook(look, v), drawLooks(box));
    else if (act === 'strong') pageIn(box).strong();
    else if (act === 'page') return newPage(box);
    else if (act === 'join') return joinPage(box, textsIn(box).indexOf(at('.outlinePage').querySelector('md-text')));
    else if (act === 'window') openOutline();
    else if (act === 'copy') copyOutline(at('[data-do]'));
    else if (act === 'looks' || act === 'pick') {
      const name = list.dataset.shows === act && !list.hidden ? '' : act;
      if (name === 'looks') drawLooks(box, pageIn(box).level);
      else if (name) list.innerHTML = outlineList();
      return open(name);
    } else if (act === 'rename') {
      list.innerHTML = `<form class="flex"><input maxlength="40" aria-label="목차표 이름" value="${esc(outlineNow().title)}"><button class="btn primary">바꾸기</button></form>`;
      return list.querySelector('input').select();
    } else if (act === 'drop') {
      list.innerHTML = `<p>‘${esc(outlineNow().title)}’의 글을 모두 삭제합니다. 되돌릴 수 없습니다.</p><div class="flex"><span class="grow"></span><button class="btn" data-do="pick">취소</button><button class="btn warn" data-do="dropped">삭제</button></div>`;
      return;
    } else if (act === 'dropped') dropOutline(outlineOn.id);
    else if (act === 'new') newOutline(outlineOf(outlineOn.id));
    else if (to) turnOutline(to);
    else if (of) turnOutline(lastOutline(of));
    else return at('.outlineMenu') || open('');
    open('');
    if (act !== 'copy' && act !== 'window') pageIn(box).focus();
  });
  drawOutline();
}
// The list of outlines (pick) or their looks (looks), or neither
function openMenu(box, name) {
  const list = box.querySelector('.outlineMenu');
  list.dataset.shows = name;
  list.hidden = !name;
  if (name) list.focus(); // Safari gives a button no focus, and Escape has to come from here
  for (const act of ['pick', 'looks']) box.querySelector(`[data-do=${act}]`).setAttribute('aria-expanded', act === name);
}
// The outlines of the project, what can be done with the one that is shown, and the other projects
function outlineList() {
  const { id, title } = outlineNow(),
    own = outlineOf(id),
    all = outlinesOf(own),
    row = (attr, name, on) => `<button class="menuitem" ${attr} ${on ? 'aria-current="true"' : ''}>${ic('check', 14)}<span class="truncate">${name}</span></button>`,
    act = (name, icon, t) => `<button class="menuitem" data-do="${name}">${ic(icon, 14)}<span>${t}</span></button>`,
    others = taggable().filter((p) => p.id !== own);
  if (!all.some((p) => p.id === id)) all.push({ id, title });
  return `${all.map((p) => row(`data-to="${p.id}"`, esc(outlineTitle(p)), p.id === id)).join('')}<hr>${act('new', 'plus', '새 목차표')}${act('rename', 'pencil', '이름 바꾸기')}${all.length > 1 || outlineNow().text ? act('drop', 'trash-2', '삭제') : ''}
  <hr><h3 class="xs muted">다른 프로젝트</h3>${others.map((p) => row(`data-of="${p.id}"`, indent(p) + dot(p) + ' ' + esc(p.name))).join('')}${own === 'all' ? '' : row('data-of="all"', '프로젝트 없음')}`;
}
function showLevel(box) {
  const { level } = pageIn(box);
  box.querySelectorAll('.outlineTools [data-level]').forEach((b) => {
    b.classList.toggle('current', +b.dataset.level === level);
    b.setAttribute('aria-pressed', +b.dataset.level === level);
  });
}
// Puts the text into the boxes of a page each. Undoing leads back within one outline and its pages, and into no other.
function fillPages(box, text, anew) {
  const holder = box.querySelector('.outlinePages'),
    pages = outlinePages(text);
  anew ||= pages.length !== holder.children.length;
  box.filling = true;
  while (holder.children.length > pages.length) holder.lastChild.remove();
  while (holder.children.length < pages.length)
    holder.insertAdjacentHTML(
      'beforeend',
      `<section class="outlinePage"><div class="row"><span>${holder.children.length + 1}쪽</span><button class="quiet" data-do="join">${ic('corner-left-up', 13)}<span>앞쪽과 합치기</span></button></div><md-text outline aria-label="${outlineName} ${holder.children.length + 1}쪽" ${holder.children.length ? '' : `placeholder="주제를 쓰고 Enter를 누르세요. Tab은 한 단계 안으로, Shift+Tab은 밖으로 갑니다. 논문에서 고른 글은 ‘${outlineName}’ 단추로 넣습니다."`}></md-text></section>`,
    );
  textsIn(box).forEach((el, i) => (anew ? el.turnTo(pages[i]) : el.follow(pages[i])));
  box.filling = false;
}
// Another computer can have begun or joined pages. The cursor stays by its words, wherever they are now.
function followPages(box, text) {
  const line = '\n---\n'.length,
    old = outlineIn(box),
    was = textsIn(box),
    el = pageIn(box),
    writes = el.contains(box.ownerDocument.activeElement),
    own = was.slice(0, was.indexOf(el)).reduce((n, x) => n + x.value.length + line, el.view.state.selection.main.head);
  fillPages(box, text);
  if (textsIn(box).length === was.length) return;
  let same = 0;
  while (same < own && old[same] === text[same]) same++;
  let at = same === own ? own : Math.max(same, text.length - old.length + own);
  for (const x of textsIn(box)) {
    if (at <= x.value.length) {
      box.page = x;
      at = Math.max(at, 0);
      if (writes) return x.enter(at);
      return x.view.dispatch({ selection: { anchor: at } });
    }
    at -= x.value.length + line;
  }
}
function setPages(box, pages, i, at) {
  const text = joinPages(pages);
  fillPages(box, text, true);
  writeOutline(text);
  drawOutline();
  textsIn(box)[i].enter(at);
}
// The lines below the cursor begin a new page. From the beginning of a page nothing can be taken, so an empty one follows.
function newPage(box) {
  const el = pageIn(box),
    pages = outlinePages(outlineIn(box)),
    i = textsIn(box).indexOf(el),
    { doc, selection } = el.view.state,
    line = doc.lineAt(selection.main.head),
    begins = selection.main.head <= line.from + outlineParts(line.text).from,
    cut = begins ? (line.number > 1 ? line.from : doc.length + 1) : line.to + 1;
  pages.splice(i, 1, pages[i].slice(0, cut).replace(/\n$/, ''), pages[i].slice(cut));
  setPages(box, pages, i + 1, 0);
}
function joinPage(box, i) {
  const pages = outlinePages(outlineIn(box)),
    two = pages.slice(i - 1, i + 1).filter(outlineText);
  setPages(box, pages.toSpliced(i - 1, 2, two.join('\n')), i - 1, two.length > 1 ? two[0].length + 1 : outlineText(pages[i]) ? 0 : Infinity);
}
// The outline as it is now, wherever it is shown
function drawOutline() {
  const boxes = outlineBoxes();
  if (!boxes.length) return;
  const { id, day, text, title } = outlineNow(),
    p = outlineOwner(id),
    name = p?.name || (outlineOf(id) === 'all' ? '프로젝트 없음' : '');
  for (const box of boxes) {
    wear(box);
    put(box.querySelector('.outlinePick'), `${dot(p)}<span class="truncate"><b>${esc(title)}</b> <span class="muted">${esc(name)}</span></span>${ic('chevron-down', 13)}`);
    const shows = `${id} ${day}`,
      turned = box.shows !== shows;
    if (turned) {
      box.shows = shows;
      if (box.querySelector('.outlineMenu').dataset.shows === 'pick') openMenu(box, ''); // it can ask whether to delete the former one
      fillPages(box, text, true);
      const last = (box.page = textsIn(box).at(-1));
      last.view.dispatch({ selection: { anchor: last.value.length } }); // where one goes on
    } else if (outlineText(outlineIn(box)) !== text) followPages(box, text);
    let counts = [0, 0, 0, 0];
    const texts = textsIn(box);
    for (const el of texts) {
      el.counts = counts;
      counts = outlineCount(el.value, counts);
    }
    const across = box.ownerDocument === document ? 1 : prefs.sizes?.outlineAcross || 1; // beside a paper there is only room for one
    box.classList.toggle('several', texts.length > 1);
    box.classList.toggle('spread', texts.length > 1 && across > 1);
    box.style.setProperty('--across', Math.min(across, texts.length));
    box.querySelectorAll('[data-across]').forEach((b) => {
      b.classList.toggle('current', +b.dataset.across === across);
      b.setAttribute('aria-pressed', +b.dataset.across === across);
    });
    showLevel(box);
  }
  if (outlineShown()) outlineWindow.document.title = [title, p?.name].filter(Boolean).join(' · ');
}
// How the levels look, for all outlines and on every computer. What was not changed is not kept.
const plainLooks = { color0: '#c2311f', color1: '#1d5bc4', color2: '#1c2f2c', color3: '#5a696e', color4: '#1c2f2c', size0: 19, size1: 16, size2: 14.5, size3: 13.5, size4: 13.5, bold0: true, bold1: true, bold2: false, bold3: false, bold4: false, italic0: false, italic1: false, italic2: false, italic3: false, italic4: false, indent: 24, font: '', paper: '' },
  lookColors = [
    ['#1c2f2c', '검정'],
    ['#5a696e', '회색'],
    ['#c2311f', '빨강'],
    ['#b85c00', '주황'],
    ['#8a5800', '갈색'],
    ['#2f7d32', '초록'],
    ['#0f7f72', '청록'],
    ['#1d5bc4', '파랑'],
    ['#7440b8', '보라'],
    ['#b8306e', '분홍'],
  ];
let looksText = null, // what was chosen here and is not saved yet
  looksTimer,
  looksSaved = Promise.resolve();
const looksKept = () => looksText ?? (app.sync.looks || '{}'),
  looksNow = () => ({ ...plainLooks, ...JSON.parse(looksKept()) });
function setLook(name, v) {
  const now = looksNow(),
    all = { ...now, [name]: typeof now[name] === 'boolean' ? !now[name] : v };
  if (name === 'plain') looksText = '{}';
  else looksText = JSON.stringify(Object.fromEntries(Object.entries(all).filter(([k, x]) => k in plainLooks && x !== plainLooks[k])));
  outlineBoxes().forEach(wear);
  clearTimeout(looksTimer);
  looksTimer = setTimeout(saveLooks, 400);
}
// One after the other. The window waits for it before it closes.
function saveLooks() {
  clearTimeout(looksTimer);
  return (looksSaved = looksSaved
    .then(async () => {
      const sent = looksText;
      if (sent === null) return;
      app.sync = (await api('looks', { text: sent })).sync;
      if (looksText === sent) looksText = null;
    })
    .catch((e) => toast(e.message, true)));
}
function wear(box) {
  if (box.wears === looksKept()) return;
  box.wears = looksKept();
  const l = looksNow();
  for (let i = 0; i < outlineLevels.length; i++) {
    const say = (name, v) => box.style.setProperty(`--${name}${i}`, v);
    say('color', l['color' + i]);
    say('size', l['size' + i] + 'px');
    say('weight', l['bold' + i] ? (i ? 600 : 700) : 400);
    say('style', l['italic' + i] ? 'italic' : 'normal');
  }
  box.style.setProperty('--indent', l.indent + 'px');
  // On ruled paper all rows are as high as the largest words need.
  box.style.setProperty('--row', Math.ceil(Math.max(...outlineLevels.map((_, i) => l['size' + i])) * 0.8) * 2 + 'px');
  Object.assign(box.dataset, { font: l.font, paper: l.paper });
  box.querySelectorAll('tex-math').forEach((x) => x.fit());
}
// What the looks are changed with: buttons and sliders, first for a level and then for all.
function drawLooks(box, level = +box.querySelector('.outlineMenu [data-look=level].current').dataset.v) {
  const l = looksNow(),
    group = (name, label, list) => `<div class="line"><b>${label}</b><div class="segment" role="group" aria-label="${label}">${list.map(([v, t]) => `<button data-look="${name}" data-v="${v}" class="${v === (name === 'level' ? level : l[name]) ? 'current' : ''}" aria-pressed="${v === (name === 'level' ? level : l[name])}"><span>${t}</span></button>`).join('')}</div></div>`,
    toggle = (name, t) => `<button class="look-${name} ${l[name + level] ? 'current' : ''}" data-look="${name + level}" aria-pressed="${l[name + level]}"><span>${t}</span></button>`,
    slide = (name, label, min, max, step) => `<label class="line"><b>${label}</b><span class="slider" style="--last:${max - min}"><input type="range" name="${name}" min="${min}" max="${max}" step="${step}" value="${l[name]}" style="--at:${l[name] - min}"></span></label>`,
    list = box.querySelector('.outlineMenu'),
    at = [...list.querySelectorAll('button, input')].indexOf(box.ownerDocument.activeElement);
  list.innerHTML = `<div class="outlineLooks">${group('level', '단계', outlineLevels.map(([t], i) => [i, t]))}
  <div class="line"><b>색</b><div class="swatches" role="group" aria-label="색">${lookColors.map(([c, name]) => `<button data-look="color${level}" data-v="${c}" style="--tone:${c}" title="${name}" aria-label="${name}" aria-pressed="${c === l['color' + level]}"></button>`).join('')}</div></div>
  <div class="line"><b>글자</b><div class="segment toggles">${toggle('bold', '굵게')}${toggle('italic', '기울임')}</div></div>${slide('size' + level, '크기', 11, 30, 0.5)}
  <hr>${slide('indent', '들여쓰기', 0, 60, 2)}${group('font', '글꼴', [['', '고딕'], ['serif', '명조'], ['mono', '고정폭']])}${group('paper', '용지', [['', '무지'], ['lines', '줄'], ['grid', '모눈']])}
  <div class="flex"><span class="hint grow">모든 목차표에 적용합니다.</span><button class="quiet" data-look="plain">${ic('rotate-ccw', 14)}<span>처음으로</span></button></div></div>`;
  list.querySelectorAll('button, input')[at]?.focus();
}
// The window belongs to this page and goes with it.
function openOutline(id, day = '') {
  if (day) outlineOn = { id, day };
  else if (id) turnOutline(id);
  else outlineOfHere();
  if (outlineWindow && !outlineWindow.closed) {
    drawOutline();
    return raise(outlineWindow);
  }
  outlineWindow = window.open('outline.html', 'dayfolioOutline', 'popup,width=480,height=720');
  if (!outlineWindow) toast('브라우저가 새 창을 막았습니다. 이 주소의 팝업을 허용해 주세요.', true);
}
// Called by outline.html. A project without its outline yet begins with the cursor in it.
function outlineReady(win) {
  outlineWindow = win;
  fillOutline(win.document.body.firstElementChild);
  pageIn(outlineShown()).focus();
  // The keys of the app work here, too. What they open is in its own window. WebView2 sizes this one by itself.
  win.addEventListener('keydown', (e) => {
    const act = !e.defaultPrevented && !e.isComposing && !locked && (e.metaKey || e.ctrlKey) && keyed(e),
      size = act in zoomSteps;
    if (!act || (size && window.chrome?.webview) || !runKey(act, e)) return;
    e.preventDefault();
    if (!size && act !== 'save') raise(window);
  });
}
addEventListener('pagehide', () => outlineWindow?.close());
// Only the system can bring a window of the app to the front, see Dayfolio.swift, window.c and window_windows.go.
function raise(win) {
  const own = window.webkit?.messageHandlers?.raise;
  if (own) own.postMessage(win === window ? 'main' : 'outline');
  else if (win === window && window.chrome?.webview && native) chrome.webview.postMessage('raise:0');
  else win.focus();
}
// As other apps read it: a body stands below the words of its line, after an empty one, and a page of a paper by its name.
function outlineMarkdown(text) {
  let room = '', // before the words of a line, where Markdown wants its body, after an empty line
    inBody = false;
  return text
    .split('\n')
    .map((l) => {
      if (l === '---') {
        room = '';
        inBody = false;
        return '\n---'; // right below words it would make them a heading
      }
      const { level, from, words, link } = outlineParts(l),
        first = level === 4 && !inBody,
        page = link && ` (${/\[(.*?)\]/.exec(link)[1]})`;
      inBody = level === 4;
      if (inBody) return (first ? '\n' : '') + room + words + page;
      room = level ? ' '.repeat(from) : '';
      return outlineLine(level ?? 0, words) + page;
    })
    .join('\n');
}
async function copyOutline(button) {
  try {
    await button.ownerDocument.defaultView.navigator.clipboard.writeText(outlineMarkdown(outlineNow().text));
  } catch (e) {
    return toast(e.message, true);
  }
  const name = button.querySelector('span');
  name.textContent = '복사했습니다';
  setTimeout(() => (name.textContent = '복사'), 1500);
}
// To the page that a line is from, with its words marked there as long as they are those of the paper
function openSource(source) {
  const [, sha, page] = /^#pdf-(\w+)-(\d+)$/.exec(source.dataset.page),
    paper = paperBySha(sha),
    line = source.closest('.cm-line').cloneNode(true);
  raise(window);
  if (!paper) return toast('이 컴퓨터의 일지에 없는 문서입니다.', true);
  line.querySelectorAll('.outNumber, .outSource').forEach((x) => x.remove());
  openPdf(paper, { page: +page, words: line.textContent.trim() });
}
// The selected passage as a line of the outline, where its cursor is. Without one on the screen it goes to the end.
function toOutline() {
  const found = onePage();
  if (!found) return;
  const { paper } = reader,
    link = `[${/\.docx$/i.test(paper.name) ? '원문' : 'p.' + found.page}](#pdf-${paper.sha}-${found.page})`,
    box = outlineShown() || (reader.tab === 'outline' && reader.el.querySelector('.outlineBox'));
  pdfUnselect();
  if (box) return pageIn(box).addLine(found.text, link);
  outlineOfHere();
  const { id, text, title } = outlineNow(),
    { level, words } = headingOf(found.text),
    p = outlineOwner(id);
  writeOutline((text.trim() ? text.trimEnd() + '\n' : '') + outlineLine(level ?? 1, words, link));
  drawOutline(); // the tab that is not in front
  toast(`${p ? `‘${p.name}’ ` : ''}${title}에 넣었습니다.`);
}
// From the day on which it was begun, or from the files of its project
document.addEventListener('click', (e) => {
  const b = !locked && e.target.closest('[data-outline]');
  if (b) openOutline(b.dataset.outline, b.closest('#dayNotes') ? selected : '');
});
