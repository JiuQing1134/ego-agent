import fs from 'node:fs';
import path from 'node:path';
import { callLLM, LLMError } from './llm.mjs';
import { describeToolCall, executeTool, TOOL_DEFS } from './tools.mjs';
import { SYSTEM_PROMPT } from './prompt.mjs';
import { estimateTokens, preview, truncateMiddle, uid } from './util.mjs';

const READ_ONLY_TOOLS = new Set(['read_file', 'search_files']);

export class Agent {
  constructor({ config, cwd = process.cwd(), signal = null, onEvent = null, sessionId = null }) {
    this.config = config;
    this.cwd = path.resolve(cwd);
    this.signal = signal;
    this.onEvent = onEvent || (() => {});
    this.sessionId =
      sessionId || `${new Date().toISOString().replace(/[:.]/g, '-')}-${uid()}`;
    this.messages = [];
    this.lastText = '';
    this.initializedTask = false;
    this.tracking = {
      filesChanged: new Set(),
      dirtyEdits: 0,
      verifyNudges: 0,
      todo: null,
      lastVerification: null,
      lastFailedCommand: null,
    };
    this.stats = {
      turns: 0,
      requests: 0,
      toolCalls: 0,
      toolErrors: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheHitTokens: 0,
      cacheMissTokens: 0,
      compactions: 0,
      apiErrors: 0,
      startedAt: Date.now(),
    };
    this.sessionFile = null;
    if (!config.noSession) {
      fs.mkdirSync(config.sessionDir, { recursive: true });
      this.sessionFile = path.join(config.sessionDir, `${this.sessionId}.jsonl`);
      this.log({
        type: 'session_start',
        egoVersion: config.version,
        model: config.model,
        baseURL: config.baseURL,
        cwd: this.cwd,
      });
    }
  }

  log(event) {
    if (!this.sessionFile) return;
    try {
      fs.appendFileSync(
        this.sessionFile,
        JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n',
        'utf8',
      );
    } catch {
      // Session logging must never break the agent loop.
    }
  }

  emit(event) {
    try {
      this.onEvent(event);
    } catch {
      // Progress listeners must never break the agent loop.
    }
  }

  addUsage(u) {
    this.stats.inputTokens += u.input || 0;
    this.stats.outputTokens += u.output || 0;
    this.stats.cacheHitTokens += u.hit || 0;
    this.stats.cacheMissTokens += u.miss || 0;
  }

  totals() {
    const s = this.stats;
    const hitRate = s.inputTokens > 0 ? s.cacheHitTokens / s.inputTokens : 0;
    return {
      turns: s.turns,
      toolCalls: s.toolCalls,
      toolErrors: s.toolErrors,
      inputTokens: s.inputTokens,
      outputTokens: s.outputTokens,
      cacheHitTokens: s.cacheHitTokens,
      cacheMissTokens: s.cacheMissTokens,
      cacheHitRate: hitRate,
      compactions: s.compactions,
      elapsedMs: Date.now() - s.startedAt,
    };
  }

  buildTaskMessage(task) {
    if (!this.initializedTask) {
      this.initializedTask = true;
      return `${task}\n\n[workspace: ${this.cwd}]`;
    }
    return task;
  }

  pushHarnessMessage(content) {
    const msg = { role: 'user', content };
    this.messages.push(msg);
    this.log({ type: 'harness', content });
  }

  /** Start a task (one-shot) or a new user message (chat). Returns { ok, final, error? }. */
  async run(task) {
    if (typeof task !== 'string' || task.trim() === '') throw new Error('task is empty');
    const content = this.buildTaskMessage(task.trim());
    this.messages.push({ role: 'user', content });
    this.log({ type: 'user', content });
    this.tracking.verifyNudges = 0;
    return this.loop();
  }

  async loop() {
    const cfg = this.config;
    let turnsThisRun = 0;
    let emptyReplies = 0;

    for (;;) {
      if (turnsThisRun >= cfg.maxTurns) {
        this.emit({ type: 'limit', message: `max turns (${cfg.maxTurns}) reached` });
        return {
          ok: false,
          error: `Reached max turns (${cfg.maxTurns}) without completing the task.`,
          final: this.lastText,
          stats: this.totals(),
        };
      }

      const est = estimateTokens(SYSTEM_PROMPT) + estimateTokens(TOOL_DEFS) + estimateTokens(this.messages);
      if (est > cfg.contextBudgetTokens) this.compact();

      let response;
      try {
        response = await callLLM({
          config: cfg,
          messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...this.messages],
          tools: TOOL_DEFS,
          signal: this.signal,
        });
      } catch (e) {
        this.stats.apiErrors++;
        this.log({ type: 'api_error', message: e.message, status: e.status ?? null });
        throw e;
      }

      turnsThisRun++;
      this.stats.turns++;
      this.stats.requests++;
      this.addUsage(response.usage);

      const m = response.message;
      const toolCalls = m.tool_calls || [];
      const assistantMsg = { role: 'assistant', content: m.content ?? '' };
      if (toolCalls.length > 0) assistantMsg.tool_calls = toolCalls;
      this.messages.push(assistantMsg);
      this.log({
        type: 'assistant',
        content: assistantMsg.content,
        reasoning: m.reasoning || undefined,
        tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
        usage: response.usage,
        finish: response.finishReason,
      });
      this.emit({ type: 'usage', usage: response.usage, turn: this.stats.turns, totals: this.totals() });

      if (m.content && m.content.trim() !== '') {
        this.lastText = m.content.trim();
        this.emit({ type: 'assistant_text', text: m.content });
      }

      if (toolCalls.length === 0) {
        const text = (m.content || '').trim();
        if (text === '') {
          emptyReplies++;
          if (emptyReplies <= 2) {
            this.pushHarnessMessage('Your last reply was empty. Continue the task, or summarize the completed work.');
            continue;
          }
          return { ok: false, error: 'Model returned empty replies repeatedly.', final: '', stats: this.totals() };
        }

        // Verification gate: don't accept a "done" answer while edits are unverified.
        if (this.tracking.dirtyEdits > 0 && this.tracking.verifyNudges < 2) {
          this.tracking.verifyNudges++;
          this.emit({ type: 'verify_nudge', attempt: this.tracking.verifyNudges });
          this.pushHarnessMessage(
            '[harness] Files were changed but no successful bash verification command has run since the last edit. ' +
              'Run the relevant build, tests, or a quick check with bash now; fix any failures, then give your final answer.',
          );
          continue;
        }

        return { ok: true, final: text, stats: this.totals() };
      }

      emptyReplies = 0;
      const results = await this.executeToolCalls(toolCalls);
      for (const r of results) {
        this.messages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
        this.log({ type: 'tool_result', id: r.id, name: r.name, content: r.content });
      }
    }
  }

  async executeToolCalls(toolCalls) {
    const ctx = {
      cwd: this.cwd,
      config: this.config,
      tracking: this.tracking,
      signal: this.signal,
    };
    const canParallel =
      toolCalls.length > 1 && toolCalls.every((tc) => READ_ONLY_TOOLS.has(tc.function?.name));

    const runOne = async (tc) => {
      const name = tc.function?.name || '';
      const rawArgs = tc.function?.arguments ?? '{}';
      const summary = describeToolCall(name, rawArgs);
      const started = Date.now();
      this.stats.toolCalls++;
      this.log({ type: 'tool_call', id: tc.id, name, arguments: rawArgs, summary });
      this.emit({ type: 'tool_call', name, summary });

      const content = await executeTool(name, rawArgs, ctx);
      const ms = Date.now() - started;
      const ok = !content.startsWith('ERROR:');
      if (!ok) this.stats.toolErrors++;
      this.emit({
        type: 'tool_result',
        name,
        ok,
        ms,
        preview: preview(content, 240),
        content: content.length > 4000 ? `${content.slice(0, 4000)}…` : content,
      });
      return { id: tc.id, name, content, ok };
    };

    if (canParallel) {
      return Promise.all(toolCalls.map(runOne));
    }
    const results = [];
    for (const tc of toolCalls) {
      results.push(await runOne(tc));
    }
    return results;
  }

  /** Deterministic summary of older messages: free (no extra LLM call), keeps goal/files/activity. */
  buildCompactionSummary(old) {
    const lines = [];
    const goal = old.find((m) => m.role === 'user');
    if (goal) lines.push(`Original task: ${preview(goal.content, 800)}`);

    const stateFile = path.join(this.cwd, '.ego', 'STATE.md');
    let stateText = '';
    if (fs.existsSync(stateFile)) {
      try {
        stateText = fs.readFileSync(stateFile, 'utf8').trim();
      } catch {}
    }
    if (stateText) {
      lines.push(`Saved checklist (.ego/STATE.md):\n${truncateMiddle(stateText, 1200).text}`);
    }

    if (this.tracking.filesChanged.size > 0) {
      lines.push(`Files changed so far: ${[...this.tracking.filesChanged].join(', ')}`);
    }
    if (this.tracking.lastVerification) {
      lines.push(
        `Last successful verification: bash "${preview(this.tracking.lastVerification.command, 160)}" (exit 0)`,
      );
    } else {
      lines.push('Last successful verification: none yet');
    }

    const activity = [];
    for (const m of old) {
      if (m.role === 'user') {
        const c = String(m.content || '');
        if (c.startsWith('[harness]')) activity.push(`HARNESS: ${preview(c, 200)}`);
        else activity.push(`USER: ${preview(c, 300)}`);
      } else if (m.role === 'assistant') {
        if (m.content && m.content.trim()) activity.push(`ASSISTANT: ${preview(m.content, 240)}`);
        if (Array.isArray(m.tool_calls)) {
          for (const tc of m.tool_calls) {
            const name = tc.function?.name || '';
            activity.push(`CALL ${name}(${describeToolCall(name, tc.function?.arguments ?? '{}')})`);
          }
        }
      } else if (m.role === 'tool') {
        const c = String(m.content || '');
        const tag = c.startsWith('ERROR:') ? 'RESULT ERR' : 'RESULT';
        activity.push(`${tag}: ${preview(c, 160)}`);
      }
    }
    let digest = activity.join('\n');
    if (digest.length > 8000) digest = truncateMiddle(digest, 8000).text;

    const transcript = this.sessionFile ? ` Full transcript (JSONL): ${this.sessionFile} (bash grep/sed can inspect it).` : '';
    return [
      `[compacted context] ${old.length} earlier messages were summarized to save context. The workspace files are the source of truth; re-read a file if you need exact content.${transcript}`,
      '',
      ...lines,
      '',
      'Activity digest:',
      digest,
      '',
      'Continue the task from where it left off. Do not repeat completed work.',
    ].join('\n');
  }

  compact() {
    const msgs = this.messages;
    const keepMin = Math.max(2, Number(this.config.keepRecentMessages) || 8);
    let cut = 0;
    let kept = 0;
    // Cut at the newest boundary that keeps at least keepMin messages and does not start the
    // kept suffix with a tool result (which would be orphaned from its assistant tool_calls).
    for (let i = msgs.length - 1; i >= 0; i--) {
      kept++;
      if (kept >= keepMin && msgs[i].role !== 'tool') {
        cut = i;
        break;
      }
    }
    const old = msgs.slice(0, cut);
    const recent = msgs.slice(cut);
    if (old.length === 0) return false;
    const summary = this.buildCompactionSummary(old);
    this.messages = [{ role: 'user', content: summary }, ...recent];
    this.stats.compactions++;
    this.log({ type: 'compaction', summarized: old.length, kept: recent.length, summary });
    this.emit({ type: 'compaction', summarized: old.length, kept: recent.length });
    return true;
  }

  close() {
    this.log({ type: 'session_end', stats: this.totals() });
  }
}
