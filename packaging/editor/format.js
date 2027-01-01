import { EditorSelection } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { lineParts } from './outline.js';

// Only the saved, six-digit colour syntax is HTML; all other tags remain plain text.
export const colors = {
  defineNodes: ['Font', 'FontMark'],
  parseInline: [{
    name: 'Font',
    before: 'HTMLTag',
    parse(cx, next, at) {
      if (next !== 60) return -1;
      const source = cx.slice(at, cx.end), open = /^<font color="#[0-9a-f]{6}">/i.exec(source);
      if (!open) return -1;
      let depth = 1, close;
      const tags = /<font color="#[0-9a-f]{6}">|<\/font>/gi;
      tags.lastIndex = open[0].length;
      for (let tag; (tag = tags.exec(source)); ) {
        depth += tag[0][1] === '/' ? -1 : 1;
        if (!depth) { close = tag.index; break; }
      }
      if (close === undefined) return -1;
      const begin = at + open[0].length, end = at + close;
      return cx.addElement(cx.elt('Font', at, end + 7, [
        cx.elt('FontMark', at, begin),
        ...cx.parser.parseInline(cx.slice(begin, end), begin),
        cx.elt('FontMark', end, end + 7),
      ]));
    },
  }],
};

// Keep link destinations, code and structural syntax intact while changing visible characters.
function letters(source, parser, offset, selection) {
  const out = [];
  const emit = (from, to, style, protectedText = false, keepStyle = false) => {
    for (let i = from; i < to; i++) out.push({ text: source[i], from: offset + i, to: offset + i + 1,
      style: protectedText && !keepStyle ? null : style,
      chosen: !protectedText && (selection.empty || (offset + i >= selection.from && offset + i < selection.to)),
    });
  };
  function visit(node, style) {
    const name = node.name;
    if (/^(EmphasisMark|FontMark)$/.test(name)) return;
    if (/^(WikiLink|LinkMark|URL|InlineCode|Image|Math|Escape|CodeMark|ListMark|HeaderMark|QuoteMark|TaskMarker|TableDelimiter|HorizontalRule|FencedCode)$/.test(name)) {
      emit(node.from, node.to, style, true, /^(InlineCode|Image|Math|Escape)$/.test(name));
      return;
    }
    if (name === 'StrongEmphasis') style = { ...style, strong: true };
    if (name === 'Emphasis') style = { ...style, italic: true };
    if (name === 'Font') style = { ...style, color: /^<font color="(#[0-9a-f]{6})">/i.exec(source.slice(node.from))[1].toLowerCase() };
    let at = node.from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      emit(at, child.from, style);
      visit(child, style);
      at = child.to;
    }
    emit(at, node.to, style);
  }
  visit(parser.parse(source).topNode, {});
  return out;
}

const marks = (style) => !style ? [] : [
  ...(style.strong ? ['**'] : []),
  ...(style.italic ? ['*'] : []),
  ...(style.color ? [`<font color="${style.color}">`] : []),
];
const close = (mark) => mark.startsWith('<') ? '</font>' : mark;

export function format(view, kind, parser, outlined = false) {
  if (!['strong', 'italic', 'clear'].includes(kind) && !/^#[0-9a-f]{6}$/i.test(kind)) return false;
  const { state } = view, { main } = state.selection, rows = [];
  if (main.empty && kind !== 'strong') return false;
  for (let n = state.doc.lineAt(main.from).number; n <= state.doc.lineAt(main.to).number; n++) {
    const line = state.doc.line(n), parts = outlined ? lineParts(line.text) : { from: 0, to: line.length };
    if (!main.empty && line.from === main.to) break;
    // Body Markdown keeps its own heading, list, quote and task prefixes outside the formatting.
    const prefix = /^(?:[ \t]*>[ \t]*)*(?:[ \t]*(?:#{1,6}|[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/.exec(line.text.slice(parts.from, parts.to))[0].length;
    const from = line.from + parts.from + prefix, to = line.from + parts.to;
    if (from >= to || /^\s*(?:---+|```|~~~)/.test(line.text.slice(parts.from, parts.to))) continue;
    const content = letters(state.sliceDoc(from, to), parser, from, main);
    // Literal stars such as x**2 must not become half of an emphasis pair.
    if (kind === 'strong' && content.some((l, i) => l.text === '*' && content[i + 1]?.text === '*')) continue;
    rows.push({ from, to, letters: content });
  }
  const chosen = rows.flatMap((row) => row.letters.filter((letter) => letter.chosen && letter.text.trim()));
  if (!chosen.length) return false;
  const color = kind.startsWith('#') && kind.toLowerCase(),
    enabled = !chosen.every((letter) => color ? letter.style.color === color : letter.style[kind]);
  const changes = [];
  let delta = 0;
  const positions = [];
  for (const row of rows) {
    let insert = '', active = [];
    for (const letter of row.letters) {
      let style = letter.style;
      if (letter.chosen) {
        style = kind === 'clear' ? {} : { ...style, ...(color ? { color: enabled ? color : null } : { [kind]: enabled }) };
      }
      letter.nextStyle = style;
    }
    // Markdown emphasis cannot start or end with whitespace.
    for (const key of ['strong', 'italic']) {
      for (let a = 0; a < row.letters.length; ) {
        if (!row.letters[a].nextStyle?.[key]) { a++; continue; }
        let b = a + 1;
        while (b < row.letters.length && row.letters[b].nextStyle?.[key]) b++;
        let first = a, last = b;
        while (first < last && !row.letters[first].text.trim()) { row.letters[first].nextStyle = { ...row.letters[first].nextStyle, [key]: false }; first++; }
        while (last > first && !row.letters[last - 1].text.trim()) { last--; row.letters[last].nextStyle = { ...row.letters[last].nextStyle, [key]: false }; }
        a = b;
      }
    }
    for (const letter of row.letters) {
      const next = marks(letter.nextStyle);
      let same = 0;
      while (same < active.length && active[same] === next[same]) same++;
      for (let i = active.length - 1; i >= same; i--) insert += close(active[i]);
      insert += next.slice(same).join('');
      const begin = row.from + delta + insert.length;
      insert += letter.text;
      positions.push({ from: letter.from, to: letter.to, begin, end: row.from + delta + insert.length });
      active = next;
    }
    insert += active.reverse().map(close).join('');
    changes.push({ from: row.from, to: row.to, insert });
    delta += insert.length - (row.to - row.from);
  }
  const changeSet = state.changes(changes);
  const mapped = (pos, end) => {
    const row = rows.find((r) => pos >= r.from && pos <= r.to);
    const letter = row && (end ? positions.findLast((p) => p.to <= pos && p.from >= row.from) : positions.find((p) => p.from >= pos && p.to <= row.to));
    return letter
      ? (end ? letter.end : letter.begin) : changeSet.mapPos(pos, end ? -1 : 1);
  };
  const anchor = mapped(main.anchor, !main.empty && main.anchor === main.to);
  const head = main.empty ? anchor : mapped(main.head, main.head === main.to);
  view.dispatch({ changes: changeSet, selection: EditorSelection.single(anchor, head),
    annotations: isolateHistory.of('full'), userEvent: 'input.format', scrollIntoView: true });
  return true;
}
