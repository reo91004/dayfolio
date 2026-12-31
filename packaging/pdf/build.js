// `npm ci --ignore-scripts && npm run build` writes app/web/pdfjs and app/licenses/pdfjs.txt.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';

process.chdir(import.meta.dirname);
const lib = 'node_modules/pdfjs-dist/',
  out = '../../app/web/pdfjs/';
rmSync(out, { recursive: true, force: true });
mkdirSync(out + 'images', { recursive: true });
const options = { bundle: true, minify: true, target: ['safari16', 'chrome118'], legalComments: 'none' };
// pdf.js asks the browser for the places of two words at every step while it sorts those of a page, which held up the
// scrolling at each new one. Here every word is asked for once.
const sorting = 'this.#textChildren.sort(TextAccessibilityManager.#compareElementPositions);',
  askedOnce =
    'this.#textChildren = this.#textChildren.map((word) => { const place = word.getBoundingClientRect(); return { word, getBoundingClientRect: () => place }; }).sort(TextAccessibilityManager.#compareElementPositions).map(({ word }) => word);';
// At every key that goes up and every step of the cursor, wherever it is, pdf.js moves an element of each page it holds,
// and the browser then lays out and draws the words of all of them again. Only pages with a selection need it.
const reset = 'const reset = (end, textLayer) => {',
  onlySelected = reset + 'if (!textLayer.classList.contains("selecting")) return;';
const swaps = [
  [sorting, askedOnce],
  [reset, onlySelected],
];
const quicker = {
  name: 'quicker',
  setup: (b) =>
    b.onLoad({ filter: /legacy[\\/]web[\\/]pdf_viewer\.mjs$/ }, ({ path }) => {
      const source = readFileSync(path, 'utf8');
      for (const [from] of swaps) if (source.split(from).length !== 2) throw Error('pdf_viewer.mjs changed: ' + from);
      return { contents: swaps.reduce((text, [from, to]) => text.replace(from, to), source), loader: 'js' };
    }),
};
await build({ ...options, entryPoints: ['view.js'], format: 'esm', outfile: out + 'view.js', plugins: [quicker] });
// The pictures of the style sheet belong to pdf.js's own toolbar and editor, which the app does not show.
const css = await build({ ...options, entryPoints: [lib + 'legacy/web/pdf_viewer.css'], external: ['*.svg', '*.gif'], write: false });
// WebKit works out this colour again for each piece of selected text whenever it draws, which took a third of the time.
// Its own colour lets the page through as well. In Chromium the words of the layer would show in white.
const colour = /\.textLayer ::selection\{[^}]*\}/g;
let styles = css.outputFiles[0].text.trim();
if (styles.match(colour)?.length !== 1) throw Error('pdf_viewer.css changed: ' + colour);
styles = styles.replace(colour, '@supports not (-webkit-nbsp-mode:space){$&}');
// In a layer, so that the app's own styles win wherever both say something.
writeFileSync(out + 'view.css', '@layer pdfjs{' + styles + '}\n');
// A paper closed while parts of it are on their way asks for them again, waits for ever and keeps the worker. Here it is
// refused, as in later versions of pdf.js.
const worker = readFileSync(lib + 'legacy/build/pdf.worker.min.mjs', 'utf8'),
  asking = '_requestChunks(e){';
if (worker.split(asking).length !== 2) throw Error('pdf.worker.min.mjs changed: ' + asking);
writeFileSync(out + 'worker.js', worker.replace(asking, asking + 'if(this.aborted)return Promise.reject(new AbortException("The paper was closed."));'));
for (const dir of ['cmaps', 'standard_fonts', 'iccs', 'wasm'])
  cpSync(lib + dir, out + dir, {
    recursive: true,
    // Scripts in PDF files stay off, and every window the app runs in has WebAssembly.
    filter: (from) => !/LICENSE|quickjs|nowasm/.test(from),
  });
for (const f of readdirSync(lib + 'web/images')) if (f.startsWith('annotation-')) cpSync(lib + 'web/images/' + f, out + 'images/' + f);
const licenses = [lib + 'LICENSE'];
for (const dir of ['cmaps', 'standard_fonts', 'iccs', 'wasm'])
  for (const f of readdirSync(lib + dir)) if (f.startsWith('LICENSE') && !f.includes('QUICKJS')) licenses.push(lib + dir + '/' + f);
writeFileSync('../../app/licenses/pdfjs.txt', licenses.map((f) => '== ' + f.replace('node_modules/', '') + ' ==\n\n' + readFileSync(f, 'utf8').trim()).join('\n\n') + '\n');
