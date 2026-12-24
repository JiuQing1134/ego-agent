import readline from 'node:readline';
import { Agent } from './agent.mjs';

/**
 * JSON-lines server over stdin/stdout, used by the desktop client (ego serve).
 * Requests (one JSON per line):
 *   { id, type: 'chat', workspace, message, sessionId? }
 *   { id, type: 'cancel', sessionId }
 *   { id, type: 'close_session', sessionId }
 *   { id, type: 'ping' }
 *   { id, type: 'shutdown' }
 * Responses:
 *   { type: 'ready', version, model }
 *   { type: 'event', requestId, sessionId, event }
 *   { type: 'result', requestId, sessionId, ok, final, error?, stats, sessionFile? }
 *   { type: 'error', requestId, message }
 */
export function startServer({ config, input = process.stdin, output = process.stdout }) {
  const agents = new Map(); // sessionId -> { agent, ac }
  const send = (obj) => {
    try {
      output.write(JSON.stringify(obj) + '\n');
    } catch {}
  };

  send({ type: 'ready', version: config.version, model: config.model, sessionDir: config.sessionDir });

  const closeAgent = (sessionId) => {
    const entry = agents.get(sessionId);
    if (!entry) return;
    try {
      entry.agent.close();
    } catch {}
    agents.delete(sessionId);
  };

  const handle = async (line) => {
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      send({ type: 'error', requestId: null, message: 'invalid JSON request' });
      return;
    }
    if (!req || typeof req !== 'object') {
      send({ type: 'error', requestId: null, message: 'request must be an object' });
      return;
    }
    const { id, type } = req;

    if (type === 'ping') {
      send({ type: 'result', requestId: id, ok: true, final: 'pong' });
      return;
    }

    if (type === 'chat') {
      const workspace = req.workspace || process.cwd();
      const sessionId =
        typeof req.sessionId === 'string' && req.sessionId
          ? req.sessionId
          : `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      let entry = agents.get(sessionId);
      if (!entry) {
        const ac = new AbortController();
        const agent = new Agent({
          config,
          cwd: workspace,
          signal: ac.signal,
          sessionId,
          onEvent: (event) => send({ type: 'event', requestId: id, sessionId, event }),
        });
        entry = { agent, ac };
        agents.set(sessionId, entry);
      }
      entry.ac = new AbortController();
      entry.agent.signal = entry.ac.signal;
      try {
        const res = await entry.agent.run(typeof req.message === 'string' ? req.message : '');
        send({
          type: 'result',
          requestId: id,
          sessionId,
          ok: res.ok !== false,
          final: res.final || '',
          error: res.error || null,
          stats: res.stats || entry.agent.totals(),
          sessionFile: entry.agent.sessionFile || null,
        });
      } catch (e) {
        send({
          type: 'result',
          requestId: id,
          sessionId,
          ok: false,
          final: '',
          error: String(e?.message || e),
          stats: entry.agent.totals(),
          sessionFile: entry.agent.sessionFile || null,
        });
      }
      return;
    }

    if (type === 'cancel') {
      const entry = agents.get(req.sessionId);
      if (entry) entry.ac.abort();
      send({ type: 'result', requestId: id, sessionId: req.sessionId || null, ok: true, final: 'cancelled' });
      return;
    }

    if (type === 'close_session') {
      closeAgent(req.sessionId);
      send({ type: 'result', requestId: id, sessionId: req.sessionId || null, ok: true, final: 'closed' });
      return;
    }

    if (type === 'shutdown') {
      for (const sid of [...agents.keys()]) closeAgent(sid);
      send({ type: 'result', requestId: id, ok: true, final: 'bye' });
      input.pause?.();
      if (typeof input.destroy === 'function' && input !== process.stdin) input.destroy();
      process.nextTick(() => process.exit?.(0));
      return;
    }

    send({ type: 'error', requestId: id ?? null, message: `unknown request type: ${String(type)}` });
  };

  let queue = Promise.resolve();
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    queue = queue
      .then(() => handle(text))
      .catch((err) => send({ type: 'error', requestId: null, message: String(err?.message || err) }));
  });
  const cleanup = () => {
    for (const sid of [...agents.keys()]) closeAgent(sid);
  };
  rl.on('close', cleanup);
  process.once('exit', cleanup);

  return { agents, close: cleanup, rl };
}
