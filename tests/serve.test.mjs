import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'ego.mjs');

function completion({ content = '', toolCalls, usage }) {
  const message = { role: 'assistant', content };
  if (toolCalls && toolCalls.length) message.tool_calls = toolCalls;
  return {
    id: 'mock',
    model: 'deepseek-flash',
    choices: [{ index: 0, finish_reason: toolCalls?.length ? 'tool_calls' : 'stop', message }],
    usage: usage || { prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 50, prompt_cache_miss_tokens: 50 },
  };
}

test('ego serve handles chat over JSON lines with events, result and shutdown', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-serve-'));
  const work = path.join(root, 'work');
  fs.mkdirSync(work, { recursive: true });
  let calls = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls++;
      const reply =
        calls === 1
          ? completion({
              toolCalls: [
                {
                  id: 's1',
                  type: 'function',
                  function: { name: 'write_file', arguments: JSON.stringify({ path: 'from-ui.txt', content: 'hello ui\n' }) },
                },
              ],
            })
          : calls === 2
            ? completion({
                toolCalls: [
                  {
                    id: 's2',
                    type: 'function',
                    function: { name: 'bash', arguments: JSON.stringify({ command: 'echo serve-ok' }) },
                  },
                ],
              })
            : completion({ content: 'done via serve' });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const child = spawn(process.execPath, [BIN, 'serve'], {
    cwd: root,
    env: {
      ...process.env,
      EGO_HOME: path.join(root, 'home'),
      EGO_API_KEY: 'test-key',
      EGO_BASE_URL: `http://127.0.0.1:${port}/v1`,
      EGO_MODEL: 'deepseek-flash',
      EGO_SESSION_DIR: path.join(root, 'sessions'),
      EGO_OUTPUT_DIR: path.join(root, 'out'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const exitPromise = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  const lines = [];
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    buf += c;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) lines.push(JSON.parse(line));
    }
  });
  child.stderr.on('data', () => {});

  const waitFor = async (pred, timeoutMs = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const hit = lines.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`timeout waiting; got ${JSON.stringify(lines)}`);
  };

  try {
    await waitFor((m) => m.type === 'ready');
    child.stdin.write(JSON.stringify({ id: 'r1', type: 'chat', workspace: work, message: 'write from-ui.txt', sessionId: 'ui-test' }) + '\n');
    const result = await waitFor((m) => m.type === 'result' && m.requestId === 'r1');
    assert.equal(result.ok, true);
    assert.equal(result.final, 'done via serve');
    assert.equal(result.sessionId, 'ui-test');
    assert.equal(fs.readFileSync(path.join(work, 'from-ui.txt'), 'utf8'), 'hello ui\n');

    const events = lines.filter((m) => m.type === 'event' && m.requestId === 'r1').map((m) => m.event);
    assert.ok(events.some((e) => e.type === 'tool_call' && e.name === 'write_file'));
    const tr = events.find((e) => e.type === 'tool_result' && e.name === 'write_file');
    assert.ok(tr && tr.ok && tr.content.includes('Wrote from-ui.txt'));
    assert.ok(events.some((e) => e.type === 'assistant_text' && e.text.includes('done via serve')));
    assert.ok(events.some((e) => e.type === 'tool_call' && e.name === 'bash'));
    assert.equal(result.stats.turns, 3, JSON.stringify(result.stats));

    const sessionFile = path.join(root, 'sessions', 'ui-test.jsonl');
    assert.equal(fs.existsSync(sessionFile), true);

    // second message reuses the same agent/session
    child.stdin.write(JSON.stringify({ id: 'r2', type: 'chat', workspace: work, message: 'again', sessionId: 'ui-test' }) + '\n');
    const result2 = await waitFor((m) => m.type === 'result' && m.requestId === 'r2');
    assert.equal(result2.ok, true);
    assert.equal(result2.final, 'done via serve');

    child.stdin.write(JSON.stringify({ id: 'r3', type: 'shutdown' }) + '\n');
    await waitFor((m) => m.type === 'result' && m.requestId === 'r3');
    const code = await Promise.race([
      exitPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('child did not exit after shutdown')), 5000)),
    ]);
    assert.equal(code, 0);
  } finally {
    if (child.exitCode === null) child.kill();
    await new Promise((r) => server.close(r));
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {}
  }
});
