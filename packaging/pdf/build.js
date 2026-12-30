// `npm ci --ignore-scripts && npm run build` writes app/web/pdfjs and app/licenses/pdfjs.txt.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';

process.chdir(import.meta.dirname);
const lib = 'node_modules/pdfjs-dist/',
  out = '../../app/web/pdfjs/';
rmSync(out, { recursive: true, force: true });
mkdirSync(out + 'images', { recursive: true });
const options = { bundle: true, minify: true, target: ['safari16', 'chrome118'], legalComments: 'none' };
await build({ ...options, entryPoints: ['view.js'], format: 'esm', outfile: out + 'view.js' });
// The pictures of the style sheet belong to pdf.js's own toolbar and editor, which the app does not show.
const css = await build({ ...options, entryPoints: [lib + 'legacy/web/pdf_viewer.css'], external: ['*.svg', '*.gif'], write: false });
// In a layer, so that the app's own styles win wherever both say something.
writeFileSync(out + 'view.css', '@layer pdfjs{' + css.outputFiles[0].text.trim() + '}\n');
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
