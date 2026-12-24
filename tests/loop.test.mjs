import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../src/agent.mjs';
import { buildConfig } from '../src/config.mjs';
import { TOOL_DEFS } from '../src/tools.mjs';
import { SYSTEM_PROMPT } from '../src/prompt.mjs';
import { estimateTokens } from '../src/util.mjs';

function completion({ content = '', toolCalls, reasoning, usage }) {
  const message = { role: 'assistant', content };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls && toolCalls.length) message.tool_calls = toolCalls;
  return {
    id: 'mock',
    model: 'deepseek-flash',
    choices: [
      {
        index: 0,
        finish_reason: toolCalls && toolCalls.length ? 'tool_calls' : 'stop',
        message,
      },
    ],
    usage: usage || {
      prompt_tokens: 100,
      completion_tokens: 10,
      prompt_cache_hit_tokens: 50,
      prompt_cache_miss_tokens: 50,
    },
  };
}

function toolCall(id, name, args) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

async function startMock(script) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let json;
      try {
        json = JSON.parse(body || '{}');
      } catch {
        json = {};
      }
      requests.push({ url: req.url, headers: req.headers, body: json });
      const reply = script(json, requests.length - 1);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    requests,
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function makeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-loop-'));
  const cwd = path.join(root, 'work');
  fs.mkdirSync(cwd, { recursive: true });
  return { root, cwd, home: path.join(root, 'home'), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('full loop: write -> bash verify -> final, usage and cache stats, session log', async () => {
  const env = makeEnv();
  const mock = await startMock((body, i) => {
    if (i === 0) {
      return completion({
        content: '',
        reasoning: 'I will write the file first.',
        toolCalls: [toolCall('c1', 'write_file', { path: 'hello.txt', content: 'hello ego\n' })],
      });
    }
    if (i === 1) {
      return completion({
        content: '',
        toolCalls: [
          toolCall('c2', 'bash', {
            command: `node -e "console.log(require('fs').readFileSync('hello.txt','utf8').trim())"`,
          }),
        ],
      });
    }
    return completion({ content: 'done: wrote and verified hello.txt' });
  });
  try {
    const config = buildConfig({
      flags: {
        apiKey: 'test-key',
        baseURL: `http://127.0.0.1:${mock.port}/v1`,
        model: 'deepseek-flash',
        shell: 'bash',
        sessionDir: path.join(env.root, 'sessions'),
        outputDir: path.join(env.root, 'out'),
      },
      env: {},
      home: env.home,
    });
    const agent = new Agent({ config, cwd: env.cwd, sessionId: 'test-full' });
    const res = await agent.run('Create hello.txt and verify it.');
    agent.close();

    assert.equal(res.ok, true);
    assert.match(res.final, /done: wrote and verified hello\.txt/);
    assert.equal(fs.readFileSync(path.join(env.cwd, 'hello.txt'), 'utf8'), 'hello ego\n');
    assert.equal(mock.requests.length, 3);

    // request shape
    const first = mock.requests[0].body;
    assert.equal(first.model, 'deepseek-flash');
    assert.equal(first.parallel_tool_calls, true);
    assert.equal(first.messages[0].role, 'system');
    assert.equal(first.messages[0].content, SYSTEM_PROMPT);
    assert.equal(first.tools.length, TOOL_DEFS.length);
    assert.match(first.messages[1].content, /\[workspace: /);

    // no reasoning_content leaks back to the API
    for (const r of mock.requests) {
      for (const m of r.body.messages) assert.equal('reasoning_content' in m, false);
    }

    // tool result is fed back on the next request
    const second = mock.requests[1].body.messages;
    const toolMsg = second.find((m) => m.role === 'tool');
    assert.ok(toolMsg);
    assert.equal(toolMsg.tool_call_id, 'c1');
    assert.match(toolMsg.content, /Wrote hello\.txt/);
    const bashMsg = mock.requests[2].body.messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c2');
    assert.match(bashMsg.content, /exit_code: 0/);
    assert.match(bashMsg.content, /hello ego/);

    // stats
    assert.equal(res.stats.turns, 3);
    assert.equal(res.stats.toolCalls, 2);
    assert.equal(res.stats.toolErrors, 0);
    assert.equal(res.stats.inputTokens, 300);
    assert.equal(res.stats.outputTokens, 30);
    assert.equal(res.stats.cacheHitTokens, 150);
    assert.equal(res.stats.cacheHitRate, 0.5);

    // session log
    const log = fs.readFileSync(path.join(env.root, 'sessions', 'test-full.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(log[0].type, 'session_start');
    assert.ok(log.some((e) => e.type === 'tool_call' && e.name === 'write_file'));
    assert.ok(log.some((e) => e.type === 'tool_result' && e.name === 'bash'));
    assert.ok(log.some((e) => e.type === 'assistant' && e.reasoning === 'I will write the file first.'));
    assert.equal(log[log.length - 1].type, 'session_end');
  } finally {
    await mock.close();
    env.cleanup();
  }
});

test('verification gate: a "done" answer after edits without bash is sent back to work', async () => {
  const env = makeEnv();
  const mock = await startMock((body, i) => {
    if (i === 0) {
      return completion({
        toolCalls: [toolCall('c1', 'write_file', { path: 'a.txt', content: 'x\n' })],
      });
    }
    if (i === 1) return completion({ content: 'done' }); // model tries to stop without verifying
    if (i === 2) {
      return completion({ toolCalls: [toolCall('c2', 'bash', { command: 'echo verified-ok' })] });
    }
    return completion({ content: 'done verified' });
  });
  try {
    const config = buildConfig({
      flags: {
        apiKey: 'test-key',
        baseURL: `http://127.0.0.1:${mock.port}/v1`,
        shell: 'bash',
        noSession: true,
        outputDir: path.join(env.root, 'out'),
      },
      env: {},
      home: env.home,
    });
    const agent = new Agent({ config, cwd: env.cwd });
    const res = await agent.run('write a.txt');
    assert.equal(res.ok, true);
    assert.equal(res.final, 'done verified');
    assert.equal(mock.requests.length, 4);
    const nudge = mock.requests[2].body.messages.at(-1);
    assert.equal(nudge.role, 'user');
    assert.match(nudge.content, /^\[harness\] Files were changed/);
    assert.equal(res.stats.toolCalls, 2);
    assert.equal(res.stats.toolErrors, 0);
  } finally {
    await mock.close();
    env.cleanup();
  }
});

test('bad tool arguments return an ERROR tool result and the loop recovers', async () => {
  const env = makeEnv();
  const mock = await startMock((body, i) => {
    if (i === 0) {
      // edit_file without old_string
      return completion({
        toolCalls: [toolCall('c1', 'edit_file', { path: 'a.txt', new_string: 'x' })],
      });
    }
    return completion({ content: 'recovered' });
  });
  try {
    const config = buildConfig({
      flags: {
        apiKey: 'test-key',
        baseURL: `http://127.0.0.1:${mock.port}/v1`,
        shell: 'bash',
        noSession: true,
        outputDir: path.join(env.root, 'out'),
      },
      env: {},
      home: env.home,
    });
    const agent = new Agent({ config, cwd: env.cwd });
    const res = await agent.run('edit a.txt');
    assert.equal(res.ok, true);
    assert.equal(res.final, 'recovered');
    assert.equal(res.stats.toolErrors, 1);
    const toolMsg = mock.requests[1].body.messages.find((m) => m.role === 'tool');
    assert.match(toolMsg.content, /^ERROR: Invalid arguments for edit_file: missing required argument "old_string"/);
    assert.match(toolMsg.content, /Parameters:/);
  } finally {
    await mock.close();
    env.cleanup();
  }
});

test('independent read/search calls are sent as parallel tool calls', async () => {
  const env = makeEnv();
  fs.writeFileSync(path.join(env.cwd, 'one.txt'), 'alpha\n');
  fs.writeFileSync(path.join(env.cwd, 'two.txt'), 'beta\n');
  const mock = await startMock((body, i) => {
    if (i === 0) {
      return completion({
        toolCalls: [
          toolCall('r1', 'read_file', { path: 'one.txt' }),
          toolCall('r2', 'read_file', { path: 'two.txt' }),
        ],
      });
    }
    return completion({ content: 'both read' });
  });
  try {
    const config = buildConfig({
      flags: {
        apiKey: 'test-key',
        baseURL: `http://127.0.0.1:${mock.port}/v1`,
        shell: 'bash',
        noSession: true,
        outputDir: path.join(env.root, 'out'),
      },
      env: {},
      home: env.home,
    });
    const agent = new Agent({ config, cwd: env.cwd });
    const res = await agent.run('read both files');
    assert.equal(res.ok, true);
    assert.equal(mock.requests.length, 2);
    const toolMsgs = mock.requests[1].body.messages.filter((m) => m.role === 'tool');
    assert.equal(toolMsgs.length, 2);
    assert.match(toolMsgs[0].content, /alpha/);
    assert.match(toolMsgs[1].content, /beta/);
    assert.equal(res.stats.toolCalls, 2);
  } finally {
    await mock.close();
    env.cleanup();
  }
});

test('compaction summarizes older messages at a user boundary and keeps recent ones', () => {
  const env = makeEnv();
  try {
    const config = buildConfig({
      flags: { apiKey: 'test', noSession: true, keepRecentMessages: 4 },
      env: {},
      home: env.home,
    });
    const agent = new Agent({ config, cwd: env.cwd });
    agent.messages = [
      { role: 'user', content: 'Build the widget. [workspace: /x]' },
      { role: 'assistant', content: '', tool_calls: [toolCall('c1', 'write_file', { path: 'w.txt', content: 'hi' })] },
      { role: 'tool', tool_call_id: 'c1', content: 'Wrote w.txt: 1 line' },
      { role: 'assistant', content: 'I wrote w.txt.' },
      { role: 'user', content: 'Now add tests.' },
      { role: 'assistant', content: '', tool_calls: [toolCall('c2', 'bash', { command: 'node -e "process.exit(0)"' })] },
      { role: 'tool', tool_call_id: 'c2', content: 'exit_code: 0\n(no output)' },
      { role: 'assistant', content: 'Tests pass.' },
    ];
    agent.tracking.filesChanged.add('w.txt');
    agent.tracking.lastVerification = { command: 'node -e "process.exit(0)"', exitCode: 0 };
    const before = agent.messages.length;
    const did = agent.compact();
    assert.equal(did, true);
    assert.ok(agent.messages.length < before);
    assert.match(agent.messages[0].content, /^\[compacted context\]/);
    assert.match(agent.messages[0].content, /Build the widget/);
    assert.match(agent.messages[0].content, /w\.txt/);
    assert.match(agent.messages[0].content, /CALL write_file/);
    assert.equal(agent.messages[1].role, 'user');
    assert.equal(agent.messages[1].content, 'Now add tests.');
    assert.equal(agent.stats.compactions, 1);
    // every assistant tool_calls message is still followed by its tool results
    for (let i = 0; i < agent.messages.length; i++) {
      const m = agent.messages[i];
      if (m.role === 'assistant' && m.tool_calls) {
        for (const tc of m.tool_calls) {
          assert.ok(agent.messages.some((x) => x.role === 'tool' && x.tool_call_id === tc.id));
        }
      }
    }
  } finally {
    env.cleanup();
  }
});

test('context budget triggers automatic compaction in the loop', async () => {
  const env = makeEnv();
  const big = 'x'.repeat(4000);
  const mock = await startMock((body, i) => {
    if (i === 0) {
      return completion({
        toolCalls: [toolCall('c1', 'write_file', { path: 'big.txt', content: big })],
      });
    }
    if (i === 1) {
      return completion({
        toolCalls: [toolCall('c2', 'bash', { command: 'echo ok' })],
      });
    }
    return completion({ content: 'finished' });
  });
  try {
    const base = estimateTokens(SYSTEM_PROMPT) + estimateTokens(TOOL_DEFS);
    const config = buildConfig({
      flags: {
        apiKey: 'test-key',
        baseURL: `http://127.0.0.1:${mock.port}/v1`,
        shell: 'bash',
        noSession: true,
        outputDir: path.join(env.root, 'out'),
        contextBudgetTokens: base + 200,
        keepRecentMessages: 2,
      },
      env: {},
      home: env.home,
    });
    const agent = new Agent({ config, cwd: env.cwd });
    const res = await agent.run('write big.txt then verify');
    assert.equal(res.ok, true);
    assert.equal(res.final, 'finished');
    assert.ok(res.stats.compactions >= 1, `expected compaction, got ${res.stats.compactions}`);
    const someRequestHasCompactedContext = mock.requests.some((r) =>
      r.body.messages.some((m) => typeof m.content === 'string' && m.content.startsWith('[compacted context]')),
    );
    assert.equal(someRequestHasCompactedContext, true);
  } finally {
    await mock.close();
    env.cleanup();
  }
});
