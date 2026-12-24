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

function chatURL(baseURL) {
  const b = String(baseURL).replace(/\/+$/, '');
  return `${b}/chat/completions`;
}

/**
 * One non-streaming chat completion against an OpenAI-compatible /chat/completions endpoint.
 * Retries transient failures (network, 429, 5xx) twice with backoff.
 */
export async function callLLM({ config, messages, tools, signal }) {
  if (!config.apiKey) throw new LLMError('no API key configured');
  const url = chatURL(config.baseURL);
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

  let lastErr = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let res;
    const timeoutSignal = AbortSignal.timeout(config.requestTimeoutMs || 300000);
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: combined,
      });
    } catch (err) {
      if (signal?.aborted) throw new LLMError('request aborted by user', { retryable: false });
      lastErr = new LLMError(`network error calling ${url}: ${err.message}`, { retryable: true });
      if (attempt < MAX_RETRIES) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      throw lastErr;
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const retryable = RETRYABLE_STATUS.has(res.status);
      lastErr = new LLMError(`HTTP ${res.status} from ${url}: ${preview(text, 600)}`, {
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
      model: json.model ?? config.model,
      raw: json,
    };
  }
  throw lastErr || new LLMError('request failed');
}
