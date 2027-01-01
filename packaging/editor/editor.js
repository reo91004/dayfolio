// The journal's text boxes: Markdown that looks finished while it is written. The text itself stays plain
// Markdown, letter for letter. `npm ci --ignore-scripts && npm run build` writes app/web/editor.js.
import { undo, redo, deleteCharBackward, standardKeymap, history, historyKeymap, indentLess, indentMore, insertNewlineAndIndent } from '@codemirror/commands';
import { insertNewlineContinueMarkupCommand, markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, indentUnit, syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, findClusterBreak, Facet, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, placeholder } from '@codemirror/view';
import { InlineContext } from '@lezer/markdown';
import { colors, format } from './format.js';
import { canDraw, loadKatex, maths } from './math.js';
import { Sheets } from './sheets.js';
import { addLine, bare, bodyAround, move, numberInfo, restart, split, drawOutline, levelOf, lineParts, lineText, number, numbering, ofHeading, outline, outlineKeys, relevel } from './outline.js';

// Every line is a block of its own, as in Notion, so lines never run together. What would surprise people
// who only write plain text is left out: underlined titles, indented code, tags and link definitions.
const letter = /[A-Za-z0-9]/;
const wiki = {
  defineNodes: ['WikiLink'],
  parseInline: [{
    name: 'WikiLink',
    before: 'Link',
    parse(cx, next, at) {
      if (next !== 91 || cx.char(at + 1) !== 91) return -1;
      const m = /^\[\[([^\n[\]]+)\]\]/.exec(cx.slice(at, cx.end));
      return m && m[1].trim() ? cx.addElement(cx.elt('WikiLink', at, at + m[0].length)) : -1;
    },
  }],
};
const wikiParts = (source) => {
  const [key, label] = source.slice(2, -2).split('|');
  return { key: key.trim(), label: label?.trim() || key.trim() };
};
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
const blocks = ['ATXHeading', 'Blockquote', 'BulletList', 'OrderedList', 'FencedCode', 'HorizontalRule', 'Table', 'TaskList', 'MathBlock'];
const language = (oneLine) =>
  markdown({
    base: markdownLanguage,
    addKeymap: false,
    completeHTMLTags: false,
    extensions: [base, maths, colors, wiki, oneLine ? { remove: blocks } : []],
  });
const journal = language(),
  { parser } = journal.language;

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

// A formula with its signs, or nothing while the second ones are missing. Inside a quote each of its lines has a mark.
const formula = (node, text) => {
  let source = text.slice(node.from, node.to);
  for (let up = node.parent; up; up = up.parent) if (up.name === 'Blockquote') source = source.replace(/\n[ \t]*>/g, '\n');
  source = source.trim();
  if (node.name === 'Math') return source;
  return source.endsWith(source.startsWith('\\[') ? '\\]' : '$$') && source.slice(2, -2).trim() ? source : '';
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
  if (name === 'WikiLink') return esc(wikiParts(source).label);
  if (silent.test(name) || name === 'FontMark') return '';
  if (name === 'Font') return `<span style="color:${/^<font color="(#[0-9a-f]{6})">/i.exec(source)[1]}">${inside(node, text)}</span>`;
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
  if (/^Math/.test(name)) {
    const found = formula(node, text);
    return found ? `<tex-math>${esc(found)}</tex-math>` : `<p>${esc(source).replace(/\n\s*/g, '<br>')}</p>`;
  }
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

// Titles, the workspace subdomain and the view query can change for the same Notion page.
function notionKey(href) {
  if (!/^https:\/\/(?:[a-z0-9-]+\.)*notion\.(?:so|com|site)\//i.test(href)) return '';
  const id = href.split(/[?#]/)[0].replace(/-/g, '').match(/([a-f0-9]{32})\/?$/i);
  return id ? 'notion:' + id[1].toLowerCase() : '';
}
// Backlinks and the editor use the same Markdown tree so code examples do not count as links.
window.wikiRefs = (text) => {
  const refs = [];
  if (text.includes('[[') || text.includes('](#pdf-') || /notion\./i.test(text)) parser.parse(text).iterate({
    enter({ name, from, to, node }) {
      if (name === 'WikiLink') refs.push({ from, to, key: wikiParts(text.slice(from, to)).key });
      if (name === 'Link') {
        const href = linkParts(node, text)?.href;
        if (href && pdfPage(href)) refs.push({ from, to, key: 'paper:' + href.split('-')[1] });
        const key = notionKey(href);
        if (key) refs.push({ from, to, key });
      }
    },
  });
  return refs;
};
class NotionRefs extends WidgetType {
  constructor(key) {
    super();
    this.key = key;
  }
  eq(other) {
    return this.key === other.key;
  }
  toDOM() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'wikiLink notionRefs';
    button.dataset.wiki = this.key;
    button.textContent = '↩';
    button.title = '같은 Notion 페이지를 인용한 글';
    button.setAttribute('aria-label', button.title);
    return button;
  }
}
class WikiLink extends WidgetType {
  constructor(source) {
    super();
    this.source = source;
  }
  eq(other) {
    return this.source === other.source;
  }
  toDOM() {
    const { key, label } = wikiParts(this.source), button = document.createElement('button');
    button.type = 'button';
    button.className = 'mdA wikiLink';
    button.dataset.wiki = key;
    button.textContent = label;
    button.title = label + ' 열기';
    return button;
  }
}
// Where code, tables and formulas begin and end. Their lines only make sense together.
window.mdBlocks = (text) => {
  const out = [];
  parser.parse(text).iterate({ enter: ({ name, from, to }) => void (/^(FencedCode|Table|MathBlock)$/.test(name) && out.push([from, to])) });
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
// Shows what a text says in its place. A click opens the text for editing.
class Shown extends WidgetType {
  constructor(text, place = '') {
    super();
    this.text = text;
    this.place = place; // a class: in an outline, where the body stands
  }
  eq(other) {
    return other.text === this.text && other.place === this.place;
  }
  opens(view, el, by = 0) {
    if (this.place) el.classList.add(this.place);
    el.onmousedown = (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(el) + by } });
      view.focus();
    };
    return el;
  }
  ignoreEvent() {
    return true;
  }
}
class Table extends Shown {
  toDOM(view) {
    const el = document.createElement('div');
    el.className = 'md';
    el.innerHTML = window.md(this.text);
    return this.opens(view, el);
  }
}
class Formula extends Shown {
  toDOM(view) {
    const el = document.createElement('tex-math');
    el.textContent = this.text;
    return this.opens(view, el, 1);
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

// Until KaTeX is there formulas show as they are written. Where a Hangul syllable is being put together they wait for the next
// key.
let later;
const shownLater = () =>
  (later ||= loadKatex().then(
    () => document.querySelectorAll('md-text').forEach(({ view }) => view.state.field(look).composing || view.dispatch({ effects: settled.of(null) })),
    () => {},
  ));

// As in Obsidian, marks are hidden until the cursor comes to them: those of a heading or a quote with their line, those
// around words with the words, and the dot, number or box of an item once the cursor goes left of its text.
// `starts` maps the beginning of a line to where its own text begins, after its marks.
const canLink = Facet.define({ combine: (values) => values.some(Boolean) });
const isOutline = Facet.define({ combine: (v) => v.length > 0 }),
  structure = /^(ATXHeading\d|ListItem|Blockquote|FencedCode|Table|HorizontalRule|Escape|MathBlock)$/;
function decorate(state, active) {
  const { doc } = state,
    text = doc.toString(),
    starts = new Map(),
    covered = new Map(); // lines of an outline whose place a table or a formula takes, and what it is
  // In an outline: whether these are its levels, or else where the body stands and how long the marks of its lines are
  let { found, texts } = state.facet(isOutline) ? drawOutline(state) : { found: [] },
    outlined = false,
    place = '',
    lead = 0;
  const add = (deco, from, to = from) => (from < to || deco.spec.class?.startsWith('mdL')) && found.push(deco.range(from, to));
  // In an outline marks show only while the cursor is between them.
  const touched = (from, to) => active && state.selection.ranges.some(outlined ? (r) => [r.from, r.to].some((x) => x > from && x < to) : (r) => r.from <= to && r.to >= from);
  const lineAt = (pos) => doc.lineAt(pos),
    begin = (line) => line.from + lead,
    // Takes the place of all from one line to another, and of the marks before it, unless it stands in a quote or an item.
    instead = (widget, from, to) => {
      const start = lineAt(from),
        block = !text.slice(start.from, from).trim(),
        deco = Decoration.replace({ widget, block });
      add(deco, block ? start.from : from, to);
      for (let line = block ? start : lineAt(start.to + 1); texts && line.from <= to; line = lineAt(line.to + 1)) {
        covered.set(line.from, deco);
        if (line.to === doc.length) break;
      }
    };
  const seen = (from, to) => (touched(from, to) ? syntax : hidden);
  let depth = 0;
  const looks = {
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
        const first = /^[\s>]*$/.test(line.text.slice(0, from - line.from));
        add(lineClass('mdLine mdItem' + (done ? ' mdDone' : ''), `--depth:${depth}`), line.from);
        if (first) starts.set(line.from, start);
        if (active && state.selection.ranges.some((r) => [r.anchor, r.head].some((at) => at >= line.from && at < start))) add(signSyntax, from, start);
        else if (task) add(Decoration.replace({ widget: new Check(done) }), from, start);
        else add(Decoration.replace({ widget: new Sign(Math.min(depth - 1, 2), /^\d/.test(text[from]) ? text.slice(mark.from, mark.to) : '') }), from, start);
        if (first) add(hidden, line.from + Math.max(quoteMarks(line), lead), from);
      } else if (name === 'Blockquote') {
        for (let pos = from; pos <= to; ) {
          const line = lineAt(pos),
            quote = quoteMarks(line);
          if (quote && !starts.has(line.from)) {
            add(lineClass('mdLine mdQuote'), line.from);
            add(seen(line.from, line.to), begin(line), line.from + quote);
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
          if (fence && !open) add(hidden, begin(line), line.to);
          pos = line.to + 1;
        }
        return false;
      } else if (name === 'Table') {
        if (!touched(from, to) && !text.slice(lineAt(from).from, from).trim()) {
          instead(new Table(bare(text.slice(from, to)), place), from, to);
          return false;
        }
      } else if (/^Math/.test(name)) {
        // Unlike other marks its signs show with the cursor beside them, as there would be no way in with the keys.
        const start = lineAt(from),
          near = active && state.selection.ranges.some((r) => r.from <= to && r.to >= from),
          source = !near && canDraw() && bare(formula(node, text));
        if (!canDraw()) shownLater();
        if (source && (name === 'MathBlock' || (/^(?:\$\$|\\\[)/.test(source) && to === start.to && !text.slice(start.from, from).trim()))) instead(new Formula(source, place), from, to);
        else if (name === 'Math') add(source ? Decoration.replace({ widget: new Formula(source) }) : inlineMarks.InlineCode, from, to);
        else
          for (let line = start; line.from <= to; line = lineAt(line.to + 1)) {
            add(lineClass('mdLine mdCode' + (line === start ? ' mdFirst' : '') + (line.to >= to ? ' mdLast' : '')), line.from);
            if (line.to === doc.length) break;
          }
      } else if (name === 'HorizontalRule') {
        add(touched(from, to) ? syntax : Decoration.replace({ widget: new Rule() }), from, to);
      } else if (name === 'WikiLink') {
        if (state.facet(canLink)) add(Decoration.replace({ widget: new WikiLink(text.slice(from, to)) }), from, to);
      } else if (name === 'Font') {
        const color = /^<font color="(#[0-9a-f]{6})">/i.exec(text.slice(from, to))[1];
        add(Decoration.mark({ color, attributes: { style: `color:${color}` } }), from, to);
        for (const m of node.getChildren('FontMark')) add(texts ? hidden : seen(from, to), m.from, m.to);
      } else if (inlineMarks[name]) {
        add(inlineMarks[name], from, to);
        for (const kind of ['EmphasisMark', 'StrikethroughMark', 'CodeMark'])
          for (const m of node.getChildren(kind)) add(texts && kind === 'EmphasisMark' && !state.selection.main.empty ? hidden : seen(from, to), m.from, m.to);
      } else if (name === 'Escape') {
        add(seen(from, to), from, from + 1);
      } else if (name === 'Link') {
        const link = linkParts(node, text);
        if (!link) return;
        if (outlined && pdfPage(link.href)) return false; // drawOutline shows it
        add(Decoration.mark({ class: 'mdA', attributes: { 'data-href': link.href, title: pdfPage(link.href) ? 'PDF에서 보기' : link.href } }), link.from, link.to);
        add(seen(from, to), from, link.from);
        add(seen(from, to), link.to, to);
        const key = state.facet(canLink) && notionKey(link.href);
        if (key) found.push(Decoration.widget({ widget: new NotionRefs(key), side: 1 }).range(to));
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
  };
  if (!texts) (ensureSyntaxTree(state, text.length, 200) || syntaxTree(state)).iterate(looks);
  else
    for (const { ranges, owner, lead: own } of texts) {
      outlined = !own;
      place = own ? 'in' + owner : '';
      lead = own || 0;
      parser.parse(text, [], ranges).iterate(looks);
    }
  if (covered.size) found = found.filter(({ from, value }) => (covered.get(lineAt(from).from) ?? value) === value);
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
      return { active, held, starts, shown: shown.map(changes), atoms: atoms.map(changes), composing: true };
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
  view.dispatch(view.state.update({ changes: { from: at, to: at + 1, insert: m[2] === ' ' ? 'x' : ' ' }, userEvent: 'input' }));
  return true;
}
const check = (view) => toggle(view, view.state.selection.main.head);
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
const goOn = insertNewlineContinueMarkupCommand({ nonTightLists: false });
// The body of an outline is written as the journal is: the same keys work on its text, and what they do is taken over.
const inBody = (command) => (view) => {
  const part = bodyAround(view.state);
  if (!part) return false;
  const { from, first, text, mark, end, link } = part,
    { main } = view.state.selection,
    into = (pos) => pos - from - mark.length * (view.state.doc.lineAt(pos).number - first + 1),
    out = (text, pos) => from + pos + mark.length * text.slice(0, pos).split('\n').length;
  let done;
  const state = EditorState.create({ doc: text, selection: { anchor: into(main.anchor), head: into(main.head) }, extensions: [journal, look, indentUnit.of('  '), EditorState.tabSize.of(4)] });
  if (!command({ state, dispatch: (tr) => (done = tr) })) return false;
  if (!done) return true;
  const changes = [],
    { anchor, head } = done.newSelection.main,
    now = done.newDoc.toString();
  let by = 0;
  done.changes.iterChanges((a, b, _a, _b, insert) => {
    let words = insert.toString().replaceAll('\n', '\n' + mark);
    // When a line is split, its link to the page of a paper stays with the first part.
    if (link && view.state.doc.lineAt(main.from).to >= main.to && words.includes('\n') && !inCode(state, state.selection.main.head)) {
      words = words.replace('\n', link + '\n');
      changes.push({ from: end, to: end + link.length });
      by = link.length;
    }
    changes.push({ from: out(text, a), to: out(text, b), insert: words });
  });
  view.dispatch({ changes, selection: { anchor: out(now, anchor) + by, head: out(now, head) + by }, userEvent: done.annotation(Transaction.userEvent), scrollIntoView: true });
  return true;
};
const lineHere = ({ state }) => state.doc.lineAt(state.selection.main.head).text;
// At either edge of a styled word delete a visible character. Remove matching hidden marks with the last character.
const eraseStyled = (back) => (view) => {
  const { state } = view, { main } = state.selection;
  if (!main.empty) return false;
  const line = state.doc.lineAt(main.head), at = main.head - line.from;
  if (back ? !/[*_>]$/.test(line.text.slice(0, at)) : !/^[*_<]/.test(line.text.slice(at))) return false;
  const opens = new Map(), closes = new Map();
  state.field(look).shown.between(line.from, line.to, (a, b, deco) => {
    if (deco !== hidden || !/^(?:[*_]{1,2}|<font color="#[0-9a-f]{6}">|<\/font>)$/i.test(state.sliceDoc(a, b))) return;
    opens.set(a - line.from, b - line.from);
    closes.set(b - line.from, a - line.from);
  });
  let edge = at;
  const skip = back ? closes : opens;
  while (skip.has(edge)) edge = skip.get(edge);
  if (edge === at) return false;
  let a = back ? findClusterBreak(line.text, edge, false) : edge,
    b = back ? edge : findClusterBreak(line.text, edge);
  while (closes.has(a) && opens.has(b)) {
    const start = closes.get(a), end = opens.get(b), left = line.text.slice(start, a);
    if ((left.startsWith('<') ? '</font>' : left) !== line.text.slice(b, end)) break;
    a = start;
    b = end;
  }
  view.dispatch({ changes: { from: line.from + a, to: line.from + b }, userEvent: back ? 'delete.backward' : 'delete.forward', scrollIntoView: true });
  return true;
};
// Keep the nine-space Markdown prefix out of ordinary indentation.
const indentBody = inBody(indentMore);
const dedentBody = inBody((v) => {
  const { from, to } = v.state.selection.main, { doc } = v.state;
  for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++)
    if (/^[ \t]/.test(doc.line(n).text)) return indentLess(v);
  return false;
});
const bodyKeys = [
  // On an empty line Enter leads out of the body, but not out of code.
  { key: 'Enter', run: inBody((v) => (lineHere(v).trim() || inCode(v.state, v.state.selection.main.head)) && (openCode(v) || goOn(v) || insertNewlineAndIndent(v))) },
  // At the beginning of a line outline.js knows what to do.
  { key: 'Backspace', run: inBody((v) => plain(v) || (/[^\n]$/.test(v.state.sliceDoc(0, v.state.selection.main.from)) && v.state.selection.main.empty && deleteCharBackward(v))) },
  { key: 'ArrowLeft', run: inBody(left) },
  { key: 'Tab', run: indentBody, shift: dedentBody },
  { key: 'Mod-]', run: indentBody },
  { key: 'Mod-[', run: dedentBody },
];
// As in Notion, `[]` and a space begin a to-do.
function beginTodo({ state, dispatch }) {
  const { main } = state.selection,
    line = state.doc.lineAt(main.head);
  if (!main.empty || !/^\s*(?:[-*+] )?\[\]$/.test(line.text.slice(0, main.head - line.from)) || inCode(state, main.head)) return false;
  const at = line.from + /^\s*/.exec(line.text)[0].length;
  dispatch(state.update({ changes: { from: at, to: main.head, insert: '- [ ] ' }, selection: { anchor: at + 6 }, userEvent: 'input.type' }));
  return true;
}
const todo = (run) => EditorView.inputHandler.of((view, _from, _to, text) => !view.composing && text === ' ' && run(view));

// When a letter takes the place of words over several lines, browsers put the letters of a button or a formula that follows
// them into the text, and CodeMirror mends that only when it all took less than 50 ms.
const replacing = EditorView.domEventHandlers({
  beforeinput(e, view) {
    const { state } = view,
      { from, to } = state.selection.main;
    if (e.inputType !== 'insertText' || !e.data || state.doc.lineAt(from).to >= to) return false;
    view.dispatch(state.replaceSelection(e.data), { userEvent: 'input.type', scrollIntoView: true });
    return true;
  },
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
    this.view = new (this.hasAttribute('outline') && this.closest('.outlineBody, .inlineOutline') ? Sheets : EditorView)({ parent: this, state: this.view?.state || this.fresh(this.defaultValue) });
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
        outlined ? [] : [pasting, oneLine ? language(true) : journal],
        look,
        replacing,
        outlined || this.matches('#work,#learn,[id^="part-"]') ? canLink.of(true) : [],
        outlined ? [isOutline.of(true), outline] : [],
        afterMarks,
        history(),
        indentUnit.of('  '),
        EditorState.tabSize.of(4),
        EditorView.lineWrapping,
        placeholder(this.getAttribute('placeholder') || ''),
        EditorView.contentAttributes.of({ 'aria-label': this.getAttribute('aria-label') || '', spellcheck: 'true' }),
        EditorView.focusChangeEffect.of((_, on) => focused.of(on)),
        keymap.of([
          ...(outlined ? [
            { key: 'Mod-b', run: (view) => (format(view, 'strong', parser, true), true) },
            { key: 'Mod-i', run: (view) => format(view, 'italic', parser, true) },
            { key: 'Backspace', run: eraseStyled(true) },
            { key: 'Delete', run: eraseStyled(false) },
            ...bodyKeys, ...outlineKeys,
          ] : []),
          { key: 'Mod-b', run: wrap('**') },
          { key: 'Mod-i', run: wrap('*') },
          ...(oneLine || outlined
            ? []
            : [
                { key: 'Enter', run: openCode },
                { key: 'Enter', run: goOn },
                { key: 'Mod-Enter', run: (view) => check(view) || followPdf(view) },
                { key: 'Backspace', run: plain },
                { key: 'ArrowLeft', run: left },
                { key: 'Tab', run: inList(indentMore), shift: inList(indentLess) },
              ]),
          ...historyKeymap,
          // Enter in a one-line box belongs to the page.
          ...standardKeymap.filter((k) => !oneLine || k.key !== 'Enter'),
        ]),
        oneLine ? [] : todo(outlined ? inBody(beginTodo) : beginTodo),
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
          if (u.view instanceof Sheets && (u.docChanged || u.geometryChanged || u.viewportChanged || u.selectionSet)) u.view.place();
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
  set shapes(shapes) {
    number(this.view, shapes);
  }
  get numbering() {
    return numberInfo(this.view.state);
  }
  restart(n) {
    restart(this.view, n);
  }
  move(way) {
    move(way)(this.view);
  }
  split() {
    split(this.view);
  }
  history(back) {
    (back ? undo : redo)(this.view);
  }
  enter(at) {
    this.view.focus();
    this.view.dispatch({ selection: { anchor: Math.min(at, this.view.state.doc.length) }, scrollIntoView: true });
  }
  addLine(words, link) {
    addLine(this.view, words, link);
  }
  get selectionColor() {
    const { state } = this.view, { from, to } = state.selection.main;
    let color = '';
    state.field(look).shown.between(from, to, (a, b, mark) => {
      if (a <= from && b >= to && mark.spec.color) color = mark.spec.color;
    });
    return color;
  }
  format(kind) {
    return format(this.view, kind, parser, this.hasAttribute('outline'));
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
Object.assign(window, { outlineParts: lineParts, outlineLine: lineText, headingOf: ofHeading });
customElements.define('md-text', MarkdownText);
