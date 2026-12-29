'use strict';
let hostInfo = {},
  team = null,
  spaceID = '',
  spaceTab = 'log',
  syncError = '',
  postDate = '',
  actor = '',
  feedDay = '',
  filesOnly = false,
  lastFetched = 0;
const space = (op, params = {}) => api('space', { op, ...params });
const person = (id) => team?.people[id]?.nick || '이전 멤버';
const roomNow = () => team?.rooms?.[spaceID];
const myAccount = () => team?.people?.[team.me];
const modeTitle = (r) => (r.mode === 'study' ? '스터디' : '프로젝트');
const follows = (a, b) => team.edges.some((e) => e.From === a && e.To === b);
const friends = (id) => follows(team.me, id) && follows(id, team.me);
const incoming = () =>
  Object.keys(team.people).filter((id) => follows(id, team.me) && !follows(team.me, id)).length;
const setTeam = (t) => {
  team = t;
  syncError = '';
  lastFetched = Date.now();
  if (t.opened) spaceID = t.opened;
  if (!roomNow()) {
    spaceID = Object.keys(team.rooms)[0] || '';
    clearFeed();
  }
};
function clearFeed() {
  actor = '';
  feedDay = '';
  filesOnly = false;
}
async function fetchTeam() {
  hostInfo = await api('host');
  syncError = '';
  team = null;
  if (hostInfo.ip && (!hostInfo.host || hostInfo.running)) {
    try {
      setTeam(await space('get'));
    } catch (e) {
      syncError = e.message;
    }
  }
}
async function openSpaces() {
  if (view !== 'spaces') {
    spaceTab = 'log';
    clearFeed();
  }
  await fetchTeam();
  goView('spaces');
}
function netNote() {
  return `<div class="netHint"><b>개인 일지는 내 기기에 저장됩니다.</b><p>공동 공간에 직접 게시한 글·강의·파일과 공개하기로 고른 활동 날짜만 공유합니다. 서버 운영자는 공유한 내용을 볼 수 있습니다.</p></div>`;
}
function guestPanel() {
  const h = hostInfo;
  if (!h.host) return '';
  return `<div class="relayPanel"><div class="row wrap gap12"><div class="grow"><div class="flex">${ic('globe', 17)}<strong>외부 초대</strong><span class="tag">${h.relayReady ? '연결 확인됨' : '꺼짐'}</span></div><p class="sm">${h.relayReady ? esc(h.relay) + ' · 초대 코드만으로 참여할 수 있습니다.' : 'NetBird 설치 없이 참여할 수 있도록 서버에서 한 번 설정하세요.'}</p></div>${btn(h.relayReady ? '관리' : '외부 초대 설정', 'relayBox', 'settings', 'tiny')}</div></div>`;
}
function relayBox() {
  const h = hostInfo;
  modal(
    '외부 초대 설정',
    `<div class="col"><div class="shareWarn">${ic('users', 17)}<span><b>친구는 앱에 코드만 붙여 넣으면 됩니다.</b><br>서버에서 공동 공간 전용 연결을 엽니다. 개인 일지 화면은 이 주소로 제공되지 않습니다.</span></div>
 <ol class="relaySteps"><li>NetBird 관리 화면의 <b>Networking → Reverse Proxy → Services</b>에서 서비스를 추가합니다.</li><li><b>TLS 통과 방식 · 수신 포트 443</b> 또는 TCP 자동 포트를 고릅니다. 대상은 <b>이 컴퓨터(${esc(h.ip)})의 47832</b>입니다. PROXY Protocol은 꺼 두세요.</li><li>발급된 공개 도메인과 수신 포트를 아래에 입력합니다. 설정 후 초대한 사람만 계정과 자료에 접근합니다.</li></ol>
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
  if (h.ip) {
    return (
      heading(
        '공동 공간',
        esc(h.ip) + ' · TCP ' + esc(h.port),
        btn('다시 확인', 'refreshSpace', 'refresh-cw', 'soft'),
      ) +
      `<section class="card pad col"><h2>${h.host ? (h.enabled ? 'NetBird 연결 대기 중' : '서버가 꺼져 있습니다') : '서버에 연결하지 못했습니다'}</h2><p>${esc(syncError || (h.enabled ? 'NetBird에서 선택한 주소가 활성화되면 다시 연결을 시도합니다.' : '서버를 켜면 공동 공간을 사용할 수 있습니다.'))}</p><div class="flex wrap">${h.host ? (h.enabled ? btn('서버 중지', 'stopHub', 'power') : btn('서버 켜기', 'startHub', 'power', 'primary')) : btn('이 기기에서 연결 지우기', 'forgetHub')}</div>${!h.enabled && !h.guest ? btn('서버 주소 변경', 'addressBox', 'settings', 'tiny') : ''}${netNote()}</section>`
    );
  }
  return (
    heading(
      '친구와 함께 기록하기',
      '개인 일지와 별도로, 초대받은 사람끼리 연구와 공부 기록을 모읍니다.',
    ) +
    `<section class="joinArt card"><div class="hillSky">${art}</div><div><span class="eyebrow">DAYFOLIO  /  TOGETHER</span><h2>같은 목표, 각자의 기록</h2><p>목요일 발표까지 남은 일이나<br>오늘 공부한 강의를 함께 정리하세요.</p></div></section>
 <div class="two joinWays">
 <section class="card pad col joinPrimary"><span class="badgeIcon">${ic('ticket', 22)}</span><div><h2>초대 코드로 참여</h2><p>친구가 보낸 외부 초대 코드를 입력하세요. 별도 계정이나 NetBird 설치 없이 바로 참여할 수 있습니다.</p></div>${btn('초대 코드 입력', 'joinBox', 'arrow-right', 'primary')}</section>
 <section class="card pad col"><span class="badgeIcon">${ic('monitor', 22)}</span><div><h2>내 컴퓨터로 서버 열기</h2><p>항상 켜 두는 Mac mini 등에서 시작하세요. 외부 초대를 쓰려면 서버의 NetBird 중계 설정이 필요합니다.</p></div>${btn('서버 설정', 'hostBox', 'server', 'soft')}</section></div>${netNote()}`
  );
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
function joinBox() {
  modal(
    '초대 코드로 연결',
    `<div class="col"><label class="control">초대 코드<textarea class="txt" rows="4" id="inviteCode" autofocus spellcheck="false" placeholder="DF2-…"></textarea></label>${input('memberNick', '닉네임 · 선택', '', '비워 두면 자동 생성됩니다')}<p class="hint">DF2 코드는 이 앱만 필요합니다. DF1 코드는 내부망에서 사용합니다. 신뢰하는 사람이 보낸 코드만 입력하세요. 닉네임은 서버 사용자에게 표시됩니다.</p></div>`,
    btn('취소', 'close') + btn('연결', 'joinHub', 'arrow-right', 'primary'),
  );
}
function serverSettings() {
  const admin = myAccount().admin;
  modal(
    '연결 관리',
    `<div class="col"><div class="flex"><span class="badgeIcon">${ic('server')}</span><div><b>${esc(hostInfo.ip)} · TCP ${esc(hostInfo.port)}</b><p class="hint">${esc(myAccount().nick)} · ${admin ? '관리자' : '멤버'} · 연결됨</p></div></div>
 ${guestPanel()}<div>${info('user-round', '닉네임 변경', '이 서버에서 사용할 이름', 'setNickBox')}${info('laptop', '내 다른 기기 연결', '같은 계정으로 접속할 수 있는 10분짜리 코드', 'askPair')}
 ${admin ? info('user-plus', '서버에 새 사용자 초대', '친구의 첫 기기에서 한 번 사용 · 24시간 유효', 'inviteUser') + info('ban', '사용 전인 코드 모두 만료', '공간 초대와 내 기기 연결 코드 포함', 'cancelCodes') : ''}
 ${hostInfo.host ? info('power', '서버 중지', '모든 사람의 연결이 끊깁니다. 저장한 내용은 유지됩니다.', 'stopHub') : info('log-out', '이 기기 로그아웃', '개인 일지와 공동 공간은 유지됩니다.', 'signOut')}</div>${netNote()}</div>`,
  );
}
async function invite(kind, room = '') {
  const r = await space(kind, { room });
  const label = kind === 'pair' ? '내 기기 연결 코드' : room ? '공간 초대 코드' : '서버 초대 코드';
  const detail =
    kind === 'pair'
      ? '내 권한을 그대로 사용합니다. 타인에게 보내지 마세요. 10분 안에 내 기기에서 한 번만 입력하세요.'
      : (room ? '새 계정이 이 공간의 기존 자료와 기록도 볼 수 있습니다. ' : '') +
        '새 사용자를 위한 일회용 코드입니다. 24시간 이내에 신뢰하는 상대에게만 전달하세요.';
  modal(
    label,
    `<div class="col"><div class="shareWarn">${ic(r.external ? 'globe' : 'lock', 18)}<b>${r.external ? '외부 초대 · NetBird 설치 없이 사용' : '내부망 전용 · 같은 망에 연결된 기기에서만 사용'}</b></div><p class="detail">${esc(detail)}</p><textarea class="txt" readonly id="joinCode" spellcheck="false" rows="4">${esc(r.code)}</textarea><p class="hint">${r.external ? '상대방은 공동 공간 → 초대 코드 입력에서 붙여 넣으면 됩니다.' : '외부용 코드는 서버 기기에서 연결 관리 → 외부 초대 설정 후 다시 발급하세요.'}</p></div>`,
    (!r.external && hostInfo.host ? btn('외부 초대 설정', 'relayBox', 'globe', 'soft') : '') +
      btn('닫기', 'close') +
      btn('코드 복사', 'copyInvite', 'copy', 'primary'),
  );
}
function spacesView() {
  if (!team) {
    $('#main').innerHTML = onboarding();
    return;
  }
  const requests = incoming();
  $('#main').innerHTML =
    heading(
      '공동 공간',
      esc(myAccount().nick) +
        ' · ' +
        (app.demo
          ? '체험용 공간'
          : esc(hostInfo.ip) +
            (hostInfo.guest ? ' · 외부 연결' : team.external ? ' · 외부 초대 가능' : ' · 내부망')),
      `<div class="flex wrap">${icon('refresh-cw', 'refreshSpace', '새로고침')}${btn('연결 관리', 'serverSettings', 'settings')}${btn('공간 만들기', 'newSpace', 'plus', 'primary')}</div>`,
    ) +
    `<div class="flex wrap tools">${segment(
      'spaceTab',
      [
        ['log', 'notebook-pen', '진행 일지'],
        ['friends', 'users', '친구' + (requests ? ' · ' + requests : '')],
      ],
      spaceTab,
    )}<span class="push hint" id="syncTime">${app.demo ? '예시 데이터' : '방금 불러옴'}</span></div>` +
    (hostInfo.host && !hostInfo.relayReady ? guestPanel() : '') +
    (spaceTab === 'friends' ? friendView() : teamJournal());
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
  <div class="flex wrap heatRow">${miniWeeks(days)}<div><div class="muted xs">최근 12주</div><b>${days.filter((d) => d <= dayNow() && d >= offset(dayNow(), -83)).length}일</b></div>${own ? '' : btn('둘이 시작하기', 'newSpace', 'plus', 'tiny push', id)}</div></section>`;
  };
  const list = ids
    .map((k) => {
      const sent = follows(team.me, k),
        got = follows(k, team.me);
      return `<div class="row rosterRow wrap"><div class="flex">${personBubble(k)}<div><b>${esc(person(k))}</b><p class="hint">${friends(k) ? '친구' : sent ? '요청 보냄' : got ? '친구 요청이 왔습니다' : '같은 서버'}</p></div></div><div class="flex">${friends(k) ? '' : sent ? btn('요청 취소', 'unfriend', '', 'tiny', k) : (got ? btn('거절', 'unfriend', '', 'tiny', k) : '') + btn(got ? '수락' : '친구 신청', 'friend', 'user-plus', 'soft', k)}${icon('ellipsis', 'friendDetails', '사용자 관리', k)}</div></div>`;
    })
    .join('');
  return `<div class="friendGrid"><div class="col"><div><h2>함께 공부한 날</h2><p class="muted sm">서로 수락한 친구만 선택한 날짜를 볼 수 있습니다.</p></div>${[team.me, ...active].map(summaryCard).join('')}</div><section class="card pad"><div class="row wrap"><h3>서버 사용자 ${ids.length + 1}명</h3>${me.admin ? btn('신규 초대', 'inviteUser', 'user-plus', 'tiny') : ''}</div>${list || empty('users', '아직 다른 사용자가 없습니다', '초대 코드를 전달해 보세요.')}</section></div>`;
}
function friendDetails(k) {
  const days = team.people[k]?.days || [];
  modal(
    person(k),
    `<div class="col">${
      friends(k)
        ? `<p class="detail">공개한 날짜 · ${days.length}일</p><div class="flex wrap">${[...days]
            .sort()
            .reverse()
            .map((d) => `<span class="tag">${esc(d)}</span>`)
            .join('')}</div>${btn('친구 삭제', 'askUnfriend', 'user-minus', '', k)}`
        : '<p class="hint">같은 서버의 사용자입니다.</p>'
    }
 ${myAccount().admin ? btn('서버 접근 취소', 'askRevoke', 'ban', 'danger', k) : ''}</div>`,
  );
}
function chooseDays() {
  const marked = new Set(myAccount().days || []);
  const all = [...new Set([...marked, ...Object.keys(state.entries)])].sort().reverse();
  modal(
    '친구에게 표시할 날짜',
    `<p class="detail">체크한 날짜만 서버에 저장합니다. 모든 친구에게 해당 날짜에 기록했다는 사실이 표시됩니다. 본문, 프로젝트, 파일은 보내지 않습니다.</p><div class="row subt"><b>기록 날짜</b>${btn('전체 해제', 'uncheckDays', '', 'tiny')}</div>` +
      (all
        .map(
          (d) =>
            `<label class="choice"><input type="checkbox" data-shareday="${esc(d)}" ${marked.has(d) ? 'checked' : ''}>${esc(d)} · ${esc(weekday(d))}</label>`,
        )
        .join('') || empty('calendar-days', '내 일지에 기록한 날짜가 없습니다')),
    btn('취소', 'close') + btn('적용', 'saveDays', 'check', 'primary'),
  );
}

function teamJournal() {
  const rooms = Object.values(team.rooms),
    r = roomNow();
  if (!r)
    return `<section class="card pad firstRoom"><div>${ic('notebook-pen', 34)}<h2>첫 공동 일지를 만들어 보세요</h2><p>프로젝트의 진행 상황이나 스터디에서 배운 내용을 날짜별로 모읍니다.</p></div><div class="flex wrap center">${btn('프로젝트 만들기', 'newSpace', 'folder-plus', 'primary') + btn('스터디 만들기', 'studySpace', 'graduation-cap')}</div></section>`;
  let last = '',
    n = 0;
  const rows = [...r.posts]
    .filter(
      (x) =>
        (!actor || actor === x.author) &&
        (!feedDay || feedDay === x.date) &&
        (!filesOnly || x.files?.length || x.lectures?.length),
    )
    .sort((x, y) => y.date.localeCompare(x.date) || y.created.localeCompare(x.created));
  const timeline = rows
    .map((p) => {
      const d =
        last !== p.date
          ? `<div class="flex logDate">${esc(long(p.date))}<span>${esc(weekday(p.date))}</span></div>`
          : '';
      if (d) n++;
      last = p.date;
      const own = team.me === p.author;
      return (
        d +
        `<article class="card pad post">
   <div class="row"><div class="flex">${personBubble(p.author)}<strong>${esc(person(p.author))}</strong><span class="hint">${esc(new Date(p.created).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }))}</span></div>
   <div class="flex gap4">${own ? icon('pencil', 'editPost', '기록 편집', p.id, 'small', 15) : ''}${own || r.owner === team.me ? icon('trash-2', 'askRemovePost', '공유 기록 삭제', p.id, 'small', 15) : ''}</div></div>
   ${p.text ? `<p class="postText">${esc(p.text)}</p>` : ''}
   ${p.ask ? `<p class="postText accentLine"><b>${r.mode === 'study' ? '질문' : '논의할 점'}</b>${esc(p.ask)}</p>` : ''}
   ${p.next ? `<p class="postText accentLine"><b>다음 할 일</b>${esc(p.next)}</p>` : ''}
   ${(p.lectures || []).map((l, i) => `<div class="lectureLine flex">${ic('circle-play', 17)}${lectureLink(l)}${icon('bookmark-plus', 'saveSharedLecture', '개인 일지에 담기', p.id + ':' + i)}</div>`).join('')}
   ${(p.files || []).map((f) => `<div class="lectureLine flex">${ic('file', 17)}<div class="grow"><span class="truncate strong">${esc(f.name)}</span><small class="muted">${bytes(+f.size)}</small></div>${btn('내 일지에 담기', 'takeFile', 'download', 'tiny', p.id + ':' + f.id)}</div>`).join('')}
   </article>`
      );
    })
    .join('');
  const choices = Object.values(team.rooms)
    .map(
      (x) =>
        `<button class="roomLine ${spaceID === x.id ? 'active' : ''}" ${attrs('openSpace', x.id)}>${ic(x.mode === 'study' ? 'graduation-cap' : 'folder', 17)}<span class="truncate grow">${esc(x.name)}</span><span class="xs muted">${x.posts.length}</span></button>`,
    )
    .join('');
  const fil = `<div class="row wrap logFilters"><div class="flex wrap"><select class="txt" aria-label="작성자" id="whoPosts"><option value="">모든 멤버</option>${r.people.map((id) => `<option value="${esc(id)}" ${id === actor ? 'selected' : ''}>${esc(person(id))}</option>`).join('')}</select><input type="date" class="txt" id="whichDay" value="${esc(feedDay)}" aria-label="날짜 필터">${feedDay ? icon('x', 'clearFeed', '필터 해제', '', 'small') : ''}<label class="flex sm"><input type="checkbox" id="onlyFiles" ${filesOnly ? 'checked' : ''}>자료만</label></div><span class="muted sm">${n}일 · ${rows.length}건</span></div>`;
  const members = r.people
    .map((id) => {
      const ds = [...new Set(r.posts.filter((p) => p.author === id).map((p) => p.date))];
      return `<div class="memberRow"><div class="flex">${personBubble(id)}<span class="grow truncate strong">${esc(person(id))}</span><span class="xs muted">${ds.length}일</span></div>${miniWeeks(ds)}</div>`;
    })
    .join('');
  return `<div class="teamLayout"><div class="teamFeed"><section class="card roomHero"><div class="row wrap gap12"><div class="grow"><div class="flex eyebrow">${ic(r.mode === 'study' ? 'graduation-cap' : 'folder', 16)}${modeTitle(r)} · ${r.people.length}명</div><h2>${esc(r.name)}</h2></div>${btn('기록 작성', 'compose', 'square-pen', 'primary')}</div>${r.goal ? `<p>${esc(r.goal)}</p>` : ''}</section>
 ${fil}${timeline || empty('notebook-pen', r.posts.length ? '조건에 맞는 기록이 없습니다' : '첫 기록을 남겨보세요', r.posts.length ? '필터를 바꿔 보세요.' : '같은 날 멤버별로 여러 번 기록할 수 있습니다.')}</div>
 <aside class="teamRail"><section class="card pad"><div class="row"><h3>내 공간</h3>${icon('plus', 'newSpace', '새 공간 만들기')}</div>${choices}</section><section class="card pad">
 <div class="row"><h3>멤버 활동</h3>${btn('관리', 'members', 'users', 'tiny')}</div><p class="hint">이 공간에서 기록한 최근 12주</p>${members}${r.owner === team.me ? btn('멤버 초대', 'members', 'user-plus', 'soft') : ''}</section></aside></div>`;
}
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
 ${own ? `<h3 class="subt">친구 추가</h3>${others.map((id) => line(id, btn('공간에 추가', 'askAdd', 'plus', 'tiny', id))).join('') || '<p class="hint">추가할 친구가 없습니다. 이미 같은 서버에 가입했다면 친구 탭에서 먼저 신청하세요.</p>'}` : ''}`,
    own
      ? btn('친구 보기', 'spaceTab', 'users', '', 'friends') +
          btn('새 사용자 초대 코드', 'inviteRoom', 'ticket', 'primary')
      : btn('공간 나가기', 'leaveRoom', 'log-out', 'danger'),
  );
}
function shareChoices(d) {
  const local = normalize(entry(d));
  return (
    `<div class="row wrap"><b>내 일지에서 선택</b>${local.work || local.learn ? btn('본문 불러오기', 'loadMine', '', 'tiny') : ''}</div><p class="hint">선택한 강의의 진도와 메모도 함께 공유됩니다. 파일당 128 MiB, 합계 256 MiB까지 가능합니다.</p>` +
    local.lectures
      .map(
        (l, i) =>
          `<label class="choice"><input type="checkbox" data-lecture="${i}">${ic('link-2')}<div class="grow"><b>${esc(l.title)}</b><span class="truncate muted sm">${esc(l.url)} · ${esc(l.progress)}</span></div></label>`,
      )
      .join('') +
    local.files
      .map(
        (f) =>
          `<label class="choice"><input type="checkbox" data-sharefile="${esc(f.id)}" ${f.size > 134217728 ? 'disabled' : ''}>${ic('paperclip')}<div class="grow"><span class="truncate">${esc(f.name)}</span><small class="muted">${bytes(f.size)}</small></div></label>`,
      )
      .join('') +
    (!local.files.length && !local.lectures.length
      ? '<p class="hint subt">이 날짜에 첨부한 파일이나 강의 링크가 없습니다.</p>'
      : '')
  );
}
const postByID = (id) => roomNow()?.posts.find((p) => p.id === id);
function postBox(id = '', d = selected) {
  const r = roomNow(),
    p = postByID(id),
    s = r.mode === 'study';
  postDate = p?.date || d;
  modal(
    p ? '공유 기록 수정' : modeTitle(r) + ' 기록 작성',
    `<div class="col">
 <div class="shareWarn">${ic('users', 17)}<span><b>${esc(r.name)} · ${r.people.length}명</b><br>멤버와 서버 운영자가 볼 수 있습니다. 개인 일지는 직접 고른 항목만 보냅니다.</span></div>
 ${input('postDate', '기록 날짜', postDate, '', 'date')}
 <label class="control">${s ? '공부한 내용' : '진행 내용'}<textarea id="postText" class="txt" rows="4" placeholder="${s ? '오늘 공부한 범위와 내용을 적어 보세요.' : '팀에 공유할 진행 상황만 적어 보세요.'}">${esc(p?.text)}</textarea></label>
 ${input('postAsk', s ? '질문' : '논의할 점', p?.ask, '선택 사항') + input('postNext', '다음 할 일', p?.next, '선택 사항')}
 ${p && (p.files?.length || p.lectures?.length) ? '<p class="hint">수정 전의 첨부 자료와 강의는 유지됩니다. 첨부를 제거하려면 글을 삭제한 뒤 다시 작성하세요.</p>' : ''}
 <details><summary>링크 직접 입력</summary><div class="col subt">${input('roomURL', '웹 주소', '', 'https://…', 'url') + input('roomLinkTitle', '링크 제목')}</div></details>
 <div id="sourceChoices">${shareChoices(postDate)}</div></div>`,
    btn('취소', 'close') + btn(p ? '변경 저장' : '이 공간에 공유', 'savePost', 'send', 'primary', id),
    'postDialog',
  );
}
function takeItem(key, lecture = false) {
  const [post, id] = key.split(':'),
    p = postByID(post),
    obj = lecture ? p.lectures[+id] : p.files.find((f) => f.id === id);
  modal(
    '내 일지에 담기',
    `<div class="col"><p class="detail">${esc(lecture ? obj.title : obj.name)}<br>내 컴퓨터의 개인 일지에 저장합니다.</p>${input('takeDate', '저장할 날짜', selected, '', 'date')}</div>`,
    btn('취소', 'close') +
      btn('저장', lecture ? 'copyLecture' : 'roomDownload', 'download', 'primary', key),
  );
}
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'postDate' && t.value) {
    postDate = t.value;
    $('#sourceChoices').innerHTML = shareChoices(postDate);
  }
  if (['whoPosts', 'whichDay', 'onlyFiles'].includes(t.id)) {
    actor = $('#whoPosts').value;
    feedDay = $('#whichDay').value;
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
async function spaceActions(a, v) {
  const r = roomNow(),
    target = { room: spaceID, peer: v };
  switch (a) {
    case 'shareDay': {
      await openSpaces();
      if (roomNow())
        modal(
          '공유할 공간 선택',
          `<p class="detail">${long(selected)}의 내용 중 공유할 항목을 다음 화면에서 고릅니다.</p>` +
            Object.values(team.rooms)
              .map((x) =>
                info(
                  x.mode === 'study' ? 'graduation-cap' : 'folder',
                  x.name,
                  modeTitle(x) + ' · ' + x.people.length + '명',
                  'composeFor',
                  x.id,
                ),
              )
              .join(''),
        );
      break;
    }
    case 'setNickBox':
      modal(
        '닉네임 변경',
        input('nextNick', '서버 닉네임', myAccount().nick),
        btn('취소', 'close') + btn('저장', 'changeNick', 'check', 'primary'),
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
        btn('취소', 'close') + btn('변경', 'setAddress', 'check', 'primary'),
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
    case 'joinHub':
      setTeam(await space('join', { nick: value('#memberNick'), token: value('#inviteCode') }));
      hostInfo = await api('host');
      closeModal();
      spacesView();
      break;
    case 'signOut':
      confirmBox(
        '이 기기에서 로그아웃할까요?',
        '이 기기의 접속 권한이 만료됩니다. 다시 로그인하려면 같은 계정으로 연결된 다른 기기에서 내 기기 연결 코드를 발급해야 합니다.',
        'confirmOut',
        '로그아웃',
      );
      break;
    case 'confirmOut':
      await space('signout');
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
          ' 님의 모든 기기와 멤버 자격을 해제합니다. 다른 멤버가 없는 소유 공간은 삭제되고 나머지 소유 공간은 다른 참여자에게 이전됩니다. 사용 전인 모든 초대 코드도 만료됩니다.',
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
    case 'openSpace':
      spaceID = v;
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
    case 'composeFor':
      spaceID = v;
      clearFeed();
      spacesView();
      postBox('', selected);
      break;
    case 'compose':
      postBox('', feedDay || dayNow());
      break;
    case 'editPost':
      postBox(v);
      break;
    case 'loadMine': {
      const mine = normalize(entry(postDate));
      $('#postText').value = [$('#postText').value, mine.work].filter(Boolean).join('\n\n');
      $('#postAsk').value = [$('#postAsk').value, mine.learn].filter(Boolean).join(' ');
      $('#postText').focus();
      toast('공유 전 내용을 확인해 주세요.');
      break;
    }
    case 'savePost': {
      const date = value('#postDate');
      if (!date || date !== postDate) throw Error('날짜를 확인해 주세요.');
      const local = normalize(entry(date)),
        prev = postByID(v);
      const lectures = [
        ...(prev?.lectures || []),
        ...$$('[data-lecture]:checked').map((x) => local.lectures[+x.dataset.lecture]),
      ];
      const url = value('#roomURL');
      if (url) {
        if (!validURL(url)) throw Error('웹 주소를 확인하세요.');
        lectures.push({ url, title: value('#roomLinkTitle') || new URL(url).hostname, progress: '' });
      }
      const files = $$('[data-sharefile]:checked').map((x) => x.dataset.sharefile);
      clearFeed();
      await teamChange(
        'publish',
        {
          room: spaceID,
          date,
          text: value('#postText'),
          ask: value('#postAsk'),
          next: value('#postNext'),
          post: v,
          revision: prev?.created,
          files,
          lectures,
        },
        '공동 일지를 저장했습니다.',
      );
      break;
    }
    case 'askRemovePost':
      confirmBox(
        '공유 기록을 삭제할까요?',
        '공동 공간에서 이 글과 첨부 연결을 삭제합니다. 개인 일지와 이미 받은 사본은 유지됩니다.',
        'removePost',
        '삭제',
        v,
      );
      break;
    case 'removePost':
      await teamChange('remove', { room: spaceID, post: v });
      break;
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
        const note = normalize(entry(date)),
          l = p.lectures[+k];
        if (!validURL(l.url)) throw Error('강의 링크를 확인하세요.');
        if (
          !note.lectures.some((x) => x.url === l.url && x.title === l.title && x.progress === l.progress)
        )
          note.lectures.push(l);
        state = (await api('save', { date, entry: note, rev: state.rev })).state;
      } else {
        state = (
          await space('download', {
            rev: state.rev,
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
// Refresh only while a connected space is visible. Never replace a form while composing.
setInterval(async () => {
  if (
    !team ||
    app?.demo ||
    view !== 'spaces' ||
    document.hidden ||
    locked ||
    $('#overlay .modal') ||
    Date.now() - lastFetched < 12000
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
      document.activeElement?.matches('input,select,textarea')
    )
      return;
    if (JSON.stringify(fresh) !== JSON.stringify(team)) {
      setTeam(fresh);
      spacesView();
    } else if ($('#syncTime')) $('#syncTime').textContent = '최신 기록 확인됨';
  } catch {
    if ($('#syncTime')) $('#syncTime').textContent = '연결 대기 중 · 마지막 조회 내용';
  }
}, 15000);
