'use strict';
// Conversations about a paper, beside it. Any number of them stand next to each other: each has its own text being
// typed, its own tool and its own answer on its way. They belong to the window, so an answer goes on while another
// conversation, tab or paper is open. The engine is that of the research assistant (assistant.js, papers.go).
// A question by a passage is a conversation of the same kind in a card on the paper (temp). It is kept for a week,
// or for good once it is moved to the others.
const paperTalks = new Map(); // by paper: what is known about it, its conversations, and the open one
const newTalk = () => ({ id: uid(), tool: prefs.askTool || '', effort: prefs.askEffort || '', messages: [], input: '', about: null, live: null });
const blankTalk = (c) => !c.messages.length && !c.input && !c.broken && (c.temp || !c.about);
const paperStarters = [
  ['요약', '이 논문이 푸는 문제, 방법, 결과를 처음 읽는 사람도 알 수 있게 요약해 줘.', 'file-text'],
  ['핵심 기여와 한계', '이 논문의 핵심 기여와 한계를 나누어 정리해 줘. 저자가 밝힌 한계와 네가 본 한계를 구분해 줘.', 'lightbulb'],
  ['이해에 필요한 배경지식', '이 논문을 이해하려면 먼저 알아야 할 개념을 골라, 논문의 어디에서 쓰이는지와 함께 설명해 줘.', 'graduation-cap'],
];
const toKorean = '한국어로 번역해 줘. 번역만 써 줘.';
const passageStarters = [
  ['번역', toKorean, 'languages'],
  ['쉽게 설명', '무슨 뜻인지 앞뒤 맥락에 맞춰 쉽게 설명해 줘.', 'lightbulb'],
  ['근거 찾기', '이 내용의 근거가 논문 어디에 있는지 찾아 줘.', 'search'],
];
const paperTerms =
  '질문하거나 번역하면 논문의 파일 이름과 글자, 이 논문에 쓴 주석, 이 대화가 고른 도구의 AI 서비스(Anthropic 또는 OpenAI)로 전송됩니다. 도구가 필요하면 이 논문에 대한 내 다른 대화도 읽어 보냅니다. 비공개로 심사하는 원고에는 쓰지 마세요.';

function talksOf(sha) {
  let P = paperTalks.get(sha);
  if (P) return P;
  const first = newTalk();
  paperTalks.set(sha, (P = { open: first, chats: [first], turning: {}, unkept: {}, by: 'talk', term: '' }));
  api('assistant', { paper: sha }).then(
    (info) => {
      const known = info.chats.map((c) => ({ ...newTalk(), effort: '', ...c, messages: c.messages || [] })),
        last = known.find((c) => !c.temp);
      // A card can have been opened meanwhile.
      P.chats = [...P.chats.filter((c) => c.temp || !last), ...known];
      P.open = last || first;
      P.info = info;
      drawTalks();
      pdfMarkAll();
      if (reader?.paper.sha === sha && reader.card) sendNext(reader.card);
    },
    (e) => {
      paperTalks.delete(sha);
      toast(e.message, true);
    },
  );
  return P;
}
const talkName = (c) => (c.broken ? '읽지 못한 대화' : c.messages[0]?.text || '새 대화');
// Over an empty conversation stands how many others there are.
function talksName({ open, chats }) {
  const n = open.messages.length || open.broken ? 0 : chats.filter((c) => c.messages.length).length;
  return n ? `이전 대화 ${n}개` : esc(talkName(open));
}
// Why nothing can be asked about the open paper, as what is shown instead. Nothing if it can.
function askNot() {
  const { paper } = reader,
    note = (title, text, tools = '') => `<div class="aiEmpty">${empty(title, text)}${tools}</div>`;
  if (!isPdf(paper.name)) return note('PDF에만 질문할 수 있습니다', '한글과 Word 문서는 PDF로 저장해 첨부해 주세요.');
  if (!paperBySha(paper.sha)) return note('내 일지에 없는 논문입니다', '내 일지에 저장하면 질문할 수 있습니다.');
  if (app.localOnly)
    return note('외부 연동이 잠겨 있습니다', '질문하거나 번역하면 논문의 글자를 AI 서비스로 보냅니다.', btn('잠금 해제', 'lockBox', 'lock-open', 'soft'));
  const { info } = talksOf(paper.sha);
  if (!info) return note('불러오는 중…', '');
  if (info.scanned) return note('글자가 없는 PDF입니다', '스캔한 그림뿐이라 읽을 수 없습니다. 보낸 내용은 없습니다.');
}
function talkParts(name, c, info) {
  const tools = toolsIn(info);
  if (!info.tools[c.tool]) c.tool = toolOf(info);
  return {
    ...c,
    name,
    tools,
    pages: reader.doc?.numPages || Infinity,
    consent: info.consent,
    terms: paperTerms,
    pick: aiTools(name + 'Tool', tools, c.tool, c.live) + aiEffort(name + 'Effort', tools, c.effort, c.live),
  };
}
function drawTalks() {
  drawAsk();
  drawCard();
  drawTranslation();
}
function drawAsk() {
  if (reader?.tab !== 'ask') return;
  const box = reader.el.querySelector('.paperAsk'),
    not = askNot();
  if (not) return (box.innerHTML = not);
  const P = talksOf(reader.paper.sha),
    c = P.open;
  if (P.list) return drawTalkList(box, P);
  drawTalk(box, {
    ...talkParts('ask', c, P.info),
    head: `<button class="quiet" data-ai="talks" aria-expanded="false" title="대화 모아 보기"><b class="truncate">${talksName(P)}</b>${ic('chevron-down', 13)}</button>${newTalkButton(c)}`,
    title: '이 논문에 대해 물어보세요',
    ask: '이 논문에 대해 질문하기',
    hint: '답변에 붙는 쪽 번호를 누르면 논문이 그 쪽으로 넘어갑니다. 내 주석도 참고합니다.',
    starters: c.messages.length ? [] : paperStarters,
    about: c.about && `<div class="aiAbout"><span class="aiPassage grow">${esc(c.about.passage)}</span><span class="xs muted">${c.about.page}쪽</span>${icon('x', '', '고른 문장 빼기', '', 'small', 13).replace('data-a=""', 'data-ai="unquote"')}</div>`,
  });
}
// The question by a passage, on the paper.
function drawCard() {
  const R = reader,
    c = R?.card;
  let box = R?.el.querySelector(':scope > .askCard');
  if (!c) return box?.remove();
  const fresh = !box;
  if (fresh) {
    R.el.insertAdjacentHTML('beforeend', '<section class="ai askCard" aria-label="임시 질문"></section>');
    box = R.el.lastElementChild;
    new ResizeObserver(placeCard).observe(box); // an answer makes it taller
  }
  const not = askNot(),
    { page } = c.messages[0] || c.about || {},
    head = `<span class="xs muted truncate">임시 질문${page ? ` · ${page}쪽` : ''} · 7일 보관</span><span class="flex">${not || c.live || c.broken ? '' : `<button class="quiet" data-ai="keepTalk" title="${c.messages.length ? '‘질문’의 대화 목록에 남깁니다' : '고른 문장을 ‘질문’의 대화로 옮깁니다'}">${ic('messages-square', 14)}${c.messages.length ? '계속 보관' : '질문으로 옮기기'}</button>`}${icon('x', '', '닫기', '', 'small', 15).replace('data-a=""', 'data-ai="shutCard"')}</span>`;
  if (not) box.innerHTML = `<div class="aiHead">${head}</div>${not}`;
  else
    drawTalk(box, {
      ...talkParts('card', c, talksOf(R.paper.sha).info),
      head,
      ask: c.messages.length ? '이어서 질문하기' : '이 문장에 대해 질문하기',
      starters: c.messages.length ? [] : passageStarters,
      about: !c.messages.length && c.about && `<div class="aiAbout"><span class="aiPassage grow">${esc(c.about.passage)}</span></div>`,
    });
  if (fresh) appear(box, { opacity: 0, transform: 'scale(.97)' }, 200);
  placeCard();
}
// The card keeps the side of the passage on which it was opened, as an answer makes it taller.
function placeCard() {
  const box = reader?.el.querySelector(':scope > .askCard');
  if (!box) return;
  const marks = [...reader.box.querySelectorAll('.pdfMarks [data-card]')].map((m) => m.getBoundingClientRect()),
    shown = reader.box.getBoundingClientRect(),
    most = 440;
  if (marks.length && !box.dataset.side) {
    const above = marks[0].top - shown.top - 16,
      below = shown.bottom - marks.at(-1).bottom - 16;
    box.dataset.side = below >= Math.min(most, above) ? 'below' : 'above';
    box.style.maxHeight = Math.max(280, Math.min(most, Math.max(above, below))) + 'px';
  }
  stayBy(box, marks, box.dataset.side !== 'above');
}
// The words of a paper, page by page, for the tool. They are taken from the file once, in a worker of their own, so
// that the paper can be closed meanwhile.
async function paperText(paper, signal) {
  const task = pdfLoad(await pdfLib(), await pdfSource(paper));
  try {
    const doc = await task.promise,
      pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted();
      const { items } = await (await doc.getPage(n)).getTextContent();
      pages.push(items.map((i) => (i.str || '') + (i.hasEOL ? '\n' : '')).join('').normalize('NFC').replace(/[\ufb00-\ufb06]/g, (c) => c.normalize('NFKC')));
    }
    await api('assistant', { op: 'text', paper: paper.sha, pages });
    return pages.some((t) => t.trim());
  } finally {
    task.destroy();
  }
}
// Where a conversation is on the screen: ask beside the paper, card on it, or nowhere.
const talkPlace = (sha, c) => (reader?.paper.sha !== sha ? '' : reader.card === c ? 'card' : reader.tab === 'ask' && !talksOf(sha).list && talksOf(sha).open === c ? 'ask' : '');
async function sendAsk(text, c) {
  const { paper } = reader,
    P = talksOf(paper.sha),
    { info } = P;
  text = text.trim();
  if (!text || c.live || c.moving || !c.tool || !info?.consent) return;
  const { about } = c,
    typed = text === c.input.trim(),
    live = (c.live = newAnswer()),
    draw = () => {
      const place = talkPlace(paper.sha, c);
      if (place === 'card') {
        drawCard();
        const name = reader.el.querySelector('.paperAsk [data-ai=talks][aria-expanded=false] b');
        if (name) name.innerHTML = talksName(P);
      } else if (place) drawAsk();
      // Only the rows: the box to search them can be in use.
      if (P.list && reader?.paper.sha === paper.sha && $('.talkList')) fillTalkList(P);
    };
  c.messages.push({ role: 'you', text, ...about });
  if (typed) c.input = '';
  c.about = null;
  c.saved = Date.now();
  draw();
  pdfMarkAll();
  let sent = false;
  try {
    info.text ||= await paperText(paper, live.abort.signal);
    info.scanned = !info.text;
    if (!info.scanned) {
      await saveNow(); // the notes on the paper are read as they are stored
      live.abort.signal.throwIfAborted();
      sent = true;
      c.messages.push(
        await askTool({ paper: paper.sha, chat: c.id, temp: !!c.temp, name: paper.name, tool: c.tool, effort: c.effort, text, ...about }, live, () => {
          const name = talkPlace(paper.sha, c);
          if (name) drawAnswer(name, live, reader.doc?.numPages || Infinity);
        }),
      );
    }
  } catch (e) {
    // One reason can be that the words are gone, as they are when the file was deleted and attached again.
    if (e.unsent) sent = info.text = false;
    if (e.name !== 'AbortError') toast(e.message, true);
    else if (sent) c.messages.push({ ...live.message, note: '중지했습니다' });
  } finally {
    c.live = null;
    if (!sent) {
      c.messages.pop();
      if (typed) c.input = [text, c.input].filter(Boolean).join('\n');
      c.about ||= about;
      pdfMarkAll();
    }
    // Another conversation keeps what is selected in it.
    if (info.scanned && reader?.paper.sha === paper.sha) drawTalks();
    else draw();
  }
}
// What a button asked for before the terms were agreed to or the conversations were there.
function sendNext(c) {
  const text = c.next;
  if (!text || !talksOf(reader.paper.sha).info?.consent) return;
  c.next = '';
  sendAsk(text, c);
}
// The buttons beside a selected passage: a card for it, or the one that it already has. text is asked at once.
function askAbout(text) {
  const found = onePage();
  if (!found) return;
  const P = talksOf(reader.paper.sha),
    about = { passage: found.text, page: found.page, nth: nthOf(found) };
  let c = P.chats.find((x) => x.temp && [x.messages[0] || x.about].some((m) => m?.passage === about.passage && m.page === about.page && (m.nth || 1) === about.nth));
  if (!c) P.chats.unshift((c = { ...newTalk(), temp: true, about }));
  // An answer that was stopped or failed has a note, and is asked for again. When the tool of the card is gone, the
  // card shows another one first, which would get all that was said.
  const gone = c.messages.length && P.info && !P.info.tools[c.tool];
  if (text && !gone && !c.live && !c.messages.some((m, i) => m.text === text && c.messages[i + 1] && !c.messages[i + 1].note)) c.next = text;
  pdfUnselect();
  openCard(c);
}
function openCard(c) {
  const R = reader,
    P = talksOf(R.paper.sha);
  if (R.note && !R.listed) openNote('');
  R.el.querySelector(':scope > .askCard')?.remove();
  R.card = c;
  P.chats = P.chats.filter((x) => x === c || !x.temp || !blankTalk(x));
  // In a narrow window the list would leave no room for it.
  if (R.sheet && R.el.classList.contains('cover')) (R.sheet = false), pdfPlace();
  pdfMarkAll();
  drawCard();
  $('#cardText')?.focus();
  sendNext(c);
}
function closeCard() {
  const P = talksOf(reader.paper.sha);
  reader.card = null;
  P.chats = P.chats.filter((x) => !x.temp || !blankTalk(x));
  pdfMarkAll();
  drawCard();
  reader.box.focus({ preventScroll: true });
}
// The question of the card goes to the conversations: as one of its own, or before it was asked into the open one,
// unless something is begun there.
async function keepTalk(c) {
  const { sha } = reader.paper,
    P = talksOf(sha);
  if (c.live || c.moving) return;
  if (c.messages.length) {
    c.moving = true;
    try {
      await api('assistant', { op: 'keep', paper: sha, id: c.id });
    } finally {
      c.moving = false;
    }
    c.temp = false;
    P.open = c;
  } else {
    if (P.open.input || P.open.about || P.open.broken) P.chats.unshift((P.open = newTalk()));
    P.open.about = c.about;
    P.open.input = c.input;
    c.input = '';
  }
  if (reader?.paper.sha !== sha) return;
  closeCard();
  openTalk(P, P.open);
}
function openTalk(P, c) {
  P.open = c;
  P.list = false;
  if (reader.tab === 'ask') drawAsk();
  else showBeside('ask');
  $('#askText')?.focus();
}
function addTalk(P) {
  let c = P.chats.find((x) => !x.temp && blankTalk(x));
  if (!c) P.chats.unshift((c = newTalk()));
  openTalk(P, c);
}
// Opens a conversation, at its end or at one of its questions, with the paper at the passage that this is about. Who
// comes from a sign in the margin (still) has that in sight.
function showTalk(P, c, at, still) {
  const asked = c.messages[c.temp ? 0 : at || 0] || c.about || {}; // a card has one passage
  if (asked.page && !(still && +reader.el.querySelector('.pdfPage').value === asked.page)) {
    reader.quoted = '';
    reader.target = asked;
    pdfGo(asked.page);
  }
  if (c.temp) openCard(c);
  else openTalk(P, c);
  const log = $(c.temp ? '#cardLog' : '#askLog'),
    row = log?.children[at];
  if (row) log.scrollTop += row.getBoundingClientRect().top - log.getBoundingClientRect().top - 8;
}
// The passages of a page that were asked about: each has a sign in the margin, and the one of the card is marked.
function askedOn(n) {
  const P = paperTalks.get(reader.paper.sha);
  return (P?.chats || []).flatMap((c) =>
    (c.messages.length ? c.messages : c === reader.card && c.about ? [c.about] : []).flatMap((m, at) => (m.passage && m.page === n ? [{ text: m.passage, nth: m.nth, talk: c, at, asked: m, question: m.text }] : [])),
  );
}
// The same words can be asked about many passages, so the lists name them.
const passageOf = (m) => (m.passage ? `“${esc(m.passage)}”` : '');
// All that was asked about the paper, by conversation or by page.
function drawTalkList(box, P) {
  box.talk = '';
  const by = (v, t) => `<button data-ai="by" data-v="${v}"><span>${t}</span></button>`;
  // The box to search stays where it is, as the one for questions does.
  if (!box.querySelector('.talkList'))
    box.innerHTML = `<div class="aiHead"><button class="quiet" data-ai="talks" aria-expanded="true" title="대화로 돌아가기"><b>대화 모아 보기</b>${ic('chevron-up', 13)}</button><button class="quiet" data-ai="new">${ic('square-pen', 15)}새 대화</button></div>
   <div class="flex talkBar"><label class="searchBox flex grow">${ic('search', 15)}<input id="talkTerm" aria-label="대화에서 찾기" placeholder="질문, 답변, 문장에서 찾기" value="${esc(P.term)}"></label><div class="segment">${by('talk', '대화별')}${by('page', '쪽별')}</div></div>
   <div class="talkList"></div>`;
  box.querySelectorAll('[data-ai=by]').forEach((b) => b.classList.toggle('current', b.dataset.v === P.by));
  fillTalkList(P);
}
function fillTalkList(P) {
  const term = P.term.trim().toLowerCase(),
    asked = P.chats.flatMap((c) =>
      blankTalk(c)
        ? []
        : (c.messages.length ? c.messages : [{ role: 'you', text: talkName(c) }]).flatMap((m, at) =>
            m.role === 'you' && [m.text, m.passage, c.messages[at + 1]?.text].join('\n').toLowerCase().includes(term) ? [{ c, at, m }] : [],
          ),
    ),
    row = ({ c, at, m }, more = '') =>
      `<button class="menuitem asked" data-ai="goto" data-v="${c.id}/${at}" title="${esc(m.passage || m.text)}"><span class="truncate grow">${esc(m.text)}</span>${more && `<small class="muted truncate">${more}</small>`}${m.page && P.by === 'talk' ? `<small class="muted">${m.page}쪽</small>` : ''}</button>`,
    talk = (c) =>
      `<div class="flex talk"><button class="menuitem grow" data-ai="goto" data-v="${c.id}${term && '/0'}" ${c === P.open ? 'aria-current="true"' : ''}>${ic('check', 14)}<span class="grow"><span class="truncate">${esc(talkName(c))}</span><small class="muted truncate">${[c.saved && short(iso(new Date(c.saved))), c.messages[0]?.page ? `${c.messages[0].page}쪽 ${passageOf(c.messages[0])}` : toolLabel[c.tool]].filter(Boolean).join(' · ')}</small></span></button>${
        c.live ? `<span class="waiting" title="답변을 받는 중">${ic('loader-circle', 15)}</span>` : c.messages.length || c.broken ? icon('trash-2', 'talkdrop', '대화 삭제', c.id, 'small', 15) : ''
      }</div>`,
    group = (title, body) => body && `<section><h3 class="xs muted">${title}</h3>${body}</section>`,
    talks = (temp) => {
      const there = asked.filter(({ c }) => !!c.temp === temp);
      return [...new Set(there.map(({ c }) => c))].map((c) => talk(c) + there.filter((x) => x.c === c && x.at).map((x) => row(x)).join('')).join('');
    },
    pages = [...new Set(asked.map(({ m }) => m.page || 0))].sort((a, b) => a - b);
  $('.talkList').innerHTML =
    (P.by === 'page'
      ? pages.map((n) => group(n ? n + '쪽' : '논문 전체', asked.filter(({ m }) => (m.page || 0) === n).map((x) => row(x, (x.c.temp ? '임시 ' : '') + (passageOf(x.m) || (x.at ? esc(talkName(x.c)) : '')))).join(''))).join('')
      : talks(false) + group('임시 질문 · 7일 뒤에 지웁니다', talks(true))) || empty(term ? '찾는 내용이 없습니다' : '대화가 없습니다');
}
async function dropTalk(id) {
  const { sha } = reader.paper,
    P = talksOf(sha);
  await api('assistant', { op: 'delete', paper: sha, id });
  P.chats = P.chats.filter((c) => c.id !== id);
  if (P.open.id === id && !(P.open = P.chats.find((c) => !c.temp))) P.chats.push((P.open = newTalk()));
  if (reader.card?.id === id) reader.card = null;
  drawTalks();
  pdfMarkAll();
}
// An answer becomes a note without a passage. Every conversation about the paper is told the notes on it.
function rememberAnswer(text) {
  const paper = paperBySha(reader.paper.sha);
  text = text.trim();
  if (!paper) return toast('내 일지에 없는 논문입니다.', true);
  if (paperMarks().notes.some((n) => !n.text && n.comment === text)) return toast('이미 주석에 저장한 답변입니다.');
  addNote(paper, savedAnswer, `> [${linkName(paper)}](#pdf-${paper.sha}-1)\n\n${text}`);
  notesChanged();
  toast('‘답변’ 주석으로 저장했습니다. 다음 질문부터 참고합니다.');
}
// The page on the screen in Korean, beside it. A page is translated once, and only when it is asked for.
const translator = { tool: '', effort: 'low' };
// What was translated of a page. What came only in part or could not be stored is shown until the app is closed.
const turnedPage = (P, n) => (P.info.translated[n] ? { text: P.info.translated[n] } : P.unkept[n]);
function drawTranslation() {
  const R = reader;
  if (R?.tab !== 'translation') return;
  const box = R.el.querySelector('.paperTranslation'),
    not = askNot(),
    n = R.viewer?.currentPageNumber || 1;
  if (not) return (box.innerHTML = not);
  const P = talksOf(R.paper.sha),
    { info } = P,
    live = P.turning[n],
    done = turnedPage(P, n),
    tools = toolsIn(info),
    at = box.page === n ? box.querySelector('.aiLog')?.scrollTop : 0,
    act = (name, n, t) => `<button class="quiet" data-ai="${name}">${ic(n, 14)}${t}</button>`;
  if (!info.tools[translator.tool]) translator.tool = toolOf(info);
  box.page = n;
  box.innerHTML = `<div class="aiHead"><b>${n}쪽 번역</b><span class="flex">${live ? act('translateStop', 'square', '중지') : done ? aiTools('translationTool', tools, translator.tool) + act('translationCopy', 'copy', '복사') + act('translate', 'refresh-cw', '다시 번역') : ''}</span></div>${
    live
      ? `<div class="aiLog" id="translationLog"><div id="translationAnswer">${aiLive(live)}</div></div>`
      : done
        ? `<div class="aiLog">${aiMessage(done)}${n < R.doc?.numPages ? turnTo(n + 1, '다음 쪽') : ''}</div>`
        : !tools.length || !info.consent
          ? `<div class="aiLog"></div>${aiBefore(tools, paperTerms)}`
          : `<div class="aiEmpty"><p class="hint">한 번 번역한 쪽은 이 컴퓨터에 저장해 다시 보여 줍니다.</p><div class="flex">${aiTools('translationTool', tools, translator.tool)}${aiEffort('translationEffort', tools, translator.effort)}</div><button class="btn primary" data-ai="translate">${n}쪽 번역하기</button></div>`
  }`;
  const log = box.querySelector('.aiLog');
  if (log) log.scrollTop = at;
}
async function translatePage(n) {
  const { paper } = reader,
    P = talksOf(paper.sha),
    { info } = P,
    chosen = { ...translator }, // another one can be chosen for another page meanwhile
    live = (P.turning[n] = newAnswer()),
    shown = () => reader?.paper.sha === paper.sha && reader.tab === 'translation' && reader.viewer?.currentPageNumber === n;
  const keep = (m) => {
    if (m.text.length > (P.unkept[n]?.text.length || 0)) P.unkept[n] = m;
  };
  drawTranslation();
  try {
    info.text ||= await paperText(paper, live.abort.signal);
    info.scanned = !info.text;
    if (info.scanned) return;
    const { text, note } = await askTool({ paper: paper.sha, translate: true, page: n, ...chosen }, live, () => shown() && drawAnswer('translation', live));
    if (!note) info.translated[n] = text;
    else if (text && !info.translated[n]) keep({ text, note });
    else toast(note, true);
  } catch (e) {
    if (e.unsent) info.text = false;
    if (e.name !== 'AbortError') toast(e.message, true);
    else keep({ ...live.message, note: '중지했습니다' });
  } finally {
    delete P.turning[n];
    if (shown() || info.scanned) drawTranslation();
  }
}
async function askAction(b, v) {
  const { sha } = reader.paper,
    P = talksOf(sha),
    card = !!b.closest('.askCard'),
    c = card ? reader.card : P.open,
    page = reader.viewer?.currentPageNumber;
  switch (b.dataset.ai) {
    case 'send':
      return sendAsk(c.input, c);
    case 'starter':
      return sendAsk((card ? passageStarters : paperStarters)[v][1], c);
    case 'stop':
      return c.live?.abort.abort();
    case 'talks':
      P.list = !P.list;
      return drawAsk();
    case 'by':
      P.by = v;
      return drawAsk();
    case 'goto': {
      const [id, at] = v.split('/');
      return showTalk(
        P,
        P.chats.find((c) => c.id === id),
        at && +at,
      );
    }
    case 'new':
      return addTalk(P);
    case 'shutCard':
      return closeCard();
    case 'keepTalk':
      return keepTalk(c).catch((e) => toast(e.message, true));
    case 'unquote':
      c.about = null;
      return openTalk(P, c);
    case 'copy':
      return copyText(aiChosen(b, c.messages[v].text));
    case 'keep':
      return preview({ source: '논문 질문', text: aiChosen(b, c.messages[v].text) });
    case 'remember':
      return rememberAnswer(aiChosen(b, c.messages[v].text));
    case 'translate':
      return translatePage(page);
    case 'translateStop':
      return P.turning[page]?.abort.abort();
    case 'translationCopy':
      return copyText(turnedPage(P, page).text);
    case 'consent':
      try {
        await api('assistant', { op: 'consent', paper: sha });
        for (const x of paperTalks.values()) if (x.info) x.info.consent = true;
        drawTalks();
        $(card ? '#cardText' : '#askText')?.focus();
        if (reader.card) sendNext(reader.card);
      } catch (x) {
        toast(x.message, true);
      }
  }
}
document.addEventListener('input', (e) => {
  const { id, value } = e.target;
  if (id === 'askText') talksOf(reader.paper.sha).open.input = value;
  if (id === 'cardText') reader.card.input = value;
  if (id === 'talkTerm') {
    const P = talksOf(reader.paper.sha);
    P.term = value;
    fillTalkList(P);
  }
});
document.addEventListener('change', (e) => {
  const [, place, what] = /^(ask|card|translation)(Tool|Effort)$/.exec(e.target.id) || [];
  if (!place) return;
  const c = place === 'translation' ? translator : place === 'card' ? reader.card : talksOf(reader.paper.sha).open;
  c[what.toLowerCase()] = e.target.value;
  // The next conversation begins with what was chosen last, and so does translation, which has its own effort.
  if (place !== 'translation' || what === 'Tool') savePrefs({ ['ask' + what]: (prefs['ask' + what] = e.target.value) }).catch((x) => toast(x.message, true));
});
