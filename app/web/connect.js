'use strict';
let restoreFile,
  restoreRev,
  proposal = null,
  outgoing;
function input(id, t, value = '', placeholder = '', type = 'text') {
  return `<label class="control">${t}<input class="txt" id="${id}" type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"></label>`;
}
function info(n, title, desc, a, v, extra = '') {
  return `<button class="menuitem integration" ${attrs(a, v)}>${ic(n, 18)}<span class="grow"><b>${esc(title)}</b><small>${esc(desc)}</small></span>${extra}${ic('chevron-right', 16)}</button>`;
}
// Settings are groups of rows: a name on the left, what can be done on the right.
const line = (name, tools = '', about = '') =>
  `<div class="line"><div class="grow"><b>${name}</b>${about ? `<small>${about}</small>` : ''}</div>${tools}</div>`;
const lineTools = (...tools) => `<div class="line">${tools.join('')}</div>`;
const lineSwitch = (id, name, on, about = '') =>
  `<label class="line"><span class="grow"><b>${name}</b>${about ? `<small>${about}</small>` : ''}</span><input type="checkbox" class="switch" id="${id}" ${on ? 'checked' : ''}></label>`;
function group(title, state, rows, note = '', id = '') {
  return `<section class="group" ${id && `id="${id}"`}><div class="row groupHead"><h2>${title}</h2><span class="muted sm">${state}</span></div><div class="rows">${rows}</div>${note ? `<p class="hint">${note}</p>` : ''}</section>`;
}
function importMenu(button) {
  menu(
    button,
    '가져오기 · ' + short(selected),
    `<div class="stack">
 ${info('inbox', '받은 초안', 'Codex·Claude Code의 작업 요약', 'inbox', '', items.length ? `<span class="tag">${items.length}</span>` : '')}
 ${info('server', '서버에서 초안 받기', '원격 서버에 남긴 작업 요약', 'pullbox')}</div><div class="stack">
 ${info('file-text', 'Notion 페이지', '페이지 본문에서 필요한 부분만 추가', 'notion')}
 ${info('git-branch', 'Git 커밋', '이날의 커밋 제목', 'git')}
 ${info('terminal', 'SSH 파일', '서버의 파일을 첨부하거나 내용만 가져오기', 'ssh')}
 ${info('messages-square', '작업 기록 파일', '대화 기록(JSONL), Markdown, TXT', 'textfile')}</div>`,
    btn('외부 연동 설정', 'view', 'settings', 'tiny', 'connect'),
    'broad',
  );
}
// A service is one row that says how it stands, with its settings below once it is opened.
const servicesOpen = new Set();
function service(id, name, title, state, rows, note = '') {
  return `<details class="service" id="${id}" ${servicesOpen.has(id) ? 'open' : ''}><summary>${ic(name, 18)}<b class="grow">${title}</b><span class="muted sm truncate">${state}</span>${ic('chevron-right', 14)}</summary><div class="serviceBody">${rows}${note ? `<p class="hint">${note}</p>` : ''}</div></details>`;
}
document.addEventListener('toggle', (e) => e.target.matches('.service') && servicesOpen[e.target.open ? 'add' : 'delete'](e.target.id), true);
// Beside a docked sidebar, which has the same list, the tabs are out of sight.
const settingsPage = (html) =>
  ($('#main').innerHTML = `<div class="settings">${segment(
    'view',
    settingsTabs.map((v) => [v, '', tabs[v][1]]),
    view,
  )}${html}</div>`);
const lockGroup = () =>
  group(
    '잠금',
    '',
    line(
      app.localOnly ? '잠겨 있음' : '잠금 해제됨',
      btn(app.localOnly ? '잠금 해제' : '모두 잠그기', 'lockBox', app.localOnly ? 'lock-open' : 'lock', app.localOnly ? 'soft' : 'tiny'),
      app.localOnly
        ? '논문 질문과 번역, 연구 도우미, Notion, Slack, SSH 서버를 쓰려면 잠금을 푸세요.'
        : '논문 질문과 번역, 연구 도우미를 쓰거나 아래 서비스로 보낼 때만 내용이 나갑니다.',
    ),
    '모두 선택 사항입니다. 공동 공간과 내 기기끼리 동기화는 잠가도 계속됩니다.',
  );
function generalView() {
  const title = (icon, text) => `${ic(icon, 17)}<span>${text}</span>`;
  settingsPage(`<div class="generalSettings">
    <header class="generalIntro"><span class="generalIcon">${ic('settings', 23)}</span><div><h2>일반</h2><p class="hint">목차표와 화면, 저장 위치, 업데이트</p></div></header>` +
    group(title('list-tree', '목차표'), '',
      line('목차표 열기', `<div class="segment outlineOpening" role="group" aria-label="목차표 기본 열기">${[['window', '새 창'], ['inline', '현재 창']].map(([value, label]) => `<button type="button" data-outline-opening="${value}">${ic(value === 'window' ? 'app-window' : 'panel-left', 14)}${label}</button>`).join('')}</div>`, '‘현재 창’을 고르면 논문에서는 옆 패널에 열립니다.') +
      lineSwitch('outlineCompact', '촘촘하게 보기', looksNow().compact, '목차표의 글자와 간격을 줄입니다. 끄면 원래 설정으로 돌아갑니다.'),
      '일지나 목차표에서 <kbd>[[</kbd>를 입력해 프로젝트와 논문을 연결하세요.') +
    (scaleWindow ? group(title('monitor', '화면'), '', line('화면 크기', zoomer(), '이 창의 글자와 버튼 크기를 조절합니다.')) : '') +
    group(title('folder', '일지 저장'), '이 컴퓨터',
      `<div class="line"><div class="grow"><b>일지 폴더</b><small class="path">${esc(app.root)}</small></div><div class="generalButtons">${btn(showFolder[app.os] || '폴더 열기', 'showroot', '', 'tiny')}${app.demo ? '' : btn('옮기기', 'moveroot', '', 'tiny')}</div></div>`,
      '글과 첨부 파일을 함께 보관합니다. 어느 날짜에도 첨부되지 않은 파일은 이 폴더에서 지울 수 있습니다.') +
    group(title('refresh-cw', '업데이트'), '버전 ' + esc(app.version),
      app.demo ? line('데스크톱 앱에서 확인') :
        lineSwitch('updateCheck', '새 버전이 나오면 알리기', !prefs.noUpdateCheck, '앱을 열 때와 하루에 한 번 GitHub에서 확인합니다.') +
        (newer ? line(`${esc(newer.latest)} 버전이 나왔습니다`, updateButtons()) : line('새 버전 확인', btn('지금 확인', 'checkUpdate', '', 'tiny'))),
      '일지나 계정 정보는 보내지 않습니다. 설치는 직접 눌러야 시작합니다.') +
    `<details class="generalLicenses"><summary>오픈소스 라이선스</summary><p>${[['Pretendard.txt', 'Pretendard'], ['Lucide.txt', 'Lucide'], ['CodeMirror.txt', 'CodeMirror'], ['pdfjs.txt', 'PDF.js'], ['documents.txt', 'docx-preview·rhwp'], ['katex.txt', 'KaTeX'], ['go-webview2.txt', 'go-webview2'], ['golang.org-x-sys.txt', 'golang.org/x/sys']].map(([f, n]) => `<a href="${f}" target="_blank">${n}</a>`).join(' · ')}</p></details></div>`);
  const choices = [...document.querySelectorAll('[data-outline-opening]')];
  const show = () => choices.forEach((button) => {
    const on = !!prefs.outlineInline === (button.dataset.outlineOpening === 'inline');
    button.classList.toggle('current', on);
    button.setAttribute('aria-pressed', on);
  });
  show();
  for (const button of choices) button.onclick = async () => {
    const before = !!prefs.outlineInline;
    prefs.outlineInline = button.dataset.outlineOpening === 'inline';
    choices.forEach((choice) => choice.disabled = true);
    show();
    try {
      await savePrefs({ outlineInline: prefs.outlineInline });
    } catch (e) {
      prefs.outlineInline = before;
      toast(e.message, true);
    } finally {
      choices.forEach((choice) => choice.disabled = false);
      show();
    }
  };
  $('#outlineCompact').onchange = () => setLook('compact');
}
function modelsView() {
  const all = Object.keys(toolLabel),
    tools = all.filter((t) => app.demo || !toolState || toolState[t].found),
    missing = all.filter((t) => !tools.includes(t)).map((t) => toolLabel[t]);
  const how = (use) => howBox(use, toolOf({ tools: Object.fromEntries(tools.map((t) => [t, true])) }, use), tools);
  settingsPage(
    (app.localOnly ? lockGroup() : '') +
      (tools.length
        ? group('질문과 연구 도우미', '', how('ask'), '논문에 묻거나 연구 도우미와 대화할 때 씁니다.') +
          group('논문 번역', '', how('translate'), '한 쪽씩 번역할 때 씁니다. 가벼운 모델로도 잘되어 빠른 모델이 처음 값입니다.')
        : '') +
      `<p class="hint">${missing.length ? `${missing.join(', ')}를 찾지 못했습니다. 설치하고 터미널에서 로그인하면 여기에 나옵니다. ` : ''}‘기본’은 그 도구가 스스로 고르는 모델입니다. 추론 강도를 올리면 더 오래 생각하고 사용량도 늘어납니다. 질문란 아래 단추에서도 바꿀 수 있습니다.</p>`,
  );
  if (!toolState) loadTools();
}
function connectView() {
  settingsPage(`
 ${lockGroup()}
 <section class="group"><div class="row groupHead"><h2>연결</h2></div><div class="rows services">
 ${notionPanel()}
 ${slackPanel()}
 ${folderPanel()}
 ${service(
   'draftCard',
   'inbox',
   '작업 초안 받기',
   '',
   '<div id="commands"></div>' +
     lineSwitch('allowRead', '연결할 때 일지 읽기도 허용', false, '이미 연결했으면 ‘다시 연결’을 눌러야 바뀝니다.') +
     line('받은 초안', btn('서버에서 초안 받기', 'pullbox', '', 'tiny') + btn('열기', 'inbox', '', 'tiny'), items.length + '개'),
   'Codex나 Claude Code에 “오늘 한 작업을 Dayfolio에 제안해 줘”라고 요청하면 초안이 옵니다. 연결한 뒤에는 도구를 다시 여세요. 논문 질문과 번역, 연구 도우미는 연결하지 않아도 됩니다. 첨부 파일과 토큰은 도구에 전달하지 않습니다. 앱을 다른 폴더로 옮기면 다시 연결하세요.',
 )}
 </div></section>`);
  if (app.localOnly) {
    for (const id of ['#allowRead', '.settings [data-a=ssh]', '.settings [data-a=pullbox]']) $(id).disabled = true;
  }
  lockCards();
  drawCommands();
  $('#allowRead').onchange = drawCommands;
  loadTools();
  loadChannels();
}
function lockCards() {
  if (app.localOnly)
    $$('#notionCard :is(input,select,button:not([data-a=unlink],[data-a=mirrorOff])), #slackCard :is(input,select,button:not([data-a=unlink]))').forEach(
      (e) => (e.disabled = true),
    );
}
let toolState = null;
async function loadTools() {
  if (app.demo) return;
  try {
    toolState = await api('tools');
  } catch (e) {
    toast(e.message, true);
    return;
  }
  if ($('#commands')) drawCommands();
  if (view === 'models') modelsView();
}
function drawCommands() {
  const quoted = (s) => "'" + s.replaceAll("'", app.os === 'windows' ? "''" : "'\\''") + "'";
  const exe =
    quoted(app.exe) + ' mcp' + (app.home ? ' --home ' + quoted(app.home) : '') + ($('#allowRead').checked ? ' --read' : '');
  $('#commands').innerHTML = [
    ['codex', 'Codex CLI', 'codex mcp add dayfolio -- ' + exe],
    ['claude', 'Claude Code', 'claude mcp add --transport stdio --scope user dayfolio -- ' + exe],
  ]
    .map(([k, n, t]) => {
      const s = toolState?.[k],
        state = !s
          ? app.demo
            ? '데스크톱 앱에서 확인'
            : '확인하는 중…'
          : !s.found
            ? '명령을 찾지 못함 · 터미널에서 직접 실행하세요'
            : !s.added
              ? '연결 안 됨'
              : !s.current
                ? '다른 위치의 앱에 연결됨'
                : '연결됨' + (s.read ? ' · 일지 읽기 허용' : ''),
        buttons = s?.found
          ? btn(s.added ? '다시 연결' : '연결', 'toolAdd', '', 'tiny', k) +
            (s.added ? btn('연결 해제', 'toolRemove', '', 'tiny', k) : '')
          : '';
      return `<div class="line"><div class="grow"><b>${n}</b><small>${state}</small></div>${buttons}<details ${s && !s.found ? 'open' : ''}><summary class="hint">터미널 명령</summary><div class="row sm">직접 실행할 때 ${icon('copy', 'copycmd', '명령 복사')}</div><code class="command">${esc(t)}</code></details></div>`;
    })
    .join('');
  const added = Object.values(toolState || {}).filter((s) => s.added).length;
  $('#draftCard summary .muted').textContent = added ? `도구 ${added}개 연결됨` : toolState ? '연결 안 됨' : '';
}
function plainNote(l) {
  return l?.plain
    ? '이 컴퓨터의 보안 저장소를 쓸 수 없어 로그인 정보를 저장 폴더의 파일(본인만 읽기)에 보관합니다.'
    : '';
}
// Why a connection is not usable yet.
function linkNote(l) {
  if (l?.url)
    return line('브라우저에서 허용을 기다리는 중입니다', btn('주소 복사', 'copyLink', '', 'tiny', l.url), '브라우저가 열리지 않았거나 다른 브라우저를 쓰려면 주소를 복사해 붙여 넣으세요.');
  const t = l?.pending
    ? '연결하는 중입니다. 창을 닫지 마세요.'
    : l?.error
      ? l.error
      : l?.expired
        ? '로그인이 만료되었습니다. 다시 연결해 주세요.'
        : '';
  return t ? `<div class="line" role="status"><b>${esc(t)}</b></div>` : '';
}
const signedIn = (l) => l?.method === 'oauth' && !l.expired;
// The journal kept in a database of the picked page, both ways.
function mirrorRows(l) {
  const m = app.mirror || {},
    // Two computers that both write to Notion would make two rows of a day.
    one = app.sync?.on
      ? line('한 컴퓨터에서만 켜세요', '', '‘내 기기끼리 동기화’를 쓰면 다른 컴퓨터의 글은 동기화를 거쳐 Notion에 갑니다.')
      : '';
  if (!m.on)
    return (
      (m.note ? line('일지 동기화 꺼짐', '', esc(m.note)) : '') +
      (signedIn(l)
        ? line(
            '일지 동기화',
            btn('이 페이지와 연구 일지 동기화', 'mirrorAsk', '', 'primary tiny'),
            '고른 페이지에 데이터베이스를 만들고 하루를 한 줄씩 둡니다.',
          ) + one
        : '')
    );
  const last = m.last
      ? new Date(m.last).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' }) + '에 동기화했습니다.'
      : '아직 동기화하지 못했습니다.',
    open = m.url?.startsWith('https://')
      ? ` <a target="_blank" rel="noopener" href="${esc(m.url)}">Notion에서 열기</a>`
      : '';
  return (
    line(
      '일지 동기화 켜짐',
      btn('끄기', 'mirrorOff', '', 'tiny') + btn('지금 동기화', 'mirrorNow', '', 'tiny'),
      (m.busy ? '동기화하는 중입니다.' : last) + open,
    ) +
    (m.error ? line('동기화하지 못했습니다', '', esc(m.error)) : '') +
    (m.note ? line('일부를 쓰지 않았습니다', '', esc(m.note)) : '') +
    one
  );
}
function applyMirror(m) {
  if (!m || JSON.stringify(m) === JSON.stringify(app.mirror)) return;
  app.mirror = m;
  drawSide();
  if (!$('#overlay .modal') && !document.activeElement?.matches('#notionCard input')) redraw('notion');
}
// Rows may have been written in Notion while this window was in the background.
function lookAtNotion() {
  if (app?.mirror?.on && !app.localOnly && !document.hidden) api('notion-sync', { op: 'look' }).catch(() => {});
}
window.addEventListener('focus', lookAtNotion);
document.addEventListener('visibilitychange', lookAtNotion);
function notionPanel() {
  const l = app.links?.notion || {},
    panel = (rows, note) => service('notionCard', 'notebook-text', 'Notion', esc(notionLabel()), rows, [note, plainNote(l)].filter(Boolean).join(' '));
  if (signedIn(l))
    return panel(
      line(
        '고른 페이지',
        btn('페이지 고르기', 'notionPages', '', 'tiny'),
        esc(l.page && l.page === prefs.notion ? l.pageTitle : prefs.notion || '없음'),
      ) +
        mirrorRows(l) +
        lineTools(btn('본문 가져오기', 'notion', '', 'tiny'), btn('연결 해제', 'unlink', '', 'tiny', 'notion')),
      '페이지를 골라 본문을 가져오거나, 그 아래에 일지를 새 페이지로 만듭니다.',
    );
  return panel(
    line(
      'Notion 계정',
      (app.hasToken ? btn('가져오기', 'notion', '', 'tiny') + btn('연결 해제', 'unlink', '', 'tiny', 'notion') : '') +
        btn(l.pending ? '브라우저 다시 열기' : 'Notion 연결', 'link', '', 'tiny', 'notion'),
      '브라우저에서 허용하면 끝입니다.',
    ) +
      linkNote(l) +
      mirrorRows(l) +
      `<div class="line"><details ${l.method === 'token' ? 'open' : ''}><summary class="sm">직접 토큰 입력</summary><div class="col"><p class="hint">Notion에서 <a target="_blank" rel="noopener" href="https://www.notion.so/my-integrations">내부 연결</a>을 만들고 사용할 페이지에 연결을 추가하세요. 토큰으로는 가져오기와 새 페이지 내보내기만 됩니다. 일지 동기화는 ‘Notion 연결’이 필요합니다.</p>
 ${notionInputs()}<div class="flex wrap">${btn('설정 저장', 'saveNotion', '', 'tiny')}${btn('연결 확인', 'testNotion', '', 'tiny')}</div></div></details></div>`,
  );
}
function pagePicker() {
  return `${input('npSearch', '페이지 제목으로 찾기', '', '예) 연구 노트')}<div>${btn('찾기', 'notionFind', 'search', 'soft')}</div><div class="stack" id="npResults"></div>`;
}
function redraw(service) {
  const card = $('#' + service + 'Card');
  if (!card) return;
  if (card.contains(picker?.list)) closePicker(); // what is chosen in it would be lost
  card.outerHTML = { notion: notionPanel, slack: slackPanel, google: syncPanel }[service]();
  lockCards();
}
// The sign-in finishes in the browser, and the app then tells every window.
function applyLinks(v) {
  for (const service of ['notion', 'slack', 'google']) {
    const before = app.links?.[service],
      after = v.links[service],
      changed =
        JSON.stringify(before) !== JSON.stringify(after) ||
        (service === 'slack' && v.slack && JSON.stringify(app.slack) !== JSON.stringify(v.slack));
    if (!changed) continue;
    app.links = { ...app.links, ...v.links, [service]: after };
    if (service === 'slack') {
      if (v.slack) app.slack = v.slack;
      slackChannels = null;
    } else if (service === 'notion') app.hasToken = after.method !== '' && !after.expired;
    if (before?.pending && !after.pending && (after.error || after.method))
      toast(after.error || { notion: 'Notion', slack: 'Slack', google: 'Google' }[service] + '에 연결했습니다.', !!after.error);
    redraw(service);
    if (service === 'slack') loadChannels();
  }
}
async function syncLinks() {
  try {
    const v = await api('inbox');
    if (app && v.links) applyLinks(v);
    if (app) applyMirror(v.mirror);
  } catch {
    // The open connection reports a lost app.
  }
}
function value(id) {
  return $(id)?.value?.trim() || '';
}
function notionInputs(inModal = false, page = prefs.notion) {
  return (
    input(
      inModal ? 'npDialog' : 'np',
      'Notion 페이지 링크 또는 ID',
      page,
      'https://www.notion.so/…',
    ) +
    input(
      inModal ? 'ntDialog' : 'nt',
      '연결 토큰',
      '',
      app.hasToken ? '현재 토큰 사용' : '토큰 입력',
      'password',
    )
  );
}
let prefsSent = Promise.resolve();
// One after another, so that the last choice is the one that stays.
async function savePrefs(p, t = '', forget = false) {
  const sent = (prefsSent = prefsSent.catch(() => {}).then(() => api('prefs', { prefs: p, token: t, forget }))),
    r = await sent;
  // Something else was changed meanwhile, which this answer does not know.
  if (sent === prefsSent) prefs = r.settings;
  app.hasToken = r.hasToken;
  showPills();
}
function notionBox(out = false, carry = {}) {
  const t = out ? 'Notion에 새 페이지 만들기' : 'Notion 페이지 가져오기',
    l = app.links?.notion,
    account = signedIn(l),
    page = carry.page || prefs.notion;
  modal(
    t,
    `<div class="col"><p class="detail">${out ? '고른 페이지 아래에 새 하위 페이지를 만듭니다. 텍스트와 파일명만 전송하며 첨부 원본은 보내지 않습니다.' : account ? '페이지를 고르면 본문을 확인한 뒤 일지에 추가할 수 있습니다.' : '먼저 이 페이지에 Notion 연결을 추가하세요. 본문을 확인한 뒤 일지에 추가할 수 있습니다.'}</p>${
      account
        ? `<input type="hidden" id="npDialog" value="${esc(page)}"><p class="sm">고른 페이지 · <b id="npChosen">${esc(page && page === l.page ? l.pageTitle : page || '없음')}</b></p>${pagePicker()}`
        : notionInputs(true, page)
    }${out ? input('notionTitle', '새 페이지 제목', outgoing.title) + `<label class="control">전송할 본문<textarea class="txt preview" id="notionContent">${esc(outgoing.text)}</textarea></label>` : ''}</div>`,
    btn('취소', 'close') +
      btn(
        out ? '새 페이지 만들기' : '본문 가져오기',
        out ? 'notionpost' : 'notionget',
        out ? 'send' : 'download',
        'primary',
      ),
  );
  if (carry.token) {
    $('#overlay #ntDialog').value = carry.token;
    $('#nt').value = '';
  }
}
// Research folders: what the assistant reads, and where commits and server files come from.
const folderPlace = (f) => (f.host ? f.host : '이 컴퓨터') + ' · ' + f.path;
function folderPanel() {
  return service(
    'folderCard',
    'folder-open',
    '연구 폴더',
    prefs.folders?.length ? prefs.folders.length + '개' : '없음',
    (prefs.folders || [])
      .map((f) =>
        line(
          esc(f.name),
          btn('고치기', 'folderEdit', '', 'tiny', f.id) + btn('빼기', 'folderDrop', '', 'tiny', f.id),
          esc([folderPlace(f), project(f.project)?.name].filter(Boolean).join(' · ')),
        ),
      )
      .join('') +
      lineTools(
        btn('폴더 추가', 'folderEdit', 'plus', 'tiny'),
        btn('Git 커밋', 'git', '', 'tiny'),
        btn('SSH 파일', 'ssh', '', 'tiny'),
        btn('작업 기록 파일', 'textfile', '', 'tiny'),
      ),
    '연구 도우미, Git 커밋, SSH 파일에 씁니다. 서버는 터미널에서 <b>ssh 서버이름</b>으로 비밀번호 없이 접속되어야 합니다. 커밋 제목과 대화 기록(JSONL)의 답변은 일지에 넣기 전에 고칠 수 있습니다.',
  );
}
async function folderBox(id) {
  const f = (prefs.folders || []).find((x) => x.id === id) || { host: '', path: '', name: '', project: '' },
    hosts = app.demo ? [] : (await api('ssh-hosts')).hosts;
  modal(
    id ? '연구 폴더 고치기' : '연구 폴더 추가',
    `<div class="col">${input('folderName', '이름', f.name, '비우면 폴더 이름')}
 ${input('folderHost', 'SSH 서버 (이 컴퓨터의 폴더면 비움)', f.host, '예) lab-server')}
 ${input('folderPath', '폴더 경로', f.path, app.os === 'windows' ? 'C:\\Users\\Researcher\\repo' : '~/projects/research')}
 <label class="control">프로젝트<select id="folderProject" class="txt"><option value="">정하지 않음</option>${projectOptions(f.project, taggable())}</select></label>
 <p class="hint">서버는 Linux와 macOS만 지원합니다. 서버에 설치할 것은 없습니다.</p></div>`,
    btn('취소', 'close') + btn('저장', 'folderSave', '', 'primary', id),
  );
  if (app.demo) return;
  const host = $('#folderHost'),
    path = $('#folderPath');
  suggest(host, (typed) => {
    const part = typed ? host.value.trim().toLowerCase() : '';
    showSuggestions(
      host,
      hosts
        .filter((h) => h.toLowerCase().includes(part))
        .map((h) => ({
          icon: 'server',
          text: h,
          pick: () => {
            host.value = h;
            path.focus();
          },
        })),
    );
  });
  suggestFolders(path, () => host.value.trim());
}
// The folders under what is typed in a path field, on the server host() names or on this computer.
function suggestFolders(field, host) {
  const seen = new Map(); // answers last as long as the dialog
  // A Mac can give a Hangul name in separate letters, which typed syllables would not match.
  const plain = (s) => s.normalize('NFC').toLowerCase();
  let shown = ''; // the folder the list is of
  const draw = (typed) => {
    const server = host(),
      value = field.value === '~' ? '~/' : field.value,
      windows = !server && app.os === 'windows',
      end = Math.max(value.lastIndexOf('/'), windows ? value.lastIndexOf('\\') : -1) + 1,
      base = value.slice(0, end),
      part = typed ? plain(value.slice(end)) : '',
      key = server + '\n' + base;
    let answer = seen.get(key);
    shown = key;
    // A failure is asked again when the field is entered anew.
    if (!answer || (answer.error && picker?.list !== field)) {
      seen.set(key, (answer = {}));
      api('folders', { host: server, path: base })
        .then(
          (r) => (answer.data = r),
          (e) => (answer.error = e.message),
        )
        // Only a list that is still open and still of this folder is filled, with what the field says by now.
        .then(() => picker?.list === field && shown === key && draw(typed || field.value !== value));
    }
    const { data, error } = answer;
    if (error) return showSuggestions(field, [], esc(error));
    if (!data) {
      const what = (server ? server + '의 ' : '') + '폴더를 불러오는 중';
      return showSuggestions(field, [], `<span class="waiting">${ic('loader-circle', 15)}${esc(what)}</span>`);
    }
    const go = (to) => {
      field.value = to;
      draw(false);
    };
    const { sep, path } = data,
      inside = path.endsWith(sep) ? path : path + sep,
      names = data.folders.filter((n) => plain(n).startsWith(part) && (part.startsWith('.') || !n.startsWith('.'))),
      rows = names.map((n) => ({ icon: 'folder', text: n, pick: () => go((base || inside) + n + sep) }));
    // Up keeps the way the path was written, as long as that names the folder above.
    const written = base.replace(windows ? /[\\/]+$/ : /\/+$/, ''),
      last = written.split(windows ? /[\\/]/ : '/').at(-1),
      above = !['', '~', '.', '..'].includes(last) && written.slice(0, -last.length),
      parent = above || path.slice(0, path.lastIndexOf(sep) + 1);
    if (!part && !/^([A-Za-z]:)?[\\/]$/.test(inside)) rows.unshift({ icon: 'chevron-left', text: '상위 폴더', pick: () => go(parent) });
    const note = !names.length ? (part ? '맞는 폴더가 없습니다' : '하위 폴더가 없습니다') : data.more ? '폴더가 많아 일부만 보입니다' : '';
    showSuggestions(field, rows, note);
  };
  suggest(field, draw);
}
async function saveFolders(folders) {
  await savePrefs({ folders });
  closeModal();
  ai.info = null;
  render();
}
const chosenFolder = () => (prefs.folders || []).find((f) => f.id === value('#pick'));
function folderPick(list) {
  const day = list.find((f) => draft.projects.includes(f.project)) || list[0];
  return `<label class="control">연구 폴더<select id="pick" class="txt">${list.map((f) => `<option value="${f.id}" ${f === day ? 'selected' : ''}>${esc(f.name + ' · ' + (f.host || '이 컴퓨터'))}</option>`).join('')}</select></label>`;
}
function gitBox() {
  const list = prefs.folders || [];
  modal(
    'Git 기록 · ' + long(selected),
    list.length
      ? `<div class="col">${folderPick(list)}<p class="hint">현재 브랜치에서 최대 250건을 찾습니다.</p></div>`
      : empty('연구 폴더가 없습니다', 'Git 저장소 폴더를 먼저 추가하세요.'),
    btn('취소', 'close') +
      (list.length ? btn('커밋 가져오기', 'fetchgit', 'git-branch', 'primary') : btn('폴더 추가', 'folderEdit', 'plus', 'primary')),
  );
}
function sshBox() {
  const list = (prefs.folders || []).filter((f) => f.host);
  modal(
    'SSH 파일 가져오기',
    list.length
      ? `<div class="col">${folderPick(list)}${input('path', '파일 경로', '', '예) results/notes.md')}
 <label class="control">첨부 분류<select id="rk" class="txt"><option value="">자동 분류</option>${kindOptions()}</select></label>
 <p class="hint">경로는 연구 폴더 기준이며, /나 ~/로 시작하면 그대로 씁니다. 텍스트와 JSONL 미리보기는 12 MB, 원본 파일 첨부는 128 MB까지 지원합니다.</p></div>`
      : empty('서버의 연구 폴더가 없습니다', 'SSH 서버의 폴더를 먼저 추가하세요.'),
    btn('취소', 'close') +
      (list.length
        ? btn('텍스트 확인', 'fetchremote', 'file-text') + btn('원본 첨부', 'attachremote', 'paperclip', 'primary')
        : btn('폴더 추가', 'folderEdit', 'plus', 'primary')),
  );
}
// The server and full path of the file named in the SSH dialog.
function remoteFile() {
  const f = chosenFolder(),
    path = value('#path');
  return { host: f.host, path: /^[~/]/.test(path) || !path ? path : f.path.replace(/\/+$/, '') + '/' + path };
}
function decodeLog(text, name) {
  if (!/\.jsonl$/i.test(name)) return text;
  let blocks = [],
    seen = new Set();
  for (const line of text.split('\n')) {
    let x;
    try {
      x = JSON.parse(line);
    } catch {
      continue;
    }
    let p = x.payload || x.message || x;
    let stamp = x.timestamp || p.timestamp;
    if (stamp && iso(new Date(stamp)) !== selected) continue;
    let str = '';
    if (x.type === 'event_msg' && p.type === 'agent_message' && (!p.phase || p.phase === 'final_answer'))
      str = p.message;
    else if (
      (x.type === 'assistant' || x.type === 'response_item' || p.role === 'assistant') &&
      p.role === 'assistant' &&
      (!p.phase || p.phase === 'final_answer')
    ) {
      str = Array.isArray(p.content)
        ? p.content
            .filter((z) => ['output_text', 'text'].includes(z.type))
            .map((z) => z.text)
            .join('\n')
        : p.content;
    }
    if (typeof str === 'string' && str.trim() && !seen.has(str.trim())) {
      blocks.push(str.trim());
      seen.add(str.trim());
    }
  }
  return blocks.join('\n\n');
}
async function importTextFiles(fs) {
  const arr = [];
  for (const f of fs) {
    if (f.size > 32 * 1024 * 1024) throw Error('로그 파일은 개당 32 MB까지 읽을 수 있습니다.');
    let s = decodeLog(await f.text(), f.name);
    if (s) arr.push(s);
  }
  preview({ source: '작업 기록', text: arr.join('\n\n') });
}
function preview(p) {
  if (p.text?.trim() && p.url && /^https:\/\/([a-z0-9-]+\.)*notion\.(so|site|com)\//i.test(p.url) && !p.text?.includes(p.url)) p = { ...p, text: p.text + '\n\n[Notion 원문 ↗](' + p.url + ')' };
  if (!p.text?.trim()) {
    toast('선택한 날짜에 가져올 텍스트가 없습니다.', true);
    return;
  }
  proposal = p;
  let d = p.date || selected,
    match = taggable().find((z) => p.projectID ? z.id === p.projectID : z.name.toLowerCase() === p.project?.toLowerCase());
  modal(
    '일지에 추가할 내용 확인',
    `<div class="col"><div class="row wrap"><span class="tag">${esc(p.source)}</span><span class="muted sm">기존 기록 아래에 추가됩니다.</span></div>
 ${p.truncated ? '<p class="danger sm">일부 내용만 읽었습니다. 원문에서 빠진 내용을 확인하세요.</p>' : ''}
 <div class="flex gap12 wrap">${input('dest', '기록 날짜', d, '', 'date')}<label class="control grow">프로젝트<select id="destProject" class="txt"><option value="">기존 분류 유지</option>${projectOptions(p.projectID ?? match?.id ?? filterTag(), taggable())}</select></label></div>
 <label class="control">${esc(titleFor('work'))}<textarea class="txt preview" id="addText">${esc(p.text)}</textarea></label>
 <label class="control">${esc(titleFor('learn'))}<textarea rows="2" class="txt" id="addLearn">${esc(p.learn)}</textarea></label>
 <label class="control">다음 할 일<textarea rows="2" class="txt" id="addTasks" placeholder="한 줄에 하나씩 입력">${esc((p.next || []).join('\n'))}</textarea></label></div>`,
    btn('취소', 'close') + btn('일지에 추가', 'accept', 'plus', 'primary'),
  );
}
function inboxBox() {
  modal(
    '받은 초안',
    items.length
      ? `<div class="stack">${items.map((p) => `<div class="flex"><button class="menuitem grow" ${attrs('review', p.id)}><span class="grow"><span class="flex sm">${esc(p.date)}<span class="tag">${esc(p.source)}</span>${esc(p.project)}</span><span class="truncate">${esc(p.text.slice(0, 160))}</span></span></button>${icon('trash-2', 'discard', '초안 삭제', p.id)}</div>`).join('')}</div>`
      : empty(
          '새 초안이 없습니다',
          'Codex나 Claude Code에 요약을 부탁하면 여기로 옵니다.',
        ),
    btn('외부 연동 설정', 'view', 'settings', 'soft', 'connect'),
  );
}
const showFolder = { darwin: 'Finder에서 보기', windows: '탐색기에서 보기' };
function backupView() {
  const fieldLine = (...a) => `<div class="line">${input(...a)}</div>`;
  settingsPage(`
 ${syncPanel()}
 ${group(
   '백업',
   esc(prefs.last ? '최근 ' + prefs.last : '아직 백업하지 않았습니다'),
   fieldLine('localBackup', '백업 폴더', prefs.backup) +
     lineTools(btn('백업 만들기', 'savelocal', '', 'primary tiny'), btn('백업 폴더 보기', 'showbackup', '', 'tiny')) +
     fieldLine('serverBackup', 'SSH 서버', prefs.server, '예) lab-server') +
     fieldLine('folderBackup', '서버 폴더', prefs.remote, '예) backups (이미 있는 폴더)') +
     lineTools(btn('백업하고 서버에도 전송', 'askserver', '', 'tiny')),
   '컴퓨터가 고장 나도 복원할 수 있게 외장 드라이브 같은 다른 저장 장치를 고르세요. 백업 ZIP은 암호화되지 않으며, 공동 공간의 글과 자료는 들어 있지 않습니다.',
 )}
 ${group(
   '복원',
   '',
   line('백업 ZIP에서 복원', btn('ZIP 선택', 'restore', '', 'tiny'), '지금 있는 일지와 프로젝트를 백업의 내용으로 바꿉니다.'),
   `바꾸기 전에 현재 기록을 자동으로 백업합니다. 연동 설정과 받은 초안은 바뀌지 않습니다.${app.sync?.on ? ' 동기화는 꺼집니다.' : ''}`,
 )}`);
}
// The page of the keys. A key is a button that waits for the next one that is pressed.
let recording = null; // the button that waits
const keyFace = (id) => (keyFor(id) ? keyParts(keyFor(id)).map((k) => `<kbd>${k}</kbd>`).join('') : '<span class="muted">없음</span>');
const keyName = (id) => shortcuts.find((s) => s[0] === id)[1];
const keyLabel = (id) => `${keyName(id)}, ${keyText(id) || '단축키 없음'}. 눌러서 바꾸기`;
function keysView() {
  settingsPage(`<div class="keyHead row"><p class="hint grow">키를 눌러 바꿉니다. Esc는 취소, Backspace는 비우기예요.</p><button class="btn tiny" id="keysReset">모두 기본값으로</button></div>
 <div id="keyList" class="keyList"></div><div id="keySays" class="unseen" role="status"></div>`);
  drawKeys();
}
function drawKeys() {
  recording = null;
  $('#keysReset').disabled = !Object.keys(prefs.keys || {}).length;
  $('#keyList').innerHTML = shortcutGroups
    .map(([title, list]) =>
      group(
        title,
        '',
        list
          .map(([id, name, usual]) =>
            line(
              name,
              `${keyFor(id) === usual ? '' : `<button class="icon small keyBack" data-key="${id}" title="기본값으로" aria-label="${name} 기본값으로">${ic('rotate-ccw', 15)}</button>`}<button class="keyBtn" data-key="${id}" aria-label="${keyLabel(id)}">${keyFace(id)}</button>`,
            ),
          )
          .join(''),
        title === '논문에서 고른 문장' ? '논문의 글을 골라 막대가 나온 동안에 듭니다.' : '',
      ),
    )
    .join('');
}
// What a key may not be, and why.
function keyRefused(keys, id) {
  const all = keys.split(' '),
    key = all.at(-1),
    mod = all.includes('mod');
  if (/^(Tab|Enter|NumpadEnter)$/.test(key)) return '옮겨 다니고 확인하는 키예요.';
  if (/^F\d+$/.test(key)) return '시스템이 쓰는 기능 키예요.';
  if (!/^(.|Arrow\w+)$/.test(key)) return '단축키로 쓸 수 없는 키예요.';
  if (/^mod ([ACVXZYQWHM]|shift [ZVQ345]|alt [HM])$/.test(keys)) return '편집이나 시스템이 쓰는 키예요.';
  if (keys === 'mod B' && id === 'sidebar') return;
  if (/^mod ([BI[\]F]|P)$/.test(keys)) return '글쓰기, 찾기, 가져오기, 인쇄에 쓰는 키예요.';
  if (key.startsWith('Arrow') && (mod ? !all.includes('alt') : !all.includes('shift'))) return '커서와 화면을 옮기는 키예요.';
  if (key.startsWith('Arrow') && !mod && id.startsWith('sel:')) return '고른 범위를 넓히는 키예요.';
}
const keySay = (text) => ($('#keySays').textContent = text);
// A line under a row, for a refusal or for a key that is taken.
function keyNote(id, html) {
  $('#keyList .keyNote')?.remove();
  $(`#keyList .keyBtn[data-key="${id}"]`).parentElement.insertAdjacentHTML('beforeend', `<div class="keyNote">${html}</div>`);
  keySay($('#keyList .keyNote > span').textContent);
}
function stopRecording() {
  const b = recording;
  if (!b) return;
  recording = null;
  b.classList.remove('recording');
  b.innerHTML = keyFace(b.dataset.key);
  tellMenu();
}
// Saves the keys of these actions. Only what differs from the usual one is kept.
async function saveKeys(changes, focus) {
  const keys = changes ? { ...prefs.keys, ...changes } : {};
  for (const [id, , usual] of shortcuts) if (keys[id] === usual) delete keys[id];
  await savePrefs({ keys });
  tellMenu();
  header();
  if (view !== 'keys') return;
  drawKeys();
  if (focus) $(`#keyList .keyBtn[data-key="${focus}"]`).focus();
  keySay(changes ? `${keyName(focus)}, ${keyText(focus) || '단축키 없음'}` : '모두 기본값으로 되돌렸어요.');
}
// Gives an action a key. One that another action has is taken only when that is said.
function setKey(id, key) {
  const other = key && shortcuts.find(([x]) => x !== id && keyFor(x) === key);
  if (!other) return run(() => saveKeys({ [id]: key }, id));
  keyNote(id, `<span class="grow">${keyParts(key).join(' ')} 키는 ‘${other[1]}’에서 써요.</span><button class="btn tiny primary" data-give="${id}" data-from="${other[0]}" data-to="${esc(key)}">여기로 옮기기</button><button class="btn tiny keyNo" data-key="${id}">취소</button>`);
  $('#keyList [data-give]').focus();
}
addEventListener(
  'keydown',
  (e) => {
    if (!recording) return;
    if (!recording.isConnected) return stopRecording();
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.repeat || /^(Shift|Control|Alt|Meta|CapsLock|Lang)/.test(e.code)) return;
    const id = recording.dataset.key,
      key = keyOf(e);
    if (key === 'Escape') {
      stopRecording();
      return keySay('바꾸지 않았어요.');
    }
    const none = key === 'Backspace' || key === 'Delete',
      why = !none && (e.metaKey && e.ctrlKey ? 'Mac 메뉴가 쓰는 조합이에요.' : keyRefused(key, id));
    if (why) return keyNote(id, `<span class="grow">${why}</span>`);
    stopRecording();
    setKey(id, none ? '' : key);
  },
  true,
);
document.addEventListener('focusout', (e) => e.target === recording && stopRecording());
document.addEventListener('click', (e) => {
  const b = e.target.closest('#keysReset, .keyBtn, .keyBack, .keyNo, [data-give]');
  if (!b) return;
  const id = b.dataset.key;
  if (b.id === 'keysReset') run(() => saveKeys());
  else if (b.matches('.keyBack')) setKey(id, shortcuts.find((s) => s[0] === id)[2]);
  else if (b.dataset.give) run(() => saveKeys({ [b.dataset.give]: b.dataset.to, [b.dataset.from]: '' }, b.dataset.give));
  else if (b.matches('.keyNo')) {
    $('#keyList .keyNote').remove();
    $(`#keyList .keyBtn[data-key="${id}"]`).focus();
  } else {
    stopRecording();
    $('#keyList .keyNote')?.remove();
    recording = b;
    b.focus(); // Safari leaves a clicked button without it
    b.classList.add('recording');
    b.textContent = '새 단축키를 누르세요';
    keySay('새 단축키를 누르세요. Esc는 취소예요.');
    tellMenu(true);
  }
});
// The version that can be installed. The settings show it where it is looked for, all other pages in the bar.
let newer = null;
const updateButtons = () => `<a href="${esc(newer.page)}" target="_blank" rel="noopener">바뀐 점</a>${btn('업데이트', 'applyUpdate', '', 'primary tiny')}`;
async function checkUpdate(auto = false) {
  const r = await api('update', { auto });
  newer = r.available ? r : null;
  $('#updateBar').hidden = !newer;
  if (newer)
    $('#updateBar').innerHTML = `<span class="grow">Dayfolio ${esc(r.latest)} 버전이 나왔습니다. 지금은 ${esc(r.version)}입니다.</span>${updateButtons()}`;
  if (view === 'general') generalView();
  return r;
}
// Text that exists only in this window.
function unsent() {
  return (
    roomDrafts.size > 0 ||
    !!ai.input.trim() ||
    [...paperTalks.values()].some((P) => !P.info?.scanned && P.chats.some((c) => c.input.trim())) ||
    !!$('.drawModal') ||
    [...reportEdits.values()].some((r) => !r.taken) ||
    $$('#overlay :is(textarea, md-text), #overlay input:is([type=text], [type=url]):not(#npSearch)').some(
      (e) => e.value !== e.defaultValue,
    )
  );
}
function moveConfirm(r) {
  moveTo = r.path;
  modal(
    '일지 폴더를 옮길까요?',
    `<div class="col"><code class="command">${esc(r.dest)}</code><p class="detail">글, 첨부 파일, 설정을 모두 이 폴더로 복사해 확인한 뒤 앱을 다시 시작하고 지금 폴더는 지웁니다. 파일이 많으면 몇 분 걸릴 수 있습니다.</p></div>`,
    btn('취소', 'close') + btn('옮기기', 'moveGo', '', 'primary'),
    'compact',
  );
}
let moveTo;
// The new program on the same address, so this window only has to reload.
async function applyUpdate() {
  if (unsent())
    throw Error('공유하지 않은 초안, 보내지 않은 질문, 고친 보고서 중 남은 것이 있습니다. 보내거나 복사하고 지운 뒤 업데이트하세요.');
  const r = await api('update', { write: true });
  if (!r.restarting) {
    await checkUpdate();
    toast('이미 최신 버전입니다.');
    return;
  }
  await restarted((s) => s.version === r.version, '새 버전을 설치했습니다. 이 창을 닫고 Dayfolio를 다시 실행하세요.');
}
// Waits for the program that takes over, then loads its page.
async function restarted(ready, otherwise) {
  for (let i = 0; i < 60; i++) {
    await new Promise((done) => setTimeout(done, 500));
    try {
      if (!ready(await api('status'))) continue;
    } catch {
      continue;
    }
    locked = false;
    location.reload();
    return;
  }
  throw Error(otherwise);
}
async function connectActions(a, v, el) {
  switch (a) {
    case 'applyUpdate':
      await applyUpdate();
      break;
    case 'checkUpdate': {
      const r = await checkUpdate();
      $('#main :is([data-a=applyUpdate], [data-a=checkUpdate])')?.focus();
      if (!r.available) toast('최신 버전을 쓰고 있습니다.');
      break;
    }
    case 'import':
      importMenu(el);
      break;
    case 'moveroot': {
      const r = await api('folder', { op: 'choose' });
      if (r.dest) moveConfirm(r);
      else if (r.typed) {
        modal(
          '일지 폴더 옮기기',
          `<div class="col">${input('movePath', '옮길 곳의 전체 경로', '', app.os === 'windows' ? 'D:\\일지' : '/media/usb/일지')}<p class="hint">비어 있지 않은 폴더를 적으면 그 안에 Dayfolio 폴더를 만듭니다.</p></div>`,
          btn('취소', 'close') + btn('다음', 'moveCheck', '', 'primary'),
        );
        $('#movePath').focus();
      }
      break;
    }
    case 'moveCheck':
      moveConfirm(await api('folder', { op: 'check', path: value('#movePath') }));
      break;
    case 'moveGo': {
      if (unsent()) throw Error('공유하지 않은 초안, 보내지 않은 질문, 고친 보고서 중 남은 것이 있습니다. 보내거나 복사하고 지운 뒤 옮기세요.');
      $('.lock').innerHTML = `<div class="spinner">${ic('loader-circle', 20)}일지를 옮기고 있습니다.</div>`;
      const r = await api('folder', { op: 'move', path: moveTo });
      closeModal();
      await restarted((s) => s.root === r.dest, '일지를 옮겼습니다. 이 창을 닫고 Dayfolio를 다시 실행하세요.');
      break;
    }
    case 'showroot':
    case 'showbackup':
    case 'showdownloads':
      await api('show', { where: a.slice(4) });
      break;
    case 'inbox':
      items = (await api('inbox')).items;
      inboxBox();
      break;
    case 'pullbox':
      modal(
        '서버에서 초안 받기',
        `<div class="col">${input('pullhost', 'SSH 서버 이름 또는 user@host', (prefs.folders || []).find((f) => f.host)?.host || prefs.server, '예) lab-server')}${input('pulldate', '가져올 날짜', selected, '', 'date')}
 <p class="detail">고른 날짜의 초안만 가져옵니다. 이미 받은 초안은 건너뜁니다.</p>
 <details><summary>Linux 서버에서 한 번만 설정하기</summary>
 <p class="hint">서버의 홈 폴더에서 파일을 내려받고, 서버에서 쓰는 도구의 명령을 실행하세요. Python 3.8 이상이 필요합니다.</p>
 <code class="command">curl -fLO https://github.com/reo91004/dayfolio/releases/latest/download/dayfolio_remote.py</code>
 <code class="command">codex mcp add dayfolio -- python3 "$HOME/dayfolio_remote.py"</code>
 <code class="command">claude mcp add --transport stdio --scope user dayfolio -- python3 "$HOME/dayfolio_remote.py"</code>
 <p class="hint">도구를 다시 열어 Dayfolio에 오늘 한 일을 제안해 달라고 요청하세요. 제안은 서버의 ~/.local/share/dayfolio 안에 날짜별로 남습니다.</p></details></div>`,
        btn('취소', 'close') + btn('가져오기', 'pull', 'download', 'primary'),
      );
      break;
    case 'pull': {
      let r = await api('pull', { host: value('#pullhost'), date: value('#pulldate') });
      items = r.items;
      inboxBox();
      header();
      toast(r.added ? r.added + '건을 가져왔습니다.' : '새로 가져올 초안이 없습니다.');
      break;
    }
    case 'review':
      preview(items.find((p) => p.id === v));
      break;
    case 'discard':
      confirmBox(
        '초안 삭제',
        '받은 초안에서 지웁니다. 일지에는 추가되지 않습니다.',
        'dismiss',
        '삭제',
        v,
      );
      break;
    case 'dismiss':
      await api('dismiss', { id: v });
      items = items.filter((p) => p.id !== v);
      inboxBox();
      header();
      break;
    case 'accept': {
      const d = value('#dest');
      if (!/^\d{4}-\d\d-\d\d$/.test(d)) throw Error('날짜를 확인하세요.');
      let x = normalize(entry(d)),
        pr = value('#destProject'),
        t = value('#addText'),
        l = value('#addLearn'),
        next = value('#addTasks')
          .split('\n')
          .map((t) => t.trim())
          .filter(Boolean);
      if (!(t || l || next.length)) throw Error('추가할 내용이 없습니다.');
      if (pr && !x.projects.includes(pr)) x.projects.push(pr);
      if (t) x.work = [x.work, t].filter(Boolean).join('\n\n');
      if (l) x.learn = [x.learn, l].filter(Boolean).join('\n\n');
      x.tasks.push(...next.map((text) => ({ text, done: false })));
      state = (
        await api('save', { date: d, entry: x, base: normalize(entry(d)), accept: proposal.id || '' })
      ).state;
      items = items.filter((i) => i.id !== proposal.id);
      proposal = null;
      goDate(d);
      toast('일지에 추가했습니다.');
      break;
    }
    case 'mirrorAsk': {
      const l = app.links?.notion;
      if (!prefs.notion) throw Error('먼저 페이지를 골라 주세요.');
      confirmBox(
        '연구 일지를 Notion과 맞출까요?',
        `일지 ${writtenDays().length}일을 ‘${l?.page === prefs.notion ? l.pageTitle : '고른 페이지'}’ 안의 ‘Dayfolio 연구 일지’ 데이터베이스에 씁니다. 데이터베이스가 없으면 새로 만들고, 있으면 합칩니다. 그 밖의 Notion 내용은 고치지 않습니다.`,
        'mirrorOn',
        '동기화 시작',
        '',
        false,
      );
      break;
    }
    case 'mirrorOn':
    case 'mirrorOff':
    case 'mirrorNow': {
      const op = a.slice(6).toLowerCase(),
        r = await api('notion-sync', { op });
      if (op === 'on') closeModal();
      applyMirror(r.mirror);
      redraw('notion');
      if (op !== 'now') toast(op === 'on' ? '동기화를 켰습니다.' : '동기화를 껐습니다. 양쪽 글은 그대로 있습니다.');
      break;
    }
    case 'link':
      try {
        applyLinks(await api('connect', { where: v }));
      } catch (e) {
        // The browser may not have opened. The card then offers the address.
        await syncLinks();
        throw e;
      }
      break;
    case 'copyLink':
      await copyText(v);
      break;
    case 'unlink': {
      const r = await api('disconnect', { where: v });
      await syncLinks();
      toast(
        r.revoked
          ? '연결을 해제했습니다.'
          : '이 컴퓨터에서는 해제했습니다. 서비스의 설정에서도 Dayfolio를 제거해 주세요.',
      );
      break;
    }
    case 'toolAdd':
    case 'toolRemove':
      toolState = await api('tools', {
        op: a === 'toolAdd' ? 'add' : 'remove',
        where: v,
        write: $('#allowRead').checked,
      });
      drawCommands();
      toast(a === 'toolAdd' ? '연결했습니다. 도구를 다시 열어 주세요.' : '연결을 해제했습니다.');
      break;
    case 'dailyDraft':
      await dailyDraftBox();
      break;
    case 'notionPages':
      modal('Notion 페이지 고르기', `<div class="col">${pagePicker()}</div>`, btn('닫기', 'close'));
      $('#npSearch').focus();
      break;
    case 'notionFind': {
      const r = await api('notion-search', { text: value('#npSearch') });
      $('#npResults').innerHTML =
        r.pages.map((p) => info('file-text', p.title || '제목 없음', p.url, 'notionChoose', p.url)).join('') ||
        empty('찾은 페이지가 없습니다', '제목의 다른 단어로 찾아 보세요.');
      break;
    }
    case 'notionChoose': {
      if ($('#overlay #npDialog')) {
        $('#npDialog').value = v;
        $('#npChosen').textContent = el.querySelector('b').textContent;
        $('#npResults').replaceChildren();
        break;
      }
      const title = el.querySelector('b').textContent,
        r = await api('notion-pick', { page: v, title });
      prefs = r.settings;
      app.links = r.links;
      applyMirror(r.mirror);
      redraw('notion');
      if ($('#overlay #npDialog')) {
        $('#npDialog').value = v;
        $('#npChosen').textContent = title;
        $('#npResults').replaceChildren();
      } else closeModal();
      break;
    }
    case 'copycmd':
      await copyText(el.closest('.row').nextElementSibling.textContent);
      break;
    case 'notion':
      notionBox(false, { page: value('#np'), token: value('#nt') });
      break;
    case 'daynotion':
      outgoing = { title: selected + ' 연구 일지', text: dailyText(selected, 1, false) };
      notionBox(true);
      break;
    case 'reportnotion':
      outgoing = {
        title:
          reportStart + ' ~ ' + reportEnd + (reportKind === 'weekly' ? ' 주간 연구 미팅' : ' 연구 일지'),
        text: $('#reportText').value,
      };
      notionBox(true);
      break;
    case 'notionget':
    case 'notionpost': {
      let page = value('#overlay #npDialog'),
        token = value('#overlay #ntDialog'),
        write = a === 'notionpost';
      let r = await api('notion', {
        page,
        token,
        write,
        title: value('#notionTitle'),
        text: value('#notionContent'),
      });
      app.hasToken = true;
      notionVerified = write ? '' : page;
      if (write) {
        const link = /^https:\/\/([a-z0-9-]+\.)*notion\.(so|site|com)\//i.test(r.url)
          ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">새 페이지 열기 ↗</a>`
          : '';
        modal(
          'Notion에 저장했습니다.',
          link || '새 하위 페이지를 만들었습니다.',
          btn('확인', 'close', '', 'primary'),
          'compact',
        );
      } else preview({ ...r, source: 'Notion' });
      break;
    }
    case 'saveNotion': {
      await savePrefs({ notion: value('#np') }, value('#nt'));
      notionVerified = '';
      await syncLinks();
      redraw('notion');
      toast('설정을 저장했습니다.');
      break;
    }
    case 'folderEdit':
      await folderBox(v);
      break;
    case 'folderSave': {
      // The slash a chosen folder ends with is not saved; "/", "~/" and "C:\" stay.
      const path = value('#folderPath').replace(/(?<=[^\\/~:])[\\/]+$/, ''),
        f = {
          id: v || uid().replaceAll('-', ''),
          name: value('#folderName') || path.split(/[\\/]/).filter(Boolean).at(-1) || '',
          host: value('#folderHost'),
          path,
          project: value('#folderProject'),
        },
        list = prefs.folders || [];
      await saveFolders(v ? list.map((x) => (x.id === v ? f : x)) : [...list, f]);
      toast('연구 폴더를 저장했습니다.');
      break;
    }
    case 'folderDrop':
      confirmBox('연구 폴더 빼기', '목록에서만 뺍니다. 폴더의 파일은 그대로입니다.', 'folderGone', '빼기', v);
      break;
    case 'folderGone':
      await saveFolders(prefs.folders.filter((f) => f.id !== v));
      break;
    case 'git':
      gitBox();
      break;
    case 'fetchgit': {
      const f = chosenFolder(),
        r = await api('git', { date: selected, remote: !!f.host, host: f.host, path: f.path });
      preview({
        source: 'Git',
        text: r.text
          ? r.text
              .split('\n')
              .map((x) => '- ' + x)
              .join('\n')
          : '',
      });
      break;
    }
    case 'ssh':
      sshBox();
      break;
    case 'fetchremote': {
      const { host, path } = remoteFile();
      let r = await api('remote-read', { host, path });
      preview({ source: 'SSH', text: decodeLog(r.text, path) });
      break;
    }
    case 'attachremote': {
      const { host, path } = remoteFile();
      state = (
        await api('remote-file', {
          host,
          path,
          where: value('#rk') || guess(path),
          date: selected,
        })
      ).state;
      goDate(selected);
      toast('서버 파일을 첨부했습니다.');
      break;
    }

    case 'askserver':
      confirmBox(
        '백업 파일 전송',
        value('#serverBackup') +
          ' 서버의 ' +
          value('#folderBackup') +
          ' 폴더로 일지와 원본 파일이 포함된 ZIP을 전송합니다.',
        'saveserver',
        '전송',
        undefined,
        false,
      );
      break;
    case 'savelocal':
    case 'saveserver': {
      closeModal();
      const remote = a === 'saveserver';
      await savePrefs({
        backup: value('#localBackup'),
        remote: value('#folderBackup'),
        server: value('#serverBackup'),
      });
      try {
        let r = await api('backup', { remote });
        prefs = r.settings;
        toast(remote ? '서버에 백업했습니다.' : '백업했습니다.');
        if (r.damaged?.length)
          toast(`없거나 손상된 첨부 파일 ${r.damaged.length}개는 백업에서 빠졌습니다. ZIP의 ‘누락된 파일.txt’에서 이름을 확인하세요.`, true);
      } finally {
        prefs = (await api('status')).settings;
        backupView();
      }
      break;
    }

    case 'restoreok': {
      let r = await api('restore', {}, restoreFile, { rev: restoreRev });
      restoreFile = null;
      await reloadData();
      filter = '';
      goDate(dayNow());
      modal(
        '복원을 완료했습니다.',
        `<p>복원 직전 백업 위치</p><code class="command">${esc(r.rollback)}</code>${r.damaged?.length ? `<p>이전 일지의 파일 ${r.damaged.length}개는 없거나 손상되어 이 백업에서 첨부로 되살릴 수 없습니다. ZIP의 ‘누락된 파일.txt’에서 이름을 확인하세요.</p>` : ''}`,
        btn('확인', 'close', '', 'primary'),
      );
      break;
    }
  }
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'npSearch' && !e.isComposing) $('[data-a=notionFind]').click();
});
