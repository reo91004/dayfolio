// A table of contents that people write for themselves (app/web/outline.js). A line has a level, and its looks follow from
// that alone. The text is Markdown: `# ` for a topic, below it a numbered list, in that another one, and in that a list with
// dashes. These marks are never shown and no cursor comes into them. After its words a line can have a link to the page of a
// paper that they are from. Below any line there can be a body, whose lines begin with nine spaces: Markdown as in the
// journal, each run of such lines a text of its own.
import { EditorSelection, EditorState, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';

const lowest = 3,
  body = 4,
  bodyMark = ' '.repeat(9);
const mark = (level) => (level === body ? bodyMark : level ? '   '.repeat(level - 1) + (level < lowest ? '1. ' : '- ') : '# ');
const between = (n, from, to) => Math.max(from, Math.min(to, n));
const marked = /^(?:#{1,6}|([ \t]*)(?:\d+[.)]|[-*+]))(?: |$)/,
  linked = / ?\[[^[\]]*\]\(#pdf-[0-9a-f]{12}-\d+\)$/;
// The parts of a line. One from elsewhere can be indented otherwise or have no mark, and then no level.
export function lineParts(text) {
  if (text === '---') return { level: null, from: 0, to: 0, words: '', link: '', cut: true, start: 0 };
  const inBody = text.startsWith(bodyMark),
    m = !inBody && marked.exec(text),
    from = inBody ? bodyMark.length : m?.[0].length || 0,
    link = linked.exec(text.slice(from))?.[0] || '',
    to = text.length - link.length;
  const start = !inBody && m && /^\s*(\d{1,9})\)/.exec(text);
  return { start: start ? +start[1] : 0, level: inBody ? body : !m ? null : m[1] === undefined ? 0 : Math.min(lowest, 1 + Math.round(m[1].replace(/\t/g, '   ').length / 3)), from, to, words: text.slice(from, to), link: link.trim() };
}
export const lineText = (level, words, link = '', start = 0) => (start && level > 0 && level < body ? '   '.repeat(level - 1) + start + ') ' : mark(level)) + words + (link && ' ' + link);
// A heading of a paper says its level by its number, which the outline has no use for.
const numbered = /^((?:\d{1,2}|[A-Z](?=\.\d))(?:\.\d{1,2}){0,3})[.)]?\s+(?=\p{Lu}|[\uac00-\ud7a3])/u;
export function ofHeading(text) {
  const m = numbered.exec(text);
  return m ? { level: Math.min(lowest, m[1].split('.').length - 1), words: text.slice(m[0].length) } : { level: null, words: text };
}

const lineOf = (state, pos = state.selection.main.head) => {
  const line = state.doc.lineAt(pos),
    parts = lineParts(line.text);
  return { ...parts, line, begin: line.from + parts.from, end: line.from + parts.to };
};
const levelAt = (doc, number) => lineParts(doc.line(number).text).level ?? 0;
// The last of the lines that follow one and belong to it
function family(doc, number) {
  let last = number;
  while (last < doc.lines && levelAt(doc, last + 1) > levelAt(doc, number)) last++;
  return last;
}
// The body that all of the selection is in: where it begins, and its text without the marks
export function bodyAround(state) {
  const { doc } = state,
    { main } = state.selection,
    { line, end } = lineOf(state);
  let a = doc.lineAt(main.from).number,
    b = doc.lineAt(main.to).number;
  for (let n = a; n <= b; n++) if (levelAt(doc, n) !== body) return null;
  while (a > 1 && levelAt(doc, a - 1) === body) a--;
  while (b < doc.lines && levelAt(doc, b + 1) === body) b++;
  return {
    from: doc.line(a).from,
    first: a,
    text: bare('\n' + doc.sliceString(doc.line(a).from, doc.line(b).to)).slice(1),
    mark: bodyMark,
    // At the end of the line with the cursor: the link to the page of a paper, with the space before it
    end,
    link: doc.sliceString(end, line.to),
  };
}
export const bare = (text) => text.replaceAll('\n' + bodyMark, '\n');
const act = (view, spec, userEvent = 'input') => (view.dispatch({ ...spec, userEvent, scrollIntoView: true }), true);

class Number extends WidgetType {
  constructor(text, circled = false) {
    super();
    this.text = text;
    this.circled = circled;
  }
  eq(other) {
    return other.text === this.text && other.circled === this.circled;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'outNumber' + (this.circled ? ' circled' : '');
    el.textContent = this.text;
    return el;
  }
  // The outline opens its number menu at this line.
  ignoreEvent() {
    return false;
  }
}
class Source extends WidgetType {
  constructor(link) {
    super();
    this.link = link;
  }
  eq(other) {
    return other.link === this.link;
  }
  toDOM() {
    const el = document.createElement('button');
    [, el.textContent, el.dataset.page] = /^\[(.*)\]\((.*)\)$/.exec(this.link);
    el.className = 'outSource';
    el.type = 'button';
    el.tabIndex = -1;
    return el;
  }
  ignoreEvent() {
    return true;
  }
}
// Number shapes are common to all outlines; a closing parenthesis stores a local restart.
const none = [0, 0, 0, 0], defaults = ['없음', '1.', '1)', '–'];
export const numbering = StateEffect.define();
const before = StateField.define({
  create: () => defaults,
  update: (shapes, tr) => tr.effects.reduce((was, e) => (e.is(numbering) ? e.value : was), shapes),
});
function count(counts, level, start = 0) {
  if (level === body || level === null) return;
  counts[level] = start || counts[level] + 1;
  counts.fill(0, level + 1);
}
export function number(view, shapes) {
  if (view.state.field(before).join() !== shapes.join()) view.dispatch({ effects: numbering.of(shapes) });
}
function alphabet(n, letters) {
  let out = '';
  for (; n > 0; n = Math.floor((n - 1) / letters.length)) out = letters[(n - 1) % letters.length] + out;
  return out;
}
function roman(n) {
  let out = '';
  for (const [value, letters] of [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]) {
    out += letters.repeat(Math.floor(n / value));
    n %= value;
  }
  return out;
}
function label(shape, n, ancestors) {
  if (shape === '없음') return '';
  if (shape === '–' || shape === '•') return shape;
  if (shape === '1.1') return [...ancestors, n].join('.');
  if (shape === '①') return String(n);
  if (shape === '(1)') return `(${n})`;
  if (shape.startsWith('Ⅰ') && n > 9999) return n + '.';
  const value = shape.startsWith('가') ? alphabet(n, '가나다라마바사아자차카타파하') : shape.startsWith('A') ? alphabet(n, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') : shape.startsWith('a') ? alphabet(n, 'abcdefghijklmnopqrstuvwxyz') : shape.startsWith('Ⅰ') ? roman(n) : n;
  return value + (shape.endsWith(')') ? ')' : '.');
}
function rows(state) {
  const counts = [...none], parents = [], result = [], shapes = state.field(before);
  let owner = 0;
  for (let i = 1; i <= state.doc.lines; i++) {
    const line = state.doc.line(i), p = lineParts(line.text), own = p.level ?? 0;
    if (p.cut) { result.push({ line, ...p }); continue; }
    if (own !== body) {
      while (parents.length && parents.at(-1).level >= own) parents.pop();
      count(counts, own, p.start);
      owner = own;
    }
    const ancestors = parents.filter((p) => !['없음', '–', '•'].includes(shapes[p.level])).map((p) => p.n),
      depth = own === body ? owner + 1 : own,
      text = own === body ? '' : label(shapes[own], counts[own], ancestors);
    result.push({ line, ...p, own, owner, depth, text, circled: shapes[own] === '①' });
    if (own !== body) parents.push({ level: own, n: counts[own] });
  }
  return result;
}
export function numberInfo(state) {
  const n = state.doc.lineAt(state.selection.main.head).number,
    row = rows(state)[n - 1];
  return { start: row.start || 0, current: row.text || '' };
}
export function restart(view, n) {
  const { line, level, from } = lineOf(view.state);
  if (level === null || level === 0 || level === body) return false;
  return act(view, { changes: { from: line.from, to: line.from + from, insert: lineText(level, '', '', n) } });
}
// Bodies are parsed separately; breaks are structural rows with no Markdown content.
export function drawOutline(state) {
  const { doc } = state, found = [], levels = [{ from: 0, to: 0 }], texts = [{ ranges: levels }];
  let inBody = false;
  for (const { line, from, to, link, cut, own, owner, depth, text, circled } of rows(state)) {
    if (cut) {
      found.push(Decoration.line({ class: 'outCut', attributes: { 'aria-label': '나누기' } }).range(line.from));
      found.push(Decoration.replace({}).range(line.from, line.to));
      inBody = false;
      continue;
    }
    if (own === body && !inBody) texts.push({ ranges: [{ from: 0, to: 0 }], owner, lead: from });
    inBody = own === body;
    const range = { from: line.from + (inBody ? from : 0), to: Math.min(line.to + 1, doc.length) };
    if (range.from < range.to) (inBody ? texts.at(-1).ranges : levels).push(range);
    found.push(Decoration.line({ class: `outLine out${own}${inBody ? ' in' + owner : ''}`, attributes: { style: `--out-depth:${depth};--number-space:${text ? `max(min(var(--indent, 24px), 24px), ${0.62 * text.length + 0.35}em)` : '0px'}` } }).range(line.from));
    if (from) found.push(Decoration.replace(text ? { widget: new Number(text, circled) } : {}).range(line.from, line.from + from));
    if (link) found.push(Decoration.replace({ widget: new Source(link) }).range(line.from + to, line.to));
  }
  return { found, texts };
}

// The page of a line goes when its words are deleted, or when they are replaced together with lines before them.
function linkToo(state, from, to, deleted) {
  const a = lineOf(state, from),
    b = lineOf(state, to);
  return !!b.link && to > from && from <= a.begin && to === b.end && (deleted || b.line.from > a.line.from);
}
// Every line has a mark, whatever was pasted or deleted, and none is left between words when two lines become one.
const whole = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.isUserEvent('undo') || tr.isUserEvent('redo')) return tr;
  const doc = tr.newDoc,
    deleted = tr.isUserEvent('delete'),
    fixes = new Map();
  tr.changes.iterChanges((from, to, begin, end) => {
    const next = tr.startState.doc.lineAt(to);
    if (to > from && to === next.from && doc.lineAt(end).from < end && !tr.isUserEvent('input')) fixes.set(end, { from: end, to: end + lineParts(next.text).from });
    if ((deleted || tr.isUserEvent('input')) && linkToo(tr.startState, from, to, deleted)) fixes.set(end, { from: end, to: end + next.to - to });
    for (let n = doc.lineAt(begin).number; n <= doc.lineAt(end).number; n++) {
      const line = doc.line(n);
      if (!lineParts(line.text).cut && lineParts(line.text).level === null) fixes.set(line.from, { from: line.from, to: line.from + /^\s*/.exec(line.text)[0].length, insert: mark(n > 1 ? levelAt(doc, n - 1) : 0) });
    }
  });
  return fixes.size ? [tr, { changes: [...fixes.values()], sequential: true }] : tr;
});
const inWords = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged && !tr.selection) return tr;
  const line = (pos) => {
      const at = tr.newDoc.lineAt(pos),
        { from, to, cut } = lineParts(at.text);
      if (cut) {
        let n = at.number;
        while (n < tr.newDoc.lines && lineParts(tr.newDoc.line(n).text).cut) n++;
        if (lineParts(tr.newDoc.line(n).text).cut) {
          n = at.number;
          while (n > 1 && lineParts(tr.newDoc.line(n).text).cut) n--;
        }
        const next = tr.newDoc.line(n), p = lineParts(next.text);
        return next.from + (n > at.number ? p.from : p.to);
      }
      return between(pos, at.from + from, at.from + to);
    },
    was = tr.newSelection,
    now = EditorSelection.create(
      was.ranges.map((r) => (r.empty ? EditorSelection.cursor(line(r.head), r.assoc) : EditorSelection.range(line(r.anchor), line(r.head)))),
      was.mainIndex,
    );
  return now.eq(was) ? tr : [tr, { selection: now, sequential: true }];
});

// Gives the chosen lines and all below them another level. next tells it from that of the first. A body stays with its line,
// and only what is chosen itself becomes one or leaves it.
export function relevel(view, next) {
  const { doc, selection } = view.state,
    first = doc.lineAt(selection.main.from).number,
    chosen = doc.lineAt(selection.main.to).number,
    last = family(doc, chosen),
    was = levelAt(doc, first),
    to = between(next(was), 0, body),
    changes = [];
  for (let n = first; to !== was && n <= last; n++) {
    const line = doc.line(n),
      own = levelAt(doc, n),
      { from, words, cut, start } = lineParts(line.text);
    if (cut) continue;
    if (own === body && was !== body) continue;
    const level = between(own + to - was, 0, to === body && n <= chosen ? body : lowest),
      signs = own === body && level !== body ? /^\s*(?:(?:[-*+]|\d+[.)]|#+)\s+)?/.exec(words)[0].length : 0;
    changes.push({ from: line.from, to: line.from + from + signs, insert: lineText(level, '', '', start) });
  }
  return act(view, { changes });
}
// The level of the line that a body is below
function ownerOf(doc, n) {
  while (n > 0 && levelAt(doc, n) === body) n--;
  return n && levelAt(doc, n);
}
function enter(view) {
  const { state } = view,
    { main } = state.selection,
    { doc } = state,
    a = lineOf(state, main.from),
    b = lineOf(state, main.to);
  if (main.empty && !a.words.trim() && a.level) return relevel(view, (l) => (l === body ? Math.max(1, ownerOf(doc, a.line.number)) : l - 1));
  if (main.empty && a.words && main.head === a.begin) return act(view, { changes: { from: a.line.from, insert: mark(a.level) + '\n' } });
  const rest = state.sliceDoc(main.to, b.end),
    below = b.line.number < doc.lines ? levelAt(doc, b.line.number + 1) : 0,
    // Below a topic, or an item with a body or others in it, the new line is the first of those.
    level = below === body && !rest ? body : a.level && (rest || below <= a.level) ? a.level : Math.min(lowest, a.level + 1),
    next = '\n' + mark(level);
  return act(view, {
    changes: [
      { from: main.from, to: b.end },
      { from: b.line.to, insert: next + rest },
    ],
    selection: { anchor: b.line.to - (b.end - main.from) + next.length },
  });
}
function back(view) {
  const { state } = view,
    { main } = state.selection,
    { line, words, link, level, begin } = lineOf(state);
  if (!main.empty || main.head !== begin) return false;
  // The first Backspace takes the number, the next joins the lines.
  if (level !== body && level !== null) return act(view, { changes: { from: line.from, to: begin, insert: bodyMark } }, 'delete.backward');
  if (line.number === 1) return words || state.doc.lines === 1 ? true : act(view, { changes: { from: 0, to: line.to + 1 } }, 'delete.backward');
  const above = lineOf(state, line.from - 1);
  if (above.cut) return act(view, { changes: { from: above.line.from, to: line.from } }, 'delete.backward');
  const kept = above.link || (words && link);
  return act(view, { changes: { from: above.end, to: line.to, insert: words + (kept && ' ' + kept) }, selection: { anchor: above.end } }, 'input.delete');
}
function forward(view) {
  const { state } = view, { line, end } = lineOf(state);
  if (state.selection.main.empty && state.selection.main.head === end && line.number < state.doc.lines) {
    const next = state.doc.line(line.number + 1);
    if (lineParts(next.text).cut) return act(view, { changes: { from: line.to, to: next.to } }, 'delete.forward');
  }
  return false;
}
// Between the last letter of a line and the first of the next one there are marks.
const across = (way, extend) => (view) => {
  const { state } = view,
    { main } = state.selection,
    { line, begin, end } = lineOf(state);
  if ((!extend && !main.empty) || main.head !== (way < 0 ? begin : end)) return false;
  if (line.number === (way < 0 ? 1 : state.doc.lines)) return false;
  let n = line.number + way;
  while (n > 0 && n <= state.doc.lines && lineParts(state.doc.line(n).text).cut) n += way;
  if (n < 1 || n > state.doc.lines) return true;
  const other = lineOf(state, state.doc.line(n).from), to = way < 0 ? other.end : other.begin;
  return act(view, { selection: { anchor: extend ? main.anchor : to, head: to } }, 'select');
};
// Changes places with the item above or below, together with all that is in either.
export const move = (way) => (view) => {
  const { doc, selection } = view.state,
    first = doc.lineAt(selection.main.from).number,
    last = family(doc, doc.lineAt(selection.main.to).number),
    level = levelAt(doc, first);
  if (way < 0 ? first === 1 : last === doc.lines) return true;
  let from = first,
    to = last;
  if (way < 0) do from--; while (from > 1 && levelAt(doc, from) > level);
  else to = levelAt(doc, last + 1) < level ? last + 1 : family(doc, last + 1);
  const text = (a, b) => doc.sliceString(doc.line(a).from, doc.line(b).to),
    mine = text(first, last),
    other = way < 0 ? text(from, first - 1) : text(last + 1, to),
    by = way * (other.length + 1);
  return act(view, {
    changes: { from: doc.line(from).from, to: doc.line(to).to, insert: way < 0 ? mine + '\n' + other : other + '\n' + mine },
    selection: { anchor: selection.main.anchor + by, head: selection.main.head + by },
  });
};
// What was copied last from an outline: as others get it, without the marks of a body, and as it is here.
let copied = {};
const copy = EditorView.clipboardOutputFilter.of((text, state) => {
  const inside = bodyAround(state),
    chosen = !state.selection.main.empty, // or else it is the whole line, with its mark
    plain = chosen ? bare(text) : bare('\n' + text).slice(1),
    first = inside && chosen && /\n|^ {9}/.test(text) ? bodyMark : '';
  const at = lineOf(state, state.selection.main.from),
    prefix = chosen && !inside && state.selection.main.from === at.begin ? at.line.text.slice(0, at.from) : '',
    stored = prefix + first + text;
  copied = { given: inside ? plain : prefix + text, plain, text: stored };
  return copied.given;
});
// Block Markdown uses the same body parser as the journal; ordinary list markers remain outline levels.
const markdownBlock = (text) => /^\s*(?:#{2,6}(?:\s|$)|>(?:\s|$)|(?:[-*+]\s+)?\[(?: |x|X)?\](?:\s|$)|`{3,}|~{3,}|\|)/.test(text) || /^[^`$\n]*\s\|(?:\s|$)/.test(text) || /^\s*:?-{3,}:?\s*\|/.test(text);
function markdownRows(raw) {
  const table = raw.some((row) => /^\s*\|?\s*:?-{3,}:?\s*\|/.test(row));
  let fence = null;
  return raw.map((row) => {
    const edge = /^\s*(`{3,}|~{3,})/.exec(row), inFence = !!fence;
    if (edge) {
      if (!fence) fence = edge[1];
      else if (edge[1][0] === fence[0] && edge[1].length >= fence.length) fence = null;
    }
    return inFence || edge || markdownBlock(row) || (table && row.includes('|')) || !row.trim() ? bodyMark + row : row;
  });
}
const paste = EditorView.domEventHandlers({
  paste(e, view) {
    const { state } = view,
      { main } = state.selection,
      inside = bodyAround(state),
      given = e.clipboardData.getData('text/plain'),
      raw = (given !== copied.given ? given : inside ? copied.plain : copied.text).split(/\r?\n/),
      rows = given !== copied.given && raw.some(markdownBlock) ? markdownRows(raw) : raw.filter((r) => r.trim() || r.startsWith(bodyMark));
    if (!rows.length) return true;
    if (inside) {
      if (!given.trim()) return true;
      act(view, state.replaceSelection(raw.join('\n' + bodyMark)), 'input.paste');
      return true;
    }
    const here = lineOf(state, main.from),
      last = lineOf(state, main.to),
      read = (row) => {
        const { level, words, link, cut, start } = lineParts(row);
        return { level, words, link, cut, start, ...(!cut && level === null && ofHeading(words.trim())) };
      },
      [first, ...more] = rows.map(read),
      whole = main.empty && !here.words && (first.level !== null || first.cut); // into an empty line they come with their own levels
    if (!more.length && !whole) {
      act(view, state.replaceSelection(here.words ? rows[0] : first.words), 'input.paste');
      return true;
    }
    // The page of the line stays with it, as after Enter, unless all its words are replaced.
    const all = main.from === here.begin && main.to === last.end && first.link,
      link = all || (linkToo(state, main.from, main.to) ? '' : last.link) || first.link,
      rest = state.sliceDoc(main.to, last.end),
      lines = [{ cut: whole && first.cut, start: whole ? first.start : here.start, level: whole ? first.level : here.level, words: state.sliceDoc(here.begin, main.from) + first.words, link }, ...more],
      row = ({ level, words, link, cut, start }) => cut ? '---' : lineText(level ?? here.level ?? 0, words, link, start),
      begin = lines.slice(0, -1).map((l) => row(l) + '\n').join(''),
      end = lines.at(-1);
    if (end.cut) {
      const insert = lines.map(row).join('\n') + '\n' + lineText(here.level ?? 0, rest, last.link);
      act(view, { changes: { from: here.line.from, to: last.line.to, insert }, selection: { anchor: here.line.from + insert.length - rest.length - (last.link ? last.link.length + 1 : 0) } }, 'input.paste');
      return true;
    }
    act(
      view,
      {
        changes: { from: here.line.from, to: last.line.to, insert: begin + row({ ...end, words: end.words + rest }) },
        selection: { anchor: here.line.from + begin.length + row({ ...end, link: '' }).length },
      },
      'input.paste',
    );
    return true;
  },
});
// Puts words from a paper below the line of the cursor, or into that line when it is empty.
export function addLine(view, text, link) {
  const { line, level, words } = lineOf(view.state),
    { level: own, words: said } = ofHeading(text),
    row = lineText(own ?? (words && !level ? 1 : (level ?? 1)), said, link),
    from = words ? line.to : line.from;
  act(view, { changes: { from, to: line.to, insert: (words ? '\n' : '') + row }, selection: { anchor: from + (words ? 1 : 0) + row.length } });
}

const typed = EditorView.inputHandler.of((view, from, to, text, insert) => {
  if (view.composing || from !== to) return false;
  const { state } = view, here = lineOf(state, from);
  if (here.cut || here.level === body || from < here.begin) return false;
  // A lone # or - is itself a valid mark. Keep it in the words until the following space identifies the command.
  if (!here.line.length && (text === '#' || text === '-'))
    return act(view, { changes: { from, insert: mark(0) + text }, selection: { anchor: from + 3 } }, 'input.type');
  const written = state.sliceDoc(here.begin, from) + text;
  if (markdownBlock(written) && (/\s$/.test(written) || (/^\s*(?:`{3,}|~{3,}|\|)/.test(written) || /\|$/.test(written)))) {
    view.dispatch(insert());
    const now = lineOf(view.state), task = /^(?:[-*+]\s+)?\[(?: |x|X)?\]\s$/.test(written);
    const prefix = task ? '- [' + (/\[[xX]\]/.test(written) ? 'x' : ' ') + '] ' : '';
    view.dispatch({ changes: { from: now.line.from, to: now.begin + (task ? written.length : 0), insert: bodyMark + prefix }, annotations: isolateHistory.of('full'), userEvent: 'input.outline' });
    return true;
  }
  if (text !== ' ' || /\s/.test(state.sliceDoc(here.begin, from))) return false;
  const token = state.sliceDoc(here.begin, from), shapes = state.field(before);
  let level = token === '1.' ? 1 : token === '1)' ? 2 : token === '-' ? 3 : token === '#' ? 0 : null;
  if (level === null) {
    const matches = shapes.flatMap((shape, i) => {
      const first = shape === '①' ? '①' : label(shape, 1, []);
      return first && token === first ? [i] : [];
    });
    level = matches.length === 1 ? matches[0] : matches.includes(here.level) ? here.level : null;
  }
  if (level === null) return false;
  view.dispatch(insert());
  view.dispatch({ changes: { from: here.line.from, to: from + 1, insert: mark(level) }, annotations: isolateHistory.of('full'), userEvent: 'input.outline' });
  return true;
});

export function split(view) {
  const { state } = view, { head } = state.selection.main,
    { line, level, begin, end } = lineOf(state);
  // CodeMirror otherwise infers the redo cursor from the change and can put it inside the hidden break.
  const cut = (spec) => {
    act(view, spec, 'input.split');
    view.dispatch({ selection: view.state.selection });
    return true;
  };
  // At a line boundary keep the entire line, including its start number and source.
  if (head === begin) return cut({ changes: { from: line.from, insert: '---\n' }, selection: { anchor: head + 4 } });
  if (head === end && line.to < state.doc.length)
    return cut({ changes: { from: line.to, insert: '\n---' }, selection: { anchor: line.to + 5 } });
  const prefix = '\n---\n' + mark(head === end ? 0 : level),
    insert = state.sliceDoc(end, line.to) + prefix + state.sliceDoc(head, end);
  return cut({ changes: { from: head, to: line.to, insert }, selection: { anchor: head + line.to - end + prefix.length } });
}

const deeper = (view) => relevel(view, (l) => l + 1);
const shallower = (view) => relevel(view, (l) => l - 1);
export const outlineKeys = [
  { key: 'Mod-Enter', run: split },
  { key: 'Ctrl-Enter', run: split },
  { key: 'Enter', run: enter, shift: enter },
  { key: 'Backspace', run: back },
  { key: 'Delete', run: forward },
  { key: 'Tab', run: deeper, shift: shallower },
  { key: 'Mod-]', run: deeper },
  { key: 'Mod-[', run: shallower },
  { key: 'ArrowLeft', run: across(-1), shift: across(-1, true) },
  { key: 'ArrowRight', run: across(1), shift: across(1, true) },
  { key: 'Alt-ArrowUp', run: move(-1) },
  { key: 'Alt-ArrowDown', run: move(1) },
];
export const outline = [before, inWords, whole, copy, paste, typed];
export const levelOf = (state) => lineOf(state, state.selection.main.from).level ?? 0;
