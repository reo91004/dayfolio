'use strict';
let restoreFile,
  proposal = null,
  outgoing,
  remoteMode = false;
function input(id, t, value = '', placeholder = '', type = 'text') {
  return `<label class="control">${t}<input class="txt" id="${id}" type="${type}" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"></label>`;
}
function info(n, title, desc, a, v, extra = '') {
  return `<button class="menuitem integration" ${attrs(a, v)}>${ic(n, 18)}<span class="grow"><b>${esc(title)}</b><small>${esc(desc)}</small></span>${extra}${ic('chevron-right', 16)}</button>`;
}
function importMenu() {
  modal(
    '가져오기 · ' + short(selected),
    `<div class="stack">
 ${info('inbox', '받은 초안', 'Codex와 Claude Code가 보낸 작업 요약', 'inbox', '', items.length ? `<span class="tag">${items.length}</span>` : '')}
 ${info('server', '서버에 쌓인 초안', '원격 서버의 Codex와 Claude Code가 남긴 요약', 'pullbox')}
 ${info('file-text', 'Notion 페이지', '페이지 본문에서 필요한 부분만 추가', 'notion')}
 ${info('git-branch', 'Git 커밋', '이날의 커밋 제목', 'git')}
 ${info('terminal', 'SSH 파일', '서버의 파일을 첨부하거나 내용만 가져오기', 'ssh')}
 ${info('messages-square', '작업 기록 파일', 'Codex·Claude Code 대화 기록(JSONL), Markdown, TXT', 'textfile')}</div>`,
    btn('외부 연동 설정', 'view', 'settings', 'soft', 'connect'),
  );
}
function connectView() {
  $('#main').innerHTML =
    heading(
      '연동은 모두 선택 사항입니다. 연결하지 않아도 일지를 쓰는 데 지장이 없습니다.',
    ) +
    `<section class="card accessPanel"><div class="row wrap gap12"><div class="grow"><div class="flex">${ic(app.localOnly ? 'shield-check' : 'shield', 19)}<b>개인 일지 외부 연동</b><span class="tag">${app.localOnly ? '잠김' : '개별 설정'}</span></div><p class="sm muted">${app.localOnly ? 'Notion, Slack, 원격 SSH·SFTP와 MCP 일지 읽기를 차단했습니다. 공동 공간에 직접 공유한 내용은 계속 전송됩니다.' : '일지는 이 기기에 저장됩니다. 선택한 연동과 직접 공유하는 내용만 외부로 보냅니다.'}</p></div>${btn(app.localOnly ? '잠금 해제' : '외부 연동 잠그기', 'lockBox', app.localOnly ? 'lock-open' : 'lock', 'soft')}</div></section>
 <div class="settingsGrid"><section class="card pad"><div><h2>Codex · Claude Code</h2><p class="muted sm">하루 작업을 요약해 일지 초안으로 받기</p></div>
 <p>쓰는 도구의 명령을 터미널에서 한 번 실행하세요. 앱을 다른 폴더로 옮기면 다시 실행해야 합니다.</p>
 <label class="choice"><input type="checkbox" id="allowRead" ${app.localOnly ? 'disabled' : ''}>저장된 일지 읽기도 허용 <span class="muted xs">선택</span></label>
 <div id="commands" class="col"></div><p class="hint">도구를 다시 열고 “오늘 한 작업을 Dayfolio에 제안해 줘”라고 요청하세요. 첨부 파일과 토큰은 도구에 전달되지 않습니다.</p>
 <div class="flex wrap">${btn('받은 초안 ' + items.length + '개', 'inbox', 'inbox', 'soft')}${btn('서버에서 가져오기', 'pullbox', 'server')}</div></section>
 <section class="card pad"><div><h2>Notion</h2><p class="muted sm">${notionLabel()}</p></div>
 <p>Notion에서 <a target="_blank" rel="noopener" href="https://www.notion.so/my-integrations">내부 연결</a>을 만들고 사용할 페이지에 연결을 추가하세요. 읽기와 새 하위 페이지 만들기를 지원합니다.</p>
 ${notionInputs()}<p class="hint">토큰은 저장하지 않습니다. 앱을 끄면 다시 입력해야 합니다.</p>
 <div class="flex wrap">${btn('설정 저장', 'saveNotion', '', 'soft')}${btn('연결 확인', 'testNotion', 'circle-check')}${btn('가져오기', 'notion', 'download')}${app.hasToken ? btn('토큰 지우기', 'forget', '', 'tiny') : ''}</div></section>
 ${slackPanel()}<section class="card pad"><div><h2>SSH 서버</h2><p class="muted sm">파일, Git 기록, 백업에 사용</p></div>
 <p>터미널에서 <b>ssh 서버이름</b>으로 비밀번호 없이 접속되는 서버만 쓸 수 있습니다.</p>
 ${input('sshHost', '서버', prefs.server, '예) lab-server')}${input('repoRemote', '서버의 Git 저장소', prefs.repo, '예) ~/projects/research')}${input('sshFolder', 'SFTP 백업 폴더', prefs.remote, '예) backups (이미 있는 폴더)')}
 <div class="flex wrap">${btn('설정 저장', 'saveSSH', '', 'soft')}${btn('파일 가져오기', 'ssh', 'download')}</div></section>
 <section class="card pad"><div><h2>이 컴퓨터의 작업 기록</h2><p class="muted sm">Git 커밋과 대화 기록 파일</p></div>
 <p>고른 날짜의 커밋 제목을 가져옵니다. 일지에 넣기 전에 고칠 수 있습니다.</p>
 ${input('repoLocal', 'Git 저장소 폴더', prefs.local, app.os === 'windows' ? 'C:\\Users\\Researcher\\repo' : '~/Documents/Repository')}
 <div class="flex wrap">${btn('설정 저장', 'saveLocal', '', 'soft')}${btn('커밋 보기', 'git', 'git-branch')}</div>
 <p class="hint">대화 기록(JSONL)에서는 고른 날짜의 답변만 가져옵니다. 개인 정보가 있는지 확인하고 추가하세요.</p>
 ${btn('기록 파일 선택', 'textfile', 'file-text')}</section></div>`;
  if (app.localOnly) {
    for (const sel of [
      '#nt',
      '#slackChannel',
      '#slackToken',
      '#slackAuto',
      '#slackThursday',
      '#slackAll',
      '[data-a=askSlack]',
      '[data-a=saveNotion]',
      '[data-a=testNotion]',
      '[data-a=notion]',
      '[data-a=ssh]',
      '[data-a=pullbox]',
    ])
      $$('.settingsGrid ' + sel).forEach((e) => (e.disabled = true));
  }
  drawCommands();
  $('#allowRead').onchange = drawCommands;
}
function drawCommands() {
  const cmd =
    app.os === 'windows'
      ? "'" + app.exe.replaceAll("'", "''") + "'"
      : "'" + app.exe.replaceAll("'", "'\\''") + "'";
  const exe = cmd + ' mcp' + ($('#allowRead').checked ? ' --read' : '');
  $('#commands').innerHTML = [
    ['Codex CLI', 'codex mcp add dayfolio -- ' + exe],
    ['Claude Code', 'claude mcp add --transport stdio --scope user dayfolio -- ' + exe],
  ]
    .map(
      ([n, t]) =>
        `<div><div class="row sm strong">${n} ${icon('copy', 'copycmd', '명령 복사')}</div><code class="command">${esc(t)}</code></div>`,
    )
    .join('');
}
function value(id) {
  return $(id)?.value?.trim() || '';
}
function notionInputs(inModal = false) {
  return (
    input(
      inModal ? 'npDialog' : 'np',
      'Notion 페이지 링크 또는 ID',
      prefs.notion,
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
async function savePrefs(p, t = '', forget = false) {
  const r = await api('prefs', { prefs: p, token: t, forget });
  prefs = r.settings;
  app.hasToken = r.hasToken;
}
function notionBox(out = false, carry = {}) {
  const t = out ? 'Notion에 새 페이지 만들기' : 'Notion 페이지 가져오기';
  modal(
    t,
    `<div class="col"><p class="detail">${out ? '지정한 부모 페이지 아래에 새 하위 페이지를 만듭니다. 텍스트와 파일명만 전송하며 첨부 원본은 보내지 않습니다.' : '먼저 이 페이지에 Notion 연결을 추가하세요. 본문을 확인한 뒤 일지에 추가할 수 있습니다.'}</p>${notionInputs(true)}${out ? input('notionTitle', '새 페이지 제목', outgoing.title) + `<label class="control">전송할 본문<textarea class="txt preview" id="notionContent">${esc(outgoing.text)}</textarea></label>` : ''}<span class="hint">토큰은 저장하지 않으며 앱이 꺼지면 지워집니다.</span></div>`,
    btn('취소', 'close') +
      btn(
        out ? '새 페이지 만들기' : '본문 가져오기',
        out ? 'notionpost' : 'notionget',
        out ? 'send' : 'download',
        'primary',
      ),
  );
  if (carry.page) $('#overlay #npDialog').value = carry.page;
  if (carry.token) {
    $('#overlay #ntDialog').value = carry.token;
    $('#nt').value = '';
  }
}
function gitBox(remote = false, host = '', repo = '') {
  remoteMode = remote;
  modal(
    'Git 기록 · ' + long(selected),
    `<div class="col"><div>${segment(
      'repoMode',
      [
        ['local', 'laptop', '이 컴퓨터'],
        ['remote', 'terminal', 'SSH 서버'],
      ],
      remote ? 'remote' : 'local',
    )}</div>
 ${remote ? input('server', 'SSH 서버 이름', host || prefs.server, '예) lab-server') : ''}
 ${input('path', '저장소 경로', repo || (remote ? prefs.repo : prefs.local), remote ? '~/projects/research' : '전체 경로')}
 <p class="hint">현재 브랜치에서 최대 250건을 찾습니다.</p></div>`,
    btn('취소', 'close') + btn('커밋 가져오기', 'fetchgit', 'git-branch', 'primary'),
  );
}
function sshBox() {
  modal(
    'SSH 파일 가져오기',
    `<div class="col">${input('server', 'SSH 서버 이름 또는 user@host', prefs.server, '예) lab-server')}${input('path', '파일 경로', '', '~/projects/research/notes.md')}
 <label class="control">첨부 분류<select id="rk" class="txt"><option value="">자동 분류</option>${kindOptions()}</select></label>
 <p class="hint">Linux 또는 Mac 서버에 키로 연결합니다. 신뢰하는 서버만 사용하세요. 텍스트와 JSONL 미리보기는 12 MB, 원본 파일 첨부는 128 MB까지 지원합니다.</p></div>`,
    btn('텍스트 확인', 'fetchremote', 'file-text') +
      btn('원본 첨부', 'attachremote', 'paperclip', 'primary'),
  );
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
  if (!p.text?.trim()) {
    toast('선택한 날짜에 가져올 텍스트가 없습니다.', true);
    return;
  }
  proposal = p;
  let d = p.date || selected,
    match = state.projects.find((z) => z.name.toLowerCase() === p.project?.toLowerCase());
  modal(
    '일지에 추가할 내용 확인',
    `<div class="col"><div class="row wrap"><span class="tag">${esc(p.source)}</span><span class="muted sm">기존 기록 아래에 추가됩니다.</span></div>
 ${p.truncated ? '<p class="danger sm">긴 페이지의 일부만 표시됩니다.</p>' : ''}
 <div class="flex gap12 wrap">${input('dest', '기록 날짜', d, '', 'date')}<label class="control grow">프로젝트<select id="destProject" class="txt"><option value="">기존 분류 유지</option>${state.projects.map((z) => `<option value="${z.id}" ${(match?.id || filter) === z.id ? 'selected' : ''}>${esc(z.name)}</option>`).join('')}</select></label></div>
 <label class="control">오늘 한 일<textarea class="txt preview" id="addText">${esc(p.text)}</textarea></label>
 <label class="control">배운 점과 질문<textarea rows="2" class="txt" id="addLearn">${esc(p.learn)}</textarea></label>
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
function backupView() {
  $('#main').innerHTML =
    heading(
      '개인 일지와 첨부 파일을 ZIP 하나로 보관합니다. 공동 공간의 글과 자료는 들어 있지 않습니다.',
    ) +
    `<div class="settingsGrid"><section class="card pad">
 <h2>이 컴퓨터에 백업</h2>
 <p>컴퓨터가 고장 나도 복원할 수 있게 외장 드라이브 같은 다른 저장 장치를 고르세요.</p>
 ${input('localBackup', '백업 폴더 경로', prefs.backup)}
 <div class="flex wrap">${btn('백업 만들기', 'savelocal', 'download', 'primary')}${btn('폴더 열기', 'showbackup', 'folder-open')}</div>
 <div class="noteBox"><b>최근 백업</b><p>${esc(prefs.last || '아직 백업하지 않았습니다.')}</p></div></section>
 <section class="card pad"><h2>서버에도 백업</h2>
 <p>이 컴퓨터에 백업한 뒤 같은 ZIP을 서버로 복사합니다. 서버에 이미 있는 폴더를 입력하세요.</p>
 ${input('serverBackup', 'SSH 서버 이름', prefs.server, '예) lab-server')}${input('folderBackup', '서버 폴더', prefs.remote, '예) backups 또는 /home/user/backups')}
 <div>${btn('백업 후 서버에 전송', 'askserver', 'upload', 'soft')}</div></section>
 <section class="card pad"><h2>ZIP에서 복원</h2>
 <p>지금 있는 일지와 프로젝트를 백업의 내용으로 바꿉니다. 바꾸기 전에 현재 기록을 자동으로 백업합니다.</p>
 <div>${btn('백업 ZIP 선택', 'restore', 'archive-restore')}</div><p class="hint">연동 설정과 받은 초안은 바뀌지 않습니다.</p></section>
 ${app.demo ? '' : `<section class="card pad"><h2>업데이트</h2>
 <p>지금 버전은 ${esc(app.version)}입니다.</p>
 <label class="choice"><input type="checkbox" id="updateCheck" ${prefs.noUpdateCheck ? '' : 'checked'}>새 버전이 나오면 알리기</label>
 <div>${btn('지금 확인', 'checkUpdate')}</div><p class="hint">앱을 열 때와 하루에 한 번 GitHub에서 새 버전이 있는지 확인합니다. 일지나 계정 정보는 보내지 않습니다. 설치는 직접 눌러야 시작합니다.</p><p class="hint">글꼴과 아이콘 라이선스: <a href="Pretendard.txt" target="_blank">Pretendard</a>, <a href="Lucide.txt" target="_blank">Lucide</a></p></section>`}
 <section class="card pad"><h2>저장 폴더</h2>
 <code class="command">${esc(app.root)}</code><div>${btn('저장 폴더 열기', 'showroot', 'folder-open')}</div><p class="hint">어느 날짜에도 첨부되지 않은 파일은 이 폴더에서 삭제됩니다. 백업 ZIP은 암호화되지 않습니다.</p></section></div>`;
}
async function checkUpdate(auto = false) {
  const r = await api('update', { auto });
  $('#updateBar').hidden = !r.available;
  if (r.available)
    $('#updateBar').innerHTML =
      `<span class="grow">Dayfolio ${esc(r.latest)} 버전이 나왔습니다. 지금은 ${esc(r.version)}입니다.</span><a href="${esc(r.page)}" target="_blank" rel="noopener">바뀐 점</a>${btn('업데이트', 'applyUpdate', '', 'primary tiny')}`;
  return r;
}
// Text that exists only in this window.
function unsent() {
  const report = $('#reportText');
  return roomDrafts.size > 0 || (!!report && report.value !== report.defaultValue);
}
// The new program listens on the same address, so this window only has to reload.
async function applyUpdate() {
  if (unsent())
    throw Error('공유하지 않은 초안이나 고친 보고서가 있습니다. 공유하거나 복사한 뒤 업데이트하세요.');
  const r = await api('update', { write: true });
  if (!r.restarting) {
    toast('이미 최신 버전입니다.');
    return;
  }
  for (let i = 0; i < 60; i++) {
    await new Promise((done) => setTimeout(done, 500));
    try {
      if ((await api('status')).version !== r.version) continue;
    } catch {
      continue;
    }
    locked = false;
    location.reload();
    return;
  }
  throw Error('새 버전을 설치했습니다. 이 창을 닫고 Dayfolio를 다시 실행하세요.');
}
async function connectActions(a, v, el) {
  switch (a) {
    case 'applyUpdate':
      await applyUpdate();
      break;
    case 'checkUpdate': {
      const r = await checkUpdate();
      if (!r.available) toast('최신 버전을 쓰고 있습니다.');
      break;
    }
    case 'import':
      importMenu();
      break;
    case 'showroot':
    case 'showbackup':
      await api('show', { where: a === 'showroot' ? 'root' : 'backup' });
      break;
    case 'inbox':
      items = (await api('inbox')).items;
      inboxBox();
      break;
    case 'pullbox':
      modal(
        '서버에 쌓인 초안',
        `<div class="col">${input('pullhost', 'SSH 서버 이름 또는 user@host', prefs.server, '예) lab-server')}${input('pulldate', '가져올 날짜', selected, '', 'date')}
 <p class="detail">고른 날짜의 초안만 가져옵니다. 이미 받은 초안은 건너뜁니다.</p>
 <details><summary>Linux 서버에서 한 번만 설정하기</summary>
 <p class="hint">압축에 포함된 dayfolio_remote.py를 서버의 홈 폴더로 복사하고 서버에서 사용할 도구의 명령을 실행하세요. Python 3.8 이상이 필요합니다.</p>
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
      state = (await api('save', { rev: state.rev, date: d, entry: x, accept: proposal.id || '' }))
        .state;
      items = items.filter((i) => i.id !== proposal.id);
      proposal = null;
      goDate(d);
      toast('일지에 추가했습니다.');
      break;
    }
    case 'copycmd':
      await copyText(el.closest('.row').nextElementSibling.textContent);
      break;
    case 'notion':
      notionBox(false, { page: value('#np'), token: value('#nt') });
      break;
    case 'daynotion':
      outgoing = { title: selected + ' 연구 일지', text: dailyText(selected) };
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
    case 'saveNotion':
    case 'saveSSH':
    case 'saveLocal':
    case 'forget': {
      if (a === 'saveNotion') await savePrefs({ notion: value('#np') }, value('#nt'));
      if (a === 'forget') await savePrefs({}, '', true);
      if (a === 'saveSSH')
        await savePrefs({
          server: value('#sshHost'),
          repo: value('#repoRemote'),
          remote: value('#sshFolder'),
        });
      if (a === 'saveLocal') await savePrefs({ local: value('#repoLocal') });
      if (a === 'saveNotion' || a === 'forget') {
        notionVerified = '';
        $('#nt').value = '';
        connectView();
      }
      toast(a === 'forget' ? '토큰을 지웠습니다.' : '설정을 저장했습니다.');
      break;
    }
    case 'git':
      gitBox(false, '', value('#repoLocal'));
      break;
    case 'repoMode':
      gitBox(v === 'remote');
      break;
    case 'fetchgit': {
      let r = await api('git', {
        date: selected,
        remote: remoteMode,
        host: value('#server'),
        path: value('#path'),
      });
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
      let path = value('#path');
      let r = await api('remote-read', { host: value('#server'), path });
      preview({ source: 'SSH', text: decodeLog(r.text, path) });
      break;
    }
    case 'attachremote': {
      let path = value('#path');
      state = (
        await api('remote-file', {
          host: value('#server'),
          path,
          where: value('#rk') || guess(path),
          date: selected,
          rev: state.rev,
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
      } finally {
        prefs = (await api('status')).settings;
        backupView();
      }
      break;
    }

    case 'restoreok': {
      let r = await api('restore', {}, restoreFile, { rev: state.rev });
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
