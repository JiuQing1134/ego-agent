import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'renderer', 'editor-src.js');
const outfile = path.join(root, 'renderer', 'editor.bundle.js');
await build({
  entryPoints: [entry],
  bundle: true,
  format: 'iife',
  globalName: 'EgoEditor',
  platform: 'browser',
  target: 'chrome120',
  outfile,
  minify: false,
  sourcemap: false,
  logLevel: 'warning',
});
console.log(`built ${path.relative(root, outfile)} (${fs.statSync(outfile).size} bytes)`);
