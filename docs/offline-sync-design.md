# Offline-first sync: a design case study

**Product:** Sync Partners, a restaurant operations platform for the Syrian and Lebanese market.
**Scope of this document:** the design of the manager app's offline write path and its reconciliation with the server. It is written at concept and design level. Implementation details that are specific to the product (wire formats, lock format, pricing rules, payment handling) are intentionally not described. See [Deliberately left out](#8-deliberately-left-out).

## Contents

1. [Problem](#1-problem)
2. [Constraints](#2-constraints)
3. [Approach](#3-approach)
   - [3.1 Architecture of the write path](#31-architecture-of-the-write-path)
   - [3.2 Queue encryption](#32-queue-encryption)
   - [3.3 Retry semantics](#33-retry-semantics)
   - [3.4 Price locking for offline cash orders](#34-price-locking-for-offline-cash-orders)
   - [3.5 Conflict detection and delta sync](#35-conflict-detection-and-delta-sync)
   - [3.6 Sync Center UX](#36-sync-center-ux)
4. [Outcome](#4-outcome)
5. [Trade-offs and known limits](#5-trade-offs-and-known-limits)
6. [Alternatives considered](#6-alternatives-considered)
7. [Try it: the demo](#7-try-it-the-demo)
8. [Deliberately left out](#8-deliberately-left-out)

---

## 1. Problem

A restaurant's busiest moments are also when a bad connection hurts most. In the target market, connectivity is unreliable: links drop for minutes or hours, power cuts take routers down, and mobile data is intermittent. Card payments are largely unavailable, so most orders are settled in cash at the table or on delivery. The order does not wait for the network. A waiter takes it, the kitchen cooks it, and the customer pays.

A conventional "online-only with a retry spinner" app fails in this setting in two ways:

- **It blocks work.** If the server is unreachable, the user cannot take orders, edit tabs or mark items as served.
- **It loses or duplicates work.** Naive retry logic either drops a write that failed once, or sends it twice and creates duplicate orders or double-applied changes.

The design goal is therefore: **the app must keep accepting work while offline, must never silently lose an accepted write, must never apply a write twice, and must show the user clearly anything that needs a human decision.**

## 2. Constraints

| Constraint | Consequence for the design |
|---|---|
| Connectivity is intermittent and unpredictable, from seconds to hours. | Every user action that changes data must have an offline path. Replay must tolerate partial progress and restarts. |
| Staff devices are shared, inexpensive and sometimes lost. | Pending writes contain customer and order data, so the queue is encrypted at rest and the key is kept out of the data store. |
| Cash is the dominant payment method. | An offline cash order must be priced correctly without being able to ask the server at that moment, and without letting a stale or tampered price through. |
| Several people edit the same restaurant's data. | Concurrent edits are normal. Conflicts must be detected, not overwritten silently. |
| One codebase on web, mobile and desktop. | The design relies on capabilities that exist on every platform (a local store, authenticated encryption, a platform key facility), not on one platform's background-sync features. |
| Users are restaurant staff, not engineers. | Failure states must be understandable. "Retry" and "Review" must be offered in plain language, in English and Arabic, right-to-left included. |
| The backend is the source of truth. | The client never decides a final outcome on its own. It proposes; the server accepts, rejects or reports a conflict. |

## 3. Approach

### 3.1 Architecture of the write path

```mermaid
flowchart LR
  UI["Feature UI"] -->|"user action"| REPO["Repository layer"]
  REPO -->|"online"| API["Server API"]
  REPO -->|"offline or failed"| ENQ["Enqueue"]
  ENQ --> ENC["Encrypt row<br/>(AES-256-GCM)"]
  KEY["Platform secure storage<br/>(key)"] -.-> ENC
  ENC --> Q[("Write queue<br/>bounded, ordered")]
  Q --> ENG["Sync engine"]
  ENG -->|"replay with idempotency key<br/>+ base version"| API
  API -->|"result / conflict / error"| ENG
  ENG --> Q
  API -->|"delta feed (cursor)"| CACHE[("Local cache<br/>versions + cursor")]
  Q --> SC["Sync Center"]
  CACHE --> SC
```

Design rules that apply across the whole path:

1. **Write locally first.** The user action is recorded durably before any network attempt. The UI reflects it immediately (optimistic state) and marks it as unsynced.
2. **One ordered queue per device and restaurant.** Order matters: "create tab" must replay before "add item to tab". Replay preserves enqueue order for dependent writes.
3. **The server is the arbiter.** Every replayed write carries enough context (an idempotency key and the version of the record the user started from) for the server to decide.
4. **Nothing is dropped silently.** Every queue row ends in a visible terminal state: synced, resolved, or explicitly discarded by a user.

### 3.2 Queue encryption

**What is encrypted.** Each queued write is a row containing the intended change and its metadata. The payload of every row is encrypted with **AES-256-GCM**. GCM is authenticated encryption, so tampering or corruption is detected at decryption time rather than producing garbage data. As with any use of GCM, every row needs its own unique nonce, and binding the row identifier as associated data is good practice because it stops a ciphertext from being swapped between rows undetected.

**Where the key lives.** A random 256-bit key is generated on first use and stored in the **platform's secure storage** (the OS keystore or keychain where one exists, and the closest equivalent on the web). The key is never written next to the queue, never logged and never sent to the server. Separating the key from the data means a copy of the local database alone is not enough to read pending orders.

**Corrupt rows are quarantined, not fatal.** If a row fails authentication or cannot be parsed:

- the row is **moved to a quarantine area**, still encrypted, and excluded from replay;
- the rest of the queue keeps working: one bad row never wipes or blocks the queue;
- the quarantined row appears in the Sync Center as "needs attention" so a person can see that something was set aside, and so the occurrence can be reported;
- the row is retained rather than deleted, so that it remains available for diagnosis.

**A missing key fails visibly.** If the key cannot be obtained (for example the keystore was reset, or the app was restored onto a different device), the app does not fall back to plaintext and does not discard the queue. Instead:

- queue replay is **paused** and the Sync Center shows a clear blocking state that explains that pending changes are present but cannot be read;
- the encrypted rows stay untouched, so nothing is lost if the key later becomes available;
- new writes are not accepted into an unreadable queue without telling the user.

The principle is that a security control which fails closed must also fail loudly. A silent failure would look to the user like "my orders synced", which is the worst possible outcome.

```mermaid
flowchart TD
  A["Dequeue row"] --> B{"Key available?"}
  B -- "no" --> P["Pause replay<br/>show blocking state in Sync Center<br/>rows untouched"]
  B -- "yes" --> C{"Decrypt + authenticate"}
  C -- "fails" --> Q["Quarantine row (still encrypted)<br/>flag in Sync Center<br/>continue with next row"]
  C -- "ok" --> D["Replay write"]
```

### 3.3 Retry semantics

The sync engine runs when connectivity returns, when the app is foregrounded, and on a timer while rows are waiting.

**Exponential backoff with jitter.** After a failed attempt a row waits before its next attempt. The delay grows exponentially up to a ceiling, with random jitter so that many devices coming back online together do not hit the server in lockstep.

**A bounded queue.** The queue has a maximum size. When it is full, new writes are refused with an explicit message rather than evicting old ones. Evicting would trade a visible limit for silent data loss, and the second is worse. The bound also keeps replay time and local storage predictable.

**Idempotency keys.** An idempotency key is generated **when the write is enqueued** and stored with the row. Every attempt for that row sends the same key. The server records the outcome per key and, if it sees the key again, returns the stored outcome instead of executing the write again. This makes retries safe in the one situation clients cannot otherwise resolve: *the request reached the server, but the response never reached the client*.

```mermaid
sequenceDiagram
  autonumber
  participant C as Client (sync engine)
  participant S as Server (sync service)
  C->>S: write + idempotency key K + base version
  S->>S: execute, record outcome for K
  S--xC: response lost (network drop)
  Note over C: Attempt counted as a transport failure.<br/>Row stays queued with the same K.
  C->>S: same write + same key K
  S->>S: K already recorded, do not execute again
  S-->>C: stored outcome (success)
  Note over C: Row becomes synced exactly once
```

**Transport failures do not consume the retry budget.** The engine distinguishes *"I could not talk to the server"* (timeouts, DNS failure, connection reset, no network) from *"the server answered and said no"*. Only the second kind counts toward the retry budget. If the device is simply offline for a day, the row is not penalised for it; it just waits. Otherwise a long outage would push every healthy row into manual review for a reason that has nothing to do with the row.

**A 4xx is never treated as success.** A client error response means the server understood the request and refused it. The engine never marks such a row as synced, and it never retries it blindly:

| Server answer | Meaning | Engine behaviour |
|---|---|---|
| 2xx | Accepted (or an idempotent replay of an earlier acceptance). | Mark **synced**; remove from the active queue. |
| Version mismatch (conflict class of 4xx) | The record changed on the server after the user's base version. | Mark **conflict**; hand to the Sync Center. |
| Other 4xx (validation, permission, record no longer exists) | The request is wrong and retrying will not change that. | Mark **manual review** immediately; do not retry. |
| Rate-limit or timeout class | The server asks for patience. | Treat as retryable with backoff. |
| 5xx | Server-side failure. | **Retry** with backoff; counts toward the budget. |
| No response | Transport failure. | **Retry** with backoff; does **not** count toward the budget. |

**A manual-review threshold.** A row that has consumed its retry budget with server-side failures stops retrying and moves to **manual review**. This prevents an endless retry loop against a request that the server persistently fails, and it makes a human aware instead of leaving a row spinning forever.

### 3.4 Price locking for offline cash orders

*This section is conceptual by design. The lock format and any pricing rules are not described.*

**The problem.** An offline cash order needs a price at the moment it is taken. If the client simply sends the price it computed from its cached menu, then a stale cache or a modified client could submit a wrong price once the order replays. If the client refuses to price offline, the restaurant cannot sell.

**The idea.** Prices for offline cash orders are anchored to the server:

1. **Issue.** While the device is online, it can request a **server-issued, time-limited price lock**. The lock is created and authenticated by the server, so the client cannot forge or extend it.
2. **Use.** When the device is offline, an order taken against that lock is stored in the queue with the lock attached. The customer sees a price that was authorised by the server earlier.
3. **Revalidate on replay.** When the order replays, the server **revalidates the lock** instead of trusting the number in the payload. It checks that the lock is genuine, unexpired for the purpose it was used, and consistent with what the order contains.
4. **Decide.** If the lock is valid, the order is accepted. If it is not, the order does not silently pass: it goes to the Sync Center for a person to resolve.

```mermaid
sequenceDiagram
  autonumber
  participant C as Manager app
  participant S as Server
  Note over C,S: While online
  C->>S: request price lock
  S-->>C: time-limited, server-authenticated lock
  Note over C: Device goes offline
  C->>C: take cash order, store in queue with lock
  Note over C,S: Connectivity returns
  C->>S: replay order + lock + idempotency key
  S->>S: revalidate lock, never trust client price
  alt lock valid
    S-->>C: accepted
  else lock invalid or expired
    S-->>C: rejected, needs review
    C->>C: Sync Center shows the order for a decision
  end
```

**Why this shape.** The client stays usable offline; the server keeps authority over money; and the failure case is visible instead of silent. The trade-off is that a lock has a limited life, so a device that has been offline for a long time cannot price new cash orders against an old lock. That limit is intentional and is surfaced in the UI.

### 3.5 Conflict detection and delta sync

**Version-based detection.** Every server record carries a version that changes on each write. When the client edits a record, it remembers the version it started from (the *base version*) and sends it with the write. The server compares:

- base version equals current version: the write applies on top of what the user saw. Accept.
- base version is older than current: someone else changed the record in between. **Conflict.** The server rejects the write with a conflict answer that includes the current server state.

This is optimistic concurrency control. It avoids locks (which are impractical across offline devices) and avoids silent last-write-wins (which loses data without anyone knowing).

**Delta sync with cursors.** Rather than re-downloading everything, the client keeps a **cursor**, an opaque position in the server's change feed. It asks for "changes since this cursor" and receives a page of changes plus a new cursor. The cursor is stored with the local cache only after the page has been applied, so an interrupted sync resumes where it stopped and never skips changes.

**Tombstones.** Deleting a record cannot simply remove it from the feed, because an offline client would never learn about the deletion. The server therefore emits a **tombstone** (identifier, version, deletion marker) for deleted records, and clients apply it by removing the record locally. Tombstones are kept for a limited window. A client whose cursor is older than that window cannot rely on deltas and performs a **full resync** instead.

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant S as Server
  C->>S: changes since cursor N
  S-->>C: page of upserts + tombstones, new cursor M, hasMore
  C->>C: apply page to local cache, then persist cursor M
  alt hasMore
    C->>S: changes since cursor M
  else cursor too old
    S-->>C: resync required
    C->>S: full snapshot request
  end
```

**The state machine.** Each queued write moves through these states. This is the model the Sync Center displays.

```mermaid
stateDiagram-v2
  [*] --> pending: user action enqueued
  pending --> syncing: online, row dequeued
  syncing --> synced: server accepted
  syncing --> retrying: transport failure or 5xx
  retrying --> syncing: backoff elapsed
  retrying --> manual_review: retry budget exhausted
  syncing --> conflict: version mismatch
  syncing --> manual_review: non-retryable 4xx
  conflict --> resolved: keep mine / use server
  manual_review --> pending: edited and re-queued
  manual_review --> resolved: discarded by user
  synced --> [*]
  resolved --> [*]
```

Notes on the transitions:

- `retrying → syncing` is automatic after backoff. Transport failures loop here without consuming budget.
- `conflict → resolved` is the only exit from conflict, and it requires a user decision (see 3.6).
- *Keep mine* re-enqueues the write against the **current** server version, so it goes back through `pending`. *Use server* discards the local change and restores the server snapshot.
- `manual_review → pending` happens when the user corrects the data and re-submits.

### 3.6 Sync Center UX

The Sync Center is a single screen that answers one question: *"Is everything I did saved on the server, and if not, what needs me?"*

**What the user sees**

- A **summary header**: online or offline, and counts of items by state.
- A **list of queued items**, newest first, each with a plain-language title (for example "Order, table 4"), the time it was made and a status chip:
  - **Pending** (waiting for a connection),
  - **Retrying** (the server or network failed; next attempt shown),
  - **Conflict** (someone else changed this; needs a decision),
  - **Needs review** (the server refused it, or retries were exhausted).
- A **blocking banner** if the queue cannot be read (missing key) or is full.
- A **quarantine section** for rows that were set aside as unreadable.

**What the user can do**

| Situation | Actions offered |
|---|---|
| Pending | None needed; optional "Sync now" when online. |
| Retrying | "Retry now". |
| Conflict | A side-by-side view of *your version* and *the server's version* with two choices: **Keep mine** (re-submit my change on top of the current server version) or **Use server** (discard my change and restore the server snapshot). |
| Needs review | See the reason in plain language; edit and re-submit, or discard. |
| Unreadable row | Read-only notice and a way to report it. |

**Design choices in the UX**

- Conflicts are **never auto-resolved**. Staff are shown both versions because they know which one is correct.
- Both choices are **reversible in effect**: *Use server* restores the snapshot, and *Keep mine* is a normal write that the server still validates.
- The screen is **bilingual and right-to-left aware**, and uses plain wording, not technical terms.
- A status indicator elsewhere in the app links to the Sync Center, so users find it without searching.

## 4. Outcome

What this design delivers, stated as properties rather than metrics:

- **Work continues offline.** Orders, tab changes and other writes are accepted with no connection, including cash orders priced against a server-issued lock.
- **No silent loss.** Writes are stored durably before any network attempt. A full queue refuses new writes explicitly instead of evicting; unreadable rows are quarantined, not deleted; a missing key blocks visibly.
- **No double application.** Idempotency keys make replay safe even when a response is lost.
- **No silent overwrite.** Version checks turn concurrent edits into explicit conflicts that a person resolves.
- **Honest failure handling.** The engine distinguishes "could not reach the server" from "the server said no", so outages do not generate false alarms and real rejections are not retried forever.
- **Server authority over money.** Offline prices are backed by a server-issued lock that is revalidated on replay.

No customer, usage or performance numbers are published in this repository.

## 5. Trade-offs and known limits

- **Complexity.** A queue, an idempotency store, version tracking and a conflict UI are more machinery than an online-only app. The cost is justified only because the environment makes the simpler design fail.
- **Locks expire.** Price locks are time-limited, so a device offline long enough cannot price new cash orders until it reconnects.
- **Conflicts need a human.** Automatic merges were avoided on purpose for operational data. The cost is occasional manual decisions.
- **Bounded queue.** A very long outage on a busy device can fill the queue. The design chooses explicit refusal over silent loss.
- **Platform differences.** Secure storage guarantees differ between platforms. The design depends on a platform key facility but cannot make every platform equally strong.
- **Tombstone window.** Clients offline longer than the retention window must do a full resync.

## 6. Alternatives considered

| Alternative | Why it was not chosen |
|---|---|
| Online-only with retry on failure | Blocks service during outages; duplicates or drops writes on retry. |
| Last-write-wins | Simple, but silently discards one person's change. |
| Pessimistic locking | Not workable when a device may be offline for hours while holding a lock. |
| CRDT-style automatic merge | Strong for text and counters, but order, tab and payment semantics need explicit business decisions rather than structural merging. |
| Platform background-sync APIs only | Not available consistently across web, iOS and desktop from one codebase. |
| Client-computed prices trusted on replay | Allows stale or tampered prices into the system of record. |

## 7. Try it: the demo

[`demo/sync-center/`](../demo/sync-center/index.html) is a self-contained, interactive simulation of the queue, replay, a version conflict and the Sync Center. It uses mock data only and no production code. See [`demo/README.md`](../demo/README.md) for a step-by-step walkthrough.

## 8. Deliberately left out

This repository is an explainer, not a mirror of the product. It does not include:

- production source code from any Sync repository;
- API endpoints, request or response formats, or database schemas;
- the price-lock format, signing details, or any pricing and plan rules;
- payment, wallet or accounting internals;
- project identifiers, keys, tokens or deployment configuration;
- customer, restaurant or usage data;
- the findings of any security review.
