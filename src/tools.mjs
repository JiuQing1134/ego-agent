import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { countLines, guardPath, parseToolArgs, preview, relPath, truncateMiddle } from './util.mjs';
import { runBash } from './shell.mjs';

export const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'bash',
      description:
        'Run a shell command in the workspace. Each call is a fresh shell (cd does not persist). Default timeout 300s; pass timeout (seconds) to extend. Output over 12000 chars keeps the first 1/3 and last 2/3; the full output is saved to a file whose path appears in the truncation marker.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to run' },
          timeout: { type: 'number', description: 'Timeout in seconds (default 300, max 86400)' },
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        'Read a text file in the workspace with line numbers. Use start/end (1-based, inclusive) for long files; without them returns up to 300 lines and tells you how many remain.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace' },
          start: { type: 'integer', description: '1-based first line (optional)' },
          end: { type: 'integer', description: '1-based last line, inclusive (optional)' },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Replace exact text in a file. old_string must match exactly and must be unique (add surrounding context, or set replace_all:true). Returns the changed lines; no need to re-read the file. Prefer this over write_file for existing files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace' },
          old_string: { type: 'string', description: 'Exact text to find' },
          new_string: { type: 'string', description: 'Replacement text' },
          replace_all: { type: 'boolean', description: 'Replace every occurrence (default false)' },
        },
        required: ['path', 'old_string', 'new_string'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description:
        'Create or overwrite a file with the given content. Creates parent directories. For small changes to an existing file, use edit_file instead.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the workspace' },
          content: { type: 'string', description: 'Full file content' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description:
        'Regex search across text files in the workspace (skips .git, node_modules, target, dist, .ego). Returns file:line: text. Optionally filter by glob (e.g. *.rs, src/**/*.mjs).',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'JavaScript regular expression' },
          path: { type: 'string', description: 'Directory or file to search (default ".")' },
          glob: { type: 'string', description: 'Glob filter on the relative path or basename (optional)' },
          ignore_case: { type: 'boolean', description: 'Case-insensitive search (default false)' },
          max_results: { type: 'integer', description: 'Maximum matches to return (default 100)' },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'todo_write',
      description:
        'Write the task checklist to .ego/STATE.md (persisted on disk so it survives context compaction). Use for multi-step work; keep it short.',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            description: 'Checklist items',
            items: {
              type: 'object',
              properties: {
                content: { type: 'string', description: 'What to do' },
                status: {
                  type: 'string',
                  enum: ['pending', 'in_progress', 'completed'],
                  description: 'Item status (default pending)',
                },
              },
              required: ['content'],
            },
          },
        },
        required: ['items'],
        additionalProperties: false,
      },
    },
  },
];

const ALIASES = {
  bash: {
    cmd: 'command',
    script: 'command',
    command_line: 'command',
    timeout_s: 'timeout',
    timeout_seconds: 'timeout',
    timeoutSeconds: 'timeout',
    timeout_sec: 'timeout',
  },
  read_file: {
    file_path: 'path',
    filePath: 'path',
    filename: 'path',
    file: 'path',
    absolute_path: 'path',
    start_line: 'start',
    end_line: 'end',
  },
  edit_file: {
    file_path: 'path',
    filePath: 'path',
    filename: 'path',
    file: 'path',
    absolute_path: 'path',
    old_str: 'old_string',
    oldString: 'old_string',
    old_text: 'old_string',
    search: 'old_string',
    new_str: 'new_string',
    newString: 'new_string',
    new_text: 'new_string',
    replace: 'new_string',
    all: 'replace_all',
    replaceAll: 'replace_all',
  },
  write_file: {
    file_path: 'path',
    filePath: 'path',
    filename: 'path',
    file: 'path',
    absolute_path: 'path',
    text: 'content',
    contents: 'content',
    data: 'content',
  },
  search_files: {
    query: 'pattern',
    regex: 'pattern',
    file_pattern: 'glob',
    ignoreCase: 'ignore_case',
    maxResults: 'max_results',
  },
  todo_write: {
    todos: 'items',
    tasks: 'items',
  },
};

const SPECS = {
  bash: {
    command: { type: 'string', required: true, desc: 'shell command' },
    timeout: {
      type: 'number',
      desc: 'timeout in seconds',
      default: (config) => (Number(config?.bashTimeoutS) > 0 ? Number(config.bashTimeoutS) : 300),
      min: 0.5,
      max: 86400,
    },
  },
  read_file: {
    path: { type: 'string', required: true, desc: 'file path relative to the workspace' },
    start: { type: 'integer', desc: '1-based first line', min: 1 },
    end: { type: 'integer', desc: '1-based last line (inclusive)', min: 1 },
  },
  edit_file: {
    path: { type: 'string', required: true, desc: 'file path relative to the workspace' },
    old_string: { type: 'string', required: true, desc: 'exact text to find' },
    new_string: { type: 'string', required: true, allowEmpty: true, desc: 'replacement text' },
    replace_all: { type: 'boolean', desc: 'replace every occurrence', default: false },
  },
  write_file: {
    path: { type: 'string', required: true, desc: 'file path relative to the workspace' },
    content: { type: 'string', required: true, allowEmpty: true, desc: 'full file content' },
  },
  search_files: {
    pattern: { type: 'string', required: true, desc: 'JavaScript regular expression' },
    path: { type: 'string', desc: 'directory or file to search', default: '.' },
    glob: { type: 'string', desc: 'glob filter on the relative path or basename' },
    ignore_case: { type: 'boolean', desc: 'case-insensitive search', default: false },
    max_results: { type: 'integer', desc: 'maximum matches', default: 100, min: 1, max: 500 },
  },
  todo_write: {
    items: { type: 'array', required: true, desc: 'array of {content, status}' },
  },
};

function coerce(value, type) {
  if (type === 'string') {
    return typeof value === 'string' ? { ok: true, value } : { ok: false };
  }
  if (type === 'number' || type === 'integer') {
    let n;
    if (typeof value === 'number') n = value;
    else if (typeof value === 'string' && value.trim() !== '' && /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(value.trim())) n = Number(value.trim());
    else return { ok: false };
    if (!Number.isFinite(n)) return { ok: false };
    if (type === 'integer') n = Math.trunc(n);
    return { ok: true, value: n };
  }
  if (type === 'boolean') {
    if (typeof value === 'boolean') return { ok: true, value };
    if (value === 'true') return { ok: true, value: true };
    if (value === 'false') return { ok: true, value: false };
    return { ok: false };
  }
  if (type === 'array') {
    return Array.isArray(value) ? { ok: true, value } : { ok: false };
  }
  return { ok: false };
}

function paramList(spec) {
  return Object.entries(spec)
    .map(([name, s]) => `${name} (${s.type}${s.required ? ', required' : ', optional'})`)
    .join('; ');
}

function invalid(tool, message) {
  return {
    ok: false,
    error: `Invalid arguments for ${tool}: ${message}.\nParameters: ${paramList(SPECS[tool])}.`,
  };
}

/**
 * Normalize aliases, apply defaults, coerce and validate arguments. Never throws.
 * Returns { ok: true, args, unknown } or { ok: false, error }.
 */
export function validateToolCall(toolName, rawArgs, config = {}) {
  const spec = SPECS[toolName];
  if (!spec) {
    return {
      ok: false,
      error: `Unknown tool "${toolName}". Available tools: ${Object.keys(SPECS).join(', ')}.`,
    };
  }
  const parsed = parseToolArgs(rawArgs);
  if (!parsed.ok) return invalid(toolName, parsed.error);

  const raw = { ...parsed.value };
  const aliasMap = ALIASES[toolName] || {};
  for (const [from, to] of Object.entries(aliasMap)) {
    if (from in raw && !(to in raw)) raw[to] = raw[from];
    if (from in raw) delete raw[from];
  }
  const unknown = Object.keys(raw).filter((k) => !(k in spec));

  const args = {};
  for (const [name, s] of Object.entries(spec)) {
    let value = raw[name];
    if (value === undefined || value === null) {
      if (s.required) {
        return invalid(
          toolName,
          `missing required argument "${name}"${unknown.length ? ` (unexpected arguments: ${unknown.join(', ')})` : ''}`,
        );
      }
      if ('default' in s) {
        value = typeof s.default === 'function' ? s.default(config) : s.default;
      } else {
        continue;
      }
    }
    const c = coerce(value, s.type);
    if (!c.ok) return invalid(toolName, `argument "${name}" must be ${s.type}, got ${JSON.stringify(value)}`);
    value = c.value;
    if (s.type === 'string' && s.required && !s.allowEmpty && value.trim() === '') {
      return invalid(toolName, `argument "${name}" must not be empty`);
    }
    if (s.type === 'number' || s.type === 'integer') {
      if (s.min !== undefined && value < s.min) value = s.min;
      if (s.max !== undefined && value > s.max) value = s.max;
    }
    args[name] = value;
  }

  if (toolName === 'todo_write') {
    const clean = [];
    for (let i = 0; i < args.items.length; i++) {
      const item = args.items[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return invalid(toolName, `items[${i}] must be an object {content, status}`);
      }
      if (typeof item.content !== 'string' || item.content.trim() === '') {
        return invalid(toolName, `items[${i}].content must be a non-empty string`);
      }
      const status = item.status ?? 'pending';
      if (!['pending', 'in_progress', 'completed'].includes(status)) {
        return invalid(toolName, `items[${i}].status must be pending, in_progress or completed`);
      }
      clean.push({ content: item.content.trim(), status });
    }
    args.items = clean;
  }

  if (toolName === 'read_file' && args.start !== undefined && args.end !== undefined && args.end < args.start) {
    return invalid(toolName, `end (${args.end}) must be >= start (${args.start})`);
  }

  return { ok: true, args, unknown };
}

// ---------------------------------------------------------------------------------------------
// Tool implementations
// ---------------------------------------------------------------------------------------------

function readFileTool(args, ctx) {
  const resolved = guardPath(ctx.cwd, args.path);
  let stat;
  try {
    stat = statSync(resolved);
  } catch {
    throw new Error(`file not found: ${args.path}. Check the path (relative to the workspace) or use search_files.`);
  }
  if (stat.isDirectory()) throw new Error(`${args.path} is a directory, not a file. Use bash ls or search_files.`);
  if (stat.size > 5 * 1024 * 1024) throw new Error(`file is too large (${stat.size} bytes); use bash (sed -n / head / tail) or search_files.`);
  const buf = readFileSync(resolved);
  if (buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) {
    throw new Error(`${args.path} looks like a binary file; read_file only supports text.`);
  }
  const text = buf.toString('utf8');
  const lines = text.split(/\r?\n/);
  if (text.endsWith('\n')) lines.pop();
  const total = lines.length;
  const display = relPath(ctx.cwd, resolved);
  if (total === 0) return `(empty file: ${display})`;
  const maxLines = Number(ctx.config.maxFileReadLines) > 0 ? Number(ctx.config.maxFileReadLines) : 300;
  const startRaw = args.start ?? 1;
  const start = Math.max(1, Math.min(startRaw, total));
  const endRaw = args.end ?? Math.min(total, start + maxLines - 1);
  const end = Math.max(start, Math.min(endRaw, total));
  const width = String(total).length;
  const body = lines
    .slice(start - 1, end)
    .map((line, i) => `${String(start + i).padStart(width)}| ${line}`)
    .join('\n');
  let out = `[${display} lines ${start}-${end} of ${total}]\n${body}`;
  if (end < total) {
    out += `\n[${total - end} more lines. Call read_file with start=${end + 1} to continue.]`;
  }
  if (out.length > 60000) out = truncateMiddle(out, 60000, resolved).text;
  return out;
}

function visibleSnippet(text) {
  return text.replace(/\t/g, '    ');
}

function formatEditResult(display, before, after, count) {
  const a = before.split('\n');
  const b = after.split('\n');
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const removed = a.slice(pre, a.length - suf);
  const added = b.slice(pre, b.length - suf);
  const header = `Edited ${display}: ${count} replacement${count === 1 ? '' : 's'}, -${removed.length} +${added.length} lines`;
  const rows = [];
  rows.push(`@@ -${pre + 1},${removed.length} +${pre + 1},${added.length} @@`);
  const MAX_ROWS = 80;
  const shownRemoved = removed.slice(0, MAX_ROWS);
  const shownAdded = added.slice(0, MAX_ROWS);
  for (const line of shownRemoved) rows.push(`- ${visibleSnippet(line)}`);
  for (const line of shownAdded) rows.push(`+ ${visibleSnippet(line)}`);
  if (removed.length > MAX_ROWS || added.length > MAX_ROWS) {
    rows.push(`[... diff snippet truncated: -${removed.length} +${added.length} lines total ...]`);
  }
  let snippet = rows.join('\n');
  if (snippet.length > 3000) snippet = truncateMiddle(snippet, 3000).text;
  return `${header}\n${snippet}`;
}

function editFileTool(args, ctx) {
  const resolved = guardPath(ctx.cwd, args.path);
  let text;
  try {
    text = readFileSync(resolved, 'utf8');
  } catch {
    throw new Error(`file not found: ${args.path}. Use write_file to create a new file.`);
  }
  const oldStr = args.old_string;
  const newStr = args.new_string;
  if (oldStr === '') throw new Error('old_string must not be empty');
  let count = 0;
  let first = text.indexOf(oldStr);
  let idx = first;
  while (idx !== -1) {
    count++;
    idx = text.indexOf(oldStr, idx + oldStr.length);
  }
  if (count === 0) {
    throw new Error(
      `old_string not found in ${args.path}. Read the file again and copy the exact text, including whitespace and indentation.`,
    );
  }
  if (count > 1 && !args.replace_all) {
    throw new Error(
      `old_string matched ${count} times in ${args.path}. Add surrounding context to make it unique, or set replace_all: true.`,
    );
  }
  const newText =
    count === 1
      ? text.slice(0, first) + newStr + text.slice(first + oldStr.length)
      : text.split(oldStr).join(newStr);
  if (newText === text) {
    return `No change: ${args.path} already contains the requested text.`;
  }
  writeFileSync(resolved, newText, 'utf8');
  const display = relPath(ctx.cwd, resolved);
  ctx.tracking.filesChanged.add(display);
  ctx.tracking.dirtyEdits = (ctx.tracking.dirtyEdits || 0) + 1;
  return formatEditResult(display, text, newText, count);
}

function writeFileTool(args, ctx) {
  const resolved = guardPath(ctx.cwd, args.path);
  try {
    if (statSync(resolved).isDirectory()) throw new Error(`${args.path} is a directory.`);
  } catch (e) {
    if (e.code && e.code !== 'ENOENT') throw e;
  }
  mkdirSync(dirname(resolved), { recursive: true });
  writeFileSync(resolved, args.content, 'utf8');
  const display = relPath(ctx.cwd, resolved);
  ctx.tracking.filesChanged.add(display);
  ctx.tracking.dirtyEdits = (ctx.tracking.dirtyEdits || 0) + 1;
  const lines = countLines(args.content);
  return `Wrote ${display}: ${lines} line${lines === 1 ? '' : 's'}, ${Buffer.byteLength(args.content, 'utf8')} bytes.`;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'build', '.ego', '.venv', 'venv', '__pycache__', 'vendor', '.idea', '.next']);

function globToRegExp(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
  return new RegExp(`^${esc}$`);
}

function searchFilesTool(args, ctx) {
  const resolved = guardPath(ctx.cwd, args.path);
  let re;
  try {
    re = new RegExp(args.pattern, args.ignore_case ? 'i' : '');
  } catch (e) {
    throw new Error(`invalid regex pattern: ${e.message}`);
  }
  let globRe = null;
  let globOnBase = false;
  if (args.glob) {
    globRe = globToRegExp(args.glob.replace(/\\/g, '/'));
    globOnBase = !args.glob.includes('/');
  }
  const maxResults = args.max_results || 100;
  const hits = [];
  let chars = 0;
  let filesScanned = 0;
  let stopped = false;

  const matchesGlob = (display) => {
    if (!globRe) return true;
    return globOnBase ? globRe.test(basename(display)) : globRe.test(display);
  };

  const scanFile = (file) => {
    if (stopped) return;
    let stat;
    try {
      stat = statSync(file);
    } catch {
      return;
    }
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return;
    const display = relPath(ctx.cwd, file);
    if (!matchesGlob(display)) return;
    filesScanned++;
    let buf;
    try {
      buf = readFileSync(file);
    } catch {
      return;
    }
    if (buf.subarray(0, Math.min(buf.length, 1024)).includes(0)) return;
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = re.exec(lines[i]);
      if (!m) continue;
      const row = `${display}:${i + 1}: ${lines[i].trim().slice(0, 240)}`;
      hits.push(row);
      chars += row.length + 1;
      if (hits.length >= maxResults || chars >= 20000) {
        stopped = true;
        break;
      }
    }
  };

  const walk = (dir) => {
    if (stopped) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (stopped) return;
      const full = join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        walk(full);
      } else if (ent.isFile()) {
        scanFile(full);
      }
    }
  };

  let isDir = false;
  try {
    isDir = statSync(resolved).isDirectory();
  } catch {
    throw new Error(`search path not found: ${args.path}`);
  }
  if (isDir) walk(resolved);
  else scanFile(resolved);

  if (hits.length === 0) return `No matches for /${args.pattern}/ in ${args.path} (${filesScanned} files scanned).`;
  let out = hits.join('\n');
  if (stopped) out += `\n[stopped at ${hits.length} matches / ${chars} chars limit; narrow the pattern or path.]`;
  return out;
}

function todoWriteTool(args, ctx) {
  const dir = join(ctx.cwd, '.ego');
  mkdirSync(dir, { recursive: true });
  const mark = { completed: 'x', in_progress: '>', pending: ' ' };
  const body = ['# Task State', '', ...args.items.map((it) => `- [${mark[it.status]}] ${it.content}`), ''].join('\n');
  writeFileSync(join(dir, 'STATE.md'), body, 'utf8');
  ctx.tracking.todo = args.items;
  return `State saved to .ego/STATE.md\n${body.trim()}`;
}

async function bashTool(args, ctx) {
  const res = await runBash(args.command, {
    cwd: ctx.cwd,
    timeoutS: args.timeout,
    maxOutputChars: ctx.config.maxOutputChars,
    outputDir: ctx.config.outputDir,
    shell: ctx.config.shell,
    signal: ctx.signal,
  });
  if (!res.timedOut && !res.aborted && res.exitCode === 0) {
    ctx.tracking.dirtyEdits = 0;
    ctx.tracking.lastVerification = { command: args.command, exitCode: 0, at: Date.now() };
  } else {
    ctx.tracking.lastFailedCommand = {
      command: args.command,
      exitCode: res.exitCode,
      timedOut: res.timedOut,
    };
  }
  return res.output;
}

/** Validate and execute one tool call. Always resolves to a string tool result (errors start with "ERROR:"). */
export async function executeTool(toolName, rawArgs, ctx) {
  const v = validateToolCall(toolName, rawArgs, ctx.config);
  if (!v.ok) return `ERROR: ${v.error}`;
  try {
    switch (toolName) {
      case 'bash':
        return await bashTool(v.args, ctx);
      case 'read_file':
        return readFileTool(v.args, ctx);
      case 'edit_file':
        return editFileTool(v.args, ctx);
      case 'write_file':
        return writeFileTool(v.args, ctx);
      case 'search_files':
        return searchFilesTool(v.args, ctx);
      case 'todo_write':
        return todoWriteTool(v.args, ctx);
      default:
        return `ERROR: Unknown tool "${toolName}".`;
    }
  } catch (e) {
    return `ERROR: ${e.message}`;
  }
}

/** Short human-readable description of a tool call for progress logs. */
export function describeToolCall(toolName, rawArgs) {
  const v = validateToolCall(toolName, rawArgs, {});
  const args = v.ok ? v.args : (() => {
    try {
      const p = parseToolArgs(rawArgs);
      return p.ok ? p.value : {};
    } catch {
      return {};
    }
  })();
  switch (toolName) {
    case 'bash':
      return preview(args.command ?? '', 120);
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
      return preview(JSON.stringify(args), 100);
  }
}
