'use strict';
// A drawing board over the whole window. drawBoard() resolves to a PNG File, or null when it is left.
// The background is the address of an image (blob: or data:, as the page may not fetch those).
// Strokes are kept as points in paper units, so undo and a resized window only draw them again.
const penColors = [
  ['#1f2d33', '검정'],
  ['#d64541', '빨강'],
  ['#e08a1e', '주황'],
  ['#178a5b', '초록'],
  ['#2f6fd6', '파랑'],
  ['#8a55c9', '보라'],
];
const penWidths = [
  [2, '가는 선'],
  [5, '보통 선'],
  [12, '굵은 선'],
];
async function drawBoard(background = null) {
  if ($('.drawModal')) return null;
  let image = null;
  if (background) {
    image = new Image();
    image.src = background;
    await image.decode();
  }
  closeModal();
  const back = document.activeElement,
    veil = document.createElement('div'),
    tool = (name, pressed, label, body, cls = '') =>
      `<button class="drawTool ${cls}" data-tool="${name}" title="${label}" aria-label="${label}"${pressed === null ? '' : ` aria-pressed="${pressed}"`}>${body}</button>`;
  veil.className = 'veil drawVeil';
  veil.innerHTML = `<section class="modal drawModal" role="dialog" aria-modal="true" aria-label="그림" tabindex="-1">
 <div class="drawBar">${btn('취소', '', '', 'tiny')}
  <div class="drawTools">${penColors.map(([c, t], i) => tool('color:' + c, !i, t, `<i style="background:${c}"></i>`, 'swatch')).join('')}<span class="drawGap"></span>
  ${penWidths.map(([w, t], i) => tool('width:' + w, i === 1, t, `<i style="width:${w + 2}px;height:${w + 2}px"></i>`, 'thick')).join('')}<span class="drawGap"></span>
  ${tool('erase', false, '지우개', ic('eraser', 18)) + tool('undo', null, '실행 취소', ic('undo-2', 18)) + tool('redo', null, '다시 실행', ic('redo-2', 18)) + tool('clear', null, '모두 지우기', ic('trash-2', 18))}</div>
  ${btn('넣기', '', 'check', 'primary tiny drawDone')}</div>
 <div class="drawArea"><div class="drawPaper"><canvas></canvas><canvas aria-label="그림판"></canvas></div></div></section>`;
  // The app's own click handler must not see these buttons.
  veil.querySelectorAll('[data-a]').forEach((b) => b.removeAttribute('data-a'));
  $('#overlay').append(veil);
  document.body.classList.add('modalOn');
  $$('#shell, #pdfReader').forEach((e) => (e.inert = true));
  const board = veil.firstChild,
    area = board.querySelector('.drawArea'),
    paper = board.querySelector('.drawPaper'),
    [under, ink] = board.querySelectorAll('canvas'),
    pen = { color: penColors[0][0], width: penWidths[1][0], erase: false };
  board.focus();
  // Paper units are CSS pixels of the first window size, or the pixels of the image that is drawn on.
  const fit = image ? Math.min(1, 4096 / Math.max(image.naturalWidth, image.naturalHeight)) : 1,
    W = image ? Math.round(image.naturalWidth * fit) : Math.max(320, area.clientWidth - 24),
    H = image ? Math.round(image.naturalHeight * fit) : Math.max(320, area.clientHeight - 24),
    exportScale = image ? 1 : Math.min(2, devicePixelRatio || 1);
  const done = [],
    undone = [];
  let shown = 1,
    active = null,
    stroke = null,
    penSeen = false;
  function line(g, s, a, b) {
    g.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
    g.strokeStyle = s.color;
    g.lineCap = g.lineJoin = 'round';
    // A screen-sized stroke also on a large image.
    g.lineWidth = s.width * (s.erase ? 4 : 1) * b[2];
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    g.stroke();
  }
  function replay(g) {
    g.clearRect(0, 0, W, H);
    for (const s of done) {
      if (s.clear) g.clearRect(0, 0, W, H);
      else s.points.forEach((p, i) => line(g, s, s.points[Math.max(0, i - 1)], p));
    }
    g.globalCompositeOperation = 'source-over';
  }
  function blank(g) {
    g.fillStyle = '#fff';
    g.fillRect(0, 0, W, H);
    if (image) g.drawImage(image, 0, 0, W, H);
  }
  function layout() {
    shown = Math.min((area.clientWidth - 24) / W, (area.clientHeight - 24) / H, image ? 2 : 4);
    paper.style.width = W * shown + 'px';
    paper.style.height = H * shown + 'px';
    for (const c of [under, ink]) {
      const k = shown * (devicePixelRatio || 1);
      c.width = Math.max(1, Math.round(W * k));
      c.height = Math.max(1, Math.round(H * k));
      c.getContext('2d').setTransform(c.width / W, 0, 0, c.height / H, 0, 0);
    }
    blank(under.getContext('2d'));
    replay(ink.getContext('2d'));
  }
  const history = () => {
    board.querySelector('[data-tool=undo]').disabled = !done.length;
    board.querySelector('[data-tool=redo]').disabled = !undone.length;
  };
  function put(step) {
    done.push(step);
    undone.length = 0;
    history();
  }
  function travel(from, to) {
    if (!from.length || stroke) return;
    to.push(from.pop());
    replay(ink.getContext('2d'));
    history();
  }
  const point = (e) => {
    const box = ink.getBoundingClientRect(),
      // A mouse and a finger report a fixed pressure.
      press = e.pointerType === 'pen' ? 0.35 + 1.3 * e.pressure : 1;
    return [(e.clientX - box.left) / shown, (e.clientY - box.top) / shown, press];
  };
  function add(e) {
    const p = point(e),
      g = ink.getContext('2d');
    line(g, stroke, stroke.points.at(-1) || p, p);
    stroke.points.push(p);
  }
  ink.addEventListener('pointerdown', (e) => {
    penSeen ||= e.pointerType === 'pen';
    // One stroke at a time, and once a pen is in use a resting palm draws nothing.
    if (active !== null || (penSeen && e.pointerType === 'touch') || (e.button !== 0 && e.button !== 5)) return;
    e.preventDefault();
    active = e.pointerId;
    ink.setPointerCapture(active);
    // Button 5 is the eraser end of a pen.
    stroke = { ...pen, erase: pen.erase || e.button === 5, width: pen.width / (image ? Math.min(1, shown) : 1), points: [] };
    add(e);
  });
  ink.addEventListener('pointermove', (e) => {
    if (e.pointerId !== active) return;
    const all = e.getCoalescedEvents?.() || [];
    (all.length ? all : [e]).forEach(add);
  });
  const end = (e) => {
    if (e.pointerId !== active) return;
    put(stroke);
    active = stroke = null;
    ink.getContext('2d').globalCompositeOperation = 'source-over';
  };
  ink.addEventListener('pointerup', end);
  ink.addEventListener('pointercancel', end);
  ink.addEventListener('lostpointercapture', end);
  area.addEventListener('contextmenu', (e) => e.preventDefault());

  return new Promise((resolve) => {
    const sizes = new ResizeObserver(() => stroke || layout());
    function leave(result) {
      sizes.disconnect();
      removeEventListener('keydown', keys, true);
      veil.remove();
      document.body.classList.remove('modalOn');
      $$('#shell, #pdfReader').forEach((e) => (e.inert = false));
      if (back?.isConnected) back.focus({ preventScroll: true });
      resolve(result);
    }
    function ask() {
      if (!done.length) return leave(null);
      if (board.querySelector('.drawAsk')) return;
      board.insertAdjacentHTML(
        'beforeend',
        `<div class="veil drawAsk"><section class="modal compact" role="alertdialog" aria-label="그림을 버릴까요?"><div class="row modalHead"><h2>그림을 버릴까요?</h2></div><div class="modalBody"><p class="detail">넣지 않은 그림은 사라집니다.</p></div><div class="modalFoot"><button class="btn" data-ask="stay">계속 그리기</button><button class="btn warn" data-ask="drop">버리기</button></div></section></div>`,
      );
      board.querySelector('[data-ask=stay]').focus();
    }
    function save() {
      if (stroke) return;
      const out = document.createElement('canvas'),
        over = document.createElement('canvas');
      out.width = over.width = Math.round(W * exportScale);
      out.height = over.height = Math.round(H * exportScale);
      const g = out.getContext('2d'),
        o = over.getContext('2d');
      o.scale(exportScale, exportScale);
      replay(o);
      g.scale(exportScale, exportScale);
      blank(g);
      g.drawImage(over, 0, 0, W, H);
      const now = new Date(),
        stamp = `${iso(now)}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      out.toBlob((blob) => leave(new File([blob], `그림-${stamp}.png`, { type: 'image/png' })), 'image/png');
    }
    function keys(e) {
      // Nothing of the page behind reacts while the board is open.
      e.stopPropagation();
      const mod = e.metaKey || e.ctrlKey,
        k = e.key.toLowerCase();
      if (mod && (k === 'z' || k === 'y')) {
        e.preventDefault();
        if (k === 'y' || e.shiftKey) travel(undone, done);
        else travel(done, undone);
      } else if (mod && (k === 's' || k === 'p' || k === 'k' || k === 'f')) e.preventDefault();
      else if (e.key === 'Escape') {
        e.preventDefault();
        const asking = board.querySelector('.drawAsk');
        if (asking) asking.remove();
        else ask();
      }
    }
    addEventListener('keydown', keys, true);
    board.addEventListener('click', (e) => {
      // A click beside the question would close the board as any other dialog, and the drawing with it.
      e.stopPropagation();
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.ask) return b.dataset.ask === 'drop' ? leave(null) : b.closest('.drawAsk').remove();
      if (b.classList.contains('drawDone')) return done.length || image ? save() : leave(null);
      const [name, value] = (b.dataset.tool || '').split(':');
      if (!name) return ask();
      if (name === 'undo') return travel(done, undone);
      if (name === 'redo') return travel(undone, done);
      if (name === 'clear') {
        if (done.length && !done.at(-1).clear) put({ clear: true });
        return replay(ink.getContext('2d'));
      }
      if (name === 'color') {
        pen.color = value;
        pen.erase = false;
      } else if (name === 'width') pen.width = +value;
      else pen.erase = !pen.erase;
      for (const x of board.querySelectorAll('[aria-pressed]')) {
        const [n, v] = x.dataset.tool.split(':');
        x.setAttribute('aria-pressed', n === 'erase' ? pen.erase : n === 'color' ? !pen.erase && v === pen.color : +v === pen.width);
      }
    });
    history();
    sizes.observe(area);
  });
}
// The journal's own attachments get the button after each drawing of the day, as the demo adds its tag.
const bookWithoutDrawing = drawBook;
drawBook = (...args) => {
  bookWithoutDrawing(...args);
  $('#book .zoneRow > .flex')?.insertAdjacentHTML('beforeend', `<button data-draw="journal" class="link">${ic('pencil', 14)}그림 그리기</button>`);
};
// A click of its own, so that no waiting screen covers the board.
document.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-draw="journal"]') || locked) return;
  const file = await drawBoard();
  if (!file) return;
  uploadKind = '';
  uploads([file]);
});
