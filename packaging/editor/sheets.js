// A text that flows over sheets of paper, down one column and into the next. To CodeMirror it is one long column. Each line
// is only moved from there to its place, by a rule for all lines from the first one of a column on.
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

const between = (n, from, to) => Math.max(from, Math.min(to, n));
export class Sheets extends EditorView {
  constructor(config) {
    super(config);
    this.places = document.createElement('style');
    this.back = document.createElement('div');
    this.back.className = 'sheets';
    this.dom.prepend(this.places, this.back);
    this.dom.parentNode.dataset.flow = this.name = Math.random().toString(36).slice(2);
    this.all();
  }
  setState(state) {
    super.setState(state);
    if (this.places) this.all();
  }
  // Every line is there, as the browser has to know how high each one is, and no place on the screen says which are seen.
  all() {
    const v = this.viewState,
      end = () => this.state.doc.length;
    v.getViewport = () => ({ from: 0, to: end() });
    v.viewportIsAppropriate = ({ from, to }) => from === 0 && to === end();
    v.scrollAnchorAt = () => ({ from: 0, top: 0 });
    Object.defineProperty(v, 'docHeight', { get: () => Infinity });
    this.requestMeasure();
  }
  flow(shape) {
    this.shape = shape;
    this.dom.style.setProperty('--wide', shape.wide + 'px');
    this.dom.style.setProperty('--top', shape.pad + 'px');
    this.place();
  }
  place() {
    if (!this.shape) return;
    const { wide, high, columns, gap, pad, apart } = this.shape,
      lines = [...this.contentDOM.children],
      rows = lines.map((l) => l.getBoundingClientRect().height),
      cuts = [];
    let sheet = 0,
      column = 0,
      y = 0,
      flow = 0,
      most = high;
    const tops = [0],
      go = (i) => {
        if (++column === columns) {
          column = 0;
          sheet++;
          tops.push(tops.at(-1) + most + 2 * pad + apart);
          most = high;
        }
        y = 0;
        cuts.push([i, sheet, column, flow]);
      };
    cuts.push([0, 0, 0, 0]);
    rows.forEach((h, i) => {
      if (lines[i].classList.contains('outCut')) return (flow += h), go(i + 1);
      if (y && y + h > high + 1) go(i);
      y += h;
      most = Math.max(most, y);
      flow += h;
    });
    const css = cuts.map(([i, s, c, f]) => `[data-flow='${this.name}'] .cm-content>:nth-child(n+${i + 1}){left:${pad + c * (wide + gap)}px;top:${Math.round((tops[s] + pad - f) * 100) / 100}px}`).join('\n');
    const size = `${tops.at(-1) + most + 2 * pad}px`;
    if (this.places.textContent !== css) this.places.textContent = css;
    if (this.dom.style.height !== size) this.dom.style.height = size;
    const sheets = tops.map((t, i) => `<div style="top:${t}px;height:${(i < tops.length - 1 ? tops[i + 1] - apart : parseFloat(size)) - t}px"></div>`).join('');
    if (this.back.shows !== sheets) this.back.innerHTML = this.back.shows = sheets;
  }
  // The line at a place, or the next one to it
  lineNear(x, y) {
    let best,
      least = Infinity;
    for (const l of this.contentDOM.children) {
      const r = l.getBoundingClientRect(),
        dx = Math.max(r.left - x, 0, x - r.right),
        dy = Math.max(r.top - y, 0, y - r.bottom),
        far = dx * 3 + dy;
      if (r.height && far < least) (best = l), (least = far);
      if (!far && r.height) break;
    }
    return best;
  }
  posAndSideAtCoords({ x, y }, precise) {
    const line = this.only || this.lineNear(x, y);
    if (!line) return { pos: 0, assoc: 1 };
    const { top, bottom } = line.getBoundingClientRect(),
      block = this.lineBlockAt(this.posAtDOM(line)),
      up = this.documentTop;
    this.near = { from: block.from, to: block.to, length: block.length, type: block.type, top: top - up, bottom: bottom - up };
    try {
      return super.posAndSideAtCoords({ x, y: between(y, top + 1, bottom - 1) }, precise);
    } finally {
      this.near = null;
    }
  }
  posAtCoords(coords, precise) {
    return this.posAndSideAtCoords(coords, precise)?.pos ?? null;
  }
  elementAtHeight(h) {
    return this.near || super.elementAtHeight(h);
  }
  lineOf(pos) {
    let { node } = this.domAtPos(pos);
    if (node === this.contentDOM) node = this.contentDOM.children[this.domAtPos(pos).offset] || this.contentDOM.lastChild;
    while (node.parentNode !== this.contentDOM) node = node.parentNode;
    return node;
  }
  moveToLineBoundary(start, ...how) {
    this.only = this.lineOf(start.head);
    try {
      return super.moveToLineBoundary(start, ...how);
    } finally {
      this.only = null;
    }
  }
  // A row up or down, at the same distance from the left of its column
  moveVertically(start, forward, distance) {
    const way = forward ? 1 : -1,
      from = this.coordsAtPos(start.head, start.assoc || (start.empty === forward ? 1 : -1)),
      line = this.lineOf(start.head),
      goal = start.goalColumn ?? from.left - line.getBoundingClientRect().left,
      half = (from.bottom - from.top) / 2;
    let now = line,
      y = way < 0 ? from.top - half : from.bottom + half,
      left = distance || 0;
    const at = (y) => {
        this.only = now;
        try {
          return this.posAndSideAtCoords({ x: now.getBoundingClientRect().left + goal, y }, false);
        } finally {
          this.only = null;
        }
      },
      // There can be room above the words of a line.
      moved = (y) => {
        const { pos, assoc } = at(y),
          to = this.coordsAtPos(pos, assoc);
        return way < 0 ? to.bottom <= from.top + half : to.top >= from.bottom - half;
      };
    for (;;) {
      const r = now.getBoundingClientRect();
      if (way < 0 ? y > r.top : y < r.bottom) {
        if (left <= 0 && (now !== line || moved(y))) break;
        const step = Math.min(left || half, way < 0 ? y - r.top : r.bottom - y) + 1;
        (y += way * step), (left = Math.max(0, left - step));
        continue;
      }
      let next = now;
      do next = way < 0 ? next.previousElementSibling : next.nextElementSibling;
      while (next && !next.offsetHeight);
      if (!next) return EditorSelection.cursor(way < 0 ? 0 : this.state.doc.length);
      now = next;
      const n = now.getBoundingClientRect();
      y = way < 0 ? n.bottom - Math.min(half, n.height / 2) : n.top + Math.min(half, n.height / 2);
    }
    const { pos, assoc } = at(y);
    return EditorSelection.cursor(pos, assoc, undefined, goal);
  }
}
