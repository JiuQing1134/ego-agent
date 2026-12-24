const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

// Keep in sync with PROVIDERS in ../src/providers.mjs
const PROVIDERS = {
  deepseek: { label: 'DeepSeek', apiFormat: 'openai', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-flash', keyEnv: 'DEEPSEEK_API_KEY' },
  openai: { label: 'OpenAI', apiFormat: 'openai', baseURL: 'https://api.openai.com/v1', model: 'gpt-4.1', keyEnv: 'OPENAI_API_KEY' },
  anthropic: { label: 'Anthropic Claude', apiFormat: 'anthropic', baseURL: 'https://api.anthropic.com', model: 'claude-sonnet-5-6', keyEnv: 'ANTHROPIC_API_KEY' },
  openrouter: { label: 'OpenRouter', apiFormat: 'openai', baseURL: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4.1', keyEnv: 'OPENROUTER_API_KEY' },
  custom: { label: '自定义 / 其他兼容接口', apiFormat: 'openai', baseURL: '', model: '', keyEnv: 'OPENAI_API_KEY' },
};

function egoBinPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'ego-core', 'bin', 'ego.mjs')
    : path.join(ROOT, 'bin', 'ego.mjs');
}

function bundledCliExe() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'cli', 'ego.exe')
    : path.resolve(__dirname, '..', 'dist', 'ego.exe');
}

let win = null;
let agentProc = null;
let agentBuf = '';
let reqCounter = 0;

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function readEgoConfig() {
  try {
    const raw = fs.readFileSync(path.join(os.homedir(), '.ego', 'config.json'), 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function loadSettings() {
  const egoCfg = readEgoConfig();
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {}
  if (!saved || typeof saved !== 'object') saved = {};
  const env = process.env;
  const wanted = String(saved.provider || env.EGO_PROVIDER || egoCfg.provider || 'deepseek').trim().toLowerCase();
  const provider = PROVIDERS[wanted] ? wanted : 'deepseek';
  const preset = PROVIDERS[provider];
  const apiFormat = String(saved.apiFormat || env.EGO_API_FORMAT || egoCfg.apiFormat || preset.apiFormat || 'openai').trim().toLowerCase();
  const baseURL = String(saved.baseURL || env.EGO_BASE_URL || egoCfg.baseURL || preset.baseURL || '').trim().replace(/\/+$/, '');
  const model = String(saved.model || env.EGO_MODEL || egoCfg.model || preset.model || '').trim();
  const apiKey = saved.apiKey || env.EGO_API_KEY || env[preset.keyEnv] || egoCfg.apiKey || '';
  const apiKeySource = saved.apiKey
    ? 'saved'
    : env.EGO_API_KEY
      ? 'EGO_API_KEY'
      : env[preset.keyEnv]
        ? preset.keyEnv
        : egoCfg.apiKey
          ? '~/.ego/config.json'
          : 'none';
  return {
    provider,
    providerLabel: preset.label,
    apiFormat: ['openai', 'anthropic'].includes(apiFormat) ? apiFormat : preset.apiFormat,
    model,
    baseURL,
    apiKey,
    apiKeySource,
    workspace: saved.workspace || process.env.EGO_UI_WORKSPACE || '',
    sessionDir: saved.sessionDir || env.EGO_SESSION_DIR || egoCfg.sessionDir || path.join(os.homedir(), '.ego', 'sessions'),
    maxTurns: saved.maxTurns || Number(env.EGO_MAX_TURNS) || 60,
    bashTimeoutS: saved.bashTimeoutS || Number(env.EGO_BASH_TIMEOUT) || 300,
  };
}

function maskKey(key) {
  if (!key) return '';
  if (key.length <= 10) return '••••••';
  return `${key.slice(0, 5)}…${key.slice(-4)}`;
}

function publicSettings() {
  const s = loadSettings();
  return {
    provider: s.provider,
    providerLabel: s.providerLabel,
    apiFormat: s.apiFormat,
    providers: Object.entries(PROVIDERS).map(([id, p]) => ({
      id,
      label: p.label,
      apiFormat: p.apiFormat,
      baseURL: p.baseURL,
      model: p.model,
      keyEnv: p.keyEnv,
    })),
    model: s.model,
    baseURL: s.baseURL,
    apiKeyMasked: maskKey(s.apiKey),
    apiKeySet: Boolean(s.apiKey),
    apiKeySource: s.apiKeySource,
    workspace: s.workspace,
    sessionDir: s.sessionDir,
    home: os.homedir(),
    egoHome: path.join(os.homedir(), '.ego'),
    version: PKG.version,
    electron: process.versions.electron,
  };
}

function saveSettingsPatch(patch, { restartAgent = true } = {}) {
  const cur = loadSettings();
  let rawSaved = {};
  try {
    rawSaved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {}
  const savedKey = rawSaved && typeof rawSaved.apiKey === 'string' ? rawSaved.apiKey : '';
  const wantedProvider = patch.provider !== undefined ? String(patch.provider).trim().toLowerCase() : cur.provider;
  const wantedFormat = patch.apiFormat !== undefined ? String(patch.apiFormat).trim().toLowerCase() : cur.apiFormat;
  const next = {
    provider: PROVIDERS[wantedProvider] ? wantedProvider : cur.provider,
    apiFormat: ['openai', 'anthropic'].includes(wantedFormat) ? wantedFormat : cur.apiFormat,
    model: patch.model !== undefined && String(patch.model).trim() ? String(patch.model).trim() : cur.model,
    baseURL:
      patch.baseURL !== undefined && String(patch.baseURL).trim()
        ? String(patch.baseURL).trim().replace(/\/+$/, '')
        : cur.baseURL,
    // Only persist keys the user explicitly entered; env-resolved keys are not copied to disk.
    // Passing apiKey: "" clears the saved key (used when switching providers without a new key).
    apiKey: patch.apiKey !== undefined ? String(patch.apiKey).trim() : savedKey,
    workspace: patch.workspace !== undefined ? String(patch.workspace) : cur.workspace,
  };
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  const connChanged =
    next.provider !== cur.provider ||
    next.apiFormat !== cur.apiFormat ||
    next.model !== cur.model ||
    next.baseURL !== cur.baseURL ||
    next.apiKey !== cur.apiKey;
  if (restartAgent && connChanged) stopAgentServer();
  return publicSettings();
}

// ---------------------------------------------------------------------------------------------
// Agent server (ego serve, JSON lines over stdio)
// ---------------------------------------------------------------------------------------------

function sendToUI(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function agentEnv(settings) {
  const env = {
    ...process.env,
    EGO_PROVIDER: settings.provider,
    EGO_API_FORMAT: settings.apiFormat,
    EGO_MODEL: settings.model,
    EGO_BASE_URL: settings.baseURL,
    EGO_SESSION_DIR: settings.sessionDir,
    EGO_MAX_TURNS: String(settings.maxTurns),
    EGO_BASH_TIMEOUT: String(settings.bashTimeoutS),
  };
  if (settings.apiKey) env.EGO_API_KEY = settings.apiKey;
  else delete env.EGO_API_KEY;
  if (settings.workspace) env.EGO_WORKSPACE = settings.workspace;
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  return env;
}

function ensureAgent() {
  if (agentProc && agentProc.exitCode === null) return agentProc;
  const settings = loadSettings();
  agentBuf = '';
  sendToUI('agent:status', { ready: false, starting: true });
  const proc = spawn(process.execPath, [egoBinPath(), 'serve'], {
    cwd: settings.workspace || os.homedir(),
    env: agentEnv(settings),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  agentProc = proc;
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    agentBuf += chunk;
    let nl;
    while ((nl = agentBuf.indexOf('\n')) >= 0) {
      const line = agentBuf.slice(0, nl).trim();
      agentBuf = agentBuf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.type === 'ready') {
        sendToUI('agent:status', { ready: true, version: msg.version, model: msg.model, sessionDir: msg.sessionDir });
      } else if (msg.type === 'event') {
        sendToUI('agent:event', msg);
      } else if (msg.type === 'result') {
        sendToUI('agent:result', msg);
      } else if (msg.type === 'error') {
        sendToUI('agent:error', msg);
      }
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (text) => sendToUI('agent:log', text));
  proc.on('exit', (code, signal) => {
    if (agentProc === proc) agentProc = null;
    sendToUI('agent:status', { ready: false, exitCode: code, signal: signal || null });
  });
  proc.on('error', (err) => {
    if (agentProc === proc) agentProc = null;
    sendToUI('agent:status', { ready: false, error: err.message });
  });
  return proc;
}

function stopAgentServer() {
  const proc = agentProc;
  agentProc = null;
  if (!proc) return;
  try {
    proc.stdin.write(JSON.stringify({ id: 'shutdown', type: 'shutdown' }) + '\n');
  } catch {}
  setTimeout(() => {
    try {
      if (proc.exitCode === null) proc.kill();
    } catch {}
  }, 400);
}

function writeAgent(request) {
  const proc = ensureAgent();
  proc.stdin.write(JSON.stringify(request) + '\n');
}

// ---------------------------------------------------------------------------------------------
// Workspace helpers
// ---------------------------------------------------------------------------------------------

const SKIP_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'build', '.ego', '.venv', 'venv', '__pycache__', 'vendor', '.idea', '.next']);

function readDir(dir) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() || e.isFile())
      .map((e) => ({ name: e.name, path: path.join(dir, e.name), isDir: e.isDirectory() }))
      .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  } catch {
    return [];
  }
}

function readTextFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (stat.isDirectory()) return { ok: false, error: '这是一个文件夹' };
    if (stat.size > 3 * 1024 * 1024) return { ok: false, error: `文件过大 (${(stat.size / 1024 / 1024).toFixed(1)} MB)，编辑器只支持 3MB 以内的文本文件` };
    const buf = fs.readFileSync(filePath);
    if (buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) return { ok: false, error: '二进制文件，暂不支持编辑' };
    return { ok: true, content: buf.toString('utf8'), size: stat.size };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function searchWorkspace({ workspace, query, caseSensitive = false, useRegex = false, maxResults = 200 }) {
  if (!workspace || !query) return { ok: false, error: '缺少工作区或搜索内容', matches: [] };
  let test;
  try {
    const re = useRegex ? new RegExp(query, caseSensitive ? '' : 'i') : null;
    test = re ? (line) => re.test(line) : (line) => (caseSensitive ? line.includes(query) : line.toLowerCase().includes(query.toLowerCase()));
  } catch (e) {
    return { ok: false, error: `正则无效: ${e.message}`, matches: [] };
  }
  const matches = [];
  let truncated = false;
  const stack = [workspace];
  while (stack.length > 0 && !truncated) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (truncated) break;
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) stack.push(full);
        continue;
      }
      if (!ent.isFile()) continue;
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.size > 1024 * 1024) continue;
      let buf;
      try {
        buf = fs.readFileSync(full);
      } catch {
        continue;
      }
      if (buf.subarray(0, Math.min(buf.length, 1024)).includes(0)) continue;
      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (!test(lines[i])) continue;
        matches.push({ file: path.relative(workspace, full).split(path.sep).join('/'), path: full, line: i + 1, text: lines[i].trim().slice(0, 240) });
        if (matches.length >= maxResults) {
          truncated = true;
          break;
        }
      }
    }
  }
  return { ok: true, matches, truncated };
}

// ---------------------------------------------------------------------------------------------
// Session history
// ---------------------------------------------------------------------------------------------

function summarizeToolArgs(name, rawArgs) {
  let args = {};
  try {
    args = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs || {};
  } catch {}
  const clip = (s, n = 120) => (String(s ?? '').length > n ? String(s).slice(0, n) + '…' : String(s ?? ''));
  switch (name) {
    case 'bash':
      return clip(args.command);
    case 'read_file':
      return `${args.path ?? ''}${args.start ? `:${args.start}-${args.end ?? ''}` : ''}`;
    case 'edit_file':
    case 'write_file':
      return String(args.path ?? '');
    case 'search_files':
      return `/ ${args.pattern ?? ''}/ ${args.path ?? ''}`.trim();
    case 'todo_write':
      return `${Array.isArray(args.items) ? args.items.length : 0} items`;
    default:
      return clip(JSON.stringify(args), 100);
  }
}

function listSessions() {
  const dir = loadSettings().sessionDir;
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    const full = path.join(dir, f);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    let text = '';
    try {
      const fd = fs.openSync(full, 'r');
      const len = Math.min(stat.size, 512 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, 0);
      fs.closeSync(fd);
      text = buf.toString('utf8');
    } catch {
      continue;
    }
    let title = '';
    let model = '';
    let cwd = '';
    let startedAt = '';
    let turns = 0;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (ev.type === 'session_start') {
        startedAt = ev.ts || '';
        model = ev.model || '';
        cwd = ev.cwd || '';
      } else if (ev.type === 'user' && !title) {
        title = String(ev.content || '').replace(/\[workspace:[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();
      } else if (ev.type === 'assistant') {
        turns++;
      }
    }
    out.push({
      id: f.replace(/\.jsonl$/, ''),
      file: full,
      title: (title || '(空会话)').slice(0, 90),
      model,
      cwd,
      startedAt,
      updatedAt: stat.mtime.toISOString(),
      turns,
    });
  }
  out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  return out.slice(0, 60);
}

function readSessionFile(file) {
  const dir = path.resolve(loadSettings().sessionDir);
  const resolved = path.resolve(String(file || ''));
  if (!resolved.startsWith(dir) || !resolved.endsWith('.jsonl')) return { ok: false, error: '非法的会话文件' };
  let text;
  try {
    text = fs.readFileSync(resolved, 'utf8');
  } catch (e) {
    return { ok: false, error: e.message };
  }
  const items = [];
  const calls = new Map();
  const meta = {};
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === 'session_start') {
      meta.startedAt = ev.ts;
      meta.model = ev.model;
      meta.cwd = ev.cwd;
    } else if (ev.type === 'user') {
      items.push({ kind: 'user', text: ev.content });
    } else if (ev.type === 'harness') {
      items.push({ kind: 'notice', text: ev.content });
    } else if (ev.type === 'assistant') {
      if (ev.content && String(ev.content).trim()) items.push({ kind: 'assistant', text: ev.content });
      if (Array.isArray(ev.tool_calls)) {
        for (const tc of ev.tool_calls) {
          const name = tc.function?.name || '';
          const item = { kind: 'tool_call', id: tc.id, name, summary: summarizeToolArgs(name, tc.function?.arguments), done: false };
          calls.set(tc.id, item);
          items.push(item);
        }
      }
    } else if (ev.type === 'tool_result') {
      const content = String(ev.content || '');
      const item = calls.get(ev.id);
      if (item) {
        item.done = true;
        item.ok = !content.startsWith('ERROR:');
        item.content = content.length > 4000 ? content.slice(0, 4000) + '…' : content;
      } else {
        items.push({ kind: 'tool_result', id: ev.id, name: ev.name, ok: !content.startsWith('ERROR:'), content: content.slice(0, 4000) });
      }
    } else if (ev.type === 'compaction') {
      items.push({ kind: 'notice', text: `上下文已压缩（摘要 ${ev.summarized} 条，保留 ${ev.kept} 条）` });
    } else if (ev.type === 'session_end' && ev.stats) {
      meta.stats = ev.stats;
    }
  }
  return { ok: true, meta, items };
}

// ---------------------------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------------------------

function registerIpc() {
  ipcMain.handle('settings:get', () => publicSettings());
  ipcMain.handle('settings:save', (_e, patch) => saveSettingsPatch(patch || {}));

  ipcMain.handle('dialog:openFolder', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '打开工作区文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const folder = res.filePaths[0];
    saveSettingsPatch({ workspace: folder }, { restartAgent: false });
    return folder;
  });

  ipcMain.handle('dialog:confirm', async (_e, { message, detail, buttons, defaultId, cancelId } = {}) => {
    const res = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: Array.isArray(buttons) && buttons.length > 0 ? buttons : ['取消', '确定'],
      defaultId: Number.isInteger(defaultId) ? defaultId : 1,
      cancelId: Number.isInteger(cancelId) ? cancelId : 0,
      message: message || '确认',
      detail: detail || '',
    });
    return res.response;
  });

  ipcMain.handle('fs:readDir', (_e, dir) => readDir(String(dir || '')));
  ipcMain.handle('fs:readFile', (_e, filePath) => readTextFile(String(filePath || '')));
  ipcMain.handle('fs:writeFile', (_e, { filePath, content } = {}) => {
    try {
      fs.writeFileSync(String(filePath), String(content ?? ''), 'utf8');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('fs:search', (_e, opts) => searchWorkspace(opts || {}));

  ipcMain.handle('session:list', () => listSessions());
  ipcMain.handle('session:read', (_e, file) => readSessionFile(file));

  ipcMain.handle('agent:send', (_e, payload = {}) => {
    const id = `r${++reqCounter}`;
    try {
      writeAgent({
        id,
        type: 'chat',
        workspace: payload.workspace,
        message: payload.message,
        sessionId: payload.sessionId,
      });
      return { ok: true, requestId: id };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('agent:cancel', (_e, { sessionId } = {}) => {
    try {
      if (agentProc && agentProc.exitCode === null) {
        agentProc.stdin.write(JSON.stringify({ id: `c${++reqCounter}`, type: 'cancel', sessionId }) + '\n');
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('app:info', () => ({
    version: PKG.version,
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
  }));

  ipcMain.handle('cli:status', () => cliStatus());
  ipcMain.handle('cli:install', () => installCliCommand());
  ipcMain.handle('cli:uninstall', () => uninstallCliCommand());
}

// ---------------------------------------------------------------------------------------------
// CLI command install (dsh-style: copy bundled ego.exe into user programs dir + add to user PATH)
// ---------------------------------------------------------------------------------------------

function cliTargetDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'Programs', 'ego', 'bin');
}

function readUserPath() {
  try {
    const r = spawnSync('reg', ['query', 'HKCU\\Environment', '/v', 'Path'], { encoding: 'utf8', windowsHide: true });
    const out = `${r.stdout || ''}\n${r.stderr || ''}`;
    const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(out);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

function writeUserPath(value) {
  const r = spawnSync(
    'reg',
    ['add', 'HKCU\\Environment', '/v', 'Path', '/t', 'REG_EXPAND_SZ', '/d', value, '/f'],
    { encoding: 'utf8', windowsHide: true },
  );
  return r.status === 0;
}

function pathEntries(envPath) {
  return envPath
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

function cliStatus() {
  const source = bundledCliExe();
  const dir = cliTargetDir();
  const dest = path.join(dir, 'ego.exe');
  const installed = fs.existsSync(dest);
  const available = fs.existsSync(source);
  const userPath = readUserPath();
  const inPath = pathEntries(userPath).some((p) => p.toLowerCase() === path.resolve(dir).toLowerCase());
  let version = '';
  if (installed) {
    try {
      const r = spawnSync(dest, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      version = (r.stdout || '').trim().split(/\r?\n/)[0] || '';
    } catch {}
  }
  return { available, installed, version, dest, dir, inPath, source };
}

function installCliCommand() {
  const source = bundledCliExe();
  if (!fs.existsSync(source)) {
    return { ok: false, error: `未找到内置的 CLI 可执行文件: ${source}` };
  }
  const dir = cliTargetDir();
  const dest = path.join(dir, 'ego.exe');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(source, dest);
  } catch (e) {
    return { ok: false, error: `复制文件失败: ${e.message}` };
  }
  const userPath = readUserPath();
  let addedToPath = false;
  if (!pathEntries(userPath).some((p) => p.toLowerCase() === path.resolve(dir).toLowerCase())) {
    const next = userPath ? `${userPath.replace(/;\s*$/, '')};${dir}` : dir;
    if (!writeUserPath(next)) {
      return { ok: true, warning: 'ego.exe 已复制，但写入用户 PATH 失败；请手动把目录加入 PATH', ...cliStatus() };
    }
    addedToPath = true;
  }
  return { ok: true, addedToPath, ...cliStatus() };
}

function uninstallCliCommand() {
  const dir = cliTargetDir();
  const dest = path.join(dir, 'ego.exe');
  try {
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
  } catch (e) {
    return { ok: false, error: `删除失败: ${e.message}` };
  }
  const userPath = readUserPath();
  if (userPath) {
    const kept = pathEntries(userPath).filter((p) => p.toLowerCase() !== path.resolve(dir).toLowerCase());
    if (kept.length !== pathEntries(userPath).length) {
      writeUserPath(kept.join(';'));
    }
  }
  return { ok: true, ...cliStatus() };
}

// ---------------------------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------------------------

function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 1060,
    minHeight: 640,
    backgroundColor: '#1e1e1e',
    show: false,
    title: 'ego',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    titleBarOverlay:
      process.platform === 'darwin'
        ? undefined
        : { color: '#2d2d30', symbolColor: '#cccccc', height: 36 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    win = null;
  });
  win.webContents.on('did-finish-load', () => {
    maybeRunAutomation(win);
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function maybeRunAutomation(w) {
  const shot = process.env.EGO_UI_SCREENSHOT;
  const evalFile = process.env.EGO_UI_EVAL_FILE;
  if (!shot && !evalFile) return;
  await delay(Number(process.env.EGO_UI_DELAY || 1800));
  if (evalFile) {
    let result;
    try {
      const code = fs.readFileSync(evalFile, 'utf8');
      result = await w.webContents.executeJavaScript(code, true);
    } catch (e) {
      result = { error: String(e?.stack || e) };
    }
    if (process.env.EGO_UI_EVAL_OUT) {
      try {
        fs.writeFileSync(process.env.EGO_UI_EVAL_OUT, JSON.stringify(result, null, 2));
      } catch {}
    }
    await delay(Number(process.env.EGO_UI_AFTER_DELAY || 900));
  }
  if (shot) {
    try {
      const img = await w.webContents.capturePage();
      fs.writeFileSync(shot, img.toPNG());
    } catch (e) {
      console.error('screenshot failed:', e);
    }
  }
  app.quit();
}

app.whenReady().then(() => {
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  stopAgentServer();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  stopAgentServer();
});
