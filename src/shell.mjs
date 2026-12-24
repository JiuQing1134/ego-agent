import { spawn, spawnSync } from 'node:child_process';
import { openSync, closeSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { collapseCarriageReturns, truncateMiddle } from './util.mjs';

let cachedShell = null;

/**
 * Pick the shell used by bash(). On Windows, use bash (Git Bash) when available, otherwise cmd.exe.
 * `configured` can be 'bash', 'sh', 'cmd', or a custom executable path.
 */
export function detectShell(configured) {
  if (configured) {
    if (configured === 'bash') return { kind: 'bash', file: 'bash', args: (c) => ['-c', c] };
    if (configured === 'sh') return { kind: 'sh', file: '/bin/sh', args: (c) => ['-c', c] };
    if (configured === 'cmd') return { kind: 'cmd', file: process.env.ComSpec || 'cmd.exe', args: (c) => ['/d', '/s', '/c', c] };
    return { kind: 'custom', file: configured, args: (c) => ['-c', c] };
  }
  if (cachedShell) return cachedShell;
  if (process.platform === 'win32') {
    let hasBash = false;
    try {
      hasBash = spawnSync('bash', ['-c', 'exit 0'], { stdio: 'ignore', windowsHide: true }).status === 0;
    } catch {
      hasBash = false;
    }
    cachedShell = hasBash
      ? { kind: 'bash', file: 'bash', args: (c) => ['-c', c] }
      : { kind: 'cmd', file: process.env.ComSpec || 'cmd.exe', args: (c) => ['/d', '/s', '/c', c] };
  } else {
    cachedShell = existsSync('/bin/bash')
      ? { kind: 'bash', file: '/bin/bash', args: (c) => ['-c', c] }
      : { kind: 'sh', file: '/bin/sh', args: (c) => ['-c', c] };
  }
  return cachedShell;
}

function sendSignal(pid, sig) {
  try {
    process.kill(pid, sig);
  } catch {}
}

/**
 * Stop the foreground process on timeout/abort.
 * - Windows: taskkill /T kills the tree.
 * - POSIX: SIGINT to the whole group (background `cmd &` jobs ignore it), then SIGKILL only
 *   foreground members (plus the shell) after a grace period, so daemons survive.
 */
function killTree(child) {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {}
    return;
  }
  sendSignal(-pid, 'SIGINT');
  setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      const out = spawnSync('ps', ['-A', '-o', 'pid=,pgid='], { encoding: 'utf8' }).stdout || '';
      for (const line of out.split('\n')) {
        const [memberPid, group] = line.trim().split(/\s+/).map(Number);
        if (group !== pid || !(memberPid > 0)) continue;
        let ignoresInt = false;
        try {
          const status = readFileSync(`/proc/${memberPid}/status`, 'utf8');
          const mask = /SigIgn:\s*([0-9a-f]+)/.exec(status)?.[1];
          if (mask !== undefined) ignoresInt = (BigInt(`0x${mask}`) & 2n) !== 0n;
        } catch {}
        if (memberPid === pid || !ignoresInt) sendSignal(memberPid, 'SIGKILL');
      }
      sendSignal(pid, 'SIGKILL');
    } catch {
      sendSignal(pid, 'SIGKILL');
    }
  }, 2000);
}

let runCounter = 0;

/**
 * Run a shell command in `cwd` with a timeout. Output goes to a file (never a pipe), so a chatty
 * or background job cannot block or SIGPIPE the call. Returns shaped output for the model.
 */
export async function runBash(command, opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const timeoutS = Number(opts.timeoutS) > 0 ? Number(opts.timeoutS) : 300;
  const maxChars = Number(opts.maxOutputChars) > 0 ? Number(opts.maxOutputChars) : 12000;
  const outputDir = opts.outputDir || join(os.tmpdir(), 'ego-output');
  mkdirSync(outputDir, { recursive: true });
  const outputFile = join(outputDir, `run-${process.pid}-${++runCounter}.log`);
  const fd = openSync(outputFile, 'w');
  const sh = detectShell(opts.shell);
  const started = Date.now();

  let child;
  try {
    child = spawn(sh.file, sh.args(String(command)), {
      cwd,
      stdio: ['ignore', fd, fd],
      env: { ...process.env, ...(opts.env || {}) },
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
  } finally {
    closeSync(fd);
  }

  let exitCode = null;
  let termSignal = null;
  let spawnError = null;
  let timedOut = false;
  let aborted = false;
  let settled = false;

  const exited = new Promise((resolve) => {
    child.once('error', (err) => {
      spawnError = err;
      if (!settled) {
        settled = true;
        resolve();
      }
    });
    child.once('exit', (code, signal) => {
      exitCode = code;
      termSignal = signal;
      if (!settled) {
        settled = true;
        resolve();
      }
    });
  });

  let timer = null;
  const timeoutHit = new Promise((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      resolve('timeout');
    }, timeoutS * 1000);
  });

  const onAbort = () => {
    aborted = true;
    killTree(child);
  };
  if (opts.signal) {
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
  }

  const outcome = await Promise.race([exited.then(() => 'exit'), timeoutHit]);
  if (outcome === 'timeout') {
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
  }
  if (timer) clearTimeout(timer);
  if (opts.signal) opts.signal.removeEventListener('abort', onAbort);

  let raw = '';
  try {
    raw = readFileSync(outputFile, 'utf8');
  } catch {}
  const cleaned = collapseCarriageReturns(raw);
  const cut = truncateMiddle(cleaned, maxChars, outputFile);

  const seconds = (Date.now() - started) / 1000;
  let head;
  if (spawnError) {
    head = `exit_code: null\nspawn error: ${spawnError.message}`;
  } else if (timedOut) {
    head = `exit_code: ${exitCode === null ? 'null' : exitCode}\ntimed_out: true (${timeoutS}s limit; foreground stopped, background jobs may still be running)`;
  } else if (aborted) {
    head = `exit_code: null\naborted: true`;
  } else {
    head = `exit_code: ${exitCode}${termSignal ? ` (signal ${termSignal})` : ''}\nelapsed: ${seconds.toFixed(2)}s`;
  }
  const body = cut.text.replace(/\s+$/, '') === '' ? '(no output)' : cut.text.replace(/\s+$/, '');
  const output = `${head}\n${body}`;

  return {
    exitCode,
    timedOut,
    aborted,
    seconds,
    output,
    outputFile,
    rawChars: raw.length,
    truncated: cut.truncated,
  };
}
