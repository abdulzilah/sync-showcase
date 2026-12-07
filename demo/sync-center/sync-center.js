/*
 * Sync Center demo: original, self-contained simulation. Mock data only.
 * It illustrates concepts (encrypted queue, idempotent replay, version conflicts,
 * delta pull with tombstones, manual review). It contains no production code.
 */
(function (root) {
  'use strict';

  // ------------------------------------------------------------------ utils
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const hex = (u8) => Array.from(u8).map((b) => b.toString(16).padStart(2, '0')).join('');
  const rid = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const subtle = (typeof crypto !== 'undefined' && crypto.subtle) ? crypto.subtle : null;

  // Demo-scale parameters (real systems use larger, configurable values).
  const CONFIG = {
    queueBound: 8,        // max active rows
    retryBudget: 3,       // server-side failures before manual review
    backoffBaseMs: 1500,  // exponential backoff base
    backoffMaxMs: 8000,
    latencyMs: 450,       // simulated network latency
    tickMs: 400,
  };

  // ------------------------------------------------------------ fake server
  function createServer() {
    const s = {
      seq: 0,
      records: {},
      changes: [],           // delta feed: {seq,id,version,deleted,data}
      outcomes: new Map(),     // idempotency key -> stored outcome
      inject: { drop: false, fail503: false, reject422: false },
      nextId: 1003,
    };
    function bump(id, deleted) {
      s.seq += 1;
      const r = s.records[id];
      s.changes.push({ seq: s.seq, id, version: r.version, deleted: !!deleted, data: deleted ? null : { ...r.data } });
    }
    s.seed = function () {
      s.records = {
        1001: { version: 3, data: { table: 4, items: 'Lentil soup, Fattoush', note: 'No onions', status: 'preparing' } },
        1002: { version: 2, data: { table: 7, items: 'Mixed grill', note: '', status: 'served' } },
      };
      s.seq = 0; s.changes = [];
      Object.keys(s.records).forEach((id) => bump(id, false));
      s.outcomes = new Map();
    };
    s.seed();

    // A single request handler. Returns {status, body, replayed?}; may throw to
    // simulate a lost connection (transport failure).
    s.handle = async function (req) {
      await sleep(CONFIG.latencyMs);
      if (s.outcomes.has(req.idemKey)) {
        return { ...s.outcomes.get(req.idemKey), replayed: true };
      }
      if (s.inject.fail503) { s.inject.fail503 = false; return { status: 503, body: { error: 'temporarily unavailable' } }; }
      if (s.inject.reject422) { s.inject.reject422 = false; return { status: 422, body: { error: 'rejected by validation (demo)' } }; }
      let out;
      if (req.kind === 'create') {
        const id = s.nextId++;
        s.records[id] = { version: 1, data: { ...req.payload, status: 'new' } };
        bump(id, false);
        out = { status: 201, body: { id, version: 1 } };
      } else {
        const r = s.records[req.recordId];
        if (!r) out = { status: 404, body: { error: 'record no longer exists' } };
        else if (r.version !== req.baseVersion) {
          out = { status: 409, body: { error: 'version mismatch', current: { version: r.version, data: { ...r.data } } } };
        } else {
          r.data = { ...r.data, ...req.payload };
          r.version += 1;
          bump(req.recordId, false);
          out = { status: 200, body: { id: req.recordId, version: r.version } };
        }
      }
      // The server records the outcome per idempotency key (for any decided outcome).
      s.outcomes.set(req.idemKey, out);
      if (s.inject.drop) { s.inject.drop = false; throw new Error('connection lost before response'); }
      return out;
    };

    s.pull = async function (cursor) {
      await sleep(CONFIG.latencyMs / 2);
      const changes = s.changes.filter((c) => c.seq > cursor);
      return { changes, cursor: s.seq };
    };

    // Simulated second device.
    s.colleagueEdit = function (id, note) {
      const r = s.records[id]; if (!r) return false;
      r.data = { ...r.data, note }; r.version += 1; bump(id, false); return true;
    };
    s.colleagueDelete = function (id) {
      const r = s.records[id]; if (!r) return false;
      r.version += 1; bump(id, true); delete s.records[id]; return true;
    };
    return s;
  }

  // ------------------------------------------------------------ client core
  function createClient(server, hooks) {
    const c = {
      online: true,
      key: null,
      keyAvailable: true,
      rows: [],               // queue rows (all states, including terminal for display)
      quarantine: [],
      cache: { records: {}, cursor: 0 },
      seq: 0,
      busy: false,
      flags: {},
    };
    const emit = (e, d) => hooks && hooks.onEvent && hooks.onEvent(e, d);
    const log = (t, kind) => hooks && hooks.log && hooks.log(t, kind);
    const changed = () => hooks && hooks.render && hooks.render();

    c.init = async function () {
      c.rows = []; c.quarantine = []; c.seq = 0;
      c.key = subtle ? await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']) : null;
      c.keyAvailable = true;
      c.cache = { records: {}, cursor: 0 };
      const snap = await server.pull(0);
      applyChanges(snap.changes); c.cache.cursor = snap.cursor;
      changed();
    };

    function applyChanges(changes) {
      changes.forEach((ch) => {
        if (ch.deleted) delete c.cache.records[ch.id];
        else c.cache.records[ch.id] = { version: ch.version, data: ch.data };
      });
    }

    const activeStates = ['pending', 'syncing', 'retrying', 'conflict', 'review'];
    c.activeCount = () => c.rows.filter((r) => activeStates.includes(r.state)).length;

    // --- encryption helpers (AES-256-GCM; row id bound as associated data)
    async function seal(row, payload) {
      const json = JSON.stringify(payload);
      if (!subtle) { row.sealed = { iv: new Uint8Array(0), ct: enc.encode(json), plain: true }; return; }
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(row.id) }, c.key, enc.encode(json)));
      row.sealed = { iv, ct };
    }
    async function unseal(row) {
      if (row.sealed.plain) return JSON.parse(dec.decode(row.sealed.ct));
      const pt = await subtle.decrypt({ name: 'AES-GCM', iv: row.sealed.iv, additionalData: enc.encode(row.id) }, c.key, row.sealed.ct);
      return JSON.parse(dec.decode(pt));
    }

    // --- enqueue: write locally first, always
    c.enqueue = async function (kind, recordId, payload, label) {
      if (!c.keyAvailable) return { ok: false, reason: 'The queue key is unavailable. Pending changes cannot be read, so new writes are refused until it is restored.' };
      if (c.activeCount() >= CONFIG.queueBound) return { ok: false, reason: 'Queue is full (' + CONFIG.queueBound + '). New writes are refused rather than evicting older ones.' };
      const base = kind === 'update' ? (c.cache.records[recordId] || {}).version : null;
      const row = {
        id: 'w' + (++c.seq), label, kind, recordId, baseVersion: base,
        idemKey: rid(8), state: 'pending', budgetUsed: 0, transportFails: 0, nextAt: 0,
        reason: '', createdAt: Date.now(), resolution: null, server: null, preview: payload, wasOffline: !c.online,
      };
      await seal(row, payload);
      c.rows.push(row);
      log('queued "' + label + '" (key ' + row.idemKey.slice(0, 6) + '…, base v' + (base == null ? '-' : base) + ')', 'client');
      emit('enqueued', row);
      changed();
      c.kick();
      return { ok: true, row };
    };

    // --- engine
    const backoff = (n) => Math.min(CONFIG.backoffMaxMs, CONFIG.backoffBaseMs * Math.pow(2, n)) * (0.8 + Math.random() * 0.4);

    c.kick = function () { if (!c.busy) c.run(); };

    c.run = async function () {
      if (c.busy || !c.online || !c.keyAvailable) return;
      c.busy = true;
      try {
        let row;
        while (c.online && c.keyAvailable && (row = nextDue())) {
          await replay(row);
        }
        if (c.online) await pull();
      } finally { c.busy = false; changed(); }
    };

    function nextDue() {
      const now = Date.now();
      return c.rows.find((r) => (r.state === 'pending' || r.state === 'retrying') && r.nextAt <= now);
    }

    async function replay(row) {
      let payload;
      try { payload = await unseal(row); }
      catch (e) {
        // Authentication failed: quarantine this row, keep the rest of the queue moving.
        row.state = 'quarantined'; row.reason = 'Row failed authentication and was set aside (still encrypted).';
        c.rows = c.rows.filter((r) => r !== row); c.quarantine.push(row);
        log('row ' + row.id + ' failed GCM authentication → quarantined; queue continues', 'warn');
        emit('quarantined', row); changed(); return;
      }
      row.state = 'syncing'; changed();
      log('→ ' + row.kind.toUpperCase() + ' ' + (row.recordId || 'new') + ' base v' + (row.baseVersion == null ? '-' : row.baseVersion) + ' key ' + row.idemKey.slice(0, 6) + '…', 'client');
      let res;
      try {
        res = await server.handle({ idemKey: row.idemKey, kind: row.kind, recordId: row.recordId, baseVersion: row.baseVersion, payload });
      } catch (e) {
        // Transport failure: no answer. Does NOT consume the retry budget.
        row.transportFails += 1; row.state = 'retrying';
        row.reason = 'No response from the server (transport failure). Budget not consumed.';
        row.nextAt = Date.now() + backoff(Math.min(row.transportFails, 3));
        log('✗ no response (transport failure) — retry later, budget unchanged (' + row.budgetUsed + '/' + CONFIG.retryBudget + ')', 'warn');
        emit('transport-fail', row); return;
      }
      const tag = res.replayed ? ' [idempotent replay: stored outcome returned, not executed again]' : '';
      log('← ' + res.status + tag, res.status < 300 ? 'ok' : 'warn');
      if (res.status >= 200 && res.status < 300) {
        row.state = 'synced'; row.reason = res.replayed ? 'Accepted earlier; stored outcome returned.' : 'Accepted by server.';
        row.sealed = null; emit('synced', row);
      } else if (res.status === 409) {
        row.state = 'conflict'; row.server = res.body.current;
        row.reason = 'Someone else changed this record after you started editing.';
        emit('conflict', row);
      } else if (res.status === 408 || res.status === 429 || res.status >= 500) {
        row.budgetUsed += 1;
        if (row.budgetUsed >= CONFIG.retryBudget) {
          row.state = 'review'; row.reason = 'Retry budget used up (' + CONFIG.retryBudget + ' server-side failures).'; emit('review', row);
        } else {
          row.state = 'retrying'; row.nextAt = Date.now() + backoff(row.budgetUsed);
          row.reason = 'Server error ' + res.status + '. Retrying with backoff (' + row.budgetUsed + '/' + CONFIG.retryBudget + ').'; emit('retrying', row);
        }
      } else {
        // Any other 4xx: never success, never retried blindly.
        row.state = 'review'; row.reason = 'Server refused it (' + res.status + '): ' + ((res.body && res.body.error) || 'invalid request') + '. Not retried.';
        emit('review', row);
      }
    }

    async function pull() {
      const r = await server.pull(c.cache.cursor);
      if (r.changes.length) {
        applyChanges(r.changes);
        const dels = r.changes.filter((x) => x.deleted).length;
        log('delta pull: ' + r.changes.length + ' change(s)' + (dels ? ' incl. ' + dels + ' tombstone(s)' : '') + ', cursor ' + c.cache.cursor + ' → ' + r.cursor, 'client');
      }
      c.cache.cursor = r.cursor;
    }
    c.pull = async function () { if (c.online) { await pull(); changed(); } };

    // --- connectivity & key
    c.setOnline = function (v) {
      c.online = v;
      log(v ? 'connectivity restored' : 'connectivity lost', v ? 'ok' : 'warn');
      emit(v ? 'online' : 'offline');
      changed(); if (v) c.kick();
    };
    c.removeKey = function () { c.keyAvailable = false; log('queue key removed from secure storage (simulated)', 'warn'); emit('key-removed'); changed(); };
    c.restoreKey = function () { c.keyAvailable = true; log('queue key restored', 'ok'); changed(); c.kick(); };
    c.corrupt = function (row) {
      if (!row.sealed || row.sealed.plain) return false;
      row.sealed.ct = row.sealed.ct.slice(); row.sealed.ct[0] ^= 0xff;
      log('flipped a byte in the ciphertext of ' + row.id + ' (simulated storage corruption)', 'warn'); changed(); return true;
    };

    // --- user actions from the Sync Center
    c.retryNow = function (row) { row.nextAt = 0; if (row.state === 'review') { row.state = 'pending'; row.budgetUsed = 0; } changed(); c.kick(); };
    c.syncNow = function () { c.rows.forEach((r) => { if (r.state === 'retrying') r.nextAt = 0; }); c.kick(); };
    c.keepMine = function (row) {
      row.baseVersion = row.server.version;             // re-submit on top of the current server version
      row.idemKey = rid(8);                             // a new write intent gets a new key
      row.state = 'pending'; row.resolution = 'kept mine'; row.reason = 'Re-submitting your change on top of the current server version.';
      row.nextAt = 0; log('resolve ' + row.id + ': keep mine → new base v' + row.baseVersion, 'client');
      emit('resolved', row); changed(); c.kick();
    };
    c.useServer = function (row) {
      c.cache.records[row.recordId] = { version: row.server.version, data: row.server.data };
      row.state = 'resolved'; row.resolution = 'used server'; row.sealed = null;
      row.reason = 'Your change was discarded; the server snapshot was restored.';
      log('resolve ' + row.id + ': use server → snapshot v' + row.server.version + ' restored', 'client');
      emit('resolved', row); changed();
    };
    c.discard = function (row) {
      row.state = 'resolved'; row.resolution = 'discarded'; row.sealed = null; row.reason = 'Discarded by the user.'; emit('resolved', row); changed();
    };
    c.clearFinished = function () { c.rows = c.rows.filter((r) => activeStates.includes(r.state)); changed(); };

    c.timer = setInterval(() => { if (c.online && c.rows.some((r) => r.state === 'retrying')) c.kick(); }, CONFIG.tickMs);
    return c;
  }

  const api = { CONFIG, createServer, createClient };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SyncDemo = api;
})(typeof window !== 'undefined' ? window : globalThis);
