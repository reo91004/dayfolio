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
const toolLabel = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini' };
const starters = [
  ['오늘 한 일 정리', '화면에 열린 날짜에 이 프로젝트에서 한 일을 Git 커밋과 최근에 바뀐 파일에서 찾아 정리하고, 일지 초안으로 제안해 줘.', 'calendar-check'],
  ['이 프로젝트 설명', '이 프로젝트가 무엇을 하는지, 구조와 실행 방법을 파일을 읽고 설명해 줘.', 'folder-open'],
  ['최근 결과 같이 보기', '최근에 바뀐 실험 결과 파일을 찾아 읽고, 무엇이 나왔는지와 확인할 점을 정리해 줘.', 'chart-no-axes-column'],
];

function aiDraft(id) {
  const p = items.find((x) => x.id === id);
  return p
    ? `<div class="aiDraft"><div class="grow"><b>일지 초안 · ${esc(p.date)}</b><small>${esc(p.text.slice(0, 200))}</small></div>${btn('일지에 넣기', 'review', '', 'tiny primary', p.id)}</div>`
    : '<p class="hint">일지 초안은 처리했습니다.</p>';
}
// Tool requests are counted when they start, before their result is known.
const stepLabel = { list_files: '파일 목록', read_file: '파일', search_text: '찾기', git_log: '커밋 기록', git_show: '커밋', read_journal: '일지', search_paper: '찾기', read_chats: '다른 대화 보기' };
const stepWords = (s) => s.replace(/^read_pages (\d+)-(\d+)$/, (_, a, b) => (a === b ? a : a + '–' + b) + '쪽 읽기').replace(/^\w+/, (t) => stepLabel[t] || t);
const turnTo = (n, label) => `<button class="link" data-turn="${n}">${label}</button>`;
// An answer names pages as (p. 3) or (p. 4, 6-7). Each that the paper has becomes a button that turns to it. Links and
// tags stay as they are.
const pageLinks = (html, pages) =>
  html.replace(/<(?:code|pre|tex-math)\b[^]*?<\/(?:code|pre|tex-math)>|<a\b[^]*?<\/a>|<[^>]*>|\(pp?\.\s?\d+(?:\s?[-–,]\s?(?:pp?\.\s?)?\d+)*\)/g, (s) => {
    if (s[0] === '<') return s;
    const named = s.slice(1, -1).replace(/pp?\.\s?/g, '').replace(/\s?[-–]\s?/g, '–').split(/\s?,\s?/),
      there = (t) => t.split('–').every((n) => +n && +n <= pages);
    return named.some(there) ? named.map((t) => (there(t) ? turnTo(parseInt(t), 'p. ' + t) : 'p. ' + t)).join(' ') : s;
  });

function evidenceSource(m) {
  let text = [...(m.text || '')];
  for (let i = (m.citations || []).length - 1; i >= 0; i--) {
    const c = m.citations[i], label = '(p. ' + c.page + ')';
    if (Number.isInteger(c.at) && c.at >= 0 && text.slice(c.at, c.at + label.length).join('') === label)
      text.splice(c.at, label.length, '\uE000' + i + '\uE001');
  }
  return text.join('').replace(/【p\.\s*(\d+)\|[^【】]*】/g, '(p. $1)').replace(/【p\.[^】]*$/, '');
}
function evidenceLinks(html, citations, pages) {
  return html.replace(/\uE000(\d+)\uE001/g, (_, index) => {
    const c = citations[+index];
    return c && Number.isInteger(c.page) && c.page > 0 && c.page <= pages && typeof c.text === 'string'
      ? `<button class="link" data-turn="${c.page}" data-evidence="${esc(c.text)}">p. ${c.page}</button>` : '';
  });
}

// What a translation puts beside its words: the original of a term, as 누설[leakage], stands back behind the Korean
// sentence, an index as D_{x} stands low, and a caption or a footnote, which comes in italics, is set apart. Hangul
// has no italics. Works that are cited, as [Kim et al., 2023], are no terms. The marks of an index stay in its words
// unseen, as 10^{3} would be taken into the journal as 103.
const readable = (html) =>
  html.replace(
    /<(a|code|tex-math)\b[^]*?<\/\1>|<p><i>((?:<i>[^<]*<\/i>|(?!<\/?[ip]>)[^])*)<\/i>\s*<\/p>|<[^>]*>|([가-힣])\[([A-Za-z][A-Za-z.-][^[\]<{_]*)\]|([_^])\{((?:[^{}<]|\{[^{}<]*\})*)\}/g,
    (s, _, aside, letter, term, index, words) => {
      if (aside) return `<p class="aside">${readable(aside)}</p>`;
      if (term) return /, \d{4}|^\w+\d\d[a-z]?$/.test(term) ? s : `${letter}<wbr><span class="term">[${term}]</span>`;
      const tag = index === '_' ? 'sub' : 'sup';
      return index ? `<${tag}><span class="marks">${index}{</span>${readable(words)}<span class="marks">}</span></${tag}>` : s;
    },
  );
// pages is how many the paper has, in a conversation about one, and about the passage that was asked about.
function aiMessage(m, i, pages, about) {
  if (m.role === 'you') return `<div class="msg you">${m.passage ? `<button class="aiQuote" data-ai="pinAt" data-v="${i}" title="이 구절 고정"><span class="aiPassage">${esc(m.passage)}</span></button>` : ''}${esc(m.text)}</div>`;
  const text = readable(md(evidenceSource(m))),
    coverage = m.coverage,
    covered = coverage ? `<p class="aiSteps">${coverage.complete ? '전체 요약' : coverage.finished ? '부분 요약' : '요약 처리 중'} · 본문 전달 ${coverage.sent?.length || 0}/${coverage.total}쪽${coverage.empty?.length ? ' · 글자 없음 ' + coverage.empty.join(', ') + '쪽' : ''}</p>` : '',
    steps = (m.steps || []).map((x) => esc(stepWords(x))),
    act = (name, n, t) => `<button class="quiet" data-ai="${name}" data-v="${i}">${ic(n, 14)}${t}</button>`,
    read =
      steps.length > 1
        ? `<details class="aiSteps"><summary>${ic('book-open', 14)}도구 요청 ${steps.length}건${ic('chevron-right', 12)}</summary>${steps.map((x) => `<div>${x}</div>`).join('')}</details>`
        : steps.length && `<p class="aiSteps">${ic('book-open', 14)}도구 요청 · ${steps[0]}</p>`;
  return `<div class="msg reply">${covered}${read || ''}<div class="md">${pages ? evidenceLinks(pageLinks(text, pages), m.citations || [], pages) : text}</div>
 ${m.note ? `<p class="aiNote">${esc(m.note)}</p>` : ''}${(m.drafts || []).map(aiDraft).join('')}
 ${m.text && i !== undefined ? `<div class="aiActs">${act('copy', 'copy', '복사')}${pages ? (about ? act('leave', 'sticky-note', '옆에 남기기') : act('remember', 'bookmark-plus', '주석에 저장')) : ''}${act('keep', 'notebook-pen', '일지에 넣기')}${pages && (text.includes('<tex-math>') || text.includes('수식은 원문 확인')) ? act('original', 'search', '원문 확대') : ''}</div>` : ''}</div>`;
}
function aiLive({ message: m }, pages) {
  const last = m.steps.length > 1 ? esc(stepWords(m.steps.at(-1))) + ' · ' : '';
  return aiMessage(m, undefined, pages) + `<p class="hint flex waiting" role="status">${ic('loader-circle', 14)}${last}답변을 받는 중…</p>`;
}
// Part of an answer can be marked, and then only that part is taken.
function aiChosen(b, text) {
  const marked = getSelection();
  return marked.toString().trim() && b.closest('.msg').contains(marked.anchorNode) ? marked.toString() : text;
}
// A list without a frame. The <select> lies unseen over the words, so that they take only the room they need.
function aiSelect(id, label, options, value, off) {
  return `<span class="quiet pop"><span class="truncate">${esc(options.find(([v]) => v === value)?.[1] || label)}</span>${ic('chevrons-up-down', 12)}<select id="${id}" aria-label="${label}" ${off ? 'disabled' : ''}>${options.map(([v, t]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></span>`;
}
const toolsIn = (info) => Object.keys(toolLabel).filter((t) => info.tools[t]);
// How a tool is asked questions (ask) and for a translation (translate): its model and how long it thinks, in the
// words of the tools. An empty model is the one that the tool takes by itself. Both begin with what is fast.
const aiFirst = { ask: { claude: 'sonnet', codex: '', gemini: 'neon' }, translate: { claude: 'sonnet', codex: 'luna', gemini: 'helium' } };
const aiModels = { claude: ['', 'opus', 'sonnet', 'haiku'], codex: ['', 'astra', 'sol', 'luna'], gemini: ['neon', 'carbon', 'helium', 'hydrogen'] };
const aiEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
// Those that a model has. Of Gemini, none has the last one.
const effortsOf = (tool, model) => (tool === 'gemini' ? aiEfforts.slice(0, model === 'carbon' ? 3 : 4) : aiEfforts);
const modelName = (m) => m[0].toUpperCase() + m.slice(1);
const aiHow = (use) => ({ effort: 'low', ...prefs.ai?.[use], models: { ...aiFirst[use], ...prefs.ai?.[use]?.models } });
const toolOf = (info, use = 'ask') => [prefs.ai?.[use]?.tool, prefs.askTool, ...Object.keys(toolLabel)].find((t) => info.tools[t]) || '';
function askedAs(use, tool) {
  const { models, effort, daybreak } = aiHow(use),
    has = effortsOf(tool, models[tool]);
  return { tool, model: models[tool], effort: has.includes(effort) ? effort : has.at(-1), daybreak: tool === 'codex' && !!daybreak };
}
// Who answers, on one button, which opens what can be chosen. place is the conversation it belongs to.
function pillText(use, tool) {
  const { model, effort, daybreak } = askedAs(use, tool);
  return `${model ? toolLabel[tool].split(' ')[0] + ' ' + modelName(model) : toolLabel[tool]} · ${effort}${daybreak ? ' · Daybreak' : ''}`;
}
const aiPill = (place, use, tool, off) =>
  tool
    ? `<button class="quiet aiPill" data-how="${place}" data-use="${use}" data-tool="${tool}" aria-haspopup="dialog" title="모델과 추론 강도" ${off ? 'disabled' : ''}><span class="truncate">${pillText(use, tool)}</span>${ic('chevron-down', 12)}</button>`
    : '';
const choice = (label, name, options, value) =>
  `<div class="segment" role="radiogroup" aria-label="${label}">${options.map(([v, t]) => `<label><input type="radio" name="${name}" value="${v}" ${v === value ? 'checked' : ''}><span>${t}</span></label>`).join('')}</div>`;
function howRows(use, tool, tools) {
  const { model, effort, daybreak } = askedAs(use, tool),
    has = effortsOf(tool, model),
    at = has.indexOf(effort);
  return `${tools.length > 1 ? line('도구', choice('도구', use + 'Tool', tools.map((t) => [t, toolLabel[t]]), tool)) : line('도구', `<span class="sm muted">${toolLabel[tool]}</span>`)}
 ${line('모델', choice('모델', use + 'Model', aiModels[tool].map((m) => [m, m ? modelName(m) : '기본']), model))}
 <div class="line effort"><b class="grow">추론 강도</b><div class="slider" style="--last:${has.length - 1}"><input type="range" min="0" max="${has.length - 1}" value="${at}" style="--at:${at}" aria-label="추론 강도" aria-valuetext="${effort}"><div class="stops" aria-hidden="true">${has.map((e, i) => `<span class="${i === at ? 'on' : ''}">${e}</span>`).join('')}</div></div></div>${tool === 'codex' ? lineSwitch(use + 'Daybreak', 'Daybreak', daybreak, '허가받은 보안 연구에서 거절을 줄입니다. OpenAI가 승인한 계정과 지원하는 모델에서만 됩니다.') : ''}`;
}
const howBox = (use, tool, tools, place = '') => `<div class="how" data-use="${use}" data-tool="${tool}" data-tools="${tools}" data-place="${place}">${howRows(use, tool, tools)}</div>`;
function showEffort(range) {
  range.style.setProperty('--at', range.value);
  range.setAttribute('aria-valuetext', aiEfforts[range.value]);
  range.nextElementSibling.childNodes.forEach((e, i) => e.classList.toggle('on', i === +range.value));
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-how]'),
    stop = e.target.closest('.stops span');
  if (b) {
    const { how, use, tool } = b.dataset;
    menu(b, '모델과 추론 강도', howBox(use, tool, toolsIn(how === 'ai' ? ai.info : talksOf(reader.paper.sha).info), how), '', 'howMenu');
    opener = b.closest('.aiForm')?.querySelector('textarea') || b; // one goes on writing
  }
  if (stop) {
    const range = stop.parentNode.previousElementSibling;
    range.value = [...stop.parentNode.children].indexOf(stop);
    range.dispatchEvent(new Event('change', { bubbles: true }));
  }
});
document.addEventListener('input', (e) => e.target.matches('.effort input') && showEffort(e.target));
document.addEventListener('change', (e) => {
  const box = e.target.closest('.how');
  if (!box) return;
  const { use, place } = box.dataset,
    { value, type, name } = e.target,
    old = prefs.ai?.[use];
  // Only what was changed is sent, as another window may have changed the rest.
  const change = {};
  if (type === 'range') {
    showEffort(e.target);
    change.effort = aiEfforts[value];
  } else if (type === 'checkbox') change.daybreak = e.target.checked;
  else if (name === use + 'Model') change.models = { [box.dataset.tool]: value };
  else {
    change.tool = box.dataset.tool = value;
    if (place === 'ai') ai.tool = value;
    if (place === 'ask') talksOf(reader.paper.sha).open.tool = value;
    if (place === 'card') reader.card.tool = value;
    $$(`[data-how="${place}"]`).forEach((b) => (b.dataset.tool = value));
  }
  prefs.ai = { ...prefs.ai, [use]: { ...old, ...change, models: { ...old?.models, ...change.models } } };
  // Another tool has other models, and another model can have fewer steps.
  if (change.tool || change.models) {
    box.innerHTML = howRows(use, box.dataset.tool, box.dataset.tools.split(','));
    box.querySelector(`[name=${name}]:checked`).focus();
  }
  showPills();
  savePrefs({ ai: { [use]: change } }).catch((x) => toast(x.message, true));
});
// The buttons name what would answer now, also after a change in another window.
function showPills() {
  $$('[data-how]').forEach((b) => {
    const { how, use, tool } = b.dataset;
    if (how === 'translation') b.dataset.tool = toolOf(talksOf(reader.paper.sha).info, use) || tool;
    b.firstChild.textContent = pillText(use, b.dataset.tool);
  });
}
// What stands in the place of the box for typing until a question can be sent.
const aiBefore = (tools, terms) =>
  app.localOnly
    ? `<div class="aiConsent"><b>외부 연동이 잠겨 있습니다</b><p>저장된 내용은 볼 수 있습니다. 새 질문과 번역은 잠금을 풀면 사용할 수 있습니다.</p>${btn('잠금 해제', 'lockBox', 'lock-open', 'soft')}</div>`
    : tools.length
    ? `<div class="aiConsent"><b>시작하기 전에</b><p>${terms}</p><button class="btn primary" data-ai="consent">시작하기</button></div>`
    : '<p class="aiNote">Claude Code, Codex, Gemini(agy) 가운데 하나를 설치하고 터미널에서 로그인한 뒤 앱을 다시 여세요.</p>';
const atEnd = (log) => log.scrollHeight - log.scrollTop - log.clientHeight < 40;
// The box is as tall as what is written in it, up to eight lines, and only words can be sent.
function fitForm(form) {
  const text = form.querySelector('textarea'),
    send = form.querySelector('[data-ai=send]'),
    log = form.parentNode.querySelector('.aiLog'),
    low = atEnd(log);
  text.style.height = 'auto';
  text.style.height = Math.min(text.scrollHeight, 176) + 'px';
  if (low) log.scrollTop = 1e9;
  if (send) send.disabled = !!send.dataset.off || !text.value.trim();
}
// A conversation in which nothing was said yet is a new one itself.
const newTalkButton = (c) => (c.messages?.length || c.broken ? `<button class="quiet" data-ai="new" ${c.off ? 'disabled' : ''}>${ic('square-pen', 15)}새 대화</button>` : '');
// A conversation: c.name starts the ids of its parts, c.live is the answer on its way in it, and c.off tells that
// another one holds up the next question.
// Gives a box new children and leaves those that are as before, so that words selected in them and an open list stay.
function renew(box, { childNodes }) {
  const next = [...childNodes];
  next.forEach((n, i) => {
    const old = box.childNodes[i];
    if (!old) box.append(n);
    else if (!old.isEqualNode(n)) old.replaceWith(n);
  });
  while (box.childNodes.length > next.length) box.lastChild.remove();
}
function drawTalk(box, c) {
  const next = document.createElement('div'),
    old = box.querySelector('.aiLog'),
    // Who reads further up stays there until the next question is sent.
    at = old && box.talk === c.id && !atEnd(old) && (!c.live || $(`#${c.name}Answer`)) ? old.scrollTop : c.messages.length ? 1e9 : 0,
    off = c.live || c.off ? 'disabled' : '',
    ready = c.tools.length && c.consent && !c.broken,
    start =
      ready && !c.live && c.starters.length
        ? `<div class="aiStart">${c.starters.map(([t, , n], i) => `<button class="quiet" data-ai="starter" data-v="${i}" ${off}>${ic(n, 15)}${t}</button>`).join('')}</div>`
        : '',
    // A passage is named where it changes, not before every question on it.
    log = c.messages.map((m, i) => aiMessage(m.passage && samePassage(c.messages, i) ? { ...m, passage: '' } : m, i, c.pages, c.messages[i - 1]?.passage)).join('') + (c.live ? `<div id="${c.name}Answer">${aiLive(c.live, c.pages)}</div>` : '');
  next.innerHTML = `<div class="aiHead">${c.head}</div>
 <div class="aiLog" id="${c.name}Log">${log ? log + start : ready ? `<div class="aiEmpty">${c.title ? `<b>${c.title}</b><p class="hint">${c.hint}</p>` : ''}${start}</div>` : ''}</div>
 ${
   c.broken
     ? `<p class="aiNote">${esc(c.broken)}</p>`
     : !c.tools.length || !c.consent
       ? aiBefore(c.tools, c.terms)
       : `<div class="aiForm"><div class="aiAbove">${c.about || ''}</div><textarea id="${c.name}Text" rows="1" aria-label="도우미에게 보낼 말" placeholder="${c.ask}">${esc(c.input)}</textarea><div class="aiBar">${c.pick}${
             c.live
               ? `<button class="aiSend" data-ai="stop" title="중지" aria-label="중지">${ic('square', 14)}</button>`
               : `<button class="aiSend" data-ai="send" title="보내기 (Enter)" aria-label="보내기" data-off="${off}">${ic('arrow-up', 17)}</button>`
           }</div></div>`
 }`;
  // The box for typing stays where it is. A new one would move the cursor and break off a Hangul syllable.
  const text = box.querySelector('textarea');
  if (text && next.querySelector('textarea')) {
    for (const part of ['.aiHead', '.aiLog', '.aiAbove', '.aiBar']) renew(box.querySelector(part), next.querySelector(part));
    if (text.value !== c.input) text.value = c.input;
    text.placeholder = c.ask;
  } else box.replaceChildren(...next.childNodes);
  if (box.querySelector('.aiForm')) fitForm(box.querySelector('.aiForm'));
  box.talk = c.id;
  box.querySelector('.aiLog').scrollTop = at;
}
// Redraws only the answer that is arriving, so that typing and the editor stay as they are.
function drawAnswer(name, live, pages) {
  const log = $(`#${name}Log`),
    el = $(`#${name}Answer`);
  if (!el) return;
  const bottom = atEnd(log),
    open = el.querySelector('details')?.open;
  el.innerHTML = aiLive(live, pages);
  if (open) el.querySelector('details').open = true;
  if (bottom && name !== 'translation') log.scrollTop = 1e9; // a translation is read from its start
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
      else if (v.t === 'again') live.message.text = v.d;
      else if (v.t === 'step') live.message.steps.push(v.d);
      else if (v.t === 'coverage') live.message.coverage = v.coverage;
      else if (v.t === 'done') {
        items = v.items;
        if ($('#inboxBtn')) $('#inboxBtn').innerHTML = inboxButton();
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
    return note('외부 연동이 잠겨 있습니다', '연구 도우미는 폴더의 내용을 AI 서비스로 보냅니다.', btn('잠금 해제', 'lockBox', 'lock-open', 'soft'));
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
    head: aiSelect('aiFolder', '연구 폴더', prefs.folders.map((f) => [f.id, f.name]), ai.folder, ai.live) + newTalkButton({ ...info, off: ai.live }),
    pick: aiPill('ai', 'ask', ai.tool, ai.live),
    title: '이 폴더에 대해 물어보세요',
    ask: '이 폴더에 대해 질문하기',
    hint: '폴더를 읽고 설명하거나 일지 쓰기를 돕습니다. 파일을 고치거나 실행하지 않습니다.',
    terms: '도우미는 고른 폴더와 저장된 일지를 읽을 수 있습니다. 읽은 내용과 열어 둔 날짜는 고른 도구의 AI 서비스(보통 Anthropic, OpenAI, Google)로 전송됩니다.',
    starters,
  });
}
async function loadAI() {
  if (app.demo || app.localOnly || !prefs.folders?.length) return;
  if (!prefs.folders.some((f) => f.id === ai.folder)) {
    ai.folder = (prefs.folders.find((f) => draft.projects.includes(f.project)) || prefs.folders[0]).id;
    ai.tool = undefined;
  }
  const folder = ai.folder;
  try {
    const info = await api('assistant', { id: folder });
    if (folder !== ai.folder) return;
    ai.info = info;
    // While an answer is on its way, the stored conversation already ends with the question.
    ai.tool = [ai.tool, info.tool].find((t) => info.tools[t]) || toolOf(info);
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
  let sent = false;
  try {
    await saveNow(); // the tool reads the journal as it is stored
    sent = true;
    add(await askTool({ folder, ...askedAs('ask', ai.tool), text }, live, () => folder === ai.folder && drawAnswer('ai', live)));
  } catch (e) {
    if (!sent || e.unsent) {
      ai.input = [text, ai.input].filter(Boolean).join('\n'); // the next question can be begun meanwhile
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
  if (e.target.matches('.aiForm, .aiBar')) return e.target.closest('.aiForm').querySelector('textarea').focus();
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
    case 'copy':
      copyText(aiChosen(b, ai.info.messages[v].text));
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
  if (e.target.matches('.pop:not(.ownerPick) select')) e.target.parentNode.firstChild.textContent = e.target.selectedOptions[0].text;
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
  if (e.target.matches('.aiForm textarea')) fitForm(e.target.closest('.aiForm'));
});
document.addEventListener('keydown', (e) => {
  // The Enter that ends Hangul composition must not send.
  if (!e.target.matches('.aiForm textarea') || e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  e.target.closest('.aiForm').querySelector('[data-ai=send]')?.click();
});
