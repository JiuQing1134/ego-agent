import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildConfig } from '../src/config.mjs';

test('provider presets resolve wire format, baseURL, model and provider-specific key env', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ego-cfg-'));
  try {
    const a = buildConfig({ flags: { provider: 'anthropic' }, env: { ANTHROPIC_API_KEY: 'ak' }, home });
    assert.equal(a.provider, 'anthropic');
    assert.equal(a.apiFormat, 'anthropic');
    assert.equal(a.baseURL, 'https://api.anthropic.com');
    assert.equal(a.model, 'claude-sonnet-5-6');
    assert.equal(a.apiKey, 'ak');
    assert.equal(a.apiKeySource, 'ANTHROPIC_API_KEY');

    const o = buildConfig({ flags: { provider: 'openai' }, env: { OPENAI_API_KEY: 'ok' }, home });
    assert.equal(o.apiFormat, 'openai');
    assert.equal(o.baseURL, 'https://api.openai.com/v1');
    assert.equal(o.apiKey, 'ok');
    assert.equal(o.apiKeySource, 'OPENAI_API_KEY');

    const d = buildConfig({ env: { DEEPSEEK_API_KEY: 'dk' }, home });
    assert.equal(d.provider, 'deepseek');
    assert.equal(d.apiFormat, 'openai');
    assert.equal(d.baseURL, 'https://api.deepseek.com/v1');
    assert.equal(d.model, 'deepseek-flash');
    assert.equal(d.apiKey, 'dk');

    const c = buildConfig({
      flags: { provider: 'custom', apiFormat: 'anthropic', baseURL: 'https://proxy.example/anthropic/', model: 'my-claude', apiKey: 'ck' },
      env: {},
      home,
    });
    assert.equal(c.apiFormat, 'anthropic');
    assert.equal(c.baseURL, 'https://proxy.example/anthropic');
    assert.equal(c.model, 'my-claude');
    assert.equal(c.apiKey, 'ck');
    assert.equal(c.apiKeySource, 'flag');

    // env overrides (EGO_PROVIDER etc.)
    const e = buildConfig({ env: { EGO_PROVIDER: 'anthropic', EGO_API_FORMAT: 'openai', EGO_MODEL: 'x', EGO_BASE_URL: 'https://example.test/v1', EGO_API_KEY: 'ek' }, home });
    assert.equal(e.provider, 'anthropic');
    assert.equal(e.apiFormat, 'openai');
    assert.equal(e.model, 'x');
    assert.equal(e.baseURL, 'https://example.test/v1');
    assert.equal(e.apiKey, 'ek');

    assert.throws(() => buildConfig({ flags: { provider: 'nope' }, env: {}, home }), /unknown provider/);
    assert.throws(() => buildConfig({ flags: { provider: 'custom' }, env: {}, home }), /needs a base URL/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
