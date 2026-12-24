import path from 'node:path';

/** Keep what a terminal would show: text after the last carriage return on each line. */
export function collapseCarriageReturns(text) {
  if (!text.includes('\r')) return text;
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => {
      const parts = line.split('\r');
      for (let i = parts.length - 1; i >= 0; i--) if (parts[i] !== '') return parts[i];
      return '';
    })
    .join('\n');
}

export function countLines(text) {
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/**
 * Cut text to about `limit` chars, keeping 1/3 head and 2/3 tail on line boundaries,
 * with a marker in the middle. `fullPath` is where the complete output is saved.
 */
export function truncateMiddle(text, limit, fullPath) {
  if (text.length <= limit) return { text, truncated: false };
  const headBudget = Math.floor(limit / 3);
  const tailBudget = limit - headBudget;

  let headEnd = text.lastIndexOf('\n', headBudget);
  if (headEnd < headBudget / 2) headEnd = headBudget;
  else headEnd += 1;

  const tailAnchor = text.length - tailBudget;
  let tailStart = text.indexOf('\n', tailAnchor);
  if (tailStart === -1 || tailStart > tailAnchor + tailBudget / 2) tailStart = tailAnchor;
  else tailStart += 1;

  const head = text.slice(0, headEnd);
  const tail = text.slice(tailStart);
  const omittedChars = Math.max(0, tailStart - headEnd);
  const totalLines = countLines(text);
  const where = fullPath
    ? ` Full output (${totalLines} lines): ${fullPath}. Search it with grep -n PATTERN "${fullPath}" or print a range with sed -n 'START,ENDp' "${fullPath}".`
    : '';
  const marker = `\n[... ${omittedChars} chars omitted (${text.length} chars total).${where} ...]\n`;
  return { text: head + marker + tail, truncated: true };
}

/** Rough token estimate for mixed English/code/Chinese text (no tokenizer dependency). */
export function estimateTokens(value) {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  if (!s) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (const ch of s) {
    if (ch.codePointAt(0) < 128) ascii++;
    else nonAscii++;
  }
  // ~3.6 ASCII chars/token, ~1.2 non-ASCII chars/token
  return Math.ceil(ascii / 3.6 + nonAscii / 1.2);
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Resolve `p` against `cwd` and refuse anything outside the workspace. */
export function guardPath(cwd, p) {
  if (typeof p !== 'string' || p.trim() === '') throw new Error('path is required and must be a non-empty string');
  const root = path.resolve(cwd);
  const resolved = path.resolve(root, p);
  const rel = path.relative(root, resolved);
  const escape = rel.startsWith('..') || path.isAbsolute(rel);
  if (escape) throw new Error(`path escapes the workspace: ${p}`);
  return resolved;
}

export function relPath(cwd, resolved) {
  return path.relative(path.resolve(cwd), resolved).split(path.sep).join('/') || '.';
}

/** Parse tool arguments that may arrive as an object, a JSON string, or fenced/loose JSON. */
export function parseToolArgs(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: {} };
  if (typeof raw === 'object') {
    if (Array.isArray(raw)) return { ok: false, error: 'arguments must be a JSON object, got an array' };
    return { ok: true, value: raw };
  }
  if (typeof raw !== 'string') return { ok: false, error: 'arguments must be a JSON object' };
  let s = raw.trim();
  if (!s) return { ok: true, value: {} };
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  if (fence) s = fence[1].trim();
  try {
    const value = JSON.parse(s);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, error: 'arguments must be a JSON object' };
    }
    return { ok: true, value };
  } catch (e1) {
    // One cheap repair: trailing commas before } or ].
    const repaired = s.replace(/,\s*([}\]])/g, '$1');
    try {
      const value = JSON.parse(repaired);
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return { ok: false, error: 'arguments must be a JSON object' };
      }
      return { ok: true, value };
    } catch {
      return { ok: false, error: `invalid JSON (${e1.message})` };
    }
  }
}

export function preview(text, max = 200) {
  const oneLine = String(text ?? '').replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? oneLine.slice(0, max) + '…' : oneLine;
}
