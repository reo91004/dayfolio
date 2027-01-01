'use strict';

const goalInputs = new Map();
let monthlyGoals = false;
const meetingDay = () => prefs.meetingDay ?? 4;

function meetingLine() {
  const day = meetingDay(),
    today = dayNow(),
    next = day < 0 ? '' : offset(today, (day - dt(today).getDay() + 7) % 7),
    options = [...weekdays].map((x, i) => [i, '매주 ' + x + '요일']).concat([[-1, '표시 안 함']]);
  return `<div class="meetingLine"><span class="meetingDot" aria-hidden="true"></span><label for="meetingDay">랩미팅</label>
    <span class="quiet pop"><span>${day < 0 ? '표시 안 함' : '매주 ' + weekdays[day] + '요일'}</span>${ic('chevron-down', 12)}
    <select id="meetingDay" aria-label="랩미팅 요일">${kindOptions(day, options)}</select></span>
    ${next ? `<span class="muted">${next === today ? '오늘 미팅' : '다음 ' + short(next)}</span>` : ''}</div>`;
}

function goalsPanel() {
  const week = monday(selected),
    month = selected.slice(0, 7),
    period = monthlyGoals ? month : week,
    date = (s) => +s.slice(5, 7) + '.' + +s.slice(8),
    range = monthlyGoals ? monthLabel(month) : date(week) + ' – ' + date(offset(week, 6)),
    title = monthlyGoals ? '월간 목표' : '주간 목표',
    all = state.goals || [],
    goals = all.filter((g) => g.period === period),
    folded = !!prefs.goalsFolded,
    adding = goalInputs.has(period);
  const tab = (key, label) => {
    const list = all.filter((g) => g.period === key),
      count = list.filter((g) => g.done).length;
    return `<button data-goal-tab="${key}" aria-pressed="${period === key}">${label}${list.length ? `<span aria-label="${list.length}개 중 ${count}개 완료">${count}/${list.length}</span>` : ''}</button>`;
  };
  const row = (g) => `<div class="goalRow ${g.done ? 'done' : ''}" data-goal="${g.id}">
    <input type="checkbox" aria-label="${esc(g.text)} 완료" ${g.done ? 'checked' : ''}>
    <button class="goalText" data-goal-edit="${g.id}" title="${esc(g.text)} · 수정">${esc(g.text)}</button>
    <button class="icon small" data-goal-delete="${g.id}" aria-label="${esc(g.text)} 삭제">${ic('x', 14)}</button></div>`;
  return `<section class="periodGoals" aria-label="주간·월간 목표">
    <div class="goalHead">
      ${tab(week, '주간 목표')}${tab(month, '월간 목표')}
      <span class="goalRange" title="${monthlyGoals ? monthLabel(month) : long(week) + ' 월요일 – ' + long(offset(week, 6)) + ' 일요일'}">${range}</span>
      <button class="icon small" data-goal-add title="${title} 추가" aria-label="${title} 추가">${ic('plus', 17)}</button>
      <button class="icon small" data-goal-fold aria-expanded="${!folded}" aria-controls="goalBody" aria-label="목표 ${folded ? '펼치기' : '접기'}">${ic(folded ? 'chevron-down' : 'chevron-up', 15)}</button>
    </div>
    <div id="goalBody" ${folded ? 'hidden' : ''}>
      <div class="goalList">${goals.map(row).join('')}</div>
      ${!goals.length && !adding ? `<button class="goalEmpty" data-goal-add>${ic('plus', 15)}${title} 추가</button>` : ''}
      <form class="goalAdd" data-period="${period}" ${adding ? '' : 'hidden'}>
        <input aria-label="${title} 내용" placeholder="${title} 입력" value="${esc(goalInputs.get(period) || '')}" maxlength="2000">
        <button class="link" type="submit">추가</button><button type="button" class="quiet" data-goal-cancel>취소</button>
      </form>
    </div></section>`;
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
    try {
      await savePrefs({ meetingDay: +select.value });
      refreshCalendar();
    } catch (error) {
      select.disabled = false;
      select.value = meetingDay();
      toast(error.message, true);
    }
  };
  const form = box.querySelector('form'),
    input = form.querySelector('input'),
    period = form.dataset.period,
    fold = (folded) => {
      if (folded === !!prefs.goalsFolded) return;
      prefs.goalsFolded = folded;
      savePrefs({ goalsFolded: folded }).catch((e) => toast(e.message, true));
    };
  for (const tab of box.querySelectorAll('[data-goal-tab]')) tab.onclick = () => {
    monthlyGoals = tab.dataset.goalTab.length === 7;
    fold(false);
    refreshCalendar();
    $('.goalHead [aria-pressed=true]').focus({ preventScroll: true });
  };
  box.querySelector('[data-goal-fold]').onclick = () => {
    fold(!prefs.goalsFolded);
    refreshCalendar();
    $('[data-goal-fold]').focus({ preventScroll: true });
  };
  for (const button of box.querySelectorAll('[data-goal-add]')) button.onclick = () => {
    fold(false);
    if (!goalInputs.has(period)) goalInputs.set(period, '');
    refreshCalendar();
    $('.goalAdd input').focus();
  };
  input.oninput = () => goalInputs.set(period, input.value);
  const cancel = () => {
    goalInputs.delete(period);
    refreshCalendar();
    $('.goalHead [data-goal-add]').focus({ preventScroll: true });
  };
  form.querySelector('[data-goal-cancel]').onclick = cancel;
  input.onkeydown = (e) => {
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || input.disabled) return;
    input.disabled = true;
    try {
      await putGoal({ id: uid(), period, text, done: false }, null);
      if ($('.goalAdd')?.dataset.period === period) {
        const list = $('.goalList');
        list.scrollTop = list.scrollHeight;
        $('.goalHead [data-goal-add]').focus({ preventScroll: true });
      }
    } catch (error) {
      input.disabled = false;
      input.focus();
      toast(error.message, true);
    }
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
