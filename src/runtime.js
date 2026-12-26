// Pure normalized telemetry. No SDK, renderer, browser APIs, timers or raw content.
const str = value => typeof value === 'string' ? value : '';
const label = value => str(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
const record = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const key = (...parts) => JSON.stringify(parts);
const streaming = new Set(['message.delta','message.interim','reasoning.delta','reasoning.available','thinking.delta','subagent.thinking','subagent.progress']);
const waits = new Set(['clarify.request', 'approval.request', 'sudo.request', 'secret.request', 'connection.request', 'vault.code.request', 'vault.unlock.request', 'vault.save_login.request']);
const waitingTools = new Set(['clarify', 'browser_vault_enter_code', 'browser_vault_save_login', 'browser_vault_unlock']);
const activityEvents = new Set(['message.start', 'message.delta', 'message.interim', 'message.complete', 'reasoning.delta', 'reasoning.available', 'thinking.delta', 'tool.generating', 'tool.start', 'tool.complete', 'error', 'status.update', 'subagent.spawn_requested', 'subagent.start', 'subagent.thinking', 'subagent.tool', 'subagent.progress', 'subagent.complete', ...waits]);

export function classifyTool(name) {
  const n = str(name).split('.').at(-1);
  if (waitingTools.has(n)) return 'waiting';
  if (n === 'delegate_task') return 'delegating';
  if (/^(web_|browser_|maps)/.test(n)) return 'browsing';
  if (/^(read|search|list|get|recall|skill_view|session_search)/.test(n)) return 'reading';
  if (/^(write|patch|edit|create|update|delete|skill_manage|memory)/.test(n)) return 'writing';
  if (/^(terminal|process|execute|run)/.test(n)) return 'terminal';
  if (/^(image|video|vision|audio|text_to_speech)/.test(n)) return 'studio';
  if (/^(todo|cron)/.test(n)) return 'planning';
  return 'working';
}

export function createRuntime({ now = Date.now, eventLimit = 120 } = {}) {
  const agents = new Map(), connections = new Map(), profiles = new Map();
  const aliases = new Map(), sequences = new Map(), fingerprints = new Map(), toolEvents = new Set();
  const subscribers = new Set();
  let events = [], revision = 0, nextSlot = 0, disposed = false;
  const limit = Number.isFinite(eventLimit) ? Math.max(0, Math.floor(eventLimit)) : 120;
  let snapshot = Object.freeze({ agents: Object.freeze([]), connections: Object.freeze([]), events: Object.freeze([]), revision });
  const scopeKey = (c, p) => key(c, p);
  const sessionKey = (c, p, sid) => key('session', c, p, sid);
  const childKey = (c, p, sid, child) => key('subagent', c, p, sid, child);
  const sameScope = (a, c, p) => a.connectionId === c && a.profile === p;
  const connected = (c, p) => connections.get(scopeKey(c, p))?.status === 'open';
  const nameFor = a => a.kind === 'subagent' ? `Worker · ${(a.subagentId || a.storedSessionId).slice(-8)}` : profiles.get(scopeKey(a.connectionId, a.profile)) || a.profile || `Session · ${a.sessionId.slice(-8)}`;
  // Published flat records are frozen in place. Clone only a row about to
  // change so one streaming agent never duplicates the rest of the roster.
  function edit(row) {
    if (!Object.isFrozen(row)) return row;
    const next = { ...row };
    agents.set(row.id, next);
    return next;
  }
  function publish() {
    revision += 1;
    snapshot = Object.freeze({
      agents: Object.freeze([...agents.values()].sort((a, b) => a.slot - b.slot).map(Object.freeze)),
      connections: Object.freeze([...connections.values()].map(Object.freeze)),
      events: Object.freeze(events.map(Object.freeze)), revision
    });
    for (const listener of [...subscribers]) { try { listener(snapshot); } catch { /* One view must not break telemetry. */ } }
  }
  function make(id, c, p, sid, extra = {}) {
    const a = { id, name: '', profile: p, connectionId: c, sessionId: sid, storedSessionId: '', parentId: null,
      kind: 'session', status: 'unknown', activity: 'unknown', tool: '', detail: 'No activity observed',
      lastSeen: now(), slot: nextSlot++, attention: null, verified: false, ...extra };
    a.name = nameFor(a); agents.set(id, a); return a;
  }
  // A native watch and a delegated worker can acquire their shared durable ID
  // in either order. Reconcile references and outstanding work in both paths.
  function mergeWorker(worker, prior) {
    worker.slot = Math.min(worker.slot, prior.slot);
    if (!worker.terminal && (prior.terminal || prior.status === 'waiting' || worker.status === 'unknown')) {
      for (const field of ['terminal','status','activity','detail','tool','toolId','waitingToolId','verified','lastSeen']) worker[field] = prior[field];
    }
    if (prior.attention === 'error' || !worker.attention) worker.attention = prior.attention;
    if (prior.kind === 'session') worker.runtimeSessionId = prior.sessionId;
    else {
      worker.runtimeSessionId ||= prior.runtimeSessionId;
      worker.parentSubagentId ||= prior.parentSubagentId;
      worker.delegationId ||= prior.delegationId;
    }
    for (const [alias, target] of aliases) if (target === prior.id) aliases.set(alias, worker.id);
    aliases.set(prior.id, worker.id);
    for (const row of agents.values()) if (row.parentId === prior.id) edit(row).parentId = worker.id;
    events = events.map(e => e.agentId === prior.id ? {...e, agentId:worker.id} : e);
    for (const token of toolEvents) {
      const [agentId, type, toolId] = JSON.parse(token);
      if (agentId === prior.id) { toolEvents.delete(token); toolEvents.add(key(worker.id, type, toolId)); }
    }
    fingerprints.delete(prior.id);
    agents.delete(prior.id);
  }
  function session(c, p, sid, stored = '') {
    const id = sessionKey(c, p, sid);
    let a = agents.get(aliases.get(id) || id);
    const child = stored && [...agents.values()].find(row => sameScope(row, c, p) && row.kind === 'subagent' && row.storedSessionId === stored);
    if (child && a !== child) {
      const worker = edit(child);
      if (a) mergeWorker(worker, a);
      aliases.set(id, worker.id); a = worker;
    }
    if (!a) a = make(id, c, p, sid);
    if (stored && stored !== a.storedSessionId) { a = edit(a); a.storedSessionId = stored; }
    if (a.kind === 'subagent' && a.runtimeSessionId !== sid) { a = edit(a); a.runtimeSessionId = sid; }
    return a;
  }
  function setState(a, status, activity, detail, tool = '') {
    a.status = status; a.activity = activity; a.detail = detail; a.tool = tool;
    if (status !== 'active' && status !== 'waiting') { a.toolId = ''; a.waitingToolId = ''; }
    if (status === 'error') a.attention = 'error';
    else if (status === 'waiting' && !a.attention) a.attention = 'waiting';
  }
  function invalidate(c, p, sid = '', resetTools = false) {
    let changed = false;
    const affected = new Set();
    for (const row of agents.values()) if (sameScope(row, c, p) && (!sid || row.sessionId === sid || row.runtimeSessionId === sid)) {
      const a = edit(row);
      if (resetTools) affected.add(a.id);
      changed ||= a.verified;
      a.verified = false;
      fingerprints.delete(a.id);
      if (a.status === 'active' || a.status === 'waiting' || a.status === 'idle') {
        setState(a, 'unknown', 'unknown', 'Stream unavailable; activity unverified');
        changed = true;
      }
    }
    if (resetTools) for (const token of toolEvents) if (affected.has(JSON.parse(token)[0])) toolEvents.delete(token);
    return changed;
  }
  function setConnection(input) {
    if (disposed) return false;
    const c = str(input?.id), p = str(input?.profile);
    if (!c || !p) return false;
    const id = scopeKey(c, p), old = connections.get(id);
    const status = str(input.status) || 'unknown';
    const epoch = str(input.replayEpoch) || old?.replayEpoch || '';
    const observation = status === 'observed' ? 'observed-lease' : status === 'open' ? 'socket' : 'none';
    const next = { id: c, key: id, profile: p, status, observation, name: label(input.name) || old?.name || c, replayEpoch: epoch };
    if (old && Object.keys(next).every(k => next[k] === old[k])) return false;
    if (old?.replayEpoch && epoch !== old.replayEpoch) {
      for (const sid of sequences.keys()) {
        const [source, profile] = JSON.parse(sid);
        if (source === c && profile === p) sequences.delete(sid);
      }
      invalidate(c, p, '', true);
    }
    connections.set(id, next);
    if (status !== 'open' && status !== 'observed') invalidate(c, p);
    publish(); return true;
  }
  function setProfiles(c, rows) {
    if (disposed || !str(c) || !Array.isArray(rows)) return false;
    let changed = false;
    // Full profiles.list result replaces only this source's label cache.
    for (const k of profiles.keys()) if (JSON.parse(k)[0] === c) profiles.delete(k);
    for (const row of rows) {
      const p = str(row?.name);
      if (p) profiles.set(scopeKey(c, p), label(row?.ui_meta?.['hermes-bots']?.title) || label(row?.display_name) || label(p));
    }
    for (const a of agents.values()) if (a.connectionId === c) {
      const name = nameFor(a); if (name !== a.name) { edit(a).name = name; changed = true; }
    }
    if (changed) publish(); return changed;
  }
  function observeSession(input) {
    if (disposed) return false;
    const c = str(input?.connectionId), p = str(input?.profile), sid = str(input?.sessionId);
    if (!c || !p || !sid) return false;
    const id = sessionKey(c, p, sid);
    const before = JSON.stringify(agents.get(aliases.get(id) || id));
    let a = session(c, p, sid, str(input.storedSessionId));
    const freshTurn = input.busy === true && input.newTurn === true && a.kind === 'session';
    if (connected(c, p) && typeof input.busy === 'boolean' && (freshTurn || (!a.terminal && a.status !== 'waiting'))) {
      a = edit(a);
      if (freshTurn) { a.terminal = false; a.toolId = ''; a.waitingToolId = ''; fingerprints.delete(a.id); }
      a.verified = true;
      setState(a, input.busy ? 'active' : 'idle', input.busy ? 'thinking' : 'idle', input.busy ? 'Working (host state)' : 'No turn in progress');
    }
    if (before === JSON.stringify(a)) return false;
    publish(); return true;
  }
  function acceptSequence(c, p, sid, event, payload) {
    const gap = event.type === 'session.replay_gap';
    const epoch = str(gap ? payload.replay_epoch : event.replay_epoch);
    const seq = gap ? payload.latest_seq : event.seq;
    const numbered = Number.isSafeInteger(seq) && seq >= 0;
    if (!gap && !epoch && !numbered) return true;
    const streamKey = key(c, p, sid);
    let cursor = sequences.get(streamKey);
    if (!cursor) {
      const id = sessionKey(c, p, sid);
      if (gap && !agents.has(aliases.get(id) || id)) return false;
      cursor = { epoch, last:-1, previous:'' };
      sequences.set(streamKey, cursor);
    }
    // Canonical gateways can restart an individual session's sequence without
    // restarting the gateway. Discard in-flight frames from the old stream.
    if (epoch && epoch === cursor.previous) return false;
    const rotated = Boolean(epoch && cursor.epoch && epoch !== cursor.epoch);
    if (rotated) { cursor.previous = cursor.epoch; cursor.last = -1; }
    if (epoch) cursor.epoch = epoch;
    if (numbered) {
      if (seq < cursor.last || (!gap && seq === cursor.last)) return false;
      cursor.last = seq;
    }
    if ((gap || rotated) && invalidate(c, p, sid, rotated)) publish();
    return !gap;
  }
  function ingest(event, context = {}) {
    if (disposed || event?.replayed === true || (!activityEvents.has(event?.type) && event?.type !== 'session.replay_gap')) return false;
    const type = event.type, payload = record(event.payload);
    if (type === 'status.update' && payload.kind !== 'compacting') return false;
    const c = str(event.connectionId) || str(context.connectionId), p = str(event.profile) || str(context.profile), sid = str(event.session_id);
    if (!c || !p || !sid) return false;
    // An explicitly scoped adapter must never silently re-home a foreign event.
    if ((context.connectionId && event.connectionId && context.connectionId !== event.connectionId) || (context.profile && event.profile && context.profile !== event.profile)) return false;
    // A bridge-owned passive lease is not socket health and never authorizes
    // focused busy atoms. Require the explicit envelope and matching owner.
    const observedLease = context.observedLease === true && event.connectionId === c && event.profile === p && context.connectionId === c && context.profile === p;
    if (!connected(c, p) && !observedLease) return false;
    const sub = type.startsWith('subagent.');
    const childId = str(payload.subagent_id) || str(payload.child_session_id);
    if (sub && !childId) return false; // task_index alone is not unique across batches.
    if (!acceptSequence(c, p, sid, event, payload)) return false;
    const seq = event.seq;
    let a, joined = false;
    if (sub) {
      const root = session(c, p, sid);
      const id = childKey(c, p, sid, childId);
      a = agents.get(aliases.get(id) || id);
      // A watched child may already exist as a focused native session.
      const stored = str(payload.child_session_id);
      const existing = stored && [...agents.values()].find(row => sameScope(row, c, p) && row.storedSessionId === stored && row !== root && row !== a);
      if (!a) a = make(id, c, p, sid, { kind: 'subagent', subagentId: childId, parentSessionId: sid });
      else a = edit(a);
      joined = Boolean(existing || (stored && a.storedSessionId !== stored));
      if (existing) mergeWorker(a, existing);
      a.storedSessionId = stored || a.storedSessionId;
      a.delegationId = str(payload.delegation_id) || a.delegationId || '';
      const parent = str(payload.parent_id) || a.parentSubagentId;
      const parentKey = parent ? childKey(c, p, sid, parent) : root.id;
      a.parentId = aliases.get(parentKey) || parentKey;
      a.parentSubagentId = parent || null;
    } else a = session(c, p, sid);
    // Identity changes are visible even when late activity itself is rejected.
    const reject = () => { if (joined) publish(); return false; };
    const start = type === 'message.start' || type === 'subagent.start';
    const complete = type === 'message.complete' || type === 'subagent.complete';
    // A failed tool is recoverable within the current turn. Only an actual
    // session end or session error closes it to later progress.
    if (a.terminal && !complete && type !== 'error' && !(start && a.kind === 'session')) return reject();
    if (a.kind === 'subagent' && a.status === 'waiting' && (start || type === 'subagent.spawn_requested')) return reject();
    const fingerprint = key(type, str(payload.name), str(payload.tool_name), str(payload.tool_id), str(payload.status), str(payload.request_id));
    if (!Number.isSafeInteger(seq) && fingerprints.get(a.id) === fingerprint) {
      // Coalesced live deltas count as evidence without churning snapshots.
      if (joined) publish();
      return seq == null && a.verified && streaming.has(type);
    }
    const toolToken = payload.tool_id && key(a.id, type, payload.tool_id);
    if (toolToken && toolEvents.has(toolToken)) return reject();
    a = edit(a);
    if (start) {
      a.toolId = ''; a.waitingToolId = '';
      a.terminal = false; setState(a, 'active', 'thinking', sub ? 'Delegated worker started' : 'Turn started');
    } else if (type === 'subagent.spawn_requested') {
      if (a.status === 'active' || a.terminal) return reject();
      setState(a, 'unknown', 'queued', 'Spawn requested; not yet running');
    } else if (complete) {
      const outcome = str(payload.status);
      const failed = Boolean(payload.error) || ['error', 'failed', 'timeout'].includes(outcome);
      const success = sub ? outcome === 'completed' : outcome === 'complete';
      // Child watch mirrors omit status: turn ended is not proof of success.
      if (a.terminal && a.status === 'error' && !failed) return reject();
      if (a.terminal && a.status === 'done' && !success && !failed) return reject();
      a.terminal = true;
      setState(a, failed ? 'error' : success ? 'done' : 'unknown', failed ? 'error' : success ? 'celebrate' : 'unknown', failed ? 'Turn failed' : success ? 'Turn complete — not project validation' : outcome === 'interrupted' ? 'Turn interrupted' : 'Turn ended; outcome unverified');
    } else if (type === 'error') {
      a.terminal = true; setState(a, 'error', 'error', 'Session error; inspect conversation');
    } else if (waits.has(type)) {
      setState(a, 'waiting', 'waiting', type === 'approval.request' ? 'Approval needed' : 'Input needed', a.tool);
      a.waitingToolId = str(payload.tool_id) || a.toolId || '';
    } else if (type === 'tool.complete') {
      const result = record(payload.result);
      const failed = result.is_error === true || result.success === false || Boolean(result.error);
      if (failed) setState(a, 'error', 'error', 'Tool reported failure; inspect conversation');
      else if (a.status !== 'waiting' || (a.waitingToolId && a.waitingToolId === str(payload.tool_id))) {
        setState(a, 'active', 'thinking', 'Tool completed'); a.waitingToolId = '';
        if (a.toolId === str(payload.tool_id)) a.toolId = '';
      }
    } else if (type === 'tool.start' || type === 'tool.generating' || type === 'subagent.tool') {
      if (a.status !== 'waiting') {
        const tool = label(payload.name || payload.tool_name), activity = classifyTool(tool);
        a.toolId = str(payload.tool_id);
        setState(a, activity === 'waiting' ? 'waiting' : 'active', activity, tool ? `Tool: ${tool}` : 'Tool activity', tool);
        if (activity === 'waiting') a.waitingToolId = a.toolId;
      }
    } else if (a.status !== 'waiting') {
      const activity = type === 'status.update' ? 'planning' : type.startsWith('message.') ? 'writing' : 'thinking';
      setState(a, 'active', activity, type === 'status.update' ? 'Compacting context' : activity === 'writing' ? 'Streaming response' : 'Reasoning');
    }
    fingerprints.set(a.id, fingerprint);
    if (toolToken) { toolEvents.add(toolToken); if (toolEvents.size > 4096) toolEvents.delete(toolEvents.values().next().value); }
    a.verified = true; a.lastSeen = now();
    // Commit lease metadata only after an activity event has been accepted;
    // rejected replay, housekeeping and malformed events cannot mint a source.
    if (observedLease) setConnection({id:c, profile:p, status:'observed'});
    const entry = { id: `${++eventNumber}`, type, agentId: a.id, connectionId: c, profile: p, sessionId: sid, at: a.lastSeen, status: a.status, text: `${a.name} · ${a.detail}` };
    events = limit ? [entry, ...events].slice(0, limit) : [];
    publish(); return true;
  }
  let eventNumber = 0;
  function dispose() {
    if (disposed) return;
    disposed = true;
    subscribers.clear();
    for (const cache of [agents, connections, profiles, aliases, sequences, fingerprints, toolEvents]) cache.clear();
    events = [];
    publish();
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { if (disposed || typeof listener !== 'function') return () => {}; subscribers.add(listener); return () => subscribers.delete(listener); },
    ingest, setConnection, observeSession, setProfiles,
    acknowledge(id) { const a = agents.get(id); if (disposed || !a?.attention) return false; edit(a).attention = null; publish(); return true; },
    dispose, destroy: dispose
  };
}
