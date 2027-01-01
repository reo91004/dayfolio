'use strict';
// Papers inside the app: a first look under the pointer, and a reader beside the day. Mozilla pdf.js
// (app/web/pdfjs, built by packaging/pdf) is loaded when the first PDF is shown. A quote in the journal or in a
// note (notes.js) is all that is kept of a highlight: `[name.pdf 3쪽](#pdf-<12 of its sha256>-3)` under the quoted
// lines.
// Word and Hangul documents open in the same reader. documents.js draws them.
// The WebKit of macOS 15 cannot go through a stream with `for await`, as pdf.js does to read the text of a page.
ReadableStream.prototype[Symbol.asyncIterator] ??= async function* () {
  const parts = this.getReader();
  try {
    for (let part; !(part = await parts.read()).done; ) yield part.value;
  } finally {
    parts.releaseLock();
  }
};
let pdfLibrary = null;
function pdfLib() {
  return (pdfLibrary ||= (async () => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'pdfjs/view.css';
    document.head.append(css);
    const lib = await import('./pdfjs/view.js');
    lib.GlobalWorkerOptions.workerSrc = 'pdfjs/worker.js';
    return lib;
  })());
}
// Every document gets a worker of its own, which ends with it. A file is read in the parts that are shown.
function pdfLoad(lib, source) {
  // The worker fetches these, and an address without the start would be taken from the worker's own folder.
  const at = (dir) => new URL(`pdfjs/${dir}/`, location.href).href;
  return lib.getDocument({
    ...source,
    cMapUrl: at('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: at('standard_fonts'),
    iccUrl: at('iccs'),
    wasmUrl: at('wasm'),
    isEvalSupported: false,
    // Without it WebKit copies the picture of the page again for every letter that is selected or written over it.
    enableHWA: true,
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize: 1 << 18,
  });
}

// A paper is a file of the journal (date, id) or of a shared post (room, post, file).
const isPdf = (name) => /\.pdf$/i.test(name);
const isPaper = (name) => /\.(pdf|docx|hwpx?)$/i.test(name);
function journalPaper(date, f) {
  return { name: f.name, size: f.size, sha: (f.sha256 || f.id).slice(0, 12), date, id: f.id, url: fileURL(date, f, true) };
}
function paperBySha(sha) {
  for (const [d, v] of journalDays()) {
    const f = (v.files || []).find((f) => isPaper(f.name) && (f.sha256 || f.id).startsWith(sha));
    if (f) return journalPaper(d, f);
  }
}
// What an element of the page stands for, if it shows or names a paper.
function paperAt(target) {
  const el = target.closest?.('a[href], [data-shared-pdf]');
  if (!el || app?.demo) return;
  if (el.dataset.sharedPdf) {
    const [post, id] = el.dataset.sharedPdf.split(':'),
      f = postByID(post)?.files.find((f) => f.id === id);
    return f && { el, paper: { name: f.name, size: +f.size, sha: f.sha256.slice(0, 12), shared: { room: spaceID, post, file: f } } };
  }
  const u = new URL(el.href);
  if (u.origin !== location.origin || !u.pathname.endsWith('/file') || !u.searchParams.get('view')) return;
  const date = u.searchParams.get('date'),
    id = u.searchParams.get('id'),
    v = journalDays().find(([d]) => d === date)?.[1],
    f = v?.files?.find((f) => f.id === id);
  return f && isPaper(f.name) ? { el, paper: journalPaper(date, f) } : undefined;
}

// Files of a shared space come over a slow relay, so the last ones stay in memory.
const fetched = new Map(),
  keepBytes = 64 << 20;
async function pdfSource(paper, signal, progress) {
  if (!paper.shared) return { url: paper.url };
  const { room, post, file } = paper.shared;
  let data = fetched.get(file.sha256);
  if (!data) {
    const res = await fetch('api/peek', {
      method: 'POST',
      headers: { 'X-Dayfolio': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, post, peer: file.id, shared: file }),
      signal,
    });
    if (!res.ok) throw Error((await res.json()).error);
    data = new Uint8Array(paper.size);
    let got = 0;
    for (const reader = res.body.getReader(); ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      data.set(value, got);
      got += value.length;
      progress?.(got / paper.size);
    }
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (sha !== file.sha256) throw Error('공유 자료가 변경되었거나 누락되었습니다');
    if (data.length <= keepBytes) {
      fetched.set(file.sha256, data);
      let total = [...fetched.values()].reduce((a, x) => a + x.length, 0);
      for (const [k, x] of fetched) if (total > keepBytes) fetched.delete(k), (total -= x.length);
    }
  }
  return { data: data.slice() }; // pdf.js takes the bytes over
}
function pdfProblem(e) {
  if (e?.name === 'PasswordException') return '암호가 걸린 PDF라서 여기서는 볼 수 없습니다.';
  if (e?.name === 'InvalidPDFException') return 'PDF를 읽지 못했습니다. 파일이 손상되었을 수 있습니다.';
  if (e?.name === 'ResponseException' || e?.name === 'MissingPDFException') return '이 컴퓨터에 없는 파일입니다. 동기화가 끝나면 다시 열어 보세요.';
  if (e?.name === 'TypeError') return '파일을 받지 못했습니다. 연결을 확인하고 다시 열어 보세요.';
  // The app's own messages are plain errors. What else pdf.js throws is about a file it cannot read.
  return e?.name === 'Error' ? e.message : 'PDF를 읽지 못했습니다. 파일이 손상되었을 수 있습니다.';
}

// Buttons made by the app's helpers name an action of the page, which these do not have.
const pdfOwn = (el) => el.querySelectorAll('[data-a]').forEach((b) => b.removeAttribute('data-a'));

// The covers of a project's papers: the top of the first page, drawn one after another once they are in sight, and kept
// until the window closes.
// shortcut: they are drawn anew after a restart. Keep them on disk when a page of papers takes seconds to fill.
const covers = new Map();
let covering = null;
function drawCovers() {
  covering?.disconnect();
  const waiting = new Set();
  let busy = false;
  covering = new IntersectionObserver(async (seen, me) => {
    for (const { target, isIntersecting } of seen) waiting[isIntersecting ? 'add' : 'delete'](target);
    if (busy) return;
    busy = true;
    for (const el of waiting) waiting.delete(el), me.unobserve(el), el.isConnected && (await drawCover(el));
    busy = false;
  });
  for (const el of $$('#study .sheet > .pdf')) covering.observe(el.parentElement);
}
async function drawCover(sheet) {
  const { paper } = paperAt(sheet);
  let task;
  try {
    const lib = await pdfLib();
    task = pdfLoad(lib, await pdfSource(paper));
    const page = await (await task.promise).getPage(1),
      { width, height } = page.getViewport({ scale: 1 }),
      canvas = document.createElement('canvas');
    canvas.width = 260 * devicePixelRatio;
    canvas.height = canvas.width * 0.75;
    // Without most of the margins, so that a title can be read. A slide is shown whole.
    const cut = width < height ? 0.05 : 0,
      scale = canvas.width / width / (1 - 2 * cut);
    await page.render({ canvas, viewport: page.getViewport({ scale, offsetX: -cut * width * scale, offsetY: -cut * width * 0.6 * scale }) }).promise;
    const image = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.9));
    // Another choice of files can have asked for the same one meanwhile.
    if (!covers.has(sheet.dataset.sheet)) covers.set(sheet.dataset.sheet, URL.createObjectURL(image));
    sheet.innerHTML = `<img alt="" src="${covers.get(sheet.dataset.sheet)}">`;
    appear(sheet.firstElementChild, { opacity: 0 }, 200);
  } catch {
    // One that cannot be read keeps its sign, and says why when it is opened.
  } finally {
    task?.destroy();
  }
}

// The first look: a card beside the file while the pointer rests on it, or while it has the keyboard focus.
let peek = null;
const smallShared = 2 << 20;
function peekSoon(found) {
  if (peek?.el === found.el) return clearTimeout(peek.leaving);
  peekEnd();
  const s = found.paper.shared;
  if (s && found.paper.size > smallShared && !fetched.has(s.file.sha256)) return;
  found.el.removeAttribute('title'); // the system's tooltip would lie over the card
  peek = { ...found, page: 1, stop: new AbortController() };
  peek.wait = setTimeout(peekShow, 350, peek);
}
function peekEnd() {
  if (!peek) return;
  const p = peek;
  peek = null;
  clearTimeout(p.wait);
  clearTimeout(p.leaving);
  p.stop.abort();
  p.render?.cancel();
  p.task?.destroy();
  p.card?.remove();
}
function peekLeaving() {
  if (!peek) return;
  if (!peek.card) return peekEnd();
  clearTimeout(peek.leaving);
  peek.leaving = setTimeout(peekEnd, 180);
}
async function peekShow(p) {
  if (!p.el.isConnected || document.querySelector('#overlay .modal')) return peekEnd();
  const card = (p.card = document.createElement('div'));
  card.id = 'pdfPeek';
  card.innerHTML = `<button class="pdfPeekPage" title="열기" aria-label="${esc(p.paper.name)} 열기"><span class="waiting">${ic('loader-circle', 20)}</span></button>
  <div class="pdfPeekFoot"><span class="grow"><span class="truncate strong sm">${esc(p.paper.name)}</span><span class="xs muted">${bytes(p.paper.size)}<span class="pdfPeekCount"></span></span></span>
  ${icon('chevron-left', '', '이전 쪽', '', 'small back', 15)}<span class="xs muted pdfPeekAt"></span>${icon('chevron-right', '', '다음 쪽', '', 'small on', 15)}</div>`;
  pdfOwn(card);
  document.body.append(card);
  peekPlace(p);
  appear(card, { opacity: 0, transform: 'scale(.97)' }, 220);
  card.onpointerenter = () => clearTimeout(p.leaving);
  card.onpointerleave = peekLeaving;
  card.onmousedown = (e) => e.preventDefault(); // typing goes on
  card.querySelector('.pdfPeekPage').onclick = () => openPdf(p.paper, { page: p.page, from: p.el });
  card.querySelector('.back').onclick = () => peekTurn(p, -1);
  card.querySelector('.on').onclick = () => peekTurn(p, 1);
  let turned = 0;
  card.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (e.timeStamp - turned > 250 && Math.abs(e.deltaY) > 3) (turned = e.timeStamp), peekTurn(p, Math.sign(e.deltaY));
    },
    { passive: false },
  );
  try {
    const lib = await pdfLib(),
      source = await pdfSource(p.paper, p.stop.signal);
    if (peek !== p) return;
    p.task = pdfLoad(lib, source);
    p.doc = await p.task.promise;
    if (peek !== p) return;
    card.querySelector('.pdfPeekCount').textContent = ` · ${p.doc.numPages}쪽`;
    await peekDraw(p);
  } catch (e) {
    if (peek === p) card.querySelector('.pdfPeekPage').innerHTML = `<span class="hint">${esc(pdfProblem(e))}</span>`;
  }
}
function peekTurn(p, step) {
  const to = p.page + step;
  if (!p.doc || to < 1 || to > p.doc.numPages) return;
  p.page = to;
  peekDraw(p).catch(() => {});
}
async function peekDraw(p) {
  const n = p.page,
    page = await p.doc.getPage(n);
  if (peek !== p || n !== p.page) return;
  const size = page.getViewport({ scale: 1 }),
    fit = Math.min(264 / size.width, 340 / size.height),
    view = page.getViewport({ scale: fit * devicePixelRatio }),
    canvas = document.createElement('canvas');
  canvas.width = view.width;
  canvas.height = view.height;
  canvas.style.width = size.width * fit + 'px';
  p.render?.cancel();
  p.render = page.render({ canvas, viewport: view });
  await p.render.promise;
  p.card.querySelector('.pdfPeekPage').replaceChildren(canvas);
  p.card.querySelector('.pdfPeekAt').textContent = `${n} / ${p.doc.numPages}`;
  peekPlace(p);
}
// Beside the file, on the side with more room, and inside the window.
function peekPlace(p) {
  const at = p.el.getBoundingClientRect(),
    w = p.card.offsetWidth,
    h = p.card.offsetHeight;
  let left = at.left - w - 10,
    top = at.top + at.height / 2 - h / 2;
  if (left < 8) left = at.right + 10;
  if (left + w > innerWidth - 8) {
    left = Math.min(at.left, innerWidth - w - 8);
    top = at.bottom + h + 8 < innerHeight ? at.bottom + 4 : at.top - h - 4;
  }
  p.card.style.left = Math.max(8, left) + 'px';
  p.card.style.top = Math.max(8, Math.min(top, innerHeight - h - 8)) + 'px';
}
// The file whose reader was closed. The page moves back under a pointer that may still rest on it, and a first look
// at what was just read would be in the way.
let justRead = null;
document.addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse' || e.buttons || locked) return;
  if (peek?.card?.contains(e.target)) return;
  const found = paperAt(e.target);
  if (found && found.el === justRead) return;
  justRead = null;
  if (found && isPdf(found.paper.name) && !found.el.closest('#study')) peekSoon(found);
  else if (peek) peekLeaving();
});
document.documentElement.addEventListener('pointerleave', peekLeaving);
let pdfReturning = false;
document.addEventListener('focusin', (e) => {
  if (!pdfReturning && e.target.matches?.(':focus-visible')) {
    const found = paperAt(e.target);
    if (found && isPdf(found.paper.name) && !found.el.closest('#study')) peekSoon(found);
  }
});
document.addEventListener('focusout', (e) => peek?.el === e.target && peekLeaving());
document.addEventListener('keydown', (e) => e.key !== 'Tab' && peekEnd(), true);
document.addEventListener('input', peekEnd, true); // an input method may send no key
addEventListener('scroll', (e) => peek && !peek.card?.contains(e.target) && peekEnd(), true);

// The reader. It lies beside the day in a wide window and covers the page otherwise.
// words are looked for on the page and marked, as a line of an outline that is from there.
async function openPdf(paper, { page = 0, quoted = '', note = '', words = '', from = document.activeElement } = {}) {
  peekEnd();
  const sought = words && { text: words, page };
  if (sought) sought.asked = sought;
  if (reader?.paper.sha === paper.sha) {
    pdfAway(false);
    reader.quoted = quoted;
    reader.target = reader.sought = sought;
    if (note) openNote(note, true);
    else if (page) pdfGo(page, true);
    return;
  }
  closePdf();
  const el = document.createElement('aside');
  el.id = 'pdfReader';
  el.setAttribute('aria-label', (isPdf(paper.name) ? 'PDF' : '문서') + ' 보기 · ' + paper.name);
  el.innerHTML = `<div class="pdfBar">
   ${icon('files', '', '쪽 미리보기와 목차', '', 'small pdfSideBtn')}
   <span class="grow truncate strong sm pdfName" title="${esc(paper.name)}">${esc(paper.name)}</span>
   <span class="flex pdfPages"><input class="txt pdfPage" inputmode="numeric" aria-label="쪽 번호" value="1" disabled><span class="muted pdfCount">/ –</span></span>
   <span class="flex pdfZoom">${icon('minus', '', '축소', '', 'small out', 15)}<button class="quiet pop pdfScale" title="보기 배율" aria-label="보기 배율" aria-haspopup="dialog"><span>너비</span>${ic('chevrons-up-down', 12)}</button>${icon('plus', '', '확대', '', 'small in', 15)}</span>
   ${icon('search', '', '문서에서 찾기', '', 'small pdfFindBtn')}
   <button class="barBtn noteToggle" title="주석, 질문, 번역">${ic('sticky-note', 16)}<span>주석·질문·번역</span></button>
   <button class="barBtn pdfNotes" title="일지 쓰기">${ic('notebook-pen', 16)}<span>일지</span></button>
   <div class="readerOutline" role="group" aria-label="목차표" ${app.demo || paper.shared ? 'hidden' : ''}>
     <button class="barBtn openOutline" aria-label="목차표">${ic('list-tree', 16)}<span>목차표</span></button>
     <button class="outlineWhere" aria-haspopup="dialog" aria-label="목차표 열 위치 선택" title="목차표 열 위치 선택">${ic('chevron-down', 13)}</button>
   </div>
   ${icon('ellipsis', '', '더 보기', '', 'small pdfMore')}
   ${icon('panel-left', '', '', '', 'small pdfWide')}
   ${icon('x', '', '닫기', '', 'small pdfClose')}
  </div>
  <div class="pdfFind" hidden><input type="search" class="txt" aria-label="문서에서 찾기" placeholder="문서에서 찾기" autocomplete="off"><span class="xs muted pdfFound" role="status"></span>
   ${icon('chevron-down', '', '이전 결과', '', 'small prev', 15)}${icon('chevron-down', '', '다음 결과', '', 'small next', 15)}${icon('x', '', '찾기 닫기', '', 'small done', 15)}</div>
  <div class="pdfBody">
   <nav class="pdfSide" hidden><div class="segment pdfTabs"><button data-tab="thumbs" class="current"><span>쪽</span></button><button data-tab="outline" disabled><span>목차</span></button></div><div class="pdfThumbs"></div><div class="pdfOutline" hidden></div></nav>
   <div class="pdfWrap"><div class="pdfScroll" tabindex="0"><div class="pdfViewer"></div></div><div class="pdfState"><span class="waiting">${ic('loader-circle', 22)}</span><span class="hint"></span></div></div>
  </div>
  <section class="paperNotes" aria-label="주석·질문·번역·목차표">
   ${grip.replace('"grip"', '"grip low"').replace('vertical', 'horizontal').replace('너비', '높이')}
   <div class="segment besideTabs"><button data-beside="day"><span>일지</span></button><button data-beside="notes"><span>주석</span></button><button data-beside="ask"><span>질문</span></button><button data-beside="translation"><span>번역</span></button></div>
   ${icon('x', '', '닫기', '', 'small noteShut')}
   <div class="row noteHead"><b class="sm noteCount"></b></div>
   <div class="flex wrap noteFilter" role="group" aria-label="라벨로 고르기"></div>
   <div class="noteList"></div>
   <div class="ai paperAsk"></div>
   <div class="ai paperTranslation"></div>
   <div class="paperOutline"><div></div></div>
  </section>
  ${grip}
  <div class="pdfSel" role="toolbar" aria-label="고른 문장" hidden>${[
    ['box', 'square', '상자'],
    ['strike', 'strikethrough', '취소선'],
    ['mark', 'highlighter', '형광펜'],
    ['hide', 'eye-off', '가리기'],
    ['ask', 'messages-square', '질문'],
    ['korean', 'languages', '번역'],
    ['quote', 'notebook-pen', '인용'],
    ['quoteTo', 'chevron-down', '', 'title="인용할 항목 고르기" aria-label="인용할 항목 고르기"'],
    ['outline', 'list-tree', '목차표'],
    ['copy', 'copy', '복사'],
  ]
    .map(([name, n, t, more = '']) => `<button class="quiet ${name}" ${more}>${ic(n, t ? 15 : 13)}${t}</button>`)
    .join('')}</div>`;
  const back = document.createElement('button');
  back.id = 'pdfBack';
  back.className = 'btn primary';
  back.innerHTML = ic('file-text', 16) + (isPdf(paper.name) ? '논문으로' : '문서로');
  pdfOwn(el);
  document.body.append(el, back);
  if (!paper.shared) showBacklinks(el.querySelector('.pdfName'), 'paper:' + paper.sha);
  const R = (reader = { el, back, paper, from, view, project: filter, quoted, sought, target: sought, places: new Map(), columns: new Map(), stop: new AbortController(), box: el.querySelector('.pdfScroll') });
  askNot(); // reads what was asked about the paper, for the signs in its margins
  R.zoom = pdfFits[prefs.paperFit] ? prefs.paperFit : 'page-width';
  if (R.zoom === 'text' && !isPdf(paper.name)) R.zoom = 'page-width';
  const on = (sel, type, fn) => el.querySelector(sel).addEventListener(type, fn);
  noteEvents(R, on);
  on('.pdfClose', 'click', closePdf);
  on('.pdfWide', 'click', toggleReaderSide);
  on('.openOutline', 'click', () => readerOutline(prefs.outlineInline));
  on('.outlineWhere', 'click', (e) => {
    const label = R.el.querySelector('.pdfWide').hidden ? '아래에서 열기' : '오른쪽에서 열기';
    menu(e.currentTarget, '목차표 열기',
      `<button class="menuitem" data-place="window">${ic('app-window', 16)}새 창에서 열기</button>
       <button class="menuitem" data-place="side">${ic('panel-left', 16)}${label}</button>`);
    $('#overlay .modal').onclick = (event) => {
      const place = event.target.closest('[data-place]')?.dataset.place;
      if (!place) return;
      closeModal();
      if (R === reader) readerOutline(place === 'side');
    };
  });
  on('.pdfNotes', 'click', () => pdfAway(true));
  back.onclick = () => pdfAway(false);
  on('.pdfMore', 'click', (e) => pdfMore(e.currentTarget));
  on('.pdfSideBtn', 'click', () => pdfSide(!el.querySelector('.pdfSide').hidden));
  on('.pdfTabs', 'click', (e) => {
    const tab = e.target.closest('[data-tab]')?.dataset.tab;
    if (!tab) return;
    el.querySelectorAll('.pdfTabs button').forEach((b) => b.classList.toggle('current', b.dataset.tab === tab));
    el.querySelector('.pdfThumbs').hidden = tab !== 'thumbs';
    el.querySelector('.pdfOutline').hidden = tab !== 'outline';
  });
  on('.pdfPage', 'change', (e) => pdfGo(parseInt(e.target.value, 10) || R.viewer.currentPageNumber));
  on('.pdfPage', 'keydown', (e) => e.key === 'Enter' && (e.target.blur(), R.box.focus({ preventScroll: true })));
  on('.pdfPage', 'focus', (e) => e.target.select());
  on('.out', 'click', () => R.viewer?.decreaseScale());
  on('.in', 'click', () => R.viewer?.increaseScale());
  on('.pdfScale', 'click', (e) => R.viewer && pdfScaleMenu(e.currentTarget));
  on('.pdfFindBtn', 'click', pdfFindOpen);
  on('.pdfFind input', 'input', () => pdfSearch(''));
  on('.pdfFind input', 'keydown', (e) => e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && pdfSearch('again', e.shiftKey));
  on('.prev', 'click', () => pdfSearch('again', true));
  on('.next', 'click', () => pdfSearch('again', false));
  on('.done', 'click', pdfFindClose);
  on('.pdfSel', 'mousedown', (e) => e.preventDefault()); // the selection stays
  on('.ask', 'click', () => askAbout());
  on('.korean', 'click', () => askAbout(toKorean));
  on('.quote', 'click', () => pdfQuote(pdfSelected()));
  on('.quoteTo', 'click', (e) => pdfQuoteTo(e.currentTarget));
  on('.pdfSel .outline', 'click', toOutline);
  on('.copy', 'click', async () => {
    const text = pdfSelected()?.text;
    if (!text) return;
    await navigator.clipboard.writeText(text);
    toast('복사했습니다.');
    el.querySelector('.pdfSel').hidden = true;
  });
  // A page that an answer names
  el.addEventListener('click', (e) => {
    const button = e.target.closest('[data-turn]'), n = +button?.dataset.turn;
    if (!n || n > reader.doc.numPages) return;
    clearTimeout(reader.evidenceTimer);
    if (reader.evidenceFlash) {
      const old = reader.evidenceFlash;
      if (reader.sought === old) reader.sought = null;
      if (reader.target === old) reader.target = null;
      reader.evidenceFlash = null;
      pdfMark(old.page);
    }
    if (button.dataset.evidence) {
      const R = reader, text = button.dataset.evidence;
      R.quoted = "";
      R.sought = { text, page: n };
      R.sought.asked = R.sought;
      R.target = R.sought;
      R.evidenceFlash = R.sought;
      pdfGo(n);
    } else pdfGo(n);
  });
  // A jump inside the paper is pdf.js's business. The app would open its address in the browser.
  el.addEventListener('click', (e) => {
    const a = e.target.closest('.annotationLayer a');
    if (a && !/^(https?|mailto):/i.test(a.getAttribute('href') || '')) e.preventDefault(), e.stopPropagation();
  });
  // A pinch or Ctrl and the wheel size the paper, not the app.
  el.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      R.viewer?.updateScale({ scaleFactor: Math.exp(-Math.max(-25, Math.min(25, e.deltaY)) / 120), origin: [e.clientX, e.clientY], drawingDelay: 250 });
    },
    { passive: false },
  );
  let pinched = 1; // Safari tells a pinch this way
  el.addEventListener('gesturestart', (e) => (e.preventDefault(), (pinched = 1)));
  el.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    R.viewer?.updateScale({ scaleFactor: e.scale / pinched, origin: [e.clientX, e.clientY], drawingDelay: 250 });
    pinched = e.scale;
  });
  const signal = R.stop.signal;
  if (!paper.shared && isPdf(paper.name) && app.sync?.on && app.sync.where === 'google') {
    lookAgain();
    const check = setInterval(lookAgain, 60000);
    signal.addEventListener('abort', () => clearInterval(check), { once: true });
  }
  document.addEventListener('keydown', pdfKeys, { capture: true, signal });
  const chosen = () => ((R.dragging = false), setTimeout(pdfSelection));
  document.addEventListener(
    'mousedown',
    (e) => {
      const bar = el.querySelector('.pdfSel');
      if (!bar.contains(e.target) && !e.target.closest('#overlay')) (R.dragging = true), (bar.hidden = true);
    },
    { capture: true, signal },
  );
  document.addEventListener('mouseup', chosen, { signal });
  document.addEventListener('keyup', chosen, { signal });
  R.box.addEventListener('scroll', () => (pdfAlign(R), pdfSelection(), placeNote(), placeCard()), { passive: true }); // these go with their passage
  // Quotes and notes that are written or removed while the paper is open show at once.
  let redraw = 0;
  document.addEventListener('input', (e) => e.target.matches?.('md-text') && (clearTimeout(redraw), (redraw = setTimeout(notesChanged, 300))), { signal });
  // Another view or project ends the reading. The same one was drawn anew, as after a change elsewhere.
  R.views = new MutationObserver(() => (view !== R.view || (view === 'project' && filter !== R.project) ? closePdf() : notesChanged()));
  R.views.observe($('#main'), { childList: true });
  // Folding the column changes the desk's height. Lay it out after resize delivery.
  R.sizes = new ResizeObserver(() => requestAnimationFrame(() => reader === R && pdfPlace()));
  R.sizes.observe($('#desk'));
  pdfPlace();
  if (note) openNote(note, true);
  if (el.classList.contains('cover')) appear(el, { opacity: 0, transform: 'translateY(8px)' }, 260);
  R.box.focus({ preventScroll: true });
  // The first formula in a comment beside the page takes a moment, and then the comment has another height.
  R.box.addEventListener('drawn', (e) => {
    const page = e.target.closest('.page'),
      shape = page && pageShapes.get(page.querySelector('.textLayer, .docText'));
    if (!shape) return;
    shape.marked = '';
    pdfMark(+page.dataset.pageNumber);
  });

  const state = el.querySelector('.pdfState');
  const progress = (part) => (state.lastElementChild.textContent = `받는 중 ${Math.round(part * 100)}%`);
  try {
    if (!isPdf(paper.name)) return await docShow(R, page, progress);
    const lib = await pdfLib(),
      source = await pdfSource(paper, signal, progress);
    if (reader !== R) return;
    R.task = pdfLoad(lib, source);
    R.doc = await R.task.promise;
    await R.doc.getPage(1); // a damaged file may fail only here, and the viewer would wait for ever
    if (R.zoom === 'text' || penned()) await pdfMeasure(R, page || prefs.pdfPages?.[paper.sha] || 1);
    if (reader !== R) return;
    const bus = new lib.EventBus(),
      links = new lib.PDFLinkService({ eventBus: bus, externalLinkTarget: 2, externalLinkRel: 'noopener noreferrer nofollow', ignoreDestinationZoom: true }),
      find = new lib.PDFFindController({ eventBus: bus, linkService: links }),
      viewer = new lib.PDFViewer({
        container: R.box,
        viewer: R.box.firstElementChild,
        eventBus: bus,
        linkService: links,
        findController: find,
        annotationEditorMode: -1,
        imageResourcesPath: 'pdfjs/images/',
        abortSignal: signal,
      });
    // pdf.js measures text without a language unless the paper names one. In that of the page the same font names can
    // stand for other fonts, and what is selected or marked would end beside its words.
    R.box.firstElementChild.lang = 'und';
    Object.assign(R, { bus, links, viewer, find });
    links.setViewer(viewer);
    bus.on('pagesinit', () => {
      pdfRefit(R);
      pdfReady(R, page);
      if (!el.querySelector('.pdfFind').hidden) pdfSearch('');
      if (!el.querySelector('.pdfSide').hidden) pdfSide(false);
    });
    bus.on('pagechanging', async ({ pageNumber }) => {
      pdfTurned(R, pageNumber);
      if (R.zoom !== 'text' && !R.room) return;
      pdfAlign(R);
      // Closing the paper ends the reading.
      if ((await pdfMeasure(R, pageNumber).catch(() => {})) && reader === R && pdfFitting(R)) pdfRefit(R);
    });
    bus.on('scalechanging', ({ scale }) => (pdfPercent(el, scale), pdfWiden(R), pdfAlign(R)));
    // A picture that is new shows once it is known where its columns are.
    bus.on('pagerender', ({ pageNumber: n }) => pageAt(R, n).querySelector('canvas') || delete pageAt(R, n).dataset.laid);
    bus.on('annotationlayerrendered', ({ pageNumber, source }) => (openMiddle(R, pageNumber, true), moveLinks(R, pageNumber, source.annotationLayer)));
    bus.on('textlayerrendered', ({ pageNumber }) => (openMiddle(R, pageNumber, true), pdfMark(pageNumber)));
    bus.on('pagerendered', async ({ pageNumber, cssTransform }) => {
      if (R.room?.open && !R.columns.has(pageNumber)) {
        await pdfMeasure(R, pageNumber).catch(() => {});
        if (reader !== R) return;
        if (!R.columns.has(pageNumber)) R.columns.set(pageNumber, null);
      }
      openMiddle(R, pageNumber, cssTransform);
      pdfMark(pageNumber);
      pdfAlign(R);
      if (R.turned !== pageNumber) return;
      R.turned = 0;
      if (R.viewer.currentPageNumber === pageNumber && pdfFitting(R)) pdfRefit(R, pageNumber);
    });
    const count = ({ matchesCount: m, state: s }) => {
      el.querySelector('.pdfFound').textContent = m.total ? `${m.current} / ${m.total}` : s === 1 ? '결과 없음' : '';
    };
    bus.on('updatefindmatchescount', count);
    bus.on('updatefindcontrolstate', count);
    viewer.setDocument(R.doc);
    links.setDocument(R.doc);
    pdfOutline(R);
    // The paper keeps its fit when the window or the notes beside it change size.
    R.fit = new ResizeObserver(() => (!R.fitted || pdfFitting(R)) && pdfRefit(R));
    R.fit.observe(R.box);
  } catch (e) {
    if (reader !== R) return;
    if (e?.name !== 'PasswordException') console.warn(e);
    el.classList.add('failed');
    state.classList.add('failed');
    state.innerHTML = `<b>${esc(pdfProblem(e))}</b>${paper.shared ? btn('내 일지에 저장', '', 'download', 'primary') : btn('다른 앱으로 열기', '', 'arrow-up-right', 'primary')}`;
    pdfOwn(state);
    state.querySelector('button').onclick = () => (paper.shared ? pdfKeep() : pdfOutside());
  }
}
// How the paper is sized until it is sized by hand. The choice is kept for the next one.
const pdfFits = { text: '본문에 맞추기', 'page-width': '창 너비에 맞추기', 'page-fit': '한 쪽 전체 보기' };
const pdfUnit = 96 / 72, // pixels of a point at 100 %
  pdfMargin = 14; // beside the text, room for the sign of a note
const pdfFitting = (R) => !!R.fitted && R.viewer?.currentScaleValue === R.fitted;
const pdfPercent = (el, scale) => (el.querySelector('.pdfScale span').textContent = Math.round(scale * 100) + '%');
// Reads how far the text goes, in points, on the pages around n, and tells whether that is further than on those read
// before. So the fit only gets wider while the paper is read, as for a table in the margins, and settles.
const pdfMeasure = (R, n) => (R.measuring = (R.measuring || Promise.resolve()).catch(() => {}).then(() => measurePages(R, n)));
async function measurePages(R, n) {
  const read = (R.measured ||= new Set()),
    pages = R.doc.numPages,
    two = twoColumns(R);
  n = Math.max(1, Math.min(n, pages)); // a link can name any
  if (read.has(n)) return;
  const lefts = [],
    rights = [],
    heights = (R.heights ||= []),
    first = Math.max(1, Math.min(n - 2, pages - 4));
  R.wide ||= (await R.doc.getPage(n)).getViewport({ scale: 1 }).width;
  for (let i = first; i <= Math.min(pages, first + 4); i++) {
    if (read.has(i)) continue;
    read.add(i);
    const page = await R.doc.getPage(i),
      view = page.getViewport({ scale: 1 });
    if (Math.abs(view.width - R.wide) > 1) {
      R.columns.set(i, null);
      continue; // see pdfAlign
    }
    const words = [];
    for (const { str, transform: [a, b, , , e, f], width, height } of (await page.getTextContent()).items) {
      const [x, y] = view.convertToViewportPoint(e, f),
        [x2, y2] = view.convertToViewportPoint(e + a, f + b);
      // Text that runs up or down, as the stamp of arXiv, is not the body, and neither is what lies off the page.
      if (!str.trim() || x2 <= x || Math.abs(y2 - y) > (x2 - x) * 0.05 || x < 0 || x + width > view.width) continue;
      lefts.push(x);
      rights.push(x + width);
      words.push({ left: x, right: x + width, top: y - height * 0.8, bottom: y + height * 0.2 });
      for (let k = str.length; k > 0; k -= 10) heights.push(height); // the most of the letters tell
    }
    R.columns.set(i, page.rotate ? null : columnsOf(words, view.width));
  }
  const rare = Math.floor(lefts.length * 0.005),
    left = lefts.sort((a, b) => a - b)[rare],
    right = rights.sort((a, b) => b - a)[rare],
    was = R.edges || [Infinity, 0];
  // shortcut: text narrower than a third of the page is taken for page numbers on a scan, not for a body.
  if (!(right - left > R.wide / 3) || (left > was[0] - 1 && right < was[1] + 1 && two === twoColumns(R))) return;
  R.edges = [Math.min(left, was[0]), Math.max(right, was[1])];
  R.letters = heights.sort((a, b) => a - b)[heights.length >> 1] || 10;
  return true;
}
// Sizes the paper as chosen. A paper without text takes the width of the window.
function pdfRefit(R, n = R.viewer.currentPageNumber) {
  if (!R.box.clientWidth) return;
  R.viewer.update?.(); // the place that is kept is the one on the screen now
  R.room = isPdf(R.paper.name) ? roomOf(R, true) : null;
  const wide = R.box.clientWidth;
  if (R.zoom === 'text' && R.edges) {
    const [left, right] = roomNeeded(R).map((x) => x || pdfMargin);
    R.fitted = String((wide - left - right - (R.room?.open || 0)) / (R.edges[1] - R.edges[0]) / pdfUnit);
  } else if (R.zoom === 'page-fit' && R.room) {
    const beside = scaleBeside(R, wide - 24); // the next line gives the comments the room that they get at a size by hand
    R.viewer.currentScaleValue = 'page-fit';
    R.fitted = String(Math.min(R.viewer.currentScale, beside));
  } else R.fitted = R.room ? String(scaleBeside(R, wide - 24)) : R.zoom === 'text' ? 'page-width' : R.zoom;
  R.viewer.currentScaleValue = R.fitted;
  if (isPdf(R.paper.name)) pdfWiden(R);
  if (R.zoom === 'page-fit') R.viewer.currentPageNumber = n; // from its top, also when the next one came into sight
  pdfAlign(R);
}
// While the text fills the window it stays there: no scrolling sideways, and what pdf.js moves is moved back.
// A page of another width, as a table on its side, can be scrolled.
function pdfAlign(R) {
  const page = R.zoom === 'text' && !!R.edges && pdfFitting(R) && R.box.querySelector(`.page[data-page-number="${R.viewer.currentPageNumber}"]`),
    on = !!page && Math.abs((page.clientWidth - openBy(page)) / R.viewer.currentScale / pdfUnit - R.wide) < 3;
  R.box.classList.toggle('textFit', on);
  if (!on) return ['--cut-left', '--cut-right'].forEach((v) => R.box.style.removeProperty(v));
  const cut = R.edges[0] * R.viewer.currentScale * pdfUnit - (roomNeeded(R)[0] || pdfMargin),
    to = page.offsetLeft + page.clientLeft + cut;
  if (Math.abs(R.box.scrollLeft - to) > 1) R.box.scrollLeft = to;
  // The signs of notes stay in what is seen of the margins.
  R.box.style.setProperty('--cut-left', cut + 'px');
  R.box.style.setProperty('--cut-right', page.clientWidth - cut - R.box.clientWidth + 'px');
}
function pdfScaleMenu(button) {
  const R = reader,
    now = pdfFitting(R) ? R.zoom : button.textContent.trim(),
    row = (value, label, is = value) =>
      `<button class="menuitem" data-scale="${value}" ${is === now ? 'aria-current="true"' : ''}>${ic('check', 14)}${label}</button>`;
  const fits = Object.entries(pdfFits).filter(([v]) => v !== 'text' || isPdf(R.paper.name));
  menu(
    button,
    '보기 배율',
    `<div class="ticks">${fits.map(([v, label]) => row(v, label)).join('')}</div>`,
    `<div class="ticks grow">${[75, 100, 125, 150, 200].map((n) => row(n / 100, n + '%', n + '%')).join('')}</div>`,
  );
  $('#overlay .modal').onclick = async (e) => {
    const value = e.target.closest('[data-scale]')?.dataset.scale;
    if (!value) return;
    closeModal();
    if (!pdfFits[value]) return (R.viewer.currentScaleValue = value);
    if (value === 'text') await pdfMeasure(R, R.viewer.currentPageNumber);
    if (reader !== R) return;
    R.zoom = prefs.paperFit = value;
    savePrefs({ paperFit: value }).catch((x) => toast(x.message, true));
    pdfRefit(R);
  };
}
// The first page is there: the reader goes to the one that was asked for, or where it was left.
function pdfReady(R, page) {
  R.el.querySelector('.pdfState').remove();
  R.el.querySelector('.pdfCount').textContent = '/ ' + R.doc.numPages;
  R.el.querySelector('.pdfPage').disabled = false;
  seekNotes(R);
  drawAsk(); // which pages there are to turn to
  // A note can be chosen in the list before the paper is there.
  pdfGo((R.target && theNote(R.target)?.page) || page || prefs.pdfPages?.[R.paper.sha] || 1, false);
}
function pdfTurned(R, n) {
  R.el.querySelector('.pdfPage').value = n;
  pdfCurrentThumb(n);
  drawTranslation();
  clearTimeout(R.saving);
  R.saving = setTimeout(pdfRemember, 1000);
}
function closePdf() {
  const R = reader;
  if (!R) return;
  clearTimeout(R.saving);
  pdfRemember();
  reader = null;
  R.stop.abort();
  R.views.disconnect();
  R.sizes.disconnect();
  R.fit?.disconnect();
  R.thumbs?.disconnect();
  R.viewer?.setDocument(null);
  R.links?.setDocument(null);
  R.task?.destroy();
  R.el.remove();
  R.back.remove();
  document.body.classList.remove('pdfSplit');
  $('#main').inert = false;
  justRead = R.from;
  if (view === 'home') fitBoard();
  pdfReturning = true;
  if (R.from?.isConnected) R.from.focus({ preventScroll: true });
  // The list says where the paper was left and how many notes it has.
  if (view === 'project' || view === 'archive') {
    drawArchive();
    justRead = [...$('#archive').querySelectorAll('a')].find((a) => paperAt(a)?.paper.sha === R.paper.sha) || null;
    justRead?.focus({ preventScroll: true });
  }
  pdfReturning = false;
}
// Where the paper was left, kept with the settings: the window itself forgets everything when it closes.
function pdfRemember() {
  const R = reader;
  if (!R?.viewer) return;
  const n = R.viewer.currentPageNumber;
  if ((prefs.pdfPages?.[R.paper.sha] || 1) === n) return;
  (prefs.pdfPages ||= {})[R.paper.sha] = n;
  api('prefs', { prefs: { pdfPages: { [R.paper.sha]: n } } }).catch(() => {});
}
// The notes in a narrow window, or the paper over them.
function pdfAway(away) {
  reader.el.classList.toggle('away', away);
  pdfPlace();
}
function toggleReaderSide() {
  const R = reader;
  if (!R || R.el.classList.contains('away')) return;
  if (R.el.querySelector('.pdfWide').hidden) {
    R.sheet = !R.sheet;
    return pdfPlace();
  }
  prefs.paperWide = !prefs.paperWide;
  R.sheet = false;
  pdfPlace();
  savePrefs({ paperWide: prefs.paperWide }).catch((x) => toast(x.message, true));
}

// Keep the current conversation or translation behind the outline, including any unsent text.
function readerOutline(side) {
  const R = reader;
  if (!side) {
    openOutline();
    if (outlineShown() && R.tab === 'outline') detachOutline();
    return;
  }
  R.outlineSide = true;
  const narrow = R.el.querySelector('.pdfWide').hidden;
  if (!narrow && prefs.paperWide) toggleReaderSide();
  else {
    R.sheet = narrow;
    pdfPlace();
  }
  const editor = R.el.querySelector('.paperOutline md-text');
  editor?.focus();
}
function pdfPlace() {
  const R = reader;
  if (!R) return;
  const desk = $('#desk').getBoundingClientRect(),
    able = desk.width >= 900 && (view === 'home' || !R.paper.shared),
    split = able && !prefs.paperWide,
    fold = R.el.querySelector('.pdfWide'),
    notes = prefs.sizes?.notes
      ? between(prefs.sizes.notes, 320, desk.width - 380)
      : between(desk.width * 0.4, 380, 540);
  document.body.classList.toggle('pdfSplit', split);
  R.el.classList.toggle('cover', !split);
  fold.hidden = !able;
  const shortcut = keyText('readerSide');
  fold.title = (split ? '옆 화면 접고 넓게 읽기' : '옆 화면 펼치기') + (shortcut ? ` (${shortcut})` : '');
  fold.setAttribute('aria-label', fold.title);
  fold.setAttribute('aria-pressed', !split);
  // The notes and the conversations stand in the place of the day, or below the paper. Outside the journal, as when a
  // project is studied, there is no day beside it.
  // Earlier versions stored the outline as a fifth tab.
  const previous = prefs.paperTab === 'outline' ? '' : prefs.paperTab,
    tab = split || R.sheet ? (R.outlineSide ? 'outline' : previous || (split && view === 'home' ? '' : 'notes')) : '',
    outline = R.el.querySelector('.openOutline');
  outline.setAttribute('aria-pressed', tab === 'outline');
  outline.title = prefs.outlineInline ? (able ? '목차표를 오른쪽에서 열기' : '목차표를 아래에서 열기') : '목차표를 새 창에서 열기';
  R.el.classList.toggle('listed', !!tab);
  R.el.classList.toggle('asking', tab === 'ask');
  R.el.classList.toggle('translating', tab === 'translation');
  R.el.classList.toggle('outlining', tab === 'outline');
  R.el.querySelectorAll('.besideTabs button').forEach((b) => b.classList.toggle('current', b.dataset.beside === (tab || 'day')));
  R.el.classList.toggle('notesBelow', view === 'home' && !split);
  if (view !== 'home' || split) R.el.classList.remove('away');
  $('#main').inert = split ? !!tab : !R.el.classList.contains('away');
  R.el.style.left = desk.left + 'px';
  R.el.style.width = (split ? desk.width - notes : desk.width) + 'px';
  R.el.style.setProperty('--beside', notes + 'px');
  document.body.style.setProperty('--pdf', desk.width - notes + 'px');
  placeCard();
  if (R.tab === tab) return placeNote();
  R.tab = tab;
  R.listed = tab === 'notes';
  if (tab === 'outline' && !R.el.querySelector('.outlineBox')) {
    outlineOfHere();
    fillOutline(R.el.querySelector('.paperOutline > div'));
  }
  drawNotes(true);
  drawTalks();
}
function pdfGo(n, smooth) {
  const R = reader;
  if (!R?.viewer) return;
  n = Math.max(1, Math.min(n, R.doc.numPages));
  R.viewer.currentPageNumber = n;
  // The pages can have different sizes.
  if (R.zoom === 'page-fit' && pdfFitting(R)) {
    pdfRefit(R, n);
    if (!R.viewer.getPageView?.(n - 1).pdfPage) R.turned = n; // not read yet, so it has the size of the first one
  }
  R.el.querySelector('.pdfPage').value = n;
  if (R.quoted || R.target) {
    R.seek = n;
    pdfMark(n);
  }
}
function pdfKeys(e) {
  const R = reader;
  if (!R || e.isComposing || e.keyCode === 229 || locked || $('#overlay .modal')) return;
  const mod = e.metaKey || e.ctrlKey,
    within = R.el.contains(document.activeElement),
    act = keyed(e),
    ours = act && (mod || freeKey(e));
  if (mod && !e.altKey && e.code === 'KeyF' && !e.shiftKey && isPdf(R.paper.name)) pdfFindOpen();
  else if (ours && within && act in zoomSteps) pdfZoom(zoomSteps[act]);
  else if (e.key === 'Escape' && !picker && (within || document.activeElement === document.body)) {
    if (/^(askText|talkTerm)$/.test(document.activeElement.id)) R.box.focus({ preventScroll: true });
    else if (!R.el.querySelector('.pdfSel').hidden) pdfUnselect();
    else if (R.card) closeCard();
    else if (R.note) closeNote();
    else if (!R.el.querySelector('.pdfFind').hidden) pdfFindClose();
    else if (R.el.matches('.cover.listed:not(.away)')) {
      R.el.querySelector('.noteShut').click();
      R.box.focus({ preventScroll: true });
    } else closePdf();
  } else if (!ours || !pdfKey(act)) return;
  e.preventDefault();
  e.stopPropagation();
}
function pdfZoom(step) {
  const R = reader;
  if (step > 0) R.viewer?.increaseScale();
  else if (step < 0) R.viewer?.decreaseScale();
  else if (R.viewer) pdfRefit(R);
}
// The keys that mean the paper while it is in sight: its pages, what stands beside it, and the bar of a selection.
function pdfKey(act) {
  const R = reader;
  if (R.el.matches('.away')) return;
  const step = act === 'prev' || act === 'tabLeft' ? -1 : 1;
  if (act.startsWith('sel:')) {
    const b = R.el.querySelector('.pdfSel:not([hidden]) .' + act.slice(4));
    if (!b || b.hidden) return;
    b.click();
  } else if (act === 'prev' || act === 'next') {
    if (R.viewer) pdfGo(R.viewer.currentPageNumber + step, true);
  } else if (act === 'tabLeft' || act === 'tabRight') {
    const shown = [...R.el.querySelectorAll('.besideTabs button')].filter((b) => b.offsetParent);
    // With the sheet closed there are no tabs yet, so the first press opens it.
    if (!shown.length) R.el.querySelector('.noteToggle').click();
    else if (R.tab === 'outline') shown[step > 0 ? 0 : shown.length - 1].click();
    else shown[shown.findIndex((b) => b.matches('.current')) + step]?.click();
  } else return;
  return true;
}
// The same keys from the menu bar of the macOS window.
const appMenu = window.menuAction;
window.menuAction = (a) => {
  const R = reader;
  if (!R || locked || $('#overlay .modal')) return appMenu(a);
  if (a === 'search' && isPdf(R.paper.name)) return pdfFindOpen();
  if (a in zoomSteps && R.el.contains(document.activeElement) && R.viewer) return pdfZoom(zoomSteps[a]);
  appMenu(a);
};
const appClose = window.readyToClose;
window.readyToClose = async () => {
  pdfRemember();
  return appClose();
};
function pdfFindOpen() {
  const bar = reader.el.querySelector('.pdfFind');
  pdfAway(false);
  bar.hidden = false;
  const field = bar.querySelector('input');
  field.focus();
  field.select();
  if (field.value) pdfSearch('');
}
function pdfSearch(type, back = false) {
  const query = reader.el.querySelector('.pdfFind input').value;
  reader.bus?.dispatch('find', { source: null, type, query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: back, matchDiacritics: false });
  if (!query) reader.el.querySelector('.pdfFound').textContent = '';
}
function pdfFindClose() {
  reader.el.querySelector('.pdfFind').hidden = true;
  reader.bus?.dispatch('findbarclose', { source: null });
  reader.box.focus({ preventScroll: true });
}
function pdfSide(hide) {
  const side = reader.el.querySelector('.pdfSide');
  side.hidden = hide;
  if (!hide && !reader.thumbs && reader.doc) pdfThumbs(reader);
  if (!hide) pdfCurrentThumb(reader.viewer?.currentPageNumber);
}
// Small pages are drawn while they are in sight and dropped when they leave it.
async function pdfThumbs(R) {
  const list = R.el.querySelector('.pdfThumbs'),
    size = (await R.doc.getPage(1)).getViewport({ scale: 1 });
  if (reader !== R || R.thumbs) return;
  list.innerHTML = Array.from(
    { length: R.doc.numPages },
    (_, i) => `<button class="pdfThumb" data-page="${i + 1}" aria-label="${i + 1}쪽"><span style="aspect-ratio:${size.width}/${size.height}"></span><small>${i + 1}</small></button>`,
  ).join('');
  list.onclick = (e) => {
    const b = e.target.closest('[data-page]');
    if (b) pdfGo(+b.dataset.page);
  };
  const drawing = new Map();
  R.thumbs = new IntersectionObserver(
    (seen) =>
      seen.forEach(async ({ target, isIntersecting }) => {
        const n = +target.dataset.page,
          box = target.firstElementChild;
        drawing.get(n)?.cancel();
        drawing.delete(n);
        if (!isIntersecting) return box.replaceChildren();
        const page = await R.doc.getPage(n).catch(() => null);
        if (!page || reader !== R) return;
        const full = page.getViewport({ scale: 1 }),
          viewport = page.getViewport({ scale: (120 * devicePixelRatio) / full.width }),
          canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        box.style.aspectRatio = `${full.width}/${full.height}`;
        const task = page.render({ canvas, viewport });
        drawing.set(n, task);
        task.promise.then(
          () => box.replaceChildren(canvas),
          () => {},
        );
      }),
    { root: list, rootMargin: '200px' },
  );
  list.querySelectorAll('.pdfThumb').forEach((b) => R.thumbs.observe(b));
  pdfCurrentThumb(R.viewer.currentPageNumber);
}
function pdfCurrentThumb(n) {
  const list = reader.el.querySelector('.pdfThumbs');
  list.querySelector('.current')?.classList.remove('current');
  const b = list.querySelector(`[data-page="${n}"]`);
  b?.classList.add('current');
  if (b && !reader.el.querySelector('.pdfSide').hidden) b.scrollIntoView({ block: 'nearest' });
}
async function pdfOutline(R) {
  const items = await R.doc.getOutline();
  if (reader !== R || !items?.length) return;
  const list = R.el.querySelector('.pdfOutline'),
    all = [];
  const rows = (items, depth) =>
    items.map((item) => `<button class="menuitem" style="--depth:${depth}" data-item="${all.push(item) - 1}">${esc(item.title)}</button>` + rows(item.items || [], depth + 1)).join('');
  list.innerHTML = rows(items, 0);
  list.onclick = (e) => {
    const item = all[e.target.closest('[data-item]')?.dataset.item];
    if (item?.dest) R.links.goToDestination(item.dest).then(() => R.zoom === 'page-fit' && pdfGo(R.viewer.currentPageNumber));
    else if (item?.url) pdfLink(item.url);
  };
  R.el.querySelector('[data-tab=outline]').disabled = false;
}
function pdfLink(url) {
  if (native) api('open', { link: url }).catch((e) => toast(e.message, true));
  else window.open(url, '_blank', 'noopener,noreferrer');
}
// The open paper as an attachment that is still there: it can have been taken off the day from which it was opened.
function paperHere() {
  const p = reader.paper;
  if (p.shared || journalDays().some(([d, v]) => d === p.date && v.files?.some((f) => f.id === p.id))) return p;
  return paperBySha(p.sha) || p;
}
function pdfOutside() {
  const { date, id, url } = paperHere();
  if (native) api('open', { date, id, view: '1' }).catch((e) => toast(e.message, true));
  else window.open(url, '_blank', 'noopener');
}
function pdfKeep() {
  const { post, file } = reader.paper.shared;
  takeItem(post + ':' + file.id);
}
function pdfMore(button) {
  const paper = paperHere(),
    row = (a, name, label) => `<button class="menuitem" data-pdf="${a}">${ic(name, 16)}${label}</button>`;
  menu(
    button,
    paper.name,
    paper.shared
      ? row('keep', 'download', '내 일지에 저장')
      : row('outside', 'arrow-up-right', '다른 앱으로 열기') + row('save', 'download', isPdf(paper.name) ? '원본 저장' : '저장') + (isPdf(paper.name) ? row('copy', 'notebook-pen', '주석 넣은 사본 저장…') : ''),
  );
  $('#overlay .modal').onclick = (e) => {
    const a = e.target.closest('[data-pdf]')?.dataset.pdf;
    if (!a) return;
    closeModal();
    if (a === 'keep') pdfKeep();
    if (a === 'outside') pdfOutside();
    if (a === 'copy') copyDialog();
    if (a === 'save') {
      if (native) saveToDownloads({ date: paper.date, id: paper.id });
      else Object.assign(document.createElement('a'), { href: paper.url.replace('&view=1', ''), download: paper.name }).click();
    }
  };
}

// The selected passage as one line: ligatures as letters, and words that a line end cut whole again.
const pdfClean = (s) =>
  s
    .replace(/[\ufb00-\ufb06]/g, (c) => c.normalize('NFKC'))
    // A hyphen stays when the word has another one, as in state-of-the-art. A compound broken at its only
    // hyphen reads like a broken word, and is joined.
    .replace(
      /((?:\p{L}+[-\u2010])*\p{L}+)([-\u00ad\u2010])\s*\n\s*(?=(\p{Ll}[\p{L}\u2010-]*))/gu,
      (_, before, hyphen, after) => before + (hyphen !== '\u00ad' && /[-\u2010]/.test(before + after) ? '-' : ''),
    )
    .replace(/\u00ad/g, '')
    .replace(/\s+/g, ' ')
    .trim();
function pdfSelected() {
  const sel = getSelection();
  if (!reader || sel.isCollapsed || !sel.rangeCount) return;
  const range = sel.getRangeAt(0),
    start = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement,
    page = start.closest('.textLayer, .docText') && reader.box.contains(start) && start.closest('.page');
  const text = page && pdfClean(sel.toString());
  return text ? { text, page: +page.dataset.pageNumber, rects: range.getClientRects(), range, layer: start.closest('.textLayer, .docText') } : undefined;
}
function pdfUnselect() {
  getSelection().removeAllRanges();
  reader.el.querySelector('.pdfSel').hidden = true;
}
function pdfSelection() {
  if (!reader) return;
  const bar = reader.el.querySelector('.pdfSel'),
    found = !reader.dragging && pdfSelected(),
    last = found && found.rects[found.rects.length - 1],
    shown = found && reader.box.getBoundingClientRect(); // not without a selection, as after every letter that is written
  bar.hidden = !found || last.bottom < shown.top || last.top > shown.bottom;
  if (bar.hidden) return;
  bar.querySelectorAll('.quote, .quoteTo').forEach((b) => (b.hidden = reader.view !== 'home' || !!reader.paper.shared));
  bar.querySelectorAll('.box, .strike, .mark, .outline').forEach((b) => (b.hidden = !paperBySha(reader.paper.sha)));
  bar.querySelectorAll('.hide, .ask, .korean').forEach((b) => (b.hidden = !isPdf(reader.paper.name) || !paperBySha(reader.paper.sha)));
  bar.style.setProperty('--tone', noteColor(lastLabel()));
  bar.querySelector('.box').title = '문단을 상자로 묶고 오른쪽 여백에 메모합니다';
  bar.querySelector('.strike').title = '몰라도 되는 부분에 줄을 긋습니다. 누르면 왼쪽 여백에 까닭을 적습니다';
  bar.querySelector('.hide').title = '이 자리를 비우거나 내 말로 바꿉니다';
  bar.querySelector('.mark').title = `‘${lastLabel()}’ 라벨로 칠합니다`;
  bar.querySelector('.quote').title = `‘${quoteBox()?.getAttribute('aria-label') || '일지'}’에 넣습니다`;
  bar.querySelector('.outline').title = '내 목차표에 이 쪽의 링크와 함께 넣습니다';
  bar.querySelector('.ask').title = '이 문장을 두고 묻습니다';
  bar.querySelector('.korean').title = '이 문장을 한국어로 옮깁니다';
  for (const [id] of shortcuts) if (id.startsWith('sel:') && keyText(id)) bar.querySelector('.' + id.slice(4)).title += ` (${keyText(id)})`;
  const rect = last,
    at = reader.el.getBoundingClientRect();
  bar.classList.toggle('bare', at.width < 590);
  bar.style.left = Math.max(8, Math.min(rect.right - at.left - bar.offsetWidth / 2, at.width - bar.offsetWidth - 8)) + 'px';
  // Below the paper there can be its notes.
  const high = bar.offsetHeight;
  bar.style.top = between(rect.bottom + high + 8 < shown.bottom ? rect.bottom + 6 : found.rects[0].top - high - 6, shown.top, shown.bottom - high) - at.top + 'px';
}
// Where the cursor was last written, for the next quote.
let pdfField = null,
  pdfDay = '';
document.addEventListener('focusin', (e) => {
  const box = e.target.closest?.(textBoxes);
  if (box) [pdfField, pdfDay] = [box, selected];
});
// Where a quote goes: into the chosen item if the day has it, else where the cursor was, or to the learnings.
function quoteBox() {
  // A box of another day is gone from the page. One whose text came from elsewhere was drawn anew.
  const last = pdfField?.isConnected ? pdfField : pdfDay === selected && document.getElementById(pdfField.id);
  return (prefs.quoteTo && boxOf(prefs.quoteTo)) || last || boxOf('learn') || $(textBoxes);
}
function pdfQuoteTo(button) {
  const found = pdfSelected(),
    row = (id, name) => `<button class="menuitem" data-to="${esc(id)}" aria-pressed="${id === (prefs.quoteTo || '')}"><span class="grow">${esc(name)}</span>${id === (prefs.quoteTo || '') ? ic('check', 15) : ''}</button>`;
  menu(button, '인용할 항목', row('', '마지막에 쓰던 곳') + dayTexts().map((t) => row(t.key, t.title)).join(''));
  // The passage stays chosen under the menu, with its bar. WebKit drops a selection in what is inert.
  reader.el.inert = false;
  getSelection().removeAllRanges();
  getSelection().addRange(found.range);
  $('#overlay .veil').onmousedown = (e) => e.preventDefault();
  $('#overlay [aria-pressed=true]')?.focus({ preventScroll: true });
  $('#overlay .modal').onclick = (e) => {
    const to = e.target.closest('[data-to]')?.dataset.to;
    if (to === undefined) return;
    prefs.quoteTo = to;
    savePrefs({ quoteTo: to }).catch((x) => toast(x.message, true));
    closeModal();
    pdfQuote(found);
  };
}
const linkName = (paper) => paper.name.replace(/[[\]\\`*~]/g, ' ');
// A passage as Markdown: quoted, with the link to its place below. nth is for one that the page has more than once.
function pdfPassage(paper, found, nth = 1) {
  const name = linkName(paper),
    // What Markdown would read as marks is written as the paper has it.
    passage = found.text.replace(/[\\`*~[\]]/g, '\\$&').replace(/^([#>+-])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2'),
    // Word keeps no pages in its files, so those of the reader need not be the ones that Word shows.
    where = /\.docx$/i.test(paper.name) ? name : `${name} ${found.page}쪽`;
  return `> ${passage}\n> [${where}](#pdf-${paper.sha}-${found.page}${nth > 1 ? '-' + nth : ''})`;
}
function pdfQuote(found) {
  const box = quoteBox(),
    field = box === pdfField ? pdfField : null;
  if (!found) return;
  if (!box) return toast('이 날짜에는 글을 쓰는 항목이 없습니다.', true);
  const quote = pdfPassage(reader.paper, found) + '\n',
    { view: editor } = box,
    { doc, selection } = editor.state,
    at = doc.lineAt(field ? selection.main.head : doc.length),
    block = mdBlocks(doc.toString()).find(([a, b]) => at.from <= b && at.to >= a),
    // Inside code or a table the quote would be part of it, so it goes after.
    line = block ? doc.lineAt(block[1]) : at,
    empty = !block && !line.text.trim(),
    from = empty ? line.from : line.to,
    above = empty ? (line.number > 1 ? doc.line(line.number - 1).text : '') : line.text,
    insert = (empty ? (/^\s*>/.test(above) ? '\n' : '') : '\n\n') + quote;
  editor.dispatch({ changes: { from, to: line.to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: 'input' });
  pdfUnselect();
  toast(`‘${box.getAttribute('aria-label')}’에 인용했습니다.`);
}
// The passages of this paper that the texts of the journal quote.
const pdfQuotes = (sha) => journalDays().flatMap(([, v]) => dayTexts(v).flatMap(({ text }) => quotesIn(text)).filter((q) => q.sha === sha));
// Spaces, hyphens, case and ligatures differ between a page and what was written of it. NFKD takes signs apart, so
// a sign gives the same letters alone as in its text, and so do capitals: a small sigma depends on its place.
const pdfLetters = (s) => s.normalize('NFKD').toUpperCase().replace(/[\s\u00ad\u2010-\u2012-]/g, '');
function pdfMarkAll() {
  if (!reader) return;
  reader.box.querySelectorAll('.page').forEach((p) => {
    const n = +p.dataset.pageNumber,
      layer = p.querySelector('.textLayer, .docText');
    // Where nothing changed, not even the size of the page is asked for: that alone makes the browser lay it out.
    if (layer && (reader.seek === n || pageShapes.get(layer)?.marked !== markedOn(n))) pdfMark(n);
  });
}
// The letters of a page, and the place of each in its text layer.
function pageLetters(layer) {
  let text = '';
  const places = [],
    walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node; (node = walk.nextNode()); ) {
    let i = 0;
    for (const sign of node.data) {
      const letters = pdfLetters(sign);
      text += letters;
      for (let k = 0; k < letters.length; k++) places.push([node, i, i + sign.length]);
      i += sign.length;
    }
  }
  return { text, places };
}
// The page as it is drawn now, and what is known of the places on it. They are read from the browser once: it lays out
// the whole page for every such question, which took long on Ubuntu while own words were written.
const pageShapes = new WeakMap(); // by the text layer, which pdf.js drops with pages that are far away
function pageShape(page, layer) {
  const { width, height } = pageBox(page),
    was = pageShapes.get(layer);
  if (was?.count === layer.childNodes.length && Math.abs(was.width - width) < 0.5) return was;
  const shape = { page, layer, count: layer.childNodes.length, width, height, found: new Map() };
  pageShapes.set(layer, shape);
  return shape;
}
// Without the room beside it, which is a border of the page.
function pageBox(page) {
  const r = page.getBoundingClientRect();
  return { left: r.left + page.clientLeft, top: r.top + page.clientTop, width: r.width - page.offsetWidth + page.clientWidth, height: r.height - page.offsetHeight + page.clientHeight };
}
// Where a passage stands on its page: at among the letters, its pieces, and what covers it.
function passageOn(shape, q) {
  const key = `${q.nth || 1} ${q.text}`;
  if (shape.found.has(key)) return shape.found.get(key);
  // pdf.js takes the text apart for a search, so the letters are read anew.
  const { text, places } = pageLetters(shape.layer),
    at = placeIn(text, q),
    // Some are read later, when the page has moved.
    here = (list, base = pageBox(shape.page)) => list.map((r) => ({ left: r.left - base.left, top: r.top - base.top, right: r.right - base.left, bottom: r.bottom - base.top })),
    { rects, others, ends } = at < 0 ? { rects: [] } : passagePieces(shape.layer, places, at, q.text),
    once = (read, value) => () => (value ||= read()),
    found = { at, rects: here(rects), others: once(() => here(others())), ends: once(() => ends().map((r) => r && here([r])[0])) };
  found.covered = once(() => coversOf(found.rects, found.others()));
  shape.found.set(key, found);
  return found;
}
function placeOn(el, r, { width, height }) {
  el.style.cssText += `;left:${(r.left / width) * 100}%;top:${(r.top / height) * 100}%;width:${((r.right - r.left) / width) * 100}%;height:${((r.bottom - r.top) / height) * 100}%`;
  return el;
}
// Thinner on small letters. unit is a pixel at the size that the page is drawn in.
const penWidth = ({ covered }, unit = 1) => Math.min(1.6 * unit, covered().line * 0.11);
// The strokes of a box around a passage, which leaves out other words on its first and last line, or of a line through
// each of its lines, as lists of points. A box keeps to its half of the space to the words and lines around it, so that
// those of two sentences which meet within a line stand side by side.
function strokesOf(n, found, unit = 1) {
  const { rects, covered, others, ends } = found;
  if (n.shape === 'line') return linesOf(rects).map((l) => [l.left, l.right].map((x) => [x, (l.top + l.bottom) / 2]));
  const half = penWidth(found, unit) / 2,
    around = others(),
    [before, after] = ends(),
    out = (space, most) => Math.min(most * unit, Math.max(0, space) / 2 - half),
    beside = (o, c) => o && Math.min(o.bottom, c.bottom) - Math.max(o.top, c.top) > (o.bottom - o.top) / 2,
    lines = linesOf(rects),
    spaces = lines.flatMap((l, i) => (lines[i + 1]?.top > l.top ? [Math.max(0, lines[i + 1].top - l.bottom)] : []));
  return stacksOf(covered().covers, unit).map((b) => {
    const [first, last] = [b[0], b.at(-1)],
      over = around.filter((o) => o.left < Math.max(...b.map((r) => r.right)) - 1 && o.right > Math.min(...b.map((r) => r.left)) + 1),
      above = first.top - Math.max(...over.filter((o) => o.top < first.top - 1 && !beside(o, first)).map((o) => o.bottom)),
      below = Math.min(...over.filter((o) => o.bottom > last.bottom + 1 && !beside(o, last)).map((o) => o.top)) - last.bottom,
      space = Math.min(above, below, ...spaces),
      // Lines end a little before or after each other, which is no step in the box.
      ends = (end, most) => b.map((r) => most(...b.map((o) => o[end]).filter((v) => Math.abs(v - r[end]) < 8 * unit))),
      left = ends('left', Math.min).map((x, i) => (beside(before, b[i]) && before.right < b[i].left + 1 ? b[i].left - out(b[i].left - before.right, 4) : x - 4 * unit)),
      right = ends('right', Math.max).map((x, i) => (beside(after, b[i]) && after.left > b[i].right - 1 ? b[i].right + out(after.left - b[i].right, 4) : x + 4 * unit)),
      // A line that goes further than the one before it has the other sentence above it, and one before a shorter below.
      side = (xs, sign) =>
        b.flatMap((r, i) =>
          [i, i + 1].map((k) => [
            xs[i],
            !k ? first.top - out(above, 1.5) : k === b.length ? last.bottom + out(below, 1.5) : b[k].top - Math.max(0, space) / 2 + half * Math.sign((xs[k] - xs[k - 1]) * sign),
          ]),
        ),
      points = [...side(right, 1), ...side(left, -1).reverse()];
    return [...points, points[0]];
  });
}
function penPath(n, found) {
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', strokesOf(n, found).map((points) => 'M' + points.map((p) => p.join(' ')).join('L')).join(''));
  path.setAttribute('class', n.shape + (n.id === reader.note ? ' on' : ''));
  path.dataset.note = n.id;
  path.style.setProperty('--tone', toneOf(n));
  path.style.setProperty('--pen', penWidth(found));
  return path;
}
// The covers of a passage that stand below each other
function stacksOf(covers, unit) {
  const stacks = [];
  for (const c of covers) {
    const last = stacks.at(-1)?.at(-1);
    if (last && c.top > last.top && c.top - last.bottom < 12 * unit && c.left < last.right && c.right > last.left) stacks.at(-1).push(c);
    else stacks.push([c]);
  }
  return stacks;
}

// The comments on boxes and the answers stand to the right of the text and those on struck words to the left, so that the
// right side alone tells what the paper says. The page gets room for them there. Where there is none a sign stands for the
// comment, and so it does in Word and Hangul documents.
const besideGap = 22; // between the text and the comments, for the signs
const penned = () => paperMarks().notes.some((n) => n.side);
const besideText = (n) => !!reader.room?.[n?.side];
// Papers have narrow margins, and two columns fill the page. So the comments get what is left when the letters of the
// paper have a size that can be read, those on boxes first, and the paper gets smaller only down to that.
function roomOf(R, fits = pdfFitting(R)) {
  const { notes } = paperMarks(),
    wide = R.box.clientWidth,
    onRight = notes.some((n) => n.side === 'right'),
    onLeft = notes.some((n) => n.side === 'left' && (n.comment.trim() || n.id === R.note));
  if (!R.edges || wide < 560 || !(onRight || onLeft)) return null;
  const most = [between(wide * 0.13, 90, 170), between(wide * 0.26, 150, 250)],
    gap = besideGap + 8,
    two = onRight && twoColumns(R),
    rooms = (right, left, open) => ({ right, left, open: open ? right + gap - pdfMargin : 0 });
  if (!fits) return rooms(onRight ? most[1] : 0, onLeft && wide >= 700 ? most[0] : 0, two);
  const [from, to] = R.edges,
    text = R.zoom === 'text',
    unit = 9.5 / R.letters, // pixels of a point when the letters are that large
    // the margins that the page keeps where no comments are
    [left, right] = text ? [pdfMargin, pdfMargin] : [from * unit, (R.wide - to) * unit],
    spare = wide - (text ? 0 : 24) - (to - from) * unit,
    // In a paper of two columns the middle opens as well, so that the comments on the left one stand to its right, too.
    fit = (open) => {
      const least = open ? 110 : 130,
        needs = (room) => (!onRight ? right : open ? 2 * (room + gap) - pdfMargin : room + gap),
        beside = onLeft && spare >= gap + 84 + needs(least) ? Math.round(between((onRight ? spare * (open ? 0.26 : 0.36) : spare - right) - gap, 84, most[0])) : 0,
        rest = spare - (beside ? beside + gap : left),
        room = onRight ? Math.round(between((open ? (rest + pdfMargin) / 2 : rest) - gap, least, most[1])) : 0;
      return rest - needs(room) < (to - from) * unit * -0.16 ? null : rooms(room, beside, open);
    };
  // Where that makes the letters too small, all stand beside the page, and where even that does, there are only signs.
  return (two && fit(true)) || fit(false);
}
// After a change of the notes: whether the text has to move for their comments.
async function pdfRoom() {
  const R = reader;
  if (!R.viewer || !isPdf(R.paper.name)) return;
  if (!R.edges && penned()) await pdfMeasure(R, R.viewer.currentPageNumber).catch(() => {});
  if (reader !== R || JSON.stringify(roomOf(R)) === JSON.stringify(R.room || null)) return;
  const beside = besideText(theNote(R.note));
  if (R.fitted && pdfFitting(R)) pdfRefit(R);
  else pdfWiden(R), pdfAlign(R);
  pdfMarkAll();
  // The field moves between the list and the paper. Otherwise it stays as it is, as a syllable can be half written in it.
  if (R.listed && besideText(theNote(R.note)) !== beside) drawNotes(true);
  else placeNote();
}
// The margins that the page has of its own count.
const roomNeeded = (R) => ['left', 'right'].map((side) => (R.room?.[side] ? R.room[side] + besideGap + 8 : 0));
function pdfWiden(R) {
  R.room = isPdf(R.paper.name) ? roomOf(R) : null;
  const unit = R.viewer.currentScale * pdfUnit,
    [left, right] = roomNeeded(R);
  R.box.style.setProperty('--left', (R.room ? Math.max(0, Math.ceil(left - R.edges[0] * unit)) : 0) + 'px');
  R.box.style.setProperty('--right', (R.room ? Math.max(0, Math.ceil(right - (R.wide - R.edges[1]) * unit)) : 0) + 'px');
  R.box.style.setProperty('--open', (R.room?.open || 0) + 'px');
  R.box.classList.toggle('opening', !!R.room?.open);
  // At another size pdf.js draws the pages again.
  const same = R.widened === unit;
  R.widened = unit;
  for (const page of R.box.querySelectorAll('.page')) if (page.querySelector('canvas')) openMiddle(R, +page.dataset.pageNumber, !same);
  if (same) pdfMarkAll();
}
// The largest scale at which the page and the comments are as wide as the window.
function scaleBeside(R, width) {
  const [left, right] = roomNeeded(R),
    [from, to] = R.edges,
    wide = (s) => Math.max(from * s, left) + (to - from) * s + R.room.open + Math.max((R.wide - to) * s, right);
  let [low, high] = [0.1, 10];
  for (let i = 0; i < 24; i++) wide(((low + high) / 2) * pdfUnit) > width ? (high = (low + high) / 2) : (low = (low + high) / 2);
  return low;
}
// A place across a page that is given in points, as CSS. After the middle it lies further to the right.
const acrossPage = (x, after) => `((100% - var(--open)) * ${x / reader.wide}${after ? ' + var(--open)' : ''})`;
function besideNote(n, middle, [first]) {
  const el = document.createElement('button'),
    inner = inMiddle(n, middle, first),
    { edges, room } = reader,
    place =
      n.side === 'left'
        ? `right:calc(100% - ${acrossPage(edges[0])} + ${besideGap}px)`
        : `left:calc(${inner ? acrossPage(middle.end) : acrossPage(edges[1], true)} + ${inner ? innerGap : besideGap}px)`;
  el.className = 'besideNote' + (n.id === reader.note ? ' on' : '');
  el.dataset.note = n.id;
  el.innerHTML = `<span class="md">${readable(md(n.comment))}</span>`;
  el.style.cssText = `--tone:${toneOf(n)};width:max-content;max-width:${room[n.side]}px;${place}`;
  el.setAttribute('aria-label', n.label + ' · ' + plainText(n.comment));
  return el;
}
// The comments follow each other as their passages are read. Beside a page whose middle is open those on the right belong
// to one column, or to what is over both, and stand from top to bottom. Each begins beside its passage, or below the one
// before it. What would leave the page, or the open middle, moves up. When there are more than fit, the long ones are cut
// off.
function stackBeside(page, shape, middle) {
  const list = [...page.querySelectorAll('.besideNote')].map((el) => {
      const n = theNote(el.dataset.note),
        { at, rects } = passageOn(shape, n),
        inner = inMiddle(n, middle, rects[0]),
        // One can go on in the next column.
        top = Math.min(...rects.filter((r) => !inner || r.left < middle.cut).map((r) => r.top)) - 2;
      return { el, side: inner ? 'inner' : n.side, at: middle && n.side === 'right' ? top : at, y: (rects[0].top + rects[0].bottom) / 2, top, high: el.offsetHeight };
    }),
    stack = (side, from = 0, to = shape.height) => {
      const here = list.filter((x) => x.side === side && x.y > from && x.y < to);
      for (const x of here) x.top -= from;
      stackNotes(here, to - from);
      for (const x of here) x.top += from;
    };
  stack('left');
  stack('right');
  for (const zone of middle?.zones || []) stack('inner', ...zone);
  for (const { el, top, cut } of list) (el.style.top = (top / shape.height) * 100 + '%'), (el.style.maxHeight = cut ? cut + 'px' : ''), el.classList.toggle('long', !!cut);
}
function stackNotes(list, height, gap = 6) {
  const share = height / list.length - gap;
  if (list.reduce((sum, x) => sum + x.high + gap, 0) > height) for (const x of list) if (x.high > share) x.high = x.cut = share;
  list.sort((a, b) => a.at - b.at);
  let end = 0;
  for (const x of list) (x.top = Math.max(x.top, end)), (end = x.top + x.high + gap);
  end = height - gap;
  for (const x of [...list].reverse()) (x.top = Math.max(0, Math.min(x.top, end - x.high))), (end = x.top - gap);
}
// The field for a comment lies where the comment stands.
function stayBeside(card) {
  const R = reader,
    n = theNote(R.note),
    width = Math.max(R.room[n.side], 200);
  card.style.width = width + 'px'; // before anything is measured, so that the browser lays out once
  const page = R.box.querySelector(`.page[data-page-number="${n.page}"]`),
    el = R.el.getBoundingClientRect(),
    shown = R.box.getBoundingClientRect(),
    mark = page?.querySelector(`.pdfMarks [data-note="${n.id}"]`),
    base = page ? pageBox(page) : shown,
    open = page ? openBy(page) : 0,
    middle = open && middleOf(page),
    unit = (base.width - open) / R.wide,
    at = mark?.getBoundingClientRect(),
    side =
      n.side === 'left'
        ? base.left + R.edges[0] * unit - besideGap + 9 - width
        : at && inMiddle(n, middle, { left: at.left - base.left, top: at.top - base.top, bottom: at.bottom - base.top })
          ? base.left + middle.cut + innerGap - 9
          : base.left + R.edges[1] * unit + open + besideGap - 9,
    top = at ? at.top - 36 : shown.top;
  const high = card.offsetHeight;
  card.style.left = Math.max(shown.left + 4, Math.min(side, shown.right - width - 4)) - el.left + 'px';
  card.style.top = Math.max(shown.top + 8, Math.min(top, shown.bottom - high - 8)) - el.top + 'px';
}
const quotesOn = (n) => [...(paperMarks().pages.get(n) || []), ...askedOn(n), ...(reader.sought?.page === n ? [reader.sought] : [])].sort((a, b) => !!a.cut - !!b.cut);
// What would be drawn on a page. One that shows it already is left alone, as drawing it anew can be seen as a stutter.
const markedOn = (n, quotes = quotesOn(n)) =>
  JSON.stringify([reader.room, ...quotes.map((q) => (q.talk ? [q.text, q.nth, q.talk.id, q.at, q.question, q.talk === reader.card] : [q.id, q.text, q.nth, q.comment, q.label, q.id && toneOf(q)]))]);
function pdfMark(n) {
  const page = reader?.box.querySelector(`.page[data-page-number="${n}"]`),
    layer = page?.querySelector('.textLayer, .docText');
  if (!layer?.getClientRects().length) return; // pdf.js hides it until the page has its new size, and tells then
  const quotes = quotesOn(n),
    shape = pageShape(page, layer),
    marked = markedOn(n, quotes);
  if (shape.marked === marked && reader.seek !== n && (!quotes.length || page.querySelector('.pdfMarks'))) return;
  shape.marked = marked;
  // All places are read before anything is drawn. Each question after a change makes the browser lay out the page again,
  // which held up the scrolling where a page with many notes came into sight.
  // The words are out of the browser's layout until it has seen that they are in sight, see app.css. The WebKit of macOS 15
  // tells no place of them before that.
  layer.style.contentVisibility = 'visible';
  const ready = quotes.map((q) => {
    const found = passageOn(shape, q);
    if (q === reader.evidenceFlash) {
      const letters = pageLetters(layer).text, want = pdfLetters(q.text);
      if (!want || letters.indexOf(want) !== letters.lastIndexOf(want)) return { q, found: { at: -1, rects: [] }, path: null };
    }
    if (q.cut && found.rects.length) found.covered();
    return { q, found, path: (q.shape === 'box' || q.shape === 'line') && found.rects.length ? penPath(q, found) : null };
  });
  layer.style.contentVisibility = '';
  page.querySelectorAll('.pdfMarks, .pdfPen, .cut, .noteSign, .besideNote').forEach((x) => x.remove());
  if (!quotes.length) return;
  const marks = document.createElement('div'),
    pen = document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
    hint = pdfLetters(reader.quoted || ''),
    middle = middleOf(page),
    known = reader.places.size;
  marks.className = 'pdfMarks';
  pen.setAttribute('class', 'pdfPen');
  pen.setAttribute('viewBox', `0 0 ${shape.width} ${shape.height}`);
  pen.setAttribute('preserveAspectRatio', 'none');
  page.append(marks, pen); // what is covered lies over them
  let jump;
  for (const { q, found, path } of ready) {
    const want = pdfLetters(q.text),
      { at, rects } = found,
      hot = reader.seek === n && !q.id && (reader.target ? q.asked === reader.target : hint ? want.includes(hint) || hint.includes(want) : !q.talk);
    if (q.id) reader.places.set(q.head, at);
    if (at < 0 || !rects.length) continue;
    if (q.cut) {
      const drawn = drawCut(q, found, page, shape);
      if (reader.seek === n && q.id === reader.target) jump ||= drawn;
      continue;
    }
    if (path) pen.append(path);
    if (q.comment?.trim() || q.question) page.append(besideText(q) ? besideNote(q, middle, rects) : noteSign(q, rects[0], page, shape));
    if (q.talk && !q.question && q.talk !== reader.card && !q.pinned) continue;
    if (q === reader.sought && !hot) continue;
    for (const r of q.shape === 'box' ? found.covered().covers : linesOf(rects)) {
      const m = document.createElement('i');
      if (hot) m.className = 'hot';
      if (path) m.className = 'bare'; // only takes the click
      if (q.question) {
        m.dataset.talk = q.key;
        if (q.talk !== reader.card && !hot) m.className = 'bare';
      }
      if (q.id) {
        m.dataset.note = q.id;
        m.classList.toggle('on', q.id === reader.note);
        m.style.setProperty('--tone', noteColor(q.label));
      }
      if (q.talk && q.talk === reader.card) m.dataset.card = '';
      if (hot || (reader.seek === n && q.id && q.id === reader.target)) jump ||= m;
      marks.append(placeOn(m, r, shape));
    }
  }
  stackBeside(page, shape, middle);
  if (jump) {
    reader.seek = 0;
    reader.target = '';
    jump.scrollIntoView({ block: 'center' });
    if (reader.evidenceFlash) {
      const R = reader, flash = R.evidenceFlash;
      clearTimeout(R.evidenceTimer);
      R.evidenceTimer = setTimeout(() => {
        if (reader !== R || R.evidenceFlash !== flash) return;
        if (R.sought === flash) R.sought = null;
        R.evidenceFlash = null;
        pdfMark(n);
      }, 2500);
    }
  }
  if (reader.places.size !== known) drawNotes();
  else placeNote();
}
// A note with a comment and a passage that was asked about have a sign in the nearer margin, beside the first line.
// Questions about passages that begin in the same line have one together.
function noteSign(n, r, page, base) {
  const right = r.left > base.width * 0.48,
    same = n.talk && [...page.querySelectorAll('.noteSign[data-talk]')].find((s) => s.right === right && Math.abs(s.line - r.top) < (8 * base.height) / 1000);
  if (same) return nameSign(same, [...same.asked, n]);
  const sign = document.createElement('button'),
    side = right ? 'right' : 'left',
    taken = [...page.querySelectorAll('.noteSign')].filter((s) => s.style[side]).map((s) => parseFloat(s.style.top)),
    step = 2000 / base.height; // 20 pixels
  let top = (r.top / base.height) * 100;
  // Below the signs that are there. Beside them it would lie on the text.
  while (taken.some((t) => Math.abs(t - top) < step * 0.9)) top += step;
  sign.className = 'noteSign';
  if (n.talk) nameSign(Object.assign(sign, { right, line: r.top }), [n]);
  else {
    sign.dataset.note = n.id;
    sign.title = plainText(n.comment);
    sign.setAttribute('aria-label', `주석 · ${n.label}`);
    sign.innerHTML = ic('sticky-note', 13);
  }
  // Beside the text, or at the edge of what is seen
  sign.style.cssText = `--tone:${n.talk ? 'var(--accent)' : toneOf(n)};${side}:max(1%, var(--cut-${side}, -100%)${reader.room ? `, ${right ? `100% - ${acrossPage(reader.edges[1], true)}` : acrossPage(reader.edges[0])} - 26px` : ''});top:${top}%`;
  return sign;
}

function nameSign(sign, asked) {
  const [{ talk, question }] = asked,
    many = asked.length > 1;
  sign.asked = asked;
  sign.dataset.talk = asked.map((q) => q.key).join(' ');
  sign.title = many ? `이 구절의 질문 ${asked.length}개 보기` : `${talk.temp ? '팝업으로' : '채팅으로'} 열기 · ${question}`;
  sign.setAttribute('aria-label', many ? `질문 ${asked.length}개` : `${talk.temp ? '임시 질문' : '질문'} · ${question}`);
  sign.innerHTML = ic(asked.every((q) => q.talk.temp) ? 'message-square' : 'messages-square', 13) + (many ? `<b>${asked.length}</b>` : '');
  return sign;
}

// A click on a paper, or on a link to a page of one, opens the reader instead of another program.
document.addEventListener(
  'click',
  (e) => {
    if (locked || app?.demo || e.button) return;
    const link = e.target.closest?.('.mdA[data-href^="#pdf-"], a[href^="#pdf-"]');
    let found = !link && paperAt(e.target);
    if ((link || found) && $('#postText')) {
      // Opening would close the post being written.
      e.preventDefault();
      e.stopPropagation();
      toast('글 작성을 마친 뒤 열 수 있습니다.');
    } else if (link) {
      e.preventDefault();
      e.stopPropagation();
      const [, sha, page] = /^#pdf-([0-9a-f]{12})-(\d+)$/.exec(link.dataset.href || link.getAttribute('href')) || [],
        paper = sha && paperBySha(sha);
      if (!paper) return toast('이 컴퓨터의 일지에 없는 문서입니다.', true);
      // The line above the link says which of the passages on the page it is.
      const above = (link.closest('.cm-line')?.previousElementSibling || link.closest('p')?.previousElementSibling)?.textContent;
      if (link.closest('#overlay')) closeModal();
      openPdf(paper, { page: +page, quoted: above || ' ' });
    } else if (found) {
      e.preventDefault();
      e.stopPropagation();
      const from = found.el;
      if (from.closest('#overlay')) closeModal();
      openPdf(found.paper, { from });
    }
  },
  true,
);
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-shared-pdf]')) e.preventDefault(), e.target.click();
});
