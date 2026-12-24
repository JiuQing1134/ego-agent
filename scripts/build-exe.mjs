#!/usr/bin/env node
/**
 * Build a standalone executable with Node SEA (Single Executable Application):
 *   esbuild bundle -> SEA blob -> copy node.exe -> postject inject -> dist/ego.exe
 * Requires devDependencies esbuild + postject (installed by `npm install`).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

function run(cmd, args, label) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: root });
  if (r.status !== 0) throw new Error(`${label} failed (exit ${r.status})`);
}

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

// 1. Bundle the ESM entry into one CommonJS file (SEA main script must be self-contained).
const bundle = path.join(dist, 'ego.cjs');
await build({
  entryPoints: ['bin/ego.mjs'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: bundle,
  legalComments: 'none',
  logLevel: 'warning',
});
console.log(`[1/4] bundle: ${path.relative(root, bundle)}`);

// 2. Generate the SEA preparation blob.
const blob = path.join(dist, 'ego.blob');
const seaConfig = path.join(dist, 'sea-config.json');
fs.writeFileSync(
  seaConfig,
  JSON.stringify(
    {
      main: path.relative(root, bundle).replace(/\\/g, '/'),
      output: path.relative(root, blob).replace(/\\/g, '/'),
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
    },
    null,
    2,
  ),
);
run(process.execPath, ['--experimental-sea-config', seaConfig], 'generate SEA blob');
console.log(`[2/4] blob: ${path.relative(root, blob)}`);

// 3. Copy the node executable and inject the blob with postject.
const exeName = process.platform === 'win32' ? 'ego.exe' : 'ego';
const outExe = path.join(dist, exeName);
fs.copyFileSync(process.execPath, outExe);
const postjectCli = path.join(root, 'node_modules', 'postject', 'dist', 'cli.js');
run(
  process.execPath,
  [
    postjectCli,
    outExe,
    'NODE_SEA_BLOB',
    blob,
    '--sentinel-fuse',
    'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
    '--overwrite',
  ],
  'inject SEA blob',
);
console.log(`[3/4] injected: ${path.relative(root, outExe)}`);

// 4. Clean intermediates; keep only the exe.
for (const f of [blob, seaConfig, bundle]) fs.rmSync(f, { force: true });
const size = fs.statSync(outExe).size;
console.log(`[4/4] built ${path.relative(root, outExe)} (${(size / 1024 / 1024).toFixed(1)} MB) ego ${pkg.version}`);
