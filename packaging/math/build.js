// `npm ci --ignore-scripts && npm run build` writes app/web/katex and app/licenses/katex.txt.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';

process.chdir(import.meta.dirname);
const lib = 'node_modules/katex/',
  out = '../../app/web/katex/';
rmSync(out, { recursive: true, force: true });
mkdirSync(out + 'fonts', { recursive: true });
await build({
  stdin: { contents: "export { default } from 'katex';", resolveDir: '.' },
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['safari16', 'chrome110'],
  legalComments: 'none',
  outfile: out + 'katex.js',
});
// Every window the app runs in reads woff2, so the older kinds of its fonts stay out.
const older = /,url\([^)]*\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g,
  styles = readFileSync(lib + 'dist/katex.min.css', 'utf8');
if (!older.test(styles)) throw Error('katex.min.css changed: ' + older);
writeFileSync(out + 'katex.css', styles.replace(older, '').trim() + '\n');
for (const f of readdirSync(lib + 'dist/fonts')) if (f.endsWith('.woff2')) cpSync(lib + 'dist/fonts/' + f, out + 'fonts/' + f);
writeFileSync('../../app/licenses/katex.txt', readFileSync(lib + 'LICENSE', 'utf8').trim() + '\n');
