'use strict';
let hostInfo = {},
  team = null,
  spaceID = '',
  spaceTab = 'log',
  syncError = '',
  postDate = '',
  actor = '',
  filesOnly = false,
  lastFetched = 0,
  asked = null, // this account's sign-up while the administrator has not approved it
  choosing = false; // the remembered server is set aside to pick another way in
const space = (op, params = {}) => api('space', { op, ...params });
const person = (id) => team?.people[id]?.nick || '이전 멤버';
const roomNow = () => team?.rooms?.[spaceID];
const myAccount = () => team?.people?.[team.me];
const canInvite = () => !!(myAccount()?.admin || myAccount()?.inviter);
// A server up to 1.8.2 sends no name, asks no approval and lets every space owner invite.
const oldServer = () => team.name === undefined;
// The administrator's name for the server.
const spaceName = () => team?.name || '공동 공간';
const modeTitle = (r) => (r.mode === 'study' ? '스터디' : '프로젝트');
const follows = (a, b) => team.edges.some((e) => e.From === a && e.To === b);
const friends = (id) => follows(team.me, id) && follows(id, team.me);
const incoming = () =>
  Object.keys(team.people).filter((id) => follows(id, team.me) && !follows(team.me, id)).length;
const setTeam = (t) => {
  syncError = '';
  if (!t.waiting) keepOrphans(t);
  asked = t.waiting ? t : null;
  team = asked ? null : t;
  if (asked) return;
  choosing = false;
  if (spaceTab === 'admin' && !t.people[t.me]?.admin) spaceTab = 'log';
  lastFetched = Date.now();
  if (t.opened) spaceID = t.opened;
  if (actor && !roomNow()?.people.includes(actor)) actor = '';
  for (const k of roomDrafts.keys()) {
    const [user, room] = k.split('/');
    if (user !== t.me || !t.rooms[room]) roomDrafts.delete(k);
  }
  if (!roomNow()) {
    spaceID = Object.keys(team.rooms)[0] || '';
    clearFeed();
  }
};
// A reply or an edit whose post is gone keeps its words: they move to that day's own box.
function keepOrphans(t) {
  for (const [key, draft] of roomDrafts) {
    const [user, room, what] = key.split('/'),
      id = what[1] === ':' && what.slice(2);
    if (!id || user !== t.me || !t.rooms[room] || t.rooms[room].posts.some((p) => p.id === id)) continue;
    roomDrafts.delete(key);
    // An edit that changed nothing has nothing to keep.
    if (what[0] === 'e' && draft.text === team?.rooms[room]?.posts.find((p) => p.id === id)?.text && !draft.uploads.length && !draft.journal.length && !draft.lectures.length)
      continue;
    const day = [user, room, draft.date || roomDays.get(user + '/' + room) || dayNow()].join('/'),
      to = roomDrafts.get(day) || blankDraft();
    to.text = [to.text, draft.text].filter(Boolean).join('\n\n');
    for (const k of ['uploads', 'journal', 'lectures']) to[k] = [...to[k], ...draft[k]];
    if (to.text || to.uploads.length || to.journal.length || to.lectures.length) {
      roomDrafts.set(day, to);
      toast('글이 삭제되어 쓰던 내용을 날짜의 입력 칸으로 옮겼습니다.');
    }
  }
}
function clearFeed() {
  actor = '';
  filesOnly = false;
}
async function fetchTeam() {
  hostInfo = await api('host');
  syncError = '';
  team = null;
  asked = null;
  if (hostInfo.ip && (!hostInfo.host || hostInfo.running)) {
    try {
      setTeam(await space('get'));
    } catch (e) {
      syncError = e.message;
    }
  }
}
function firstPage() {
  threadID = '';
  choosing = false;
  spaceTab = 'log';
  clearFeed();
  roomDisplay = 'month';
}
async function openSpaces() {
  if (view !== 'spaces') firstPage();
  await fetchTeam();
  goView('spaces');
}
// The server can be far away. The page opens with what is known, and its answer follows.
let firstAnswer = null;
function loadTeam() {
  firstAnswer ||= fetchTeam().finally(() => {
    firstAnswer = null;
    if (view === 'spaces') spacesView();
    else drawSide();
  });
}
function visitSpaces() {
  if (view !== 'spaces') firstPage();
  if (!team) loadTeam();
  goView('spaces');
  if (team && Date.now() - lastFetched > 12000) {
    if ($('#syncTime')) $('#syncTime').textContent = '새 기록 확인 중';
    watchRoom(0);
  }
}
function netNote() {
  return `<div class="netHint"><b>개인 일지는 이 컴퓨터에 저장됩니다.</b><p>공동 공간에 직접 게시한 글·강의·파일과 공개하기로 고른 활동 날짜만 공유합니다. 서버 운영자는 공유한 내용을 볼 수 있습니다.</p></div>`;
}
function guestPanel() {
  const h = hostInfo;
  if (!h.host) return '';
  return `<div class="relayPanel"><div class="row wrap gap12"><div class="grow"><div class="flex">${ic('globe', 17)}<strong>외부 초대</strong><span class="tag">${h.relayReady ? '연결 확인됨' : '꺼짐'}</span></div><p class="sm">${h.relayReady ? esc(h.relay) + ' · 초대 코드만으로 참여할 수 있습니다.' : '켜면 NetBird가 없는 사람도 초대 코드만으로 참여할 수 있습니다.'}</p></div>${btn(h.relayReady ? '관리' : '외부 초대 설정', 'relayBox', 'settings', 'tiny')}</div></div>`;
}
function relayBox() {
  const h = hostInfo;
  modal(
    '외부 초대 설정',
    `<div class="col"><div class="shareWarn">${ic('users', 17)}<span><b>친구는 앱에 코드만 붙여 넣으면 됩니다.</b><br>서버에서 공동 공간 전용 연결을 엽니다. 개인 일지 화면은 이 주소로 제공되지 않습니다.</span></div>
 <ol class="relaySteps"><li>NetBird 관리 화면의 <b>Networking → Reverse Proxy → Services</b>에서 서비스를 추가합니다.</li><li><b>HTTPS 서비스</b>를 고릅니다. 대상은 <b>이 컴퓨터(${esc(h.ip)})의 47832</b>, 프로토콜은 HTTP입니다. 서비스의 로그인·인증은 꺼 두세요.</li><li>발급된 공개 도메인과 수신 포트를 아래에 입력합니다. 설정 후 초대한 사람만 계정과 자료에 접근합니다.</li></ol>
 ${input('relayAddr', '공개 도메인과 포트', h.relay || '', '예) study.example.org:443')}
 <p class="hint">외부 초대용 주소는 인터넷에서 접근 가능합니다. 네트워크 운영자의 승인을 받은 경우에만 켜세요. 껐다가 다른 주소를 사용하면 친구에게 새 연결 정보가 필요합니다.</p>
 ${h.ip === '127.0.0.1' ? '<p class="hint danger">이 기기 전용 테스트 주소입니다. 실제 운영은 NetBird 주소를 선택하세요.</p>' : ''}</div>`,
    (h.relay ? btn('외부 초대 끄기', 'relayOff', '', 'danger') : '') +
      btn('닫기', 'close') +
      btn(h.relayReady ? '다시 확인' : '연결 확인 후 켜기', 'enableRelay', 'globe', 'primary'),
  );
}
function onboarding() {
  const h = hostInfo;
  if (asked)
    return (
      heading('함께 연구하고 공부한 기록을 공유합니다. 개인 일지와는 따로 저장됩니다.') +
      `<section class="card pad col loginCard"><h2>가입을 신청했습니다</h2><p>서버 관리자가 <b>${esc(asked.nick)}</b> 님의 가입을 승인하면 공동 공간이 열립니다. 승인받았는지는 ‘다시 확인’으로 봅니다.</p><p class="hint">30일 안에 승인되지 않으면 신청이 사라집니다.</p>
 <div class="flex wrap">${btn('다시 확인', 'refreshSpace', 'refresh-cw', 'primary')}${btn('신청 취소', 'askWithdraw')}</div></section>${netNote()}`
    );
  if (h.ip) {
    return (
      heading(
        esc(h.ip) + ' · TCP ' + esc(h.port),
        btn('다시 확인', 'refreshSpace', 'refresh-cw', 'soft'),
      ) +
      `<section class="card pad col"><h2>${h.host ? (h.enabled ? 'NetBird 연결 대기 중' : '서버가 꺼져 있습니다') : '서버에 연결하지 못했습니다'}</h2><p>${esc(syncError || (h.enabled ? 'NetBird에서 선택한 주소가 활성화되면 다시 연결을 시도합니다.' : '서버를 켜면 공동 공간을 사용할 수 있습니다.'))}</p><div class="flex wrap">${h.host ? (h.enabled ? btn('서버 중지', 'stopHub', 'power') : btn('서버 켜기', 'startHub', 'power', 'primary')) : btn('이 기기에서 연결 지우기', 'forgetHub')}</div>${!h.enabled && !h.guest ? btn('서버 주소 변경', 'addressBox', 'settings', 'tiny') : ''}${netNote()}</section>`
    );
  }
  if (h.server && !choosing)
    return (
      heading('함께 연구하고 공부한 기록을 공유합니다. 개인 일지와는 따로 저장됩니다.') +
      `<section class="card pad col loginCard"><h2>${esc(h.serverName || '로그인')}</h2>
 ${input('loginName', '닉네임')}${input('loginPass', '비밀번호', '', '', 'password')}
 <div class="flex wrap">${btn('로그인', 'login', '', 'primary', h.server)}${btn('가입 신청', 'signupBox', '', '', h.server)}</div>
 <p class="hint">${esc(h.server)} 서버에 연결합니다. 비밀번호를 잊었다면 서버 관리자에게 코드를 요청하세요.</p></section>
 <div class="flex wrap otherWays">${btn('초대 코드 입력', 'joinBox', '', 'tiny')}${btn('다른 서버', 'otherServer', '', 'tiny')}</div>${netNote()}`
    );
  return (
    heading('초대받은 사람끼리 연구와 공부 기록을 공유합니다. 개인 일지와는 따로 저장됩니다.') +
    (syncError
      ? `<div class="noteBox row wrap"><p>${esc(syncError)}</p>${btn('다시 확인', 'refreshSpace', '', 'tiny')}</div>`
      : '') +
    `<div class="two joinWays">
 <section class="card pad col"><div><h2>초대 코드로 참여</h2><p>받은 초대 코드나 접속 코드를 붙여 넣습니다.</p></div>${btn('초대 코드 입력', 'joinBox', '', 'primary')}</section>
 <section class="card pad col"><div><h2>이 컴퓨터를 서버로 쓰기</h2><p>항상 켜 두는 컴퓨터가 있을 때 한 대에서만 설정합니다.</p></div>${btn('서버 설정', 'hostBox')}</section></div>${netNote()}`
  );
}
// Every new password is typed twice.
const passwordTwice = (id, label) =>
  input(id, label, '', '', 'password') + input(id + 'Again', label + ' 확인', '', '', 'password');
function typedTwice(id) {
  const password = $(id).value.normalize('NFC');
  if (password !== $(id + 'Again').value.normalize('NFC'))
    throw Error('비밀번호 확인이 다릅니다. 두 칸에 같은 비밀번호를 입력하세요.');
  return password;
}
function signupBox(nick = value('#loginName'), submit = btn('신청', 'signup', '', 'primary')) {
  modal(
    '가입 신청',
    `<div class="col">${input('signName', '닉네임', nick, '서버 사용자에게 보이는 이름')}${passwordTwice('signPass', '비밀번호')}<p class="hint">서버 관리자가 승인하면 쓸 수 있습니다. 다른 컴퓨터에서도 이 닉네임과 비밀번호로 로그인합니다. 비밀번호는 동기화한 일지를 여는 열쇠이기도 합니다. 다른 곳에서 쓰는 비밀번호는 쓰지 마세요.</p></div>`,
    btn('취소', 'close') + submit,
  );
  $('#signName').focus();
}
function passwordBox() {
  modal(
    team.password ? '비밀번호 변경' : '비밀번호 설정',
    `<div class="col">${passwordTwice('newPass', '새 비밀번호')}<p class="hint">이 비밀번호로 동기화한 일지를 엽니다. 서버가 앱에 공개되어 있으면 다른 컴퓨터에서 닉네임 <b>${esc(myAccount().nick)}</b>과(와) 함께 로그인할 때도 씁니다. 이미 로그인한 기기는 계속 연결됩니다.</p></div>`,
    btn('취소', 'close') + btn('저장', 'savePassword', '', 'primary', team.me),
  );
  $('#newPass').focus();
}
// host is the server that the form showed.
async function enter(op, nick, password, host) {
  setTeam(await space(op, { nick: $(nick).value.normalize('NFC'), password, host }));
  hostInfo = await api('host');
  closeModal();
  spacesView();
}
function hostBox() {
  const ips = hostInfo.ips || [];
  modal(
    '서버 설정',
    `<div class="col"><p class="detail">서버로 쓸 기기에서 NetBird 주소를 선택하세요. 서버를 켠 뒤 외부 초대 설정을 완료하면 친구는 NetBird가 필요 없습니다.</p>
 <label class="control">서버 주소<select id="hostIP" class="txt">${ips.map((ip) => `<option>${esc(ip)}</option>`).join('')}${ips.length ? '' : '<option value="">NetBird 연결 필요</option>'}<option value="127.0.0.1">127.0.0.1 · 이 기기에서만 테스트</option></select></label>
 ${!ips.length ? '<p class="hint">사용 가능한 NetBird 주소가 없습니다. NetBird 연결 후 목록을 다시 확인하세요. 테스트 서버에서는 다른 컴퓨터가 접속할 수 없습니다.</p>' : ''}
 ${input('hostNick', '관리자 닉네임', '', '이 공간에서 사용할 이름') + netNote()}</div>`,
    btn('목록 갱신', 'reloadIPs', 'refresh-cw') + btn('서버 켜기', 'startHub', 'power', 'primary'),
  );
}
function joinBox(submit = btn('연결', 'joinHub', '', 'primary')) {
  modal(
    '초대 코드로 연결',
    `<div class="col"><label class="control">초대 코드 또는 접속 코드<textarea class="txt" rows="4" id="inviteCode" autofocus spellcheck="false" placeholder="DF2-…"></textarea></label>${input('memberNick', '닉네임 · 선택', '', '비워 두면 자동 생성됩니다')}<p class="hint">DF2 코드는 이 앱만 필요합니다. DF1 코드는 내부망에서 사용합니다. 신뢰하는 사람이 보낸 코드만 입력하세요. 닉네임은 서버 사용자에게 표시됩니다.</p></div>`,
    btn('취소', 'close') + submit,
  );
}
function serverSettings() {
  const admin = myAccount().admin;
  modal(
    '서버 연결',
    `<div class="col"><div class="flex"><div><b>${esc(spaceName())}</b><p class="hint">${esc(hostInfo.ip)} · TCP ${esc(hostInfo.port)}<br>${esc(myAccount().nick)} · ${admin ? '관리자' : '멤버'} · 연결됨</p></div></div>
 <div>${info('user-round', '닉네임 변경', '로그인할 때도 바꾼 닉네임을 씁니다', 'setNickBox')}${info('lock', team.password ? '비밀번호 변경' : '비밀번호 설정', '다른 컴퓨터에서 닉네임과 비밀번호로 로그인', 'passwordBox')}${info('laptop', '내 다른 기기 연결', '같은 계정으로 접속할 수 있는 10분짜리 코드', 'askPair')}
 ${hostInfo.host ? '' : info('log-out', '이 기기 로그아웃', '개인 일지와 공동 공간은 유지됩니다. 동기화는 꺼집니다.', 'signOut')}</div>${netNote()}</div>`,
  );
}
// Everything that only administrators do. The server refuses all of it to others.
function adminView() {
  const requests = team.requests || [];
  const members = Object.values(team.people).sort((a, b) => a.nick.localeCompare(b.nick, 'ko'));
  const when = (t) =>
    short(iso(new Date(t * 1000))) +
    ' ' +
    new Date(t * 1000).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  const tag = (t) => ` <span class="tag">${t}</span>`;
  const member = (p) =>
    line(
      esc(p.nick) +
        (p.id === team.me ? tag('나') : '') +
        (p.admin ? tag('관리자') : p.inviter ? tag('초대 가능') : '') +
        (p.id === team.host ? tag('서버 컴퓨터') : ''),
      p.id === team.me || p.id === team.host ? '' : icon('ellipsis', 'memberMenu', p.nick + ' 관리', p.id),
      team.devices
        ? `연결된 기기 ${team.devices[p.id] || 0}대 · 동기화한 일지 ${team.journals?.[p.id] ? bytes(team.journals[p.id]) : '없음'}`
        : '',
    );
  return `<div class="col adminPage">${group(
    '가입 신청',
    requests.length + '건',
    requests
      .map((p) =>
        line(
          esc(p.nick),
          btn('거절', 'askRefuse', '', 'tiny', p.id) + btn('승인', 'approve', '', 'primary tiny', p.id),
          esc(when(p.waiting)) + '에 신청',
        ),
      )
      .join('') +
      line(
        '가입 신청 받기',
        btn(team.open ? '막기' : '받기', 'signups', '', 'tiny'),
        !team.open
          ? '지금은 초대 코드로만 가입할 수 있습니다.'
          : oldServer()
            ? '이 서버는 이전 버전이라 승인 없이 바로 가입됩니다.'
            : '접속 코드를 가진 누구나 신청할 수 있고, 관리자가 하나씩 승인합니다.',
      ),
    '',
    'requests',
  )}${group('멤버', members.length + '명', members.map(member).join(''), '', 'members')}${group(
    '초대',
    '',
    line('초대 코드', btn('초대 코드 만들기', 'inviteUser', '', 'tiny primary'), '한 사람이 24시간 안에 한 번 씁니다. 승인 없이 바로 참여합니다.') +
      line('접속 코드', btn('접속 코드 복사', 'accessCode', '', 'tiny'), '서버 주소만 담습니다. 만료되지 않으며 단체 대화방에 올려도 됩니다. 받은 사람은 로그인하거나 가입을 신청합니다.') +
      line('사용 전인 코드' + (team.codes === undefined ? '' : ' ' + team.codes + '개'), btn('모두 만료', 'cancelCodes', '', 'tiny danger'), '공간 초대와 내 기기 연결 코드도 포함합니다.'),
  )}${group(
    '서버',
    '',
    line('이름', btn('변경', 'renameBox', '', 'tiny'), esc(spaceName())) +
      (hostInfo.host
        ? line('서버 중지', btn('중지', 'stopHub', '', 'tiny danger'), '모든 사람의 연결이 끊깁니다. 저장한 내용은 유지됩니다.')
        : line('외부 연결', '', team.external ? esc(team.address) : '꺼짐 · 서버 컴퓨터에서 켭니다.')),
  )}${guestPanel()}</div>`;
}
function memberMenu(button, id) {
  const p = team.people[id];
  menu(
    button,
    p.nick,
    `<div class="stack">${info('lock', '비밀번호 초기화', '10분짜리 로그인 코드를 만듭니다', 'resetLogin', id)}${p.admin ? '' : info('user-plus', p.inviter ? '초대 권한 거두기' : '초대 권한 주기', '새 사용자 초대 코드를 만드는 권한', 'setInviter', id)}${info('shield', p.admin ? '관리자 해제' : '관리자로 지정', '서버 관리 화면을 쓰는 권한', 'askAdmin', id)}${info('ban', '서버 접근 취소', '계정을 지웁니다', 'askRevoke', id)}</div>`,
  );
}
async function invite(kind, room = '', peer = '') {
  const r = await space(kind, { room, peer });
  const label = peer ? person(peer) + ' 님의 로그인 코드' : kind === 'pair' ? '내 기기 연결 코드' : room ? '공간 초대 코드' : '서버 초대 코드';
  const detail = peer
    ? person(peer) +
      ' 님 본인에게만 보내세요. ‘초대 코드 입력’에 붙여 넣으면 그 계정으로 로그인되고, 서버 연결에서 비밀번호를 새로 정합니다(10분, 한 번). 동기화한 일지가 서버에 있으면 동기화를 켜 둔 기기에서 정하거나 서버의 사본을 지워야 하며, 지운 사본은 되살릴 수 없습니다.'
    : kind === 'pair'
      ? '내 권한을 그대로 사용합니다. 타인에게 보내지 마세요. 10분 안에 내 기기에서 한 번만 입력하세요.'
      : (room ? '새 계정이 이 공간의 기존 자료와 기록도 볼 수 있습니다. ' : '') +
        '새 사용자를 위한 일회용 코드입니다. 24시간 이내에 신뢰하는 상대에게만 전달하세요.';
  modal(
    label,
    `<div class="col"><div class="shareWarn">${ic(r.external ? 'globe' : 'lock', 18)}<b>${r.external ? '외부 초대 · NetBird 설치 없이 사용' : '내부망 전용 · 같은 망에 연결된 기기에서만 사용'}</b></div><p class="detail">${esc(detail)}</p><textarea class="txt" readonly id="joinCode" spellcheck="false" rows="4">${esc(r.code)}</textarea><p class="hint">${r.external ? '상대방은 공동 공간 → 초대 코드 입력에서 붙여 넣으면 됩니다.' : '외부용 코드는 서버 컴퓨터의 ‘서버 관리’에서 외부 초대를 켠 뒤 다시 만드세요.'}</p></div>`,
    btn('닫기', 'close') +
      btn('코드 복사', 'copyInvite', 'copy', 'primary'),
  );
}
// Independent selection and unsent text per account, room and day. All of
// this UI state stays in memory. Only an explicit publish reaches the hub.
const roomDays = new Map(),
  roomDrafts = new Map();
let roomDisplay = 'month',
  roomData = new Map();
const roomKey = () => team.me + '/' + spaceID;
function roomDate() {
  const key = roomKey();
  if (!roomDays.has(key)) roomDays.set(key, dayNow());
  return roomDays.get(key);
}
// What is written and attached but not sent. `what` is 'new' for the day's box, 'r:' and a post for a
// reply, or 'e:' and a post for an edit.
const draftKey = (what = 'new') => roomKey() + '/' + (what === 'new' ? roomDate() : what);
const blankDraft = (text = '', revision) => ({ text, uploads: [], journal: [], lectures: [], revision });
let threadID = '', // the post whose thread is open
  feedScroll = 0;
// A post is edited in place for as long as its box is kept.
const isEditing = (id) => roomDrafts.has(draftKey('e:' + id));
const roomPalette = ['#118677', '#7272ce', '#d99142', '#3f89ca', '#b85f8c', '#748d38'];
function authorDot(id) {
  const position = roomNow().people.indexOf(id);
  return `<i class="dot" style="background:${position < 0 ? '#91a3a0' : roomPalette[position % roomPalette.length]}" title="${esc(person(id))}"></i>`;
}
function roomMarks(v) {
  return (
    v.authors.slice(0, 4).map(authorDot).join('') +
    (v.posts.length > 1 ? `<small class="roomCount">${v.posts.length}건</small>` : '')
  );
}
function roomNavigation() {
  return `<div class="prjs"><div class="row"><span class="truncate" title="${esc(spaceName())}">${esc(team.name || '내 공간')}</span>${icon('plus', 'newSpace', '공간 만들기', '', 'small', 16)}</div></div>
 <div>${Object.values(team.rooms)
   .map(
     (r) =>
       `<button class="nav roomNav ${spaceID === r.id && spaceTab === 'log' ? 'sel' : ''}" ${attrs('openSpace', r.id)} title="${esc(r.name)}">${ic(r.mode === 'study' ? 'graduation-cap' : 'folder', 17)}<span class="truncate">${esc(r.name)}</span></button>`,
   )
   .join('')}</div>`;
}
function roomHeading() {
  const r = roomNow(),
    requests = incoming(),
    waiting = team.requests?.length;
  const title = spaceTab === 'admin' ? '서버 관리' : spaceTab === 'friends' ? '친구' : r?.name || spaceName();
  const symbol = spaceTab === 'admin' ? 'shield' : spaceTab === 'friends' ? 'users' : r?.mode === 'study' ? 'graduation-cap' : 'folder';
  $('#bar').innerHTML = `${icon('panel-left', 'sidebar', '사이드바 보기', '', 'sideBtn')}
 <div class="barTitle spaceTitle"><button class="flex" data-a="chooseRoom" title="공간 전환">${ic(symbol, 17)}<span class="truncate">${esc(title)}</span>${ic('chevron-down', 14)}</button>${team.name && title !== team.name ? `<span class="hint serverName truncate">${esc(team.name)}</span>` : ''}${app.demo ? '<span class="tag demoTag">체험판 · 예시 데이터</span>' : ''}</div>
 <div class="push flex spaceNav">${segment(
   'spaceTab',
   [
     ['log', 'notebook-pen', '공동 일지'],
     ['friends', 'users', '친구' + (requests ? ' · ' + requests : '')],
     ...(myAccount().admin ? [['admin', 'shield', '서버 관리' + (waiting ? ' · ' + waiting : '')]] : []),
   ],
   spaceTab,
 )}
 ${r ? icon('search', 'roomSearch', '이 공간에서 검색') : ''}${icon('refresh-cw', 'refreshSpace', '새로고침') + icon('settings', 'serverSettings', '서버 연결')}
 ${r && spaceTab === 'log' ? btn(r.people.length + '명', 'members', 'users') : btn('공간 만들기', 'newSpace', 'plus')}</div>${scaleWindow ? zoomer() : ''}<div id="inboxBtn" hidden></div>`;
  if (waiting) $('#bar [data-v="admin"]').dataset.count = waiting; // shown where the words are hidden
}
function roomPicker(button) {
  menu(
    button,
    '내 공간',
    `<div class="roomPicker">${
      Object.values(team.rooms)
        .map(
          (x) =>
            `<button class="roomLine ${spaceID === x.id ? 'active' : ''}" ${attrs('openSpace', x.id)}>${ic(x.mode === 'study' ? 'graduation-cap' : 'folder', 17)}<span class="truncate grow">${esc(x.name)}</span><span class="xs muted">${x.people.length}명</span></button>`,
        )
        .join('') || '<p class="hint">첫 공간을 만들어 보세요.</p>'
    }</div>`,
    btn('서버 연결', 'serverSettings', 'settings', 'tiny') + btn('공간 만들기', 'newSpace', 'plus', 'tiny'),
  );
}
function spacesView() {
  drawSide();
  if (!team) {
    threadID = '';
    header();
    $('#main').innerHTML = firstAnswer
      ? `<div class="empty waiting" role="status">${ic('loader-circle', 24)}서버에서 기록을 가져오는 중</div>`
      : onboarding();
    return;
  }
  watchRoom();
  roomHeading();
  if (spaceTab === 'friends' || spaceTab === 'admin') {
    $('#main').innerHTML = spaceTab === 'admin' ? adminView() : friendView();
    return;
  }
  if (!roomNow()) {
    $('#main').innerHTML =
      `<section class="card pad firstRoom"><div>${ic('notebook-pen', 34)}<h2>아직 공간이 없습니다</h2><p>공간마다 달력이 하나씩 있고, 멤버가 함께 기록합니다.</p></div><div class="flex wrap center">${btn('프로젝트 만들기', 'newSpace', 'folder-plus', 'primary') + btn('스터디 만들기', 'studySpace', 'graduation-cap')}</div></section>`;
    return;
  }
  if (threadID && !postByID(threadID)) threadID = '';
  if (threadID) {
    $('#main').innerHTML = threadView();
    updateThread();
    return;
  }
  $('#main').innerHTML = teamJournal();
  roomGrass();
  fillImages();
}
function roomGrass() {
  if ($('#miniGrass')) miniGrass(roomData, roomDate().slice(0, 7));
}
function selectRoomDay(d, focus = true) {
  if (!/^[1-9]\d{3}-\d\d-\d\d$/.test(d) || isNaN(+dt(d)) || iso(dt(d)) !== d) return;
  roomDays.set(roomKey(), d);
  threadID = '';
  closeModal();
  spaceTab = 'log';
  moveDay(spacesView, '#sharedBook');
  if (focus && stacked()) $('#sharedBook').scrollIntoView();
  else window.scrollTo(0, 0);
}
function roomJump() {
  modal(
    '공동 일지 날짜로 이동',
    `<input type="date" id="jump" class="txt" value="${roomDate()}" min="1000-01-01" max="9999-12-31" required>`,
    btn('취소', 'close') + btn('이동', 'goRoomDate', '', 'primary'),
    'compact',
  );
}
function indexRoom(posts) {
  const map = new Map();
  // Replies belong to their thread and count nowhere on their own.
  for (const p of posts.filter((p) => !p.parent).sort(
    (a, b) => b.date.localeCompare(a.date) || b.created.localeCompare(a.created),
  )) {
    if (!map.has(p.date)) map.set(p.date, { posts: [], files: [], authors: [], work: '' });
    const v = map.get(p.date);
    v.posts.push(p);
    if (!v.authors.includes(p.author)) v.authors.push(p.author);
    v.files.push(...(p.files || []));
    if (!v.work)
      v.work = p.text || p.ask || p.next || p.lectures?.[0]?.title || p.files?.[0]?.name || '공유 기록';
  }
  return map;
}
function roomList(map, monthOnly = true) {
  const rows = [...map].filter(([d]) => !monthOnly || d.startsWith(roomDate().slice(0, 7)));
  return `<div class="card timeline sharedList">${rows.map(([d, v]) => `<button class="menuitem entryLine ${d === roomDate() ? 'on' : ''}" ${attrs(monthOnly ? 'roomDay' : 'roomResult', d)}>${listDate(d)}<span class="grow"><span class="truncate strong">${esc(summary(v) || '공유 기록')}</span><span class="flex xs muted"><span class="truncate">${esc(v.authors.map(person).join(', '))} ·</span> ${v.posts.length}건 ${v.files.length ? ic('paperclip', 13) + v.files.length : ''}</span></span>${ic('chevron-right', 15)}</button>`).join('') || empty(monthOnly ? '이달에 해당하는 기록이 없습니다' : '검색 결과가 없습니다', monthOnly ? '월간 달력에서 날짜를 선택해 보세요.' : '다른 검색어를 입력해 보세요.')}</div>`;
}
function roomSearch() {
  modal(
    '공동 일지 검색',
    `<p class="hint">${esc(roomNow().name)}의 공유 기록만 검색합니다.</p><div class="searchBox flex subt">${ic('search')}<input id="roomQuery" type="search" aria-label="공동 일지 검색" autocomplete="off" placeholder="이름, 날짜, 내용, 파일 이름" autofocus></div><div class="subt" id="roomResults"></div>`,
  );
  matchRoom('');
}
function matchRoom(q) {
  const key = q.trim().toLowerCase();
  const hits = roomNow().posts.filter((p) =>
    [
      p.date,
      person(p.author),
      p.text,
      p.ask,
      p.next,
      ...(p.files || []).map((f) => f.name),
      ...(p.lectures || []).map((l) => l.title + ' ' + l.url),
    ]
      .join(' ')
      .toLowerCase()
      .includes(key),
  );
  const replies = key ? hits.filter((p) => p.parent) : [],
    days = indexRoom(hits);
  $('#roomResults').innerHTML =
    (days.size || !replies.length ? roomList(days, false) : '') +
    (replies.length
      ? `<div class="card timeline sharedList replyHits">${replies.map((p) => `<button class="menuitem entryLine" ${attrs('openThread', p.parent)}>${listDate(p.date)}<span class="grow"><span class="truncate strong">${esc(plainText(p.text) || p.files?.[0]?.name || '댓글')}</span><span class="truncate xs muted">${esc(person(p.author))} · 댓글</span></span>${ic('chevron-right', 15)}</button>`).join('')}</div>`
      : '');
}
function roomActivity() {
  const r = roomNow();
  modal(
    '멤버 활동',
    `<div class="col"><div><h3>${esc(r.name)}</h3><p class="hint">${esc(r.goal || '최근 12주 동안의 활동입니다.')}</p></div>${r.people
      .map((id) => {
        const active = [
          ...new Set(
            r.posts
              .filter((p) => !p.parent && p.author === id && p.date <= dayNow() && p.date >= offset(dayNow(), -83))
              .map((p) => p.date),
          ),
        ];
        return `<div class="row wrap">${authorDot(id)}<b class="grow truncate">${esc(person(id))}</b>${miniWeeks(active)}<span class="hint">${active.length}일</span></div>`;
      })
      .join('')}<small class="hint">최근 12주 동안 이 공간에 공유한 기록만 집계합니다.</small></div>`,
    btn('멤버 관리', 'members', 'users', 'soft') + btn('닫기', 'close'),
  );
}
function personBubble(id) {
  const ch = Array.from(person(id))[0] || '?';
  return `<span class="face" title="${esc(person(id))}">${esc(ch)}</span>`;
}
function miniWeeks(days) {
  const bag = new Set(days),
    end = dayNow();
  return `<div class="weeks">${Array.from({ length: 84 }, (_, i) => {
    const d = offset(end, i - 83);
    return `<span class="${bag.has(d) ? 'filled' : ''}" title="${d} · ${bag.has(d) ? '기록' : '공개 기록 없음'}"></span>`;
  }).join('')}</div>`;
}
function friendView() {
  const ids = Object.keys(team.people).filter((k) => k !== team.me),
    me = myAccount(),
    active = ids.filter(friends);
  const summaryCard = (id) => {
    const own = id === team.me,
      days = team.people[id].days || [];
    return `<section class="card pad personCard"><div class="row"><div class="flex">${personBubble(id)}<strong>${esc(person(id))}</strong>${own ? '<span class="tag">나</span>' : ''}</div>${own ? btn('공개 날짜 선택', 'chooseDays', 'calendar-check', 'tiny') : icon('ellipsis', 'friendDetails', '친구 관리', id)}</div>
  <div class="flex wrap heatRow">${miniWeeks(days)}<div><div class="muted xs">최근 12주</div><b>${days.filter((d) => d <= dayNow() && d >= offset(dayNow(), -83)).length}일</b></div>${own ? '' : btn('둘만의 공간 만들기', 'newSpace', 'plus', 'tiny push', id)}</div></section>`;
  };
  const list = ids
    .map((k) => {
      const sent = follows(team.me, k),
        got = follows(k, team.me);
      return `<div class="row rosterRow wrap"><div class="flex">${personBubble(k)}<div><b>${esc(person(k))}</b><p class="hint">${friends(k) ? '친구' : sent ? '요청 보냄' : got ? '친구 요청이 왔습니다' : '같은 서버'}</p></div></div><div class="flex">${friends(k) ? icon('ellipsis', 'friendDetails', '친구 관리', k) : sent ? btn('요청 취소', 'unfriend', '', 'tiny', k) : (got ? btn('거절', 'unfriend', '', 'tiny', k) : '') + btn(got ? '수락' : '친구 신청', 'friend', 'user-plus', 'soft', k)}</div></div>`;
    })
    .join('');
  return `<div class="friendGrid"><div class="col"><div><h2>기록한 날</h2><p class="muted sm">서로 친구인 사람에게만 공개로 고른 날짜가 보입니다.</p></div>${[team.me, ...active].map(summaryCard).join('')}</div><section class="card pad"><div class="row wrap"><h3>서버 사용자 ${ids.length + 1}명</h3>${me.inviter && !me.admin ? btn('새 사용자 초대', 'inviteUser', 'user-plus', 'tiny') : ''}</div>${list || empty('아직 다른 사용자가 없습니다', canInvite() ? '' : '새 사용자 초대는 서버 관리자에게 요청하세요.')}</section></div>`;
}
function friendDetails(k) {
  const days = team.people[k]?.days || [];
  modal(
    person(k),
    `<div class="col"><p class="detail">공개한 날짜 · ${days.length}일</p><div class="flex wrap">${[...days]
      .sort()
      .reverse()
      .map((d) => `<span class="tag">${esc(d)}</span>`)
      .join('')}</div>${btn('친구 삭제', 'askUnfriend', 'user-minus', '', k)}</div>`,
  );
}
function chooseDays() {
  const marked = new Set(myAccount().days || []);
  const all = [...new Set([...marked, ...writtenDays()])].sort().reverse();
  modal(
    '친구에게 표시할 날짜',
    `<p class="detail">체크한 날짜만 서버에 저장합니다. 모든 친구에게 해당 날짜에 기록했다는 사실이 표시됩니다. 본문, 프로젝트, 파일은 보내지 않습니다.</p><div class="row subt"><b>기록 날짜</b>${btn('전체 해제', 'uncheckDays', '', 'tiny')}</div>` +
      (all
        .map(
          (d) =>
            `<label class="choice"><input type="checkbox" data-shareday="${esc(d)}" ${marked.has(d) ? 'checked' : ''}>${esc(d)} · ${esc(weekday(d))}</label>`,
        )
        .join('') || empty('내 일지에 기록한 날짜가 없습니다')),
    btn('취소', 'close') + btn('적용', 'saveDays', '', 'primary'),
  );
}

const repliesOf = (id) => roomNow().posts.filter((p) => p.parent === id);
// A server that does not know threads would file a reply as an ordinary post.
const canReply = () => !!team.threads;
const imageType = (f) => {
  const ext = /\.(png|jpe?g|gif|webp)$/i.exec(f.name)?.[1].toLowerCase();
  // shortcut: a larger picture is only a file, as each one shown is fetched whole.
  return ext && f.size <= 16 << 20 ? 'image/' + ext.replace('jpg', 'jpeg') : '';
};
function sharedFile(p, f) {
  const key = p.id + ':' + f.id,
    keep = btn('내 일지에 저장', 'takeFile', 'download', 'tiny', key);
  if (imageType(f))
    return `<figure class="shot"><button class="shotView" data-view-image="${key}" title="크게 보기" aria-label="${esc(f.name)} 크게 보기"><img data-shared-image="${key}" alt="${esc(f.name)}"></button>
 <figcaption class="flex"><span class="truncate grow hint">${esc(f.name)}</span>${canReply() ? `<button class="btn tiny" data-draw="on:${key}">${ic('pencil', 16)}이어 그리기</button>` : ''}${keep}</figcaption></figure>`;
  return `<div class="lectureLine flex">${ic('file', 17)}<div class="grow"${!app.demo && isPaper(f.name) ? ` data-shared-pdf="${key}" role="button" tabindex="0"` : ''}><span class="truncate strong">${esc(f.name)}</span><small class="muted">${bytes(+f.size)}</small></div>${keep}</div>`;
}
function sharedPost(p, r, inThread = false) {
  const own = team.me === p.author,
    at = new Date(p.created),
    day = iso(at),
    time = (day === p.date ? '' : short(day) + ' ') + at.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' }),
    replies = inThread || p.parent ? 0 : repliesOf(p.id).length;
  const head = `<div class="row gap4"><div class="flex grow"><span class="face" style="--person:${roomPalette[Math.max(0, r.people.indexOf(p.author)) % roomPalette.length]}">${esc(Array.from(person(p.author))[0])}</span><strong class="truncate">${esc(person(p.author))}</strong>${own ? '<span class="tag">나</span>' : ''}<span class="hint">${esc(time)}</span></div>
   <div class="flex gap4">${own && !isEditing(p.id) && (!p.parent || canReply()) ? icon('pencil', 'editPost', p.parent ? '댓글 편집' : '기록 편집', p.id, 'small', 15) : ''}${own || r.owner === team.me ? icon('trash-2', 'askRemovePost', p.parent ? '댓글 삭제' : '공유 기록 삭제', p.id, 'small', 15) : ''}</div></div>`;
  const cls = 'post' + (p.parent ? ' reply' : '');
  if (isEditing(p.id))
    return `<article class="${cls} editing" data-post="${p.id}">${head}${composer('e:' + p.id, {
      label: '저장',
      placeholder: '내용',
      base: p.text,
      note: p.files?.length || p.lectures?.length ? '지금 첨부는 그대로 남습니다. 빼려면 글을 지우고 다시 올리세요.' : '',
    })}</article>`;
  return `<article class="${cls}" data-post="${p.id}"${inThread || p.parent ? '' : ` data-open="${p.id}"`}>
   ${head}
   ${p.text ? `<div class="postText md">${md(p.text)}</div>` : ''}
   ${p.ask ? `<p class="postText accentLine"><b>${r.mode === 'study' ? '질문' : '논의할 점'}</b><span>${esc(p.ask)}</span></p>` : ''}
   ${p.next ? `<p class="postText accentLine"><b>다음 할 일</b><span>${esc(p.next)}</span></p>` : ''}
   ${(p.lectures || []).map((l, i) => `<div class="lectureLine flex">${ic('circle-play', 17)}${lectureLink(l)}${btn('내 일지에 저장', 'saveSharedLecture', 'download', 'tiny', p.id + ':' + i)}</div>`).join('')}
   ${(p.files || []).map((f) => sharedFile(p, f)).join('')}
   ${!inThread && !p.parent && (replies || canReply()) ? `<button class="link replyLink" ${attrs('openThread', p.id)}>${ic('messages-square', 15)}${replies ? '댓글 ' + replies + '개' : '댓글 달기'}</button>` : ''}
 </article>`;
}
function chips(what) {
  const d = roomDrafts.get(draftKey(what));
  if (!d) return '';
  const chip = (kind, i, mark, name) =>
    `<span class="chip">${mark}<span class="truncate">${esc(name)}</span><button class="icon small" data-compose="drop" data-v="${kind}:${i}" title="빼기" aria-label="${esc(name)} 빼기">${ic('x', 13)}</button></span>`;
  return [
    ...d.uploads.map((f, i) => chip('uploads', i, /^image\/(png|jpeg|gif|webp)$/.test(f.type) ? `<img src="${thumbnail(f)}" alt="">` : ic('file', 15), f.name)),
    ...d.journal.map((f, i) => chip('journal', i, ic('paperclip', 15), f.name)),
    ...d.lectures.map((l, i) => chip('lectures', i, ic('circle-play', 15), l.title)),
  ].join('');
}
const previews = new WeakMap();
function thumbnail(file) {
  if (!previews.has(file)) previews.set(file, URL.createObjectURL(file));
  return previews.get(file);
}
function composer(what, { label = '올리기', placeholder, base = '', note = '' }) {
  const d = roomDrafts.get(draftKey(what)),
    tool = (name, mark, text) => `<button class="link" data-compose="${name}">${ic(mark, 15)}${text}</button>`;
  return `<div class="composer" data-composer="${what}">
 <md-text id="${what === 'new' ? 'roomDraft' : what[0] === 'r' ? 'replyDraft' : 'editDraft'}" class="write" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}" value="${esc(d ? d.text : base)}"></md-text>
 <div class="chips">${chips(what)}</div>
 ${note ? `<p class="hint">${esc(note)}</p>` : ''}
 <div class="composeBar">${tool('attach', 'paperclip', '파일')}<button class="link" data-draw="${what}">${ic('pencil', 15)}그림</button>${tool('mine', 'import', '내 일지에서 가져오기')}
 <span class="push flex">${what[0] === 'e' ? '<button class="btn tiny" data-compose="cancel">취소</button>' : ''}${btn(label, 'savePost', 'send', 'primary tiny', what)}</span></div></div>`;
}
function teamJournal() {
  const r = roomNow(),
    d = roomDate(),
    shown = d.slice(0, 7);
  const study = r.mode === 'study';
  const posts = r.posts.filter(
    (p) => !p.parent && (!actor || actor === p.author) && (!filesOnly || p.files?.length || p.lectures?.length),
  );
  roomData = indexRoom(posts);
  const rows = roomData.get(d)?.posts || [];
  const filters = `<div class="row wrap roomFilters"><div class="flex"><select aria-label="작성자" id="whoPosts"><option value="">모든 멤버</option>${r.people.map((id) => `<option value="${esc(id)}" ${id === actor ? 'selected' : ''}>${esc(person(id))}</option>`).join('')}</select>
 <label class="flex sm"><input type="checkbox" id="onlyFiles" ${filesOnly ? 'checked' : ''}>자료가 있는 글만</label></div>
 ${actor || filesOnly ? btn('필터 해제', 'clearFeed', 'x', 'tiny') : `<span class="muted sm">${rows.length}건</span>`}</div>`;
  const controls = `<div class="sharedCompose">${composer('new', { placeholder: '진행한 일이나 의견을 남기세요' })}
 <span class="hint" id="roomDraftState">${roomDrafts.has(draftKey()) ? unsentNote : ''}</span></div>`;
  const feed = rows.length
    ? rows.map((p) => sharedPost(p, r)).join('')
    : actor || filesOnly
      ? empty('조건에 맞는 기록이 없습니다', '필터를 해제하거나 다른 날짜를 선택하세요.')
      : '';
  const activity = `<section class="card activity"><div class="row"><div class="flex activityTitle">${study ? '스터디 활동' : '프로젝트 활동'}</div><button data-a="roomActivity" class="link">멤버별 보기</button></div><div id="miniGrass"></div></section>`;
  const label = r.goal || '이 공간의 멤버와 서버 운영자가 볼 수 있습니다.';
  return `<div class="home sharedHome">
  <section class="board" data-mode="${roomDisplay}">${calendarTools(shown, roomDisplay, true)}${calendarGrid(shown, d, roomData)}${roomList(roomData)}${activity}</section>${grip}
  <section id="sharedBook" class="book card" aria-label="${esc(r.name)} · ${d}">
   ${dateBanner(d, icon('calendar-days', 'roomJump', '날짜로 이동', '', '', 18))}
   <div class="sharedBody">
    <button class="roomGoal flex" data-a="roomActivity" title="${esc(label)}">${ic(study ? 'graduation-cap' : 'folder', 18)}<span class="truncate grow">${esc(label)}</span>${ic('chevron-right', 14)}</button>
    ${filters}${controls}${feed}
   </div>
   <div class="row editorFooter"><span class="flex hint">${ic('users', 15)}${r.people.length}명 참여</span><span class="hint" id="syncTime">${app.demo ? '체험용 공간' : '방금 불러옴'}</span></div>
  </section></div>`;
}
const unsentNote = '아직 올리기 전 · 앱을 닫으면 사라집니다';

// A thread takes the whole page: the post, its replies and a box that stays at the bottom.
function threadView() {
  const p = postByID(threadID);
  return `<div class="thread">
 <div class="threadBar flex"><button class="btn tiny" data-thread="close">${ic('chevron-left', 16)}공동 일지</button><span class="truncate strong">${esc(long(p.date) + ' ' + weekday(p.date))}</span><span class="hint push" id="syncTime"></span></div>
 <section class="card threadPosts sharedBody" id="threadPosts" aria-label="글과 댓글"></section>
 <div class="threadFoot">${canReply() ? composer('r:' + p.id, { placeholder: '댓글을 남기세요' }) : '<p class="hint">댓글을 달려면 서버를 새 버전으로 업데이트해야 합니다.</p>'}</div></div>`;
}
// Only what changed is replaced, so the box being typed in and the scroll place stay as they are.
function updateThread() {
  const box = $('#threadPosts'),
    r = roomNow(),
    root = postByID(threadID),
    replies = repliesOf(threadID),
    atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 40,
    old = new Map([...box.children].map((el) => [el.dataset.post, el]));
  let added = false,
    at = box.firstElementChild;
  for (const p of [root, { id: 'count' }, ...replies]) {
    let el = old.get(p.id);
    const html =
      p.id === 'count'
        ? `<div class="replyCount hint" data-post="count">${replies.length ? '댓글 ' + replies.length + '개' : '아직 댓글이 없습니다'}</div>`
        : sharedPost(p, r, true);
    // A post being edited is left alone until its edit ends.
    if (!el || (el.html !== html && !(isEditing(p.id) && el.classList.contains('editing')))) {
      const t = document.createElement('template');
      t.innerHTML = html.trim();
      const next = t.content.firstChild;
      next.html = html;
      added ||= !el && box.childElementCount > 0;
      if (el) {
        if (at === el) at = next;
        el.replaceWith(next);
      }
      el = next;
    }
    old.delete(p.id);
    if (el === at) at = at.nextElementSibling;
    else box.insertBefore(el, at);
  }
  for (const el of old.values()) el.remove();
  fillImages();
  if (added && atEnd) scrollTo(0, document.documentElement.scrollHeight);
}
function openThread(id) {
  const p = postByID(id);
  if (!p || p.parent) return;
  if (!threadID) feedScroll = scrollY;
  closeModal();
  spaceTab = 'log';
  threadID = id;
  spacesView();
  scrollTo(0, 0);
}
function closeThread() {
  threadID = '';
  spacesView();
  scrollTo(0, feedScroll);
}

// Pictures of posts, fetched like a shared PDF. One at a time, as the server takes few requests at once.
const pictures = new Map(); // sha256 -> { url, size }
let pictureQueue = Promise.resolve();
function sharedImage(room, post, f) {
  const job = pictureQueue.then(async () => {
    if (!pictures.has(f.sha256)) {
      const { data } = await pdfSource({ size: +f.size, shared: { room, post, file: f } });
      pictures.set(f.sha256, { url: URL.createObjectURL(new Blob([data], { type: imageType(f) })), size: +f.size });
      let total = [...pictures.values()].reduce((n, x) => n + x.size, 0);
      for (const [sha, x] of pictures)
        if (total > 96 << 20 && sha !== f.sha256) URL.revokeObjectURL(x.url), pictures.delete(sha), (total -= x.size);
    }
    return pictures.get(f.sha256).url;
  });
  pictureQueue = job.catch(() => {});
  return job;
}
const fileByKey = (key) => {
  const [post, id] = key.split(':');
  return { post, file: postByID(post)?.files?.find((f) => f.id === id) };
};
function fillImages() {
  for (const img of $$('img[data-shared-image]:not([src])')) {
    const { post, file } = fileByKey(img.dataset.sharedImage),
      seen = file && pictures.get(file.sha256);
    if (seen) img.src = seen.url;
    else if (file)
      sharedImage(spaceID, post, file).then(
        (url) => (img.src = url),
        () => (img.alt = '그림을 불러오지 못했습니다 · 눌러서 다시 시도'),
      );
  }
}
async function viewImage(key) {
  const room = spaceID,
    { post, file } = fileByKey(key);
  if (!file) return;
  let url;
  try {
    url = await sharedImage(room, post, file);
  } catch (e) {
    return toast(e.message, true);
  }
  fillImages();
  modal(
    file.name,
    `<img class="bigImage" src="${url}" alt="${esc(file.name)}">`,
    (canReply() ? `<button class="btn" data-draw="on:${key}">${ic('pencil', 16)}이어 그리기</button>` : '') +
      btn('내 일지에 저장', 'takeFile', 'download', '', key),
    'imageBox',
  );
}

const attachLimit = '첨부는 20개까지, 파일당 128 MiB, 합계 256 MiB까지 올릴 수 있습니다.',
  tooMuch = (files) => files.length > 20 || files.some((f) => f.size > 128 << 20) || files.reduce((n, f) => n + f.size, 0) > 256 << 20;
// Adds files and drawings from this computer to a box, within what one post may carry.
function attachFiles(what, files) {
  const key = draftKey(what),
    d = roomDrafts.get(key) || draftStart(what);
  if (tooMuch([...d.uploads, ...files, ...d.journal])) return toast(attachLimit, true);
  d.uploads = [...d.uploads, ...files];
  roomDrafts.set(key, d);
  showAttached(what);
}
const draftStart = (what) => {
  const p = postByID(what.slice(2));
  // The day is kept for the time when the post is gone.
  return { ...(p && what[0] === 'e' ? blankDraft(p.text, p.created) : blankDraft()), date: p?.date };
};
function showAttached(what) {
  const box = $(`[data-composer="${what}"]`);
  if (box) box.querySelector('.chips').innerHTML = chips(what);
  if (what === 'new' && $('#roomDraftState')) $('#roomDraftState').textContent = roomDrafts.has(draftKey()) ? unsentNote : '';
}
// Keeps a box only while it differs from what it began with.
function keepDraft(what, d) {
  const base = what[0] === 'e' ? postByID(what.slice(2))?.text : '';
  // An edit keeps its box, and with it the version it started from, until it is saved or cancelled.
  if (what[0] !== 'e' && d.text === base && !d.uploads.length && !d.journal.length && !d.lectures.length)
    roomDrafts.delete(draftKey(what));
  else roomDrafts.set(draftKey(what), d);
  showAttached(what);
}
// The day a box belongs to, which is also the day whose journal it offers.
const composerDay = (what) => (what === 'new' ? roomDate() : postByID(what.slice(2)).date);
function attachMenu(button, what) {
  const d = roomDrafts.get(draftKey(what)) || draftStart(what);
  menu(
    button,
    '첨부',
    `<button class="menuitem" data-compose="device">${ic('upload', 17)}이 컴퓨터의 파일</button><div id="sourceChoices" data-for="${what}">${shareChoices(composerDay(what), d)}</div>`,
    btn('확인', 'close', '', 'primary'),
    'broad',
  );
  $('#overlay .modal').dataset.for = what;
}
// The day's journal as one text. It is sent only after it stands in the box.
function journalText(d) {
  const mine = normalize(entry(d));
  return [mine.work, ...dayTexts(mine).filter((t) => t.key !== 'work' && t.text.trim()).map((t) => t.title + '\n' + t.text)]
    .filter(Boolean)
    .join('\n\n');
}
const devicePicker = Object.assign(document.createElement('input'), { type: 'file', multiple: true, hidden: true, id: 'shareFiles' });
document.body.append(devicePicker);
devicePicker.addEventListener('change', () => {
  attachFiles(devicePicker.dataset.for, [...devicePicker.files]);
  devicePicker.value = '';
});

// These change only what is on the page, so they take no waiting screen as actions do.
document.addEventListener('click', async (e) => {
  if (locked || view !== 'spaces' || !team) return;
  const el = e.target.closest('[data-compose], [data-draw], [data-view-image], [data-thread]');
  if (!el) {
    const post = e.target.closest('.post[data-open]');
    // Clicking a post opens its thread, unless something on it was meant or its text is being selected.
    if (post && !e.target.closest('a, button, input, label, figure, md-text, .lectureLine') && getSelection().isCollapsed) openThread(post.dataset.open);
    return;
  }
  const { compose, draw, viewImage: image } = el.dataset;
  if (el.dataset.thread) return closeThread();
  if (image) return viewImage(image);
  if (draw === 'journal') return;
  if (draw) {
    let what = draw,
      background = null;
    if (draw.startsWith('on:')) {
      const key = draw.slice(3),
        { post, file } = fileByKey(key),
        p = postByID(post);
      if (!file) return;
      try {
        background = await sharedImage(spaceID, post, file);
      } catch (x) {
        return toast(x.message, true);
      }
      what = 'r:' + (p.parent || p.id);
    }
    // Asked before anything is drawn, with room for a large picture.
    const d = roomDrafts.get(draftKey(what)) || blankDraft();
    if (tooMuch([...d.uploads, ...d.journal, { size: 16 << 20 }])) return toast(attachLimit, true);
    const room = spaceID,
      picture = await drawBoard(background);
    if (!picture || spaceID !== room) return;
    if (what[0] === 'r' && threadID !== what.slice(2)) openThread(what.slice(2));
    attachFiles(what, [picture]);
    if (what[0] === 'r') $(`[data-composer="${what}"]`)?.scrollIntoView({ block: 'nearest' });
    return;
  }
  const what = el.closest('[data-composer]')?.dataset.composer || el.closest('[data-for]')?.dataset.for;
  if (compose === 'attach') attachMenu(el, what);
  else if (compose === 'device') {
    closeModal();
    devicePicker.dataset.for = what;
    devicePicker.click();
  } else if (compose === 'cancel') {
    roomDrafts.delete(draftKey(what));
    spacesView();
  } else if (compose === 'drop') {
    const [kind, i] = el.dataset.v.split(':'),
      d = roomDrafts.get(draftKey(what));
    d[kind].splice(+i, 1);
    keepDraft(what, d);
  } else if (compose === 'mine' || compose === 'mineShare') {
    const box = compose === 'mine' ? el.closest('[data-composer]').querySelector('md-text') : $('#postText'),
      text = journalText(compose === 'mine' ? composerDay(what) : postDate);
    if (!text) return toast('이 날짜의 일지에 쓴 글이 없습니다.');
    box.value = [box.value, text].filter(Boolean).join('\n\n');
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.focus();
  }
});
// ⌘Enter or Ctrl+Enter sends the box it is pressed in, and Esc leaves a thread.
document.addEventListener(
  'keydown',
  (e) => {
    if (view !== 'spaces' || locked) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      const send = e.target.closest?.('[data-composer]')?.querySelector('[data-a=savePost]') || e.target.closest?.('.postDialog')?.querySelector('[data-a=savePost]');
      if (!send) return;
      e.preventDefault();
      e.stopPropagation();
      send.click();
    } else if (e.key === 'Escape' && threadID && !e.isComposing && !picker && !$('#overlay .modal') && !$('#pdfReader') && !$('.sideOpen'))
      closeThread();
  },
  true,
);
function roomBox(peer = '', mode = 'project') {
  modal(
    '공간 만들기',
    `<div class="col"><label class="control">용도<select class="txt" id="roomKind"><option value="project">프로젝트</option><option value="study" ${mode === 'study' ? 'selected' : ''}>스터디</option></select></label>
 ${input('roomTitle', '공간 이름', '', mode === 'study' ? '예) 선형대수 아침 스터디' : '예) 목요일 랩 미팅')}
 ${input('roomGoal', '공통 목표 · 일정', '', '예) 매주 목요일 오전까지 결과와 질문 공유')}
 <p class="detail">${peer ? esc(person(peer)) + ' 님과 둘이 시작합니다.' : '나만 참여한 상태로 시작합니다. 만든 뒤 멤버를 초대하세요.'}</p></div>`,
    btn('취소', 'close') + btn('만들기', 'createSpace', 'plus', 'primary', peer),
  );
  $('#roomTitle').focus();
}
function membersBox() {
  const r = roomNow(),
    own = r.owner === team.me,
    others = Object.keys(team.people).filter((id) => !r.people.includes(id) && friends(id));
  const line = (id, body) =>
    `<div class="row rosterRow"><div class="flex">${personBubble(id)}${esc(person(id))}</div>${body}</div>`;
  modal(
    '멤버 관리 · ' + r.name,
    `<p class="detail">참여자는 이 공간의 이전 기록과 자료도 볼 수 있습니다.</p>${r.people.map((id) => line(id, id === r.owner ? '<span class="tag">공간 소유자</span>' : own ? btn('내보내기', 'askKick', '', 'tiny danger', id) : '')).join('')}
 ${own ? `<h3 class="subt">친구 추가</h3>${others.map((id) => line(id, btn('공간에 추가', 'askAdd', 'plus', 'tiny', id))).join('') || '<p class="hint">추가할 친구가 없습니다. 이미 같은 서버에 가입했다면 친구 탭에서 먼저 신청하세요.</p>'}${canInvite() || oldServer() ? '' : '<p class="hint">아직 서버에 없는 사람의 초대는 서버 관리자에게 요청하세요.</p>'}` : ''}`,
    own
      ? btn('친구 보기', 'spaceTab', 'users', '', 'friends') +
          (canInvite() || oldServer() ? btn('새 사용자 초대 코드', 'inviteRoom', 'ticket', 'primary') : '')
      : btn('공간 나가기', 'leaveRoom', 'log-out', 'danger'),
  );
}
function shareChoices(d, chosen = blankDraft()) {
  const local = normalize(entry(d));
  const has = (list, same) => (list.some(same) ? 'checked' : '');
  return (
    `<b>내 일지에서 선택</b><p class="hint">${esc(short(d))}의 첨부와 강의입니다. 고른 강의의 진도와 메모도 함께 공유됩니다.</p>` +
    local.lectures
      .map(
        (l, i) =>
          `<label class="choice"><input type="checkbox" data-lecture="${i}" ${has(chosen.lectures, (x) => x.url === l.url && x.title === l.title && x.progress === l.progress)}>${ic('link-2')}<div class="grow"><b>${esc(l.title)}</b><span class="truncate muted sm">${esc(l.url)} · ${esc(l.progress)}</span></div></label>`,
      )
      .join('') +
    local.files
      .map(
        (f) =>
          `<label class="choice"><input type="checkbox" data-sharefile="${esc(f.id)}" ${has(chosen.journal, (x) => x.id === f.id)} ${f.size > 134217728 ? 'disabled' : ''}>${ic('paperclip')}<div class="grow"><span class="truncate">${esc(f.name)}</span><small class="muted">${bytes(f.size)}</small></div></label>`,
      )
      .join('') +
    (!local.files.length && !local.lectures.length
      ? '<p class="hint subt">이 날짜에 첨부한 파일이나 강의 링크가 없습니다.</p>'
      : '')
  );
}
function chosenFrom(d) {
  const local = normalize(entry(d));
  return {
    journal: $$('[data-sharefile]:checked').map((x) => local.files.find((f) => f.id === x.dataset.sharefile)),
    lectures: $$('[data-lecture]:checked').map((x) => local.lectures[+x.dataset.lecture]),
  };
}
const postByID = (id) => roomNow()?.posts.find((p) => p.id === id);
// Sharing from the personal journal: the space and what to send, in one step.
function shareBox() {
  postDate = selected;
  modal(
    long(postDate) + ' 기록 공유',
    `<div class="col">
 <label class="control">공간<select class="txt" id="shareRoom">${Object.values(team.rooms)
   .map((x) => `<option value="${esc(x.id)}" ${x.id === spaceID ? 'selected' : ''}>${esc(x.name)} · ${x.people.length}명</option>`)
   .join('')}</select></label>
 <div class="control"><md-text id="postText" class="txt" aria-label="보낼 글" placeholder="진행한 일이나 의견을 남기세요"></md-text>
 <button class="link" data-compose="mineShare">${ic('import', 15)}내 일지에서 가져오기</button></div>
 <div id="sourceChoices">${shareChoices(postDate)}</div>
 <p class="hint">여기 보이는 글과 고른 항목만 공간 멤버와 서버 운영자에게 보냅니다.</p></div>`,
    btn('취소', 'close') + btn('올리기', 'savePost', 'send', 'primary', 'share'),
    'postDialog',
  );
}
function takeItem(key, lecture = false) {
  const [post, id] = key.split(':'),
    p = postByID(post),
    obj = lecture ? p.lectures[+id] : p.files.find((f) => f.id === id);
  modal(
    '내 일지에 저장',
    `<div class="col"><p class="detail">${esc(lecture ? obj.title : obj.name)}<br>이 컴퓨터의 개인 일지에 저장합니다.</p>${input('takeDate', '저장할 날짜', p.date, '', 'date')}</div>`,
    btn('취소', 'close') +
      btn('저장', lecture ? 'copyLecture' : 'roomDownload', 'download', 'primary', key),
  );
}
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'roomQuery') matchRoom(t.value);
  const what = t.tagName === 'MD-TEXT' && t.closest('[data-composer]')?.dataset.composer;
  if (what) {
    const d = roomDrafts.get(draftKey(what)) || draftStart(what);
    d.text = t.value;
    keepDraft(what, d);
  }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  const what = t.closest?.('#sourceChoices[data-for]')?.dataset.for;
  if (what) {
    const d = roomDrafts.get(draftKey(what)) || draftStart(what),
      picked = chosenFrom(composerDay(what));
    keepDraft(what, { ...d, ...picked });
  }
  if (['whoPosts', 'onlyFiles'].includes(t.id)) {
    actor = $('#whoPosts').value;
    filesOnly = $('#onlyFiles').checked;
    spacesView();
  }
});

async function teamChange(op, params = {}, message = '') {
  const result = await space(op, params);
  setTeam(result);
  closeModal();
  spacesView();
  if (message) toast(message);
}
async function spaceActions(a, v, el) {
  const r = roomNow(),
    target = { room: spaceID, peer: v };
  switch (a) {
    case 'shareDay':
      await openSpaces();
      if (roomNow()) shareBox();
      else toast('공동 공간에 참여하면 이날의 일지를 공유할 수 있습니다.');
      break;
    case 'setNickBox':
      modal(
        '닉네임 변경',
        input('nextNick', '서버 닉네임', myAccount().nick),
        btn('취소', 'close') + btn('저장', 'changeNick', '', 'primary'),
        'compact',
      );
      break;
    case 'changeNick':
      await teamChange('nickname', { nick: value('#nextNick') }, '닉네임을 변경했습니다.');
      break;
    case 'relayBox':
      relayBox();
      break;
    case 'enableRelay': {
      const addr = value('#relayAddr');
      if (!addr) throw Error('공개 주소를 입력하세요.');
      try {
        hostInfo = await api('host', { op: 'relay', host: addr });
        await openSpaces();
        toast('외부 연결이 확인됐습니다. 지금 발급하는 코드는 NetBird 없이 쓸 수 있습니다.');
      } catch (e) {
        hostInfo = await api('host');
        spacesView();
        throw e;
      }
      break;
    }
    case 'relayOff':
      confirmBox(
        '외부 초대를 끌까요?',
        '외부 기기 연결도 끊깁니다. 기존 계정과 기록은 남습니다. 서비스 주소를 완전히 닫으려면 NetBird의 해당 서비스도 비활성화하세요.',
        'relayStop',
        '끄기',
      );
      break;
    case 'relayStop':
      await api('host', { op: 'relay-off' });
      await openSpaces();
      break;
    case 'hostBox':
      hostBox();
      break;
    case 'addressBox':
      modal(
        'NetBird 주소 변경',
        `<div class="col"><p class="detail">서버와 각 기기에서 새 주소를 입력하세요. 기존 서버 인증서를 계속 사용합니다.</p>${input('newAddress', '서버의 NetBird IPv4 주소', hostInfo.ip)}${hostInfo.host ? '<p class="hint">현재 기기에서 선택 가능한 주소 · ' + esc(hostInfo.ips.join(', ') || '없음') + '</p>' : ''}</div>`,
        btn('취소', 'close') + btn('변경', 'setAddress', '', 'primary'),
      );
      break;
    case 'setAddress':
      await api('host', { op: 'address', host: value('#newAddress') });
      await openSpaces();
      break;
    case 'reloadIPs':
      hostInfo = await api('host');
      hostBox();
      break;
    case 'startHub':
      try {
        hostInfo = await api('host', { op: 'start', host: value('#hostIP'), nick: value('#hostNick') });
      } catch (e) {
        if ((await api('host')).enabled) await openSpaces();
        throw e;
      }
      await openSpaces();
      toast('공동 공간 서버를 시작했습니다.');
      break;
    case 'stopHub':
      confirmBox(
        '서버를 중지할까요?',
        '모든 멤버의 연결이 끊깁니다. 진행 중인 공유 작업이 없는지 확인하세요.',
        'stopNow',
        '서버 중지',
      );
      break;
    case 'stopNow':
      await api('host', { op: 'stop' });
      await openSpaces();
      break;
    case 'joinBox':
      joinBox();
      break;
    case 'joinHub': {
      const r = await space('join', { nick: value('#memberNick'), token: value('#inviteCode') });
      // An access code only names the server, and signing in follows.
      if (r.me) setTeam(r);
      choosing = false;
      hostInfo = await api('host');
      closeModal();
      spacesView();
      break;
    }
    case 'otherServer':
      choosing = true;
      spacesView();
      break;
    case 'memberMenu':
      memberMenu(el, v);
      break;
    case 'setInviter':
      await teamChange('inviter', { peer: v, mode: team.people[v].inviter ? 'off' : 'on' }, '초대 권한을 바꿨습니다.');
      break;
    case 'askAdmin':
      confirmBox(
        team.people[v].admin ? '관리자 해제' : '관리자로 지정',
        person(v) +
          (team.people[v].admin
            ? ' 님은 더 이상 서버를 관리할 수 없습니다.'
            : ' 님이 가입 승인, 비밀번호 초기화, 접근 취소를 포함해 서버를 모두 관리할 수 있습니다.'),
        'setAdmin',
        team.people[v].admin ? '해제' : '지정',
        v,
      );
      break;
    case 'setAdmin':
      await teamChange('admin', { peer: v, mode: team.people[v].admin ? 'off' : 'on' }, '관리자를 바꿨습니다.');
      break;
    case 'renameBox':
      modal(
        '서버 이름',
        input('serverName', '40자까지, 비우면 ‘공동 공간’', team.name || '', '예) 우리 가족, 선형대수 스터디'),
        btn('취소', 'close') + btn('저장', 'rename', '', 'primary'),
        'compact',
      );
      break;
    case 'rename':
      await teamChange('rename', { title: value('#serverName') }, '서버 이름을 저장했습니다.');
      break;
    case 'accessCode': {
      const r = await space('access');
      modal(
        '접속 코드',
        `<div class="col"><p class="detail">서버 주소만 담은 코드입니다. 받은 사람은 ‘초대 코드 입력’에 붙여 넣고 로그인하거나 가입을 신청합니다.</p><textarea class="txt" readonly id="joinCode" spellcheck="false" rows="4">${esc(r.code)}</textarea>${r.external ? '' : '<p class="hint">내부망 전용입니다. 같은 망의 기기에서만 연결됩니다.</p>'}</div>`,
        btn('닫기', 'close') + btn('코드 복사', 'copyInvite', 'copy', 'primary'),
      );
      break;
    }
    case 'login':
      await enter('login', '#loginName', $('#loginPass').value.normalize('NFC'), v);
      break;
    case 'signupBox':
      signupBox(value('#loginName'), btn('신청', 'signup', '', 'primary', v));
      break;
    case 'signup':
      await enter('signup', '#signName', typedTwice('#signPass'), v);
      // A server from before the approval lets the new member in at once.
      if (!asked) toast('가입했습니다.');
      break;
    case 'passwordBox':
      passwordBox();
      break;
    case 'savePassword':
      await teamChange(
        'password',
        { peer: v, password: typedTwice('#newPass') },
        '비밀번호를 저장했습니다.',
      );
      break;
    case 'signups':
      await teamChange(
        'signups',
        { mode: team.open ? 'off' : 'on' },
        team.open
          ? '가입 신청을 막았습니다. 초대 코드는 계속 쓸 수 있습니다.'
          : oldServer()
            ? '이 서버는 이전 버전이라 승인 없이 바로 가입됩니다.'
            : '가입 신청을 받습니다. 신청은 ‘서버 관리’에서 승인합니다.',
      );
      break;
    case 'approve':
      await teamChange('approve', { peer: v }, '가입을 승인했습니다.');
      break;
    case 'askRefuse':
      confirmBox(
        '가입 신청 거절',
        (team.requests.find((p) => p.id === v)?.nick || '') + ' 님의 신청과 계정을 지웁니다.',
        'refuse',
        '거절',
        v,
      );
      break;
    case 'refuse':
      await teamChange('refuse', { peer: v }, '가입 신청을 거절했습니다.');
      break;
    case 'askWithdraw':
      confirmBox(
        '가입 신청을 취소할까요?',
        '신청한 계정을 서버에서 지웁니다. 개인 일지는 그대로입니다.',
        'confirmOut',
        '신청 취소',
      );
      break;
    case 'resetLogin':
      await invite('recover', '', v);
      break;
    case 'signOut':
      confirmBox(
        '이 기기에서 로그아웃할까요?',
        team.password
          ? '닉네임과 비밀번호로 다시 로그인할 수 있습니다.'
          : '비밀번호가 없는 계정입니다. 다시 들어오려면 다른 내 기기의 연결 코드나 관리자가 만든 비밀번호 초기화 코드가 필요합니다.',
        'confirmOut',
        '로그아웃',
      );
      break;
    case 'confirmOut':
      await space('signout');
      roomDays.clear();
      roomDrafts.clear();
      spaceID = '';
      spaceTab = 'log';
      await openSpaces();
      break;
    case 'forgetHub':
      confirmBox(
        '기기 연결을 지울까요?',
        '이 기기에서만 연결 정보를 지웁니다. 서버에서는 접근 권한이 유지됩니다. 다시 접속하려면 새 코드가 필요합니다.',
        'confirmForget',
        '연결 지우기',
      );
      break;
    case 'confirmForget':
      await api('host', { op: 'forget' });
      roomDays.clear();
      roomDrafts.clear();
      spaceID = '';
      spaceTab = 'log';
      await openSpaces();
      break;
    case 'serverSettings':
      serverSettings();
      break;
    case 'refreshSpace':
      await openSpaces();
      break;
    case 'askPair':
      confirmBox(
        '내 다른 기기 연결',
        '이 코드를 쓰면 현재 계정과 같은 권한으로 접속합니다. 친구에게는 새 사용자 초대 코드를 발급해 주세요.',
        'pairDevice',
        '내 기기 코드 발급',
        '',
        false,
      );
      break;
    case 'pairDevice':
      await invite('pair');
      break;
    case 'inviteUser':
      await invite('invite');
      break;
    case 'inviteRoom':
      await invite('invite', spaceID);
      break;
    case 'copyInvite':
      await copyText($('#joinCode').value);
      break;
    case 'cancelCodes':
      confirmBox('사용 전인 모든 코드 만료', '이미 등록한 기기는 계속 연결됩니다.', 'cancelNow', '만료');
      break;
    case 'cancelNow':
      await teamChange('cancel-invites', {}, '코드가 만료되었습니다.');
      break;
    case 'spaceTab':
      spaceTab = v;
      threadID = '';
      closeModal();
      spacesView();
      break;
    case 'friendDetails':
      friendDetails(v);
      break;
    case 'friend':
      await teamChange(
        'friend',
        { peer: v },
        follows(v, team.me) ? '친구가 되었습니다.' : '친구 신청을 보냈습니다.',
      );
      break;
    case 'askUnfriend':
      confirmBox(
        '친구 삭제',
        person(v) + ' 님과 서로의 활동 날짜 표시를 중지합니다. 공동 공간 멤버 자격은 유지됩니다.',
        'unfriend',
        '삭제',
        v,
      );
      break;
    case 'unfriend':
      await teamChange('unfriend', { peer: v });
      break;
    case 'askRevoke':
      confirmBox(
        '서버 접근 취소',
        person(v) +
          ' 님의 모든 기기와 멤버 자격을 해제합니다. 다른 멤버가 없는 소유 공간은 삭제되고 나머지 소유 공간은 다른 참여자에게 이전됩니다. 서버에 있던 그 사람의 동기화한 일지도 지워집니다. 사용 전인 모든 초대 코드도 만료됩니다.',
        'revoke',
        '접근 취소',
        v,
      );
      break;
    case 'revoke':
      await teamChange('revoke', { peer: v });
      break;
    case 'chooseDays':
      chooseDays();
      break;
    case 'uncheckDays':
      $$('[data-shareday]').forEach((x) => (x.checked = false));
      break;
    case 'saveDays':
      await teamChange(
        'days',
        { days: $$('[data-shareday]:checked').map((x) => x.dataset.shareday) },
        '친구에게 표시할 날짜를 저장했습니다.',
      );
      break;
    case 'newSpace':
      roomBox(v);
      break;
    case 'studySpace':
      roomBox('', 'study');
      break;
    case 'createSpace': {
      const data = await space('create', {
        peer: v,
        mode: value('#roomKind'),
        goal: value('#roomGoal'),
        title: value('#roomTitle'),
      });
      setTeam(data);
      clearFeed();
      spaceTab = 'log';
      closeModal();
      spacesView();
      break;
    }
    case 'roomMode':
      roomDisplay = v;
      spacesView();
      break;
    case 'roomJump':
      roomJump();
      break;
    case 'goRoomDate':
      if ($('#jump').reportValidity()) selectRoomDay($('#jump').value);
      break;
    case 'roomToday':
      selectRoomDay(dayNow());
      break;
    case 'roomMonth':
      selectRoomDay(plusMonth(roomDate().slice(0, 7), +v) + '-01', false);
      break;
    case 'roomDay':
      selectRoomDay(v);
      break;
    case 'roomActivity':
      roomActivity();
      break;
    case 'roomSearch':
      roomSearch();
      break;
    case 'roomResult':
      threadID = '';
      clearFeed();
      selectRoomDay(v);
      break;
    case 'chooseRoom':
      roomPicker(el);
      break;
    case 'openSpace':
      if (!team.rooms[v]) break;
      closeModal();
      document.body.classList.remove('sideOpen');
      spaceID = v;
      spaceTab = 'log';
      threadID = '';
      roomDisplay = 'month';
      clearFeed();
      spacesView();
      break;
    case 'clearFeed':
      clearFeed();
      spacesView();
      break;
    case 'members':
      membersBox();
      break;
    case 'askAdd':
      confirmBox(
        '공간에 추가',
        person(v) + ' 님에게 ' + r.name + '의 기존 기록과 자료도 공개됩니다.',
        'memberAdd',
        '추가',
        v,
        false,
      );
      break;
    case 'memberAdd':
      await teamChange('add', target);
      break;
    case 'askKick':
      confirmBox(
        '이 공간에서 내보내기',
        person(v) + ' 님의 공간 접근을 해제합니다. 이전 기록과 내려받은 사본은 유지됩니다.',
        'memberKick',
        '내보내기',
        v,
      );
      break;
    case 'memberKick':
      clearFeed();
      await teamChange('kick', target);
      break;
    case 'leaveRoom':
      confirmBox(
        '공간에서 나갈까요?',
        '공유한 자료와 기록은 남습니다. 다시 들어오려면 소유자의 초대가 필요합니다.',
        'memberLeave',
        '나가기',
      );
      break;
    case 'memberLeave':
      clearFeed();
      await teamChange('leave', target);
      break;
    case 'openThread':
      openThread(v);
      break;
    case 'editPost':
      roomDrafts.set(draftKey('e:' + v), draftStart('e:' + v));
      spacesView();
      $(`[data-composer="e:${v}"] md-text`).focus();
      break;
    case 'savePost':
      await sendPost(v);
      break;
    case 'askRemovePost': {
      const replies = repliesOf(v).length;
      confirmBox(
        postByID(v)?.parent ? '댓글을 삭제할까요?' : '공유 기록을 삭제할까요?',
        (replies ? '댓글 ' + replies + '개도 함께 삭제됩니다. ' : '') +
          '공동 공간에서 이 글과 첨부 연결을 삭제합니다. 개인 일지와 이미 받은 사본은 유지됩니다.',
        'removePost',
        '삭제',
        v + ':' + replies,
      );
      break;
    }
    case 'removePost': {
      const [post, replies] = v.split(':');
      await teamChange('remove', { room: spaceID, post, replies: +replies });
      break;
    }
    case 'takeFile':
    case 'saveSharedLecture':
      takeItem(v, a === 'saveSharedLecture');
      break;
    case 'copyLecture':
    case 'roomDownload': {
      const [post, k] = v.split(':'),
        p = postByID(post),
        date = value('#takeDate');
      if (!date) throw Error('저장할 날짜를 확인하세요.');
      if (a === 'copyLecture') {
        const base = normalize(entry(date)),
          note = normalize(entry(date)),
          l = p.lectures[+k];
        if (!validURL(l.url)) throw Error('강의 링크를 확인하세요.');
        if (
          !note.lectures.some((x) => x.url === l.url && x.title === l.title && x.progress === l.progress)
        )
          note.lectures.push(l);
        state = (await api('save', { date, entry: note, base })).state;
      } else {
        state = (
          await space('download', {
            date,
            room: spaceID,
            post,
            peer: k,
            shared: p.files.find((x) => x.id === k),
          })
        ).state;
      }
      resetDraft();
      closeModal();
      drawSide();
      toast(short(date) + ' 개인 일지에 저장했습니다.');
      break;
    }
    default:
      return false;
  }
  return true;
}
async function sendPost(what) {
  let room = spaceID,
    date,
    d,
    post,
    parent = '';
  if (what === 'share') {
    room = value('#shareRoom');
    date = postDate;
    d = { ...blankDraft($('#postText').value), ...chosenFrom(date) };
  } else {
    post = what[0] === 'e' ? postByID(what.slice(2)) : undefined;
    parent = what[0] === 'r' ? what.slice(2) : post?.parent || '';
    date = what === 'new' ? roomDate() : postByID(what.slice(2)).date;
    d = roomDrafts.get(draftKey(what)) || draftStart(what);
  }
  const key = what === 'share' ? '' : draftKey(what);
  const meta = {
    op: 'publish',
    room,
    date,
    parent,
    text: d.text,
    // Posts written by older versions keep their question and next step.
    ask: post?.ask || '',
    next: post?.next || '',
    post: post?.id || '',
    revision: d.revision,
    files: d.journal.map((f) => f.id),
    lectures: [...(post?.lectures || []), ...d.lectures],
  };
  let updated,
    send = () => space('publish', meta);
  if (d.uploads.length) {
    const form = new FormData();
    form.append('meta', JSON.stringify(meta));
    d.uploads.forEach((f) => form.append('file', f, f.name));
    send = () => api('space', {}, form);
  }
  try {
    updated = await send();
  } catch (e) {
    // Pressed again, the box replaces what the other device wrote. Its version is taken only after saying so.
    if (!post || !e.message.startsWith('다른 기기에서 편집했습니다')) throw e;
    setTeam(await space('get'));
    spacesView();
    const now = postByID(post.id);
    if (!now) return; // removed meanwhile, and the words are in the box of the day
    d.revision = now.created;
    throw Error('다른 기기에서 먼저 고친 글입니다. 다시 저장하면 지금 쓴 내용으로 바뀝니다. 취소하면 그 글이 보입니다.');
  }
  roomDrafts.delete(key);
  closeModal();
  setTeam(updated);
  if (what === 'share') {
    spaceID = room;
    clearFeed();
    selectRoomDay(date);
  } else if (what === 'new') {
    clearFeed();
    selectRoomDay(date);
  } else if (what[0] === 'r' && threadID === parent) {
    const box = $(`[data-composer="${what}"]`);
    box.querySelector('md-text').value = '';
    showAttached(what);
    updateThread();
    scrollTo(0, document.documentElement.scrollHeight);
    box.querySelector('md-text').focus();
  } else spacesView();
  if (what === 'share') toast('공동 일지에 올렸습니다.');
}
// A waiting applicant learns of the approval on coming back to the window.
window.addEventListener('focus', () => {
  if (asked && view === 'spaces' && !$('#overlay .modal')) loadTeam();
  else if (threadID && view === 'spaces') watchRoom(0);
});
// Refresh only while a connected space is visible. Never replace a form while composing.
let roomTimer;
// An open thread in the window in use is a conversation, so it looks more often.
function watchRoom(wait = threadID && document.hasFocus() && !document.hidden ? 4000 : 15000) {
  clearTimeout(roomTimer);
  if (team && !app.demo && view === 'spaces') roomTimer = setTimeout(checkRoom, wait);
}
async function checkRoom() {
  // Again after an answer that takes long, not beside it.
  await lookAtRoom();
  watchRoom();
}
async function lookAtRoom() {
  if (
    !team ||
    view !== 'spaces' ||
    document.hidden ||
    locked ||
    $('#overlay .modal') ||
    Date.now() - lastFetched < (threadID ? 3000 : 12000)
  )
    return;
  const previous = team;
  try {
    const fresh = await space('get');
    if (
      locked ||
      view !== 'spaces' ||
      team !== previous ||
      $('#overlay .modal') ||
      // A thread is updated around the box being typed in, a page is drawn anew.
      (!threadID && inUse())
    )
      return;
    if (JSON.stringify(fresh) !== JSON.stringify(team)) {
      setTeam(fresh);
      // Another account, or a server that knows no replies, needs another box.
      if (threadID && postByID(threadID) && spaceTab === 'log' && fresh.me === previous.me && fresh.threads === previous.threads) {
        roomHeading();
        updateThread();
      } else keepList(spacesView);
    } else if ($('#syncTime')) $('#syncTime').textContent = '최신 기록 확인됨';
  } catch (e) {
    // The server answered that this account is gone. What is on the page is no longer ours to show.
    if (e.message.startsWith('접근할 수 없습니다') && team === previous && !$('#overlay .modal')) {
      team = null;
      syncError = e.message;
      spacesView();
    } else if ($('#syncTime')) $('#syncTime').textContent = '연결 대기 중 · 마지막 조회 내용';
  }
}
