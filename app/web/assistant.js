'use strict';
// The research assistant: the chat stands where the journal has its calendar, the day stays beside it.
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

// Enough Markdown for an answer. Everything is escaped first, and only http links become links.
function md(text) {
  const codes = [];
  const keep = (html) => `\u0000${codes.push(html) - 1}\u0000`;
  const inline = (s) =>
    s
      .replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${c}</code>`))
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => keep(`<a href="${u}" title="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`))
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|');
  const lines = esc(String(text).replaceAll('\u0000', '')).split('\n');
  let out = '',
    para = [],
    list = '';
  const flush = () => {
    if (para.length) out += `<p>${para.map(inline).join('<br>')}</p>`;
    if (list) out += `</${list}>`;
    para = [];
    list = '';
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (/^\s*```/.test(line)) {
      flush();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      out += `<pre><code>${code.join('\n')}</code></pre>`;
    } else if ((m = line.match(/^#{1,6}\s+(.*)/))) {
      flush();
      out += `<h4>${inline(m[1])}</h4>`;
    } else if (/^\s*\|/.test(line) && /^\s*\|?[\s:|-]*-[\s:|-]*$/.test(lines[i + 1] || '')) {
      flush();
      out += `<div class="mdTable"><table><tr>${cells(line).map((c) => `<th>${inline(c)}</th>`).join('')}</tr>`;
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++)
        out += `<tr>${cells(lines[i]).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`;
      i--;
      out += '</table></div>';
    } else if ((m = line.match(/^\s*(?:([-*])|\d+[.)])\s+(.*)/))) {
      const kind = m[1] ? 'ul' : 'ol';
      if (list !== kind) {
        flush();
        list = kind;
        out += `<${kind}${kind === 'ol' ? ` start="${parseInt(line)}"` : ''}>`;
      }
      out += `<li>${inline(m[2])}</li>`;
    } else if (!line.trim()) flush();
    else {
      if (list) flush();
      para.push(line);
    }
  }
  flush();
  // A kept piece may hold another one, as in a link named with code.
  const back = (s) => s.replace(/\u0000(\d+)\u0000/g, (_, n) => back(codes[n]));
  return back(out);
}

function aiDraft(id) {
  const p = items.find((x) => x.id === id);
  return p
    ? `<div class="aiDraft"><div class="grow"><b>일지 초안 · ${esc(p.date)}</b><small>${esc(p.text.slice(0, 200))}</small></div>${btn('일지에 넣기', 'review', '', 'tiny primary', p.id)}</div>`
    : '<p class="hint">일지 초안은 처리했습니다.</p>';
}
function aiMessage(m, i) {
  if (m.role === 'you') return `<div class="msg you">${esc(m.text)}</div>`;
  const steps = m.steps?.length
    ? `<details class="aiSteps"><summary>읽은 것 ${m.steps.length}건</summary>${m.steps.map((s) => `<div>${esc(s)}</div>`).join('')}</details>`
    : '';
  return `<div class="msg reply">${steps}<div class="md">${md(m.text || '')}</div>
 ${m.note ? `<p class="aiNote">${esc(m.note)}</p>` : ''}${(m.drafts || []).map(aiDraft).join('')}
 ${m.text && i !== undefined ? `<button class="link" data-ai="keep" data-v="${i}">일지에 넣기</button>` : ''}</div>`;
}
function aiLive() {
  const m = ai.live.message;
  return aiMessage(m) + `<p class="hint" role="status">${m.steps.length ? esc(m.steps.at(-1)) + ' · ' : ''}답변을 받는 중…</p>`;
}
function aiSelect(id, label, options, value) {
  return `<select class="txt" id="${id}" aria-label="${label}" ${ai.live ? 'disabled' : ''}>${options.map(([v, t]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
}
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
  const tools = Object.keys(toolLabel).filter((t) => info.tools[t]),
    sending = ai.live?.folder === ai.folder;
  const log = (info.messages || []).map(aiMessage).join('') + (sending ? `<div id="aiAnswer">${aiLive()}</div>` : '');
  const next = document.createElement('div');
  next.innerHTML = `<div class="aiHead">${aiSelect('aiFolder', '연구 폴더', prefs.folders.map((f) => [f.id, f.name]), ai.folder)}${tools.length ? aiSelect('aiTool', '도구', tools.map((t) => [t, toolLabel[t]]), ai.tool) : ''}<button class="btn tiny" data-ai="new" ${ai.live ? 'disabled' : ''}>새 대화</button></div>
 <div class="aiLog" id="aiLog">${log || `<p class="hint">폴더를 읽고 설명하거나 일지 쓰기를 돕습니다. 파일을 고치거나 실행하지 않습니다.</p>`}</div>
 ${
   !tools.length
     ? '<p class="aiNote">Claude Code나 Codex를 찾지 못했습니다. 하나를 설치하고 터미널에서 로그인한 뒤 앱을 다시 여세요.</p>'
     : !info.consent
       ? `<div class="aiConsent"><p>도우미가 읽는 폴더의 글과 일지의 날짜는 고른 도구의 AI 서비스(Anthropic 또는 OpenAI)로 전송됩니다.</p><button class="btn primary" data-ai="consent">시작하기</button></div>`
       : `<div class="aiStart">${starters.map(([t], i) => `<button class="btn tiny" data-ai="starter" data-v="${i}" ${ai.live ? 'disabled' : ''}>${t}</button>`).join('')}</div>
 <div class="aiForm"><textarea class="txt" id="aiText" rows="2" aria-label="도우미에게 보낼 말" placeholder="Enter로 보내기, Shift+Enter로 줄 바꿈">${esc(ai.input)}</textarea>${
   sending ? '<button class="btn" data-ai="stop">중지</button>' : `<button class="btn primary" data-ai="send" ${ai.live ? 'disabled' : ''}>보내기</button>`
 }</div>`
 }`;
  // The box for typing stays where it is. A new one would move the cursor and break off a Hangul syllable.
  const text = $('#aiText');
  if (text && next.querySelector('#aiText')) {
    for (const part of ['.aiHead', '.aiLog', '.aiStart', '.aiForm .btn']) box.querySelector(part).replaceWith(next.querySelector(part));
    if (text.value !== ai.input) text.value = ai.input;
  } else box.replaceChildren(...next.childNodes);
  $('#aiLog').scrollTop = 1e9;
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
  $('#main').innerHTML = '<div class="home aiHome"><section class="ai card" id="ai"></section><section id="book" class="book card"></section></div>';
  drawBook();
  drawAI();
  loadAI();
}
// Redraws only the answer that is arriving, so that typing and the editor stay as they are.
function drawLive() {
  const log = $('#aiLog');
  if (!log || ai.live?.folder !== ai.folder) return;
  const bottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  let el = $('#aiAnswer');
  if (!el) {
    drawAI();
    return;
  }
  el.innerHTML = aiLive();
  if (bottom) log.scrollTop = 1e9;
}
async function sendAI(text) {
  text = text.trim();
  if (!text || ai.live || !ai.tool || !ai.info?.consent) return;
  const folder = ai.folder,
    abort = new AbortController(),
    message = { role: 'ai', text: '', steps: [] },
    before = ai.info.messages || [];
  ai.info.messages = [...before, { role: 'you', text }];
  ai.live = { folder, message, abort };
  ai.input = '';
  drawAI();
  let done = false;
  try {
    await saveNow(); // the tool reads the journal as it is stored
    const res = await fetch('api/ask', {
      method: 'POST',
      headers: { 'X-Dayfolio': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder, tool: ai.tool, text, date: selected }),
      signal: abort.signal,
    });
    if (!res.ok) {
      // Nothing was sent, so the text goes back into the box.
      ai.input = text;
      if (folder === ai.folder) ai.info.messages = before;
      throw Error((await res.json()).error);
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = '';
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      const lines = (rest + value).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const v = JSON.parse(line);
        if (v.t === 'text') message.text += v.d;
        else if (v.t === 'step') message.steps.push(v.d);
        else if (v.t === 'done') {
          done = true;
          items = v.items;
          if (folder === ai.folder) ai.info.messages.push(v.message);
          ai.live = null;
          if ($('#inboxBtn')) $('#inboxBtn').innerHTML = inboxIcon();
          drawAI();
        }
      }
      if (ai.live) drawLive();
    }
    if (!done) throw Error('답변이 끊겼습니다.');
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message, true);
    else if (folder === ai.folder) ai.info.messages.push({ ...message, note: '중지했습니다' });
  } finally {
    if (ai.live?.abort === abort) ai.live = null;
    drawAI();
  }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ai]');
  if (!b || locked) return;
  const v = b.dataset.v;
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
    case 'keep': {
      // Part of an answer can be marked, and then only that part is offered.
      const marked = getSelection(),
        text = marked.toString().trim() && b.parentNode.contains(marked.anchorNode) ? marked.toString() : ai.info.messages[v].text;
      preview({ source: '연구 도우미', text, project: project(prefs.folders.find((f) => f.id === ai.folder)?.project)?.name });
      break;
    }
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
  if (e.target.id !== 'aiText' || e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  sendAI(ai.input);
});
