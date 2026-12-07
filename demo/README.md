# Sync Center demo

An interactive, self-contained simulation of an offline write queue and its reconciliation with a server. It is original code with mock data only.

## Open it

No build step, no dependencies, no network.

- **Live demo:** [https://abdulzilah.github.io/sync-showcase/demo/sync-center/](https://abdulzilah.github.io/sync-showcase/demo/sync-center/)
- **Easiest:** open [`sync-center/index.html`](sync-center/index.html) directly in a modern browser (double-click the file).
- **Or serve the folder:** `cd demo/sync-center && python3 -m http.server 8080`, then visit http://localhost:8080.

The queue rows are really encrypted with AES-256-GCM using the browser's Web Crypto API. If your browser does not expose it for the current context, the demo says so in each row's technical details and continues unencrypted.

## What you are looking at

| Panel | Role |
|---|---|
| **1. Manager app (local view)** | The device's cache of server records, with a form to add an order and edit notes. All writes go to the queue first. |
| **2. Sync Center** | The queue: pending, retrying, conflict and needs-review items, with the actions available for each. |
| **3. Fake server and controls** | The server's records, plus controls to simulate another device and to inject failures. |
| **Request log** | Every replay, response and delta pull, in order. |

## Walkthrough: the main story

The same five steps appear as a checklist at the top left of the page.

1. **Go offline.** Use the switch at the top right.
2. **Queue two changes.** Click *Place order*, then edit the note on order #1001 and click *Save note*. In the Sync Center both show as **Pending**. Open *Technical details* to see the idempotency key, base version and ciphertext.
3. **Simulate a colleague.** Click *Colleague edits #1001*. The server's #1001 jumps a version. Your device does not know.
4. **Go online.** The new order replays and becomes **Synced**. The edit to #1001 is sent with its old base version, so the server answers with a version mismatch and the item becomes a **Conflict**.
5. **Resolve it.** The Sync Center shows your version beside the server's, with differences highlighted.
   - **Keep mine** re-submits your change on top of the current server version, with a fresh idempotency key. It then syncs.
   - **Use server** discards your change and restores the server snapshot.

## Experiments

| Try this | What it shows |
|---|---|
| Click **Lose the response**, then replay a write | The server executes the write but the client sees a transport failure. The row retries with the **same idempotency key**; the server returns the stored outcome instead of executing again. The retry budget is not consumed. |
| Click **Server error (503)** | The row goes to **Retrying** with exponential backoff and consumes retry budget. Arm it again for each attempt: after three server-side failures the row moves to **Needs review**. |
| Click **Reject (422)** | A 4xx is never treated as success and is not retried blindly. The row goes straight to **Needs review**. |
| Go offline, queue a change, click **Corrupt a queued row**, go online | GCM authentication fails. The row is **quarantined** and the rest of the queue keeps syncing. |
| Click **Remove queue key** | Replay pauses, a blocking banner appears, new writes are refused, and nothing is deleted. **Restore** resumes. |
| Click **Colleague removes #1002** | A tombstone appears in the delta feed and the order disappears from the local cache after the next pull. |
| Queue more than eight changes while offline | The bounded queue refuses new writes instead of evicting old ones. |

## What is simulated

Everything. The "server" is a JavaScript object in the page; latency is artificial; retry timings are shortened for demonstration. The demo contains no production code, no real API, and no pricing or payment logic.

## Files

- `sync-center/index.html`: page and styles.
- `sync-center/app.js`: UI rendering and interactions.
- `sync-center/sync-center.js`: the simulated server, the client queue, encryption and the sync engine.

The code is MIT licensed; see the repository `LICENSE`.

## Hosting

The folder is static and is served by GitHub Pages from the `main` branch at [https://abdulzilah.github.io/sync-showcase/demo/sync-center/](https://abdulzilah.github.io/sync-showcase/demo/sync-center/). All asset paths are relative, and the page is served over HTTPS, so the browser's Web Crypto API (AES-256-GCM) is available.
