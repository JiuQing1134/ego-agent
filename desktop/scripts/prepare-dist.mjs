import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const egoRoot = path.resolve(root, '..');
const stage = path.join(root, 'build', 'stage');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) copyDir(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

const cliExe = path.join(egoRoot, 'dist', 'ego.exe');
if (!fs.existsSync(cliExe)) {
  console.error('缺少 ../dist/ego.exe，请先在 ego 目录运行 npm run build:exe');
  process.exit(1);
}

fs.rmSync(stage, { recursive: true, force: true });
copyDir(path.join(egoRoot, 'bin'), path.join(stage, 'ego-core', 'bin'));
copyDir(path.join(egoRoot, 'src'), path.join(stage, 'ego-core', 'src'));
fs.copyFileSync(path.join(egoRoot, 'package.json'), path.join(stage, 'ego-core', 'package.json'));
fs.mkdirSync(path.join(stage, 'cli'), { recursive: true });
fs.copyFileSync(cliExe, path.join(stage, 'cli', 'ego.exe'));

console.log(`staged ego-core + cli/ego.exe (${(fs.statSync(cliExe).size / 1024 / 1024).toFixed(1)} MB) in ${path.relative(root, stage)}`);
