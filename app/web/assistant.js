'use strict';
// The research assistant: the chat stands where the journal has its calendar, the day stays beside it. The
// conversations about a paper (chats.js) are drawn and answered by the same functions.
// Its buttons carry data-ai, so that they do not lock the window as the others do.
const ai = {
  folder: '',
  tool: '',
  info: null,
  input: '',
  // The answer on its way: its folder, what arrived so far, and how to stop it.
  live: null,
};
const toolLabel = { claude: 'Claude Code', codex: 'Codex' };
const starters = [
  ['오늘 한 일 정리', '화면에 열린 날짜에 이 프로젝트에서 한 일을 Git 커밋과 최근에 바뀐 파일에서 찾아 정리하고, 일지 초안으로 제안해 줘.'],
  ['이 프로젝트 설명', '이 프로젝트가 무엇을 하는지, 구조와 실행 방법을 파일을 읽고 설명해 줘.'],
  ['최근 결과 같이 보기', '최근에 바뀐 실험 결과 파일을 찾아 읽고, 무엇이 나왔는지와 확인할 점을 정리해 줘.'],
];

function aiDraft(id) {
  const p = items.find((x) => x.id === id);
  return p
    ? `<div class="aiDraft"><div class="grow"><b>일지 초안 · ${esc(p.date)}</b><small>${esc(p.text.slice(0, 200))}</small></div>${btn('일지에 넣기', 'review', '', 'tiny primary', p.id)}</div>`
    : '<p class="hint">일지 초안은 처리했습니다.</p>';
}
// What was read for an answer, in words for the pages of a paper.
const stepWords = (s) => s.replace(/^read_pages (\d+)-(\d+)$/, (_, a, b) => (a === b ? a : a + '–' + b) + '쪽').replace(/^search_paper /, '찾기: ');
const turnTo = (n, label) => `<button class="link" data-turn="${n}">${label}</button>`;
// An answer names pages as (p. 3). Each that the paper has turns to it. Links and tags stay as they are.
const pageLinks = (html, pages) =>
  html.replace(/<a\b[^]*?<\/a>|<[^>]*>|\(pp?\.\s?\d+(?:\s?[-–,]\s?(?:pp?\.\s?)?\d+)*\)/g, (s) =>
    s[0] === '<' ? s : `<span class="turns">${s.replace(/(?:pp?\.\s?)?(\d+)/g, (t, n) => (+n && +n <= pages ? turnTo(+n, t) : t))}</span>`,
  );
// pages is how many the paper has, in a conversation about one.
function aiMessage(m, i, pages) {
  if (m.role === 'you') return `<div class="msg you">${m.passage ? `<span class="aiPassage">${esc(m.passage)}</span>${turnTo(m.page, m.page + '쪽')}\n` : ''}${esc(m.text)}</div>`;
  const steps = m.steps?.length
    ? `<details class="aiSteps"><summary>읽은 것 ${m.steps.length}건</summary>${m.steps.map((s) => `<div>${esc(stepWords(s))}</div>`).join('')}</details>`
    : '';
  return `<div class="msg reply">${steps}<div class="md">${pages ? pageLinks(md(m.text || ''), pages) : md(m.text || '')}</div>
 ${m.note ? `<p class="aiNote">${esc(m.note)}</p>` : ''}${(m.drafts || []).map(aiDraft).join('')}
 ${m.text && i !== undefined ? `<span class="flex">${pages ? `<button class="link" data-ai="remember" data-v="${i}">기억하기</button>` : ''}<button class="link" data-ai="keep" data-v="${i}">일지에 넣기</button></span>` : ''}</div>`;
}
function aiLive({ message: m }, pages) {
  return aiMessage(m, undefined, pages) + `<p class="hint flex waiting" role="status">${ic('loader-circle', 15)}${m.steps.length ? esc(stepWords(m.steps.at(-1))) + ' · ' : ''}답변을 받는 중…</p>`;
}
// Part of an answer can be marked, and then only that part is taken.
function aiChosen(b, text) {
  const marked = getSelection();
  return marked.toString().trim() && b.closest('.msg').contains(marked.anchorNode) ? marked.toString() : text;
}
function aiSelect(id, label, options, value, off) {
  return `<select class="txt" id="${id}" aria-label="${label}" ${off ? 'disabled' : ''}>${options.map(([v, t]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
}
const aiTools = (id, tools, value, off) => (tools.length ? aiSelect(id, '도구', tools.map((t) => [t, toolLabel[t]]), value, off) : '');
const toolsIn = (info) => Object.keys(toolLabel).filter((t) => info.tools[t]);
// A conversation: c.name starts the ids of its parts, c.live is the answer on its way in it, and c.off tells that
// another one holds up the next question.
function drawTalk(box, c) {
  const next = document.createElement('div'),
    old = box.querySelector('.aiLog'),
    // Who reads further up stays there when the answer ends.
    at = old && !c.live && box.talk === c.id && old.scrollHeight - old.scrollTop - old.clientHeight > 40 ? old.scrollTop : 1e9,
    off = c.live || c.off ? 'disabled' : '',
    log = c.messages.map((m, i) => aiMessage(m, i, c.pages)).join('') + (c.live ? `<div id="${c.name}Answer">${aiLive(c.live, c.pages)}</div>` : '');
  next.innerHTML = `<div class="aiHead">${c.head}</div>
 <div class="aiLog" id="${c.name}Log">${log || (c.broken ? '' : `<p class="hint">${c.hint}</p>`)}</div>
 ${
   c.broken
     ? `<p class="aiNote">${esc(c.broken)}</p>`
     : !c.tools.length
       ? '<p class="aiNote">Claude Code나 Codex를 찾지 못했습니다. 하나를 설치하고 터미널에서 로그인한 뒤 앱을 다시 여세요.</p>'
       : !c.consent
         ? `<div class="aiConsent"><p>${c.terms}</p><button class="btn primary" data-ai="consent">시작하기</button></div>`
         : `<div class="aiStart">${c.starters.map(([t], i) => `<button class="btn tiny" data-ai="starter" data-v="${i}" ${off}>${t}</button>`).join('')}${c.about || ''}</div>
 <div class="aiForm"><textarea class="txt" id="${c.name}Text" rows="2" aria-label="도우미에게 보낼 말" placeholder="Enter로 보내기, Shift+Enter로 줄 바꿈">${esc(c.input)}</textarea>${
   c.live ? '<button class="btn" data-ai="stop">중지</button>' : `<button class="btn primary" data-ai="send" ${off}>보내기</button>`
 }</div>`
 }`;
  // The box for typing stays where it is. A new one would move the cursor and break off a Hangul syllable.
  const text = box.querySelector('textarea');
  if (text && next.querySelector('textarea')) {
    for (const part of ['.aiHead', '.aiLog', '.aiStart', '.aiForm .btn']) box.querySelector(part).replaceWith(next.querySelector(part));
    if (text.value !== c.input) text.value = c.input;
  } else box.replaceChildren(...next.childNodes);
  box.talk = c.id;
  box.querySelector('.aiLog').scrollTop = at;
}
// Redraws only the answer that is arriving, so that typing and the editor stay as they are.
function drawAnswer(name, live, pages) {
  const log = $(`#${name}Log`),
    el = $(`#${name}Answer`);
  if (!el) return;
  const bottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  el.innerHTML = aiLive(live, pages);
  if (bottom) log.scrollTop = 1e9;
}
// Sends a question and fills live.message as the answer arrives. Returns the finished message. An error that is
// marked as unsent came before the tool got anything.
async function askTool(question, live, arrived) {
  const res = await fetch('api/ask', {
    method: 'POST',
    headers: { 'X-Dayfolio': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...question, date: selected }),
    signal: live.abort.signal,
  });
  if (!res.ok) throw Object.assign(Error((await res.json()).error), { unsent: true });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw Error('답변이 끊겼습니다.');
    const lines = (rest + value).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const v = JSON.parse(line);
      if (v.t === 'text') live.message.text += v.d;
      else if (v.t === 'step') live.message.steps.push(v.d);
      else if (v.t === 'done') {
        items = v.items;
        if ($('#inboxBtn')) $('#inboxBtn').innerHTML = inboxIcon();
        return v.message;
      }
    }
    arrived();
  }
}
const newAnswer = () => ({ message: { role: 'ai', text: '', steps: [] }, abort: new AbortController() });
function drawAI() {
  const box = $('#ai');
  if (!box) return;
  const note = (title, text, tools = '') => (box.innerHTML = `<div class="aiEmpty">${empty(title, text)}${tools}</div>`);
  if (app.demo) return note('데스크톱 앱에서 사용하세요', '체험판에서는 연구 도우미를 실행하지 않습니다.');
  if (app.localOnly)
    return note('외부 연동이 잠겨 있습니다', '연구 도우미는 폴더의 내용을 AI 서비스로 보냅니다.', btn('외부 연동 열기', 'view', '', 'soft', 'connect'));
  if (!prefs.folders?.length)
    return note('연구 폴더가 없습니다', '이 컴퓨터나 SSH 서버의 폴더를 추가하면 도우미가 읽고 설명합니다.', btn('연구 폴더 추가', 'folderEdit', 'plus', 'primary'));
  const info = ai.info;
  if (!info) return note('불러오는 중…', '');
  const tools = toolsIn(info);
  drawTalk(box, {
    ...info,
    id: ai.folder,
    name: 'ai',
    tools,
    messages: info.messages || [],
    input: ai.input,
    live: ai.live?.folder === ai.folder && ai.live,
    off: ai.live,
    head: `${aiSelect('aiFolder', '연구 폴더', prefs.folders.map((f) => [f.id, f.name]), ai.folder, ai.live)}${aiTools('aiTool', tools, ai.tool, ai.live)}<button class="btn tiny" data-ai="new" ${ai.live ? 'disabled' : ''}>새 대화</button>`,
    hint: '폴더를 읽고 설명하거나 일지 쓰기를 돕습니다. 파일을 고치거나 실행하지 않습니다.',
    terms: '도우미는 고른 폴더와 저장된 일지를 읽을 수 있습니다. 읽은 내용과 열어 둔 날짜는 고른 도구의 AI 서비스(Anthropic 또는 OpenAI)로 전송됩니다.',
    starters,
  });
}
async function loadAI() {
  if (app.demo || app.localOnly || !prefs.folders?.length) return;
  if (!prefs.folders.some((f) => f.id === ai.folder))
    ai.folder = (prefs.folders.find((f) => draft.projects.includes(f.project)) || prefs.folders[0]).id;
  const folder = ai.folder;
  try {
    const info = await api('assistant', { id: folder });
    if (folder !== ai.folder) return;
    ai.info = info;
    // While an answer is on its way, the stored conversation already ends with the question.
    ai.tool = [ai.tool, info.tool, 'claude', 'codex'].find((t) => info.tools[t]) || '';
    drawAI();
  } catch (e) {
    toast(e.message, true);
  }
}
function assistantView() {
  $('#main').innerHTML = `<div class="home aiHome"><section class="ai card" id="ai"></section>${grip}<section id="book" class="book card"></section></div>`;
  drawBook();
  drawAI();
  loadAI();
}
async function sendAI(text) {
  text = text.trim();
  if (!text || ai.live || !ai.tool || !ai.info?.consent) return;
  const folder = ai.folder,
    live = (ai.live = { folder, ...newAnswer() }),
    before = ai.info.messages || [];
  ai.info.messages = [...before, { role: 'you', text }];
  ai.input = '';
  drawAI();
  const add = (m) => folder === ai.folder && ai.info?.messages.push(m);
  try {
    await saveNow(); // the tool reads the journal as it is stored
    add(await askTool({ folder, tool: ai.tool, text }, live, () => folder === ai.folder && drawAnswer('ai', live)));
  } catch (e) {
    if (e.unsent) {
      ai.input = text;
      if (folder === ai.folder) ai.info.messages = before;
    }
    if (e.name !== 'AbortError') toast(e.message, true);
    else add({ ...live.message, note: '중지했습니다' });
  } finally {
    ai.live = null;
    drawAI();
  }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ai]');
  if (!b || locked) return;
  const v = b.dataset.v;
  if (b.closest('#pdfReader')) return askAction(b, v);
  switch (b.dataset.ai) {
    case 'send':
      sendAI(ai.input);
      break;
    case 'starter':
      sendAI(starters[v][1]);
      break;
    case 'stop':
      ai.live?.abort.abort();
      break;
    case 'keep':
      preview({ source: '연구 도우미', text: aiChosen(b, ai.info.messages[v].text), project: project(prefs.folders.find((f) => f.id === ai.folder)?.project)?.name });
      break;
    case 'consent':
    case 'new':
      try {
        ai.info = await api('assistant', { op: b.dataset.ai, id: ai.folder });
        drawAI();
      } catch (x) {
        toast(x.message, true);
      }
      break;
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'aiTool') ai.tool = e.target.value;
  if (e.target.id === 'aiFolder') {
    ai.folder = e.target.value;
    ai.tool = ''; // the one its conversation was held with
    ai.info = null;
    drawAI();
    loadAI();
  }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'aiText') ai.input = e.target.value;
});
document.addEventListener('keydown', (e) => {
  // The Enter that ends Hangul composition must not send.
  if (!['aiText', 'askText'].includes(e.target.id) || e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  if (e.target.id === 'aiText') sendAI(ai.input);
  else sendAsk(e.target.value);
});
