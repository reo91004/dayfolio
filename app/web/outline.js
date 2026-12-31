'use strict';
// A table of contents in own words, across the papers of a project. It is written beside them: in a window of its own
// (outline.html) or in the tab beside a paper. The text is Markdown, whose marks packaging/editor/outline.js turns into
// levels, and a part of the day on which it was begun, outline-<project> or outline-all. The window has no code of its
// own: this page draws both and is the only one that saves.
let outlineOn = { of: '', day: '' }, // the outline that is shown. A day is given only from the row on that day
  outlineWindow = null;
const outlineName = '목차표',
  outlineLevels = [
    ['주제', '큰 주제'],
    ['1.', '주제 아래의 절'],
    ['1)', '절 아래의 항목'],
    ['–', '항목의 세부 내용'],
  ];
const outlinesIn = (v) => (v?.parts || []).filter((p) => isOutline(p) && p.text?.trim());
const outlineOwner = (id) => project(id.replace('outline-', ''));
// Two computers can have begun one each before they met. The older counts, and the other can be opened from its day.
function outlineNow() {
  const id = 'outline-' + outlineOn.of,
    [day, v] = journalDays()
      .filter(([d, v]) => partOf(v, id) && (!outlineOn.day || d === outlineOn.day))
      .sort(([a], [b]) => a.localeCompare(b))[0] || [dayNow()];
  return { id, day, text: (v && partOf(v, id)?.text) || '' };
}
// Lines without a word are nothing yet.
const outlineText = (text) => (text.split('\n').some((l) => outlineParts(l).words.trim() || outlineParts(l).link) ? text : '');
function writeOutline(text) {
  const { id, day } = outlineNow(),
    v = dayDraft(day);
  if (blank(v) && outlineOwner(id)) v.projects = [outlineOn.of];
  Object.assign(addPart(v, id), { title: outlineName, text: outlineText(text) });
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
// As long as one is shown its project stays, whatever paper is read beside it. Otherwise it is that of the page or paper.
function outlineOfHere() {
  if (!outlineBoxes().length) outlineOn = { of: outlineHere(), day: '' };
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

function fillOutline(box) {
  box.className = 'outlineBox';
  box.innerHTML = `<div class="outlineHead"><button class="quiet outlinePick" data-do="pick" aria-expanded="false" title="다른 프로젝트의 목차표"></button><span class="grow"></span><button class="quiet" data-do="copy" title="Markdown으로 복사합니다">${ic('copy', 14)}<span>복사</span></button>${box.ownerDocument === document ? `<button class="quiet" data-do="window" title="논문 옆이나 다른 화면에 따로 띄웁니다">${ic('app-window', 14)}새 창</button>` : ''}</div>
  <div class="outlineTools"><div class="segment" role="group" aria-label="단계">${outlineLevels.map(([t, title], i) => `<button class="out${i}" data-level="${i}" title="${title}"><span>${t}</span></button>`).join('')}</div><button class="quiet" data-do="strong" title="고른 글이나 줄 전체를 돋보이게 합니다 (${app.os === 'darwin' ? '⌘' : 'Ctrl+'}B)">${ic('highlighter', 14)}강조</button></div>
  <div class="outlineChoices" hidden></div>
  <md-text outline aria-label="${outlineName}" placeholder="주제를 쓰고 Enter를 누르세요. Tab은 한 단계 안으로, Shift+Tab은 밖으로 갑니다. 논문에서 고른 글은 ‘${outlineName}’ 단추로 넣습니다."></md-text>`;
  const text = box.querySelector('md-text'),
    choices = box.querySelector('.outlineChoices');
  text.addEventListener('input', () => {
    if (outlineText(text.value) !== outlineNow().text) writeOutline(text.value);
    drawOutline();
  });
  text.addEventListener('level', () => showLevel(box));
  const pick = (open) => {
    choices.hidden = !open;
    box.querySelector('.outlinePick').setAttribute('aria-expanded', open);
  };
  box.addEventListener('mousedown', (e) => e.target.closest('.outlineTools') && e.preventDefault()); // the cursor stays
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || choices.hidden) return;
    e.stopPropagation();
    pick(false);
    text.focus();
  });
  box.addEventListener('click', (e) => {
    const at = (s) => e.target.closest(s),
      act = at('[data-do]')?.dataset.do,
      level = at('[data-level]')?.dataset.level,
      choice = at('[data-of]')?.dataset.of,
      source = at('.outSource');
    if (level) text.level = +level;
    else if (act === 'strong') text.strong();
    else if (act === 'window') openOutline();
    else if (act === 'pick' && choices.hidden) {
      const row = (id, name, dot = '') => `<button class="menuitem" data-of="${id}" ${id === outlineOn.of ? 'aria-current="true"' : ''}>${ic('check', 14)}${dot}<span class="truncate">${name}</span></button>`;
      choices.innerHTML = taggable().map((p) => row(p.id, indent(p) + esc(p.name), dot(p))).join('') + row('all', '프로젝트 없음');
      return pick(true);
    } else if (act === 'copy') copyOutline(at('[data-do]'));
    else if (choice) {
      outlineOn = { of: choice, day: '' };
      drawOutline();
    } else if (source) return openSource(source);
    if (!choices.hidden) pick(false);
    if (level || act === 'strong' || choice) text.focus();
  });
  drawOutline();
}
function showLevel(box) {
  const { level } = box.querySelector('md-text');
  box.querySelectorAll('[data-level]').forEach((b) => {
    b.classList.toggle('current', +b.dataset.level === level);
    b.setAttribute('aria-pressed', +b.dataset.level === level);
  });
}
// The outline as it is now, wherever it is shown
function drawOutline() {
  const boxes = outlineBoxes();
  if (!boxes.length) return;
  const { id, day, text } = outlineNow(),
    p = outlineOwner(id),
    name = p ? esc(p.name) : outlineOn.of === 'all' ? '프로젝트 없음' : outlineName;
  for (const box of boxes) {
    put(box.querySelector('.outlinePick'), `${dot(p)}<b class="truncate">${name}</b>${ic('chevron-down', 13)}`);
    const el = box.querySelector('md-text'),
      shows = `${id} ${day}`;
    // Undoing leads back within one outline, and not into another.
    if (box.shows !== shows) (box.shows = shows), el.turnTo(text);
    else if (outlineText(el.value) !== text) el.follow(text);
    showLevel(box);
  }
  if (outlineShown()) outlineWindow.document.title = p ? `${outlineName} · ${p.name}` : outlineName;
}
// The window belongs to this page and goes with it.
function openOutline(of, day = '') {
  if (of) outlineOn = { of, day };
  else outlineOfHere();
  if (outlineWindow && !outlineWindow.closed) {
    drawOutline();
    return raise(outlineWindow);
  }
  outlineWindow = window.open('outline.html', 'dayfolioOutline', 'popup,width=460,height=720');
  if (!outlineWindow) toast('브라우저가 새 창을 막았습니다. 이 주소의 팝업을 허용해 주세요.', true);
}
// Called by outline.html. A project without its outline yet begins with the cursor in it.
function outlineReady(win) {
  outlineWindow = win;
  fillOutline(win.document.body.firstElementChild);
  win.document.querySelector('md-text').focus();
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
async function copyOutline(button) {
  const text = outlineNow()
    .text.split('\n')
    .map((l) => {
      const { level, words, link } = outlineParts(l);
      return outlineLine(level ?? 0, words) + (link && ` (${/\[(.*?)\]/.exec(link)[1]})`);
    })
    .join('\n');
  try {
    await button.ownerDocument.defaultView.navigator.clipboard.writeText(text);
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
  if (box) return box.querySelector('md-text').addLine(found.text, link);
  outlineOfHere();
  const { text } = outlineNow(),
    { level, words } = headingOf(found.text),
    p = outlineOwner('outline-' + outlineOn.of);
  writeOutline((text.trim() ? text.trimEnd() + '\n' : '') + outlineLine(level ?? 1, words, link));
  drawOutline(); // the tab that is not in front
  toast(`${p ? `‘${p.name}’ ` : ''}${outlineName}에 넣었습니다.`);
}
// What the day shows of the outlines that were begun on it
document.addEventListener('click', (e) => {
  const id = !locked && e.target.closest('#dayNotes [data-outline]')?.dataset.outline;
  if (id) openOutline(id.replace('outline-', ''), selected);
});
