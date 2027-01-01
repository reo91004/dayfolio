// Mathematics. Both $…$ and \(…\) inline, $$…$$ and \[…\] for display. Prices, shells, paths and regular
// expressions have such signs too. So the first has no space, sign of a sentence or slash after it and no letter or bracket
// before it, and the next one ends the formula or there is none.
const part = '(?:\\\\.|[^\\\\$`])',
  begins = '(?![\\s$/,;:)\\]}]|\\.\\s)',
  inline = new RegExp(`^\\$${begins}${part}*(?!\\s)${part}\\$(?![\\w$])`),
  among = new RegExp(`^\\$\\$${begins}${part}*(?!\\s)${part}\\$\\$(?!\\$)`),
  display = new RegExp(`^\\$\\$${part}*[^\\s$]${part}*\\$\\$\\s*$`);
export const maths = {
  defineNodes: [{ name: 'Math' }, { name: 'MathBlock', block: true }],
  parseInline: [
    {
      name: 'Math',
      before: 'Escape',
      parse(cx, next, at) {
        if (next === 92) {
          // Read the pair before Markdown removes the backslashes as punctuation escapes.
          const rest = cx.slice(at, cx.end),
            found = /^\\\((?:\\(?!\)).|[^\\\n])+\\\)/.exec(rest) || /^\\\[(?:\\(?!\]).|[^\\\n])+\\\]/.exec(rest);
          return found ? cx.addElement(cx.elt('Math', at, at + found[0].length)) : -1;
        }
        if (next !== 36 || /[\w$\\\]}]/.test(cx.slice(at - 1, at))) return -1;
        const rest = cx.slice(at, cx.end),
          [found] = (!cx.slice(cx.offset, at).trim() && display.exec(rest)) || among.exec(rest) || inline.exec(rest) || [];
        return found ? cx.addElement(cx.elt('Math', at, at + found.trimEnd().length)) : -1;
      },
    },
  ],
  // It goes on to the line that ends with the signs. Without one it ends before an empty line, and stays as it was written.
  parseBlock: [
    {
      name: 'MathBlock',
      before: 'FencedCode',
      parse(cx, line) {
        const first = line.text.slice(line.pos),
          bracket = first.startsWith('\\[') && !first.includes('\\]');
        if (!bracket && !/^\$\$[^$]*$/.test(first)) return false;
        const end = bracket ? /\\\]\s*$/ : /\$\$\s*$/;
        const from = cx.lineStart + line.pos;
        while (cx.nextLine() && line.depth >= cx.depth && line.text.slice(line.pos).trim())
          if (end.test(line.text)) {
            cx.nextLine();
            break;
          }
        cx.addElement(cx.elt('MathBlock', from, cx.prevLineEnd()));
        return true;
      },
    },
  ],
};

// Shown it is <tex-math>$x^2$</tex-math>, which KaTeX draws (app/web/katex, built by packaging/math). That is loaded with the
// first formula. What it cannot read stays as it was written.
let katex, comes;
export const canDraw = () => !!katex;
export const loadKatex = () =>
  (comes ||= (async () => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'katex/katex.css';
    const styled = new Promise((done) => (css.onload = css.onerror = done));
    document.head.append(css);
    const lib = await import('./katex/katex.js');
    await styled;
    katex = lib.default;
  })());
class Formula extends HTMLElement {
  connectedCallback() {
    if (katex) return this.draw();
    loadKatex().then(
      () => {
        this.draw();
        this.dispatchEvent(new Event('drawn', { bubbles: true })); // it has another size now
      },
      () => {}, // it can be read as it is
    );
  }
  draw() {
    if (this.done) return;
    this.done = true;
    const source = this.textContent,
      display = source.startsWith('$$') || source.startsWith('\\['),
      signs = display || source.startsWith('\\(') ? 2 : 1,
      shown = document.createElement('span');
    try {
      katex.render(source.slice(signs, -signs), shown, { displayMode: display, strict: 'ignore', maxSize: 20 });
    } catch {
      return;
    }
    this.classList.toggle('display', display);
    shown.className = 'texShown';
    // Chosen and copied it is its source, which stays in its place unseen.
    this.innerHTML = '<span class="marks" aria-hidden="true"></span>';
    this.firstChild.textContent = source;
    this.append(shown);
    this.fit();
  }
  // On ruled paper one on lines of its own takes whole rows, so that what follows stands on the lines again.
  fit() {
    this.style.height = '';
    const style = getComputedStyle(this),
      row = parseFloat(style.getPropertyValue('--whole'));
    if (row && style.display === 'block') this.style.height = Math.ceil(this.offsetHeight / row - 0.05) * row + 'px';
  }
}
customElements.define('tex-math', Formula);
// While the browser copies, a formula is its source alone. Chrome would put new lines around what is drawn.
addEventListener('copy', (e) => {
  if (e.defaultPrevented || !document.querySelector('.texShown')) return;
  document.body.classList.add('sources');
  setTimeout(() => document.body.classList.remove('sources'));
});
// Before something is printed. Its fonts are asked for by name, as nothing is on the screen yet that would need them.
window.formulasDrawn = async (el) => {
  if (!el.querySelector('tex-math')) return;
  await loadKatex();
  await Promise.all([...document.fonts].filter((f) => f.family.includes('KaTeX')).map((f) => f.load()));
};
