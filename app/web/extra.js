'use strict';
const materialID = (f) => f.sha256 || f.id;
const allFiles = () =>
  Object.entries(state.entries)
    .sort(([a], [b]) => b.localeCompare(a))
    .flatMap(([date, v]) => (v.files || []).map((f) => ({ date, f })));
let counterState, counts;
function fileUses(f) {
  if (counterState !== state.rev || app.demo) {
    counts = new Map();
    for (let x of allFiles()) {
      let k = materialID(x.f);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    counterState = state.rev;
  }
  return counts.get(materialID(f)) || 0;
}
const linkInfo = (f) => {
  const n = fileUses(f);
  return n > 1 ? ' · ' + n + '개 날짜' : '';
};
const uniqueFiles = (files) => [...new Map(files.map((f) => [materialID(f), f])).values()];
const uniqueBytes = (fs) => uniqueFiles(fs).reduce((a, x) => a + x.size, 0);
const fileNotes = (f) => journalDays().flatMap(([day, v]) => (v.parts || []).filter((p) => onPaper(p) && materialID(f).startsWith(p.id.split('-')[1])).map((p) => ({ day, ...p })));
const removeHint = (f, all) => {
  const once = fileUses(f) <= 1,
    notes = isPdf(f.name) || once ? all.length : all.filter((n) => n.day === selected).length;
  return (
    f.name +
    (once
      ? ' 파일은 이 날짜에만 있습니다. 빼면 앱에 저장된 사본도 삭제됩니다. 컴퓨터에 있던 원래 파일과 이전 백업은 그대로입니다.'
      : ' 파일을 이 날짜에서만 뺍니다. 다른 날짜에는 남아 있습니다.') +
    (notes ? ` ${isPdf(f.name) ? '기본 설정에서는 ' : ''}주석 ${notes}개는 일지에 남습니다.` + (once ? ' 문서에서 다시 보려면 같은 파일을 첨부하세요.' : '') : '')
  );
};
function confirmUnbind(id) {
  const f = draft.files.find((x) => x.id === id);
  if (!f) return;
  const notes = fileNotes(f);
  confirmBox('첨부를 해제할까요?', removeHint(f, notes), 'unbind', '첨부 해제', id);
  if (!isPdf(f.name) || !notes.length) return;
  const shared = fileUses(f) > 1;
  $('#overlay .detail').insertAdjacentHTML('afterend',
    `<label class="choice withDays"><input type="checkbox" id="withFileNotes"><span class="grow"><b>이 PDF의 주석 ${notes.length}개도 함께 삭제</b><small>모든 날짜에 걸쳐 이 PDF에 쓴 주석과 메모를 지웁니다. 동기화한 다른 기기에서도 지워집니다.${shared ? ' 다른 날짜에 남은 같은 PDF에서도 주석이 사라집니다.' : ''} 목차표와 대화는 남습니다. 되돌릴 수 없습니다.</small></span></label>`);
  $('#withFileNotes').notes = notes;
}
async function unbindFile(id) {
  const f = draft.files.find((x) => x.id === id), choice = $('#withFileNotes');
  if (!f) return;
  if (choice?.checked) {
    // Keep the confirmation's scope fixed when another window or an unsaved draft changes notes.
    if (JSON.stringify(fileNotes(f)) !== JSON.stringify(choice.notes))
      throw Error('주석이 변경되었습니다. 첨부 해제를 다시 열어 삭제할 내용을 확인하세요.');
    const ids = new Set(choice.notes.map((n) => n.id));
    for (const day of new Set(choice.notes.map((n) => n.day))) {
      const v = dayDraft(day);
      v.parts = v.parts.filter((p) => !ids.has(p.id));
    }
  }
  draft.files = draft.files.filter((x) => x.id !== id);
  version++;
  await saveNow();
  closeModal();
  drawBook();
  notesChanged();
}
function storageOverview(fs) {
  const total = fs.reduce((a, x) => a + x.size, 0),
    count = uniqueFiles(fs).length,
    n = uniqueBytes(fs);
  return `<div class="row wrap measure"><h3>파일 ${count}개${fs.length > count ? ` · 첨부 ${fs.length}건` : ''} · ${bytes(n)}</h3>${total > n ? `<span class="hint" title="같은 파일을 여러 날에 첨부해도 한 번만 저장합니다">여러 날에 첨부한 파일을 한 번만 저장해 ${bytes(total - n)} 절약</span>` : ''}</div>`;
}
function reusePicker() {
  modal(
    '이전 자료에서 고르기',
    `<div class="searchBox flex">${ic('search')}<input id="reuseSearch" aria-label="자료 검색" autofocus placeholder="파일 이름 또는 날짜"></div><p class="hint subt">${long(selected)}에 첨부합니다. 이미 첨부한 파일은 나오지 않습니다.</p><div id="picks"></div>`,
  );
  $('#reuseSearch').oninput = drawPicks;
  drawPicks();
}
function drawPicks() {
  const q = value('#reuseSearch').toLowerCase(),
    seen = new Set(draft.files.map(materialID));
  const list = allFiles().filter(({ date, f }) => {
    if (seen.has(materialID(f)) || !(date + ' ' + f.name).toLowerCase().includes(q)) return false;
    seen.add(materialID(f));
    return true;
  });
  $('#picks').innerHTML =
    list
      .slice(0, 150)
      .map(({ date, f }) =>
        info('file-text', f.name, date + ' · ' + bytes(f.size) + linkInfo(f), 'reuseOne', f.id),
      )
      .join('') ||
    empty(
      '고를 자료가 없습니다',
      '다른 날짜에 첨부한 파일이 여기에 나옵니다.',
    );
}
const isDeck = (name) => /\.pptx?$/i.test(name);
function eligibleSlack(d, deck) {
  const s = app.slack || {};
  return !app.localOnly && s.auto && (deck || s.all) && (!s.thursday || dt(d).getDay() === 4);
}
function deckStatus(d) {
  if (app.localOnly) return '외부 연동 잠김 · 개인 일지에만 저장';
  let s = app.slack || {};
  if (!s.auto) return '개인 일지에만 첨부 · 외부 연동에서 Slack 자동 전송 설정';
  if (!eligibleSlack(d, true)) return '목요일 일지만 자동 전송 · 이날은 개인 일지에만 저장';
  if (!s.hasToken) return 'Slack 연결 필요 · 개인 일지에만 저장';
  return (s.all ? '모든 PPT' : '발표 PPT') + ' 첨부 시 Slack ' + channelLabel(s) + '에 자동 전송';
}
function channelLabel(s) {
  return s.name ? '#' + s.name : s.channel;
}
function slackHint() {
  return app.slack?.auto
    ? `<button class="link slackNote" data-a="view" data-v="connect">${ic('send', 13)}${esc(deckStatus(selected))}</button>`
    : '';
}
function slackSend(d, f, auto, deck, channel = app.slack.channel) {
  return api('slack-send', {
    date: d,
    id: f.id,
    channel: app.slack.channel,
    auto,
    mode: deck ? 'deck' : 'normal',
  });
}
let slackChannels = null,
  slackChannelError = '';
function slackPanel() {
  const s = app.slack || {},
    l = app.links?.slack || {},
    signIn = app.links?.slackSignIn,
    label = app.localOnly
      ? '외부 연동 잠김'
      : s.hasToken
        ? '연결됨' + (l.name ? ' · ' + l.name : '') + (s.auto ? ' · 자동 전송 켜짐' : '')
        : s.auto
          ? '연결하면 자동 전송을 재개합니다'
          : '연결 안 됨',
    panel = (rows, note) => service('slackCard', 'send', 'Slack', esc(label), rows, [note, plainNote(l)].filter(Boolean).join(' ')),
    unlink = s.hasToken || l.method || s.channel ? btn('연결 해제', 'unlink', '', 'tiny', 'slack') : '';
  if (!s.hasToken) {
    const token = `<div class="line">${input('slackToken', '봇 토큰', '', 'xoxb-…', 'password')}</div>${lineTools(btn('토큰으로 연결', 'slackToken', '', 'tiny'))}`;
    return signIn
      ? panel(
          line(
            'Slack 계정',
            unlink + btn(l.pending ? '브라우저 다시 열기' : 'Slack 연결', 'link', '', 'tiny', 'slack'),
            '브라우저에서 허용한 뒤 채널을 고르면 끝입니다.',
          ) +
            linkNote(l) +
            `<div class="line"><details><summary class="sm">직접 토큰 입력</summary>${token}</details></div>`,
        )
      : panel(
          line(
            'Slack 앱',
            `${unlink}<a class="btn tiny" target="_blank" rel="noopener" href="${esc(app.links?.slackApp || 'https://api.slack.com/apps')}">Slack 앱 만들기</a>`,
            '한 번 만들어 워크스페이스에 설치하고 채널에 초대하세요.',
          ) +
            linkNote(l) +
            token,
          '앱 설정의 Bot User OAuth Token을 넣으세요.',
        );
  }
  const list = slackChannels || [];
  const options =
    (s.channel && !list.some((c) => c.id === s.channel)
      ? [{ id: s.channel, name: s.name || s.channel }]
      : []
    ).concat(list);
  // A token without the right to list channels can still send to a known one.
  const channel = slackChannelError
    ? input('slackChannel', '채널 ID', s.channel, 'C0123456789')
    : `<label class="control">채널<select class="txt" id="slackChannel"><option value="">${slackChannels || slackChannelError ? '채널을 고르세요' : '채널 목록을 불러오는 중…'}</option>${options.map((c) => `<option value="${esc(c.id)}" data-name="${esc(c.name)}" ${c.id === s.channel ? 'selected' : ''}>#${esc(c.name)}</option>`).join('')}</select></label>`;
  return panel(
    `<div class="line">${channel}</div>` +
      line('채널 목록', btn('새로고침', 'slackReload', '', 'tiny'), esc(slackChannelError) || '내가 들어가 있는 채널만 나옵니다. 봇 토큰이면 채널에 앱을 먼저 초대하세요.') +
      lineSwitch('slackAuto', '새로 첨부한 발표 PPT 자동 전송', s.auto) +
      lineSwitch('slackThursday', '목요일 일지에 첨부할 때만', s.thursday !== false) +
      lineSwitch('slackAll', '일반 파일로 첨부한 PPT도 포함', s.all) +
      lineTools(btn('설정 저장', 'askSlack', '', 'tiny'), unlink),
    'PPT와 PPTX만 첨부할 때 보냅니다. 같은 채널로 보낸 동일 원본은 건너뜁니다. 설정을 저장해도 기존 파일은 보내지 않습니다.',
  );
}
async function loadChannels(again = false) {
  if (app.demo || app.localOnly || !app.slack?.hasToken || (!again && (slackChannels || slackChannelError)))
    return;
  slackChannelError = '';
  try {
    slackChannels = (await api('slack-channels')).channels;
  } catch (e) {
    slackChannelError = e.message;
  }
  // Keep what the user already changed in the card.
  const form = $$('#slackCard :is(select,input)').map((e) => [e.id, e.type === 'checkbox' ? e.checked : e.value]);
  redraw('slack');
  for (const [id, v] of form) {
    const el = $('#' + id);
    if (el?.type === 'checkbox') el.checked = v;
    else if (el) el.value = v;
  }
}
let notionVerified = '',
  currentSlack;
function notionLabel() {
  if (app.localOnly) return '외부 연동 잠김';
  const l = app.links?.notion;
  if (signedIn(l)) return '연결됨' + (l.name ? ' · ' + l.name : '');
  return app.hasToken
    ? notionVerified && notionVerified === prefs.notion
      ? '페이지 읽기 확인됨'
      : '토큰 설정됨 · 권한 미확인'
    : '연결 안 됨';
}
function validURL(v) {
  try {
    const u = new URL(v);
    return (
      /^https?:\/\//i.test(v) &&
      !!u.hostname &&
      !u.username &&
      !u.password &&
      !/[\s\\<>]/.test(v) &&
      v.length <= 4096
    );
  } catch {
    return false;
  }
}
function lectureText(l) {
  return '- ' + l.title + ' · ' + l.url + (l.progress ? ' · ' + l.progress : '');
}
function lectureLink(l) {
  return validURL(l.url)
    ? `<a class="grow lecAnchor" target="_blank" rel="noopener noreferrer" href="${esc(l.url)}"><span class="truncate strong">${esc(l.title)}</span><small class="truncate muted">${esc(new URL(l.url).hostname)}${l.progress ? ' · ' + esc(l.progress) : ''}</small></a>`
    : `<span class="grow">${esc(l.title)}</span>`;
}
function studyField(title) {
  return `<div class="field study"><div class="row wrap">${title}<div class="flex gap12">${earlierLectures().length ? '<button class="link" data-a="resume">이전 강의 이어서</button>' : ''}<button class="link" data-a="lecture">${ic('plus', 14)}강의 추가</button></div></div>
 ${draft.lectures.map((l, i) => `<div class="flex lectureLine">${ic('circle-play', 17)}${lectureLink(l)}${icon('pencil', 'lecture', '강의 수정', i, 'small', 15)}${icon('x', 'rmlecture', '강의 삭제', i, 'small', 15)}</div>`).join('')}</div>`;
}
let previousLectures = [];
// Lectures of the days before that the open day does not have, each where it was last watched.
function earlierLectures() {
  const used = new Set(draft.lectures.map((l) => l.url)),
    list = [];
  for (let d of Object.keys(state.entries).sort().reverse()) {
    if (d >= selected) continue;
    for (let l of entry(d).lectures || []) {
      if (used.has(l.url)) continue;
      used.add(l.url);
      list.push({ l, d });
    }
  }
  return list;
}
function resumePicker() {
  previousLectures = earlierLectures();
  modal(
    '이전 강의 이어서',
    `<p class="hint subt">마지막 진도를 불러와 이날의 진도를 새로 기록합니다.</p>` +
      (previousLectures
        .map(({ l, d }, i) =>
          info('circle-play', l.title, d + (l.progress ? ' · ' + l.progress : ''), 'resumeItem', i),
        )
        .join('') ||
        empty('이전 강의가 없습니다', '일지에 강의 링크를 먼저 추가하세요.')),
    btn('새 링크', 'lecture', 'plus', 'primary'),
  );
}
function editLecture(v = '', from = null) {
  let l = from || draft.lectures[v] || {};
  modal(
    v === '' ? '강의 링크 추가' : '강의 수정',
    `<div class="col"><p class="hint">${long(selected)}</p>${input('lectureURL', '강의 링크', l.url, 'https://…', 'url')}${input('lectureTitle', '강의 이름', l.title, '예) 선형대수 3강') + input('lectureProgress', '진도 · 메모', l.progress, '예) 23:40까지 · 기저와 차원')}</div>`,
    btn('취소', 'close') + btn('저장', 'saveLecture', '', 'primary', v),
  );
  $('#lectureURL').focus();
}
async function keepLecture() {
  version++;
  await saveNow();
  closeModal();
  drawBook();
}

async function extraActions(a, v) {
  switch (a) {
    case 'lockBox': {
      if (app.localOnly) await syncLinks(); // another window can have changed the rules
      // What begins to send by itself is asked about. The rest sends only what is asked for later.
      const sends = [
        app.slack?.auto && '새로 첨부한 PPT를 정해 둔 규칙대로 Slack에 보냅니다.',
        app.mirror?.on && '일지를 Notion과 동기화합니다.',
      ].filter(Boolean);
      if (app.localOnly && !sends.length) return extraActions('toggleLocal');
      confirmBox(
        app.localOnly ? '외부 연동 잠금 해제' : '외부 연동 잠그기',
        app.localOnly
          ? '잠금을 풀면 켜 둔 자동 전송이 다시 적용됩니다. ' + sends.join(' ')
          : 'Notion과 Slack 전송, 원격 SSH·SFTP, MCP 일지 읽기를 차단합니다. 개인 일지 작성, 로컬 백업, 공동 공간과 직접 여는 웹 링크에는 영향을 주지 않습니다.',
        'toggleLocal',
        app.localOnly ? '잠금 해제' : '잠그기',
        '',
        false,
      );
      break;
    }
    case 'toggleLocal': {
      const panel = (opener || document.activeElement)?.closest('.ai');
      app.localOnly = (await api('privacy', { write: !app.localOnly })).localOnly;
      closeModal();
      if (view === 'connect' || view === 'models') {
        view === 'connect' ? connectView() : modelsView();
        $('[data-a=lockBox]')?.focus({ preventScroll: true });
      }
      if (view === 'assistant') {
        drawAI();
        loadAI();
      }
      if (reader) drawTalks();
      if ($('#book')) drawBook(); // says where a PPT goes
      drawSide();
      // The button that was pressed is gone, and what comes in its place may still be loading.
      if (panel) (panel.tabIndex = -1), panel.focus({ preventScroll: true });
      toast(app.localOnly ? '외부 연동을 잠갔습니다.' : '외부 연동 잠금을 풀었습니다.');
      break;
    }
    case 'reuseBox':
      reusePicker();
      break;
    case 'reuseOne': {
      const row = allFiles().find((x) => x.f.id === v);
      const r = await api('reuse', {
        id: v,
        date: selected,
        where: row.date,
        project: blank(entry(selected)) ? filterTag() : '',
      });
      state = r.state;
      resetDraft();
      const f = draft.files.find((f) => materialID(f) === materialID(row.f)),
        label = labelOf(entry(row.date), row.f);
      if (f && label && !labelOf(draft, f)) {
        setKind(f, 'label:' + label);
        mark();
      }
      if (f && r.added && ownByFilter(draft, f)) mark();
      justAttached = selected;
      closeModal();
      render();
      toast('첨부했습니다.');
      break;
    }
    case 'lecture':
      editLecture(v);
      break;
    case 'resume':
      resumePicker();
      break;
    case 'resumeItem':
      editLecture('', previousLectures[+v].l);
      $('#lectureProgress').select();
      break;
    case 'rmlecture':
      confirmBox(
        '이 강의 링크를 삭제할까요?',
        draft.lectures[+v].title + ' · ' + short(selected) + '의 기록만 삭제합니다.',
        'deleteLecture',
        '삭제',
        v,
      );
      break;
    case 'deleteLecture':
      draft.lectures.splice(+v, 1);
      await keepLecture();
      break;
    case 'saveLecture': {
      const url = value('#lectureURL');
      if (!validURL(url)) throw Error('http 또는 https로 시작하는 강의 링크를 입력하세요.');
      const title = value('#lectureTitle') || new URL(url).hostname,
        progress = value('#lectureProgress');
      if (
        new TextEncoder().encode(title).length > 500 ||
        new TextEncoder().encode(progress).length > 1024
      )
        throw Error('강의 이름이나 메모를 줄여 주세요.');
      draft.lectures[v === '' ? draft.lectures.length : +v] = { url, title, progress };
      await keepLecture();
      break;
    }
    case 'testNotion': {
      const page = value('#np'),
        token = value('#nt');
      notionVerified = '';
      await api('notion', { page, token, write: false });
      await savePrefs({ notion: page }, token);
      notionVerified = page;
      connectView();
      toast('Notion 페이지 읽기 권한을 확인했습니다.');
      break;
    }
    case 'askSlack': {
      const channel = $('#slackChannel');
      currentSlack = {
        channel: channel.value.trim(),
        title: channel.selectedOptions?.[0].dataset.name || '',
        auto: $('#slackAuto').checked,
        thursday: $('#slackThursday').checked,
        mode: $('#slackAll').checked ? 'all' : 'deck',
      };
      if (!currentSlack.channel) {
        currentSlack = null;
        throw Error('채널을 골라 주세요.');
      }
      if (currentSlack.auto) {
        confirmBox(
          'Slack 자동 전송 켜기',
          channelLabel({ channel: currentSlack.channel, name: currentSlack.title }) +
            ' 채널로 ' +
            (currentSlack.thursday ? '목요일' : '모든 날짜') +
            ' 일지에 ' +
            (currentSlack.mode === 'all'
              ? '일반 첨부를 포함해 새로 올리는 모든 PPT'
              : '‘발표 PPT 추가’로 새로 올린 PPT') +
            '를 즉시 전송합니다. 해당 채널의 멤버가 다운로드할 수 있습니다.',
          'applySlack',
          '켜기',
          '',
          false,
        );
        break;
      }
      await applySlack();
      break;
    }
    case 'applySlack':
      await applySlack();
      break;
    case 'slackToken': {
      const s = app.slack || {},
        token = value('#slackToken');
      if (!token) throw Error('Slack 봇 토큰을 입력하세요.');
      app.slack = await api('slack-save', {
        token,
        channel: s.channel,
        title: s.name,
        auto: s.auto,
        thursday: s.thursday,
        mode: s.all ? 'all' : 'deck',
      });
      slackChannels = null;
      slackChannelError = '';
      await syncLinks();
      redraw('slack');
      await loadChannels();
      toast('Slack 토큰을 저장했습니다.');
      break;
    }
    case 'slackReload':
      await loadChannels(true);
      break;
    case 'postDeck': {
      const f = draft.files.find((x) => x.id === v);
      if (!app.slack?.hasToken || !app.slack?.channel) {
        confirmBox(
          'Slack 연결 필요',
          '외부 연동에서 Slack을 연결하고 채널을 고르세요. 자동 전송을 켜지 않아도 수동 전송할 수 있습니다.',
          'view',
          '외부 연동 열기',
          'connect',
          false,
        );
        break;
      }
      confirmBox(
        'Slack으로 전송할까요?',
        f.name +
          ' 파일을 ' +
          channelLabel(app.slack) +
          ' 채널로 보냅니다. 공개 범위와 이전 전송 내역을 확인하세요.',
        'sendDeck',
        '전송',
        v + ' ' + app.slack.channel,
        false,
      );
      break;
    }
    case 'sendDeck': {
      // The channel the user just agreed to, even if another window changed it since.
      const [file, channel] = v.split(' ');
      const r = await slackSend(
        selected,
        draft.files.find((x) => x.id === file),
        false,
        true,
        channel,
      );
      closeModal();
      toast(r.sent ? 'Slack으로 전송했습니다.' : '같은 채널에 이미 보낸 원본입니다.');
      break;
    }
    default:
      return false;
  }
  return true;
}
async function applySlack() {
  const s = currentSlack;
  currentSlack = null;
  if (!s) return;
  closeModal();
  app.slack = await api('slack-save', s);
  redraw('slack');
  toast('전송 설정을 저장했습니다.');
}
