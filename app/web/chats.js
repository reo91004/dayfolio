'use strict';
// Conversations about a paper, beside it. Any number of them stand next to each other: each has its own text being
// typed, its own tool and its own answer on its way. They belong to the window, so an answer goes on while another
// conversation, tab or paper is open. The engine is that of the research assistant (assistant.js, papers.go).
const paperTalks = new Map(); // by paper: what is known about it, its conversations, and the open one
const newTalk = ({ tool = '', effort = '' } = {}) => ({ id: uid(), tool, effort, messages: [], input: '', about: null, live: null });
const blankTalk = (c) => !c.messages.length && !c.input && !c.about && !c.broken;
const paperStarters = [
  ['요약', '이 논문이 푸는 문제, 방법, 결과를 처음 읽는 사람도 알 수 있게 요약해 줘.', 'file-text'],
  ['핵심 기여와 한계', '이 논문의 핵심 기여와 한계를 나누어 정리해 줘. 저자가 밝힌 한계와 네가 본 한계를 구분해 줘.', 'lightbulb'],
  ['이해에 필요한 배경지식', '이 논문을 이해하려면 먼저 알아야 할 개념을 골라, 논문의 어디에서 쓰이는지와 함께 설명해 줘.', 'graduation-cap'],
];

function talksOf(sha) {
  let P = paperTalks.get(sha);
  if (P) return P;
  paperTalks.set(sha, (P = { open: newTalk(), chats: [] }));
  api('assistant', { paper: sha }).then(
    (info) => {
      const { about } = P.open,
        tool = [info.chats.find((c) => c.tool)?.tool, 'claude', 'codex'].find((t) => info.tools[t]);
      P.chats = info.chats.map((c) => ({ ...newTalk(), ...c, tool: info.tools[c.tool] ? c.tool : tool, messages: c.messages || [] }));
      if (!P.chats.length) P.chats = [newTalk({ tool })];
      P.open = P.chats[0];
      P.open.about = about;
      P.info = info;
      drawAsk();
    },
    (e) => {
      paperTalks.delete(sha);
      toast(e.message, true);
    },
  );
  return P;
}
const talkName = (c) => (c.broken ? '읽지 못한 대화' : c.messages[0]?.text || '새 대화');
function drawAsk() {
  if (reader?.tab !== 'ask') return;
  const { paper, doc } = reader,
    box = reader.el.querySelector('.paperAsk'),
    note = (title, text, tools = '') => (box.innerHTML = `<div class="aiEmpty">${empty(title, text)}${tools}</div>`);
  if (!isPdf(paper.name)) return note('PDF에만 질문할 수 있습니다', '한글과 Word 문서는 PDF로 저장해 첨부해 주세요.');
  if (!paperBySha(paper.sha)) return note('내 일지에 없는 논문입니다', '내 일지에 저장하면 질문할 수 있습니다.');
  if (app.localOnly)
    return note('외부 연동이 잠겨 있습니다', '질문하면 논문의 글자를 AI 서비스로 보냅니다.', '<button class="btn soft" data-ai="unlock">외부 연동 열기</button>');
  const { info, open: c } = talksOf(paper.sha);
  if (!info) return note('불러오는 중…', '');
  if (info.scanned) return note('글자가 없는 PDF입니다', '스캔한 그림뿐이라 읽을 수 없습니다. 보낸 내용은 없습니다.');
  const tools = toolsIn(info);
  drawTalk(box, {
    ...c,
    name: 'ask',
    pages: doc?.numPages || Infinity,
    tools,
    consent: info.consent,
    head: `<button class="quiet" data-ai="talks" aria-haspopup="dialog" title="이 논문의 대화"><b class="truncate">${esc(talkName(c))}</b>${ic('chevron-down', 13)}</button>${newTalkButton(c)}`,
    pick: aiTools('askTool', tools, c.tool, c.live) + aiEffort('askEffort', tools, c.effort, c.live),
    title: '이 논문에 대해 물어보세요',
    ask: '이 논문에 대해 질문하기',
    hint: '답변에 붙는 쪽 번호를 누르면 논문이 그 쪽으로 넘어갑니다. 내 주석과 기억한 답변도 참고합니다.',
    terms: '질문하면 논문의 파일 이름과 글자, 이 논문에 쓴 주석, 이 대화가 고른 도구의 AI 서비스(Anthropic 또는 OpenAI)로 전송됩니다. 도구를 바꾸면 그때까지의 대화도 새 도구로 갑니다. 비공개로 심사하는 원고에는 쓰지 마세요.',
    starters: c.messages.length ? [] : paperStarters,
    about: c.about && `<div class="aiAbout"><span class="aiPassage grow">${esc(c.about.passage)}</span><span class="xs muted">${c.about.page}쪽</span>${icon('x', '', '고른 문장 빼기', '', 'small', 13).replace('data-a=""', 'data-ai="unquote"')}</div>`,
  });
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
async function sendAsk(text) {
  const { paper } = reader,
    { info, open: c } = talksOf(paper.sha);
  text = text.trim();
  if (!text || c.live || !c.tool || !info?.consent) return;
  const { about } = c,
    typed = text === c.input.trim(),
    shown = () => reader?.tab === 'ask' && paperTalks.get(reader.paper.sha)?.open === c,
    live = (c.live = newAnswer());
  c.messages.push({ role: 'you', text, ...about });
  if (typed) c.input = '';
  c.about = null;
  drawAsk();
  let sent = false;
  try {
    info.text ||= await paperText(paper, live.abort.signal);
    info.scanned = !info.text;
    if (!info.scanned) {
      await saveNow(); // the notes on the paper are read as they are stored
      sent = true;
      c.messages.push(
        await askTool({ paper: paper.sha, chat: c.id, name: paper.name, tool: c.tool, effort: c.effort, text, ...about }, live, () => {
          if (shown()) drawAnswer('ask', live, reader.doc?.numPages || Infinity);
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
    }
    // Another conversation keeps what is selected in it.
    if (shown() || (info.scanned && reader?.paper.sha === paper.sha)) drawAsk();
  }
}
// The button beside a selected passage: the next question is about it.
function askAbout() {
  const found = onePage();
  if (!found) return;
  talksOf(reader.paper.sha).open.about = { passage: found.text, page: found.page };
  pdfUnselect();
  if (reader.tab === 'ask') drawAsk();
  else showBeside('ask');
  $('#askText')?.focus();
}
function openTalk(P, c) {
  P.open = c;
  drawAsk();
  $('#askText')?.focus();
}
function addTalk(P) {
  let c = P.chats.find(blankTalk);
  if (!c) P.chats.unshift((c = newTalk(P.open)));
  openTalk(P, c);
}
function talkMenu(button, P) {
  const shown = P.chats.filter((c) => c === P.open || !blankTalk(c));
  menu(
    button,
    '이 논문의 대화',
    shown
      .map(
        (c) =>
          `<div class="flex talk"><button class="menuitem grow" data-talk="${P.chats.indexOf(c)}" ${c === P.open ? 'aria-current="true"' : ''}>${ic('check', 14)}<span class="grow"><span class="truncate">${esc(talkName(c))}</span><small class="muted">${toolLabel[c.tool] || ''}${c.live ? ' · 답변을 받는 중' : ''}</small></span></button>${
            c.live ? `<span class="waiting">${ic('loader-circle', 15)}</span>` : c.messages.length || c.broken ? icon('trash-2', 'talkdrop', '대화 삭제', c.id, 'small', 15) : ''
          }</div>`,
      )
      .join(''),
    // Also beside a question that was only begun, where the button above is not yet.
    blankTalk(P.open) ? '' : `<button class="menuitem" data-talk="">${ic('square-pen', 14)}새 대화</button>`,
    'broad',
  );
  $('#overlay .modal').onclick = (e) => {
    const i = e.target.closest('[data-talk]')?.dataset.talk;
    if (i === undefined) return;
    closeModal();
    if (i) openTalk(P, P.chats[i]);
    else addTalk(P);
  };
}
async function dropTalk(id) {
  const { sha } = reader.paper,
    P = talksOf(sha);
  await api('assistant', { op: 'delete', paper: sha, id });
  P.chats = P.chats.filter((c) => c.id !== id);
  if (P.open.id !== id) return;
  if (P.chats[0]) P.open = P.chats[0];
  else P.chats = [(P.open = newTalk(P.open))];
  drawAsk();
}
// An answer becomes a note without a passage. Every conversation about the paper is told the notes on it.
function rememberAnswer(text) {
  const paper = paperBySha(reader.paper.sha);
  text = text.trim();
  if (!paper) return toast('내 일지에 없는 논문입니다.', true);
  if (paperMarks().notes.some((n) => !n.text && n.comment === text)) return toast('이미 기억한 답변입니다.');
  addNote(paper, savedAnswer, `> [${linkName(paper)}](#pdf-${paper.sha}-1)\n\n${text}`);
  notesChanged();
  toast('주석에 ‘답변’으로 저장했습니다. 다음 질문부터 참고합니다.');
}
async function askAction(b, v) {
  const { sha } = reader.paper,
    P = talksOf(sha),
    c = P.open;
  switch (b.dataset.ai) {
    case 'unlock':
      return goView('connect');
    case 'send':
      return sendAsk(c.input);
    case 'starter':
      return sendAsk(paperStarters[v][1]);
    case 'stop':
      return c.live?.abort.abort();
    case 'talks':
      return talkMenu(b, P);
    case 'new':
      return addTalk(P);
    case 'unquote':
      c.about = null;
      return openTalk(P, c);
    case 'copy':
      return copyText(aiChosen(b, c.messages[v].text));
    case 'keep':
      return preview({ source: '논문 질문', text: aiChosen(b, c.messages[v].text) });
    case 'remember':
      return rememberAnswer(aiChosen(b, c.messages[v].text));
    case 'consent':
      try {
        await api('assistant', { op: 'consent', paper: sha });
        for (const x of paperTalks.values()) if (x.info) x.info.consent = true;
        openTalk(P, P.open);
      } catch (x) {
        toast(x.message, true);
      }
  }
}
document.addEventListener('input', (e) => {
  if (e.target.id === 'askText') talksOf(reader.paper.sha).open.input = e.target.value;
});
document.addEventListener('change', (e) => {
  const kept = { askTool: 'tool', askEffort: 'effort' }[e.target.id];
  if (kept) talksOf(reader.paper.sha).open[kept] = e.target.value;
});
