import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collapseCarriageReturns, estimateTokens, truncateMiddle } from '../src/util.mjs';
import { executeTool, validateToolCall } from '../src/tools.mjs';
import { runBash } from '../src/shell.mjs';

function makeCtx() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-tools-'));
  return {
    cwd,
    config: {
      bashTimeoutS: 300,
      maxOutputChars: 12000,
      maxFileReadLines: 300,
      outputDir: path.join(cwd, '.ego-out'),
      shell: 'bash',
    },
    tracking: { filesChanged: new Set(), dirtyEdits: 0 },
    cleanup: () => fs.rmSync(cwd, { recursive: true, force: true }),
  };
}

test('truncateMiddle keeps head and tail with a marker', () => {
  const text = Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n');
  const r = truncateMiddle(text, 300, '/tmp/full.log');
  assert.equal(r.truncated, true);
  assert.match(r.text, /line 0/);
  assert.match(r.text, /line 399/);
  assert.match(r.text, /chars omitted/);
  assert.match(r.text, /\/tmp\/full\.log/);
  assert.ok(r.text.length < text.length);
  assert.equal(truncateMiddle('short', 300, null).truncated, false);
});

test('collapseCarriageReturns keeps the last frame of progress bars', () => {
  assert.equal(collapseCarriageReturns('10%\r20%\r100%\nnext'), '100%\nnext');
  assert.equal(collapseCarriageReturns('a\r\nb'), 'a\nb');
});

test('validateToolCall accepts common aliases and defaults', () => {
  const r = validateToolCall(
    'edit_file',
    JSON.stringify({ file_path: 'a.txt', old_str: 'x', new_str: 'y' }),
    {},
  );
  assert.equal(r.ok, true);
  assert.equal(r.args.path, 'a.txt');
  assert.equal(r.args.old_string, 'x');
  assert.equal(r.args.new_string, 'y');
  assert.equal(r.args.replace_all, false);

  const bash = validateToolCall('bash', { cmd: 'echo hi', timeout_s: '30' }, { bashTimeoutS: 300 });
  assert.equal(bash.ok, true);
  assert.equal(bash.args.command, 'echo hi');
  assert.equal(bash.args.timeout, 30);

  const def = validateToolCall('bash', { command: 'echo hi' }, { bashTimeoutS: 123 });
  assert.equal(def.args.timeout, 123);
});

test('validateToolCall reports missing arguments with the parameter list', () => {
  const r = validateToolCall('edit_file', { path: 'a.txt', old_string: 'x' }, {});
  assert.equal(r.ok, false);
  assert.match(r.error, /missing required argument "new_string"/);
  assert.match(r.error, /replace_all \(boolean, optional\)/);
  assert.match(r.error, /old_string \(string, required\)/);

  const unknown = validateToolCall('nope', {}, {});
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /Unknown tool "nope"/);
});

test('validateToolCall handles todo_write items', () => {
  const ok = validateToolCall(
    'todo_write',
    { items: [{ content: 'do a' }, { content: 'do b', status: 'completed' }] },
    {},
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.args.items[0].status, 'pending');
  const bad = validateToolCall('todo_write', { items: [{ content: 'x', status: 'weird' }] }, {});
  assert.equal(bad.ok, false);
  assert.match(bad.error, /status must be pending/);
});

test('write / read / edit flow and diff output', async () => {
  const ctx = makeCtx();
  try {
    let out = await executeTool('write_file', { path: 'a.txt', content: 'one\ntwo\nthree\n' }, ctx);
    assert.match(out, /Wrote a\.txt: 3 lines/);
    assert.equal(ctx.tracking.dirtyEdits, 1);

    out = await executeTool('read_file', { path: 'a.txt' }, ctx);
    assert.match(out, /1\| one/);
    assert.match(out, /3\| three/);

    out = await executeTool('edit_file', { path: 'a.txt', old_string: 'two', new_string: 'TWO' }, ctx);
    assert.match(out, /Edited a\.txt: 1 replacement, -1 \+1 lines/);
    assert.match(out, /- two/);
    assert.match(out, /\+ TWO/);
    assert.equal(fs.readFileSync(path.join(ctx.cwd, 'a.txt'), 'utf8'), 'one\nTWO\nthree\n');

    out = await executeTool('edit_file', { path: 'a.txt', old_string: 'missing', new_string: 'x' }, ctx);
    assert.match(out, /^ERROR: old_string not found/);
  } finally {
    ctx.cleanup();
  }
});

test('edit rejects ambiguous matches unless replace_all is set', async () => {
  const ctx = makeCtx();
  try {
    await executeTool('write_file', { path: 'b.txt', content: 'x x x' }, ctx);
    let out = await executeTool('edit_file', { path: 'b.txt', old_string: 'x', new_string: 'y' }, ctx);
    assert.match(out, /^ERROR: old_string matched 3 times/);
    out = await executeTool(
      'edit_file',
      { path: 'b.txt', old_string: 'x', new_string: 'y', replace_all: true },
      ctx,
    );
    assert.match(out, /3 replacements/);
    assert.equal(fs.readFileSync(path.join(ctx.cwd, 'b.txt'), 'utf8'), 'y y y');
  } finally {
    ctx.cleanup();
  }
});

test('file tools refuse paths outside the workspace', async () => {
  const ctx = makeCtx();
  try {
    let out = await executeTool('write_file', { path: '../escape.txt', content: 'x' }, ctx);
    assert.match(out, /^ERROR: path escapes the workspace/);
    out = await executeTool('read_file', { path: '../../etc/passwd' }, ctx);
    assert.match(out, /^ERROR: path escapes the workspace/);
    assert.equal(fs.existsSync(path.join(ctx.cwd, '..', 'escape.txt')), false);
  } finally {
    ctx.cleanup();
  }
});

test('read_file supports line ranges and reports remaining lines', async () => {
  const ctx = makeCtx();
  try {
    const lines = Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join('\n') + '\n';
    await executeTool('write_file', { path: 'big.txt', content: lines }, ctx);
    let out = await executeTool('read_file', { path: 'big.txt', start: 3, end: 5 }, ctx);
    assert.match(out, /lines 3-5 of 10/);
    assert.match(out, /3\| l3/);
    assert.doesNotMatch(out, /6\| l6/);
    assert.match(out, /more lines/);
  } finally {
    ctx.cleanup();
  }
});

test('search_files finds matches and filters by glob', async () => {
  const ctx = makeCtx();
  try {
    await executeTool('write_file', { path: 'src/a.mjs', content: 'const needle = 1;\n' }, ctx);
    await executeTool('write_file', { path: 'src/b.txt', content: 'needle here\n' }, ctx);
    let out = await executeTool('search_files', { pattern: 'needle' }, ctx);
    assert.match(out, /src\/a\.mjs:1:/);
    assert.match(out, /src\/b\.txt:1:/);
    out = await executeTool('search_files', { pattern: 'needle', glob: '*.mjs' }, ctx);
    assert.match(out, /src\/a\.mjs:1:/);
    assert.doesNotMatch(out, /b\.txt/);
    out = await executeTool('search_files', { pattern: '([' }, ctx);
    assert.match(out, /^ERROR: invalid regex/);
  } finally {
    ctx.cleanup();
  }
});

test('todo_write persists .ego/STATE.md', async () => {
  const ctx = makeCtx();
  try {
    const out = await executeTool(
      'todo_write',
      { items: [{ content: 'read code', status: 'completed' }, { content: 'fix bug', status: 'in_progress' }, { content: 'test' }] },
      ctx,
    );
    assert.match(out, /State saved to \.ego\/STATE\.md/);
    const md = fs.readFileSync(path.join(ctx.cwd, '.ego', 'STATE.md'), 'utf8');
    assert.match(md, /- \[x\] read code/);
    assert.match(md, /- \[>\] fix bug/);
    assert.match(md, /- \[ \] test/);
    assert.equal(ctx.tracking.todo.length, 3);
  } finally {
    ctx.cleanup();
  }
});

test('bash runs commands and resets dirtyEdits on success', async () => {
  const ctx = makeCtx();
  try {
    ctx.tracking.dirtyEdits = 2;
    let out = await executeTool('bash', { command: 'echo hello-ego' }, ctx);
    assert.match(out, /exit_code: 0/);
    assert.match(out, /hello-ego/);
    assert.equal(ctx.tracking.dirtyEdits, 0);
    assert.ok(ctx.tracking.lastVerification);

    ctx.tracking.dirtyEdits = 1;
    out = await executeTool('bash', { command: 'echo oops >&2; exit 3' }, ctx);
    assert.match(out, /exit_code: 3/);
    assert.match(out, /oops/);
    assert.equal(ctx.tracking.dirtyEdits, 1);
  } finally {
    ctx.cleanup();
  }
});

test('runBash times out and truncates output', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-bash-'));
  try {
    const slow = await runBash('sleep 5', { cwd, timeoutS: 0.4, shell: 'bash' });
    assert.equal(slow.timedOut, true);
    assert.ok(slow.seconds < 4, `expected timeout under 4s, got ${slow.seconds}s`);

    const noisy = await runBash(
      `node -e "for (let i = 0; i < 300; i++) console.log('line ' + i)"`,
      { cwd, timeoutS: 20, maxOutputChars: 300, shell: 'bash' },
    );
    assert.equal(noisy.exitCode, 0);
    assert.match(noisy.output, /line 0/);
    assert.match(noisy.output, /line 299/);
    assert.match(noisy.output, /chars omitted/);

    const bar = await runBash(`node -e "process.stdout.write('10%\\r50%\\r100%\\n')"`, {
      cwd,
      timeoutS: 20,
      shell: 'bash',
    });
    assert.match(bar.output, /100%/);
    assert.doesNotMatch(bar.output, /10%/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('estimateTokens is monotonic', () => {
  assert.ok(estimateTokens('hello world') >= 2);
  assert.ok(estimateTokens('a'.repeat(1000)) > estimateTokens('a'.repeat(100)));
});
