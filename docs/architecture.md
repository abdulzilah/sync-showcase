# System design at a glance

This page describes the Sync Partners platform at component level. It is an original description written for this repository. It deliberately omits endpoints, data schemas, project identifiers and vendor account details.

![Sync Partners architecture](architecture.png)

Source files: [`architecture.svg`](architecture.svg) (vector) · [`architecture.png`](architecture.png) (raster export) · the diagram generator lives in [`../tools/make_diagram.py`](../tools/make_diagram.py).

## Component walkthrough

### Clients

| Component | What it is | Notes |
|---|---|---|
| **Manager app** | The restaurant back office and front-of-house tool. One Flutter codebase shipped as a web PWA, Android, iOS, Windows, macOS and Linux. | Covers orders, menus, tabs, tables, kitchen display, delivery and reports. Contains the offline layer. |
| **Customer app** | A PWA that customers open from a QR code or link to browse a menu, place an order and follow its status. | No install required; can be added to the home screen. |
| **Telegram bot** | An alternative ordering channel inside the Telegram chat app. | Talks to the same backend as the customer PWA. |
| **Superadmin portal** | The platform operator's console. | Used for platform-level administration: restaurants, plans and payment review. |

### Offline layer (inside the manager app)

| Component | Responsibility |
|---|---|
| **Encrypted write queue** | Durable, ordered, bounded list of writes the user made while the network was unavailable. Rows are encrypted at rest with AES-256-GCM. |
| **Secure key storage** | Holds the queue's encryption key in the platform keystore, never alongside the data it protects. |
| **Sync engine** | Replays queued writes with backoff and idempotency keys, then pulls changes from the server using a cursor. |
| **Local cache** | Versioned snapshots of server records plus the last sync cursor. Provides the "server version" that conflicts are measured against. |
| **Sync Center** | The screen where the user sees what is pending, retrying, in conflict or waiting for manual review, and resolves conflicts. |

### Backend (NestJS / Node.js)

| Component | Responsibility |
|---|---|
| **API layer** | Authentication, role checks and restaurant (tenant) scoping. Every request from every client passes through it. |
| **Sync service** | Idempotency store, version checks on writes, and the delta feed (changes since a cursor, including deletions as tombstones). |
| **Price-lock service** | Issues short-lived, server-signed price locks for offline cash orders and revalidates them when the order replays. Concept-level only in this repo. |
| **Domain modules** | Orders, menu, inventory, reservations, customers, reports and staff roles. |
| **Notification service** | Builds push messages and order-status notifications and hands them to Firebase Cloud Messaging. |
| **Gemini service** | A backend-only service that calls a hosted Gemini model API. It is an internal component; the client apps do not expose AI features. |
| **Database** | System of record, including per-record versions and sync state. |

### Firebase

| Component | Responsibility |
|---|---|
| **Hosting** | Serves the web builds (manager PWA, customer PWA) as static assets. |
| **Cloud Messaging (FCM)** | Delivers push notifications to web, Android and iOS clients. |

## Data flows

1. **Replay queued writes.** The sync engine sends each queued write with an idempotency key and the base version the user edited.
2. **Delta pull.** The client asks for changes since its cursor and applies updates and tombstones to the local cache.
3. **Online API calls.** Regular requests while connected.
4. **Price-lock request.** While online, the app can obtain a price lock that later backs an offline cash order.
5. **Customer PWA requests** for menus, ordering and tracking.
6. **Telegram bot requests** to the same API.
7. **Superadmin portal requests** for platform administration.
8. **Lock revalidation.** On replay, the sync service asks the price-lock service whether the lock is still valid.
9. **Model calls.** The Gemini service calls the hosted model API.
10. **Push dispatch.** The notification service hands messages to Cloud Messaging.
11. **Web delivery.** Hosting serves the web builds.
12. **Push delivery** to devices.

## Mermaid version

The same structure as a Mermaid diagram, which GitHub renders inline.

```mermaid
flowchart LR
  subgraph CLIENTS["Clients"]
    direction TB
    subgraph MGR["Manager app (Flutter: web PWA, Android, iOS, desktop)"]
      direction TB
      FEAT["Feature modules"]
      subgraph OFF["Offline layer"]
        direction TB
        Q["Encrypted write queue<br/>(AES-256-GCM)"]
        KEY["Secure key storage"]
        ENG["Sync engine<br/>(backoff, idempotent replay)"]
        CACHE["Local cache<br/>(versions, cursors)"]
        SC["Sync Center<br/>(keep mine / use server)"]
      end
    end
    CUST["Customer app (PWA)"]
    TG["Telegram bot"]
    SA["Superadmin portal"]
  end

  subgraph BACKEND["Backend (NestJS / Node.js)"]
    direction TB
    API["API layer<br/>auth, roles, tenant scoping"]
    SYNC["Sync service<br/>idempotency, versions, delta feed"]
    LOCK["Price-lock service"]
    DOM["Domain modules"]
    NOTIF["Notification service"]
    GEM["Gemini service<br/>(backend only)"]
    DB[("Database")]
  end

  subgraph FIREBASE["Firebase"]
    HOST["Hosting"]
    FCM["Cloud Messaging"]
  end

  GAPI["Gemini API (Google)"]

  FEAT -- "3 online calls" --> API
  FEAT -- "queued while offline" --> Q
  KEY -. "key" .-> Q
  Q --> ENG
  ENG <--> CACHE
  CACHE --> SC
  ENG == "1 replay writes" ==> API
  API -- "2 delta pull" --> ENG
  FEAT -- "4 price lock (online)" --> API
  CUST -- "5" --> API
  TG -- "6" --> API
  SA -- "7" --> API
  API --> SYNC
  API --> LOCK
  API --> DOM
  API --> NOTIF
  API --> GEM
  SYNC -- "8 revalidate" --> LOCK
  SYNC --> DB
  DOM --> DB
  GEM -- "9" --> GAPI
  NOTIF -. "10" .-> FCM
  HOST -. "11 web builds" .-> CLIENTS
  FCM -. "12 push" .-> CLIENTS
```
