'use strict';
// A table of contents in own words, across the papers of a project. It opens inside the app, in a window of its own
// (outline.html), or in the tab beside a paper. The text is Markdown, whose marks packaging/editor/outline.js turns into
// levels, and a part of the day on which it was begun, outline-<project> or outline-all. The window has no code of its
// own: this page draws all editors and is the only one that saves.
let outlineOn = { id: 'outline-all', day: '', title: '' }, // a specific day disambiguates copies of the same outline
  outlineWindow = null,
  outlineJump,
  lastInk = '#c2311f';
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
const outlineActionIcons = (attrs) => [['rename', 'pencil', '이름 바꾸기'], ['drop', 'trash-2', '삭제']].map(([act, icon, title]) => `<button class="quiet" ${attrs(act)} title="${title}" aria-label="목차표 ${title}">${ic(icon, 14)}</button>`).join('');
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
  const lines = p.text.split('\n').filter((l) => outlineText(l) && plainText(outlineParts(l).words)).slice(0, 9);
  return `<div class="material"><button data-outline="${p.id}"><span class="sheet outlineSheet"><span>${lines.map((l) => `<span class="out${outlineParts(l).level ?? 0}">${esc(plainText(outlineParts(l).words))}</span>`).join('')}</span></span><span class="name strong">${esc(outlineTitle(p))}</span></button>
 <div class="row">${lastDay(p.day)}<span class="truncate grow">· ${outlineName}</span><div class="outlineActions">${outlineActionIcons((act) => `data-outline-action="${act}" data-id="${p.id}" data-day="${p.day}"`)}<button class="quiet" data-outline-action="export" data-id="${p.id}" data-day="${p.day}" title="Markdown 내보내기…" aria-label="목차표 Markdown 내보내기">${ic('download', 14)}</button><button class="quiet" data-outline-action="window" data-id="${p.id}" data-day="${p.day}" title="${prefs.outlineInline ? '새 창으로' : '현재 창에서 열기'}" aria-label="목차표 ${prefs.outlineInline ? '새 창으로' : '현재 창에서 열기'}">${ic(prefs.outlineInline ? 'app-window' : 'panel-left', 14)}</button></div></div>${tree(filter).length ? `<span class="owners">${tag(outlineOwner(p.id))}</span>` : ''}</div>`;
}
const outlineNow = () => outlineEntry(outlineOn.id, outlineOn.day);
function outlineEntry(id, date) {
  const [day, v] = journalDays()
      .filter(([d, v]) => partOf(v, id) && (!date || d === date))
      .sort(([a], [b]) => a.localeCompare(b))[0] || [dayNow()],
    p = v && partOf(v, id);
  return { id, day, text: p?.text || '', title: outlineTitle(p || (id === outlineOn.id ? outlineOn : null)) };
}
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
const inlineOutline = () => document.querySelector('#overlay .inlineOutline .outlineBox');
const outlineBoxes = () => [outlineShown(), inlineOutline(), reader?.el.querySelector('.outlineBox')].filter(Boolean);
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
function newOutline(of, title = outlineName) {
  const names = new Set(outlinesOf(of).map(outlineTitle));
  let name = title;
  for (let n = 2; names.has(name); n++) {
    const suffix = ' ' + n;
    name = [...title].slice(0, 40 - suffix.length).join('') + suffix;
  }
  turnOutline(names.size ? `outline-${of}_${uid().replace(/-/g, '').slice(0, 12)}` : 'outline-' + of, name);
}
// One project can collect several outlines. An imported file always becomes a new document.
function addProjectOutline(of, title, text = '') {
  if (!of || !project(of)) return toast('프로젝트를 먼저 선택하세요.', true);
  newOutline(of, title);
  writeOutline(text);
  if (view === 'project') {
    archKind = '';
    projectView();
  }
  showOutline(outlineOn.id);
  if (text) toast(`‘${outlineNow().title}’ 목차표로 가져왔습니다.`);
}
function createOutline(of) {
  modal('새 목차표', `<form id="outlineCreate"><label class="control">목차표 이름<input class="txt" name="title" maxlength="40" placeholder="예: 선행연구 정리" required autofocus></label>
    <div class="flex"><button type="button" class="btn" data-a="close">취소</button><button type="submit" class="btn primary">만들기</button></div></form>`, '', 'compact');
  $('#outlineCreate').onsubmit = (e) => {
    e.preventDefault();
    const title = e.target.elements.title.value.trim();
    if (!title || /[\p{Cc}\u2028\u2029]/u.test(title)) {
      toast('목차표 이름을 한 줄로 입력하세요.', true);
      return e.target.elements.title.focus();
    }
    closeModal(true);
    addProjectOutline(of, title);
  };
}
function importOutline(of) {
  const chooser = document.createElement('input');
  chooser.type = 'file';
  chooser.accept = '.md,.markdown';
  chooser.onchange = async () => {
    const file = chooser.files[0];
    if (!file) return;
    if (!/\.(md|markdown)$/i.test(file.name)) return toast('Markdown 파일(.md, .markdown)을 고르세요.', true);
    // Every line is laid out at once in the outline editor.
    if (file.size > 2 * 1024 * 1024) return toast('2 MB 이하의 Markdown 파일을 선택하세요.', true);
    let source;
    try {
      source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (source.includes('\0')) throw Error();
    } catch {
      return toast('파일을 읽을 수 없습니다. UTF-8로 저장한 Markdown 파일인지 확인하세요.', true);
    }
    const title = file.name.normalize('NFC').replace(/\.(md|markdown)$/i, '').replace(/[\p{Cc}\u2028\u2029]/gu, ' ').trim();
    let text;
    try {
      text = readOutlineFile(source);
    } catch (e) {
      return toast(e.message, true);
    }
    if (!outlineText(text)) return toast('가져올 글이 없는 파일입니다.', true);
    addProjectOutline(of, [...title].slice(0, 40).join('') || outlineName, text);
  };
  chooser.click();
}
function exportOutline({ title, text }) {
  const content = outlineFileText(text);
  if (!native) return download(title + '.md', content);
  copyJob(api('outline-export', { title, text: content }).then(({ path, typed }) => {
    if (typed) return saveToDownloads({ title: title + '.md', text: content });
    if (path) toast('Markdown 사본을 저장했습니다. ' + path);
  }));
}
function renameOutline(id, day, title) {
  const v = dayDraft(day);
  if (blank(v) && outlineOwner(id)) v.projects = [outlineOf(id)];
  Object.assign(addPart(v, id), { title: title.trim() || outlineName });
  mark();
  drawDayNotes();
  drawOutline();
  if (view === 'project') drawArchive();
}
function dropOutline(id, date) {
  const current = outlineNow(), active = current.id === id && (!date || current.day === date);
  for (const [day, v] of journalDays()) {
    if ((date && day !== date) || !partOf(v, id)) continue;
    const d = dayDraft(day);
    d.parts = d.parts.filter((p) => p.id !== id);
  }
  mark();
  drawDayNotes();
  if (active) outlineOn = { id: lastOutline(outlineOf(id)) };
  drawOutline();
  if (view === 'project') drawArchive();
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

const pageIn = (box) => box.querySelector('md-text');
const outlineShapes = ['1.', '1)', '(1)', '①', '가.', '가)', 'A.', 'a)', 'Ⅰ.', '1.1', '–', '•', '없음'];
function fillOutline(box) {
  const own = box.ownerDocument !== document,
    sheets = own || !!box.closest('.inlineOutline'),
    tool = (act, icon, name, title) => `<button class="quiet" data-do="${act}" title="${title}">${ic(icon, 14)}<span>${name}</span></button>`;
  box.className = 'outlineBox';
  box.innerHTML = `<div class="outlineHead"><button class="quiet outlinePick" data-do="pick" aria-expanded="false" title="다른 목차표 열기, 새로 만들기, 이름 바꾸기"></button><span class="outlineTitleActions">${outlineActionIcons((act) => `data-do="${act}"`)}</span><span class="grow"></span>
  ${sheets ? `<span class="xs muted">단</span><div class="segment across" role="group" aria-label="단 수">${[1, 2, 3].map((n) => `<button data-across="${n}" title="${n}단"><span>${n}</span></button>`).join('')}</div>` : ''}
  ${tool('page', 'file-plus-2', '쪽 나누기', '다음 단이나 쪽으로 넘깁니다 (Ctrl+Enter)')}${tool('copy', 'copy', '복사', 'Markdown으로 복사합니다')}${own ? '' : tool('window', 'app-window', '새 창으로', '목차표를 별도 창에서 엽니다')}</div>
  <div class="outlineTools"><div class="segment" role="group" aria-label="단계">${outlineLevels.map(([t, title], i) => `<button class="out${i}" data-level="${i}" title="${title}"><span>${t}</span></button>`).join('')}</div>
  <button class="quiet" data-do="number" title="번호 모양과 시작 번호">번호</button>${tool('looks', 'palette', '모양', '색, 글꼴, 들여쓰기, 줄 간격, 용지')}</div>
  <div class="outlineMenu" tabindex="-1" hidden></div>
  <div class="outFormat" role="group" aria-label="선택한 글 꾸미기" hidden>
  <button class="quiet" data-format="strong">강조</button><button class="quiet" data-format="italic">기울임</button>
  <div class="swatches">${inkButtons()}</div>
  <button class="quiet" data-format="clear">기본</button></div>
  <div class="outNarrow xs muted" hidden></div>
  <div class="outlinePages"><md-text outline aria-label="목차표" placeholder="연구 주제&#10;1. 비교할 내용&#10;    1) 핵심 근거"></md-text></div>`;
  const pages = box.querySelector('.outlinePages'),
    el = pageIn(box),
    list = box.querySelector('.outlineMenu'),
    bar = box.querySelector('.outFormat'),
    open = (name) => openMenu(box, name);
  pages.addEventListener('input', () => {
    if (box.filling) return;
    const text = el.value;
    if (outlineText(text) !== outlineNow().text) writeOutline(text);
    drawOutline();
  });
  let frame;
  function selectionBar() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      bar.hidden = true;
      if (!box.isConnected || !list.hidden || !el.view.hasFocus) return;
      const { main } = el.view.state.selection;
      if (main.empty) return;
      const r = el.view.coordsAtPos(main.head), b = box.getBoundingClientRect(), top = pages.getBoundingClientRect().top;
      if (!r || r.bottom < top || r.top > b.bottom) return;
      const color = el.selectionColor;
      bar.querySelectorAll('[data-format^="#"]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.format === color));
      const picker = bar.querySelector('input');
      picker.value = color || lastInk;
      picker.parentNode.style.setProperty('--tone', color && !lookColors.some(([c]) => c === color) ? color : '');
      bar.hidden = false;
      bar.style.left = Math.max(4, Math.min(b.width - bar.offsetWidth - 4, r.left - b.left - bar.offsetWidth / 2)) + 'px';
      bar.style.top = (r.top - bar.offsetHeight - 6 < top ? r.bottom + 6 : r.top - bar.offsetHeight - 6) - b.top + 'px';
    });
  }
  pages.addEventListener('level', () => {
    showLevel(box);
    selectionBar();
  });
  pages.addEventListener('scroll', selectionBar, true);
  pages.addEventListener('focusin', selectionBar);
  pages.addEventListener('focusout', selectionBar);
  pages.addEventListener('keydown', (e) => {
    if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyH' && !el.view.state.selection.main.empty) {
      e.preventDefault();
      el.format(lastInk);
    }
  });
  box.addEventListener('change', (e) => {
    const input = e.target;
    if (input.type !== 'color') return;
    if (bar.contains(input)) {
      lastInk = input.value;
      el.format(lastInk);
      el.focus();
    } else {
      setLook(input.name, input.value);
      drawLooks(box);
    }
  });
  pages.addEventListener('contextmenu', (e) => {
    if (e.shiftKey) return;
    e.preventDefault();
    list.innerHTML = `<button class="menuitem" data-do="undo">실행 취소</button><button class="menuitem" data-do="redo">다시 실행</button><hr><button class="menuitem" data-do="cut">잘라내기</button><button class="menuitem" data-do="copyText">복사</button><button class="menuitem" data-do="paste">붙여넣기</button>`;
    open('history');
    const r = box.getBoundingClientRect();
    list.style.left = Math.max(4, Math.min(e.clientX - r.left, r.width - list.offsetWidth - 4)) + 'px';
    list.style.top = Math.max(4, Math.min(e.clientY - r.top, r.height - list.offsetHeight - 4)) + 'px';
  });
  box.addEventListener('mousedown', (e) => {
    if (e.target.closest('.outlineTools, .outFormat, .outNumber')) e.preventDefault();
    if (e.target.closest('.outlinePages')) open('');
  }, true);
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || (list.hidden && bar.hidden)) return;
    bar.hidden = true;
    e.stopPropagation();
    open('');
    pageIn(box).focus();
  });
  box.addEventListener('submit', (e) => {
    e.preventDefault();
    renameOutline(list.dataset.id, list.dataset.day, e.target.elements[0].value);
    open('');
    drawOutline();
    pageIn(box).focus();
  });
  box.addEventListener('change', (e) => {
    const field = e.target;
    if (!field.matches('.lookMeasure [type=number]')) return;
    if (field.value && field.validity.valid) setLook(field.name, field.valueAsNumber);
    else field.value = looksNow()[field.name];
    updateMeasure(field);
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.target.matches('.lookMeasure [type=number]')) {
      e.preventDefault();
      list.focus();
    }
  });
  function updateMeasure(field) {
    const row = field.closest('.lookMeasure'),
      range = row.querySelector('[type=range]'),
      value = field.valueAsNumber;
    if (field === range) row.querySelector('[type=number]').value = value;
    else range.value = value;
    range.style.setProperty('--at', value - range.min);
    if (box.dataset.compact === 'true') row.querySelector('output').textContent = appliedValue(field.name, value);
  }
  box.addEventListener('input', (e) => {
    const { name, value } = e.target;
    if (name === 'compact') {
      const { view } = el,
        { head } = view.state.selection.main,
        scroll = sheets ? pages : view.scrollDOM,
        bounds = scroll.getBoundingClientRect(),
        before = view.coordsAtPos(head);
      setLook(name);
      // Changing density can move the current paragraph by several sheets.
      if (before && before.bottom >= bounds.top && before.top <= bounds.bottom)
        scroll.scrollTop += view.coordsAtPos(head).top - before.top;
      drawLooks(box);
      return;
    }
    if (name === 'start' && e.target.validity.valid && value) {
      el.restart(+value);
      list.querySelector('output').textContent = el.numbering.current;
    }
    if (!e.target.matches('.lookMeasure input') || !value || !e.target.validity.valid) return;
    if (e.target.type === 'range') setLook(name, +value);
    updateMeasure(e.target);
  });
  box.addEventListener('click', (e) => {
    const at = (s) => e.target.closest(s),
      act = at('[data-do]')?.dataset.do,
      { level, across, to, of, look, v } = at('[data-level], [data-across], [data-to], [data-of], [data-look]')?.dataset || {},
      source = at('.outSource');
    if (source) return openSource(source);
    const format = at('[data-format]')?.dataset.format,
      mark = at('.outNumber');
    if (mark) {
      el.enter(el.view.posAtDOM(mark.closest('.cm-line')));
      drawNumbers(box);
      return open('number');
    }
    if (format) {
      if (format.startsWith('#')) lastInk = format;
      el.format(format);
    } else if (level) el.level = +level;
    else if (across) setLook('columns', +across);
    else if (look === 'level') return drawLooks(box, +v);
    else if (look) {
      setLook(look, v);
      return list.dataset.shows === 'number' ? drawNumbers(box) : drawLooks(box);
    } else if (act === 'page') el.split();
    else if (act === 'restart' || act === 'continue') {
      el.restart(act === 'restart' ? 1 : 0);
      drawNumbers(box);
      return list.querySelector('input')?.select();
    } else if (act === 'up' || act === 'down') el.move(act === 'up' ? -1 : 1);
    else if (act === 'undo' || act === 'redo') el.history(act === 'undo');
    else if (act === 'cut' || act === 'copyText' || act === 'paste') {
      el.focus();
      if (act === 'paste') pasteWords(el);
      else box.ownerDocument.execCommand(act === 'cut' ? 'cut' : 'copy');
    } else if (act === 'window') {
      openOutline();
      if (outlineShown()) {
        if (inlineOutline()) detachInlineOutline();
        else detachOutline();
      }
    } else if (act === 'copy') copyOutline(at('[data-do]'));
    else if (act === 'looks' || act === 'pick' || act === 'number') {
      const name = list.dataset.shows === act && !list.hidden ? '' : act;
      if (name === 'looks') drawLooks(box, pageIn(box).level);
      else if (name === 'number') drawNumbers(box);
      else if (name) list.innerHTML = outlineList();
      return open(name);
    } else if (act === 'rename') {
      const { id, day } = outlineNow();
      Object.assign(list.dataset, { id, day });
      open('rename');
      list.innerHTML = `<form class="flex"><input maxlength="40" aria-label="목차표 이름" value="${esc(outlineNow().title)}"><button class="btn primary">바꾸기</button></form>`;
      return list.querySelector('input').select();
    } else if (act === 'drop') {
      const { id, day } = outlineNow();
      Object.assign(list.dataset, { id, day });
      open('drop');
      list.innerHTML = `<p>‘${esc(outlineNow().title)}’의 글을 모두 삭제합니다. 되돌릴 수 없습니다.</p><div class="flex"><span class="grow"></span><button class="btn" data-do="pick">취소</button><button class="btn warn" data-do="dropped">삭제</button></div>`;
      return;
    } else if (act === 'dropped') dropOutline(list.dataset.id, list.dataset.day);
    else if (act === 'export') exportOutline(outlineNow());
    else if (act === 'new') newOutline(outlineOf(outlineOn.id));
    else if (to) turnOutline(to);
    else if (of) turnOutline(lastOutline(of));
    else return at('.outlineMenu') || open('');
    open('');
    if (act !== 'copy' && act !== 'window') pageIn(box).focus();
  });
  drawOutline();
  if (own) {
    const win = box.ownerDocument.defaultView;
    win.addEventListener('resize', () => layoutSheets(box));
    win.document.fonts.ready.then(() => layoutSheets(box));
  }
}
async function pasteWords(el) {
  const win = el.ownerDocument.defaultView;
  try {
    const text = await win.navigator.clipboard.readText();
    if (!el.view.hasFocus || !text) return;
    const data = new win.DataTransfer();
    data.setData('text/plain', text);
    el.view.contentDOM.dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  } catch {
    toast('붙여넣기 단축키를 사용하세요.', true);
  }
}
function openMenu(box, name) {
  const list = box.querySelector('.outlineMenu');
  list.style.left = list.style.top = '';
  list.dataset.shows = name;
  list.hidden = !name;
  if (name) list.focus(); // Safari gives a button no focus, and Escape has to come from here
  for (const act of ['pick', 'looks', 'number']) box.querySelector(`[data-do=${act}]`).setAttribute('aria-expanded', act === name);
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
  return `${all.map((p) => row(`data-to="${p.id}"`, esc(outlineTitle(p)), p.id === id)).join('')}<hr>${act('new', 'plus', '새 목차표')}${act('export', 'download', 'Markdown 내보내기…')}${act('rename', 'pencil', '이름 바꾸기')}${all.length > 1 || outlineNow().text ? act('drop', 'trash-2', '삭제') : ''}
  <hr><h3 class="xs muted">다른 프로젝트</h3>${others.map((p) => row(`data-of="${p.id}"`, indent(p) + dot(p) + ' ' + esc(p.name))).join('')}${own === 'all' ? '' : row('data-of="all"', '프로젝트 없음')}`;
}
function showLevel(box) {
  const { level } = pageIn(box);
  box.querySelector('[data-do=number]').disabled = level === 4;
  box.querySelectorAll('.outlineTools [data-level]').forEach((b) => {
    b.classList.toggle('current', +b.dataset.level === level);
    b.setAttribute('aria-pressed', +b.dataset.level === level);
  });
}
function layoutSheets(box) {
  const el = pageIn(box);
  if (!el?.view.flow || !box.isConnected) return;
  const width = el.parentElement.clientWidth;
  if (!width) return;
  const chosen = looksNow().columns,
    columns = Math.max(1, Math.min(chosen, Math.floor(width / 200))),
    paper = Math.min(794, width - 20),
    pad = Math.round(paper * 0.04),
    gap = 18,
    wide = (paper - 2 * pad - gap * (columns - 1)) / columns,
    note = box.querySelector('.outNarrow');
  note.hidden = chosen === columns;
  if (!note.hidden) note.textContent = `현재 ${columns}단 표시 · 창이 좁습니다`;
  box.querySelector('[data-do=page] span').textContent = columns > 1 ? '단 나누기' : '쪽 나누기';
  el.style.width = paper + 'px';
  el.view.flow({ wide, columns, gap, pad, high: Math.round(paper * Math.SQRT2) - 2 * pad, apart: 14 });
}
// The outline as it is now, wherever it is shown
function drawOutline() {
  const boxes = outlineBoxes();
  if (!boxes.length) return;
  const { id, day, text, title } = outlineNow(),
    p = outlineOwner(id),
    name = p?.name || (outlineOf(id) === 'all' ? '프로젝트 없음' : '');
  for (const box of boxes) {
    put(box.querySelector('.outlinePick'), `${dot(p)}<span class="truncate"><b>${esc(title)}</b> <span class="muted">${esc(name)}</span></span>${ic('chevron-down', 13)}`);
    const shows = `${id} ${day}`, el = pageIn(box);
    if (box.shows !== shows) {
      box.shows = shows;
      openMenu(box, '');
      el.turnTo(text);
      el.view.dispatch({ selection: { anchor: text.length } });
      box.wears = null;
    } else if (outlineText(el.value) !== text) {
      box.filling = true;
      try {
        el.follow(text);
      } finally {
        box.filling = false;
      }
    }
    wear(box);
    showLevel(box);
  }
  if (outlineShown()) outlineWindow.document.title = [title, p?.name].filter(Boolean).join(' · ');
}
// How the levels look, for all outlines and on every computer. What was not changed is not kept.
const plainLooks = { color0: '#c2311f', color1: '#1d5bc4', color2: '#1c2f2c', color3: '#5a696e', color4: '#1c2f2c', size0: 19, size1: 16, size2: 14.5, size3: 13.5, size4: 13.5, bold0: true, bold1: true, bold2: false, bold3: false, bold4: false, italic0: false, italic1: false, italic2: false, italic3: false, italic4: false, compact: false, indent: 24, spacing: 150, columns: 1, shape0: '없음', shape1: '1.', shape2: '1)', shape3: '–', font: '', paper: '' },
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
  if ($('#outlineCompact')) $('#outlineCompact').checked = looksNow().compact;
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
// Compact mode changes only the display. A value already below a limit stays as small as the writer chose.
function compactValue(name, value) {
  if (name === 'indent') return Math.round(value * 2 / 3);
  if (name === 'spacing') return Math.max(120, Math.round(value * 0.9));
  return Math.min(value, Math.max(12.5, Math.round(value * 0.88 * 2) / 2));
}
const appliedValue = (name, value) => `적용 ${compactValue(name, value)}${name === 'spacing' ? '%' : 'px'}`;
function wear(box) {
  if (box.wears === looksKept()) return;
  box.wears = looksKept();
  const l = looksNow();
  box.dataset.compact = l.compact;
  if (l.compact) {
    for (const key of ['indent', 'spacing', 'size0', 'size1', 'size2', 'size3', 'size4']) l[key] = compactValue(key, l[key]);
  }
  for (let i = 0; i < outlineLevels.length; i++) {
    const say = (name, v) => box.style.setProperty(`--${name}${i}`, v);
    say('color', l['color' + i]);
    say('size', l['size' + i] + 'px');
    say('weight', l['bold' + i] ? (i ? 600 : 700) : 400);
    say('style', l['italic' + i] ? 'italic' : 'normal');
  }
  box.style.setProperty('--indent', l.indent + 'px');
  box.style.setProperty('--spacing', l.spacing / 100);
  box.querySelectorAll('[data-across]').forEach((b) => {
    b.classList.toggle('current', +b.dataset.across === l.columns);
    b.setAttribute('aria-pressed', +b.dataset.across === l.columns);
  });
  pageIn(box).shapes = [l.shape0, l.shape1, l.shape2, l.shape3];
  // On ruled paper all rows are as high as the largest words need.
  box.style.setProperty('--row', Math.ceil(Math.max(...outlineLevels.map((_, i) => l['size' + i])) * (l.spacing + 10) / 200) * 2 + 'px');
  Object.assign(box.dataset, { font: l.font, paper: l.paper });
  box.querySelectorAll('tex-math').forEach((x) => x.fit());
  layoutSheets(box);
}
function drawNumbers(box) {
  const el = pageIn(box), { level } = el, { start, current } = el.numbering,
    shape = looksNow()['shape' + level],
    list = box.querySelector('.outlineMenu');
  list.innerHTML = `<div class="outlineLooks">
  ${level && !['–', '•', '없음'].includes(shape) ? `<h3 class="xs muted">이 줄의 번호</h3>
  <div class="line"><div class="segment"><button data-do="continue" class="${!start ? 'current' : ''}">이어서</button><button data-do="restart" class="${start ? 'current' : ''}">새로 시작</button></div>
  ${start ? `<input type="number" name="start" min="1" max="9999" aria-label="시작 번호" value="${start}">` : ''}</div>
  <p class="hint">이 줄에 표시할 번호 <output>${esc(current)}</output></p><hr>` : ''}
  <h3 class="xs muted">이 단계의 모양 · 모든 목차표</h3>
  <div class="numberShapes">${outlineShapes.map((v) => `<button class="quiet" data-look="shape${level}" data-v="${v}" aria-pressed="${v === shape}">${v}</button>`).join('')}</div>
  <hr><div class="line"><b>줄 이동</b><button class="quiet" data-do="up">↑ 위로</button><button class="quiet" data-do="down">↓ 아래로</button></div></div>`;
  list.focus();
}
function inkButtons(level, color = '') {
  const local = level === undefined, name = local ? '선택한 글' : '이 단계',
    picked = color && !lookColors.some(([c]) => c === color);
  return lookColors.map(([c, label]) => `<button ${local ? `data-format="${c}"` : `data-look="color${level}" data-v="${c}"`} style="--tone:${c}" title="${local ? '글자색 · ' : ''}${label}" aria-label="${name} · ${label}" aria-pressed="${c === color}"></button>`).join('') +
    `<label class="ownInk" title="${name} 색상 직접 고르기" ${picked ? `style="--tone:${esc(color)}"` : ''}><input type="color" name="${local ? 'ink' : 'color' + level}" aria-label="${name} 색상 직접 고르기" value="${esc(color || lastInk)}"></label>`;
}
// What the looks are changed with: buttons and sliders, first for a level and then for all.
function drawLooks(box, level = +box.querySelector('.outlineMenu [data-look=level].current').dataset.v) {
  const l = looksNow(),
    group = (name, label, list) => `<div class="line"><b>${label}</b><div class="segment" role="group" aria-label="${label}">${list.map(([v, t]) => `<button data-look="${name}" data-v="${v}" class="${v === (name === 'level' ? level : l[name]) ? 'current' : ''}" aria-pressed="${v === (name === 'level' ? level : l[name])}"><span>${t}</span></button>`).join('')}</div></div>`,
    toggle = (name, t) => `<button class="look-${name} ${l[name + level] ? 'current' : ''}" data-look="${name + level}" aria-pressed="${l[name + level]}"><span>${t}</span></button>`,
    slide = (name, label, min, max, step, ticks) => `<div class="line lookMeasure" data-name="${name}"><b>${label}</b><span class="slider" style="--last:${max - min}"><input type="range" name="${name}" aria-label="${label}" min="${min}" max="${max}" step="${step}" value="${l[name]}" style="--at:${l[name] - min}"><span class="lookTicks" aria-hidden="true">${ticks.map((v) => `<i style="left:${(v - min) / (max - min) * 100}%"></i>`).join('')}<i class="lookDefault" style="left:${(plainLooks[name] - min) / (max - min) * 100}%" title="기본 ${plainLooks[name]}${name === 'spacing' ? '%' : 'px'}"></i></span></span><label class="lookNumber"><input type="number" name="${name}" aria-label="${label} 설정값" min="${min}" max="${max}" step="${step}" value="${l[name]}"><span>${name === 'spacing' ? '%' : 'px'}</span></label><output ${l.compact ? '' : 'hidden'}>${l.compact ? appliedValue(name, l[name]) : ''}</output></div>`,
    list = box.querySelector('.outlineMenu'),
    at = [...list.querySelectorAll('button, input')].indexOf(box.ownerDocument.activeElement);
  list.innerHTML = `<div class="outlineLooks"><label class="line density"><span class="grow"><b>촘촘하게 보기</b><small class="hint">${l.compact ? '설정값 입력 · 아래는 적용값' : '글자와 간격을 함께 줄입니다'}</small></span><input class="switch" type="checkbox" name="compact" ${l.compact ? 'checked' : ''}></label>
  <hr>${group('level', '단계', outlineLevels.map(([t], i) => [i, t]))}
  <div class="line"><b>색</b><div class="swatches" role="group" aria-label="색">${inkButtons(level, l['color' + level])}</div></div>
  <div class="line"><b>글자</b><div class="segment toggles">${toggle('bold', '굵게')}${toggle('italic', '기울임')}</div></div>
  <div class="lookMeasures">${slide('size' + level, '크기', 11, 30, 0.5, [12, 16, 20, 24, 28])}${slide('indent', '들여쓰기', 0, 60, 1, [0, 12, 24, 36, 48, 60])}${slide('spacing', '줄 간격', 120, 240, 1, [120, 150, 180, 210, 240])}<span class="lookScaleHint hint">굵은 눈금은 기본값</span></div><hr>${group('font', '글꼴', [['', '고딕'], ['serif', '명조'], ['mono', '고정폭']])}${group('paper', '용지', [['', '무지'], ['lines', '줄'], ['grid', '모눈']])}
  <div class="flex"><span class="hint grow">모든 목차표에 적용합니다.</span><button class="quiet" data-look="plain">${ic('rotate-ccw', 14)}<span>처음으로</span></button></div></div>`;
  list.querySelectorAll('button, input')[at]?.focus();
}
// The project stays mounted beneath the editor, retaining its scroll and the button to return to.
function showOutline(id, day = '', at, inline = prefs.outlineInline) {
  if (!inline) {
    openOutline(id, day, at);
    if (outlineWindow && !outlineWindow.closed) return;
  }
  if (day) outlineOn = { id, day };
  else if (id) turnOutline(id);
  else outlineOfHere();
  let box = inlineOutline();
  if (!box) {
    modal(outlineName, '<div class="outlineBox"></div>', '', 'inlineOutline');
    box = inlineOutline();
    fillOutline(box);
    const veil = box.closest('.veil');
    veil.addEventListener('click', (e) => {
      if (e.target !== veil && !e.target.closest('[data-a=close]')) return;
      e.stopImmediatePropagation();
      closeInlineOutline();
    }, true);
    box.closest('.inlineOutline').addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.stopPropagation();
      e.preventDefault();
      closeInlineOutline();
    });
    document.fonts.ready.then(() => layoutSheets(box));
  } else drawOutline();
  const el = pageIn(box);
  if (at !== undefined) el.enter(at);
  else el.focus();
  return el;
}
function closeInlineOutline() {
  if (inlineOutline()) closeModal(true);
}
addEventListener('resize', () => {
  const box = inlineOutline();
  if (box) layoutSheets(box);
});
function detachInlineOutline() {
  const box = inlineOutline();
  if (!box || !outlineShown()) return;
  const selection = pageIn(box).view.state.selection.main,
    editor = pageIn(outlineShown());
  editor.view.dispatch({ selection: { anchor: selection.anchor, head: selection.head }, scrollIntoView: true });
  closeInlineOutline();
  editor.focus();
}
// The window belongs to this page and goes with it.
function openOutline(id, day = '', at) {
  outlineJump = at;
  if (day) outlineOn = { id, day };
  else if (id) turnOutline(id);
  else outlineOfHere();
  if (outlineWindow && !outlineWindow.closed) {
    drawOutline();
    if (outlineShown() && at !== undefined) pageIn(outlineShown()).enter(at);
    return raise(outlineWindow);
  }
  outlineWindow = window.open('outline.html', 'dayfolioOutline', 'popup,width=480,height=720');
  if (!outlineWindow) toast('새 창이 차단되었습니다. 새 창을 사용하려면 팝업을 허용해 주세요.', true);
}
// Return to the previous tab only once the popup has opened.
function detachOutline() {
  const side = reader?.tab === 'outline' && reader.el.querySelector('.paperOutline md-text');
  if (!side) return;
  const { anchor, head } = side.view.state.selection.main,
    editor = pageIn(outlineShown());
  editor.view.dispatch({ selection: { anchor, head }, scrollIntoView: true });
  reader.outlineSide = false;
  reader.sheet = false;
  pdfPlace();
  editor.focus();
}
// Called by outline.html. A project without its outline yet begins with the cursor in it.
function outlineReady(win) {
  outlineWindow = win;
  setupRefLinks(win.document);
  fillOutline(win.document.body.firstElementChild);
  if (inlineOutline()) detachInlineOutline();
  else if (reader?.tab === 'outline') detachOutline();
  else pageIn(outlineShown()).focus();
  if (outlineJump !== undefined) pageIn(outlineShown()).enter(outlineJump);
  outlineJump = undefined;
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
      return (level === null ? outlineLine(0, words) : l.slice(0, from) + words) + page;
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
  closeInlineOutline();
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
// Card actions keep their own target while another editor can remain open.
function outlineCardAction(button) {
  const { id, day, outlineAction: action } = button.dataset, target = outlineEntry(id, day);
  if (action === 'export') return exportOutline(target);
  if (action === 'window') return showOutline(id, day, undefined, !prefs.outlineInline);
  if (action === 'rename') {
    modal('목차표 이름 바꾸기', `<form class="outlineRename flex"><input maxlength="40" aria-label="목차표 이름" value="${esc(target.title)}"><button class="btn primary">바꾸기</button></form>`, '', 'compact');
    const form = document.querySelector('.outlineRename');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      renameOutline(id, day, form.elements[0].value);
      closeModal();
    });
    form.elements[0].select();
  } else {
    modal('목차표 삭제', `<p>‘${esc(target.title)}’의 글을 모두 삭제합니다. 되돌릴 수 없습니다.</p>`, `<button class="btn" data-a="close">취소</button><button class="btn warn" data-outline-confirm>삭제</button>`, 'compact');
    document.querySelector('[data-outline-confirm]').addEventListener('click', () => {
      dropOutline(id, day);
      closeModal();
    });
  }
}
// From the day on which it was begun, or from the files of its project
document.addEventListener('click', (e) => {
  if (locked) return;
  const action = e.target.closest('[data-outline-action]');
  if (action) return outlineCardAction(action);
  const b = e.target.closest('[data-outline]');
  if (b) showOutline(b.dataset.outline, b.closest('#dayNotes') ? selected : '');
});
