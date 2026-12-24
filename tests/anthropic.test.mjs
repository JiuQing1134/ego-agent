import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../src/agent.mjs';
import { buildConfig } from '../src/config.mjs';
import { SYSTEM_PROMPT } from '../src/prompt.mjs';

function message(blocks, stopReason = 'end_turn', usage) {
  return {
    id: 'msg_mock',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-6',
    content: blocks,
    stop_reason: stopReason,
    usage:
      usage ||
      { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 40, cache_creation_input_tokens: 10 },
  };
}

test('anthropic provider: /v1/messages wire format, tool_use/tool_result conversion, cache usage', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-anthropic-'));
  const work = path.join(root, 'work');
  fs.mkdirSync(work, { recursive: true });

  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const json = JSON.parse(body || '{}');
      requests.push({ url: req.url, headers: req.headers, body: json });
      const i = requests.length - 1;
      let reply;
      if (i === 0) {
        reply = message(
          [
            { type: 'thinking', thinking: 'I should write the file.' },
            { type: 'tool_use', id: 'toolu_w1', name: 'write_file', input: { path: 'hello.txt', content: 'hi claude\n' } },
          ],
          'tool_use',
        );
      } else if (i === 1) {
        reply = message(
          [
            {
              type: 'tool_use',
              id: 'toolu_b1',
              name: 'bash',
              input: { command: `node -e "console.log(require('fs').readFileSync('hello.txt','utf8').trim())"` },
            },
          ],
          'tool_use',
        );
      } else {
        reply = message([{ type: 'text', text: 'done with claude protocol' }], 'end_turn');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  try {
    const config = buildConfig({
      flags: {
        provider: 'anthropic',
        apiKey: 'test-anthropic-key',
        baseURL: `http://127.0.0.1:${port}`,
        model: 'claude-sonnet-5-6',
        shell: 'bash',
        sessionDir: path.join(root, 'sessions'),
        outputDir: path.join(root, 'out'),
        noSession: true,
      },
      env: {},
      home: path.join(root, 'home'),
    });
    assert.equal(config.apiFormat, 'anthropic');
    assert.equal(config.maxTokens, null);

    const agent = new Agent({ config, cwd: work });
    const res = await agent.run('Write hello.txt and verify it.');
    assert.equal(res.ok, true);
    assert.equal(res.final, 'done with claude protocol');
    assert.equal(fs.readFileSync(path.join(work, 'hello.txt'), 'utf8'), 'hi claude\n');
    assert.equal(requests.length, 3);

    // 1. URL + headers + request shape
    const r0 = requests[0];
    assert.equal(r0.url, '/v1/messages');
    assert.equal(r0.headers['x-api-key'], 'test-anthropic-key');
    assert.ok(r0.headers['anthropic-version']);
    assert.equal(r0.headers.authorization, undefined);
    assert.equal(r0.body.model, 'claude-sonnet-5-6');
    assert.equal(r0.body.max_tokens, 8192);
    assert.equal(r0.body.system, SYSTEM_PROMPT);
    assert.equal(r0.body.stream, undefined);
    assert.equal(r0.body.parallel_tool_calls, undefined);
    assert.ok(Array.isArray(r0.body.tools));
    const toolNames = r0.body.tools.map((t) => t.name);
    assert.deepEqual(toolNames, ['bash', 'read_file', 'edit_file', 'write_file', 'search_files', 'todo_write']);
    assert.ok(r0.body.tools[0].input_schema && r0.body.tools[0].input_schema.type === 'object');
    assert.equal(r0.body.messages[0].role, 'user');
    assert.match(String(r0.body.messages[0].content), /\[workspace: /);
    // no OpenAI-style system/tool roles leak into messages
    for (const m of r0.body.messages) assert.ok(m.role === 'user' || m.role === 'assistant');

    // 2. assistant tool_use + user tool_result blocks on the next request
    const msgs1 = requests[1].body.messages;
    const assistant1 = msgs1.find((m) => m.role === 'assistant');
    assert.ok(assistant1);
    const toolUse = assistant1.content.find((b) => b.type === 'tool_use');
    assert.equal(toolUse.id, 'toolu_w1');
    assert.equal(toolUse.name, 'write_file');
    assert.deepEqual(toolUse.input, { path: 'hello.txt', content: 'hi claude\n' });
    const userAfter = msgs1[msgs1.indexOf(assistant1) + 1];
    assert.equal(userAfter.role, 'user');
    assert.ok(Array.isArray(userAfter.content));
    const toolResult = userAfter.content.find((b) => b.type === 'tool_result');
    assert.ok(toolResult);
    assert.equal(toolResult.tool_use_id, 'toolu_w1');
    assert.match(toolResult.content, /Wrote hello\.txt/);
    assert.ok(!('tool_call_id' in userAfter));

    // 3. second tool_use/tool_result pair, then final text
    const msgs2 = requests[2].body.messages;
    const toolUses = msgs2.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_use');
    assert.equal(toolUses.length, 2);
    const toolResults = msgs2.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result');
    assert.equal(toolResults.length, 2);
    assert.equal(toolResults[1].tool_use_id, 'toolu_b1');
    assert.match(toolResults[1].content, /hi claude/);

    // 4. usage mapping: (input_tokens 100 + cache_read 40 + cache_creation 10) = 150 input, 40 cache hit each turn
    assert.equal(res.stats.inputTokens, 450);
    assert.equal(res.stats.outputTokens, 60);
    assert.equal(res.stats.cacheHitTokens, 120);
    assert.equal(res.stats.cacheMissTokens, 330);
    assert.ok(Math.abs(res.stats.cacheHitRate - 120 / 450) < 1e-9);
    assert.equal(res.stats.toolCalls, 2);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
