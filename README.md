# Sync Partners: a restaurant operations platform for unreliable networks

Sync Partners (Sync) is a bilingual (English and Arabic, right-to-left aware) restaurant operations and direct-ordering platform for the Syrian and Lebanese market. This repository explains how it is designed. It contains documentation, diagrams and a small interactive demo. The product's source code is private.

> **Live demo: [Sync Center, offline queue and conflict resolution](https://abdulzilah.github.io/sync-showcase/demo/sync-center/)** (runs in the browser, no install)

| | |
|---|---|
| **Product** | Restaurant operations: orders, menus, tabs, tables, kitchen, delivery, reports, direct customer ordering |
| **Clients** | Manager app (Flutter: web PWA, Android, iOS, Windows, macOS, Linux), customer PWA, Telegram ordering bot, superadmin portal |
| **Backend** | NestJS / Node.js, with Firebase Hosting and Cloud Messaging |
| **Core design idea** | The app keeps working without a network, and reconciles with the server safely when the network returns |

**Contents:** [1. The problem](#1-the-problem-it-solves) · [2. Architecture](#2-architecture) · [3. Offline-first case study](#3-offline-first-design-a-case-study) · [4. Monetization model](#4-monetization-model) · [5. Conflict-resolution demo](#5-the-conflict-resolution-demo) · [6. What makes it interesting](#6-what-makes-the-design-interesting) · [Repository contents](#repository-contents) · [Links](#links)

---

## 1. The problem it solves

Restaurants in this market run their service under two constraints that most restaurant software assumes away.

**Unreliable connectivity.** Internet links drop for minutes or hours, and power cuts take routers down. A point-of-sale that needs the network for every action stops the restaurant at exactly the moment it is busiest. An orders screen that spins, or that quietly loses an order it could not send, is worse than no software.

**No card payments.** Card rails are largely unavailable, so cash dominates at the table and on delivery, and subscription payments for software cannot assume a card on file either. That affects both the order flow (an offline cash order still needs a trustworthy price) and how the product itself is paid for (see [section 4](#4-monetization-model)).

Taken together, the requirements are:

1. Staff can keep taking and editing orders with no connection.
2. No accepted write is silently lost, and none is applied twice.
3. Concurrent edits from several devices are detected, not overwritten.
4. Money-related values stay under server authority even when the device is offline.
5. Anything that needs a human decision is shown in plain language, in Arabic or English.

## 2. Architecture

![System design at a glance](docs/architecture.png)

*Vector version: [`docs/architecture.svg`](docs/architecture.svg). A Mermaid version and a longer component description are in [`docs/architecture.md`](docs/architecture.md).*

### Component walkthrough

**Clients**

- **Manager app.** One Flutter codebase for the restaurant's back office and front of house, shipped as a web PWA, Android, iOS and desktop. It holds the offline layer described below.
- **Customer app.** A PWA opened from a QR code or link: view a menu, order, follow order status. No install needed.
- **Telegram bot.** A second ordering channel inside a chat app many customers already use. It talks to the same backend.
- **Superadmin portal.** The operator's console for platform-level administration.

**Offline layer (inside the manager app)**

- **Encrypted write queue.** An ordered, bounded list of pending writes, each encrypted at rest with AES-256-GCM.
- **Secure key storage.** The queue's key is kept in the platform keystore, separate from the data.
- **Sync engine.** Replays writes with backoff and idempotency keys, then pulls changes with a cursor.
- **Local cache.** Versioned snapshots of server records and the last sync cursor.
- **Sync Center.** The screen where pending, retrying, conflicting and refused writes are visible and resolvable.

**Backend (NestJS / Node.js)**

- **API layer.** Authentication, role checks and restaurant (tenant) scoping for every request from every client.
- **Sync service.** Idempotency store, version checks and the delta feed (including tombstones for deletions).
- **Price-lock service.** Issues short-lived price locks for offline cash orders and revalidates them on replay.
- **Domain modules.** Orders, menu, inventory, reservations, customers, reports, staff roles.
- **Notification service.** Builds push and order-status messages.
- **Gemini service.** A backend-only service that calls a hosted Gemini model API. It is an internal component; the client apps do not expose AI features.
- **Database.** System of record, including per-record versions and sync state.

**Firebase**

- **Hosting** serves the web builds. **Cloud Messaging** delivers push notifications to web, Android and iOS clients.

## 3. Offline-first design: a case study

The full write-up is in **[`docs/offline-sync-design.md`](docs/offline-sync-design.md)**. In summary:

**Problem.** The app must accept work without a connection, never lose or duplicate an accepted write, and surface decisions that need a person.

**Constraints.** Intermittent links lasting seconds to hours; shared, low-cost devices that can be lost; cash as the dominant payment method; several editors per restaurant; one codebase for web, mobile and desktop; non-technical users; a server that stays the source of truth.

**Approach.**

- *Write locally first,* into an ordered queue, always.
- *Encrypt the queue* with AES-256-GCM. Keep the key in platform secure storage. Quarantine corrupt rows without blocking the rest. If the key is missing, fail visibly instead of silently.
- *Retry safely.* Exponential backoff with jitter, a bounded queue, and a manual-review threshold. Idempotency keys make replay safe when a response is lost. Transport failures do not consume the retry budget. A 4xx response is never treated as success.
- *Lock prices on the server.* Offline cash orders carry a server-issued, time-limited price lock that is revalidated on replay. The client's own number is never trusted.
- *Detect conflicts by version* and sync deltas with cursors and tombstones.
- *Resolve in a Sync Center* where the user chooses **Keep mine** or **Use server**.

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> syncing
  syncing --> synced
  syncing --> retrying: transport failure or 5xx
  retrying --> syncing: backoff elapsed
  retrying --> manual_review: budget exhausted
  syncing --> conflict: version mismatch
  syncing --> manual_review: non-retryable 4xx
  conflict --> resolved: keep mine / use server
  manual_review --> pending: edited and re-queued
  synced --> [*]
  resolved --> [*]
```

**Outcome.** The design provides these properties: work continues offline; accepted writes are not silently lost; replays are not applied twice; concurrent edits become explicit conflicts; failures are classified honestly; money stays under server authority. The design document also lists its costs (more machinery, expiring locks, manual conflict decisions, a bounded queue) and the alternatives that were rejected. No performance or usage figures are published here.

## 4. Monetization model

At a high level, and without prices or payment internals:

- **Tiers.** Sync is offered as **Free, Lite and Pro** plans. Plans are differentiated by feature set and by **order caps**: the number of orders a restaurant can process in a period.
- **Trial.** A restaurant can try **Pro for 14 days** before choosing a plan.
- **Payment.** Because card payments are not generally available, plans are paid from a **local mobile wallet**. A payment is **verified manually** by the platform operator before a plan is activated or renewed.

The reasoning: a free tier lowers the barrier to starting, order caps tie cost to the value a restaurant actually gets from the product, and a manual verification step replaces the card network's automatic confirmation while the market lacks one. Prices, wallet details and verification mechanics are not part of this repository.

## 5. The conflict-resolution demo

**Live demo: [https://abdulzilah.github.io/sync-showcase/demo/sync-center/](https://abdulzilah.github.io/sync-showcase/demo/sync-center/)**

The demo ([`demo/sync-center/index.html`](demo/sync-center/index.html)) is a self-contained, interactive simulation. It also runs by opening the file locally in a browser: there is no build step and no network access. It runs a client, an encrypted queue and a fake server entirely in the page, with mock data only.

![Sync Center demo showing a conflict](docs/sync-center-demo.png)

**Walkthrough** (also shown as a checklist inside the page, and in [`demo/README.md`](demo/README.md)):

1. Switch the connectivity toggle to **offline**.
2. Place a new order and change the note on order **#1001**. Both appear as *Pending* in the Sync Center, encrypted.
3. Click **Colleague edits #1001** to simulate another device changing the same record on the server.
4. Switch back **online**. The new order syncs; the edit to #1001 comes back as a **Conflict**, because its base version is out of date.
5. Compare *your version* and *the server's version*, then choose **Keep mine** or **Use server**.

Optional experiments: lose a response to see an idempotent replay, force a 503 to see backoff, reject a write with 422 to see manual review, corrupt a queued row to see quarantine, or remove the key to see the queue lock.

## 6. What makes the design interesting

- **It treats failure as the normal case.** The distinction between "could not reach the server" and "the server said no" drives most of the retry logic.
- **Safety properties come from small, boring mechanisms:** idempotency keys, version numbers, authenticated encryption, a bounded queue. None is novel; the value is in how they fit together.
- **Conflicts are surfaced, not hidden.** For operational data such as orders, a human decision is cheaper than a wrong automatic merge.
- **Server authority is kept where money is involved,** even though the client is offline.
- **The failure paths are visible to users,** including the quiet ones (a missing key, an unreadable row, a full queue).

---

## Repository contents

```
.
├── README.md                       This page
├── LICENSE                         MIT (applies to the demo code)
├── docs/
│   ├── architecture.svg            Architecture diagram (vector)
│   ├── architecture.png            Architecture diagram (raster export)
│   ├── architecture.md             Component descriptions, data flows, Mermaid version
│   ├── offline-sync-design.md      Offline-first case study (full design)
│   └── sync-center-demo.png        Screenshot of the demo
├── demo/
│   ├── README.md                   How to open and use the demo
│   └── sync-center/
│       ├── index.html              Demo page
│       ├── app.js                  UI layer
│       └── sync-center.js          Simulated client, queue, engine and server
└── tools/
    └── make_diagram.py             Generates architecture.svg
```

### Scope

This repository is an explainer. The Sync apps and backend are closed source and are not included. It does not contain production code, endpoints, schemas, price-lock formats, plan prices, wallet internals, credentials, or customer data. The demo is original code written for this repository.

## Links

- Product: https://syncpartners.online
- Product demo: https://partners.syncpartners.online/demo
- Case studies: https://syncpartners.online/case-study · https://syncpartners.online/case-study-verification · https://syncpartners.online/case-study-continuity
- LinkedIn: [linkedin.com/in/abdulelah-alsbiei](https://www.linkedin.com/in/abdulelah-alsbiei)

---

*Written and maintained by Abdulelah Alsbiei, founder of Sync Partners.*
