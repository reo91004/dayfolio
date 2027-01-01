'use strict';
// The same journal on one person's computers, through Google Drive, iCloud Drive or the server of the
// shared spaces. Off by default.
const oversized = () => new Set(allFiles().filter((x) => x.f.size > app.sync.limit).map((x) => x.f.sha256)).size;
const serverLabel = () =>
  esc(team?.name || hostInfo.serverName || (hostInfo.ip ? `공동 공간 서버 (${hostInfo.ip})` : '공동 공간 서버'));
const syncPlace = (where) => ({ google: 'Google Drive', icloud: 'iCloud Drive' })[where] || serverLabel();
// The account that the open question was about. Another window may sign in to a different one.
let askedFor;
function syncPanel() {
  if (app.demo) return '';
  const s = app.sync,
    g = app.links?.google || {},
    waiting = s.missing.length,
    large = s.on ? oversized() : 0,
    google = s.where === 'google';
  const problem = s.error ? line(s.on ? '동기화하지 못했습니다' : '동기화가 꺼졌습니다', '', esc(s.error)) : '';
  if (!s.on)
    return group(
      '내 기기끼리 동기화',
      '꺼짐',
      problem +
        (app.links?.googleSignIn
          ? line(
              'Google Drive',
              signedIn(g)
                ? btn('연결 해제', 'unlink', '', 'tiny', 'google') +
                    (g.error ? btn('Google로 다시 로그인', 'link', '', 'tiny', 'google') : '') +
                    btn('켜기', 'syncGoogle', '', 'primary tiny')
                : btn(g.pending ? '브라우저 다시 열기' : 'Google로 로그인', 'link', '', 'primary tiny', 'google'),
              signedIn(g) ? esc(g.name) : '브라우저에서 허용하면 바로 켜집니다. 올려 둔 일지가 있으면 합칩니다.',
            ) + linkNote(g)
          : '') +
        (s.icloud ? line('iCloud Drive', btn('켜기', 'syncCloud', '', 'tiny'), '로그인 없이, 같은 Apple 계정을 쓰는 Mac끼리 동기화합니다.') : '') +
        line(serverLabel(), btn('켜기', 'syncOn', '', 'tiny'), '공동 공간과 같은 계정을 씁니다.'),
      `지금은 이 컴퓨터에만 저장합니다. 켜면 같은 계정을 쓰는 내 다른 컴퓨터에서도 같은 일지를 쓸 수 있고, 각 컴퓨터에 전체 일지가 남아 인터넷이 없어도 됩니다. ${app.links?.googleSignIn ? 'Google Drive에서는 이 앱만 쓰는 숨은 공간에 저장하며 내 Google 계정으로만 열 수 있습니다. ' : ''}${s.icloud ? 'iCloud Drive에서는 Dayfolio 폴더에 저장하며, 내 Apple 계정에 접근할 수 있으면 열 수 있습니다. ' : ''}공동 공간 서버에는 비밀번호로 암호화해 올리므로 서버 운영자도 읽을 수 없습니다. ${plainNote(g)}`,
      'googleCard',
    );
  const last = s.last
    ? short(iso(new Date(s.last))) +
      ' ' +
      new Date(s.last).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' }) +
      '에 동기화했습니다.'
    : '아직 동기화하지 못했습니다.';
  return group(
    '내 기기끼리 동기화',
    '켜짐',
    line(
      syncPlace(s.where),
      btn('끄기', 'syncOff', '', 'tiny') + btn('지금 동기화', 'syncNow', '', 'tiny'),
      (google && g.name ? esc(g.name) + ' · ' : '') + last,
    ) +
      problem +
      (google ? linkNote(g) : '') +
      // Also when the stored sign-in cannot be read: after a restart the keyring of Linux may stay locked.
      (google && (g.expired || s.error) ? lineTools(btn('Google로 다시 로그인', 'link', '', 'tiny' + (g.expired ? ' primary' : ''), 'google')) : '') +
      (s.waiting ? line('iCloud에서 내려받는 중', '', `파일 ${s.waiting}개. 잠시 뒤 ‘지금 동기화’를 누르세요.`) : '') +
      (waiting ? line('받는 중인 첨부 파일', '', waiting + '개') : '') +
      (large ? line('올리지 않은 첨부 파일', '', `${bytes(s.limit)}가 넘는 파일 ${large}개는 처음 첨부한 컴퓨터에만 있습니다.`) : '') +
      line('보관된 사본', btn('사본 지우기', 'syncClear', '', 'tiny danger', s.where), '모든 내 컴퓨터에서 동기화가 꺼집니다.'),
    '글은 저장하고 몇 초 뒤에 올라갑니다. 다른 컴퓨터에서 쓴 글은 앱 창을 다시 볼 때 받습니다.' +
      (google ? ' 개인 PDF를 열어 둔 동안에는 1분마다 새 주석과 대화도 확인합니다.' : '') +
      (s.where === 'icloud' ? ' 전달 속도는 iCloud에 달려 있습니다. 지운 첨부 파일도 사본을 지울 때까지 iCloud Drive에 남습니다.' : '') +
      (s.where ? '' : ' 비밀번호를 잊고 로그인된 컴퓨터도 없으면 서버에 있는 사본은 아무도 열 수 없습니다.') +
      (google && g.plain ? ' ' + plainNote(g) : ''),
    'googleCard',
  );
}
// What came while something was in use on the page, and is shown when it is free again.
let syncHeld = null;
function applySync(s) {
  if (!s || (!syncHeld && JSON.stringify(s) === JSON.stringify(app.sync))) return;
  const arrived = syncHeld?.arrived || s.missing.join() !== app.sync.missing.join(),
    turned = syncHeld?.turned || s.on !== app.sync.on;
  app.sync = s;
  for (const sha of paperTalks.keys()) hearTalks(sha);
  outlineBoxes().forEach(wear);
  drawSide();
  syncHeld = inUse() || $('#overlay .modal') ? { arrived, turned } : null;
  if (syncHeld) return;
  if (view === 'backup' && !turned) redraw('google'); // the folders for backups can be typed and not saved yet
  else if (view === 'backup' || (arrived && (view === 'archive' || view === 'project'))) render();
  if (arrived && view === 'home' && saved === version) drawBook();
}
// The server that the sign-in and sign-up forms showed.
let formServer;
function syncLogin(host) {
  formServer = host.server;
  modal(
    '동기화 켜기',
    `<div class="col"><p class="detail">로그인한 컴퓨터끼리 같은 일지를 씁니다. 공동 공간에서 쓰는 계정과 같습니다.</p>
 <p><b>${esc(host.serverName || host.server)}</b> <button class="link" data-a="syncOther">다른 서버</button></p>
 ${input('syncName', '닉네임', '', '서버 사용자에게 보이는 이름')}${input('syncPass', '비밀번호', '', '', 'password')}
 <p class="hint">${esc(host.server)} 서버에 연결합니다. 비밀번호는 일지를 여는 열쇠이기도 합니다. 서버로 보내지 않으니 잊지 않게 적어 두세요.</p></div>`,
    btn('취소', 'close') + btn('가입 신청', 'syncSignup') + btn('로그인', 'syncEnter', '', 'primary', 'login'),
  );
  $('#syncName').focus();
}
function syncPassword() {
  modal(
    '비밀번호 확인',
    `<div class="col"><p class="detail">일지를 열려면 계정의 비밀번호가 필요합니다.</p>${input('syncPass', '비밀번호', '', '', 'password')}
 <p class="hint">비밀번호를 잊었으면 동기화를 켠 다른 컴퓨터에서 새로 정하세요. 그런 컴퓨터가 없으면 서버에 있는 사본을 지워야 새로 정할 수 있습니다.</p>
 <button class="link danger" data-a="syncClear">서버에 있는 사본 지우기</button></div>`,
    btn('취소', 'close') + btn('동기화 켜기', 'syncUnlock', '', 'primary'),
  );
  $('#syncPass').focus();
}
async function syncStart(more = {}) {
  const r = await api('sync', { op: 'on', ...more });
  app.sync = r.sync;
  for (const sha of paperTalks.keys()) hearTalks(sha);
  state = r.state;
  resetDraft();
  closeModal();
  render();
  if (r.sync.error) toast(r.sync.error, true);
  else toast('동기화를 켰습니다.');
}
async function syncActions(a, v) {
  switch (a) {
    case 'syncOn': {
      // This window may not have heard yet that the password was just set.
      app.sync = (await api('sync', { op: 'look' })).sync;
      askedFor = app.sync.account;
      const host = await api('host');
      if (!host.ip) {
        hostInfo = host;
        if (host.server) syncLogin(host);
        else joinBox(btn('연결', 'syncCode', '', 'primary'));
      } else if (!app.sync.key) syncPassword();
      else
        confirmBox(
          '동기화를 켤까요?',
          '이 컴퓨터의 일지와 서버에 있는 내 일지를 합칩니다. 같은 날짜에 서로 다른 글이 있으면 둘 다 남깁니다.',
          'syncJoin',
          '동기화 켜기',
          '',
          false,
        );
      break;
    }
    case 'syncCloud':
      await syncStart({ where: 'icloud' });
      break;
    case 'syncGoogle':
      await syncStart({ where: 'google' });
      break;
    case 'syncJoin':
      await syncStart({ account: askedFor });
      break;
    case 'syncUnlock':
      await syncStart({ account: askedFor, password: $('#syncPass').value.normalize('NFC') });
      break;
    case 'syncOther':
      joinBox(btn('연결', 'syncCode', '', 'primary'));
      break;
    case 'syncCode': {
      const r = await space('join', { nick: value('#memberNick'), token: value('#inviteCode') });
      hostInfo = await api('host');
      if (!r.me) syncLogin(hostInfo);
      else {
        setTeam(r);
        closeModal();
        render();
        toast('참여했습니다. 동기화하려면 공동 공간의 서버 연결에서 비밀번호를 먼저 정하세요.');
      }
      break;
    }
    case 'syncSignup':
      signupBox(value('#syncName'), btn('신청', 'syncEnter', '', 'primary', 'signup'));
      break;
    case 'syncEnter': {
      const signUp = v === 'signup';
      const password = signUp ? typedTwice('#signPass') : $('#syncPass').value.normalize('NFC');
      const nick = value(signUp ? '#signName' : '#syncName').normalize('NFC');
      setTeam(await space(v, { nick, password, host: formServer }));
      if (!asked) await syncStart();
      else
        modal(
          '가입을 신청했습니다',
          '<p class="detail">서버 관리자가 승인하면 동기화를 시작할 수 있습니다. 승인받은 뒤 서버의 ‘켜기’를 누르세요. 그때까지 일지는 이 컴퓨터에만 있습니다.</p>',
          btn('확인', 'close', '', 'primary'),
          'compact',
        );
      break;
    }
    case 'syncNow':
      await api('sync', { op: 'now' });
      await reloadData();
      render();
      if (app.sync.error) toast(app.sync.error, true);
      else toast('일지와 논문 대화를 동기화했습니다.');
      break;
    case 'syncOff':
      app.sync = (await api('sync', { op: 'off' })).sync;
      render();
      toast('동기화를 껐습니다. 일지는 이 컴퓨터에 그대로 있습니다.');
      break;
    case 'syncClear':
      // The password dialog already knows which account it asked for.
      if (!$('#overlay .modal')) askedFor = app.sync.account;
      confirmBox(
        syncPlace(v) + '에 있는 사본을 지울까요?',
        '되돌릴 수 없습니다. 동기화가 모든 내 컴퓨터에서 꺼지고, 각 컴퓨터에 있는 일지는 그대로 남습니다. 아직 받지 못한 첨부 파일은 받을 수 없게 됩니다.',
        'syncErase',
        '사본 지우기',
        v,
      );
      break;
    case 'syncErase':
      app.sync = (await api('sync', { op: 'clear', where: v, account: askedFor })).sync;
      closeModal();
      render();
      toast(
        app.sync.key || v
          ? '보관된 사본을 지웠습니다.'
          : '서버에 있는 사본을 지웠습니다. 공동 공간의 서버 연결에서 비밀번호를 새로 정하세요.',
      );
      break;
    default:
      return false;
  }
  return true;
}
// Another computer may have written while this window was in the background.
function lookAgain() {
  if (app?.sync?.on && !document.hidden) api('sync', { op: 'look' }).catch(() => {});
}
window.addEventListener('focus', lookAgain);
document.addEventListener('visibilitychange', lookAgain);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'syncPass' && !e.isComposing) $('#overlay .modalFoot .primary').click();
});
