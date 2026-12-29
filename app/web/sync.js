'use strict';
// The same journal on one person's computers, through the server of the shared spaces. Off by default.
const oversized = () => new Set(allFiles().filter((x) => x.f.size > app.sync.limit).map((x) => x.f.sha256)).size;
const synced = () => app.sync?.on && !app.sync.error;
function syncCard() {
  if (app.demo) return '';
  const s = app.sync,
    waiting = s.missing.length,
    large = s.on ? oversized() : 0;
  const problem = s.error
    ? `<div class="noteBox"><b>${s.on ? '맞추지 못했습니다' : '동기화가 꺼졌습니다'}</b><p>${esc(s.error)}</p></div>`
    : '';
  if (!s.on)
    return `<section class="card pad"><h2>내 기기끼리 동기화</h2>
 <p>지금은 이 컴퓨터에만 저장합니다. 동기화를 켜면 같은 계정으로 로그인한 내 다른 컴퓨터에서도 같은 일지를 쓸 수 있습니다.</p>${problem}
 <div>${btn('동기화 켜기', 'syncOn', 'refresh-cw', 'primary')}</div>
 <p class="hint">일지와 첨부 파일을 이 컴퓨터에서 암호화한 뒤 공동 공간 서버에 보관합니다. 비밀번호를 모르면 서버 운영자도 읽을 수 없습니다. 각 컴퓨터에는 전체 일지가 그대로 남아 인터넷이 없어도 쓸 수 있습니다.</p></section>`;
  return `<section class="card pad"><h2>내 기기끼리 동기화</h2>
 <p>켜져 있습니다. ${s.last ? short(iso(new Date(s.last))) + ' ' + new Date(s.last).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' }) + '에 맞췄습니다.' : '아직 맞추지 못했습니다.'}</p>${problem}
 ${waiting ? `<p>첨부 파일 ${waiting}개를 아직 받지 못했습니다.</p>` : ''}${large ? `<p>${bytes(s.limit)}가 넘는 파일 ${large}개는 처음 첨부한 컴퓨터에만 있습니다.</p>` : ''}
 <div class="flex wrap">${btn('지금 맞추기', 'syncNow', 'refresh-cw', 'soft')}${btn('동기화 끄기', 'syncOff')}</div>
 <p class="hint">글은 저장하고 몇 초 뒤에 올라갑니다. 다른 컴퓨터에서 쓴 글은 앱 창을 다시 볼 때 받습니다. 비밀번호를 잊고 로그인된 컴퓨터도 없으면 서버에 있는 사본은 아무도 열 수 없습니다.</p>
 <button class="link danger" data-a="syncClear">서버에 있는 사본 지우기</button></section>`;
}
function applySync(s) {
  if (!s || JSON.stringify(s) === JSON.stringify(app.sync)) return;
  const arrived = s.missing.join() !== app.sync.missing.join();
  app.sync = s;
  drawSide();
  if (document.activeElement?.matches('input,textarea,select') || $('#overlay .modal')) return;
  if (view === 'backup' || (arrived && view === 'archive')) render();
  if (arrived && view === 'home' && saved === version) drawBook();
}
function syncLogin(server) {
  modal(
    '동기화 켜기',
    `<div class="col"><p class="detail">로그인한 컴퓨터끼리 같은 일지를 씁니다. 공동 공간에서 쓰는 계정과 같습니다.</p>
 ${input('syncName', '닉네임', '', '서버 사용자에게 보이는 이름')}${input('syncPass', '비밀번호', '', '8자 이상', 'password')}
 <p class="hint">${esc(server)} 서버에 연결합니다. 비밀번호는 일지를 여는 열쇠이기도 합니다. 서버로 보내지 않으니 잊지 않게 적어 두세요.</p></div>`,
    btn('취소', 'close') + btn('새로 가입', 'syncEnter', '', '', 'signup') + btn('로그인', 'syncEnter', '', 'primary', 'login'),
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
async function syncStart(password = '') {
  const r = await api('sync', { op: 'on', password });
  app.sync = r.sync;
  state = r.state;
  resetDraft();
  closeModal();
  render();
  toast('동기화를 켰습니다.');
}
async function syncActions(a, v) {
  switch (a) {
    case 'syncOn': {
      // This window may not have heard yet that the password was just set.
      app.sync = (await api('sync', { op: 'look' })).sync;
      const host = await api('host');
      if (!host.ip) {
        const { address } = await space('server');
        if (!address) throw Error('연결할 서버가 없습니다. 공동 공간에서 초대 코드로 먼저 참여하세요.');
        syncLogin(address);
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
    case 'syncJoin':
      await syncStart();
      break;
    case 'syncUnlock':
      await syncStart($('#syncPass').value.normalize('NFC'));
      break;
    case 'syncEnter': {
      const password = $('#syncPass').value.normalize('NFC');
      setTeam(await space(v, { nick: value('#syncName').normalize('NFC'), password }));
      await syncStart();
      break;
    }
    case 'syncNow':
      await api('sync', { op: 'now' });
      await reloadData();
      render();
      toast('일지를 맞췄습니다.');
      break;
    case 'syncOff':
      app.sync = (await api('sync', { op: 'off' })).sync;
      render();
      toast('동기화를 껐습니다. 일지는 이 컴퓨터에 그대로 있습니다.');
      break;
    case 'syncClear':
      confirmBox(
        '서버에 있는 사본을 지울까요?',
        '되돌릴 수 없습니다. 동기화가 모든 내 컴퓨터에서 꺼지고, 각 컴퓨터에 있는 일지는 그대로 남습니다. 아직 받지 못한 첨부 파일은 받을 수 없게 됩니다.',
        'syncErase',
        '사본 지우기',
      );
      break;
    case 'syncErase':
      app.sync = (await api('sync', { op: 'clear' })).sync;
      closeModal();
      render();
      toast(
        app.sync.key
          ? '서버에 있는 사본을 지웠습니다.'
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
