'use strict';
const goalInputs = new Map();
const meetingDay = () => prefs.meetingDay ?? 4;
function meetingLine() {
  const day = meetingDay(), today = dayNow(), next = day < 0 ? '' : offset(today, (day - dt(today).getDay() + 7) % 7);
  return `<div class="meetingLine"><span class="meetingDot" aria-hidden="true"></span><label for="meetingDay">랩미팅</label><span class="quiet pop"><span>${day < 0 ? '표시 안 함' : '매주 ' + weekdays[day] + '요일'}</span>${ic('chevron-down', 12)}<select id="meetingDay" aria-label="랩미팅 요일">${[...weekdays].map((x, i) => `<option value="${i}" ${i === day ? 'selected' : ''}>매주 ${x}요일</option>`).join('')}<option value="-1" ${day < 0 ? 'selected' : ''}>표시 안 함</option></select></span>${next ? `<span class="muted">${next === today ? '오늘 미팅' : '다음 ' + short(next)}</span>` : ''}</div>`;
}
function goalsPanel() {
  const week = monday(selected), month = selected.slice(0, 7), all = state.goals || [], goals = all.filter((g) => g.period === week || g.period === month), done = goals.filter((g) => g.done).length;
  return `<details class="card periodGoals" ${prefs.goalsFolded ? '' : 'open'}><summary>${ic('list-todo', 16)}<b>주간·월간 목표</b><span class="muted">${goals.length ? done + '/' + goals.length + ' 완료' : '목표 적기'}</span>${ic('chevron-down', 14)}</summary><div class="goalPeriods">${[[week, '주간 목표', short(week) + '–' + short(offset(week, 6)) + ' · 월–일'], [month, '월간 목표', monthLabel(month)]].map(([period, title, range]) => `<section class="goalPeriod"><div class="row"><b>${title}</b><small class="muted">${range}</small></div><div class="goalList">${all.filter((g) => g.period === period).map((g) => `<div class="goalRow ${g.done ? 'done' : ''}" data-goal="${g.id}"><input type="checkbox" aria-label="${esc(g.text)} 완료" ${g.done ? 'checked' : ''}><button class="goalText" data-goal-edit="${g.id}" title="목표 수정">${esc(g.text)}</button><button class="icon small" data-goal-delete="${g.id}" aria-label="${esc(g.text)} 삭제">${ic('x', 13)}</button></div>`).join('')}</div><form class="goalAdd" data-period="${period}"><input class="txt" aria-label="${title} 추가" placeholder="목표 추가" value="${esc(goalInputs.get(period) || '')}" maxlength="2000"><button class="icon small" aria-label="${title} 추가">${ic('plus', 16)}</button></form></section>`).join('')}</div></details>`;
}
async function putGoal(goal, known, op = 'save') {
  return queue(async () => {
    const out = await api('goals', { op, goalItem: goal, knownGoal: known });
    state = out.state;
    if (!known) goalInputs.delete(goal.period);
    refreshCalendar();
  });
}
function bindGoals() {
  const box = $('#board .periodGoals');
  if (!box) return;
  $('#meetingDay').onchange = async (e) => {
    const select = e.target;
    select.disabled = true;
    try { await savePrefs({ meetingDay: +select.value }); refreshCalendar(); }
    catch (error) { select.disabled = false; select.value = meetingDay(); toast(error.message, true); }
  };
  box.ontoggle = () => {
    const folded = !box.open;
    if (folded === !!prefs.goalsFolded) return;
    prefs.goalsFolded = folded;
    savePrefs({ goalsFolded: folded }).catch((e) => toast(e.message, true));
    fitBoard();
  };
  box.oninput = (e) => {
    const form = e.target.closest('.goalAdd');
    if (form) goalInputs.set(form.dataset.period, e.target.value);
  };
  for (const form of box.querySelectorAll('form')) form.onsubmit = async (e) => {
    e.preventDefault();
    const input = form.querySelector('input'), text = input.value.trim(), period = form.dataset.period;
    if (!text || input.disabled) return;
    input.disabled = true;
    try {
      await putGoal({ id: uid(), period, text, done: false }, null);
      $(`.goalAdd[data-period="${period}"] input`)?.focus();
    } catch (error) { input.disabled = false; input.focus(); toast(error.message, true); }
  };
  box.onchange = async (e) => {
    if (!e.target.matches('.goalRow input')) return;
    const check = e.target, goal = state.goals.find((g) => g.id === check.closest('[data-goal]').dataset.goal);
    check.disabled = true;
    try { await putGoal({ ...goal, done: check.checked }, goal); }
    catch (error) { check.checked = goal.done; check.disabled = false; toast(error.message, true); }
  };
  box.onclick = async (e) => {
    const edit = e.target.closest('[data-goal-edit]'), del = e.target.closest('[data-goal-delete]'), id = edit?.dataset.goalEdit || del?.dataset.goalDelete;
    if (!id) return;
    const goal = state.goals.find((g) => g.id === id);
    modal(del ? '목표 삭제' : '목표 수정', del ? `<p class="detail">${esc(goal.text)}</p>` : `<label>목표<input id="goalEdit" class="txt" value="${esc(goal.text)}" maxlength="2000"></label>`, `${btn('취소', 'close')}<button class="btn ${del ? 'warn' : 'primary'}" id="goalSave">${del ? '삭제' : '저장'}</button>`, 'compact');
    $('#goalEdit')?.focus();
    $('#goalSave').onclick = async () => {
      const button = $('#goalSave'), text = del ? goal.text : $('#goalEdit').value.trim();
      if (!text || button.disabled) return;
      button.disabled = true;
      try { await putGoal({ ...goal, text }, goal, del ? 'delete' : 'save'); closeModal(); }
      catch (error) { button.disabled = false; toast(error.message, true); }
    };
    if (!del) $('#goalEdit').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#goalSave').click(); } };
  };
}
