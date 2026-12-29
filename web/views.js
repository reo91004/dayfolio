'use strict';
function grass(a, b, ds, shared = null) {
  const start = offset(a, -dt(a).getDay()),
    weeks = 1 + Math.floor(Math.round((dt(b) - dt(start)) / 86400000) / 7);
  let set = new Set(ds),
    s = `<div class="grass" style="--weeks:${weeks}">`,
    last = -5;
  for (let w = 0; w < weeks; w++) {
    let d = offset(start, w * 7),
      m = offset(d, 6);
    if (
      ((w === 0 && dt(m).getDate() < 20) ||
        d.slice(8, 10) === '01' ||
        m.slice(5, 7) !== d.slice(5, 7)) &&
      w - last >= 3 &&
      w < weeks - 1
    ) {
      last = w;
      s += `<span class="axis" style="grid-row:1;grid-column:${w + 2}">${+m.slice(5, 7)}월</span>`;
    }
    for (let i = 0; i < 7; i++) {
      let k = offset(d, i);
      if (k < a || k > b) continue;
      let v = shared ? shared.get(k) : set.has(k) ? normalize(entry(k)) : null,
        lv = shared
          ? Math.min(4, v?.posts.length || 0)
          : v
            ? Math.min(
                4,
                1 +
                  Math.floor((v.work.length + v.learn.length) / 150) +
                  Math.min(2, v.files.length) +
                  Number(v.tasks.some((t) => t.done)),
              )
            : 0;
      let t = k + (v ? ' · ' + summary(v).slice(0, 40) : ' · 기록 없음');
      s += `<button class="square lv${lv} ${k === dayNow() ? 'isnow' : ''}" style="grid-column:${w + 2};grid-row:${i + 2}" title="${esc(t)}" aria-label="${esc(t)}" ${attrs(shared ? 'roomDay' : 'day', k)}></button>`;
    }
  }
  for (let i = 1; i < 7; i += 2)
    s += `<span class="axis" style="grid-row:${i + 2};grid-column:1">${weekdays[i]}</span>`;
  return s + '</div>';
}
function scale() {
  return `<span class="flex scale">적음 ${[0, 1, 2, 3, 4].map((i) => `<i class="square lv${i}"></i>`).join('')} 많음</span>`;
}
function fitBoard() {
  const cal = $('.cal'),
    act = $('.activity');
  if (!cal || !act) return;
  if (innerWidth <= 960) {
    cal.style.height = '';
    cal.classList.add('tight');
    return;
  }
  const rows = Number(cal.style.getPropertyValue('--rows'));
  const area =
    innerHeight -
    cal.getBoundingClientRect().top -
    window.scrollY -
    act.offsetHeight -
    parseFloat(getComputedStyle(act).marginTop) -
    parseFloat(getComputedStyle($('#main')).paddingBottom);
  cal.style.height = Math.max(rows * (innerHeight <= 830 ? 65 : 77) + 40, Math.min(775, area)) + 'px';
  cal.classList.toggle('tight', (cal.offsetHeight - 40) / rows < 94);
}
function miniGrass(shared = null, shown = month) {
  const el = $('#miniGrass');
  if (!el) return;
  let end = shown === dayNow().slice(0, 7) ? dayNow() : offset(plusMonth(shown, 1) + '-01', -1);
  let weeks = Math.max(15, Math.min(53, Math.round((el.clientWidth - 26) / 14)));
  let start = offset(end, -dt(end).getDay() - (weeks - 1) * 7),
    ds = (shared ? [...shared.keys()] : days()).filter((d) => d >= start && d <= end);
  el.innerHTML =
    grass(start, end, ds, shared) +
    `<div class="row"><span class="hint">최근 ${weeks}주 동안 <b>${ds.length}일</b> 기록</span>${scale()}</div>`;
  fitBoard();
}
function heading(t, n, tools = '') {
  return `<div class="row heading wrap"><div><h1>${t}</h1><p class="muted sm">${n}</p></div>${tools}</div>`;
}
function metrics(rows) {
  return `<div class="metrics">${rows.map(([n, t, v, u]) => `<div class="card metric"><div class="flex muted sm">${ic(n)}${t}</div><strong>${v}</strong> ${u}</div>`).join('')}</div>`;
}
function archiveView() {
  $('#main').innerHTML =
    heading(
      '첨부 자료',
      '같은 자료를 여러 날에 연결해도 원본은 한 번만 저장합니다.',
      btn(short(selected) + '에 첨부', 'upload', 'paperclip', 'soft'),
    ) +
    `<div class="row wrap tools">${segment('kind', [['', '', '전체'], ...Object.entries(kinds).map(([k, v]) => [k, '', v])], archKind)}<div class="searchBox flex">${ic('search', 16)}<input type="search" id="aq" value="${esc(query)}" placeholder="파일명 또는 날짜"></div></div><section class="card pad" id="archive"></section>`;
  drawArchive();
}
function drawArchive() {
  let fs = days()
    .reverse()
    .flatMap((d) => normalize(entry(d)).files.map((f) => [d, f]))
    .filter(
      ([d, f]) =>
        (!archKind || f.kind === archKind) &&
        (d + ' ' + f.name).toLowerCase().includes(query.toLowerCase()),
    );
  $('#archive').innerHTML =
    `${storageOverview(fs.map(([, f]) => f))}` +
    (fs.length
      ? fs.map(([d, f]) => fileLine(d, f, false)).join('')
      : empty('folder-open', '표시할 파일이 없습니다', '일지에 첨부한 자료가 여기에 모입니다.'));
}
function statsView() {
  let y = statsYear,
    ds = daysIn(String(y)),
    vs = ds.map((d) => normalize(entry(d))),
    tasks = vs.flatMap((v) => v.tasks),
    files = vs.flatMap((v) => v.files),
    months = Array.from({ length: 12 }, (_, i) => ds.filter((d) => +d.slice(5, 7) === i + 1).length);
  let dateTool = `<div class="flex">${icon('chevron-left', 'year', '이전 연도', -1)}<h2>${y}년</h2>${icon('chevron-right', 'year', '다음 연도', 1)}</div>`;
  let ps = state.projects
    .filter((p) => !filter || filter === p.id)
    .map((p) => ({ ...p, total: vs.filter((v) => v.projects.includes(p.id)).length }));
  if (!filter)
    ps.push({
      name: '미분류',
      id: '',
      color: '#88999c',
      total: vs.filter((v) => !v.projects.length).length,
    });
  $('#main').innerHTML =
    heading('연구 활동', '기록을 남긴 날과 프로젝트별 활동을 확인하세요.', dateTool) +
    metrics([
      ['calendar-check', '기록한 날', ds.length, '일'],
      ['paperclip', '첨부 자료', files.length, '개'],
      [
        'circle-check-big',
        '완료한 할 일',
        tasks.filter((t) => t.done).length,
        '/ ' + tasks.length + '개',
      ],
      ['hard-drive', '원본 용량', bytes(uniqueBytes(files)), ''],
    ]) +
    `<div class="card pad"><div class="row"><h3>연간 기록</h3>${scale()}</div><div class="scroll"><div class="yearGrass">${grass(y + '-01-01', y + '-12-31', ds)}</div></div><p class="hint">기록한 날에 색이 표시됩니다. 본문 150자마다 한 단계, 첨부 1개마다 최대 두 단계, 완료한 할 일이 있으면 한 단계 더 진해집니다.</p></div>
 <div class="two"><section class="card pad"><h3>월별 기록 일수</h3><div class="bars">${months.map((n, i) => `<button ${attrs('day', y + '-' + pad(i + 1) + '-01')}><b>${n}</b><i style="height:${Math.max(1, (135 * n) / Math.max(1, ...months))}px"></i>${i + 1}월</button>`).join('')}</div></section><section class="card pad"><h3>프로젝트별 기록 일수</h3><div class="col barsList">${ps.map((p) => `<div><div class="flex sm">${dot(p)}${esc(p.name)}<b class="push">${p.total}일</b></div><div class="track"><div style="width:${(100 * p.total) / Math.max(ds.length, 1)}%;background:${p.color}"></div></div></div>`).join('')}</div><p class="hint">하루에 프로젝트를 여러 개 선택하면 각각 집계합니다.</p></section></div>`;
}
const section = (t, s) => (s?.trim() ? `## ${t}\n\n${s.trim()}\n\n` : '');
function taskText(v) {
  return v.tasks.map((t) => '- [' + (t.done ? 'x' : ' ') + '] ' + t.text).join('\n');
}
function dailyText(d, level = 1) {
  const v = normalize(entry(d));
  return (
    '#'.repeat(level) +
    ' ' +
    long(d) +
    ' ' +
    weekday(d) +
    '\n' +
    (v.projects.length ? '\n' + v.projects.map((p) => project(p)?.name).join(' · ') + '\n' : '') +
    '\n' +
    [
      section('오늘 한 일', v.work),
      section('배운 점과 질문', v.learn),
      section('다음 할 일', taskText(v)),
      section('기초 공부', v.lectures.map(lectureText).join('\n')),
      section('첨부 자료', v.files.map((f) => '- [' + kinds[f.kind] + '] ' + f.name).join('\n')),
    ]
      .join('')
      .replace(/^## /gm, level === 1 ? '## ' : '### ')
  );
}
function weeklyText(ds) {
  let groups = new Map(),
    learn = [],
    todo = [],
    done = [],
    files = [];
  for (let d of ds) {
    const v = normalize(entry(d)),
      p = v.projects.map((x) => project(x)?.name).join(' · ') || '미분류',
      prefix = d.slice(5).replace('-', '.') + '  ';
    if (!groups.has(p)) groups.set(p, []);
    let lines = v.work
      .trim()
      .split(/\n+/)
      .map((x) => x.replace(/^\s*[-*>#]+\s*/, '').trim())
      .filter(Boolean);
    for (let l of lines) groups.get(p).push('- ' + prefix + l);
    if (v.learn.trim()) learn.push('- ' + prefix + v.learn.trim());
    for (let t of v.tasks) (t.done ? done : todo).push(t.text.trim());
    for (let l of v.lectures) files.push('- ' + prefix + '[강의] ' + lectureText(l).slice(2));
    for (let f of v.files) files.push('- ' + prefix + '[' + kinds[f.kind] + '] ' + f.name);
  }
  let top = [...groups]
    .filter(([, ls]) => ls.length)
    .map(([k, ls]) => '### ' + k + '\n' + ls.join('\n'))
    .join('\n\n');
  let uniq = (arr) => [...new Set(arr)].map((t) => '- ' + t).join('\n');
  return (
    section('프로젝트별 진행 내용', top) +
    section('완료한 할 일', uniq(done)) +
    section('배운 점과 논의할 질문', learn.join('\n')) +
    section('다음 할 일', uniq(todo)) +
    section('참고 자료', files.join('\n'))
  );
}
function reportsView() {
  $('#main').innerHTML =
    heading(
      '연구 보고서',
      '기간과 프로젝트를 선택하면 해당 날짜의 일지 전체가 포함됩니다.',
      segment(
        'reportKind',
        [
          ['weekly', 'presentation', '주간 미팅'],
          ['full', 'book-open', '일지 모음'],
        ],
        reportKind,
      ),
    ) +
    `<div class="card pad row wrap gap12"><div class="flex wrap"><input type="date" min="1000-01-01" max="9999-12-31" class="txt" aria-label="시작일" id="rangeStart" value="${reportStart}">–<input type="date" min="1000-01-01" max="9999-12-31" class="txt" aria-label="종료일" id="rangeEnd" value="${reportEnd}">
 <select class="txt" id="reportProject"><option value="">모든 프로젝트</option>${state.projects.map((p) => `<option value="${p.id}" ${filter === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
 <div class="flex">${btn('지난주', 'range', '', 'tiny', 'prev')}${btn('이번 주', 'range', '', 'tiny', 'week')}${btn('이번 달', 'range', '', 'tiny', 'month')}</div></div><div id="reportBody"></div>`;
  reportBody();
}
function reportBody() {
  const ds = days().filter((d) => d >= reportStart && d <= reportEnd);
  if (!ds.length) {
    $('#reportBody').innerHTML = empty(
      'notebook-text',
      reportStart > reportEnd ? '시작일을 종료일보다 앞에 두세요.' : '이 기간에 작성한 기록이 없습니다.',
      '기간이나 프로젝트를 바꿔보세요.',
    );
    return;
  }
  const vs = ds.map((d) => normalize(entry(d))),
    fileCount = vs.flatMap((v) => v.files).length;
  const title =
    (reportKind === 'weekly' ? '주간 연구 미팅' : '연구 일지') +
    (filter ? ' · ' + project(filter).name : '');
  const text =
    reportCustom ||
    '# ' +
      title +
      '\n\n' +
      reportStart +
      '  —  ' +
      reportEnd +
      '    ·    기록 ' +
      ds.length +
      '일    ·    첨부 ' +
      fileCount +
      '개\n\n' +
      (reportKind === 'weekly' ? weeklyText(ds) : ds.map((d) => dailyText(d, 2)).join('\n'));
  $('#reportBody').innerHTML =
    `<div class="row wrap tools"><div class="flex wrap">${btn('복사', 'reportcopy', 'copy')}${btn('Markdown', 'md', 'download')}${btn('Notion', 'reportnotion', 'send')}</div>${btn('PDF로 저장', 'print', 'printer', 'primary')}</div>
 <div class="card pad report"><div class="row wrap"><div><h3>보고서 초안</h3><p class="hint">원본과 별도로 수정할 수 있습니다. 화면을 떠나거나 기간을 변경하기 전에 내보내세요.</p></div>${btn('다시 생성', 'regen', 'rotate-ccw', 'tiny')}</div>
 <textarea class="txt longtext" aria-label="보고서 초안" id="reportText" spellcheck="false">${esc(text.trim())}</textarea>
 <p class="hint">PDF에는 첨부파일 이름을 기재합니다. 인쇄 창에서 PDF로 저장을 선택하세요.</p></div>`;
}
function printReport(text) {
  const lines = text.trim().split('\n');
  let html = '<div class="letterhead">DAYFOLIO &nbsp; / &nbsp; RESEARCH JOURNAL</div>';
  for (let l of lines) {
    if (l.startsWith('# ')) html += '<h1>' + esc(l.slice(2)) + '</h1>';
    else if (l.startsWith('## ')) html += '<h2>' + esc(l.slice(3)) + '</h2>';
    else if (l.startsWith('### ')) html += '<h3>' + esc(l.slice(4)) + '</h3>';
    else if (l.trim())
      html +=
        '<p>' +
        esc(
          l
            .replace(/^- \[x\] /, '[완료] ')
            .replace(/^- \[ \] /, '[예정] ')
            .replace(/^- /, '•  '),
        ) +
        '</p>';
  }
  $('#printing').innerHTML = html;
  let prev = document.title;
  document.title = 'Dayfolio_' + reportStart + '_' + reportEnd;
  window.print();
  document.title = prev;
}
async function otherActions(a, v) {
  switch (a) {
    case 'kind':
      archKind = v;
      archiveView();
      break;
    case 'year':
      statsYear = Math.max(1000, Math.min(9998, statsYear + Number(v)));
      statsView();
      break;
    case 'reportKind':
      reportKind = v;
      reportCustom = '';
      reportsView();
      break;
    case 'range': {
      let t = dayNow();
      reportStart = v === 'month' ? t.slice(0, 7) + '-01' : offset(monday(t), v === 'prev' ? -7 : 0);
      reportEnd =
        v === 'month' ? offset(plusMonth(t.slice(0, 7), 1) + '-01', -1) : offset(reportStart, 6);
      reportCustom = '';
      reportsView();
      break;
    }
    case 'regen':
      reportCustom = '';
      reportBody();
      break;
    case 'reportcopy':
      await copyText($('#reportText').value);
      break;
    case 'md':
      download('Dayfolio_' + reportStart + '_' + reportEnd + '.md', $('#reportText').value);
      break;
    case 'print':
      printReport($('#reportText').value);
      break;
    default:
      return false;
  }
  return true;
}
