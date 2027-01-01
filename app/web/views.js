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
                  Math.floor(dayTexts(v).reduce((n, t) => n + t.text.length, 0) / 150) +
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
// In a tall window the days are not stretched and leave room for the list. Low rows show one line of text.
function fitBoard() {
  const cal = $('.cal'),
    day = cal?.lastElementChild,
    board = cal?.parentElement;
  if (!cal) return;
  if (board.id === 'board') {
    cal.classList.toggle('tight', day.offsetHeight < 88);
    return;
  }
  board.classList.remove('tall');
  board.style.setProperty('--day', Math.round(day.offsetWidth * 1.1) + 'px');
  board.classList.toggle('tall', day.offsetHeight > day.offsetWidth * 1.4);
  cal.classList.toggle('tight', day.offsetHeight < 88);
}
function miniGrass(shared = null, shown = month) {
  const el = $('#miniGrass');
  if (!el) return;
  let end = shown === dayNow().slice(0, 7) ? dayNow() : offset(plusMonth(shown, 1) + '-01', -1);
  let weeks = Math.max(15, Math.min(53, Math.round((el.clientWidth - 26) / 14)));
  let start = offset(end, -dt(end).getDay() - (weeks - 1) * 7),
    ds = (shared ? [...shared.keys()] : days()).filter((d) => d >= start && d <= end);
  put(el, grass(start, end, ds, shared) + `<div class="row"><span class="hint">최근 ${weeks}주 동안 <b>${ds.length}일</b> 기록</span>${scale()}</div>`);
  fitBoard();
}
function heading(n, tools = '') {
  return `<div class="row heading wrap"><p class="lead">${n}</p>${tools}</div>`;
}
function metrics(rows) {
  return `<div class="card metrics">${rows.map(([t, v, u]) => `<div class="metric"><div>${t}</div><strong>${v}</strong> ${u}</div>`).join('')}</div>`;
}
const kindTabs = (list) => segment('kind', [['', '', '전체'], ...list.map(([k, v]) => [k, '', esc(v)])], archKind);
function archiveView() {
  $('#main').innerHTML =
    `<div class="row wrap tools">${kindTabs(kindChoices())}<div class="searchBox flex">${ic('search', 16)}<input type="search" id="aq" aria-label="자료 검색" value="${esc(query)}" placeholder="파일명 또는 날짜"></div>${btn(short(selected) + '에 첨부', 'upload', 'paperclip')}</div><section class="card pad" id="archive"></section>`;
  drawArchive();
}
// The page of the chosen project: its month, what is left to do and what was written last, and below them its files. A
// group only holds projects, so nothing is added to it itself.
function projectView() {
  const held = new Set(materials().flatMap((m) => m.all.map(([d, f]) => kindValue(entry(d), f))));
  if (outlinesHere().length) held.add('outline');
  const choices = [...kindChoices(), ['outline', outlineName]].filter(([k]) => held.has(k));
  if (!held.has(archKind)) archKind = '';
  $('#main').innerHTML =
    `<div id="study"><div class="overview"></div><div class="row wrap tools"><h2>자료 <span class="muted"></span></h2>${choices.length > 1 ? kindTabs(choices) : ''}${filterTag() ? `<span class="grow"></span>${app.demo ? '' : `<div class="outlineFiles" role="group" aria-label="목차표"><button class="btn" data-a="outline" title="최근에 쓴 목차표 열기">${ic('list-tree', 16)}목차표</button><button class="btn" data-a="newOutline" title="새 목차표 만들기">${ic('plus', 15)}새 목차표</button><button class="btn" data-a="importOutline" aria-label="Markdown 목차표 가져오기" title="Markdown 파일을 새 목차표로 가져오기">${ic('import', 16)}</button></div>`}<button class="btn" data-a="upload">${ic('plus', 16)}자료 추가</button>` : ''}</div><section class="shelf" id="archive"></section></div>`;
  drawOverview();
  drawArchive();
  showBacklinks($('#study .tools h2'), 'project:' + filter);
}
function drawOverview() {
  const box = $('#study .overview'),
    todos = openTodos(),
    written = days().reverse(),
    ticked = box.querySelector('.left :checked')?.closest('.left'),
    at = document.activeElement;
  put(
    box,
    `<section class="monthBox"><div class="row"><h2><button data-a="jump">${monthLabel(month)}</button></h2><div class="pager">${icon('chevron-left', 'month', '이전 달', '-1')}${icon('chevron-right', 'month', '다음 달', '1')}</div></div>
  ${calendarGrid(month, '')}<button class="link" data-a="projectpage" data-v="calendar">${ic('calendar-days', 15)}달력 크게 보기</button></section>
 <section class="left todos"><div class="row"><h2>남은 할 일 <span class="muted">${todos.length || ''}</span></h2>${todos.length > 3 ? '<button class="link" data-a="todos">모두 보기</button>' : ''}</div>${todos.slice(0, 6).map((t) => todoRow(t)).join('') || '<p class="hint">남은 할 일이 없습니다.</p>'}</section>
 <section class="recent"><h2>최근 기록</h2>${
   written
     .slice(0, 6)
     .map((d) => {
       const source = summarySource(entry(d)), row = source.outline ? 'div' : 'button';
       return `<${row} ${source.outline ? 'class="previewDay"' : attrs('day', d)} title="${long(d)} 일지 보기">${source.outline ? previewDayButton(d) : ''}<span class="muted">${short(d)}</span>${previewText(source, d, 'truncate')}</${row}>`;
     })
     .join('') || `<p class="hint">아직 기록이 없습니다.</p>${filterTag() ? btn('오늘 기록 쓰기', 'today', 'notebook-pen') : ''}`
 }</section>`,
  );
  // What was just ticked stays in sight, so that a slip can be taken back.
  if (!ticked) return;
  ticked.querySelector('h2 span').textContent = todos.length || '';
  box.querySelector('.left').replaceWith(ticked);
  if (ticked.contains(at)) at.focus();
}
// One for each file of the days that are shown, the last studied first: the latest day that it is attached to (d, f),
// all of them, the notes on it from any day, the last day of either, and the latest comment among the notes.
function materials() {
  const held = new Map();
  for (const d of days().reverse())
    for (const f of filesOf(normalize(entry(d)))) {
      const k = materialID(f);
      if (!held.has(k)) held.set(k, { d, f, all: [] });
      held.get(k).all.push([d, f]);
    }
  const notes = journalDays()
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([d, v]) => toldNotes(d, v));
  return [...held]
    .map(([id, m]) => {
      const own = isPaper(m.f.name) ? notes.filter((n) => id.startsWith(n.sha)) : [],
        said = own.findLast((n) => n.comment.trim());
      return { ...m, notes: own, words: said ? plainText(said.comment) : '', last: [m.d, ...own.map((n) => n.day)].sort().at(-1) };
    })
    .sort((a, b) => b.last.localeCompare(a.last));
}
function drawArchive() {
  const all = view === 'archive',
    list = materials().filter(
      (m) =>
        (!archKind || m.all.some(([d, f]) => kindValue(entry(d), f) === archKind)) &&
        (!all || (m.all.map(([d]) => d).join(' ') + ' ' + m.f.name).toLowerCase().includes(query.toLowerCase())),
    );
  if (all) {
    $('#archive').innerHTML = storageOverview(list.flatMap((m) => m.all.map(([, f]) => f))) + (list.map(materialLine).join('') || empty('표시할 파일이 없습니다', '일지에 파일을 첨부하면 여기에 나옵니다.'));
    return;
  }
  const outlines = !archKind || archKind === 'outline' ? outlinesHere() : [];
  $('#study .tools h2 span').textContent = list.length + outlines.length || '';
  putRows(
    $('#archive'),
    list.length + outlines.length
      ? [...outlines.map(outlineCard), ...list.map(materialCard)]
      : [empty('아직 자료가 없습니다', filterTag() ? '‘자료 추가’를 누르거나 파일을 끌어다 놓으면 오늘 일지에 첨부합니다.' : '아래 프로젝트에 자료를 추가하면 여기에 모입니다.')],
  );
  drawCovers();
}
function statsView() {
  let y = statsYear,
    ds = daysIn(String(y)),
    vs = ds.map((d) => normalize(entry(d))),
    tasks = vs.flatMap((v) => v.tasks),
    files = vs.flatMap(filesOf),
    months = Array.from({ length: 12 }, (_, i) => ds.filter((d) => +d.slice(5, 7) === i + 1).length);
  let dateTool = `<div class="flex">${icon('chevron-left', 'year', '이전 연도', -1)}<h2>${y}년</h2>${icon('chevron-right', 'year', '다음 연도', 1)}</div>`;
  const shown = filter && new Set([filter, ...tree(filter).map((p) => p.id)]);
  let ps = tree()
    .filter((p) => !shown || shown.has(p.id))
    .map((p) => ({ ...p, total: vs.filter(within(p.id)).length }));
  if (!filter)
    ps.push({
      name: '미분류',
      id: '',
      depth: 0,
      color: '#88999c',
      total: vs.filter((v) => !v.projects.length).length,
    });
  $('#main').innerHTML =
    `<div class="row wrap tools">${dateTool}${onlyProject()}</div>` +
    metrics([
      ['기록한 날', ds.length, '일'],
      ['첨부 자료', files.length, '개'],
      [
        '완료한 할 일',
        tasks.filter((t) => t.done).length,
        '/ ' + tasks.length + '개',
      ],
    ]) +
    `<div class="card pad"><div class="row"><h3>연간 기록</h3>${scale()}</div><div class="scroll"><div class="yearGrass">${grass(y + '-01-01', y + '-12-31', ds)}</div></div><p class="hint">글, 첨부, 끝낸 할 일이 많을수록 진하게 표시합니다.</p></div>
 <div class="two"><section class="card pad"><h3>월별 기록 일수</h3><div class="bars">${months.map((n, i) => `<button ${attrs('day', y + '-' + pad(i + 1) + '-01')}><b>${n}</b><i style="height:${(135 * n) / Math.max(1, ...months)}px"></i>${i + 1}월</button>`).join('')}</div></section><section class="card pad"><h3>프로젝트별 기록 일수</h3><div class="col barsList">${ps.map((p) => `<div><div class="flex sm">${indent(p)}${dot(p)}${esc(p.name)}<b class="push">${p.total}일</b></div><div class="track"><div style="width:${(100 * p.total) / Math.max(ds.length, 1)}%;background:${p.color}"></div></div></div>`).join('')}</div><p class="hint">하루에 프로젝트가 여러 개면 각각 하루로 셉니다.${ps.some((p) => p.depth) ? ' 상위 프로젝트에는 하위 프로젝트의 날도 들어갑니다.' : ''}</p></section></div>`;
}
const section = (t, s, mark = '##') => (s?.trim() ? `${mark} ${t}\n\n${s.trim()}\n\n` : '');
function taskText(v) {
  return v.tasks.map((t) => '- [' + (t.done ? 'x' : ' ') + '] ' + t.text).join('\n');
}
// Changes every line of a text except those of code and tables.
function eachLine(text, change, keep = (l) => l) {
  text = text.trim().replace(/\r\n?|[\u2028\u2029]/g, '\n');
  const blocks = mdBlocks(text);
  let at = 0;
  return text.split('\n').map((l) => {
    const from = at;
    at += l.length + 1;
    return blocks.some(([a, b]) => a < at && from < b) ? keep(l) : change(l);
  });
}
function dailyText(d, level = 1, notes = true) {
  const v = normalize(entry(d)),
    mark = '#'.repeat(level + 1);
  // Titles inside a text rank below the title of its section.
  const text = (s) => eachLine(s, (l) => l.replace(/^#+(?= )/, (own) => (mark + own).slice(0, 6))).join('\n');
  const rest = {
    tasks: () => taskText(v),
    lectures: () => v.lectures.map(lectureText).join('\n'),
    files: () => v.files.map((f) => '- [' + kindName(v, f) + '] ' + f.name).join('\n'),
  };
  return (
    '#'.repeat(level) +
    ' ' +
    long(d) +
    ' ' +
    weekday(d) +
    '\n' +
    (v.projects.length ? '\n' + v.projects.map((p) => project(p)?.name).join(' · ') + '\n' : '') +
    '\n' +
    dayLayout(v)
      .map((x) => section(x.title, isText(x.id) ? text(textOf(v, x.id)) : rest[x.id](), mark))
      .join('') +
    (notes ? section('논문 주석', notesText(d, v, mark, text), mark) : '')
  );
}
function weeklyText(ds) {
  let groups = new Map(),
    learn = [],
    more = new Map(),
    todo = [],
    done = [],
    files = [];
  for (let d of ds) {
    const v = normalize(entry(d)),
      p = v.projects.map((x) => project(x)?.name).join(' · ') || '미분류',
      prefix = d.slice(5).replace('-', '.') + '  ';
    if (!groups.has(p)) groups.set(p, []);
    // One item for every line, with the day before it. Code and tables go below the line before them.
    const items = (text) => {
      const out = eachLine(
        text,
        (l) => {
          const [, box = '', words] = /^\s*(?:[-*+>#]+\s+)?(\[[ xX]\] )?\s*(.*)$/.exec(l);
          return words && '- ' + box + prefix + words;
        },
        (l) => '  ' + l,
      ).filter(Boolean);
      return out[0]?.startsWith(' ') ? ['- ' + prefix.trim(), ...out] : out;
    };
    groups.get(p).push(...items(v.work));
    learn.push(...items(v.learn));
    for (const t of dayTexts(v))
      if (t.key !== 'work' && t.key !== 'learn') more.set(t.title, [...(more.get(t.title) || []), ...items(t.text)]);
    for (let t of v.tasks) (t.done ? done : todo).push(t.text.trim());
    for (let l of v.lectures) files.push('- ' + prefix + '[강의] ' + lectureText(l).slice(2));
    for (let f of filesOf(v)) files.push('- ' + prefix + '[' + kindName(v, f) + '] ' + f.name);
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
    [...more].map(([title, ls]) => section(title, ls.join('\n'))).join('') +
    section('다음 할 일', uniq(todo)) +
    section('참고 자료', files.join('\n'))
  );
}
// Statistics and reports are of one project or of all. In the sidebar a project opens its own page.
const onlyProject = () => `<select class="txt" id="onlyProject" aria-label="프로젝트"><option value="">모든 프로젝트</option>${projectOptions(filter)}</select>`;
function reportsView() {
  $('#main').innerHTML =
    `<div class="row wrap gap12 tools"><div class="flex wrap"><div class="range"><input type="date" min="1000-01-01" max="9999-12-31" class="txt" aria-label="시작일" id="rangeStart" value="${reportStart}">–<input type="date" min="1000-01-01" max="9999-12-31" class="txt" aria-label="종료일" id="rangeEnd" value="${reportEnd}"></div>
 ${onlyProject()}</div>
 <div class="flex">${btn('지난주', 'range', '', 'tiny', 'prev')}${btn('이번 주', 'range', '', 'tiny', 'week')}${btn('이번 달', 'range', '', 'tiny', 'month')}</div></div><div id="reportBody"></div>`;
  reportBody();
}
// Reports changed by hand, by what they are about, with the text that was there before. They last until the app is closed.
const reportEdits = new Map(),
  reportKey = () => [reportKind, reportStart, reportEnd, filter].join();
let reportMade = '';
function keepReport(text) {
  const k = reportKey();
  if (text === reportMade) reportEdits.delete(k);
  else reportEdits.set(k, { made: reportEdits.get(k)?.made ?? reportMade, text });
}
// The report to copy or export. After that the app closes without asking about it.
function takeReport() {
  const own = reportEdits.get(reportKey());
  if (own) own.taken = true;
  return $('#reportText').value;
}
function reportBody() {
  const ds = days().filter((d) => d >= reportStart && d <= reportEnd),
    own = reportEdits.get(reportKey()),
    head = (tools) =>
      `<div class="row wrap tools">${segment(
        'reportKind',
        [
          ['weekly', 'presentation', '주간 미팅'],
          ['full', 'book-open', '일지 모음'],
        ],
        reportKind,
      )}${tools}</div>`;
  if (!ds.length && !own) {
    $('#reportBody').innerHTML =
      head('') +
      empty(
        reportStart > reportEnd ? '시작일이 종료일보다 늦습니다.' : '이 기간에 작성한 기록이 없습니다.',
        '기간이나 프로젝트를 바꿔 보세요.',
      );
    return;
  }
  const vs = ds.map((d) => normalize(entry(d))),
    fileCount = vs.flatMap(reportKind === 'weekly' ? filesOf : (v) => v.files).length;
  const title =
    (reportKind === 'weekly' ? '주간 연구 미팅' : '연구 일지') +
    (filter ? ' · ' + project(filter).name : '');
  reportMade = (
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
      (reportKind === 'weekly' ? weeklyText(ds) : ds.map((d) => dailyText(d, 2)).join('\n'))
  ).trim();
  $('#reportBody').innerHTML =
    head(`<div class="flex wrap">${btn('복사', 'reportcopy', 'copy')}${btn('Markdown', 'md', 'download')}${btn('Notion', 'reportnotion', 'send')}${btn('PDF로 저장', 'print', 'printer', 'primary')}</div>`) +
    `<div class="card pad report"><div class="row"><p class="hint">${own && own.made !== reportMade ? '보고서를 고친 뒤에 일지가 바뀌었습니다. ‘다시 생성’을 누르면 고친 내용을 버리고 지금 일지로 만듭니다.' : '여기서 고친 내용은 앱을 닫으면 사라집니다. 그 전에 복사하거나 PDF로 저장하세요.'}</p><button class="link" data-a="regen" title="고친 내용을 버리고 지금 일지로 만듭니다">${ic('rotate-ccw', 14)}다시 생성</button></div>
 <md-text class="txt longtext" aria-label="보고서 초안" id="reportText" value="${esc(own?.text ?? reportMade)}"></md-text>
 <p class="hint">PDF에는 첨부파일 이름만 들어갑니다. 인쇄 창에서 ‘PDF로 저장’을 고르세요.</p></div>`;
}
async function printReport(text) {
  $('#printing').innerHTML = `<div class="letterhead">Dayfolio 연구 일지</div><div class="md">${md(text.trim())}</div>`;
  await formulasDrawn($('#printing')).catch(() => {}); // their source is printed then
  let prev = document.title;
  document.title = 'Dayfolio_' + reportStart + '_' + reportEnd;
  window.print();
  document.title = prev;
}
async function otherActions(a, v) {
  switch (a) {
    case 'kind':
      archKind = v;
      view === 'project' ? projectView() : archiveView();
      break;
    case 'year':
      statsYear = Math.max(1000, Math.min(9998, statsYear + Number(v)));
      statsView();
      break;
    case 'reportKind':
      reportKind = v;
      reportsView();
      break;
    case 'range': {
      let t = dayNow();
      reportStart = v === 'month' ? t.slice(0, 7) + '-01' : offset(monday(t), v === 'prev' ? -7 : 0);
      reportEnd =
        v === 'month' ? offset(plusMonth(t.slice(0, 7), 1) + '-01', -1) : offset(reportStart, 6);
      reportsView();
      break;
    }
    case 'regen':
      reportEdits.delete(reportKey());
      reportBody();
      break;
    case 'reportcopy':
      await copyText(takeReport());
      break;
    case 'md':
      download('Dayfolio_' + reportStart + '_' + reportEnd + '.md', takeReport());
      break;
    case 'print':
      await printReport(takeReport());
      break;
    default:
      return false;
  }
  return true;
}

// What is left to do on all days, the newest first: the list of each day and the check boxes in its texts.
// Each is told by its day, its field and its place there.
function openTodos() {
  return days()
    .reverse()
    .flatMap((d) => {
      const x = d === selected ? draft : entry(d);
      return [
        ...dayTexts(x).flatMap(({ key: k, text }) => mdTodos(text).map((t) => ({ d, k, ...t }))),
        ...(x.tasks || []).flatMap((t, at) => (t.done || !t.text.trim() ? [] : [{ d, k: 'tasks', at, text: t.text }])),
      ];
    });
}
function todoRow(t, dated = false) {
  const words = esc(plainText('- [ ] ' + t.text) || t.text);
  return `<div class="todo"><input type="checkbox" aria-label="완료" data-todo="${esc(JSON.stringify(t))}"><button ${attrs('day', t.d)} title="${long(t.d)}">${dated ? `<span class="truncate">${words}</span><span class="muted xs">${short(t.d)}</span>` : words}</button></div>`;
}
function recentWork() {
  const todos = openTodos().filter((t) => t.d < selected).slice(0, 4),
    recent = days().reverse().filter((d) => d <= selected).slice(0, 5);
  if (!recent.length) return '';
  return `<div class="timeline recentWork">
    ${todos.length ? `<section class="todos"><div class="row"><h3>이어 할 일</h3><button class="link" data-a="todos">모두 보기</button></div>
      ${todos.map((t) => todoRow(t, true)).join('')}</section>` : ''}
    <section><div class="row"><h3>최근 기록</h3></div>${recent.map((d) => entryLine(d)).join('')}</section>
  </div>`;
}
function countTodos() {
  const b = $('#todoBtn'),
    list = openTodos(),
    n = list.length;
  if (!b) return;
  put(b, ic('list-todo', 17) + '<span>할 일</span>' + (n ? `<b>${n}</b>` : ''));
  b.title = b.ariaLabel = `남은 할 일 ${n}개`;
  if (!$('#overlay .todos')) return;
  $('#overlay .todos h2').textContent = b.title;
  // What is checked stays in the menu, so a slip can be taken back. Any other change moves the places.
  const checked = $$('#overlay [data-todo]:checked').map((c) => c.dataset.todo),
    shown = $$('#overlay [data-todo]:not(:checked)').map((c) => c.dataset.todo);
  if (shown + '' !== list.map((t) => JSON.stringify(t)).filter((t) => !checked.includes(t)) + '') todoMenu(b);
}
function todoMenu(button) {
  const list = openTodos();
  let day;
  menu(
    button,
    `남은 할 일 ${list.length}개`,
    list
      .map((t) => {
        const { d } = t,
          ago = Math.round((dt(dayNow()) - dt(d)) / 86400000),
          head = d === day ? '' : `<h3>${d.slice(0, 4) === dayNow().slice(0, 4) ? short(d) : long(d)} ${weekday(d)}<span>${ago > 0 ? ago + '일 전' : ago ? '' : '오늘'}</span></h3>`;
        day = d;
        return head + todoRow(t);
      })
      .join('') || '<p class="hint none">남은 할 일이 없습니다.</p>',
    '',
    'broad todos',
  );
}
async function checkTodo({ d, k, at, text }, done) {
  // An earlier save can have brought what another window wrote and moved the places, so the nearest one
  // that says the same is meant. Tells whether there is one.
  const change = (x) => {
    const near = (list, place) => list.sort((a, b) => Math.abs(place(a) - at) - Math.abs(place(b) - at))[0];
    if (k === 'tasks') {
      const t = near(x.tasks.filter((t) => t.text === text && !!t.done !== done), (t) => x.tasks.indexOf(t));
      if (t) t.done = done;
      return !!t;
    }
    const all = textOf(x, k),
      m = near([...all.matchAll(/\[([ xX])\](.*)/g)].filter((m) => m[2].trim() === text && (m[1] === ' ') === done), (m) => m.index + 1);
    if (m) setText(x, k, all.slice(0, m.index + 1) + (done ? 'x' : ' ') + all.slice(m.index + 2));
    return !!m;
  };
  if (d === selected) {
    if (!change(draft)) return countTodos();
    if ($('#book')) drawBook();
    mark();
    return saveNow();
  }
  await queue(async () => {
    const x = normalize(entry(d));
    if (!change(x)) return;
    state = (await api('save', { date: d, entry: x, base: normalize(entry(d)) })).state;
  });
  countTodos();
  if (view === 'home') refreshCalendar();
  if (view === 'project') drawOverview();
  if (!sameDay(entry(selected), draftBase)) {
    elsewhere = true;
    refresh();
  }
}
