'use strict';
// Conversations about a paper, beside it. Any number of them stand next to each other: each has its own text being
// typed, its own tool and its own answer on its way. They belong to the window, so an answer goes on while another
// conversation, tab or paper is open. The engine is that of the research assistant (assistant.js, papers.go).
// A question by a passage is a conversation of the same kind in a card on the paper (temp). It is kept for a week,
// or for good once it is moved to the others. Its answer can be left beside the text.
const paperTalks = new Map(); // by paper: what is known about it, its conversations, and the open one
const newTalk = () => ({ id: uid(), tool: '', messages: [], input: '', about: null, live: null });
const blankTalk = (c) => !c.messages.length && !c.input && !c.broken && (c.temp || !c.about);
const paperStarters = [
  ['전체 요약', '이 논문 전체의 문제, 방법, 결과와 한계를 모든 쪽을 확인해서 요약해 줘.', 'file-text'],
  ['핵심 기여와 한계', '이 논문의 핵심 기여와 한계를 나누어 정리해 줘. 저자가 밝힌 한계와 네가 본 한계를 구분해 줘.', 'lightbulb'],
  ['이해에 필요한 배경지식', '이 논문을 이해하려면 먼저 알아야 할 개념을 골라, 논문의 어디에서 쓰이는지와 함께 설명해 줘.', 'graduation-cap'],
];
const toKorean = '한국어로 번역해 줘. 번역만 써 줘.';
const passageStarters = [
  ['쉽게 설명', '무슨 뜻인지 앞뒤 맥락에 맞춰 쉽게 설명해 줘.', 'lightbulb'],
  ['근거 찾기', '이 내용의 근거가 논문 어디에 있는지 찾아 줘.', 'search'],
  ['번역', toKorean, 'languages'],
];
// The passage over a conversation: the one about to be asked about, one picked in the log, or that of its last question.
// It stays until it is taken off.
const lastAsked = (c) => c.messages.findLast((m) => m.role === 'you');
const pinnedIn = (c) => (!c || c.unpinned ? null : c.about || c.pin || (lastAsked(c)?.passage ? lastAsked(c) : null));
const pinShown = () => (reader?.tab === 'ask' ? pinnedIn(paperTalks.get(reader.paper.sha)?.open) : null);
// Whether a question is about the same passage as the one before it, and so needs no line of its own.
function samePassage(messages, i) {
  const m = messages[i],
    before = messages.slice(0, i).findLast((x) => x.role === 'you');
  return !!before && before.passage === m.passage && before.page === m.page && (before.nth || 1) === (m.nth || 1);
}
const paperTerms =
  '질문하거나 번역하면 논문의 파일 이름과 글자, 이 논문에 쓴 주석, 이 대화가 고른 도구의 AI 서비스(보통 Anthropic, OpenAI, Google)로 전송됩니다. 도구가 필요하면 이 논문에 대한 내 다른 대화도 읽어 보냅니다. 비공개로 심사하는 원고에는 쓰지 마세요.';

function talksOf(sha) {
  let P = paperTalks.get(sha);
  if (P) return P;
  const first = newTalk();
  paperTalks.set(sha, (P = { open: first, chats: [first], turning: {}, unkept: {}, by: 'talk', term: '', heard: app.sync.talked?.[sha] }));
  api('assistant', { paper: sha }).then(
    (info) => {
      const known = info.chats.map((c) => ({ ...newTalk(), ...c, messages: c.messages || [] })),
        last = known.find((c) => !c.temp);
      // A card can have been opened meanwhile.
      P.chats = [...P.chats.filter((c) => c.temp || !last), ...known];
      P.open = last || first;
      P.info = info;
      drawTalks();
      pdfMarkAll();
      if (reader?.paper.sha === sha && reader.card) sendNext(reader.card);
      hearTalks(sha);
    },
    (e) => {
      paperTalks.delete(sha);
      toast(e.message, true);
    },
  );
  return P;
}
// Reads the conversations about a paper again when another computer had more to say about it (papersync.go). What is on
// its way here is waited for, and calls this when it is done. What is being typed stays.
async function hearTalks(sha) {
  const P = paperTalks.get(sha),
    now = app.sync.talked?.[sha],
    here = () => JSON.stringify([P.chats.map((c) => [c.id, c.temp, c.messages.length]), P.info.translated, P.info.passages]),
    busy = () => !P.info || P.chats.some((c) => c.live || c.moving) || Object.keys(P.turning).length;
  if (!P || P.heard === now || busy()) return;
  const was = here(),
    info = await api('assistant', { paper: sha }).catch(() => null); // a lost app is told elsewhere
  if (!info || busy() || now !== app.sync.talked?.[sha]) return;
  if (here() !== was) return hearTalks(sha); // meanwhile one was deleted, or an answer came
  P.heard = now;
  P.info = { ...info, text: info.text || P.info.text, scanned: P.info.scanned };
  // What is being typed stays about its passage, whatever was asked last elsewhere.
  for (const c of P.chats) {
    const p = pinnedIn(c);
    if (c.input && !c.about) Object.assign(c, { pin: p, unpinned: !p });
  }
  const had = new Map(P.chats.map((c) => [c.id, c])),
    // The tool can have been chosen for the next question.
    known = info.chats.map((c) => Object.assign(had.get(c.id) || newTalk(), { temp: false, broken: '' }, c, { messages: c.messages || [], tool: had.get(c.id)?.tool || c.tool })),
    ids = new Set(known.map((c) => c.id)),
    // One that was deleted there leaves what was being typed in it.
    left = new Map(
      P.chats.flatMap((c) => {
        const p = c.input && pinnedIn(c);
        return ids.has(c.id) ? [] : !c.messages.length ? [[c, c]] : c.input ? [[c, { ...newTalk(), temp: c.temp, input: c.input, about: p && { passage: p.passage, page: p.page, nth: p.nth } }]] : [];
      }),
    );
  // The first conversation opens as it does with the paper.
  if (blankTalk(P.open) && !P.chats.some((c) => !c.temp && c.messages.length)) P.open = known.find((c) => !c.temp) || P.open;
  P.chats = [...left.values(), ...known];
  if (!P.chats.includes(P.open)) P.open = left.get(P.open) || P.chats.find((c) => !c.temp) || newTalk();
  if (!P.chats.includes(P.open)) P.chats.push(P.open);
  if (reader?.paper.sha !== sha) return;
  const { card } = reader;
  if (card && !P.chats.includes(card)) reader.card = left.get(card) || null;
  if (card && !card.temp) (reader.card = null), openTalk(P, card); // it was moved to the conversations
  drawTalks();
  pdfMarkAll();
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
    consent: !app.localOnly && info.consent,
    terms: paperTerms,
    pick: aiPill(name, 'ask', c.tool, c.live),
  };
}
function drawTalks() {
  drawAsk();
  drawCard();
  drawTranslation();
}
function drawAsk() {
  if (reader?.tab === 'ask') drawAskTab();
  markPin();
}
function drawAskTab() {
  const box = reader.el.querySelector('.paperAsk'),
    not = askNot();
  if (not) return (box.innerHTML = not);
  const P = talksOf(reader.paper.sha),
    c = P.open;
  if (P.list) return drawTalkList(box, P);
  const pin = pinnedIn(c);
  drawTalk(box, {
    ...talkParts('ask', c, P.info),
    head: `<button class="quiet" data-ai="talks" aria-expanded="false" title="대화 모아 보기"><b class="truncate">${talksName(P)}</b>${ic('chevron-down', 13)}</button>${newTalkButton(c)}`,
    title: pin ? '이 구절에 대해 물어보세요' : '이 논문에 대해 물어보세요',
    ask: pin ? (c.messages.length ? '이 구절에 대해 이어서 질문하기' : '이 구절에 대해 질문하기') : '이 논문에 대해 질문하기',
    hint: pin ? '' : '전체 요약은 모든 쪽의 본문을 선택한 AI에 보냅니다. 긴 문서는 나누어 처리해 시간이 더 걸릴 수 있습니다. 근거의 쪽 번호를 누르면 원문으로 이동합니다.',
    starters: c.messages.length ? [] : pin ? passageStarters.slice(0, 2) : paperStarters, // its translation is a switch over it
    about: '',
  });
  drawPin();
}
// The pinned passage stays marked in the paper.
function markPin() {
  if (!reader) return;
  const p = pinShown(),
    key = p ? `${p.page} ${p.nth} ${p.passage}` : '';
  if ((reader.marked || '') !== key) (reader.marked = key), pdfMarkAll();
}
// The Korean of a passage: what was translated for it, or what was answered when a card asked for it. Either can still
// be on its way.
const passageKey = (p) => `${p.page} ${p.passage}`; // as in papers.go. No page alone has such a key.
const asksKorean = (m, p) => m?.text === toKorean && m.passage && passageKey(m) === passageKey(p);
const pinKorean = (P, p) => P.info.passages[passageKey(p)] || P.chats.flatMap((c) => c.messages.filter((a, i) => a.role === 'ai' && !a.note && asksKorean(c.messages[i - 1], p)))[0]?.text;
const pinLive = (P, p) => P.turning[passageKey(p)] || P.chats.find((c) => c.live && asksKorean(lastAsked(c), p))?.live;
const pinButton = (act, name, title) => icon(name, '', title, '', 'small', 14).replace('data-a=""', `data-ai="${act}"`);
// The passage over the conversation, as it is, in Korean or both. Only its head and words are drawn anew, so that the
// edge being dragged and the place to which the words were scrolled stay.
function drawPin() {
  const log = reader?.tab === 'ask' && reader.el.querySelector('.paperAsk #askLog');
  if (!log) return;
  const box = log.parentNode,
    P = talksOf(reader.paper.sha),
    c = P.open,
    p = pinnedIn(c),
    top = log.offsetTop,
    low = atEnd(log);
  let pin = box.querySelector(':scope > .aiPin');
  if (!p) pin?.remove();
  else {
    if (!pin) {
      pin = document.createElement('section');
      pin.className = 'aiPin';
      pin.setAttribute('aria-label', '고정한 구절');
      pin.innerHTML =
        '<div class="pinHead"></div><div class="pinText" tabindex="0"></div><div class="grip pinGrip" role="separator" aria-orientation="horizontal" tabindex="0" aria-label="고정한 구절의 높이"></div>';
      log.before(pin);
    }
    const folded = !!prefs.pinFolded,
      key = passageKey(p),
      live = pinLive(P, p),
      saved = pinKorean(P, p),
      // A passage without its Korean is there as it is, however the last one was read.
      mode = saved || live ? prefs.pinShow || '' : '',
      ko = mode && (saved || P.turning[key]?.message.text),
      original = `<p class="pinOrig">${esc(p.passage)}</p>`,
      korean = ko ? `<div class="md pinKorean">${readable(md(ko))}</div>` : '',
      state =
        saved || (live && !mode)
          ? ''
          : live
            ? `<span class="waiting pinState" role="status">번역 중…</span><button class="quiet" data-ai="pinStop">중지</button>`
            : P.unkept[key]
              ? `<button class="quiet" data-ai="pinRetry" title="다시 번역">${ic('refresh-cw', 13)}다시</button>`
              : '',
      tab = (v, t) => `<button data-ai="pinShow" data-v="${v}" class="${v === mode ? 'current' : ''}" aria-pressed="${v === mode}"><span>${t}</span></button>`,
      head = `<div class="segment">${tab('', '원문')}${tab('ko', '번역')}${tab('both', '같이')}</div><button class="link" data-ai="pinPage" title="논문에서 보기">${p.page}쪽</button>${c.messages.length ? '<button class="link" data-ai="pinNew" title="이 구절로 대화를 새로 시작합니다">' + ic('square-pen', 13) + '새 대화로</button>' : '<span class="pinState">· 이 구절에 질문</span>'}<span class="grow"></span>${state}${pinButton('pinFold', folded ? 'chevron-down' : 'chevron-up', folded ? '펼치기' : '접기')}${pinButton('unpin', 'x', '논문 전체에 질문하기')}`,
      text = mode === 'both' ? original + korean : korean || original,
      shows = `${p.page} ${mode} ${folded} ${p.passage}`,
      [headBox, textBox] = pin.children;
    if (headBox.html !== head) headBox.innerHTML = headBox.html = head;
    if (textBox.html !== text) textBox.innerHTML = textBox.html = text;
    if (pin.shows !== shows) (pin.shows = shows), (textBox.scrollTop = 0);
    pin.classList.toggle('folded', folded);
    textBox.classList.toggle('both', mode === 'both' && !!korean);
  }
  // The log keeps what is read in it where it was, and its end when it was there.
  if (low && c.messages.length) log.scrollTop = 1e9;
  else if (c.messages.length) log.scrollTop += log.offsetTop - top;
  markPin();
}
// Shows the pinned passage as it is (''), in Korean or both. It is translated once, and only when it is asked for here.
function showPin(P, p, pinShow) {
  const change = { pinShow, pinFolded: false };
  Object.assign(prefs, change);
  if (pinShow && !app.localOnly && P.info.consent && toolsIn(P.info).length && !pinKorean(P, p) && !pinLive(P, p)) translatePage(p.page, p.passage);
  drawAsk();
  return savePrefs(change).catch((e) => toast(e.message, true));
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
    box.onpointermove = pointCard;
    box.onpointerdown = pullCard;
    box.ondblclick = putBack;
    new ResizeObserver(placeCard).observe(box); // an answer makes it taller
  }
  const not = askNot(),
    { page } = c.messages[0] || c.about || {},
    tool = (name, label, act) => icon(name, '', label, '', 'small', 15).replace('data-a=""', `data-ai="${act}"`),
    head = `<span class="xs muted truncate" title="끌어서 옮기기 · 두 번 눌러 문장 옆으로">임시 질문${page ? ` · ${page}쪽` : ''} · 7일 보관</span><span class="flex">${not || c.broken ? '' : `<button class="quiet" data-ai="keepTalk" title="‘질문’에서 이어서 대화합니다. 계속 보관합니다." ${c.moving ? 'disabled' : ''}>${ic('messages-square', 14)}채팅으로 열기</button>`}${c.messages.length && !c.live ? tool('trash-2', '바로 삭제', 'dropCard') : ''}${tool('x', '닫기', 'shutCard')}</span>`;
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
// The card keeps the side of the passage on which it was opened, as an answer makes it taller. One that was moved or
// resized by hand stays where it was put, inside the paper. A remembered height is the largest one, not that of every card.
function placeCard() {
  const box = reader?.el.querySelector(':scope > .askCard');
  if (!box) return;
  const marks = [...reader.box.querySelectorAll('.pdfMarks [data-card]')].map((m) => m.getBoundingClientRect()),
    shown = reader.box.getBoundingClientRect(),
    at = box.at;
  if (marks.length && !box.dataset.side) {
    const above = marks[0].top - shown.top - 16,
      below = shown.bottom - marks.at(-1).bottom - 16,
      most = prefs.sizes?.cardTall || 440;
    box.dataset.side = below >= Math.min(most, above) ? 'below' : 'above';
    box.most ||= Math.min(most, Math.max(280, above, below));
  }
  if (box.most || at) box.style.maxHeight = Math.min(box.most || shown.height, shown.height - 16) + 'px';
  box.style.maxWidth = shown.width - 16 + 'px';
  if (!at) return stayBy(box, marks, box.dataset.side !== 'above');
  const el = reader.el.getBoundingClientRect();
  box.style.left = between(at.x + el.left, shown.left + 8, shown.right - box.offsetWidth - 8) - el.left + 'px';
  box.style.top = between(at.y + el.top, shown.top + 8, shown.bottom - box.offsetHeight - 8) - el.top + 'px';
}
// A double click on the head puts the card beside its passage again, at its own size.
function putBack(e) {
  const hit = document.elementFromPoint(e.clientX, e.clientY),
    box = e.currentTarget;
  if (!hit?.closest('.aiHead') || hit.closest('button')) return;
  for (const key of ['card', 'cardTall']) if (prefs.sizes?.[key]) setSize(key, 0), saveSize(key);
  box.at = box.most = null;
  box.classList.remove('sized');
  delete box.dataset.side;
  box.style.cssText = '';
  placeCard();
}
// The card is moved by its head and resized at its edges and corners. Its content is drawn anew with every bit of an
// answer, so nothing is hung into it: where the pointer is tells what a drag does.
function cardEdge(box, { clientX: x, clientY: y }) {
  const r = box.getBoundingClientRect(),
    sides = (ns, we) => (y - r.top < ns ? 'n' : r.bottom - y < ns ? 's' : '') + (x - r.left < we ? 'w' : r.right - x < we ? 'e' : ''),
    edge = sides(7, 7);
  // The corners are round, so theirs reach further along the edges.
  return !edge ? '' : edge.length > 1 ? edge : sides(16, 16);
}
function pointCard(e) {
  if (!e.buttons) e.currentTarget.dataset.edge = cardEdge(e.currentTarget, e);
}
function pullCard(e) {
  const box = e.currentTarget,
    edge = cardEdge(box, e),
    grab = !edge && e.target.closest('.aiHead') && !e.target.closest('button');
  if (e.button || !(edge || grab)) return;
  e.preventDefault();
  box.setPointerCapture(e.pointerId);
  const from = box.getBoundingClientRect(),
    shown = reader.box.getBoundingClientRect(),
    { clientX, clientY } = e;
  let moved, wide, tall;
  box.dataset.edge = edge || 'move';
  document.body.classList.add('pulling');
  box.onpointermove = (e) => {
    const dx = e.clientX - clientX,
      dy = e.clientY - clientY;
    if (!(moved ||= Math.abs(dx) > 2 || Math.abs(dy) > 2)) return;
    let { left, top, right, bottom } = from;
    if (grab) (left += dx), (top += dy);
    if (edge.includes('w')) left = between(left + dx, shown.left + 8, right - 280);
    if (edge.includes('e')) right = between(right + dx, left + 280, shown.right - 8);
    if (edge.includes('n')) top = between(top + dy, shown.top + 8, bottom - 180);
    if (edge.includes('s')) bottom = between(bottom + dy, top + 180, shown.bottom - 8);
    if (/[ew]/.test(edge)) box.style.width = (wide = Math.round(right - left)) + 'px';
    if (/[ns]/.test(edge)) {
      tall = box.most = Math.round(bottom - top);
      box.style.height = box.style.maxHeight = tall + 'px';
      box.classList.add('sized');
    }
    const el = reader.el.getBoundingClientRect();
    box.at = { x: left - el.left, y: top - el.top };
    placeCard();
  };
  box.onlostpointercapture = () => {
    box.onpointermove = pointCard;
    box.onlostpointercapture = null;
    box.dataset.edge = '';
    document.body.classList.remove('pulling');
    if (wide) setSize('card', wide), saveSize('card');
    if (tall) setSize('cardTall', tall), saveSize('cardTall');
  };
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
async function sendAsk(text, c, summary = false) {
  const { paper } = reader,
    P = talksOf(paper.sha),
    { info } = P;
  text = text.trim();
  if (app.localOnly || !text || c.live || c.moving || !c.tool || !info?.consent) return;
  // What is asked on is about the same passage, in a card as in the tab, until that is taken off.
  const { about: asked, pin } = c,
    p = pinnedIn(c),
    about = p && { passage: p.passage, page: p.page, nth: p.nth },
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
  c.about = c.pin = null;
  c.saved = Date.now();
  draw();
  pdfMarkAll();
  c.sent = false;
  try {
    info.text ||= await paperText(paper, live.abort.signal);
    info.scanned = !info.text;
    if (!info.scanned) {
      await saveNow(); // the notes on the paper are read as they are stored
      live.abort.signal.throwIfAborted();
      c.sent = true;
      c.messages.push(
        await askTool({ paper: paper.sha, chat: c.id, temp: !!c.temp, name: paper.name, ...askedAs('ask', c.tool), text, summary, ...about }, live, () => {
          const name = talkPlace(paper.sha, c);
          if (name) drawAnswer(name, live, reader.doc?.numPages || Infinity);
        }),
      );
    }
  } catch (e) {
    // One reason can be that the words are gone, as they are when the file was deleted and attached again.
    if (e.unsent) c.sent = info.text = false;
    if (e.name !== 'AbortError') toast(e.message, true);
    else if (c.sent) c.messages.push({ ...live.message, note: '중지했습니다' });
  } finally {
    c.live = null;
    if (!c.sent) {
      c.messages.pop();
      if (typed) c.input = [text, c.input].filter(Boolean).join('\n');
      c.about ||= asked;
      c.pin ||= pin;
      pdfMarkAll();
    }
    // Another conversation keeps what is selected in it.
    if (info.scanned && reader?.paper.sha === paper.sha) drawTalks();
    else draw();
    hearTalks(paper.sha);
  }
}
// What a button asked for before the terms were agreed to or the conversations were there.
function sendNext(c) {
  const text = c.next;
  if (app.localOnly || !text || !talksOf(reader.paper.sha).info?.consent) return;
  c.next = '';
  sendAsk(text, c);
}
// The buttons beside a selected passage, to ask about it or to have it in Korean (text): a card for it, or the one that
// it already has.
function askAbout(text) {
  const found = onePage();
  if (!found) return;
  const P = talksOf(reader.paper.sha),
    about = { passage: found.text, page: found.page, nth: nthOf(found) };
  // With the conversations beside the paper, the passage is pinned in the open one instead, and its Korean stands there.
  if (reader.tab === 'ask' && !P.list && !askNot() && !P.open.broken) {
    pdfUnselect();
    Object.assign(P.open, { about, pin: null, unpinned: false });
    if (text) showPin(P, about, prefs.pinShow || 'ko');
    else drawAsk();
    return $('#askText')?.focus();
  }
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
// The conversation of the card goes on in the tab, as one of its own.
async function keepTalk(c) {
  const { sha } = reader.paper,
    P = talksOf(sha);
  if (c.moving) return;
  if (c.messages.length) {
    c.moving = true;
    c.temp = false;
    try {
      // While the paper is read for its first question nothing of it is stored yet, and it will be as one that is kept.
      if (!c.live || c.sent || c.messages.length > 1) await api('assistant', { op: 'keep', paper: sha, id: c.id });
    } catch (e) {
      c.temp = true;
      throw e;
    } finally {
      c.moving = false;
      hearTalks(sha);
    }
    P.open = c;
  } else {
    // A conversation that is open keeps what it has and what is being typed in it.
    let t = P.chats.find((x) => !x.temp && blankTalk(x));
    if (!t) P.chats.unshift((t = newTalk()));
    Object.assign(t, { about: c.about, input: c.input, pin: null, unpinned: false });
    c.input = '';
    P.open = t;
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
// Opens a conversation, at its end or at one of its questions, with the paper at the passage that this is about, which
// stands over the conversation then. Who comes from the passage itself (still) has it in sight.
function showTalk(P, c, at, still) {
  const m = c.messages[c.temp ? 0 : at || 0], // a card has one passage
    asked = m || c.about || {};
  if (m && !c.temp && typeof at === 'number') Object.assign(c, { about: null, pin: asked, unpinned: !asked.passage });
  if (asked.page && !(still && +reader.el.querySelector('.pdfPage').value === asked.page)) {
    reader.quoted = '';
    reader.target = asked;
    pdfGo(asked.page);
  }
  if (c.temp) openCard(c);
  else openTalk(P, c);
  const log = $(c.temp ? '#cardLog' : '#askLog'),
    row = log?.children[at];
  if (!row) return;
  log.scrollTop += row.getBoundingClientRect().top - log.getBoundingClientRect().top - 8;
  // The conversation can have been there already, and then nothing else would answer the click.
  row.animate([{ backgroundColor: '#ffe08a' }, {}], { duration: 1400, easing: 'ease-in' });
}
// What was asked about a passage, each as the id of its conversation and the number of the question in it. Of several
// one is chosen first.
function openAsked(ids, button) {
  const P = talksOf(reader.paper.sha),
    asked = ids.flatMap((x) => {
      const [id, at] = x.split('/'),
        c = P.chats.find((c) => c.id === id),
        m = c?.messages[at];
      return m ? [{ c, at: +at, m }] : []; // it can have been deleted since the page was drawn
    });
  if (asked.length < 2) return asked[0] && showTalk(P, asked[0].c, asked[0].at, true);
  menu(button, '이 구절의 질문', `<div class="stack">${asked.map(({ c, at, m }) => askedRow({ c, at, m }, c.temp ? '임시' : at ? esc(talkName(c)) : '')).join('')}</div>`);
  $$('#overlay .asked').forEach((b, i) => {
    b.onclick = () => {
      closeModal();
      showTalk(P, asked[i].c, asked[i].at, true);
    };
  });
}
// The passages of a page that were asked about: each has a sign in the margin, and the one of the card is marked. Where
// the answer of a card was left beside the text, that tells it.
function askedOn(n) {
  const P = paperTalks.get(reader.paper.sha),
    pin = pinShown(),
    asked = (P?.chats || []).flatMap((c) => {
      const list = c.messages.length ? c.messages : c === reader.card && c.about ? [c.about] : [];
      if (c.temp && c !== reader.card && list[0]?.page === n && leftAt(list[0]).some((x) => x.comment && list.some((m) => m.role === 'ai' && m.text.includes(x.comment)))) return [];
      // What was asked on about the same passage has one sign.
      return list.flatMap((m, at) => (m.passage && m.page === n && !samePassage(list, at) ? [{ text: m.passage, nth: m.nth, talk: c, at, key: `${c.id}/${at}`, asked: m, question: m.text }] : []));
    });
  if (pin?.page === n) asked.push({ text: pin.passage, nth: pin.nth, talk: P.open, at: 0, asked: pin, pinned: true });
  return asked;
}
// The same words can be asked about many passages, so the lists name them.
const passageOf = (m) => (m.passage ? `“${esc(m.passage)}”` : '');
const askedRow = ({ c, at, m }, more = '', page = '') =>
  `<button class="menuitem asked" data-ai="goto" data-v="${c.id}/${at}" title="${esc(m.passage || m.text)}"><span class="truncate grow">${esc(m.text)}</span>${more && `<small class="muted truncate">${more}</small>`}${page && `<small class="muted">${page}쪽</small>`}</button>`;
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
    talk = (c) =>
      `<div class="flex talk"><button class="menuitem grow" data-ai="goto" data-v="${c.id}${term && '/0'}" ${c === P.open ? 'aria-current="true"' : ''}>${ic('check', 14)}<span class="grow"><span class="truncate">${esc(talkName(c))}</span><small class="muted truncate">${[c.saved && short(iso(new Date(c.saved))), c.messages[0]?.page ? `${c.messages[0].page}쪽 ${passageOf(c.messages[0])}` : toolLabel[c.tool]].filter(Boolean).join(' · ')}</small></span></button>${
        c.live ? `<span class="waiting" title="답변을 받는 중">${ic('loader-circle', 15)}</span>` : c.messages.length || c.broken ? icon('trash-2', 'talkdrop', '대화 삭제', c.id, 'small', 15) : ''
      }</div>`,
    group = (title, body) => body && `<section><h3 class="xs muted">${title}</h3>${body}</section>`,
    talks = (temp) => {
      const there = asked.filter(({ c }) => !!c.temp === temp);
      return [...new Set(there.map(({ c }) => c))].map((c) => talk(c) + there.filter((x) => x.c === c && x.at).map((x) => askedRow(x, '', x.m.page || '')).join('')).join('');
    },
    pages = [...new Set(asked.map(({ m }) => m.page || 0))].sort((a, b) => a - b);
  $('.talkList').innerHTML =
    (P.by === 'page'
      ? pages.map((n) => group(n ? n + '쪽' : '논문 전체', asked.filter(({ m }) => (m.page || 0) === n).map((x) => askedRow(x, (x.c.temp ? '임시 ' : '') + (passageOf(x.m) || (x.at ? esc(talkName(x.c)) : '')))).join(''))).join('')
      : talks(false) + group('임시 질문 · 7일 뒤에 지웁니다', talks(true))) || empty(term ? '찾는 내용이 없습니다' : '대화가 없습니다');
}
async function dropTalk(id, op = 'delete') {
  const { sha } = reader.paper,
    P = talksOf(sha);
  await api('assistant', { op, paper: sha, id });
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
// An answer about a passage stays beside it, as the comment on a box does.
const leftAt = (m) => paperMarks().notes.filter((n) => n.shape === 'answer' && n.page === m.page && n.nth === (m.nth || 1) && pdfLetters(n.text) === pdfLetters(m.passage));
function leaveAnswer(asked, text, card) {
  const paper = paperBySha(reader.paper.sha);
  text = text.trim();
  if (!paper) return toast('내 일지에 없는 논문입니다.', true);
  if (leftAt(asked).some((n) => n.comment === text)) return toast('이미 옆에 남긴 답변입니다.');
  addNote(paper, savedAnswer, `${pdfPassage(paper, { text: asked.passage, page: asked.page }, asked.nth)}\n\n${text}`, 'answer');
  if (card) closeCard();
  notesChanged();
  toast('본문 옆에 남겼습니다. 누르면 고치거나 지울 수 있습니다.');
}
// The page on the screen in Korean, beside it. A page is translated once, and only when it is asked for.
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
    ready = !app.localOnly && info.consent && tools.length,
    pill = ready ? aiPill('translation', 'translate', toolOf(info, 'translate')) : '',
    at = box.page === n ? box.querySelector('.aiLog')?.scrollTop : 0,
    act = (name, n, t) => `<button class="quiet" data-ai="${name}">${ic(n, 14)}${t}</button>`;
  box.page = n;
  box.innerHTML = `<div class="aiHead"><b>${n}쪽 번역</b><span class="flex">${live ? act('translateStop', 'square', '중지') : done ? pill + act('translationCopy', 'copy', '복사') + (ready ? act('translate', 'refresh-cw', '다시 번역') : '') : ''}</span></div>${
    live
      ? `<div class="aiLog" id="translationLog"><div id="translationAnswer">${aiLive(live)}</div></div>`
      : done
        ? `<div class="aiLog">${aiMessage(done)}<div class="row wrap">${act('original', 'search', '원문 확대')}${n < R.doc?.numPages ? turnTo(n + 1, '다음 쪽') : ''}</div></div>`
        : !ready
          ? `<div class="aiLog"></div>${aiBefore(tools, paperTerms)}`
          : `<div class="aiEmpty"><p class="hint">한 번 번역한 쪽은 저장해 두고 다시 보여 줍니다.</p>${pill}<button class="btn primary" data-ai="translate">${n}쪽 번역하기</button></div>`
  }`;
  const log = box.querySelector('.aiLog');
  if (log) log.scrollTop = at;
}
// One page, or a passage of it.
async function translatePage(n, passage) {
  if (app.localOnly || !talksOf(reader.paper.sha).info?.consent) return;
  const { paper } = reader,
    P = talksOf(paper.sha),
    { info } = P,
    key = passage ? passageKey({ page: n, passage }) : n,
    live = (P.turning[key] = newAnswer()),
    how = askedAs('translate', toolOf(info, 'translate')),
    shown = () => reader?.paper.sha === paper.sha && reader.tab === 'translation' && reader.viewer?.currentPageNumber === n,
    draw = () => (passage ? drawPin() : drawTranslation());
  const keep = (m) => {
    if (m.text.length > (P.unkept[n]?.text.length || 0)) P.unkept[n] = m;
  };
  if (passage) delete P.unkept[key];
  draw();
  try {
    info.text ||= await paperText(paper, live.abort.signal);
    info.scanned = !info.text;
    if (info.scanned) return;
    const { text, note } = await askTool({ paper: paper.sha, translate: true, page: n, passage, ...how }, live, () => (passage ? drawPin() : shown() && drawAnswer('translation', live)));
    if (!note) (passage ? info.passages : info.translated)[key] = text;
    else if (!passage && text && !info.translated[n]) keep({ text, note });
    else toast(note, true);
  } catch (e) {
    if (e.unsent) info.text = false;
    if (e.name !== 'AbortError') toast(e.message, true);
    else if (!passage) keep({ ...live.message, note: '중지했습니다' });
  } finally {
    delete P.turning[key];
    // One that failed has a button to ask again.
    if (passage && !info.passages[key]) P.unkept[key] = true;
    if (passage || shown() || info.scanned) draw();
    hearTalks(paper.sha);
  }
}
// PDF text may lose superscripts or fraction bars. Compare with the actual page
// without changing the reader's zoom, scroll position or current translation.
async function comparePage(n) {
  const doc = reader.doc;
  modal(n + '쪽 원문', '<p class="hint" role="status">원문을 불러오는 중…</p>', '', 'originalPage');
  const body = $('#overlay .originalPage .modalBody');
  try {
    const page = await doc.getPage(n);
    if (!body.isConnected) return;
    const size = page.getViewport({ scale: 1 }),
      scale = Math.min(3, 4000 / Math.max(size.width, size.height), Math.sqrt(10000000 / (size.width * size.height))),
      viewport = page.getViewport({ scale }),
      canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvas, viewport }).promise;
    const zoom = document.createElement('button');
    zoom.title = '원문 확대 또는 너비 맞춤';
    zoom.setAttribute('aria-label', zoom.title);
    zoom.setAttribute('aria-pressed', 'false');
    zoom.append(canvas);
    zoom.onclick = () => zoom.setAttribute('aria-pressed', zoom.getAttribute('aria-pressed') !== 'true');
    body.replaceChildren(zoom);
  } catch (e) {
    body.textContent = pdfProblem(e);
  }
}
async function askAction(b, v) {
  const { sha } = reader.paper,
    P = talksOf(sha),
    card = !!b.closest('.askCard'),
    c = card ? reader.card : P.open,
    page = reader.viewer?.currentPageNumber,
    pin = !card && pinnedIn(c);
  switch (b.dataset.ai) {
    case 'send':
      return sendAsk(c.input, c);
    case 'starter':
      return sendAsk((card || pin ? passageStarters : paperStarters)[v][1], c, !card && !pin && +v === 0);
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
    case 'dropCard':
      return dropTalk(c.id, 'drop').then(() => reader?.box.focus({ preventScroll: true }), (e) => toast(e.message, true));
    case 'keepTalk':
      return keepTalk(c).catch((e) => toast(e.message, true));
    case 'unpin':
      Object.assign(c, { unpinned: true, about: null, pin: null });
      return openTalk(P, c);
    case 'pinAt':
      if (card) return;
      Object.assign(c, { unpinned: false, about: null, pin: c.messages[v] });
      return drawAsk();
    case 'pinNew': {
      // What is being typed is about the passage, and goes along.
      const t = P.chats.find((x) => !x.temp && x !== c && blankTalk(x)) || newTalk();
      Object.assign(t, { about: { passage: pin.passage, page: pin.page, nth: pin.nth }, input: c.input, pin: null, unpinned: false });
      Object.assign(c, { about: null, input: '' });
      if (!P.chats.includes(t)) P.chats.unshift(t);
      return openTalk(P, t);
    }
    case 'pinShow':
      return showPin(P, pin, v);
    case 'pinFold': {
      const change = { pinFolded: !prefs.pinFolded };
      Object.assign(prefs, change);
      drawAsk();
      return savePrefs(change).catch((e) => toast(e.message, true));
    }
    case 'pinPage':
      reader.quoted = '';
      reader.target = pin;
      return pdfGo(pin.page);
    case 'pinStop':
      return pinLive(P, pin)?.abort.abort();
    case 'pinRetry':
      return showPin(P, pin, prefs.pinShow || 'ko');
    case 'copy':
      return copyText(aiChosen(b, c.messages[v].text));
    case 'keep':
      return preview({ source: '논문 질문', text: aiChosen(b, c.messages[v].text) });
    case 'remember':
      return rememberAnswer(aiChosen(b, c.messages[v].text));
    case 'leave':
      return leaveAnswer(c.messages[v - 1], aiChosen(b, c.messages[v].text), card);
    case 'translate':
      return translatePage(page);
    case 'original':
      return comparePage(b.closest('.paperTranslation')?.page || c.messages[v - 1]?.page || page);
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
        else if (pin && prefs.pinShow) showPin(P, pin, prefs.pinShow); // it was asked for before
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
