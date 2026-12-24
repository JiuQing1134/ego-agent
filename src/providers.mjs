/**
 * Provider presets. `apiFormat` decides the wire protocol:
 *   openai    -> POST {baseURL}/chat/completions        (OpenAI, DeepSeek, OpenRouter, Ollama, vLLM, ...)
 *   anthropic -> POST {baseURL}/v1/messages             (Anthropic Claude Messages API)
 * Keep this table in sync with PROVIDERS in desktop/main.cjs.
 */
export const PROVIDERS = {
  deepseek: {
    label: 'DeepSeek',
    apiFormat: 'openai',
    baseURL: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    keyEnv: 'DEEPSEEK_API_KEY',
  },
  openai: {
    label: 'OpenAI',
    apiFormat: 'openai',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4.1',
    keyEnv: 'OPENAI_API_KEY',
  },
  anthropic: {
    label: 'Anthropic Claude',
    apiFormat: 'anthropic',
    baseURL: 'https://api.anthropic.com',
    model: 'claude-sonnet-5-6',
    keyEnv: 'ANTHROPIC_API_KEY',
  },
  openrouter: {
    label: 'OpenRouter',
    apiFormat: 'openai',
    baseURL: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4.1',
    keyEnv: 'OPENROUTER_API_KEY',
  },
  custom: {
    label: '自定义 / 其他兼容接口',
    apiFormat: 'openai',
    baseURL: '',
    model: '',
    keyEnv: 'OPENAI_API_KEY',
  },
};

export const API_FORMATS = ['openai', 'anthropic'];

export function getProvider(id) {
  return PROVIDERS[id] || null;
}
