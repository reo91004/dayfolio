// The journal's text boxes: Markdown that looks finished while it is written. The text itself stays plain
// Markdown, letter for letter. `npm ci --ignore-scripts && npm run build` writes app/web/editor.js.
import { standardKeymap, history, historyKeymap, indentLess, indentMore } from '@codemirror/commands';
import { insertNewlineContinueMarkupCommand, markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, indentUnit, syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, Facet, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, placeholder } from '@codemirror/view';
import { InlineContext } from '@lezer/markdown';
import { addLine, countLines, drawOutline, levelOf, lineParts, lineText, number, numbering, ofHeading, outline, outlineKeys, relevel, strong } from './outline.js';

// Every line is a block of its own, as in Notion, so lines never run together. What would surprise people
// who only write plain text is left out: underlined titles, indented code, tags and link definitions.
const letter = /[A-Za-z0-9]/;
const base = {
  remove: ['SetextHeading', 'IndentedCode', 'HTMLBlock', 'HTMLTag', 'LinkReference'],
  parseBlock: [
    { name: 'Lines', endLeaf: (_, line, leaf) => !(line.text.includes('|') && leaf.content.includes('|')) },
  ],
  // The standard rule fails for bold text that ends in a bracket and goes on in Korean, and it takes 2*3*4 and
  // __init__.py apart. Here only a star counts, and not between letters or digits.
  parseInline: [
    {
      name: 'Emphasis',
      parse(cx, next, start) {
        if (next !== 42) return -1;
        let end = start + 1;
        while (cx.char(end) === 42) end++;
        const before = cx.slice(start - 1, start),
          after = cx.slice(end, end + 1);
        return cx.addDelimiter(
          InlineContext.emphasisAsterisk,
          start,
          end,
          /\S/.test(after) && !letter.test(before),
          /\S/.test(before) && !letter.test(after),
        );
      },
    },
  ],
};
const blocks = ['ATXHeading', 'Blockquote', 'BulletList', 'OrderedList', 'FencedCode', 'HorizontalRule', 'Table', 'TaskList'];
const language = (oneLine) =>
  markdown({
    base: markdownLanguage,
    addKeymap: false,
    completeHTMLTags: false,
    extensions: oneLine ? [base, { remove: blocks }] : base,
  });
const { parser } = language().language;

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const web = (url) => (/^https?:\/\//i.test(url) ? url : /^www\./i.test(url) ? 'https://' + url : '');
// A heading needs a space after its marks, so a #tag stays a tag.
const headingStart = (text, node) => /^#{1,6}[ \t]+/.exec(text.slice(node.from, node.to))?.[0].length || 0;
// A page of an attached PDF, which app/web/pdf.js opens.
const pdfPage = (url) => (/^#pdf-[0-9a-f]{12}-\d+$/.test(url) ? url : '');
// `[text]` alone is not a link.
const linkParts = (node, text) => {
  const url = node.getChild('URL'),
    marks = node.getChildren('LinkMark');
  const address = url && text.slice(url.from, url.to),
    href = address && (web(address) || pdfPage(address));
  return href && marks.length > 1 ? { href, from: marks[0].to, to: marks[1].from } : null;
};

// Reading: Markdown as HTML.
const plainTags = {
  Paragraph: 'p', BulletList: 'ul', Blockquote: 'blockquote', StrongEmphasis: 'b', Emphasis: 'i', Strikethrough: 's',
  TableHeader: 'tr', TableRow: 'tr', TableCell: 'td',
};
const silent = /^(QuoteMark|ListMark|EmphasisMark|StrikethroughMark|CodeMark|CodeInfo|TableDelimiter)$/;
function inside(node, text, from = node.from, to = node.to) {
  let out = '',
    at = from;
  const until = (end) => {
    const s = text.slice(at, end);
    // Between blocks there is only space, and an empty line there is a gap on purpose.
    if (/^(Document|ListItem|Blockquote|BulletList|OrderedList)$/.test(node.name)) out += /\n[ \t>]*\n/.test(s) ? '<div class="gap"></div>' : '';
    else out += esc(s).replace(/\n\s*/g, node.name === 'Paragraph' ? '<br>' : ' ');
  };
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.from < from || c.to > to) continue;
    until(c.from);
    out += shown(c, text);
    at = c.to;
  }
  until(to);
  return out;
}
function shown(node, text) {
  const source = text.slice(node.from, node.to),
    name = node.name;
  if (silent.test(name)) return '';
  if (name === 'TableCell' && node.parent.name === 'TableHeader') return `<th>${inside(node, text)}</th>`;
  if (plainTags[name]) return `<${plainTags[name]}>${inside(node, text)}</${plainTags[name]}>`;
  if (name.startsWith('ATXHeading')) {
    const skip = headingStart(text, node),
      level = name.at(-1);
    return skip ? `<h${level}>${inside(node, text, node.from + skip)}</h${level}>` : `<p>${esc(source)}</p>`;
  }
  if (name === 'OrderedList') return `<ol start="${parseInt(source)}" style="--start:${parseInt(source) - 1}">${inside(node, text)}</ol>`;
  if (name === 'ListItem') return `<li${node.getChild('Task') ? ' class="todo"' : ''}>${inside(node, text)}</li>`;
  if (name === 'Task') return `<p>${inside(node, text).replace(/^(<input[^>]*>)\s+/, '$1')}</p>`; // the space after the box
  if (name === 'TaskMarker') return `<input type="checkbox" disabled${/x/i.test(source) ? ' checked' : ''}>`;
  if (name === 'HorizontalRule') return '<hr>';
  if (name === 'FencedCode') return `<pre><code>${node.getChildren('CodeText').map((c) => esc(text.slice(c.from, c.to))).join('')}</code></pre>`;
  if (name === 'InlineCode') return `<code>${inside(node, text)}</code>`;
  if (name === 'Table') return `<div class="mdTable"><table>${inside(node, text)}</table></div>`;
  if (name === 'Escape') return esc(source.slice(1));
  const link = name === 'Link' && linkParts(node, text),
    href = link ? link.href : name === 'URL' && web(source);
  if (href) return `<a href="${esc(href)}" title="${esc(pdfPage(href) ? 'PDF에서 보기' : href)}" target="_blank" rel="noopener noreferrer">${link ? inside(node, text, link.from, link.to) : esc(source)}</a>`;
  return node.firstChild && name !== 'Image' ? inside(node, text) : esc(source);
}
window.md = (text) => shown(parser.parse(text).topNode, text) || '';
// The first words without their marks, for a line in a list.
window.plainText = (text) =>
  window
    .md(text.slice(0, 400))
    .replace(/<\/(p|h\d|li|tr|pre)>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot);/g, (_, c) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[c])
    .replace(/\n+/g, '\n')
    .trim();

// Where code and tables begin and end. Their lines only make sense together.
window.mdBlocks = (text) => {
  const out = [];
  parser.parse(text).iterate({ enter: ({ name, from, to }) => void (/^(FencedCode|Table)$/.test(name) && out.push([from, to])) });
  return out;
};

// The check boxes that are not checked: where the mark goes, and the line after it.
window.mdTodos = (text = '') => {
  const out = [];
  if (text.includes('[ ]'))
    parser.parse(text).iterate({
      enter: ({ name, from, to }) => {
        const line = text.slice(to).split('\n', 1)[0].trim();
        if (name === 'TaskMarker' && text[from + 1] === ' ' && line) out.push({ at: from + 1, text: line });
      },
    });
  return out;
};

// Writing: the same Markdown, decorated.
// A number, or without one the dot of a level. It fills the room up to the text, so the cursor stands there
// before the first letter.
class Sign extends WidgetType {
  constructor(level, number = '') {
    super();
    this.level = level;
    this.number = number;
  }
  eq(other) {
    return other.level === this.level && other.number === this.number;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'mdSign';
    if (this.number) el.textContent = this.number + '\u00a0';
    else el.dataset.level = this.level;
    return el;
  }
  // A click on it goes to the text of the item. On the line of the cursor its left half leads into the mark.
  ignoreEvent() {
    return false;
  }
}
class Check extends WidgetType {
  constructor(done) {
    super();
    this.done = done;
  }
  eq(other) {
    return other.done === this.done;
  }
  toDOM(view) {
    const el = document.createElement('span'),
      box = document.createElement('input');
    el.className = 'mdMark';
    box.type = 'checkbox';
    box.tabIndex = -1;
    box.checked = this.done;
    box.setAttribute('aria-label', '완료');
    box.onmousedown = (e) => e.preventDefault();
    box.onclick = (e) => {
      e.preventDefault();
      toggle(view, view.posAtDOM(el));
    };
    el.append(box);
    return el;
  }
  ignoreEvent() {
    return true;
  }
}
class Rule extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'mdRule';
    return el;
  }
}
class Table extends WidgetType {
  constructor(text) {
    super();
    this.text = text;
  }
  eq(other) {
    return other.text === this.text;
  }
  toDOM(view) {
    const el = document.createElement('div');
    el.className = 'md';
    el.innerHTML = window.md(this.text);
    // A click opens the table's text for editing.
    el.onmousedown = (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(el) } });
      view.focus();
    };
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

const focused = StateEffect.define(),
  pressed = StateEffect.define(),
  settled = StateEffect.define();
const hidden = Decoration.replace({});
const mark = (name) => Decoration.mark({ class: name });
const syntax = mark('mdSyntax'),
  signSyntax = mark('mdSyntax mdSignSyntax');
const quoteMarks = (line) => /^[ \t]*(?:>[ \t]?)+/.exec(line.text)?.[0].length || 0;
const inlineMarks = { StrongEmphasis: mark('mdB'), Emphasis: mark('mdI'), Strikethrough: mark('mdS'), InlineCode: mark('mdC') };
const lineClass = (name, style) => Decoration.line({ class: name, attributes: style ? { style } : undefined });

// As in Obsidian, marks are hidden until the cursor comes to them: those of a heading or a quote with their line, those
// around words with the words, and the dot, number or box of an item once the cursor goes left of its text.
// `starts` maps the beginning of a line to where its own text begins, after its marks.
const isOutline = Facet.define({ combine: (v) => v.length > 0 }),
  structure = /^(ATXHeading\d|ListItem|Blockquote|FencedCode|Table|HorizontalRule|Escape)$/;
function decorate(state, active) {
  const { doc } = state,
    text = doc.toString(),
    outlined = state.facet(isOutline),
    found = outlined ? drawOutline(state) : [],
    starts = new Map();
  const add = (deco, from, to = from) => (from < to || deco.spec.class?.startsWith('mdL')) && found.push(deco.range(from, to));
  // In an outline marks show only while the cursor is between them.
  const touched = (from, to) => active && state.selection.ranges.some(outlined ? (r) => [r.from, r.to].some((x) => x > from && x < to) : (r) => r.from <= to && r.to >= from);
  const lineAt = (pos) => doc.lineAt(pos);
  const seen = (from, to) => (touched(from, to) ? syntax : hidden);
  let depth = 0;
  (ensureSyntaxTree(state, text.length, 200) || syntaxTree(state)).iterate({
    enter(ref) {
      const { name, from, to } = ref,
        node = ref.node;
      if (outlined && structure.test(name)) return;
      if (/List$/.test(name)) depth++;
      else if (name.startsWith('ATXHeading')) {
        const skip = headingStart(text, node),
          line = lineAt(from);
        if (!skip) return;
        add(lineClass('mdLine mdH' + Math.min(+name.at(-1), 3)), line.from);
        add(seen(line.from, line.to), from, from + skip);
        if (/^[\s>]*$/.test(line.text.slice(0, from - line.from)) || starts.get(line.from) === from) starts.set(line.from, from + skip);
      } else if (name === 'ListItem') {
        const mark = node.getChild('ListMark'),
          line = lineAt(from),
          task = node.getChild('Task')?.getChild('TaskMarker');
        // A mark with nothing after it may still become something else, such as a line or bold text.
        if (!mark || !/\s/.test(text[mark.to] || '')) return;
        const rest = task || mark,
          start = Math.min(rest.to + /^[ \t]*/.exec(text.slice(rest.to, line.to))[0].length, line.to),
          done = task && /x/i.test(text.slice(task.from, task.to));
        // Items inside a quote or another item keep the space of the marks before them.
        const lead = /^[\s>]*$/.test(line.text.slice(0, from - line.from));
        add(lineClass('mdLine mdItem' + (done ? ' mdDone' : ''), `--depth:${depth}`), line.from);
        if (lead) starts.set(line.from, start);
        if (active && state.selection.ranges.some((r) => [r.anchor, r.head].some((at) => at >= line.from && at < start))) add(signSyntax, from, start);
        else if (task) add(Decoration.replace({ widget: new Check(done) }), from, start);
        else add(Decoration.replace({ widget: new Sign(Math.min(depth - 1, 2), /^\d/.test(text[from]) ? text.slice(mark.from, mark.to) : '') }), from, start);
        if (lead) add(hidden, line.from + quoteMarks(line), from);
      } else if (name === 'Blockquote') {
        for (let pos = from; pos <= to; ) {
          const line = lineAt(pos),
            quote = quoteMarks(line);
          if (quote && !starts.has(line.from)) {
            add(lineClass('mdLine mdQuote'), line.from);
            add(seen(line.from, line.to), line.from, line.from + quote);
            starts.set(line.from, line.from + quote);
          }
          pos = line.to + 1;
        }
      } else if (name === 'FencedCode') {
        const open = touched(from, to),
          closed = node.getChildren('CodeMark').length > 1;
        for (let pos = from; pos <= to; ) {
          const line = lineAt(pos),
            first = pos === from,
            last = line.to >= to,
            fence = first || (last && closed);
          add(lineClass('mdLine mdCode' + (first ? ' mdFirst' : '') + (last ? ' mdLast' : '') + (fence ? ' mdFence' : '')), line.from);
          if (fence && !open) add(hidden, line.from, line.to);
          pos = line.to + 1;
        }
        return false;
      } else if (name === 'Table') {
        const start = lineAt(from);
        if (!touched(from, to) && !text.slice(start.from, from).trim()) {
          add(Decoration.replace({ widget: new Table(text.slice(from, to)), block: true }), start.from, to);
          return false;
        }
      } else if (name === 'HorizontalRule') {
        add(touched(from, to) ? syntax : Decoration.replace({ widget: new Rule() }), from, to);
      } else if (inlineMarks[name]) {
        add(inlineMarks[name], from, to);
        for (const kind of ['EmphasisMark', 'StrikethroughMark', 'CodeMark'])
          for (const m of node.getChildren(kind)) add(seen(from, to), m.from, m.to);
      } else if (name === 'Escape') {
        add(seen(from, to), from, from + 1);
      } else if (name === 'Link') {
        const link = linkParts(node, text);
        if (!link) return;
        if (outlined && pdfPage(link.href)) return false; // drawOutline shows it
        add(Decoration.mark({ class: 'mdA', attributes: { 'data-href': link.href, title: pdfPage(link.href) ? 'PDF에서 보기' : link.href } }), link.from, link.to);
        add(seen(from, to), from, link.from);
        add(seen(from, to), link.to, to);
        // The address itself needs no look of its own.
        for (let c = node.firstChild; c; c = c.nextSibling) if (c.name === 'URL') return;
      } else if (name === 'URL' && node.parent.name !== 'Link' && node.parent.name !== 'Image') {
        const href = web(text.slice(from, to));
        if (href) add(Decoration.mark({ class: 'mdA', attributes: { 'data-href': href, title: href } }), from, to);
      }
    },
    leave(ref) {
      if (/List$/.test(ref.name)) depth--;
    },
  });
  return { active, starts, shown: Decoration.set(found, true), atoms: Decoration.set(found.filter((r) => r.value.spec.widget || r.value === hidden), true) };
}
// While a Hangul syllable is being put together nothing around it may change its looks. macOS does not even call
// it a composition: it replaces the letter at a position it remembers, and would hit another one.
function composes(tr) {
  let hangul = false;
  tr.changes.iterChanges((_a, _b, _c, _d, text) => (hangul = /[\u1100-\u11ff\u3131-\u318e\uac00-\ud7a3]$/.test(text.toString())));
  return tr.isUserEvent('input.type.compose') || (hangul && tr.isUserEvent('input.type'));
}
const look = StateField.define({
  create: (state) => decorate(state, false),
  update(value, tr) {
    let { active, held, starts, shown, atoms } = value;
    // A key can come before the release of the mouse has been told.
    if (tr.selection && !tr.isUserEvent('select.pointer')) held = null;
    if (composes(tr)) {
      const { changes } = tr;
      starts = new Map([...starts].map(([line, start]) => [changes.mapPos(line), changes.mapPos(start)]));
      return { active, held, starts, shown: shown.map(changes), atoms: atoms.map(changes) };
    }
    for (const e of tr.effects)
      if (e.is(focused)) (active = e.value), (held = active ? held : null);
      else if (e.is(pressed)) held = e.value;
    // Marks that came up under a pressed mouse would move the words, and the click would select some.
    if (held && !tr.docChanged) return { ...value, active, held };
    if (held) held = { ...held, from: tr.changes.mapPos(held.from) };
    return tr.docChanged || tr.selection || held !== value.held || active !== value.active || tr.effects.some((e) => e.is(settled) || e.is(numbering)) || syntaxTree(tr.state) !== syntaxTree(tr.startState)
      ? { ...decorate(tr.state, active), held }
      : value;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (v) => v.shown),
    EditorView.atomicRanges.of((view) => view.state.field(field).atoms),
  ],
});
const startOf = (state, pos) => {
  const line = state.doc.lineAt(pos);
  return state.field(look).starts.get(line.from) ?? line.from;
};
// A cursor that comes to a line goes to its text, after the marks. From the beginning of the text the keys lead on
// into them, and so does a click on the line of the cursor.
const afterMarks = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection && !tr.docChanged) return tr;
  const { main, ranges } = tr.newSelection;
  if (ranges.length > 1 || !main.empty) return tr;
  const start = startOf(tr.state, main.head);
  if (main.head >= start) return tr;
  // A mouse that moves a little while it is pressed still comes from where the cursor was before.
  const pointer = tr.isUserEvent('select.pointer'),
    { active, held } = tr.startState.field(look),
    was = (pointer && held) || { active, from: tr.startState.selection.main.from },
    before = tr.changes.mapPos(was.from),
    here = tr.newDoc.lineAt(before).from === tr.newDoc.lineAt(main.head).from;
  if (here && was.active && (before <= start || pointer)) return tr;
  return [tr, { selection: { anchor: start }, sequential: true }];
});

const inCode = (state, pos) => {
  let node = syntaxTree(state).resolveInner(pos, -1);
  while (node && !/^(FencedCode|InlineCode)$/.test(node.name)) node = node.parent;
  return !!node;
};
function toggle(view, pos) {
  const line = view.state.doc.lineAt(pos),
    m = /^([\s>]*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]/.exec(line.text);
  if (!m) return false;
  const at = line.from + m[1].length;
  if (inCode(view.state, at)) return false;
  view.dispatch({ changes: { from: at, to: at + 1, insert: m[2] === ' ' ? 'x' : ' ' }, userEvent: 'input' });
  return true;
}
// The keyboard's way along a link to a page of a PDF, on the line of the cursor.
function followPdf(view) {
  const { number } = view.state.doc.lineAt(view.state.selection.main.head);
  const link = [...view.contentDOM.querySelectorAll('.mdA[data-href^="#pdf-"]')].find((a) => view.state.doc.lineAt(view.posAtDOM(a)).number === number);
  link?.click();
  return !!link;
}
// Backspace after the dot, number or box of an item takes it away. Marks that are shown go letter by letter.
function plain({ state, dispatch }) {
  const { main } = state.selection,
    line = state.doc.lineAt(main.head),
    from = line.from + quoteMarks(line);
  if (!main.empty || main.head !== startOf(state, main.head) || !/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]*)?$/.test(state.sliceDoc(from, main.head))) return false;
  dispatch(state.update({ changes: { from, to: main.head }, userEvent: 'delete.backward' }));
  return true;
}
// The space before the mark of an inner item is not shown, so the cursor does not stop there.
function left({ state, dispatch }) {
  const { main } = state.selection,
    line = state.doc.lineAt(main.head);
  if (!main.empty || !line.from || main.head === line.from || !/^[ \t]+$/.test(state.sliceDoc(line.from, main.head)) || !/^(?:[-*+]|\d+[.)])[ \t]/.test(state.sliceDoc(main.head, line.to))) return false;
  dispatch(state.update({ selection: { anchor: line.from - 1 }, scrollIntoView: true }));
  return true;
}
// Enter after an opening ``` also writes the closing one.
function openCode({ state, dispatch }) {
  const { main } = state.selection,
    line = state.doc.lineAt(main.head);
  if (!main.empty || main.head !== line.to || !/^```[\w+-]*$/.test(line.text)) return false;
  const node = syntaxTree(state).resolveInner(line.from, 1),
    code = node.name === 'FencedCode' ? node : node.parent;
  if (code?.name !== 'FencedCode' || code.from !== line.from || code.getChildren('CodeMark').length > 1) return false;
  dispatch(state.update({ changes: { from: line.to, insert: '\n\n```' }, selection: { anchor: line.to + 1 }, userEvent: 'input' }));
  return true;
}
const inList = (command) => (view) =>
  /^\s*(?:[-*+]|\d+[.)])\s/.test(view.state.doc.lineAt(view.state.selection.main.head).text) && command(view);
const wrap = (marks) => ({ state, dispatch }) => {
  dispatch(
    state.update(
      state.changeByRange(({ from, to }) => {
        const n = marks.length;
        if (state.sliceDoc(from - n, from) === marks && state.sliceDoc(to, to + n) === marks)
          return { changes: [{ from: from - n, to: from }, { from: to, to: to + n }], range: EditorSelection.range(from - n, to - n) };
        return { changes: [{ from, insert: marks }, { from: to, insert: marks }], range: EditorSelection.range(from + n, to + n) };
      }),
      { userEvent: 'input' },
    ),
  );
  return true;
};
// As in Notion, `[]` and a space begin a to-do.
const todo = EditorView.inputHandler.of((view, from, to, text) => {
  const line = view.state.doc.lineAt(from);
  if (text !== ' ' || from !== to || !/^\s*(?:[-*+] )?\[\]$/.test(line.text.slice(0, from - line.from)) || inCode(view.state, from)) return false;
  const at = line.from + /^\s*/.exec(line.text)[0].length;
  view.dispatch({ changes: { from: at, to: from, insert: '- [ ] ' }, selection: { anchor: at + 6 }, userEvent: 'input.type' });
  return true;
});

const pasting = EditorView.domEventHandlers({
  paste(e, view) {
    const text = e.clipboardData.getData('text/plain') || e.clipboardData.getData('text/uri-list'),
      { main } = view.state.selection;
    // A picture has no text and must not wipe out the words that are chosen.
    if (!text) return true;
    // An address pasted over words makes them a link, as in Notion. In code it takes their place.
    if (main.empty || !/^(https?:|mailto:|xmpp:|www\.)/.test(text) || !inCode(view.state, main.to)) return false;
    view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
    return true;
  },
});

class MarkdownText extends HTMLElement {
  constructor() {
    super();
    this.addEventListener('keydown', (e) => this.imeKey(e), true);
  }
  connectedCallback() {
    this.view = new EditorView({ parent: this, state: this.view?.state || this.fresh(this.defaultValue) });
  }
  // The editor listens to the window, which would keep every box that the page once showed.
  disconnectedCallback() {
    this.view.destroy();
  }
  imeKey(e) {
    // The code 229 means that an input method has seen the key. On macOS it has then already taken one letter off
    // the Hangul syllable, and CodeMirror would take the rest.
    if (e.keyCode === 229 && e.key === 'Backspace') e.stopPropagation();
    // CodeMirror drops the key that ends a composition in Safari. In WebKitGTK the Enter after a syllable has its
    // own code: dropped, it would give two new lines and no next list item.
    if (e.keyCode !== 229) this.view.inputState.compositionPendingKey = false;
  }
  fresh(doc) {
    const oneLine = this.hasAttribute('oneline'),
      outlined = this.hasAttribute('outline');
    let released;
    return EditorState.create({
      doc,
      extensions: [
        outlined ? [] : pasting,
        language(oneLine),
        look,
        outlined ? [isOutline.of(true), outline] : afterMarks,
        history(),
        indentUnit.of('  '),
        EditorState.tabSize.of(4),
        EditorView.lineWrapping,
        placeholder(this.getAttribute('placeholder') || ''),
        EditorView.contentAttributes.of({ 'aria-label': this.getAttribute('aria-label') || '', spellcheck: 'true' }),
        EditorView.focusChangeEffect.of((_, on) => focused.of(on)),
        keymap.of([
          ...(outlined ? outlineKeys : []),
          { key: 'Mod-b', run: wrap('**') },
          { key: 'Mod-i', run: wrap('*') },
          ...(oneLine || outlined
            ? []
            : [
                { key: 'Enter', run: openCode },
                { key: 'Enter', run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) },
                { key: 'Mod-Enter', run: (view) => toggle(view, view.state.selection.main.head) || followPdf(view) },
                { key: 'Backspace', run: plain },
                { key: 'ArrowLeft', run: left },
                { key: 'Tab', run: inList(indentMore), shift: inList(indentLess) },
              ]),
          ...historyKeymap,
          // Enter in a one-line box belongs to the page.
          ...standardKeymap.filter((k) => !oneLine || k.key !== 'Enter'),
        ]),
        oneLine || outlined ? [] : todo,
        EditorView.domEventHandlers({
          mousedown(e, view) {
            if (e.button || e.ctrlKey) return;
            clearTimeout(released);
            view.dispatch({ effects: pressed.of({ from: view.state.selection.main.from, active: view.state.field(look).active }) });
            const ends = new AbortController();
            // The click that follows still needs what is under the mouse.
            const end = () => (ends.abort(), (released = setTimeout(() => view.dispatch({ effects: pressed.of(null) }))));
            for (const name of ['mouseup', 'dragend']) document.addEventListener(name, end, { signal: ends.signal });
          },
          // Files dropped here become attachments, which the page takes care of.
          drop: (e) => e.dataTransfer.files.length > 0,
          // The next syllable begins at once. Without one the text gets its looks now.
          compositionend(_, view) {
            setTimeout(() => view.compositionStarted || view.dispatch({ effects: settled.of(null) }), 60);
          },
        }),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) this.dispatchEvent(new Event('input', { bubbles: true }));
          if (outlined && (u.docChanged || u.selectionSet)) this.dispatchEvent(new Event('level', { bubbles: true }));
        }),
      ],
    });
  }
  get value() {
    return this.view.state.doc.toString();
  }
  set value(text) {
    if (text !== this.value) this.turnTo(text);
  }
  // Another text in this one's place, from which undoing does not lead back.
  turnTo(text) {
    this.view.setState(this.fresh(text));
    if (this.view.hasFocus) this.view.dispatch({ effects: focused.of(true) });
  }
  // What the page wrote into the box, as text boxes tell it.
  get defaultValue() {
    return this.getAttribute('value') || '';
  }
  focus() {
    this.view.focus();
  }
  // Of an outline: the level of the line with the cursor, and words that come from a paper.
  get level() {
    return levelOf(this.view.state);
  }
  set level(n) {
    relevel(this.view, () => n);
  }
  // How many lines of each level stand on the pages before this one
  set counts(counts) {
    number(this.view, counts);
  }
  enter(at) {
    this.view.focus();
    this.view.dispatch({ selection: { anchor: Math.min(at, this.view.state.doc.length) }, scrollIntoView: true });
  }
  addLine(words, link) {
    addLine(this.view, words, link);
  }
  strong() {
    strong(this.view);
  }
  // What was written in another place. Only the difference is changed, so that the cursor stays by its words.
  follow(text) {
    const old = this.value;
    if (text === old) return;
    let from = 0,
      end = 0;
    while (from < Math.min(old.length, text.length) && old[from] === text[from]) from++;
    while (end < Math.min(old.length, text.length) - from && old.at(-1 - end) === text.at(-1 - end)) end++;
    this.view.dispatch({ changes: { from, to: old.length - end, insert: text.slice(from, text.length - end) } });
  }
}
Object.assign(window, { outlineParts: lineParts, outlineLine: lineText, outlineCount: countLines, headingOf: ofHeading });
customElements.define('md-text', MarkdownText);
