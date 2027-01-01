'use strict';
let dailyDraft = null;

async function dailyDraftBox() {
  if (dailyDraft?.running) return toast('자료를 처리하고 있습니다. 완료한 초안은 초안함에서 확인할 수 있어요.');
  if (app.localOnly) return modal('외부 연동이 잠겨 있습니다', '<p class="detail">연구 기록을 읽고 초안을 만들려면 외부 연동의 잠금을 풀어 주세요.</p>', btn('닫기', 'close') + btn('외부 연동', 'view', '', 'primary', 'connect'));
  const projectID = filterTag() || draft.projects[0] || '';
  if (!dailyDraft || dailyDraft.date !== selected) dailyDraft = { date: selected, project: projectID, sources: [], page: '', folder: '', path: '' };
  const d = dailyDraft;
  const info = await api('daily-draft', { op: 'info', date: d.date });
  d.page ||= info.notes?.[d.project] || '';
  const tools = Object.keys(toolLabel).filter(t => info.tools[t]);
  d.tool ||= tools.includes('codex') ? 'codex' : tools[0];
  modal('오늘 한 일 초안 · ' + long(d.date), `<div class="col dailyDraftBox">
    <p class="hint">참고할 자료를 고르고 본문을 확인하세요. 선택한 내용만 고른 AI 서비스에 전송됩니다. 내 해석은 ‘배운 점과 질문’에 직접 적을 수 있어요.</p>
    <label class="control">프로젝트<select class="txt" id="ddProject"><option value="">공통</option>${projectOptions(d.project, taggable())}</select></label>
    <details ${d.sources.length ? '' : 'open'}><summary>Notion 연구 기록</summary><div class="col">
      <label class="control">연구 기록 DB 또는 페이지 링크<input class="txt" id="ddPage" value="${esc(d.page)}" placeholder="https://www.notion.so/…"></label>
      <p class="hint">DB의 ‘날짜’와 ‘하루 일지’ 체크로 찾습니다. 성공한 DB는 프로젝트별로 기억합니다. 기존 일지 동기화 설정은 유지됩니다.</p>
      <div class="row wrap"><button type="button" class="btn tiny" id="ddFind">이날의 연구 기록 찾기</button><button type="button" class="btn tiny" id="ddRead">페이지 읽기</button></div>
      <div id="ddNotes" class="stack"></div>
    </div></details>
    <details><summary>연구 폴더 · Git / 파일</summary><div class="col">
      ${(prefs.folders || []).length ? `<label class="control">폴더<select class="txt" id="ddFolder">${prefs.folders.map(f => `<option value="${esc(f.id)}" ${d.folder === f.id ? 'selected' : ''}>${esc(f.name + ' · ' + (f.host || '이 컴퓨터'))}</option>`).join('')}</select></label><div class="row wrap"><button type="button" class="btn tiny" id="ddGit">이날의 커밋 읽기</button></div><label class="control">읽을 파일 경로<input class="txt" id="ddPath" value="${esc(d.path)}" placeholder="notes/2027-01-01.md"></label><button type="button" class="btn tiny" id="ddFile">파일 발췌 읽기</button><p class="hint">등록한 폴더 안의 파일만 읽습니다. 파일은 첫 800줄까지 확인하며, 다른 날짜의 내용은 제외해 주세요.</p>` : '<p class="hint">설정 → 외부 연동에서 연구 폴더를 먼저 등록하세요.</p>'}
    </div></details>
    <div><h3 class="sm">참고 자료</h3><div id="ddSources" class="stack"></div></div>
    <div class="row wrap"><label class="control grow">초안 작성 도구<select class="txt" id="ddTool">${tools.map(t => `<option value="${t}" ${t === d.tool ? 'selected' : ''}>${toolLabel[t]}</option>`).join('')}</select></label><span class="hint">${tools.length ? '선택 도구의 질문 모델 설정을 사용합니다.' : '설치된 AI CLI가 없습니다. 자료를 직접 가져올 수 있습니다.'}</span></div>
    <p class="hint" id="ddStatus" role="status"></p>
  </div>`, btn('닫기', 'close') + '<button class="btn" type="button" id="ddImport">그대로 가져오기</button><button class="btn primary" type="button" id="ddMake">초안 만들기</button>');
  const box = $('#overlay .dailyDraftBox'), here = () => $('#overlay .dailyDraftBox') === box;
  const status = (text, error = false) => { if (!here()) return; $('#ddStatus').textContent = text; $('#ddStatus').classList.toggle('danger', error); };
  const busy = async (action) => {
    if (d.running) return;
    d.running = true;
    const controls = new Map($$('#overlay button, #overlay input, #overlay textarea, #overlay select').filter(b => b.dataset.a !== 'close').map(b => [b, b.disabled]));
    controls.forEach((_, b) => b.disabled = true);
    status('처리 중…');
    try { await action(); } catch (e) { status(e.message, true); }
    finally { d.running = false; if (here()) { controls.forEach((was, b) => b.disabled = was); $('#ddMake').disabled = !tools.length; } }
  };
  const add = s => {
    const old = d.sources.find(x => s.url ? x.url === s.url : x.folder === s.folder && x.path === s.path);
    if (old) Object.assign(old, s, { checked: true }); else d.sources.push({ ...s, checked: true });
    draw();
    if (here()) { box.querySelectorAll('details').forEach(el => el.open = false); $('#ddSources').scrollIntoView({ block: 'nearest' }); }
  };
  const draw = () => {
    if (!here()) return;
    $('#ddSources').innerHTML = d.sources.length ? d.sources.map((s, i) => `<div class="ddSource"><label class="row"><input type="checkbox" data-dd-check="${i}" ${s.checked ? 'checked' : ''}><b class="grow">${esc(s.title || 'Notion 페이지')}</b><button type="button" class="icon small" data-dd-remove="${i}" aria-label="자료 제외">${ic('x', 14)}</button></label>${s.url ? `<a class="link sm" href="${esc(s.url)}" target="_blank" rel="noopener">Notion 원문 ↗</a>` : ''}${s.truncated ? '<p class="hint">발췌한 내용입니다. 필요한 부분만 남겨 주세요.</p>' : ''}<textarea class="txt" data-dd-text="${i}" rows="4" aria-label="${esc(s.title || '참고 자료')} 발췌">${esc(s.text)}</textarea></div>`).join('') : '<p class="hint">위에서 연구 기록이나 파일을 읽으면 여기에 나타납니다.</p>';
    $$('#ddSources [data-dd-check]').forEach(b => b.onchange = () => d.sources[+b.dataset.ddCheck].checked = b.checked);
    $$('#ddSources [data-dd-text]').forEach(b => b.oninput = () => d.sources[+b.dataset.ddText].text = b.value);
    $$('#ddSources [data-dd-remove]').forEach(b => b.onclick = () => { d.sources.splice(+b.dataset.ddRemove, 1); draw(); });
  };
  $('#ddProject').onchange = e => { d.project = e.target.value; d.page = info.notes?.[d.project] || ''; $('#ddPage').value = d.page; $('#ddNotes').replaceChildren(); };
  $('#ddPage').oninput = e => d.page = e.target.value;
  $('#ddTool').onchange = e => d.tool = e.target.value;
  $('#ddFind').onclick = e => busy(async () => {
    const result = await api('daily-draft', { op: 'notes', date: d.date, project: d.project, page: d.page });
    prefs = result.settings; info.notes = prefs.researchNotes;
    if (!here()) return;
    $('#ddNotes').innerHTML = result.pages.map((p, i) => `<div class="ddCandidate"><b>${esc(p.title)}</b><p class="hint">${esc(p.text)}</p><div class="row wrap"><button type="button" class="btn tiny" data-dd-summary="${i}" ${p.text ? '' : 'disabled'}>요약 선택</button><button type="button" class="btn tiny" data-dd-page="${i}">본문 읽기</button><a class="link sm" href="${esc(p.url)}" target="_blank" rel="noopener">원문 ↗</a></div></div>`).join('');
    $$('#ddNotes [data-dd-summary]').forEach(b => b.onclick = () => { add(result.pages[+b.dataset.ddSummary]); status('한 줄 요약을 선택했습니다.'); });
    $$('#ddNotes [data-dd-page]').forEach(b => b.onclick = () => busy(async () => { const p = result.pages[+b.dataset.ddPage]; const r = await api('daily-draft', { op: 'page', date: d.date, page: p.url, title: p.title }); add(r.material); status('본문을 확인하고 필요한 부분만 남겨 주세요.'); }));
    status(result.pages.length ? `${result.pages.length}개 연구 기록${result.more ? ' · 결과 일부를 표시합니다.' : ''}` : '선택한 날짜에 ‘하루 일지’로 표시된 연구 기록이 없습니다.');
  });
  $('#ddRead').onclick = e => busy(async () => { const r = await api('daily-draft', { op: 'page', date: d.date, page: d.page, title: 'Notion 연구 노트' }); add(r.material); status('이 날짜에 한 일에 해당하는 부분만 남겨 주세요.'); });
  if ($('#ddFolder')) {
    d.folder = $('#ddFolder').value;
    $('#ddFolder').onchange = e => d.folder = e.target.value;
    $('#ddPath').oninput = e => d.path = e.target.value;
    for (const [id, file] of [['ddGit', false], ['ddFile', true]]) $('#' + id).onclick = e => busy(async () => {
      if (file && !d.path.trim()) throw Error('파일 경로를 입력하세요.');
      const r = await api('daily-draft', { op: 'folder', date: d.date, id: d.folder, path: file ? d.path : '' });
      if (r.material.text.trim()) { add(r.material); status('전송할 부분을 확인해 주세요.'); } else status('선택한 날짜에 커밋이 없습니다.');
    });
  }
  const selectedSources = () => {
    const rows = d.sources.filter(s => s.checked && s.text.trim());
    if (!rows.length) throw Error('내용이 있는 자료를 선택하세요.');
    return rows;
  };
  $('#ddImport').onclick = e => busy(async () => {
    const sources = selectedSources(), text = sources.map(s => s.text + (s.url ? `\n\n[Notion 원문 ↗](${s.url})` : `\n\n자료 · ${s.title}`)).join('\n\n');
    preview({ date: d.date, projectID: d.project, source: '선택한 연구 기록', text });
  });
  $('#ddMake').disabled = !tools.length;
  $('#ddMake').onclick = e => busy(async () => {
    const sources = selectedSources(), how = askedAs('ask', d.tool);
    status('선택한 자료로 초안을 작성하는 중… 완료한 초안은 초안함에도 보관합니다.');
    const r = await api('daily-draft', { op: 'create', date: d.date, project: d.project, where: d.tool, mode: how.model, ask: how.effort, sources });
    items = r.items;
    if (here()) preview(r.draft); else toast('오늘 한 일 초안을 초안함에 보관했습니다.');
    header();
  });
  draw();
}
