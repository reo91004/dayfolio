'use strict';
// A picked link keeps the identity of a project or a paper even if its displayed name changes.
function refTargets() {
  const targets = tree().map((p) => ({ key: 'project:' + p.id, name: p.name, kind: '프로젝트', detail: project(p.parent)?.name || '' }));
  const seen = new Set();
  for (const [day, v] of journalDays()) {
    for (const file of v.files || []) {
      const key = 'paper:' + materialID(file).slice(0, 12);
      if (!isPaper(file.name) || seen.has(key)) continue;
      seen.add(key);
      targets.push({ key, name: file.name, kind: isPdf(file.name) ? '논문' : '문서', detail: day });
    }
  }
  return targets;
}
function resolveRef(targets, key) {
  const byId = targets.find((t) => t.key === key);
  if (byId) return byId;
  const same = targets.filter((t) => t.name.toLowerCase() === key.toLowerCase());
  if (same.length === 1) return same[0];
}
function openRef(key) {
  if (key.startsWith('notion:')) {
    raise(window);
    return openBacklinks(key);
  }
  const target = resolveRef(refTargets(), key);
  if (!target) return toast('연결할 대상을 찾을 수 없거나 이름이 겹칩니다. [[ 를 입력해 목록에서 다시 고르세요.', true);
  const [kind, id] = target.key.split(':');
  raise(window);
  run(() => {
    closeInlineOutline();
    if (kind === 'paper') {
      const paper = paperBySha(id);
      if (paper) return openPdf(paper);
    } else if (project(id)) {
      closePdf();
      filter = id;
      return openProject();
    }
    toast('연결된 항목이 없습니다.', true);
  });
}
// Both the journal and the separate outline window keep the focus in CodeMirror during completion.
function setupRefLinks(doc) {
  const win = doc.defaultView;
  let list, choose, items, index, editor;
  function hide() {
    if (!list) return;
    list.remove();
    editor.view.contentDOM.removeAttribute('aria-activedescendant');
    editor.view.contentDOM.removeAttribute('aria-controls');
    list = editor = choose = items = null;
  }
  function highlight(i) {
    if (!items.length) return;
    list.children[index]?.setAttribute('aria-selected', 'false');
    index = (i + items.length) % items.length;
    const option = list.children[index];
    option.setAttribute('aria-selected', 'true');
    editor.view.contentDOM.setAttribute('aria-activedescendant', option.id);
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
  }
  doc.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.matches(textBoxes + ',md-text[outline]')) return;
    hide();
    const { view } = el, { state } = view, { head, empty } = state.selection.main;
    if (!empty || !view.hasFocus || locked) return;
    const prefix = state.sliceDoc(Math.max(0, head - 160), head),
      match = /(?:^|[^\\])\[\[([^\n[\]|]*)$/.exec(prefix);
    if (!match) return;
    const from = head - match[1].length - 2;
    if (el.view.domAtPos(head).node.parentElement?.closest('.mdCode, .mdC')) return;
    const query = match[1].trim().toLowerCase();
    items = refTargets().filter((t) => t.name.toLowerCase().includes(query));
    editor = el;
    index = 0;
    list = doc.createElement('div');
    list.className = 'modal menu wikiOptions';
    list.id = 'wikiOptions';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', '프로젝트와 논문 연결');
    list.innerHTML = items.map((t, i) => `<button id="ref${i}" role="option" type="button" tabindex="-1" class="menuitem" data-ref="${i}" title="${esc(t.name)}">${ic(t.kind === '프로젝트' ? 'folder' : 'file-text', 15)}<span class="truncate grow">${esc(t.name)}</span><small class="muted truncate">${t.kind} ${esc(t.detail)}</small></button>`).join('') || '<p class="hint">일치하는 프로젝트나 논문이 없습니다.</p>';
    (el.closest('[aria-modal]') || doc.body).append(list);
    view.contentDOM.setAttribute('aria-controls', list.id);
    highlight(0);
    choose = (i) => {
      const target = items[i];
      hide();
      if (!target || !el.isConnected || view.state.doc !== state.doc || !view.state.selection.main.empty || view.state.selection.main.head !== head) return;
      const name = target.name.replace(/[\n[\]|]/g, ' ').trim(),
        insert = `[[${target.key}|${name}]]`;
      view.dispatch({ changes: { from, to: head, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.link', scrollIntoView: true });
      el.focus();
    };
    place();
  });
  function place() {
    if (!list) return;
    const menu = list, el = editor, { view } = el;
    win.requestAnimationFrame(() => {
      if (list !== menu || !el.isConnected) return;
      const r = view.coordsAtPos(view.state.selection.main.head);
      if (!r) return hide();
      const origin = menu.offsetParent?.closest('[aria-modal]')?.getBoundingClientRect();
      menu.style.left = Math.max(6, Math.min(r.left, win.innerWidth - menu.offsetWidth - 6)) - (origin?.left || 0) + 'px';
      menu.style.top = (r.bottom + menu.offsetHeight + 6 <= win.innerHeight ? r.bottom + 4 : Math.max(4, r.top - menu.offsetHeight - 4)) - (origin?.top || 0) + 'px';
      menu.style.visibility = 'visible';
    });
  }
  doc.addEventListener('mousedown', (e) => {
    if (!list) return;
    if (!list.contains(e.target)) return hide();
    e.preventDefault();
    const button = e.target.closest('[data-ref]');
    if (button) choose(+button.dataset.ref);
  }, true);
  doc.addEventListener('keydown', (e) => {
    if (!list || e.isComposing || e.keyCode === 229) return;
    if (!editor.contains(e.target)) return hide();
    if (e.key === 'Escape') hide();
    else if (items.length && (e.key === 'Enter' || e.key === 'Tab')) choose(index);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') highlight(index + (e.key === 'ArrowDown' ? 1 : -1));
    else {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Tab', 'Enter'].includes(e.key) || e.metaKey || e.ctrlKey) hide();
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  doc.addEventListener('focusout', (e) => { if (editor?.contains(e.target)) hide(); });
  win.addEventListener('resize', place);
  doc.addEventListener('click', (e) => {
    const button = e.target.closest?.('.wikiLink');
    if (!button || locked) return;
    e.preventDefault();
    e.stopPropagation();
    openRef(button.dataset.wiki);
  }, true);
}
setupRefLinks(document);

// Derive incoming links from the current drafts. Only personal journal text and outlines are sources.
function refsTo(key) {
  const targets = refTargets(), rows = [];
  for (const [day, v] of journalDays()) {
    const sources = [...dayTexts(v), ...outlinesIn(v).map((p) => ({ outline: p.id, title: outlineTitle(p), text: p.text }))];
    for (const source of sources) {
      const ref = wikiRefs(source.text).find((r) => r.key === key || (!/^(project|paper|notion):/.test(r.key) && resolveRef(targets, r.key)?.key === key));
      if (!ref) continue;
      const start = source.text.lastIndexOf('\n', ref.from) + 1;
      rows.push({ ...source, day, at: ref.from, excerpt: plainText(source.text.slice(start).split('\n')[0]) });
    }
  }
  return rows.sort((a, b) => b.day.localeCompare(a.day));
}
function showBacklinks(after, key) {
  const rows = refsTo(key);
  const previous = after.parentElement.querySelector('.backLinks');
  if (previous && previous.dataset.count === String(rows.length)) return;
  previous?.remove();
  if (!rows.length) return;
  const button = document.createElement('button');
  button.className = 'quiet backLinks';
  button.dataset.count = rows.length;
  button.innerHTML = `${ic('corner-left-up', 14)}<span>연결된 글</span> ${rows.length}`;
  button.title = `연결된 글 ${rows.length}개`;
  button.setAttribute('aria-label', button.title);
  after.after(button);
  button.onclick = () => openBacklinks(key);
}
function openBacklinks(key) {
  run(() => {
    const now = refsTo(key);
    modal(key.startsWith('notion:') ? '같은 Notion 페이지를 인용한 글' : '연결된 글', now.map((r, i) => `<button class="menuitem refRow" data-source="${i}"><span class="xs muted">${r.day} · ${r.outline ? '목차표 · ' : ''}${esc(r.title)}</span><span class="truncate">${esc(r.excerpt)}</span></button>`).join('') || '<p>연결된 글이 없습니다.</p>', '', 'compact');
    $('#overlay .modalBody').onclick = (e) => {
      const r = now[e.target.closest('[data-source]')?.dataset.source];
      if (!r || locked) return;
      closeModal(true);
      closePdf();
      if (r.outline) showOutline(r.outline, r.day, r.at);
      else {
        goDate(r.day);
        boxOf(r.key)?.enter(r.at);
      }
    };
  });
}
