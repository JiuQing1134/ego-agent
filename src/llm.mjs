import { preview, sleep, uid } from './util.mjs';

export class LLMError extends Error {
  constructor(message, { status = null, body = '', retryable = false } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.body = body;
    this.retryable = retryable;
  }
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const MAX_RETRIES = 2;

function numOr0(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// ---------------------------------------------------------------------------------------------
// Usage normalization (both protocols -> { input, output, hit, miss, reasoning })
// ---------------------------------------------------------------------------------------------

export function normalizeUsage(u = {}) {
  const input = numOr0(u.prompt_tokens ?? u.input_tokens);
  const output = numOr0(u.completion_tokens ?? u.output_tokens);
  let hit = u.prompt_cache_hit_tokens;
  if (hit === undefined) hit = u.prompt_tokens_details?.cached_tokens;
  if (hit === undefined) hit = u.input_tokens_details?.cached_tokens;
  let miss = u.prompt_cache_miss_tokens;
  if (miss === undefined) miss = Math.max(0, input - numOr0(hit));
  const reasoning = numOr0(u.completion_tokens_details?.reasoning_tokens ?? u.reasoning_tokens);
  return { input, output, hit: numOr0(hit), miss: numOr0(miss), reasoning, raw: u };
}

/** Anthropic reports non-cached input in `input_tokens`; cache reads/writes are separate fields. */
export function normalizeAnthropicUsage(u = {}) {
  const fresh = numOr0(u.input_tokens);
  const creation = numOr0(u.cache_creation_input_tokens);
  const hit = numOr0(u.cache_read_input_tokens);
  const input = fresh + creation + hit;
  const output = numOr0(u.output_tokens);
  return { input, output, hit, miss: fresh + creation, reasoning: 0, raw: u };
}

// ---------------------------------------------------------------------------------------------
// OpenAI-compatible wire format
// ---------------------------------------------------------------------------------------------

/** Strip harness-only fields (reasoning_content) from messages before sending them back. */
export function cleanMessagesForApi(messages) {
  return messages.map((m) => {
    if (m.role === 'assistant') {
      const out = { role: 'assistant', content: m.content ?? '' };
      if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
        out.tool_calls = m.tool_calls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.function?.name ?? '',
            arguments:
              typeof tc.function?.arguments === 'string'
                ? tc.function.arguments
                : JSON.stringify(tc.function?.arguments ?? {}),
          },
        }));
      }
      return out;
    }
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.tool_call_id, content: String(m.content ?? '') };
    }
    return { role: m.role, content: String(m.content ?? '') };
  });
}

function normalizeToolCalls(rawCalls) {
  if (!Array.isArray(rawCalls)) return [];
  return rawCalls.map((tc, i) => {
    const rawArgs = tc.function?.arguments ?? tc.arguments ?? '{}';
    return {
      id: tc.id || `call_${i}_${uid()}`,
      type: 'function',
      function: {
        name: tc.function?.name ?? tc.name ?? '',
        arguments: typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs ?? {}),
      },
    };
  });
}

export function parseOpenAIResponse(json, fallbackModel) {
  const choice = json?.choices?.[0];
  if (!choice || !choice.message) {
    throw new LLMError(`response has no choices[0].message: ${preview(JSON.stringify(json), 400)}`);
  }
  const msg = choice.message;
  return {
    message: {
      role: 'assistant',
      content: typeof msg.content === 'string' ? msg.content : msg.content == null ? '' : String(msg.content),
      reasoning: typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '',
      tool_calls: normalizeToolCalls(msg.tool_calls),
    },
    usage: normalizeUsage(json.usage || {}),
    finishReason: choice.finish_reason ?? null,
    model: json.model ?? fallbackModel,
    raw: json,
  };
}

function chatURL(baseURL) {
  const b = String(baseURL).replace(/\/+$/, '');
  return `${b}/chat/completions`;
}

// ---------------------------------------------------------------------------------------------
// Anthropic Messages wire format
// ---------------------------------------------------------------------------------------------

/** Convert internal chat messages (OpenAI-like) into Anthropic's system + messages blocks. */
export function toAnthropicMessages(messages) {
  let system = '';
  const out = [];

  const pushUserText = (text) => {
    if (text === '') return;
    const last = out[out.length - 1];
    if (last && last.role === 'user') {
      if (typeof last.content === 'string') last.content += `\n\n${text}`;
      else last.content.push({ type: 'text', text });
    } else {
      out.push({ role: 'user', content: text });
    }
  };

  for (const m of messages) {
    if (m.role === 'system') {
      system += `${system ? '\n\n' : ''}${String(m.content ?? '')}`;
      continue;
    }
    if (m.role === 'user') {
      pushUserText(String(m.content ?? ''));
      continue;
    }
    if (m.role === 'assistant') {
      const blocks = [];
      if (m.content && String(m.content).trim() !== '') blocks.push({ type: 'text', text: String(m.content) });
      for (const tc of m.tool_calls || []) {
        let input = {};
        const raw = tc.function?.arguments ?? '{}';
        try {
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed;
        } catch {}
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.function?.name ?? '', input });
      }
      if (blocks.length === 0) blocks.push({ type: 'text', text: '(empty)' });
      out.push({ role: 'assistant', content: blocks });
      continue;
    }
    if (m.role === 'tool') {
      const text = String(m.content ?? '');
      const block = { type: 'tool_result', tool_use_id: m.tool_call_id, content: text };
      if (/^\s*ERROR:/.test(text)) block.is_error = true;
      const last = out[out.length - 1];
      if (last && last.role === 'user' && Array.isArray(last.content)) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    }
  }
  return { system, messages: out };
}

export function toAnthropicTools(tools) {
  return (tools || []).map((t) => ({
    name: t.function?.name ?? t.name,
    description: t.function?.description || '',
    input_schema: t.function?.parameters || { type: 'object', properties: {} },
  }));
}

export function parseAnthropicResponse(json, fallbackModel) {
  if (!json || !Array.isArray(json.content)) {
    const msg = json?.error?.message || preview(JSON.stringify(json), 400);
    throw new LLMError(`Anthropic API error: ${msg}`, { status: 200, body: JSON.stringify(json) });
  }
  let text = '';
  let reasoning = '';
  const toolCalls = [];
  for (const block of json.content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text') {
      text += block.text || '';
    } else if (block.type === 'thinking') {
      reasoning += block.thinking || '';
    } else if (block.type === 'tool_use') {
      toolCalls.push({
        id: block.id || `call_${toolCalls.length}_${uid()}`,
        type: 'function',
        function: {
          name: block.name || '',
          arguments: JSON.stringify(block.input ?? {}),
        },
      });
    }
  }
  const stop = json.stop_reason;
  const finishReason = stop === 'tool_use' ? 'tool_calls' : stop === 'max_tokens' ? 'length' : 'stop';
  return {
    message: { role: 'assistant', content: text, reasoning, tool_calls: toolCalls },
    usage: normalizeAnthropicUsage(json.usage || {}),
    finishReason,
    model: json.model ?? fallbackModel,
    raw: json,
  };
}

function anthropicMessagesURL(baseURL) {
  const b = String(baseURL).replace(/\/+$/, '');
  return /\/v1$/.test(b) ? `${b}/messages` : `${b}/v1/messages`;
}

// ---------------------------------------------------------------------------------------------
// Unified request builder + sender
// ---------------------------------------------------------------------------------------------

export function buildRequest(config, messages, tools) {
  if (config.apiFormat === 'anthropic') {
    const { system, messages: anthMessages } = toAnthropicMessages(messages);
    const body = {
      model: config.model,
      max_tokens: Number(config.maxTokens) > 0 ? Number(config.maxTokens) : 8192,
      messages: anthMessages,
    };
    if (system) body.system = system;
    if (tools && tools.length > 0) body.tools = toAnthropicTools(tools);
    if (config.temperature !== undefined && config.temperature !== null) body.temperature = config.temperature;
    return {
      url: anthropicMessagesURL(config.baseURL),
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': config.anthropicVersion || '2023-06-01',
      },
      body,
      parse: (json) => parseAnthropicResponse(json, config.model),
    };
  }

  const body = {
    model: config.model,
    messages: cleanMessagesForApi(messages),
    stream: false,
  };
  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
    if (config.parallelToolCalls !== false) body.parallel_tool_calls = true;
  }
  if (config.temperature !== undefined && config.temperature !== null) body.temperature = config.temperature;
  if (config.maxTokens !== undefined && config.maxTokens !== null && Number(config.maxTokens) > 0) {
    body.max_tokens = Number(config.maxTokens);
  }
  return {
    url: chatURL(config.baseURL),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body,
    parse: (json) => parseOpenAIResponse(json, config.model),
  };
}

/**
 * One non-streaming completion. Dispatches on config.apiFormat:
 *   openai    -> /chat/completions
 *   anthropic -> /v1/messages
 * Retries transient failures (network, 429, 5xx) twice with backoff.
 */
export async function callLLM({ config, messages, tools, signal }) {
  if (!config.apiKey) {
    throw new LLMError(`no API key configured (provider: ${config.provider || config.apiFormat || 'unknown'})`);
  }
  const req = buildRequest(config, messages, tools);

  let lastErr = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let res;
    const timeoutSignal = AbortSignal.timeout(config.requestTimeoutMs || 300000);
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    try {
      res = await fetch(req.url, {
        method: 'POST',
        headers: req.headers,
        body: JSON.stringify(req.body),
        signal: combined,
      });
    } catch (err) {
      if (signal?.aborted) throw new LLMError('request aborted by user', { retryable: false });
      lastErr = new LLMError(`network error calling ${req.url}: ${err.message}`, { retryable: true });
      if (attempt < MAX_RETRIES) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      throw lastErr;
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const retryable = RETRYABLE_STATUS.has(res.status);
      lastErr = new LLMError(`HTTP ${res.status} from ${req.url}: ${preview(text, 600)}`, {
        status: res.status,
        body: text,
        retryable,
      });
      if (retryable && attempt < MAX_RETRIES) {
        await sleep(1000 * (attempt + 1));
        continue;
      }
      throw lastErr;
    }

    let json;
    try {
      json = await res.json();
    } catch (err) {
      lastErr = new LLMError(`invalid JSON response: ${err.message}`, { retryable: true });
      if (attempt < MAX_RETRIES) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      throw lastErr;
    }

    return req.parse(json);
  }
  throw lastErr || new LLMError('request failed');
}
