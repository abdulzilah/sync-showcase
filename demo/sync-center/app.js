/* UI layer for the Sync Center demo. Plain DOM, no dependencies, no build step. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const { createServer, createClient, CONFIG } = window.SyncDemo;

  let server, client;
  const progress = { wentOffline: false, queuedOffline: 0, colleague: false, backOnline: false, conflictSeen: false, resolved: false };
  const editing = {};   // record id -> draft note
  const stateLabel = { pending: 'Pending', syncing: 'Syncing', retrying: 'Retrying', conflict: 'Conflict', review: 'Needs review', synced: 'Synced', resolved: 'Resolved', quarantined: 'Quarantined' };

  const STEPS = [
    ['Switch to offline', 'Use the connectivity switch at the top right.'],
    ['Queue two changes while offline', 'Place a new order, and change the note on order #1001. Both appear as Pending in the Sync Center.'],
    ['Simulate a colleague editing #1001 on the server', 'Use "Colleague edits #1001" in the server panel. Your device does not know yet.'],
    ['Go back online', 'The new order syncs. The edit to #1001 is rejected because its base version is now out of date.'],
    ['Resolve the conflict', 'Compare both versions in the Sync Center and choose "Keep mine" or "Use server".'],
  ];

  function log(text, kind) {
    const el = $('log');
    const t = new Date().toLocaleTimeString([], { hour12: false });
    const div = document.createElement('div');
    div.className = kind || '';
    div.textContent = t + '  ' + text;
    el.appendChild(div); el.scrollTop = el.scrollHeight;
  }

  function onEvent(e, row) {
    if (e === 'offline') progress.wentOffline = true;
    if (e === 'enqueued' && row.wasOffline) progress.queuedOffline += 1;
    if (e === 'online' && progress.wentOffline) progress.backOnline = true;
    if (e === 'conflict') progress.conflictSeen = true;
    if (e === 'resolved' && progress.conflictSeen && row.resolution !== 'discarded') progress.resolved = true;
  }

  function currentStep() {
    const done = [progress.wentOffline, progress.queuedOffline >= 2, progress.colleague, progress.backOnline, progress.resolved];
    return { done, current: done.indexOf(false) };
  }

  function renderSteps() {
    const { done, current } = currentStep();
    $('steps').innerHTML = STEPS.map((s, i) =>
      '<li class="' + (done[i] ? 'done' : i === current ? 'current' : '') + '"><span class="dot">' + (done[i] ? '✓' : i + 1) + '</span><span><b>' + esc(s[0]) + '</b><br><span style="font-size:12.5px">' + esc(s[1]) + '</span></span></li>'
    ).join('');
  }

  function recView(id, rec) {
    const pend = client.rows.filter((r) => r.recordId == id && ['pending', 'syncing', 'retrying', 'conflict', 'review'].includes(r.state));
    const note = pend.length ? pend[pend.length - 1].preview.note : rec.data.note;
    const draft = editing[id] != null ? editing[id] : note;
    return '<div class="rec"><div class="top"><span>Order #' + id + ' · table ' + esc(rec.data.table) + '</span><span class="meta">v' + rec.version + '</span></div>' +
      '<div class="meta">' + esc(rec.data.items) + ' · ' + esc(rec.data.status) + (pend.length ? ' <span class="tag">unsynced change</span>' : '') + '</div>' +
      '<input type="text" data-note="' + id + '" value="' + esc(draft) + '" placeholder="Kitchen note">' +
      '<button class="btn small primary" data-save="' + id + '">Save note</button></div>';
  }

  function renderLocal() {
    const ae = document.activeElement;
    const typing = ae && ae.getAttribute && ae.getAttribute('data-note') != null;
    $('cursorInfo').textContent = 'Local cache · sync cursor ' + client.cache.cursor + ' · queue ' + client.activeCount() + '/' + CONFIG.queueBound;
    if (typing) return;   // do not rebuild inputs while the user is typing
    const ids = Object.keys(client.cache.records);
    $('records').innerHTML = ids.length ? ids.map((id) => recView(id, client.cache.records[id])).join('') : '<div class="empty">No orders in the local cache.</div>';
  }

  function dataView(d, other) {
    return ['table', 'items', 'note', 'status'].map((k) => {
      const differs = other && String(other[k]) !== String(d[k]);
      return esc(k) + ': <span class="' + (differs ? 'diff' : '') + '">' + esc(d[k] === '' ? '(empty)' : d[k]) + '</span>';
    }).join('<br>');
  }

  function renderQueue() {
    const rows = client.rows.slice().reverse();
    const counts = {};
    client.rows.forEach((r) => { counts[r.state] = (counts[r.state] || 0) + 1; });
    $('counts').innerHTML = ['pending', 'retrying', 'conflict', 'review', 'synced', 'resolved'].map((s) =>
      '<span class="chip c-' + s + '">' + stateLabel[s] + ' ' + (counts[s] || 0) + '</span>').join('');

    let banners = '';
    if (!client.online) banners += '<div class="banner off"><b>Offline.</b> Changes are saved on this device and will sync when the connection returns.</div>';
    if (!client.keyAvailable) banners += '<div class="banner key"><b>Queue is locked.</b> The encryption key is missing from secure storage, so pending changes cannot be read. Replay is paused, nothing was deleted, and new writes are refused. <button class="btn small" data-act="restoreKey">Restore key</button></div>';
    $('banners').innerHTML = banners;

    if (!rows.length) { $('queue').innerHTML = '<div class="empty">Nothing queued. Place an order or edit a note.</div>'; }
    else $('queue').innerHTML = rows.map((r) => {
      let body = '';
      if (r.state === 'conflict') {
        body += '<div class="cmp"><div><h4>Your version (base v' + r.baseVersion + ')</h4>' + dataView({ ...client.cache.records[r.recordId]?.data, ...r.preview }, r.server.data) + '</div>' +
          '<div><h4>Server version (v' + r.server.version + ')</h4>' + dataView(r.server.data, { ...client.cache.records[r.recordId]?.data, ...r.preview }) + '</div></div>' +
          '<div class="actions"><button class="btn small teal" data-act="keep" data-row="' + r.id + '">Keep mine</button><button class="btn small primary" data-act="server" data-row="' + r.id + '">Use server</button></div>';
      } else if (r.state === 'review') {
        body += '<div class="actions"><button class="btn small" data-act="retry" data-row="' + r.id + '">Retry</button><button class="btn small warn" data-act="discard" data-row="' + r.id + '">Discard</button></div>';
      } else if (r.state === 'retrying') {
        body += '<div class="actions"><button class="btn small" data-act="retry" data-row="' + r.id + '">Retry now</button></div>';
      }
      const ct = r.sealed ? (r.sealed.plain ? '(encryption unavailable in this browser context)' : esc(Array.from(r.sealed.ct.slice(0, 14)).map((b) => b.toString(16).padStart(2, '0')).join('')) + '…') : '(payload cleared)';
      return '<div class="q ' + r.state + '"><div class="head"><span class="title">' + esc(r.label) + '</span><span class="chip c-' + r.state + '">' + stateLabel[r.state] + (r.resolution ? ' · ' + esc(r.resolution) : '') + '</span></div>' +
        '<div class="reason">' + esc(r.reason || (r.state === 'pending' ? (client.online ? 'Waiting to sync.' : 'Waiting for a connection.') : '')) + '</div>' + body +
        '<details><summary>Technical details</summary>idempotency key <code>' + esc(r.idemKey) + '</code> · base version <code>' + (r.baseVersion == null ? 'n/a' : 'v' + r.baseVersion) + '</code> · retry budget <code>' + r.budgetUsed + '/' + CONFIG.retryBudget + '</code> · transport failures <code>' + r.transportFails + '</code><br>AES-256-GCM ciphertext <code>' + ct + '</code></details></div>';
    }).join('');

    $('quarantine').innerHTML = client.quarantine.length ? '<h2 style="margin-top:14px">Set aside (unreadable)</h2>' + client.quarantine.map((r) =>
      '<div class="q"><div class="head"><span class="title">' + esc(r.label) + '</span><span class="chip c-quarantined">Quarantined</span></div><div class="reason">' + esc(r.reason) + ' The rest of the queue kept syncing.</div></div>').join('') : '';
  }

  function renderServer() {
    const ids = Object.keys(server.records);
    $('serverRecs').innerHTML = ids.length ? ids.map((id) => {
      const r = server.records[id];
      return '<div class="rec"><div class="top"><span>#' + id + ' · table ' + esc(r.data.table) + '</span><span class="meta">v' + r.version + '</span></div><div class="meta">note: ' + esc(r.data.note || '(empty)') + ' · ' + esc(r.data.status) + '</div></div>';
    }).join('') : '<div class="empty">No records.</div>';
    const armed = Object.keys(server.inject).filter((k) => server.inject[k]);
    $('injState').textContent = armed.length ? 'Armed: ' + armed.map((k) => ({ drop: 'lose the response', fail503: '503', reject422: '422' }[k])).join(', ') + '. Applies to the next replayed write.' : 'No failure armed.';
    ['injDrop', 'inj503', 'inj422'].forEach((id) => $(id).classList.toggle('arm', { injDrop: server.inject.drop, inj503: server.inject.fail503, inj422: server.inject.reject422 }[id]));
    $('keyBtn').textContent = client.keyAvailable ? 'Remove queue key' : 'Restore queue key';
  }

  function renderNet() {
    $('netLabel').textContent = client.online ? 'ONLINE' : 'OFFLINE';
    $('netSwitch').classList.toggle('on', client.online);
    $('netSwitch').setAttribute('aria-checked', String(client.online));
  }

  function render() { renderNet(); renderSteps(); renderLocal(); renderQueue(); renderServer(); }

  async function start() {
    server = createServer();
    client = createClient(server, { render, log: (t, k) => log(t, k), onEvent });
    Object.assign(progress, { wentOffline: false, queuedOffline: 0, colleague: false, backOnline: false, conflictSeen: false, resolved: false });
    Object.keys(editing).forEach((k) => delete editing[k]);
    $('log').innerHTML = '';
    log('demo ready: 2 mock orders on the server, queue key generated in secure storage (simulated)', 'client');
    await client.init();
    render();
  }

  // ----------------------------------------------------------- interactions
  $('netSwitch').addEventListener('click', () => { client.setOnline(!client.online); });
  $('resetBtn').addEventListener('click', () => { clearInterval(client.timer); start(); });
  $('syncNow').addEventListener('click', () => client.syncNow());
  $('clearBtn').addEventListener('click', () => client.clearFinished());

  $('placeBtn').addEventListener('click', async () => {
    const table = $('newTable').value, items = $('newItems').value;
    const res = await client.enqueue('create', null, { table: Number(table), items, note: '' }, 'New order, table ' + table);
    if (!res.ok) log('refused: ' + res.reason, 'warn');
  });

  $('records').addEventListener('input', (e) => { const id = e.target.getAttribute('data-note'); if (id) editing[id] = e.target.value; });
  $('records').addEventListener('click', async (e) => {
    const id = e.target.getAttribute('data-save'); if (!id) return;
    const note = (editing[id] != null ? editing[id] : '');
    delete editing[id];
    const res = await client.enqueue('update', Number(id), { note }, 'Edit note, order #' + id);
    if (!res.ok) log('refused: ' + res.reason, 'warn');
    render();
  });

  document.addEventListener('click', (e) => {
    const act = e.target.getAttribute && e.target.getAttribute('data-act'); if (!act) return;
    const row = client.rows.find((r) => r.id === e.target.getAttribute('data-row'));
    if (act === 'keep' && row) client.keepMine(row);
    else if (act === 'server' && row) client.useServer(row);
    else if (act === 'retry' && row) client.retryNow(row);
    else if (act === 'discard' && row) client.discard(row);
    else if (act === 'restoreKey') client.restoreKey();
  });

  $('colEdit').addEventListener('click', () => {
    if (server.colleagueEdit(1001, 'Allergy: nuts (updated by a colleague)')) { progress.colleague = true; log('[server] another device edited #1001 → v' + server.records[1001].version, 'srv'); }
    else log('[server] #1001 no longer exists', 'srv');
    render();
  });
  $('colDel').addEventListener('click', () => {
    if (server.colleagueDelete(1002)) { log('[server] another device removed #1002 (tombstone published in the delta feed)', 'srv'); if (client.online) client.pull(); }
    else log('[server] #1002 was already removed', 'srv');
    render();
  });
  $('injDrop').addEventListener('click', () => { server.inject.drop = !server.inject.drop; render(); });
  $('inj503').addEventListener('click', () => { server.inject.fail503 = !server.inject.fail503; render(); });
  $('inj422').addEventListener('click', () => { server.inject.reject422 = !server.inject.reject422; render(); });
  $('corruptBtn').addEventListener('click', () => {
    const row = client.rows.find((r) => ['pending', 'retrying'].includes(r.state) && r.sealed && !r.sealed.plain);
    if (!row) { log('no pending encrypted row to corrupt. Go offline and queue a change first.', 'warn'); return; }
    client.corrupt(row);
  });
  $('keyBtn').addEventListener('click', () => { client.keyAvailable ? client.removeKey() : client.restoreKey(); });

  setInterval(() => { if (client) render(); }, 700);
  start();
})();
