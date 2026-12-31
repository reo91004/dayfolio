// The middle of a paper in two columns opens for the comments on the boxes of its left column, so that those of both columns
// stand to the right of their passage. pdf.js draws the page as always. Then the right column of its picture, words and
// links moves aside, and what goes over both columns, as a title or a wide figure, moves by half of that.

// Where the columns of a page end and begin, in points, and the lines of text in either. words are the places of its words,
// or of its lines, whichever the file has.
function columnsOf(words, wide) {
  const rows = [];
  for (const w of [...words].sort((a, b) => a.bottom - b.bottom)) {
    if (rows.at(-1)?.[0].bottom > w.bottom - 2) rows.at(-1).push(w);
    else rows.push([w]);
  }
  // The widest stripe near the middle that hardly any line crosses
  let best = [0, 0],
    from = 0;
  const crossed = (x) => rows.filter((row) => row.some((w) => w.left < x && w.right > x)).length,
    places = Array.from({ length: Math.round(wide * 0.3) }, (_, i) => Math.round(wide * 0.35) + i),
    counts = places.map(crossed),
    few = Math.min(...counts) + rows.length * 0.03;
  for (const [i, x] of places.entries()) {
    if (counts[i] > few) from = 0;
    else if (((from ||= x), x - from > best[1] - best[0])) best = [from, x];
  }
  const [end, begin] = best,
    lines = [0, 0],
    text = [];
  // A table in a paper of one column has such a stripe, too, but most lines around it go across.
  if (begin - end < 5 || crossed((end + begin) / 2) > rows.length / 2) return null;
  const outer = [Math.min(...words.map((w) => w.left)), Math.max(...words.map((w) => w.right))];
  for (const row of rows) {
    if (row.some((w) => w.left < begin && w.right > end && w.right - w.left > begin - end)) continue;
    [row.filter((w) => w.right <= begin), row.filter((w) => w.left >= end)].forEach((part, i) => {
      if (!part.length) return;
      // Text fills its line, and cells do not.
      const width = part.reduce((sum, w) => sum + w.right - w.left, 0);
      if (width < (i ? outer[1] - begin : end - outer[0]) * 0.6) return;
      lines[i]++;
      text.push({ top: Math.min(...part.map((w) => w.top)), bottom: Math.max(...part.map((w) => w.bottom)) });
    });
  }
  return text.length < 8 ? null : { end, begin, cut: (end + begin) / 2, text, both: Math.min(...lines) > 7 };
}
// From where to where a page has two columns. All between that goes over both. A figure can have nothing in the middle at
// some heights, so only text in a column tells that they begin again.
function zonesOf({ end, begin, text }, canvas, high) {
  const strip = document.createElement('canvas'),
    scale = canvas.height / high,
    wide = 16;
  strip.width = wide;
  strip.height = Math.ceil(high);
  const c = strip.getContext('2d', { willReadFrequently: true });
  c.drawImage(canvas, end * scale, 0, (begin - end) * scale, canvas.height, 0, 0, wide, high);
  const { data } = c.getImageData(0, 0, wide, strip.height),
    ink = (y, from, to) => {
      for (let x = from; x < to; x++) if (Math.min(...data.subarray((y * wide + x) * 4, (y * wide + x) * 4 + 3)) < 225) return true;
    },
    // A line that is a little too long for its column ends before the middle.
    over = Array.from({ length: strip.height }, (_, y) => ink(y, 7, 9) || (ink(y, 1, 7) && ink(y, 9, 15))),
    zones = [];
  let above = null; // where the last thing over both columns ends
  for (let y = 0; y <= strip.height; y++) {
    if (y < strip.height && !over[y]) continue;
    const last = y === strip.height,
      own = text.filter((t) => t.top + t.bottom > (above ?? 0) * 2 && t.top + t.bottom < y * 2);
    if (own.length || (last && above === null))
      zones.push([above === null ? 0 : Math.max(above, Math.min(...own.map((t) => t.top)) - 1), last ? high : Math.min(y, Math.max(...own.map((t) => t.bottom)) + 1)]);
    above = y + 1;
  }
  return zones.filter(([a, b]) => b - a > 12);
}
// Which part of a page moves: none for the left column, all the way for the right one and half for what is over both.
const moves = ({ cut, zones }, x, y) => (zones.some(([a, b]) => y > a && y < b) ? (x < cut ? 0 : 1) : 0.5);
const twoColumns = (R) => [...R.columns.values()].some((c) => c?.both);
const openPages = new WeakMap(); // the pixels that the middle of a picture is open by
function moveColumns(canvas, { cut, zones }, wide, high, now) {
  const was = openPages.get(canvas) || 0;
  if (was === now) return;
  const whole = canvas.width - was,
    left = Math.round((cut / wide) * whole),
    old = document.createElement('canvas'),
    down = (y) => Math.round((y / high) * canvas.height);
  old.width = canvas.width;
  old.height = canvas.height;
  old.getContext('2d').drawImage(canvas, 0, 0);
  canvas.width = whole + now;
  const c = canvas.getContext('2d'),
    put = (from, to, width, top, bottom) => bottom > top && c.drawImage(old, from, top, width, bottom - top, to, top, width, bottom - top);
  c.fillStyle = 'white';
  c.fillRect(0, 0, canvas.width, canvas.height);
  let y = 0;
  for (const [a, b] of [...zones, [high, high]]) {
    put(was / 2, now / 2, whole, y, down(a));
    put(0, 0, left, down(a), down(b));
    put(left + was, left + now, whole - left, down(a), down(b));
    y = down(b);
  }
  old.width = old.height = 0;
  openPages.set(canvas, now);
}
const openBy = (page) => (page.classList.contains('open') ? reader.room?.open || 0 : 0);
// The columns of a page whose middle is open: where that begins and the zones are in pixels here.
function middleOf(page) {
  const open = openBy(page);
  if (!open) return;
  const columns = reader.columns.get(+page.dataset.pageNumber),
    unit = (page.clientWidth - open) / reader.wide;
  return { ...columns, cut: columns.end * unit, zones: columns.zones.map((zone) => zone.map((y) => y * unit)) };
}
const innerGap = 12; // between the left column and a comment there
// Whether a comment stands there: one on the right of a passage that begins in the left column.
const inMiddle = (n, middle, { left, top, bottom }) => n.side === 'right' && !!middle && moves(middle, left, (top + bottom) / 2) === 0;
const pageAt = (R, n) => R.box.querySelector(`.page[data-page-number="${n}"]`);
// Opens the middle of a page as far as the comments need now, or closes it. rough leaves an open one as it is, as while the
// paper is made larger: pdf.js stretches the pictures and draws them anew afterwards.
function openMiddle(R, n, rough) {
  const page = pageAt(R, n),
    canvas = page?.querySelector('.canvasWrapper > canvas'),
    view = R.viewer.getPageView(n - 1),
    columns = R.columns.get(n);
  if (!canvas || !view?.viewport || (R.room?.open && columns === undefined)) return;
  if (canvas === view.canvas && [1, 2].includes(view.renderingState)) return; // pdf.js still draws on it, and tells when it is done
  const { width, height } = view.viewport,
    high = height / R.viewer.currentScale / pdfUnit,
    was = openPages.get(canvas) || 0;
  // At a size that pdf.js cannot draw whole it lays a sharper part over the picture.
  let open = (columns && !(view.outputScale?.sx < devicePixelRatio * 0.9) && R.room?.open) || 0;
  if (open && !columns.zones) columns.zones = zonesOf(columns, canvas, high);
  if (open && columns.zones.reduce((sum, [a, b]) => sum + b - a, 0) < high * 0.2) open = 0;
  page.dataset.laid = '';
  page.classList.toggle('open', !!open);
  if (!was && !open) return;
  if (!(rough && was && open)) moveColumns(canvas, columns, R.wide, high, 2 * Math.round(((open / width) * (canvas.width - was)) / 2));
  if (open) moveWords(R, page, columns, high);
}
// The words and links keep their places as shares of the page without its middle.
function moveWords(R, page, columns, high) {
  for (const el of page.querySelectorAll('.textLayer span, .annotationLayer > section')) {
    const { style } = el;
    if (!style.left || el.moved) continue;
    const at = (v, whole) => (v.endsWith('%') ? (parseFloat(v) / 100) * whole : +(/([\d.]+)px/.exec(v)?.[1] || 0)),
      link = el.matches('section'),
      was = el.was || 0,
      x = at(style.left, R.wide) + (link ? at(style.width, R.wide) / 2 : 1) - was / 2,
      y = at(style.top, high) + (link ? at(style.height, high) : parseFloat(style.getPropertyValue('--font-height')) || 8) / 2,
      part = moves(columns, x, y);
    el.moved = true;
    if (was) style.left = `${parseFloat(style.left) - ((part * was) / R.wide) * 100}%`;
    style.left = `calc(${!link && style.left.endsWith('%') ? `(100% - var(--open)) * ${parseFloat(style.left) / 100}` : style.left} + var(--open) * ${part})`;
  }
}
// pdf.js makes links of the addresses in the text, too, from where they are on the screen by then. was is how far the middle
// was open, in points.
function moveLinks(R, n, layer) {
  const page = pageAt(R, n),
    inject = layer?.injectLinkAnnotations;
  if (!inject || Object.hasOwn(layer, 'injectLinkAnnotations')) return;
  layer.injectLinkAnnotations = async (links) => {
    const was = openBy(page) / R.viewer.currentScale / pdfUnit;
    await inject.call(layer, links);
    for (const el of page.querySelectorAll('.annotationLayer [data-annotation-id^="inferred"]')) el.was ??= was;
    if (reader === R) openMiddle(R, n, true);
  };
}
