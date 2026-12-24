#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { buildConfig, maskKey, VERSION } from '../src/config.mjs';
import { Agent } from '../src/agent.mjs';
import { callLLM } from '../src/llm.mjs';
import { detectShell } from '../src/shell.mjs';

const HELP = `ego ${VERSION} — minimal coding agent tuned for DeepSeek models

Usage:
  ego                          In a terminal: start interactive chat (same as "ego chat")
  ego "<task>"                 One-shot: run the task, print the final answer
  ego run "<task>"            Same as above; task "-" reads from stdin
  ego chat                     Interactive multi-turn session (keeps history)
  ego doctor [--ping]          Show config and environment; --ping tests the API

Options:
  --provider <name>            deepseek | openai | anthropic | openrouter | custom (default: deepseek)
  --api-format <format>        openai | anthropic (default from provider preset)
  --model <name>               Model name (default from provider preset)
  --base-url <url>             API base URL (default from provider preset)
  --api-key <key>              API key (prefer EGO_API_KEY / provider-specific env)
  --max-turns <n>              Max model turns per task (default: 60)
  --context-budget <tokens>    Compact history above this estimate (default: 150000)
  --keep-recent <n>            Messages kept verbatim after compaction (default: 8)
  --bash-timeout <seconds>     Default bash timeout (default: 300)
  --max-output-chars <n>       Truncation limit for bash output (default: 12000)
  --cwd <dir>                  Workspace directory (default: current directory)
  --session-dir <dir>          Where session JSONL logs go (default: ~/.ego/sessions)
  --session-id <id>            Session id (default: timestamp + random)
  --no-session                 Do not write a session log
  --verbose                    Show model text and per-turn usage on stderr
  --quiet                      Hide tool progress on stderr
  --no-parallel-tools          Do not send parallel_tool_calls:true
  -h, --help                   Show this help
  -v, --version                Show version

Environment: EGO_API_KEY (or provider-specific: DEEPSEEK_API_KEY / OPENAI_API_KEY /
ANTHROPIC_API_KEY / OPENROUTER_API_KEY), EGO_PROVIDER, EGO_API_FORMAT, EGO_MODEL,
EGO_BASE_URL, EGO_MAX_TURNS, EGO_CONTEXT_BUDGET, EGO_BASH_TIMEOUT,
EGO_MAX_OUTPUT_CHARS, EGO_SESSION_DIR, EGO_OUTPUT_DIR, EGO_SHELL, EGO_HOME.
Config file: ~/.ego/config.json (keys: provider, apiFormat, baseURL, model, apiKey, ...).
`;

function fail(msg) {
  process.stderr.write(`ego: ${msg}\nTry "ego --help".\n`);
  process.exitCode = 2;
}

function parseArgv(argv) {
  const opts = { _: [] };
  const valueFlags = new Map([
    ['--provider', 'provider'],
    ['--api-format', 'apiFormat'],
    ['--model', 'model'],
    ['--base-url', 'baseUrl'],
    ['--api-key', 'apiKey'],
    ['--max-turns', 'maxTurns'],
    ['--context-budget', 'contextBudget'],
    ['--keep-recent', 'keepRecent'],
    ['--bash-timeout', 'bashTimeout'],
    ['--max-output-chars', 'maxOutputChars'],
    ['--request-timeout-ms', 'requestTimeoutMs'],
    ['--cwd', 'cwd'],
    ['--session-dir', 'sessionDir'],
    ['--session-id', 'sessionId'],
    ['--output-dir', 'outputDir'],
    ['--shell', 'shell'],
    ['--temperature', 'temperature'],
    ['--max-tokens', 'maxTokens'],
  ]);
  const boolFlags = new Map([
    ['--no-session', ['noSession', true]],
    ['--verbose', ['verbose', true]],
    ['--quiet', ['quiet', true]],
    ['--no-parallel-tools', ['noParallelTools', true]],
    ['--ping', ['ping', true]],
    ['--print', ['print', true]],
    ['-p', ['print', true]],
    ['--help', ['help', true]],
    ['-h', ['help', true]],
    ['--version', ['version', true]],
    ['-v', ['version', true]],
  ]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      opts._.push(...argv.slice(i + 1));
      break;
    }
    if (valueFlags.has(a)) {
      const key = valueFlags.get(a);
      if (i + 1 >= argv.length) throw new Error(`missing value for ${a}`);
      opts[key] = argv[++i];
      continue;
    }
    if (a.startsWith('--') && a.includes('=')) {
      const eq = a.indexOf('=');
      const name = a.slice(0, eq);
      if (!valueFlags.has(name)) throw new Error(`unknown option: ${name}`);
      opts[valueFlags.get(name)] = a.slice(eq + 1);
      continue;
    }
    if (boolFlags.has(a)) {
      const [key, val] = boolFlags.get(a);
      opts[key] = val;
      continue;
    }
    if (a.startsWith('-') && a !== '-') throw new Error(`unknown option: ${a}`);
    opts._.push(a);
  }
  return opts;
}

function makeConfig(opts) {
  const flags = {};
  if (opts.provider !== undefined) flags.provider = opts.provider;
  if (opts.apiFormat !== undefined) flags.apiFormat = opts.apiFormat;
  if (opts.model !== undefined) flags.model = opts.model;
  if (opts.baseUrl !== undefined) flags.baseURL = opts.baseUrl;
  if (opts.apiKey !== undefined) flags.apiKey = opts.apiKey;
  if (opts.maxTurns !== undefined) flags.maxTurns = Number(opts.maxTurns);
  if (opts.contextBudget !== undefined) flags.contextBudgetTokens = Number(opts.contextBudget);
  if (opts.keepRecent !== undefined) flags.keepRecentMessages = Number(opts.keepRecent);
  if (opts.bashTimeout !== undefined) flags.bashTimeoutS = Number(opts.bashTimeout);
  if (opts.maxOutputChars !== undefined) flags.maxOutputChars = Number(opts.maxOutputChars);
  if (opts.requestTimeoutMs !== undefined) flags.requestTimeoutMs = Number(opts.requestTimeoutMs);
  if (opts.temperature !== undefined) flags.temperature = Number(opts.temperature);
  if (opts.maxTokens !== undefined) flags.maxTokens = Number(opts.maxTokens);
  if (opts.sessionDir !== undefined) flags.sessionDir = opts.sessionDir;
  if (opts.outputDir !== undefined) flags.outputDir = opts.outputDir;
  if (opts.shell !== undefined) flags.shell = opts.shell;
  if (opts.noSession) flags.noSession = true;
  if (opts.noParallelTools) flags.parallelToolCalls = false;
  for (const [k, v] of Object.entries(flags)) {
    if (typeof v === 'number' && !Number.isFinite(v)) throw new Error(`invalid numeric value for ${k}`);
  }
  return buildConfig({ flags });
}

function formatStats(t) {
  const pct = t.inputTokens > 0 ? ((t.cacheHitRate || 0) * 100).toFixed(1) : '0.0';
  const secs = ((t.elapsedMs || 0) / 1000).toFixed(1);
  return (
    `[ego] turns=${t.turns} tools=${t.toolCalls}` +
    (t.toolErrors ? ` (errors=${t.toolErrors})` : '') +
    ` tokens=${t.inputTokens}in/${t.outputTokens}out cache_hit=${pct}%` +
    ` elapsed=${secs}s compactions=${t.compactions}`
  );
}

function makePrinter(opts) {
  return (ev) => {
    if (opts.quiet) return;
    switch (ev.type) {
      case 'tool_call':
        process.stderr.write(`[ego] -> ${ev.name}(${ev.summary})\n`);
        break;
      case 'tool_result':
        process.stderr.write(
          `[ego] <- ${ev.ok ? 'ok' : 'ERROR'} ${ev.ms}ms${ev.ok ? '' : ` ${ev.preview}`}\n`,
        );
        break;
      case 'verify_nudge':
        process.stderr.write(`[ego] ! edits not verified yet — asking model to run a check (${ev.attempt}/2)\n`);
        break;
      case 'compaction':
        process.stderr.write(`[ego] ~ compacted ${ev.summarized} messages (kept ${ev.kept})\n`);
        break;
      case 'limit':
        process.stderr.write(`[ego] ! ${ev.message}\n`);
        break;
      case 'assistant_text':
        if (opts.verbose) process.stderr.write(`[ego] assistant: ${ev.text.replace(/\s+/g, ' ').slice(0, 300)}\n`);
        break;
      case 'usage':
        if (opts.verbose) {
          process.stderr.write(
            `[ego] turn ${ev.turn}: in=${ev.usage.input} out=${ev.usage.output} cache_hit=${ev.usage.hit} cache_miss=${ev.usage.miss}\n`,
          );
        }
        break;
      default:
        break;
    }
  };
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

async function runOneShot(task, cfg, opts) {
  const cwd = path.resolve(opts.cwd || process.cwd());
  if (!fs.existsSync(cwd)) {
    process.stderr.write(`ego: workspace not found: ${cwd}\n`);
    return 1;
  }
  const ac = new AbortController();
  const onSig = () => ac.abort();
  process.once('SIGINT', onSig);
  const agent = new Agent({
    config: cfg,
    cwd,
    signal: ac.signal,
    onEvent: makePrinter(opts),
    sessionId: opts.sessionId,
  });
  try {
    const res = await agent.run(task);
    if (res.final) process.stdout.write(res.final.replace(/\s+$/, '') + '\n');
    if (!res.ok) process.stderr.write(`[ego] FAILED: ${res.error || 'unknown error'}\n`);
    process.stderr.write(formatStats(res.stats || agent.totals()) + (agent.sessionFile ? ` session=${agent.sessionFile}` : '') + '\n');
    return res.ok ? 0 : 1;
  } catch (e) {
    process.stderr.write(`[ego] ERROR: ${e.message}\n`);
    return 1;
  } finally {
    agent.close();
    process.removeListener('SIGINT', onSig);
  }
}

async function runChat(cfg, opts) {
  const cwd = path.resolve(opts.cwd || process.cwd());
  if (!fs.existsSync(cwd)) {
    process.stderr.write(`ego: workspace not found: ${cwd}\n`);
    return 1;
  }
  const ac = new AbortController();
  let currentAbort = ac;
  const onSig = () => currentAbort.abort();
  process.on('SIGINT', onSig);

  const agent = new Agent({
    config: cfg,
    cwd,
    signal: ac.signal,
    onEvent: makePrinter(opts),
    sessionId: opts.sessionId,
  });

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q) => new Promise((resolve) => rl.question(q, resolve));
  process.stderr.write(`ego ${VERSION} chat — workspace: ${cwd}\n(/help for commands, /exit to quit)\n`);

  try {
    for (;;) {
      let line;
      try {
        line = await ask('ego> ');
      } catch {
        break;
      }
      const text = (line || '').trim();
      if (!text) continue;
      if (text === '/exit' || text === '/quit') break;
      if (text === '/help') {
        process.stderr.write('Commands: /exit, /quit, /help, /stats\n');
        continue;
      }
      if (text === '/stats') {
        process.stderr.write(formatStats(agent.totals()) + '\n');
        continue;
      }
      currentAbort = new AbortController();
      agent.signal = currentAbort.signal;
      try {
        const res = await agent.run(text);
        if (res.final) process.stdout.write(res.final.replace(/\s+$/, '') + '\n');
        if (!res.ok) process.stderr.write(`[ego] FAILED: ${res.error || 'unknown error'}\n`);
        process.stderr.write(formatStats(res.stats || agent.totals()) + '\n');
      } catch (e) {
        process.stderr.write(`[ego] ERROR: ${e.message}\n`);
      }
    }
  } finally {
    rl.close();
    process.removeListener('SIGINT', onSig);
    agent.close();
    if (agent.sessionFile) process.stderr.write(`[ego] session=${agent.sessionFile}\n`);
  }
  return 0;
}

async function runDoctor(cfg, opts) {
  const cwd = path.resolve(opts.cwd || process.cwd());
  const sh = detectShell(cfg.shell);
  const lines = [
    `ego ${VERSION}`,
    `node ${process.version} (${process.platform} ${process.arch})`,
    `workspace: ${cwd}`,
    `provider: ${cfg.provider} (${cfg.providerLabel}) · apiFormat: ${cfg.apiFormat}`,
    `model: ${cfg.model}`,
    `baseURL: ${cfg.baseURL}`,
    `apiKey: ${cfg.apiKey ? `${maskKey(cfg.apiKey)} (from ${cfg.apiKeySource})` : 'MISSING — set EGO_API_KEY / DEEPSEEK_API_KEY or ~/.ego/config.json'}`,
    `shell: ${sh.kind} (${sh.file})`,
    `sessionDir: ${cfg.sessionDir}${cfg.noSession ? ' (disabled)' : ''}`,
    `outputDir: ${cfg.outputDir}`,
    `maxTurns=${cfg.maxTurns} contextBudgetTokens=${cfg.contextBudgetTokens} bashTimeoutS=${cfg.bashTimeoutS} maxOutputChars=${cfg.maxOutputChars}`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
  if (!opts.ping) return 0;
  if (!cfg.apiKey) {
    process.stderr.write('ego doctor: cannot ping without an API key\n');
    return 1;
  }
  const started = Date.now();
  try {
    const res = await callLLM({
      config: { ...cfg, maxTokens: 64, temperature: 0 },
      messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
      tools: null,
    });
    process.stdout.write(
      `ping: OK ${Date.now() - started}ms model=${res.model} reply=${JSON.stringify(res.message.content.trim().slice(0, 40))} usage=${res.usage.input}in/${res.usage.output}out\n`,
    );
    return 0;
  } catch (e) {
    process.stderr.write(`ping: FAIL ${e.message}\n`);
    return 1;
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgv(process.argv.slice(2));
  } catch (e) {
    fail(e.message);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (opts.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (opts._.length === 0) {
    if (process.stdin.isTTY) {
      let chatCfg;
      try {
        chatCfg = makeConfig(opts);
      } catch (e) {
        fail(e.message);
        return 2;
      }
      return runChat(chatCfg, opts);
    }
    process.stdout.write(HELP);
    return 0;
  }

  const first = opts._[0];
  let command = null;
  let rest = opts._.slice();
  if (first === 'run') {
    command = 'run';
    rest = rest.slice(1);
  } else if (first === 'chat') {
    command = 'chat';
    rest = rest.slice(1);
  } else if (first === 'doctor') {
    command = 'doctor';
    rest = rest.slice(1);
  } else if (first === 'serve') {
    command = 'serve';
    rest = rest.slice(1);
  } else {
    command = 'run';
  }

  let cfg;
  try {
    cfg = makeConfig(opts);
  } catch (e) {
    fail(e.message);
    return 2;
  }

  if (command === 'doctor') return runDoctor(cfg, opts);
  if (command === 'chat') return runChat(cfg, opts);
  if (command === 'serve') {
    const { startServer } = await import('../src/server.mjs');
    startServer({ config: cfg });
    process.once('SIGINT', () => process.exit(0));
    return new Promise(() => {}); // keep running until stdin closes / shutdown
  }

  // one-shot
  let task = rest.join(' ').trim();
  if (task === '-' || (task === '' && !process.stdin.isTTY)) {
    task = (await readStdin()).trim();
  }
  if (!task) {
    fail('missing task');
    return 2;
  }
  return runOneShot(task, cfg, opts);
}

main()
  .then((code) => {
    process.exitCode = typeof code === 'number' ? code : 0;
  })
  .catch((e) => {
    process.stderr.write(`ego: fatal: ${e?.stack || e}\n`);
    process.exitCode = 1;
  });
