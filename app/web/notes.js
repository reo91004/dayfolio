'use strict';
// Notes on papers: a passage that was marked in the reader, with a label and a comment. Each is a part of the day it
// was written on (see Part in sections.go) and is saved with it. Its id says which paper it is on, its title is the
// label, and its text is a quote of the passage with a link to the place, an empty line, and the comment.
let reader = null; // the open paper, see pdf.js
// Every day of the journal, with what is being written on it in place of what is saved.
const journalDays = () => [[selected, draft], ...[...new Set([...Object.keys(state.entries), ...others.keys()])].filter((d) => d !== selected).map((d) => [d, others.get(d)?.now || state.entries[d]])];

const noteColors = new Map([['배경지식', '#4782ea'], ['핵심', '#e0a100'], ['방법', '#17a48a'], ['결과', '#9166d8'], ['질문', '#db668f']]),
  furtherColors = ['#35a3cc', '#e57153', '#5c9e3a', '#b455b0', '#96684a', '#4968b2', '#80905e'];
// A passage that is hidden, or stands there in own words (cuts.js), has one of these in place of a label.
const cutColors = new Map([['가림', '#7c8b88'], ['내 말', '#0b5c50']]), // own words have the colour that they have on the page
  cutTitles = [...cutColors.keys()];
// Boxes and lines are the pen of who reads, and an answer can be left beside the passage that it is about. The end of the
// id says which it is, -box1 to -box4, -line or -answer, and the title says it to older versions, which show a mark with
// that label.
const savedAnswer = '답변',
  shapes = { box: '상자', line: '취소선', answer: savedAnswer },
  shaped = /-(box|line|answer)(\d?)$/,
  // Where their comments stand: on the right what the paper says, on the left why words do not matter.
  sides = { box: 'right', answer: 'right', line: 'left' },
  // The number of a box is its colour, which is another one than those before and after it, so that each is seen as one.
  boxColors = ['#cf3f4c', '#2b62c9', '#1b8055', '#8a4cc4'];
const noteColor = (label) => cutColors.get(label) || { 상자: boxColors[1], 취소선: '#4b5654', [savedAnswer]: '#0f7390' }[label] || noteColors.get(label) || furtherColors[[...label].reduce((n, c) => (n * 31 + c.codePointAt()) % 9973, 7) % furtherColors.length];
const noteTag = (label, color = noteColor(label)) => tag({ name: label, color });

// The quotes from papers in a text: the quoted lines above each link to a place. nth tells which of the same
// passages on the page is meant.
function quotesIn(text) {
  const out = [];
  let lines = [];
  for (const line of text.split('\n')) {
    const quoted = /^\s*>\s?(.*)$/.exec(line)?.[1];
    const ref = quoted !== undefined && /\[([^\]]*)\]\(#pdf-([0-9a-f]{12})-(\d+)(?:-(\d+))?\)/.exec(quoted);
    if (quoted !== undefined && !ref) lines.push(quoted);
    else {
      if (ref && lines.length) out.push({ where: ref[1], sha: ref[2], page: +ref[3], nth: +ref[4] || 1, text: lines.join(' ').replace(/\\(?=[!-/:-@[-`{-~])/g, '') });
      lines = [];
    }
  }
  return out;
}
// Only the first quote tells the place, so a comment can quote other papers.
function readNote(day, p) {
  const cut = p.id.startsWith('cut-'),
    [, pen, tone] = shaped.exec(p.id) || [],
    shape = cut ? 'cut' : pen || 'pen',
    // The link to the place ends the quote, as the empty line below it can be lost when two changes are put together.
    [, head, comment] = /^((?:>.*\n)*?>.*\]\(#pdf-.*(?:\n|$)|(?:>.*(?:\n|$))*)([^]*)$/.exec(p.text),
    // A saved answer names its paper and no passage of it.
    place = quotesIn(head)[0] || { where: /\[([^\]]*)\]\(#pdf-/.exec(head)?.[1] || '', page: 0, nth: 1, text: '' };
  return { ...place, id: p.id, day, sha: p.id.split('-')[1], cut, shape, side: sides[shape], tone: +tone, label: cut ? cutTitles[+!!comment.trim()] : shapes[shape] || p.title || '주석', head: head.trimEnd(), comment: comment.replace(/^\n+/, '') };
}
const notesIn = (day, v) => (v?.parts || []).filter(onPaper).map((p) => readNote(day, p));
// A passage that is only hidden or struck out is not wanted in the day or in reports either.
const toldNotes = (day, v) => notesIn(day, v).filter((n) => !(n.cut || n.shape === 'line') || n.comment.trim());
// Word keeps no pages in its files, so a quote from one names none.
const pageOf = (n) => / (\d+쪽)$/.exec(n.where)?.[1] || '';
function byPaper(notes) {
  const papers = new Map();
  for (const n of [...notes].sort((a, b) => a.page - b.page)) papers.set(n.sha, [...(papers.get(n.sha) || []), n]);
  return [...papers.values()].map((list) => [list[0].where.replace(/ \d+쪽$/, '') || '문서', list]);
}
function noteRow(n, place = pageOf(n), el = 'button') {
  const words = plainText(n.comment);
  return `<${el} class="noteRow" data-note="${n.id}" style="--tone:${toneOf(n)}"><span class="flex">${noteTag(n.label, toneOf(n))}<span class="xs muted push">${place}</span></span>${n.text && `<span class="notePassage">${esc(n.text)}</span>`}${words && `<span class="noteWords">${esc(words)}</span>`}</${el}>`;
}
// The row of the day's files and notes: what it says, and one row for each paper with notes of that day.
function drawDayNotes() {
  const box = $('#dayNotes'),
    notes = toldNotes(selected, draft);
  if (!box) return;
  box.innerHTML = byPaper(notes)
    .map(([name, list]) => `<button class="paperRow" data-note="${list[0].id}">${ic('file-text', 15)}<span class="grow truncate">${esc(name)}</span><span class="muted">주석 ${list.length}개</span>${ic('chevron-right', 14)}</button>`)
    .concat(outlinesIn(draft).map((p) => `<button class="paperRow" data-outline="${p.id}" title="${esc(outlineTitle(p))}"><span class="fileIcon">${ic('list-tree', 17)}</span><span class="grow"><span class="strong truncate">${esc(outlineTitle(p))}</span><span class="xs muted truncate">${esc(outlineOwner(p.id)?.name || '')}</span></span>${ic('chevron-right', 14)}</button>`))
    .join('');
  const row = box.closest('.dayFiles'),
    sum = row.querySelector('.fileSum'),
    name = sum.dataset.name,
    files = name && draft.files.length,
    outlines = outlinesIn(draft).length;
  sum.textContent = [files && `${name === '첨부 자료' ? '자료' : name} ${files}개`, notes.length && `논문 주석 ${notes.length}개`, outlines && `${outlineName} ${outlines}개`].filter(Boolean).join(' · ') || name;
  row.hidden = !name && !box.innerHTML;
}
document.addEventListener('click', (e) => {
  const id = !locked && e.target.closest('#dayNotes [data-note]')?.dataset.note,
    n = id && notesIn(selected, draft).find((n) => n.id === id),
    paper = n && paperBySha(n.sha);
  if (paper) openPdf(paper, { page: n.page, note: id });
  else if (n) {
    // The file is gone from the journal. What was written on it is not.
    const [name, list] = byPaper(toldNotes(selected, draft)).find(([, list]) => list[0].sha === n.sha);
    modal(name, `<p class="detail">이 컴퓨터의 일지에 첨부되어 있지 않아 문서는 열 수 없습니다. 이날 적은 주석만 보여 줍니다.</p>${list.map((n) => noteRow(n, pageOf(n), 'div')).join('')}`);
  }
});
// The notes of a paper from its beginning to its end. Those without a known place come last on their page.
function inOrder(notes) {
  const place = (n) => reader.places.get(n.head) ?? Infinity;
  return [...notes].sort((a, b) => a.page - b.page || place(a) - place(b) || 0);
}
const toneOf = (n) => (n.shape === 'box' && boxColors[n.tone - 1]) || noteColor(n.label);
// The number of the colour for a new box at that place: another one than those of the boxes before and after it.
function nextTone(page, at) {
  const boxes = inOrder(paperMarks().notes.filter((n) => n.shape === 'box')),
    i = boxes.findIndex((b) => b.page > page || (b.page === page && reader.places.get(b.head) > at)),
    [before, after] = i < 0 ? [boxes.at(-1)] : [boxes[i - 1], boxes[i]],
    after1 = (tone) => (tone % boxColors.length) + 1,
    tone = after1(before?.tone || 0);
  return tone === after?.tone ? after1(tone) : tone;
}
// The same as text, for reports. The place is named in words, as the link leads nowhere outside the app.
function notesText(day, v, mark, text) {
  return byPaper(toldNotes(day, v))
    .map(([name, list]) => `${mark}# ${name}\n\n` + list.map((n) => [`**${n.label}**${pageOf(n) && ' · ' + pageOf(n)}`, n.head.split('\n').filter((l) => !l.includes('](#pdf-')).join('\n'), n.comment.trim() && text(n.comment)].filter(Boolean).join('\n\n')).join('\n\n'))
    .join('\n\n');
}

// After every change of the journal: what the paper, the list beside it and the open day show of it.
function notesChanged() {
  if (reader) {
    pdfRoom();
    pdfMarkAll();
    drawNotes();
  }
  drawDayNotes();
}
// What the journal says about the open paper: the marks on each page, and all notes. A page that is drawn must
// not search every day, so this is read again only after a change.
function paperMarks() {
  const R = reader,
    { sha } = R.paper;
  if (R.read?.state !== state || R.read.draft !== draft || R.read.version !== version) {
    const notes = journalDays().flatMap(([d, v]) => notesIn(d, v)).filter((n) => n.sha === sha),
      pages = new Map();
    for (const q of [...pdfQuotes(sha), ...notes]) pages.set(q.page, [...(pages.get(q.page) || []), q]);
    R.read = { state, draft, version, notes, pages };
  }
  return R.read;
}
// The place of a passage among the letters of its page, or -1.
function placeIn(letters, { text, nth = 1 }) {
  const want = pdfLetters(text);
  let at = -1;
  for (let i = 0; i < nth && (i === 0 || at >= 0); i++) at = want ? letters.indexOf(want, at + 1) : -1;
  return at;
}
// Looks for the notes on pages that were not drawn yet, so that the list has their order and names those that
// have no place. Word and Hangul documents tell it only as their pages are drawn.
async function seekNotes(R) {
  if (!R.doc.getPage) return;
  const pages = new Map();
  for (const n of paperMarks().notes) {
    if (!n.text || R.places.has(n.head)) continue;
    if (!pages.has(n.page))
      pages.set(
        n.page,
        await R.doc
          .getPage(n.page)
          .then((p) => p.getTextContent())
          .then(({ items }) => pdfLetters(items.map((i) => i.str || '').join('')), () => ''),
      );
    if (reader !== R) return;
    R.places.set(n.head, placeIn(pages.get(n.page), n));
  }
  if (!pages.size) return;
  drawNotes();
}

// The label that was used last, also before the app was started again. Saved answers (chats.js) have their own.
let usedLabel = '';
const labelsOf = (days) => days.flatMap(([, v]) => (v.parts || []).filter((p) => onPaper(p) && p.title && !p.id.startsWith('cut-') && !shaped.test(p.id)).map((p) => p.title));
const lastLabel = () => usedLabel || labelsOf(journalDays().sort(([a], [b]) => a.localeCompare(b))).findLast((l) => l !== savedAnswer) || '핵심';
const noteLabels = () => [...new Set([...noteColors.keys(), ...labelsOf(journalDays()).sort((a, b) => a.localeCompare(b, 'ko'))])];

// shape is the end of the id of a box, a line or an answer.
function addNote(paper, title, text, shape = '') {
  const id = `${shape === 'cut' ? 'cut' : 'note'}-${paper.sha}-${uid().replaceAll('-', '').slice(0, 12)}${shaped.test('-' + shape) ? '-' + shape : ''}`;
  Object.assign(addPart(draft, id), { title, text });
  mark();
  copyJob(keepPaper(selected, paper));
  return id;
}
// The selected passage. It has one place, so what was selected on the next page stays out.
function onePage() {
  const found = pdfSelected();
  if (!found || found.layer.contains(found.range.endContainer)) return found;
  getSelection().setBaseAndExtent(found.range.startContainer, found.range.startOffset, found.layer, found.layer.childNodes.length);
  return pdfSelected() || void toast('한 쪽 안에서 문장을 골라 주세요.', true);
}
// Which of the same words on its page a passage is.
function nthOf({ layer, text: words, range }) {
  const { text, places } = pageLetters(layer),
    want = pdfLetters(words),
    start = places.findIndex(([node, i]) => range.comparePoint(node, i) >= 0);
  let nth = 0;
  for (let at = -1; want && (at = text.indexOf(want, at + 1)) >= 0 && at <= start; ) nth++;
  return Math.max(1, nth);
}
// Marks the selected passage, puts a box around it, strikes it out, or hides it. write opens the note to write in it.
function newNote(write, shape = 'pen') {
  const R = reader,
    paper = paperBySha(R.paper.sha);
  if (!paper) return;
  const found = onePage();
  if (!found || !pdfLetters(found.text)) return;
  const nth = nthOf(found),
    head = pdfPassage(paper, found, nth),
    at = () => placeIn(pageLetters(found.layer).text, { text: found.text, nth }),
    same = paperMarks().notes.find((n) => n.head === head && n.shape === shape);
  const id = same?.id || addNote(paper, shape === 'cut' ? cutTitles[0] : shapes[shape] || lastLabel(), head, shape === 'box' ? 'box' + nextTone(found.page, at()) : shape);
  pdfUnselect();
  openNote(write || same ? id : '');
  if (write) R.el.querySelector('.noteCard md-text')?.focus(); // what is being written in is not drawn a second time
  notesChanged();
}
// The paper is attached to the day that has notes on it: so the day shows what was read, and the paper stays.
async function keepPaper(d, paper) {
  const has = (v) => v?.files?.some((f) => materialID(f).startsWith(paper.sha)),
    join = (added) => view === 'project' && filterTag() && (joinProject(draft, draft.files.find((f) => materialID(f).startsWith(paper.sha)), filterTag(), added), mark());
  if (has(draft)) return join(false);
  await saveNow();
  await queue(async () => (state = (await api('reuse', { id: paper.id, date: d, where: paper.date })).state));
  if (d !== selected || has(draft)) return;
  const f = entry(d).files.find((f) => materialID(f).startsWith(paper.sha)),
    label = labelOf(entry(paper.date), f);
  draft.files.push({ ...f });
  draftBase.files.push({ ...f });
  if (label) setKind(draft.files.at(-1), 'label:' + label), mark();
  join(true);
  if ($('#book') && !$('#book').contains(document.activeElement)) drawBook();
}
// read is the day as it was when the note was shown, so that what came from elsewhere since then is kept.
function changeNote(id, day, change, read) {
  const v = dayDraft(day, read),
    p = partOf(v, id);
  if (!p) return; // removed elsewhere in the meantime
  change(p, v);
  mark();
}
const theNote = (id) => paperMarks().notes.find((n) => n.id === id);
function dropNote(id) {
  changeNote(id, theNote(id)?.day, (p, v) => (v.parts = v.parts.filter((x) => x !== p)));
  openNote('');
  notesChanged();
}
function labelNote(id, label) {
  usedLabel = label;
  changeNote(id, theNote(id)?.day, (p) => (p.title = label));
  drawNotes(true);
  notesChanged();
  const card = reader.el.querySelector('.noteCard');
  if (!card?.contains(document.activeElement)) card?.querySelector('[aria-pressed=true]').focus({ preventScroll: true });
}
// A mark of the highlighter becomes a box with the same words.
function boxNote(id) {
  const { day, page, head } = theNote(id),
    box = `${id}-box${nextTone(page, reader.places.get(head))}`;
  changeNote(id, day, (p) => Object.assign(p, { id: box, title: shapes.box }));
  openNote(box);
  notesChanged();
}
// Opens the card of a note, or none. go shows its passage as well.
function openNote(id, go = false) {
  const R = reader,
    n = id && theNote(id);
  if (n && R.card && !R.listed) closeCard();
  R.note = n ? id : '';
  pdfRoom();
  drawNotes(true);
  if (!n?.text || !go) return;
  R.quoted = '';
  R.target = id;
  pdfGo(n.page);
}
// Who chooses a note on the page can write on at its end.
function editNote(id) {
  openNote(id);
  const field = reader.el.querySelector('.noteCard md-text');
  field?.focus();
  field?.view.dispatch({ selection: { anchor: field.view.state.doc.length } });
}
function noteCard(n) {
  if (n.cut)
    return `<section class="noteCard ofCut" data-note="${n.id}" data-day="${n.day}" style="--tone:${noteColor(n.label)}" aria-label="가린 부분">
   <div class="flex"><span class="xs muted grow">${placeOf(n)}</span><button class="quiet drop">${ic('undo-2', 14)}가림 해제</button>${icon('x', '', '닫기', '', 'small shut', 15)}</div>
   <p class="notePassage">${esc(n.text)}</p>
   <span class="xs muted ownHead">내 말</span><md-text class="txt" aria-label="내 말" placeholder="가린 자리에 보일 내 말을 쓰세요" value="${esc(n.comment)}"></md-text></section>`;
  if (n.shape !== 'pen')
    return `<section class="noteCard ofPen" data-note="${n.id}" data-day="${n.day}" style="--tone:${toneOf(n)}" aria-label="${n.label}">
   <div class="flex"><span class="xs muted grow truncate">${placeOf(n)}</span>${icon('trash-2', '', n.label + ' 지우기', '', 'small drop', 15)}${icon('x', '', '닫기', '', 'small shut', 15)}</div>
   <md-text class="txt" aria-label="${n.label} 메모" placeholder="${{ box: '이 문단을 한마디로', line: '줄 그은 까닭' }[n.shape] || '메모'}" value="${esc(n.comment)}"></md-text></section>`;
  return `<section class="noteCard" data-note="${n.id}" data-day="${n.day}" style="--tone:${noteColor(n.label)}" aria-label="주석">
   <div class="flex"><span class="xs muted grow">${placeOf(n)}</span>${n.text && `<button class="quiet toBox" title="여백에 메모가 보이는 상자로 바꿉니다">${ic('square', 13)}상자로</button>`}${icon('trash-2', '', '주석 삭제', '', 'small drop', 15)}${icon('x', '', '닫기', '', 'small shut', 15)}</div>
   ${n.text && `<p class="notePassage">${esc(n.text)}</p>`}
   <div class="flex wrap noteLabels" role="group" aria-label="라벨">${noteLabels().map((l) => `<button data-label="${esc(l)}" aria-pressed="${l === n.label}">${noteTag(l)}</button>`).join('')}<button class="link newLabel">새 라벨…</button></div>
   <md-text class="txt" aria-label="주석" placeholder="메모" value="${esc(n.comment)}"></md-text></section>`;
}
const placeOf = (n) => [short(n.day), pageOf(n)].filter(Boolean).join(' · ') + (reader.places.get(n.head) === -1 ? ' · 자리를 찾지 못함' : '');
// The list beside the paper, or below it in a narrow window. The open note is in the list while that is shown, and
// lies by its passage otherwise. What is being written is left alone unless now is set.
function drawNotes(now = false) {
  const R = reader,
    panel = R.el.querySelector('.paperNotes'),
    was = R.el.querySelector('.noteCard'),
    box = was?.querySelector('md-text'),
    writing = !!box?.contains(document.activeElement);
  R.box.querySelectorAll('[data-note]').forEach((m) => m.classList.toggle('on', m.dataset.note === R.note));
  if (writing && !now) return;
  const place = (n) => R.places.get(n.head) ?? Infinity,
    notes = inOrder(paperMarks().notes),
    labels = [...new Set([...Object.values(shapes), ...noteLabels(), ...cutTitles])].filter((l) => notes.some((n) => n.label === l)),
    lost = notes.filter((n) => place(n) < 0).length,
    open = notes.find((n) => n.id === R.note);
  if (!labels.includes(R.label)) R.label = '';
  R.note = open?.id || '';
  put(panel.querySelector('.noteCount'), notes.length ? `주석 ${notes.length}개` : '주석');
  put(
    panel.querySelector('.noteFilter'),
    labels.length > 1 ? ['', ...labels].map((l) => `<button data-label="${esc(l)}" aria-pressed="${l === R.label}">${l ? noteTag(l) : '<span class="tag">전체</span>'}</button>`).join('') : '',
  );
  putRows(panel.querySelector('.noteList'), [
    ...(lost ? [`<p class="hint">${lost}개는 문서에서 자리를 찾지 못했습니다.</p>`] : []),
    ...(notes.length
      ? notes.filter((n) => !R.label || n.label === R.label || n === open).map((n) => (n === open && R.listed && !besideText(n) ? noteCard(n) : noteRow(n, placeOf(n))))
      : [empty('주석이 없습니다', paperBySha(R.paper.sha) ? '문장을 고르고 ‘상자’나 ‘형광펜’을 누르세요.' : '내 일지에 저장한 문서에 주석을 쓸 수 있습니다.')]),
  ]);
  R.el.querySelector(':scope > .noteCard')?.remove();
  if (open && (!R.listed || besideText(open))) R.el.insertAdjacentHTML('beforeend', noteCard(open));
  const card = R.el.querySelector('.noteCard'),
    fresh = card?.querySelector('md-text');
  if (card) card.read = entry(open.day);
  // A card that stayed can show what was written in it and has been changed elsewhere since.
  if (fresh && fresh === box) box.value = open.comment;
  if (box && fresh && was.dataset.note === open.id && box.value === fresh.value) {
    if (box !== fresh) fresh.replaceWith(box);
    if (writing) box.focus();
  } else if (card?.parentNode === R.el) appear(card, { opacity: 0, transform: 'scale(.97)' }, 200);
  R.el.querySelectorAll('.noteList, .noteCard').forEach(pdfOwn);
  if (card && card.parentNode !== R.el) card.scrollIntoView({ block: 'nearest' });
  placeNote();
}
function placeNote() {
  const card = reader?.el.querySelector(':scope > .noteCard');
  if (card && besideText(theNote(reader.note))) stayBeside(card);
  else if (card) stayBy(card, [...reader.box.querySelectorAll(`:is(.pdfMarks *, .cut)[data-note="${reader.note}"]`)].map((m) => m.getBoundingClientRect()));
}
// A card stays by its passage, and at the edge of the paper when that is out of sight.
function stayBy(card, marks, below) {
  const el = reader.el.getBoundingClientRect(),
    shown = reader.box.getBoundingClientRect(),
    first = marks[0] || { left: shown.right, top: shown.top },
    last = marks.at(-1) || { bottom: shown.top };
  below ??= last.bottom + 8 + card.offsetHeight < shown.bottom - 8;
  const top = below ? last.bottom + 8 : first.top - card.offsetHeight - 8;
  card.style.left = Math.max(8, Math.min(first.left, shown.right - card.offsetWidth - 8) - el.left) + 'px';
  card.style.top = Math.max(shown.top + 8, Math.min(top, shown.bottom - card.offsetHeight - 8)) - el.top + 'px';
}
function newLabel(button, id) {
  menu(button, '새 라벨', '<label>라벨 이름<input class="txt" id="labelName" autofocus maxlength="40"></label>', btn('적용', '', '', 'primary'));
  pdfOwn($('#overlay .modalFoot'));
  $('#overlay .modalFoot .primary').onclick = () => {
    const name = $('#labelName').value.trim();
    if (!name) return toast('라벨 이름을 입력해 주세요.', true);
    closeModal();
    labelNote(id, name);
  };
}
// What stands beside the paper: its notes, the conversations about it, its translation, the outline, or the day.
function showBeside(tab) {
  reader.outlineSide = false;
  prefs.paperTab = tab === 'day' ? '' : tab;
  reader.sheet ||= reader.el.classList.contains('cover');
  pdfPlace();
  savePrefs({ paperTab: prefs.paperTab }).catch((x) => toast(x.message, true));
}
// What the reader does with notes. openPdf calls it once for each paper.
function noteEvents(R, on) {
  const { el } = R;
  on('.pdfSel .box', 'click', () => newNote(true, 'box'));
  on('.pdfSel .strike', 'click', () => newNote(false, 'line'));
  on('.pdfSel .mark', 'click', () => newNote(false));
  on('.pdfSel .hide', 'click', () => newNote(true, 'cut'));
  on('.noteToggle', 'click', () => ((R.sheet = !R.sheet), pdfPlace()));
  on('.noteShut', 'click', () => ((R.sheet = false), pdfPlace()));
  on('.besideTabs', 'click', (e) => {
    const tab = e.target.closest('[data-beside]')?.dataset.beside;
    if (!tab) return;
    if (tab === 'day' && view !== 'home') {
      // From the archive or a project to the open day, with the paper
      const { paper } = R,
        page = R.viewer?.currentPageNumber;
      closePdf();
      goView('home');
      openPdf(paper, { page });
    }
    if (tab !== (reader.tab || 'day')) showBeside(tab);
  });
  el.addEventListener('click', (e) => {
    const at = (s) => e.target.closest(s),
      id = at('[data-note]')?.dataset.note,
      label = at('[data-label]')?.dataset.label;
    const talk = at('.noteSign[data-talk]');
    if (talk) openAsked(talk.dataset.talk.split(' '), talk);
    else if (at('.noteFilter') && label !== undefined) {
      R.label = label;
      if (label && theNote(R.note)?.label !== label) R.note = '';
      drawNotes(true);
    } else if (at('.noteRow')) openNote(id, true);
    else if (at('.noteSign, .besideNote')) editNote(id);
    else if (at('.toBox')) boxNote(id);
    else if (!at('.noteCard')) return;
    else if (label) labelNote(id, label);
    else if (at('.newLabel')) newLabel(at('.newLabel'), id);
    else if (at('.shut')) closeNote();
    else if (at('.drop')) {
      const n = theNote(id);
      if (!n?.comment.trim()) dropNote(id);
      else if (n.cut) confirmBox('원문을 다시 보일까요?', '적어 둔 내 말은 삭제합니다. 이 작업은 되돌릴 수 없습니다.', 'notedrop', '가림 해제', id);
      else confirmBox('주석을 삭제할까요?', '적어 둔 메모도 함께 삭제합니다. 이 작업은 되돌릴 수 없습니다.', 'notedrop', '삭제', id);
    }
  });
  el.addEventListener('input', (e) => {
    const card = e.target.matches('md-text') && e.target.closest('.noteCard');
    if (!card) return;
    const { note, day } = card.dataset,
      words = e.target.value;
    changeNote(
      note,
      day,
      (p) => {
        const n = readNote(day, p);
        p.text = n.head + (words.trim() && '\n\n' + words);
        if (n.cut) p.title = cutTitles[+!!words.trim()];
      },
      card.read,
    );
  });
  // The marks lie under the pointer without taking it, so that text below them can be selected.
  const under = (e, marks) =>
    [...(e.target.closest('.page')?.querySelectorAll(marks) || [])].filter((m) => {
      const b = m.getBoundingClientRect();
      return e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
    });
  // Which passage a comment beside the text or a sign in the margin is about, and which of these is about a passage
  let over = false;
  const about = (x) => (x?.dataset.note ? [x.dataset.note] : x?.dataset.talk?.split(' ') || []),
    near = (m) => {
      const ids = about(m);
      // Nothing to do while the pointer stays on it, unless the marks were drawn anew.
      if (m ? m.classList.contains('near') : !over) return;
      over = !!m;
      R.box.querySelectorAll('.pdfPen path, .besideNote, [data-talk]').forEach((x) => x.classList.toggle('near', ids.some((id) => about(x).includes(id))));
    };
  R.box.addEventListener('mousemove', (e) => e.buttons || near(e.target.closest('.besideNote, .noteSign[data-talk]') || under(e, '.pdfMarks :is(.bare, [data-talk])').at(-1)));
  R.box.addEventListener('mouseleave', () => near());
  // No click may come from an empty place, as pdf.js moves its sign for the end of the text away during it.
  let pressed = null,
    chosen = false;
  R.box.addEventListener('mousedown', (e) => {
    pressed = e.button ? null : e;
    chosen = !getSelection().isCollapsed;
  });
  R.box.addEventListener('mouseup', (e) => {
    if (!pressed || Math.hypot(e.clientX - pressed.clientX, e.clientY - pressed.clientY) > 3 || e.target.closest('a, .noteSign, .besideNote')) return;
    const hit = under(e, ':is(.pdfMarks *, .cut)[data-note]').at(-1),
      asked = hit || chosen ? [] : [...new Set(under(e, '.pdfMarks [data-talk]').map((m) => m.dataset.talk))];
    // What was selected is let go of only after this.
    setTimeout(() => {
      if (reader !== R || !getSelection().isCollapsed) return;
      if (hit) editNote(hit.dataset.note);
      else if (R.note && (!R.listed || besideText(theNote(R.note)))) openNote('');
      else if (asked.length) {
        // Whole paragraphs are asked about, and a second click in one selects a word. One elsewhere is newer, too.
        const opening = setTimeout(() => reader === R && openAsked(asked, R.box.querySelector(`.noteSign[data-talk~="${asked[0]}"]`)), 260);
        addEventListener('mousedown', () => clearTimeout(opening), { once: true, capture: true });
      }
    });
  });
}
function closeNote() {
  const id = reader.note;
  openNote('');
  (reader.listed && reader.el.querySelector(`.noteRow[data-note="${id}"]`) || reader.box).focus({ preventScroll: true });
}
