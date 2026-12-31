// A table of contents that people write for themselves (app/web/outline.js). A line has a level, and its looks follow from
// that alone. The text is Markdown: `# ` for a topic, below it a numbered list, in that another one, and in that a list with
// dashes. These marks are never shown and no cursor comes into them. After its words a line can have a link to the page of a
// paper that they are from. Below any line there can be a body, whose lines begin with nine spaces: Markdown as in the
// journal, each run of such lines a text of its own.
import { EditorSelection, EditorState, StateEffect, StateField, findClusterBreak } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';

const lowest = 3,
  body = 4,
  bodyMark = ' '.repeat(9);
const mark = (level) => (level === body ? bodyMark : level ? '   '.repeat(level - 1) + (level < lowest ? '1. ' : '- ') : '# ');
const between = (n, from, to) => Math.max(from, Math.min(to, n));
const marked = /^(?:#{1,6}|([ \t]*)(?:\d+[.)]|[-*+]))(?: |$)/,
  linked = / ?\[[^[\]]*\]\(#pdf-[0-9a-f]{12}-\d+\)$/;
// The parts of a line. One from elsewhere can be indented otherwise or have no mark, and then no level.
export function lineParts(text) {
  const inBody = text.startsWith(bodyMark),
    m = !inBody && marked.exec(text),
    from = inBody ? bodyMark.length : m?.[0].length || 0,
    link = linked.exec(text.slice(from))?.[0] || '',
    to = text.length - link.length;
  return { level: inBody ? body : !m ? null : m[1] === undefined ? 0 : Math.min(lowest, 1 + Math.round(m[1].replace(/\t/g, '   ').length / 3)), from, to, words: text.slice(from, to), link: link.trim() };
}
export const lineText = (level, words, link = '') => mark(level) + words + (link && ' ' + link);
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
  constructor(text) {
    super();
    this.text = text;
  }
  eq(other) {
    return other.text === this.text;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'outNumber';
    el.textContent = this.text;
    return el;
  }
  // A click on it goes to the words.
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
// The numbers of a page go on from those of the pages before it: how many lines of each level there were.
const none = [0, 0, 0, 0];
export const numbering = StateEffect.define();
const before = StateField.define({
  create: () => none,
  update: (counts, tr) => tr.effects.reduce((was, e) => (e.is(numbering) ? e.value : was), counts),
});
function count(counts, level) {
  if (level === body) return;
  counts[level]++;
  counts.fill(0, level + 1);
}
export function countLines(text, from = none) {
  const counts = [...from];
  if (!text.split('\n').some((l) => lineParts(l).words.trim())) return counts; // an empty page is no new topic
  for (const l of text.split('\n')) count(counts, lineParts(l).level ?? 0);
  return counts;
}
export function number(view, counts) {
  if (view.state.field(before).join() !== counts.join()) view.dispatch({ effects: numbering.of(counts) });
}
// What a line gets beside the looks of its words, and what is to be read as Markdown: all levels together, and each body.
// A range of nothing at the beginning makes the parser count from there.
export function drawOutline(state) {
  const { doc } = state,
    found = [],
    levels = [{ from: 0, to: 0 }],
    texts = [{ ranges: levels }],
    counts = [...state.field(before)];
  let owner = 0, // the level that a body belongs to
    inBody = false;
  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i),
      { level, from, to, link } = lineParts(line.text),
      own = level ?? 0;
    count(counts, own);
    if (own !== body) owner = own;
    else if (!inBody) texts.push({ ranges: [{ from: 0, to: 0 }], owner, lead: from });
    inBody = own === body;
    const range = { from: line.from + (inBody ? from : 0), to: Math.min(line.to + 1, doc.length) };
    if (range.from < range.to) (inBody ? texts.at(-1).ranges : levels).push(range);
    const number = ['', counts[1] + '.', counts[2] + ')', '–'][own];
    found.push(Decoration.line({ class: `outLine out${own}${inBody ? ' in' + owner : ''}` }).range(line.from));
    if (from) found.push(Decoration.replace(number ? { widget: new Number(number) } : {}).range(line.from, line.from + from));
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
      if (lineParts(line.text).level === null) fixes.set(line.from, { from: line.from, to: line.from + /^\s*/.exec(line.text)[0].length, insert: mark(n > 1 ? levelAt(doc, n - 1) : 0) });
    }
  });
  return fixes.size ? [tr, { changes: [...fixes.values()], sequential: true }] : tr;
});
const inWords = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged && !tr.selection) return tr;
  const line = (pos) => {
      const at = tr.newDoc.lineAt(pos),
        { from, to } = lineParts(at.text);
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
      { from, words } = lineParts(line.text);
    if (own === body && was !== body) continue;
    const level = between(own + to - was, 0, to === body && n <= chosen ? body : lowest),
      signs = own === body && level !== body ? /^\s*(?:(?:[-*+]|\d+[.)]|#+)\s+)?/.exec(words)[0].length : 0;
    changes.push({ from: line.from, to: line.from + from + signs, insert: mark(level) });
  }
  return act(view, { changes });
}
const insideMarks = (state, begin, pos) => (state.sliceDoc(begin, pos).split('**').length - 1) % 2;
const lettersBefore = (state, pos) => {
  const { begin } = lineOf(state, pos);
  return pos > begin ? state.sliceDoc(begin, pos).replaceAll('**', '').length : 0;
};
// Makes the chosen words stand out, or those of the whole line when none are chosen, and takes that away again.
export function strong(view) {
  const { state } = view,
    { main } = state.selection,
    rows = [];
  if (levelOf(state) === body) return false; // there it is written as in the journal
  for (let n = state.doc.lineAt(main.from).number; n <= state.doc.lineAt(main.to).number; n++) {
    const { begin, end, words } = lineOf(state, state.doc.line(n).from),
      letters = [];
    let on = false;
    for (let i = 0; i < words.length; i++) {
      if (words.startsWith('**', i)) (on = !on), i++;
      else letters.push({ letter: words[i], on, chosen: main.empty || (begin + i >= main.from && begin + i < main.to) });
    }
    // Stars can be letters, as in x**2 or in code. Such a line stays as it is.
    if (!on && !/`[^`]*\*\*[^`]*`/.test(words)) rows.push({ from: begin, to: end, letters });
  }
  const chosen = rows.flatMap((r) => r.letters.filter((l) => l.chosen && l.letter.trim())),
    on = !chosen.every((l) => l.on);
  const changes = rows.map(({ from, to, letters }) => {
    let was = false,
      insert = '';
    for (const l of letters) {
      const now = l.chosen ? on : l.on;
      if (now !== was) insert += '**';
      insert += l.letter;
      was = now;
    }
    // Between stars and words there can be no space.
    insert = (insert + (was ? '**' : '')).replace(/\*\*(\s*)(.*?)(\s*)\*\*/g, (_, a, b, c) => a + (b && `**${b}**`) + c);
    return { from, to, insert };
  });
  // The same letters stay chosen, with their marks.
  const moved = state.update({ changes }).newDoc,
    place = (pos, last) => {
      const line = moved.line(state.doc.lineAt(pos).number),
        { from, to } = lineParts(line.text);
      let i = from;
      for (let left = lettersBefore(state, pos); i < to && (left || (last && line.text.startsWith('**', i))); ) {
        if (line.text.startsWith('**', i)) i += 2;
        else i++, left--;
      }
      return line.from + i;
    };
  return act(view, { changes, selection: { anchor: place(main.from, main.empty), head: place(main.to, true) } });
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
// Beside the cursor there can be the marks of words that stand out. They are not seen from outside, so the letter behind
// them goes, and they with the last one.
const letter = (way) => (view) => {
  const { state } = view,
    { main } = state.selection,
    { begin, line, level } = lineOf(state),
    at = way < 0 ? main.head - 2 : main.head,
    text = line.text,
    out = at - line.from;
  if (!main.empty || level === body || at < begin || !text.startsWith('**', out) || insideMarks(state, begin, main.head)) return false;
  let a = way < 0 ? findClusterBreak(text, out, false) : out + 2,
    b = way < 0 ? out : findClusterBreak(text, out + 2, true);
  if (text.startsWith('**', a - 2) && text.startsWith('**', b)) (a -= 2), (b += 2);
  return act(view, { changes: { from: line.from + a, to: line.from + b } }, 'delete.backward');
};
function back(view) {
  const { state } = view,
    { main } = state.selection,
    { line, words, link, level, begin } = lineOf(state);
  if (!main.empty || main.head !== begin) return letter(-1)(view);
  // A line of a body joins the one above it, and the first leaves the body.
  if (words && level && !(level === body && line.number > 1 && levelAt(state.doc, line.number - 1) === body)) return relevel(view, (l) => l - 1);
  if (line.number === 1) return words || state.doc.lines === 1 ? turn(view, -1, true) || true : act(view, { changes: { from: 0, to: line.to + 1 } }, 'delete.backward');
  const above = lineOf(state, line.from - 1),
    kept = above.link || (words && link);
  return act(view, { changes: { from: above.end, to: line.to, insert: words + (kept && ' ' + kept) }, selection: { anchor: above.end } }, 'input.delete');
}
// Asks the page to go on in the text before or after this one, or to join this one with that before it.
const turn = (view, way, join = false) => !view.dom.parentElement.dispatchEvent(new CustomEvent('turn', { detail: { way, join }, bubbles: true, cancelable: true }));
// From the first or the last row on the screen
const beyond = (way) => (view) => {
  const { main } = view.state.selection,
    row = (pos) => view.coordsAtPos(pos)?.top ?? NaN,
    { begin, end, line } = lineOf(view.state);
  if (!main.empty || line.number !== (way < 0 ? 1 : view.state.doc.lines) || Math.abs(row(main.head) - row(way < 0 ? begin : end)) > 4) return false;
  return turn(view, way);
};
// Between the last letter of a line and the first of the next one there are marks.
const across = (way, extend) => (view) => {
  const { state } = view,
    { main } = state.selection,
    { line, begin, end } = lineOf(state);
  if ((!extend && !main.empty) || main.head !== (way < 0 ? begin : end)) return false;
  if (line.number === (way < 0 ? 1 : state.doc.lines)) return !extend && turn(view, way);
  const to = way < 0 ? lineOf(state, line.from - 1).end : lineOf(state, line.to + 1).begin;
  return act(view, { selection: { anchor: extend ? main.anchor : to, head: to } }, 'select');
};
// Changes places with the item above or below, together with all that is in either.
const move = (way) => (view) => {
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
  copied = { given: inside ? plain : text, plain, text: first + text };
  return copied.given;
});
const paste = EditorView.domEventHandlers({
  paste(e, view) {
    const { state } = view,
      { main } = state.selection,
      inside = bodyAround(state),
      given = e.clipboardData.getData('text/plain'),
      raw = (given !== copied.given ? given : inside ? copied.plain : copied.text).split(/\r?\n/),
      rows = raw.filter((r) => r.trim() || r.startsWith(bodyMark));
    if (!rows.length) return true;
    if (inside) {
      while (raw.length && !raw.at(-1).trim()) raw.pop();
      act(view, state.replaceSelection(raw.join('\n' + bodyMark)), 'input.paste');
      return true;
    }
    const here = lineOf(state, main.from),
      last = lineOf(state, main.to),
      read = (row) => {
        const { level, words, link } = lineParts(row);
        return { level, words, link, ...(level === null && ofHeading(words.trim())) };
      },
      [first, ...more] = rows.map(read),
      whole = main.empty && !here.words && first.level !== null; // into an empty line they come with their own levels
    if (!more.length && !whole) {
      act(view, state.replaceSelection(here.words ? rows[0] : first.words), 'input.paste');
      return true;
    }
    // The page of the line stays with it, as after Enter, unless all its words are replaced.
    const all = main.from === here.begin && main.to === last.end && first.link,
      link = all || (linkToo(state, main.from, main.to) ? '' : last.link) || first.link,
      rest = state.sliceDoc(main.to, last.end),
      lines = [{ level: whole ? first.level : here.level, words: state.sliceDoc(here.begin, main.from) + first.words, link }, ...more],
      row = ({ level, words, link }) => lineText(level ?? here.level ?? 0, words, link),
      begin = lines.slice(0, -1).map((l) => row(l) + '\n').join(''),
      end = lines.at(-1);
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

export const outlineKeys = [
  { key: 'Mod-b', run: strong },
  { key: 'Enter', run: enter, shift: enter },
  { key: 'Backspace', run: back },
  { key: 'Delete', run: letter(1) },
  { key: 'Tab', run: (view) => relevel(view, (l) => l + 1), shift: (view) => relevel(view, (l) => l - 1) },
  { key: 'ArrowLeft', run: across(-1), shift: across(-1, true) },
  { key: 'ArrowRight', run: across(1), shift: across(1, true) },
  { key: 'ArrowUp', run: beyond(-1) },
  { key: 'ArrowDown', run: beyond(1) },
  { key: 'Alt-ArrowUp', run: move(-1) },
  { key: 'Alt-ArrowDown', run: move(1) },
];
export const outline = [before, inWords, whole, copy, paste];
export const levelOf = (state) => lineOf(state, state.selection.main.from).level ?? 0;
