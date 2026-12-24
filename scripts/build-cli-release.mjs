#!/usr/bin/env node
/**
 * Build CLI distribution artifacts:
 *   release/ego-cli-<ver>-win-x64.zip   (portable folder: ego.exe + install scripts + README)
 *   release/ego-cli-setup-<ver>.exe     (NSIS installer, per-user, adds to user PATH)
 * Prerequisite: dist/ego.exe (run `npm run build:exe` first).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const installDir = path.join(root, 'install');
const release = path.join(root, 'release');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const distExe = path.join(root, 'dist', 'ego.exe');

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) throw new Error(`command failed (${r.status}): ${cmd} ${args.join(' ')}`);
}

if (!fs.existsSync(distExe)) {
  console.error('缺少 dist/ego.exe，请先运行: npm run build:exe');
  process.exit(1);
}
fs.mkdirSync(release, { recursive: true });

// 1. zip (portable folder)
const zipName = `ego-cli-${version}-win-x64.zip`;
const zipPath = path.join(release, zipName);
const installFiles = [
  'install-cli.cmd',
  'install-cli.ps1',
  'uninstall-cli.cmd',
  'uninstall-cli.ps1',
  'path-helper.ps1',
  'README.txt',
].map((f) => path.join(installDir, f));
run('python', [path.join(root, 'scripts', 'make-zip.py'), zipPath, distExe, ...installFiles], { cwd: root });

// 2. NSIS installer (uses the NSIS cache downloaded by electron-builder, or makensis on PATH)
function findMakensis() {
  if (process.env.MAKENSIS && fs.existsSync(process.env.MAKENSIS)) return process.env.MAKENSIS;
  const cacheRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'electron-builder', 'Cache');
  if (fs.existsSync(cacheRoot)) {
    const stack = [cacheRoot];
    while (stack.length) {
      const dir = stack.pop();
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) stack.push(full);
        else if (ent.name.toLowerCase() === 'makensis.exe') return full;
      }
    }
  }
  const which = spawnSync('where', ['makensis'], { encoding: 'utf8' });
  if (which.status === 0) return which.stdout.split(/\r?\n/)[0].trim();
  return null;
}

const makensis = findMakensis();
if (!makensis) {
  console.warn('未找到 makensis.exe（先运行 electron-builder 或安装 NSIS）；已跳过 CLI 安装向导。');
} else {
  console.log('using makensis:', makensis);
  run(makensis, ['ego-cli.nsi'], { cwd: installDir });
}

// 3. report
for (const f of fs.readdirSync(release)) {
  if (!f.startsWith('ego-cli-')) continue;
  const full = path.join(release, f);
  if (fs.statSync(full).isFile()) {
    console.log(`artifact: release/${f} (${(fs.statSync(full).size / 1024 / 1024).toFixed(1)} MB)`);
  }
}
