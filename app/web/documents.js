'use strict';
// Word and Hangul documents in the reader of pdf.js: the same bar, place and quotes. The libraries (app/web/documents,
// built by packaging/documents) are loaded when the first document is shown. docx-preview makes a Word file into
// elements. rhwp runs in a worker and hands over each page of a Hangul file as a picture and the text that lies on it.
// A document comes from anywhere: it may run nothing and load nothing.
const docMost = 100 << 20,
  docTooLarge = '문서가 너무 커서 여기서는 볼 수 없습니다.',
  docDamaged = '문서를 읽지 못했습니다. 파일이 손상되었을 수 있습니다.',
  docLocked = '암호가 걸린 문서라서 여기서는 볼 수 없습니다.';

// The bytes of a document. Those of a shared post are given with their hash checked.
async function docBytes(paper, signal, progress) {
  if (paper.size > docMost) throw Error(docTooLarge);
  if (paper.shared) return (await pdfSource(paper, signal, progress)).data;
  const res = await fetch(paper.url, { signal });
  if (!res.ok) throw Error('이 컴퓨터에 없는 파일입니다. 동기화가 끝나면 다시 열어 보세요.');
  return new Uint8Array(await res.arrayBuffer());
}

// Called by openPdf, which has made the reader and tells of an error that is thrown here.
async function docShow(R, page, progress) {
  const { paper, el, box } = R,
    { signal } = R.stop;
  el.classList.add('doc');
  const data = await docBytes(paper, signal, progress);
  if (reader !== R) return;
  const pages = document.createElement('div');
  pages.className = 'docPages';
  await (/\.docx$/i.test(paper.name) ? docxPages : hwpPages)(data, pages, signal);
  if (reader !== R) return;

  const sheet = document.createElement('div'),
    note = document.createElement('div');
  sheet.className = 'docSheet';
  sheet.append(pages);
  note.className = 'docNote xs muted';
  note.innerHTML = `<span>원본과 글꼴이나 배치가 다를 수 있습니다.</span><button class="link">${paper.shared ? '내 일지에 저장' : '다른 앱으로 열기'}</button>`;
  note.querySelector('button').onclick = () => (paper.shared ? pdfKeep() : pdfOutside());
  box.replaceChildren(note, sheet);

  // The pages keep their size on paper and are scaled as one. The sheet around them has the size that is seen.
  let scale = 1,
    fits = R.zoom,
    now = 1;
  const list = [...pages.children],
    size = () => {
      sheet.style.width = pages.offsetWidth * scale + 'px';
      sheet.style.height = pages.offsetHeight * scale + 'px';
    },
    resize = (to, origin) => {
      const at = box.getBoundingClientRect(),
        x = origin ? origin[0] - at.left : 0,
        y = origin ? origin[1] - at.top : 0,
        by = -scale + (scale = Math.max(0.25, Math.min(5, to)));
      const was = scale - by,
        left = (box.scrollLeft + x) * (scale / was) - x,
        top = (box.scrollTop + y - sheet.offsetTop) * (scale / was) + sheet.offsetTop - y;
      pages.style.transform = `scale(${scale})`;
      size();
      if (box.scrollTop > sheet.offsetTop) box.scrollTo(left, top);
      pdfPercent(el, scale);
    },
    zoom = (by, origin) => ((fits = ''), resize(scale * by, origin)),
    fit = () => {
      const tall = fits === 'page-fit' ? (box.clientHeight - 24) / list[now - 1].offsetHeight : Infinity;
      if (box.clientWidth) resize(Math.min((box.clientWidth - 24) / pages.offsetWidth, tall));
    };
  // What the reader's buttons and keys use of pdf.js's viewer.
  R.viewer = {
    increaseScale: () => zoom(1.1),
    decreaseScale: () => zoom(1 / 1.1),
    updateScale: ({ scaleFactor, origin }) => zoom(scaleFactor, origin),
    get currentScaleValue() {
      return fits || String(scale);
    },
    set currentScaleValue(value) {
      fits = +value ? '' : value;
      if (fits) fit();
      else resize(+value);
    },
    get currentPageNumber() {
      return now;
    },
    set currentPageNumber(n) {
      // On the first page the notice above it stays in sight, unless the whole page is to be.
      if (n > 1 || now > 1 || fits === 'page-fit') box.scrollTop = sheet.offsetTop + list[n - 1].offsetTop * scale - 8;
      now = n;
    },
    setDocument() {},
  };
  R.doc = { numPages: list.length };
  list.forEach((p, i) => (p.dataset.pageNumber = i + 1));
  R.fit = new ResizeObserver(() => (fits ? pdfRefit(R) : size()));
  R.fit.observe(box);
  R.fit.observe(pages);
  pdfRefit(R);
  box.addEventListener(
    'scroll',
    () => {
      const line = (box.scrollTop - sheet.offsetTop + box.clientHeight / 3) / scale,
        n = Math.max(1, list.filter((p) => p.offsetTop <= line).length);
      if (n !== now) pdfTurned(R, (now = n));
    },
    { passive: true, signal },
  );
  // A table of contents leads to a place in the document. The app would open its address in the browser.
  pages.addEventListener('click', (e) => {
    const to = e.target.closest('a[href^="#"]');
    if (!to) return;
    e.preventDefault();
    e.stopPropagation();
    document.getElementById(to.getAttribute('href').slice(1))?.scrollIntoView();
  });
  pdfMarkAll();
  pdfReady(R, page);
  pages.dispatchEvent(new Event('shown'));
}
function docPage(width, height) {
  const page = document.createElement('div');
  page.className = 'page docPage';
  if (width) page.style.cssText = `width:${width}px;height:${height}px`;
  return page;
}

// Word: everything at once, on the page itself, as elements need one. The window waits for it, about two seconds for
// 300 pages, so what is much larger is not shown. Time also grows with the square of a paragraph's length.
const docxMost = { all: 400 << 20, xml: 16 << 20, tags: 400_000 },
  docxParagraph = 100_000;
const docTags = new Set(
  `a article br col colgroup div footer header img ins del li ol p section span sub sup table td tr wbr
   svg g rect ellipse line image foreignObject
   math mfrac mn mo mover mroot mrow ms msqrt msub msubsup msup mtable mtd mtr munder munderover`.split(/\s+/),
);
const docAttributes = new Set('class style id href src lang colspan rowspan width height x1 y1 x2 y2 cx cy rx ry fill stroke stroke-width'.split(' '));
async function docxPages(data, pages, signal) {
  const lib = await import('./documents/docx.js'),
    // The word processor of a file may have noted where its pages ended.
    options = { ignoreFonts: true, ignoreLastRenderedPageBreak: false, renderAltChunks: false };
  let nodes;
  try {
    if (new DataView(data.buffer).getUint32(0) === 0xd0cf11e0) throw Error(docLocked); // Word wraps a locked file in this
    if (await lib.tooLarge(data, docxMost)) throw Error(docTooLarge);
    const word = await lib.parseAsync(data, options),
      picture = word.loadDocumentImage;
    // One that is not in the file has no address, and the browser would ask the app for a picture named null.
    word.loadDocumentImage = async (...of) => (await picture.apply(word, of)) || 'data:,';
    nodes = await lib.renderDocument(word, options);
    if ([...nodes.at(-1).querySelectorAll('p')].some((p) => p.textContent.length > docxParagraph)) throw Error(docTooLarge);
  } catch (e) {
    if (e.message === docLocked || e.message === docTooLarge) throw e;
    console.warn(e);
    throw Error(docDamaged);
  }
  const body = nodes.pop(),
    style = document.createElement('style');
  docClean(body);
  style.textContent = docStyles(nodes.map((n) => (n.nodeName === 'STYLE' ? n.textContent : '')).join('\n'));
  signal.addEventListener('abort', () => pages.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src)));
  pages.classList.add('docx-wrapper'); // the document's own styles name it
  for (const section of [...body.children]) {
    const page = docPage(),
      text = document.createElement('div');
    text.className = 'docText';
    text.append(section);
    page.append(text);
    pages.append(page);
  }
  pages.firstChild.prepend(style);
}
// Only what docx-preview makes of a document stays, under names that are not the app's. A link goes to the web or
// to a place in the document, and a picture is one of the file.
function docClean(body) {
  for (const el of body.querySelectorAll('*')) {
    if (!docTags.has(el.localName)) {
      el.remove();
      continue;
    }
    for (const { name, value } of [...el.attributes]) {
      if (name === 'id') el.id = 'docx-' + value;
      else if (name === 'class') el.setAttribute('class', value.split(/\s+/).filter((c) => c.startsWith('docx')).join(' '));
      else if (name === 'href' && el.localName === 'a') {
        if (value[0] === '#') el.setAttribute('href', '#docx-' + value.slice(1));
        else if (/^(https?|mailto):/i.test(value)) (el.target = '_blank'), (el.rel = 'noopener noreferrer nofollow');
        else el.removeAttribute(name);
      } else if (name === 'href' || name === 'src' ? !value.startsWith('blob:') : !docAttributes.has(name) || (name !== 'style' && /url\(/i.test(value)))
        el.removeAttribute(name);
    }
    if (el.style.length) docQuiet(el.style);
  }
}
// A style could load a picture from an address. In a variable the address may be written in disguise.
// A font that this computer lacks, as 맑은 고딕 on a Mac, gives way to one of its kind.
function docQuiet(style) {
  for (const name of [...style]) {
    const value = style.getPropertyValue(name);
    if (/url\((?!["']?blob:)|image-set/i.test(value) || (name.startsWith('--') && value.includes('\\'))) style.removeProperty(name);
    else if (name === 'font-family')
      style.setProperty(name, value + (/batang|바탕|명조|궁서|myeongjo|times|georgia|cambria/i.test(value) ? ', serif' : ', sans-serif'));
  }
}
// The bullets of Word are signs of fonts that few computers have.
const docBullets = { '\uf0b7': '•', '\uf0a7': '▪', '\uf0d8': '➢', '\uf076': '❖', '\uf0fc': '✓' };
// The styles of the document, for the document alone. They are read in a page that is not shown.
function docStyles(css) {
  const style = document.implementation.createHTMLDocument('').head.appendChild(document.createElement('style'));
  style.textContent = css.replace(/[\uf0b7\uf0a7\uf0d8\uf076\uf0fc]/g, (c) => docBullets[c]);
  return [...style.sheet.cssRules]
    // A rule with others inside is no work of Word, and only the outer one would be looked at.
    .filter((rule) => rule.type === 1 && !rule.cssRules?.length && rule.selectorText.split(',').every((s) => /^\s*[a-z0-9]*\.docx/i.test(s)))
    .map((rule) => (docQuiet(rule.style), rule.cssText))
    .join('\n');
}

// Hangul: a page is asked for when it comes near and dropped when it is far. As a picture, it is a world of its own
// to the browser, which runs no script and loads nothing for it.
async function hwpPages(data, pages, signal) {
  const worker = new Worker('documents/hwp.js');
  signal.addEventListener('abort', () => worker.terminate());
  let over = false;
  const ask = (message, move) =>
    new Promise((done, fail) => {
      if (over) return fail(Error(docDamaged));
      const end = (e) => ((over = true), worker.terminate(), fail(e)),
        late = setTimeout(end, 60000, Error(docTooLarge));
      worker.onmessage = ({ data }) => {
        clearTimeout(late);
        if (data.error) fail(Error(/비밀번호|암호/.test(data.error) ? docLocked : docDamaged));
        else done(data);
      };
      worker.onerror = (e) => (e.preventDefault(), clearTimeout(late), end(Error(docDamaged)));
      worker.postMessage(message, move);
    });
  const { sizes } = await ask({ file: data }, [data.buffer]);
  if (!sizes.length) throw Error(docDamaged);
  for (const [width, height] of sizes) pages.append(docPage(width, height));

  const near = new Set();
  let busy = false;
  const next = async () => {
    const page = [...near].find((p) => !p.firstChild);
    if (busy || !page) return;
    busy = true;
    const n = +page.dataset.pageNumber;
    let parts;
    try {
      parts = hwpPage(await ask({ page: n - 1 }));
    } catch {
      parts = [Object.assign(document.createElement('p'), { className: 'docGap hint', textContent: '이 쪽을 표시하지 못했습니다.' })];
    }
    busy = false;
    if (signal.aborted) return;
    if (near.has(page)) {
      page.append(...parts);
      hwpStretch(page);
      pdfMark(n);
    }
    next();
  };
  // The pages are looked at once the reader has put them on the screen.
  pages.addEventListener('shown', () => {
    const seen = new IntersectionObserver(
      (changes) => {
        for (const { target, isIntersecting } of changes) {
          if (isIntersecting) near.add(target);
          else near.delete(target), target.replaceChildren();
        }
        next();
      },
      { root: reader.box, rootMargin: '150% 0px' },
    );
    for (const page of pages.children) seen.observe(page);
    signal.addEventListener('abort', () => seen.disconnect());
  });
}
function hwpPage({ svg, runs }) {
  const picture = new Image(),
    text = document.createElement('div');
  picture.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  picture.onload = picture.onerror = () => URL.revokeObjectURL(picture.src);
  picture.alt = '';
  picture.draggable = false;
  text.className = 'docText';
  for (const run of runs) {
    const span = document.createElement('span');
    if (run.apart) text.append(document.createElement('br'));
    span.textContent = run.text;
    span.style.cssText = `left:${run.x}px;top:${run.y}px;font-size:${run.size}px;line-height:${run.h}px`;
    span.width = run.w;
    text.append(span);
  }
  return [picture, text];
}
// The letters of the text get the width that they have in the picture, whatever font each is written in.
function hwpStretch(page) {
  const spans = [...page.querySelectorAll('.docText span')];
  spans
    .map((s) => s.offsetWidth)
    .forEach((width, i) => width && (spans[i].style.transform = `scaleX(${spans[i].width / width})`));
}
