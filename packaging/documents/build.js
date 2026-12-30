// `npm ci --ignore-scripts && npm run build` writes app/web/documents and app/licenses/documents.txt.
import { build } from 'esbuild';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

process.chdir(import.meta.dirname);
const out = '../../app/web/documents/';
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
const options = { bundle: true, minify: true, target: ['safari16', 'chrome118'], legalComments: 'none' };
await build({ ...options, entryPoints: ['docx.js'], format: 'esm', outfile: out + 'docx.js' });
// The worker says where the WebAssembly file is, so rhwp's own guess at the address is never used.
await build({ ...options, entryPoints: ['hwp.js'], format: 'iife', outfile: out + 'hwp.js', logOverride: { 'empty-import-meta': 'silent' } });
// A third of its size, and the browser unpacks it: app/main.go says that it is compressed.
writeFileSync(out + 'hwp.wasm.gz', gzipSync(readFileSync('node_modules/@rhwp/core/rhwp_bg.wasm'), { level: 9 }));
const licenses = ['docx-preview/LICENSE', 'jszip/LICENSE.markdown', 'pako/LICENSE', 'lie/license.md', 'setimmediate/LICENSE.txt', '@rhwp/core/LICENSE'].map((f) => [f, 'node_modules/' + f]);
// The package leaves out what rhwp itself is built from. The list is from its repository, at the same version.
licenses.push(['@rhwp/core THIRD_PARTY_LICENSES.md', 'rhwp-third-party.md']);
// JSZip offers a choice of two licenses. Dayfolio takes the MIT one.
const read = (f) => readFileSync(f, 'utf8').split('GPL version 3\n')[0].trim();
writeFileSync('../../app/licenses/documents.txt', licenses.map(([name, f]) => '== ' + name + ' ==\n\n' + read(f)).join('\n\n') + '\n');
