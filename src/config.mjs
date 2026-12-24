import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API_FORMATS, PROVIDERS } from './providers.mjs';

export const VERSION = '0.1.0';

export const DEFAULTS = {
  provider: 'deepseek',
  apiFormat: null, // resolved from provider preset unless set explicitly
  baseURL: null, // resolved from provider preset unless set explicitly
  model: null, // resolved from provider preset unless set explicitly
  maxTurns: 60,
  contextBudgetTokens: 150000,
  keepRecentMessages: 8,
  bashTimeoutS: 300,
  maxOutputChars: 12000,
  maxFileReadLines: 300,
  requestTimeoutMs: 300000,
  temperature: 0,
  maxTokens: null,
  parallelToolCalls: true,
  sessionDir: null,
  outputDir: null,
  shell: null,
  noSession: false,
};

export function egoHome() {
  return process.env.EGO_HOME ? path.resolve(process.env.EGO_HOME) : path.join(os.homedir(), '.ego');
}

function readConfigFile(dir = egoHome()) {
  try {
    const raw = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function toNum(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function toBool(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  return undefined;
}

/**
 * Precedence: DEFAULTS < ~/.ego/config.json < environment < CLI flags.
 * `provider` selects a preset (wire protocol, baseURL, model, key env); explicit
 * `apiFormat` / `baseURL` / `model` / `apiKey` override the preset.
 */
export function buildConfig({ flags = {}, env = process.env, home = egoHome() } = {}) {
  const file = readConfigFile(home);
  const cfg = { ...DEFAULTS, ...file };

  const setIf = (key, value, conv = (v) => v) => {
    const v = conv(value);
    if (v !== undefined) cfg[key] = v;
  };

  // environment
  setIf('provider', env.EGO_PROVIDER);
  setIf('apiFormat', env.EGO_API_FORMAT);
  setIf('baseURL', env.EGO_BASE_URL);
  setIf('model', env.EGO_MODEL);
  setIf('maxTurns', env.EGO_MAX_TURNS, toNum);
  setIf('contextBudgetTokens', env.EGO_CONTEXT_BUDGET, toNum);
  setIf('keepRecentMessages', env.EGO_KEEP_RECENT, toNum);
  setIf('bashTimeoutS', env.EGO_BASH_TIMEOUT, toNum);
  setIf('maxOutputChars', env.EGO_MAX_OUTPUT_CHARS, toNum);
  setIf('requestTimeoutMs', env.EGO_REQUEST_TIMEOUT_MS, toNum);
  setIf('temperature', env.EGO_TEMPERATURE, toNum);
  setIf('maxTokens', env.EGO_MAX_TOKENS, toNum);
  setIf('parallelToolCalls', env.EGO_PARALLEL_TOOLS, toBool);
  setIf('sessionDir', env.EGO_SESSION_DIR);
  setIf('outputDir', env.EGO_OUTPUT_DIR);
  setIf('shell', env.EGO_SHELL);

  // CLI flags (only explicitly set keys are passed in)
  for (const key of [
    'provider',
    'apiFormat',
    'baseURL',
    'model',
    'maxTurns',
    'contextBudgetTokens',
    'keepRecentMessages',
    'bashTimeoutS',
    'maxOutputChars',
    'maxFileReadLines',
    'requestTimeoutMs',
    'temperature',
    'maxTokens',
    'parallelToolCalls',
    'sessionDir',
    'outputDir',
    'shell',
    'noSession',
  ]) {
    if (flags[key] !== undefined) cfg[key] = flags[key];
  }

  // Resolve provider preset
  const providerId = String(cfg.provider || 'deepseek').trim().toLowerCase();
  const preset = PROVIDERS[providerId];
  if (!preset) {
    throw new Error(`unknown provider "${providerId}". Valid providers: ${Object.keys(PROVIDERS).join(', ')}`);
  }
  cfg.provider = providerId;
  cfg.providerLabel = preset.label;

  cfg.apiFormat = String(cfg.apiFormat || preset.apiFormat || 'openai').trim().toLowerCase();
  if (!API_FORMATS.includes(cfg.apiFormat)) {
    throw new Error(`unknown apiFormat "${cfg.apiFormat}". Use one of: ${API_FORMATS.join(', ')}`);
  }
  cfg.baseURL = String(cfg.baseURL || preset.baseURL || '').trim().replace(/\/+$/, '');
  cfg.model = String(cfg.model || preset.model || '').trim();
  if (!cfg.baseURL) {
    throw new Error(`provider "${providerId}" needs a base URL (--base-url / EGO_BASE_URL / config baseURL)`);
  }
  if (!cfg.model) {
    throw new Error(`provider "${providerId}" needs a model (--model / EGO_MODEL / config model)`);
  }

  // API key: flag > EGO_API_KEY > provider-specific env > config file
  let apiKey = '';
  let apiKeySource = 'none';
  if (flags.apiKey) {
    apiKey = flags.apiKey;
    apiKeySource = 'flag';
  } else if (env.EGO_API_KEY) {
    apiKey = env.EGO_API_KEY;
    apiKeySource = 'EGO_API_KEY';
  } else if (env[preset.keyEnv]) {
    apiKey = env[preset.keyEnv];
    apiKeySource = preset.keyEnv;
  } else if (file.apiKey) {
    apiKey = file.apiKey;
    apiKeySource = 'config file';
  }
  cfg.apiKey = apiKey;
  cfg.apiKeySource = apiKeySource;

  // Normalize numerics
  cfg.maxTurns = Math.max(1, Math.trunc(cfg.maxTurns));
  cfg.contextBudgetTokens = Math.max(2000, Math.trunc(cfg.contextBudgetTokens));
  cfg.keepRecentMessages = Math.max(2, Math.trunc(cfg.keepRecentMessages));
  cfg.bashTimeoutS = Math.max(0.5, Number(cfg.bashTimeoutS));
  cfg.maxOutputChars = Math.max(1000, Math.trunc(cfg.maxOutputChars));
  cfg.maxFileReadLines = Math.max(10, Math.trunc(cfg.maxFileReadLines));
  cfg.requestTimeoutMs = Math.max(1000, Math.trunc(cfg.requestTimeoutMs));
  cfg.sessionDir = cfg.sessionDir
    ? path.resolve(cfg.sessionDir)
    : path.join(home, 'sessions');
  cfg.outputDir = cfg.outputDir
    ? path.resolve(cfg.outputDir)
    : path.join(os.tmpdir(), 'ego-output');
  cfg.home = home;
  cfg.version = VERSION;
  return cfg;
}

export function maskKey(key) {
  if (!key) return '(none)';
  if (key.length <= 10) return '***';
  return `${key.slice(0, 5)}…${key.slice(-4)}`;
}
