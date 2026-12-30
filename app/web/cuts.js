'use strict';
// Passages of a paper that were hidden or put into own words, and the copy of the paper with all that was written on
// it. A cut is a note (notes.js) with an id of its own. Its passage is covered, and its comment stands in the place.
// shortcut: the cover is white as the paper is; take the colour of the page when slides are read.

// The lines of a passage, from the pieces of them that its page gives in the order of reading.
function linesOf(rects) {
  const lines = [];
  for (const { left, top, right, bottom } of rects) {
    const l = lines.at(-1);
    if (l && Math.min(l.bottom, bottom) - Math.max(l.top, top) > Math.min(l.bottom - l.top, bottom - top) / 2)
      Object.assign(l, { left: Math.min(l.left, left), top: Math.min(l.top, top), right: Math.max(l.right, right), bottom: Math.max(l.bottom, bottom) });
    else lines.push({ left, top, right, bottom });
  }
  return lines;
}
// What covers a passage, and the room in it for own words: that of its lines which no other words share. others are
// the pieces of the page before and after the passage.
function coversOf(rects, others) {
  const blocks = [],
    covers = [],
    rooms = [];
  for (const l of linesOf(rects)) {
    const last = blocks.at(-1)?.at(-1);
    // A passage goes on below, or at the top of the next column.
    if (last && l.top > last.top && l.top - last.bottom < (last.bottom - last.top) * 1.5 && l.left < last.right && l.right > last.left) blocks.at(-1).push(l);
    else blocks.push([l]);
  }
  const free = (a) => {
    const third = (a.bottom - a.top) / 3;
    return !others.some((o) => o.left < a.right - 1 && o.right > a.left + 1 && o.top < a.bottom - third && o.bottom > a.top + third);
  };
  for (const b of blocks) {
    const left = Math.min(...b.map((l) => l.left)),
      right = Math.max(...b.map((l) => l.right)),
      first = b[0],
      last = b.at(-1);
    if (b.length === 1) {
      covers.push(first);
      rooms.push(first);
      continue;
    }
    // Without a slit between the lines
    covers.push({ ...first, right, bottom: b[1].top }, { left, top: b[1].top, right, bottom: last.top }, { ...last, left });
    const from = free({ ...first, left, right: first.left }) ? 0 : 1,
      to = free({ ...last, left: last.right, right }) ? b.length : b.length - 1;
    rooms.push(from < to ? { left, right, top: b[from].top, bottom: b[to - 1].bottom } : first.right - first.left > last.right - last.left ? first : last);
  }
  const size = (r) => (r.right - r.left) * (r.bottom - r.top);
  return { covers: covers.filter((c) => c.bottom > c.top), room: rooms.reduce((a, b) => (size(b) > size(a) ? b : a)), line: Math.min(...blocks.flat().map((l) => l.bottom - l.top)) };
}
// The pieces of a page's text between two places in it
function piecesOf(from, to) {
  const range = document.createRange();
  range.setStart(...from);
  range.setEnd(...to);
  return [...range.getClientRects()].filter((r) => r.width >= 1);
}
function wrapWords(g, text, width) {
  const lines = [],
    wide = (s) => g.measureText(s.trimEnd()).width > width;
  for (const part of text.split('\n')) {
    let line = '';
    for (let word of part.match(/\S+\s*/g) || []) {
      if (line && wide(line + word)) lines.push(line), (line = '');
      while (word.length > 1 && wide(word)) {
        let n = word.length - 1;
        while (n > 1 && wide(word.slice(0, n))) n--;
        lines.push(word.slice(0, n));
        word = word.slice(n);
      }
      line += word;
    }
    if (line) lines.push(line);
  }
  return lines;
}
// Own words as a picture of that size, on the screen and in the copy alike, as a PDF has no Hangul of its own. The
// letters get smaller until all is there, and at the smallest size the rest is left out.
function drawWords(text, { width, height, line, scale }) {
  const c = document.createElement('canvas'),
    g = c.getContext('2d');
  c.width = Math.ceil(width * scale);
  c.height = Math.ceil(height * scale);
  g.scale(scale, scale);
  g.fillStyle = 'white';
  g.fillRect(0, 0, width, height);
  const most = Math.min(line * 0.86, height * 0.8);
  let size = most,
    lines;
  for (; ; size *= 0.95) {
    g.font = `500 ${size}px Pret, sans-serif`;
    lines = wrapWords(g, text, width);
    if ((lines.length - 1) * size * 1.5 + size * 1.25 <= height || size < most * 0.6) break;
  }
  const room = Math.max(1, Math.floor((height - size * 1.25) / (size * 1.5)) + 1);
  if (lines.length > room) {
    let s = lines[room - 1].trimEnd();
    while (s && g.measureText(s + '…').width > width) s = s.slice(0, -1);
    lines = [...lines.slice(0, room - 1), s + '…'];
  }
  g.fillStyle = '#0b5c50';
  lines.forEach((l, i) => g.fillText(l, 0, size * (1.02 + 1.5 * i)));
  return c;
}
const plainWords = (text) =>
  Object.assign(document.createElement('div'), { innerHTML: md(text).replace(/<\/(p|h\d|li|tr|pre)>/g, '$&\n') }).textContent.replace(/\n+/g, '\n').trim();
// Covers a passage on its page in the reader. rects and others are measured on the screen.
function drawCut(n, rects, others, page, base) {
  const { covers, room, line } = coversOf(rects, others),
    put = (el, r) => {
      el.dataset.note = n.id;
      el.classList.toggle('on', n.id === reader.note);
      el.style.cssText = `left:${((r.left - base.left) / base.width) * 100}%;top:${((r.top - base.top) / base.height) * 100}%;width:${((r.right - r.left) / base.width) * 100}%;height:${((r.bottom - r.top) / base.height) * 100}%`;
      page.append(el);
      return el;
    },
    words = plainWords(n.comment),
    drawn = covers.map((r) => put(Object.assign(document.createElement('i'), { className: words ? 'cut' : 'cut bare' }), r));
  if (words) {
    const c = drawWords(words, { width: room.right - room.left, height: room.bottom - room.top, line, scale: devicePixelRatio });
    c.className = 'cut';
    c.setAttribute('role', 'img');
    c.setAttribute('aria-label', '내 말 · ' + words);
    put(c, room);
  }
  return drawn[0];
}

// The copy: the file as it is, with the marks as those of PDF programs, and pictures over what is covered.
async function paperCopy(paper, notes) {
  const task = pdfLoad(await pdfLib(), await pdfSource(paper)),
    { TextLayer } = globalThis.pdfjsLib, // which pdf.js leaves there for its viewer
    host = document.createElement('div');
  host.className = 'copying';
  host.lang = 'und'; // as in the reader
  document.body.append(host);
  await document.fonts.load('500 16px Pret');
  try {
    const doc = await task.promise,
      put = (() => {
        let n = 0;
        return (v) => doc.annotationStorage.setValue('pdfjs_internal_editor_' + n++, { rotation: 0, user: '', ...v });
      })();
    let lost = 0,
      pictures = 0;
    for (const n of new Set(notes.map((x) => x.page))) {
      const page = n <= doc.numPages && (await doc.getPage(n)),
        viewport = page && page.getViewport({ scale: 2 }),
        layer = document.createElement('div');
      if (!page) {
        lost += notes.filter((x) => x.page === n).length;
        continue;
      }
      layer.className = 'textLayer';
      host.style.cssText = `width:${viewport.width}px;height:${viewport.height}px;--scale-factor:2;--total-scale-factor:2;--scale-round-x:1px;--scale-round-y:1px`;
      host.replaceChildren(layer);
      await new TextLayer({ textContentSource: await page.getTextContent(), container: layer, viewport }).render();
      const { text, places } = pageLetters(layer),
        base = host.getBoundingClientRect(),
        // to the points of the page
        points = (r) => {
          const at = (x, y) => viewport.convertToPdfPoint(((x - base.left) / base.width) * viewport.width, ((y - base.top) / base.height) * viewport.height),
            [a, b] = at(r.left, r.bottom),
            [c, d] = at(r.right, r.top);
          return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
        };
      // What is covered comes last, over the marks.
      for (const x of notes.filter((x) => x.page === n).sort((a, b) => a.cut - b.cut)) {
        const at = placeIn(text, x);
        if (at < 0) {
          lost++;
          continue;
        }
        const [start, from] = places[at],
          [end, , to] = places[at + pdfLetters(x.text).length - 1],
          rects = piecesOf([start, from], [end, to]).filter((r) => r.width <= base.width * 0.98),
          words = plainWords(x.comment),
          popup = (rect, contents) => ({ popup: { contents, rect: [rect[2], rect[1], rect[2] + 180, rect[3] + 60] } });
        if (!x.cut) {
          const lines = linesOf(rects).map(points),
            rect = [0, 1, 2, 3].map((i) => Math[i < 2 ? 'min' : 'max'](...lines.map((l) => l[i])));
          put({
            annotationType: 9,
            pageIndex: n - 1,
            // As light as on the screen. Preview passes over an opacity.
            color: noteColor(x.label).match(/\w\w/g).map((h) => Math.round(255 - (255 - parseInt(h, 16)) * 0.42)),
            opacity: 1,
            rect,
            quadPoints: lines.flatMap(([a, b, c, d]) => [a, d, c, d, a, b, c, b]),
            outlines: lines.map(([a, b, c, d]) => [a, b, c, b, c, d, a, d]),
            ...(words && popup(rect, `[${x.label}] ${words}`)),
          });
          continue;
        }
        const { covers, room, line } = coversOf(rects, [...piecesOf([layer, 0], [start, from]), ...piecesOf([end, to], [layer, layer.childNodes.length])]),
          // The place has the shape of its picture to the pixel, as Preview does not stretch it.
          stamp = async ({ left, top, right, bottom }, text, more) => {
            const width = Math.ceil(right - left),
              height = Math.ceil(bottom - top);
            put({
              annotationType: 13,
              pageIndex: n - 1,
              rect: points({ left, top, right: left + width, bottom: top + height }),
              rotation: page.rotate,
              bitmapId: 'p' + pictures++,
              bitmap: await createImageBitmap(drawWords(text, { width, height, line, scale: 2 })),
              isSvg: false,
              ...more,
            });
          };
        // Letters reach a little over their place.
        for (const r of covers) await stamp({ left: r.left - 3, top: r.top - 1, right: r.right + 3, bottom: r.bottom + 1 }, '');
        if (words) await stamp(room, words, popup(points(room), words));
      }
    }
    return { bytes: await doc.saveDocument(), lost };
  } finally {
    host.remove();
    task.destroy();
  }
}
function copyDialog() {
  const { paper } = reader,
    notes = paperMarks().notes.filter((n) => n.text),
    own = notes.filter((n) => n.cut && n.comment.trim()).length,
    cuts = notes.filter((n) => n.cut).length,
    count = [[notes.length - cuts, '표시와 메모'], [cuts - own, '가린 부분'], [own, '내 말']].filter(([n]) => n).map(([n, t]) => `${t} ${n}개`);
  if (!notes.length) return toast('이 논문에 표시하거나 가린 곳이 없습니다.', true);
  modal(
    '사본 PDF 만들기',
    `<p class="detail">${count.join(', ')}를 넣은 사본을 만듭니다. 원본은 바뀌지 않습니다.</p>${
      cuts ? '<p class="detail">가린 글은 흰 상자로 덮을 뿐 파일에 남아 있어서, 사본을 받은 사람이 꺼내 볼 수 있습니다. 비밀을 지우는 데에는 쓰지 마세요.</p>' : ''
    }`,
    btn('취소', 'close') + btn('만들기', '', 'download', 'primary'),
    'compact',
  );
  const b = $('#overlay .modalFoot .primary');
  b.removeAttribute('data-a');
  b.onclick = () => {
    b.disabled = true;
    b.textContent = '만드는 중…';
    copyJob(
      paperCopy(paper, notes)
        .then(async ({ bytes, lost }) => {
          await download(paper.name.replace(/\.pdf$/i, '') + ' (내 주석).pdf', bytes);
          if (lost) toast(`${lost}개는 문서에서 자리를 찾지 못해 넣지 않았습니다.`, true);
        })
        .finally(() => b.isConnected && closeModal()),
    );
  };
}
