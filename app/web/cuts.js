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
// What covers a passage: each line as wide as the widest of its block where no other words are, and down to the next, so
// that no slit is left. The largest of the covers is the room for own words. others are the pieces of the page before and
// after the passage.
function coversOf(rects, others) {
  const blocks = [],
    covers = [];
  for (const l of linesOf(rects)) {
    const last = blocks.at(-1)?.at(-1);
    // A passage goes on below, or at the top of the next column.
    if (last && l.top > last.top && l.top - last.bottom < (last.bottom - last.top) * 1.5 && l.left < last.right && l.right > last.left) blocks.at(-1).push(l);
    else blocks.push([l]);
  }
  // Lines reach a little into each other. The number of a footnote is smaller than its line.
  const free = (l, left, right) =>
    !others.some(
      (o) =>
        o.left < right - 1 &&
        o.right > left + 1 &&
        Math.min(o.bottom, l.bottom) - Math.max(o.top, l.top) > Math.min(o.bottom - o.top, l.bottom - l.top) / 3,
    );
  // Between two lines there can be the top of a raised number.
  const gap = (l, next) => !others.some((o) => o.left < l.right - 1 && o.right > l.left + 1 && o.top < next.top - 1 && o.bottom > l.bottom + 1);
  for (const b of blocks) {
    const left = Math.min(...b.map((l) => l.left)),
      right = Math.max(...b.map((l) => l.right));
    let above;
    b.forEach((l, i) => {
      const c = {
        left: free(l, left, l.left) ? left : l.left,
        top: l.top,
        right: free(l, l.right, right) ? right : l.right,
        bottom: l.bottom,
      };
      const next = b[i + 1];
      if (next?.top > l.bottom && gap(c, next)) c.bottom = next.top;
      if (above?.left === c.left && above.right === c.right && above.bottom >= c.top) above.bottom = c.bottom;
      else covers.push((above = c));
    });
  }
  const size = (r) => (r.right - r.left) * (r.bottom - r.top),
    heights = blocks.flat().map((l) => l.bottom - l.top).sort((a, b) => a - b);
  return { covers, room: covers.reduce((a, b) => (size(b) > size(a) ? b : a)), line: heights[heights.length >> 1] };
}
// The pieces of a passage that begins at that place, and those of what stands before and after it
function passagePieces(layer, places, at, passage) {
  const hyphen = /[\u2010-\u2012-]/,
    [end, , after] = places[at + pdfLetters(passage).length - 1],
    // pdf.js puts it among the text that is selected, as wide as the page and with no height or that of the page.
    none = layer.querySelector('.endOfContent')?.getBoundingClientRect(),
    pieces = (from, to) => {
      const range = document.createRange();
      range.setStart(...from);
      range.setEnd(...to);
      return [...range.getClientRects()].filter((r) => r.width >= 1 && !(none && Math.abs(r.height - none.height) < 1));
    };
  let from = places[at].slice(0, 2);
  // The hyphen before a number or in a list is none of the letters that are looked for.
  if (hyphen.test(passage.trim()[0])) {
    const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    let [node, n] = from;
    walk.currentNode = node;
    while (node && !(n = node.data.slice(0, n).trimEnd().length)) n = (node = walk.previousNode())?.length;
    if (node && hyphen.test(node.data[n - 1])) from = [node, n - 1];
  }
  return {
    rects: pieces(from, [end, after]),
    others: () => [...pieces([layer, 0], from), ...pieces([end, after], [layer, layer.childNodes.length])],
    // the letters right before and after it
    ends: () => [places[at - 1], places[at + pdfLetters(passage).length]].map((p) => (p ? pieces([p[0], p[1]], [p[0], p[2]])[0] : undefined)),
  };
}
function wrapWords(g, text, width) {
  const lines = [],
    wide = (s) => g.measureText(s.trimEnd()).width > width;
  for (const part of text.split('\n')) {
    let line = '';
    for (let word of part.match(/\S+\s*/g) || []) {
      if (line && wide(line + word)) lines.push(line), (line = '');
      while (word.length > 1 && wide(word)) {
        let n = 1;
        while (!wide(word.slice(0, n + 1))) n++;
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
function drawWords(text, { width, height, line, scale, tone = '#0b5c50' }) {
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
  g.fillStyle = tone;
  lines.forEach((l, i) => g.fillText(l, 0, size * (1.02 + 1.5 * i)));
  return c;
}
const plainWords = (text) =>
  Object.assign(document.createElement('div'), { innerHTML: md(text).replace(/<\/(p|h\d|li|tr|pre)>/g, '$&\n') }).textContent.replace(/\n+/g, '\n').trim();
// Covers a passage on its page in the reader. found is what passageOn says of it.
function drawCut(n, found, page, shape) {
  const { covers, room, line } = found.covered(),
    put = (el, r) => {
      el.dataset.note = n.id;
      el.classList.toggle('on', n.id === reader.note);
      page.append(placeOn(el, r, shape));
      return el;
    },
    words = plainWords(n.comment),
    drawn = covers.map((r) => put(Object.assign(document.createElement('i'), { className: words ? 'cut' : 'cut bare' }), r));
  if (words) {
    // The picture stays while the words and the size do.
    const key = devicePixelRatio + words;
    if (found.drawn?.key !== key) found.drawn = { key, c: drawWords(words, { width: room.right - room.left, height: room.bottom - room.top, line, scale: devicePixelRatio }) };
    const { c } = found.drawn;
    c.className = 'cut';
    c.setAttribute('role', 'img');
    c.setAttribute('aria-label', '내 말 · ' + words);
    put(c, room);
  }
  return drawn[0];
}

// Makes pages of a saved copy wider, by the room that they need on the left and on the right. pdf.js wrote each of them
// anew after the first length bytes, as they got marks. What comes later in the file must stay in its place, so the spaces
// that say nothing make the room for longer numbers. A page that shows only a part of itself stays as it is, as the rest
// would come into sight.
function widenPages(bytes, length, pages) {
  const text = new TextDecoder('latin1').decode(bytes.subarray(length)),
    boxes = /\/(MediaBox|CropBox)\s*\[([^\]]*)\]/g;
  for (const { ref, left, right } of pages.values()) {
    const m = new RegExp(`((?:^|\\s)${ref.num} ${ref.gen} obj\\s*)(<<[^]*?>>)\\s*endobj`).exec(text),
      at = m && length + m.index + m[1].length,
      dict = m ? String.fromCharCode(...bytes.subarray(at, at + m[2].length)) : '',
      sizes = new Set([...dict.matchAll(boxes)].map(([, , box]) => box.trim().split(/\s+/).map(Number).join())),
      wider = dict
        .replace(boxes, (_, name, box) => {
          const [a, b, c, d] = box.trim().split(/\s+/);
          return `/${name}[${Math.floor(Math.min(a, c) - left)} ${b} ${Math.ceil(Math.max(a, c) + right)} ${d}]`;
        })
        .replace(/\((?:\\.|[^\\()])*\)|\s+(?=[/[<>(])/g, (s) => s.trim());
    if (sizes.size === 1 && wider.length <= dict.length) [...wider.padEnd(dict.length)].forEach((c, i) => (bytes[at + i] = c.charCodeAt(0)));
  }
}
// The pages that are not as wide in a saved copy as they should be: some take their size from elsewhere in the file.
async function notWider(bytes, pages) {
  const task = pdfLoad(await pdfLib(), { data: bytes.slice() });
  try {
    const doc = await task.promise,
      not = [];
    for (const [n, { wide }] of pages) {
      const [a, , b] = (await doc.getPage(n)).view;
      if (b - a < wide) not.push(n);
    }
    return not;
  } finally {
    task.destroy();
  }
}
// The copy: the file as it is, with the marks as those of PDF programs, and pictures over what is covered. stiff are the
// pages that cannot be made wider.
async function paperCopy(paper, notes, typed, stiff = []) {
  const task = pdfLoad(await pdfLib(), await pdfSource(paper)),
    { TextLayer } = globalThis.pdfjsLib, // which pdf.js leaves there for its viewer
    host = document.createElement('div');
  host.className = 'copying';
  host.lang = 'und'; // as in the reader
  document.body.append(host);
  try {
    await document.fonts.load('500 16px Pret');
    const doc = await task.promise,
      put = (() => {
        let n = 0;
        return (v) => doc.annotationStorage.setValue('pdfjs_internal_editor_' + n++, { rotation: 0, user: '', ...v });
      })();
    for (const [id, value] of typed || []) doc.annotationStorage.setValue(id, value);
    const wider = new Map();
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
      const picture = async ({ left, top, right, bottom }, text, line, more) => {
          const width = Math.ceil(right - left),
            height = Math.ceil(bottom - top);
          put({
            annotationType: 13,
            pageIndex: n - 1,
            rect: points({ left, top, right: left + width, bottom: top + height }),
            rotation: page.rotate,
            bitmapId: 'p' + pictures++,
            bitmap: await createImageBitmap(drawWords(text, { width, height, line, scale: text ? 2 : 1, tone: more?.tone })),
            isSvg: false,
            ...more,
          });
        },
        beside = { box: [], line: [] };
      // What is covered comes last, over the marks.
      for (const x of notes.filter((x) => x.page === n).sort((a, b) => a.cut - b.cut)) {
        const at = placeIn(text, x),
          { rects, others, ends } = at < 0 ? { rects: [] } : passagePieces(layer, places, at, x.text);
        if (!rects.length) {
          lost++;
          continue;
        }
        const words = plainWords(x.comment),
          popup = (rect, contents) => ({ popup: { contents, rect: [rect[2], rect[1], rect[2] + 180, rect[3] + 60] } });
        if (x.shape === 'box' || x.shape === 'line') {
          const found = { rects, others, ends, covered: () => coversOf(rects, others()) },
            strokes = strokesOf(x, found, 2).map((s) => s.map(([a, b]) => points({ left: a, right: a, top: b, bottom: b }).slice(0, 2))),
            [xs, ys] = [0, 1].map((i) => strokes.flat().map((p) => p[i])),
            rect = [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1];
          put({
            annotationType: 15,
            pageIndex: n - 1,
            color: toneOf(x).match(/\w\w/g).map((h) => parseInt(h, 16)),
            opacity: 1,
            thickness: penWidth(found, 2) / 2,
            rect,
            // Four numbers that are none stand for a straight line.
            paths: { points: strokes.map((s) => s.flat()), lines: strokes.map((s) => s.flatMap((p) => [NaN, NaN, NaN, NaN, ...p])) },
            ...(words && popup(rect, words)),
          });
          if (words) beside[x.shape].push({ at, words, tone: toneOf(x), top: Math.min(...rects.map((r) => r.top)) - base.top });
          continue;
        }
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
        const { covers, room, line } = coversOf(rects, others()),
          // The place has the shape of its picture to the pixel, as Preview does not stretch it.
          stamp = (place, text, more) => picture(place, text, line, more);
        // Letters reach a little over their place.
        for (const r of covers) await stamp({ left: r.left - 3, top: r.top - 1, right: r.right + 3, bottom: r.bottom + 1 }, '');
        if (words) await stamp(room, words, popup(points(room), words));
      }
      // The comments stand beside the page, which gets wider for them, so that they lie on nothing. One that cannot (stiff)
      // has them between its words and its edges.
      const g = document.createElement('canvas').getContext('2d'),
        size = 16, // 8 points
        end = viewport.width,
        words = page.rotate || stiff.includes(n) ? [...layer.querySelectorAll('span')].map((x) => x.getBoundingClientRect()).filter((r) => r.width) : null,
        room = { left: 0, right: 0 };
      for (const [side, list] of Object.entries(beside)) {
        if (!list.length) continue;
        let from, to;
        if (side === 'box') [from, to] = words ? [Math.max(...words.map((r) => r.right)) - base.left + 16, end - 12] : [end + 12, end + 292];
        else [from, to] = words ? [12, Math.min(...words.map((r) => r.left)) - base.left - 16] : [-232, -12];
        if (!words) room[side === 'box' ? 'right' : 'left'] = side === 'box' ? 154 : 122; // points
        if (to - from < 112) continue;
        g.font = `500 ${size}px Pret, sans-serif`;
        for (const c of list) {
          const lines = wrapWords(g, c.words, to - from);
          c.wide = Math.max(...lines.map((l) => g.measureText(l.trimEnd()).width)) + 1;
          c.high = (lines.length - 1) * size * 1.5 + size * 1.3;
        }
        stackNotes(list, viewport.height, 8);
        for (const { words, tone, top, wide, high } of list) {
          const x = base.left + (side === 'box' ? from : to - wide);
          await picture({ left: x, right: x + wide, top: base.top + top, bottom: base.top + top + high }, words, size / 0.86, { tone });
        }
      }
      if (room.left || room.right) wider.set(n, { ref: page.ref, ...room, wide: page.view[2] - page.view[0] + room.left + room.right });
    }
    const bytes = await doc.saveDocument();
    if (wider.size) {
      widenPages(bytes, (await doc.getDownloadInfo()).length, wider);
      const not = await notWider(bytes, wider);
      if (not.length) return paperCopy(paper, notes, typed, not);
    }
    return { bytes, lost };
  } finally {
    host.remove();
    task.destroy();
  }
}
function copyDialog() {
  const paper = paperHere(),
    typed = reader.doc?.annotationStorage, // into the form of the paper
    notes = paperMarks().notes.filter((n) => n.text),
    own = notes.filter((n) => n.cut && n.comment.trim()).length,
    cuts = notes.filter((n) => n.cut).length,
    count = [[notes.length - cuts, '표시와 주석'], [cuts - own, '가린 부분'], [own, '내 말']].filter(([n]) => n).map(([n, t]) => `${t} ${n}개`);
  if (!notes.length) return toast('이 논문에 표시하거나 가린 곳이 없습니다.', true);
  modal(
    '주석 넣은 사본 저장',
    `<p class="detail">${count.join(', ')}를 넣은 사본을 ${native ? '다운로드 폴더에 ' : ''}저장합니다. 상자와 취소선에 메모가 있는 쪽은 메모가 들어가게 옆으로 넓힙니다. 원본은 바뀌지 않습니다.</p>${
      cuts ? '<p class="noteBox"><b>가린 글은 사본에 남습니다.</b> 흰 상자로 덮기만 하므로 사본을 받은 사람이 꺼내 볼 수 있습니다. 비밀을 지우는 데 쓰지 마세요.</p>' : ''
    }`,
    btn('취소', 'close') + btn('저장', '', 'download', 'primary'),
    'compact',
  );
  const b = $('#overlay .modalFoot .primary');
  b.removeAttribute('data-a');
  b.onclick = () => {
    b.disabled = true;
    b.textContent = '만드는 중…';
    copyJob(
      paperCopy(paper, notes, typed)
        .then(async ({ bytes, lost }) => {
          if (!b.closest('#overlay')) return; // cancelled
          await download(paper.name.replace(/\.pdf$/i, '') + ' (내 주석).pdf', bytes);
          if (lost) toast(`${lost}개는 문서에서 자리를 찾지 못해 넣지 않았습니다.`, true);
        })
        .finally(() => b.closest('#overlay') && closeModal()),
    );
  };
}
