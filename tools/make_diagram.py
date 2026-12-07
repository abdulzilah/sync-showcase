#!/usr/bin/env python3
"""Generates docs/architecture.svg (original diagram source). PNG is exported with cairosvg."""
from xml.sax.saxutils import escape

W, H = 1790, 1290
out = []
add = out.append

FONT = "Inter, 'Segoe UI', Helvetica, Arial, sans-serif"

C = {
    "clients": ("#EEF4FF", "#3B6FD4"),
    "offline": ("#E8F8F5", "#14907A"),
    "backend": ("#F3EFFF", "#6B4FD0"),
    "firebase": ("#FFF6E5", "#D98A00"),
    "external": ("#F2F3F5", "#6B7280"),
}

def t(x, y, s, size=12, weight=400, fill="#1F2937", anchor="start", style=""):
    add(f'<text x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" font-weight="{weight}" '
        f'fill="{fill}" text-anchor="{anchor}" {style}>{escape(s)}</text>')

def zone(x, y, w, h, key, title, dash=False, sub=None):
    fill, stroke = C[key]
    d = ' stroke-dasharray="8 5"' if dash else ""
    add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="14" fill="{fill}" stroke="{stroke}" stroke-width="1.8"{d}/>')
    t(x + 16, y + 26, title, 13, 700, stroke)
    if sub:
        t(x + 16, y + 43, sub, 11, 400, "#4B5563")

def box(x, y, w, h, title, lines, key, dash=False):
    fill, stroke = C[key]
    add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="9" fill="#FFFFFF" stroke="{stroke}" stroke-width="1.5" filter="url(#sh)"/>')
    add(f'<rect x="{x}" y="{y}" width="6" height="{h}" rx="3" fill="{stroke}"/>')
    t(x + 18, y + 24, title, 13, 700, "#111827")
    for i, ln in enumerate(lines):
        t(x + 18, y + 43 + i * 16, ln, 11.5, 400, "#4B5563")

def arrow(pts, kind="https", label=None, lpos=None, both=False, lsize=11):
    style = {
        "https": ("#374151", 1.8, ""),
        "async": ("#B45309", 1.8, ' stroke-dasharray="7 5"'),
        "offline": ("#0F766E", 3.2, ""),
        "internal": ("#9CA3AF", 1.4, ""),
    }[kind]
    col, wd, dash = style
    mid = f"url(#a-{kind})"
    ms = f' marker-end="{mid}"' + (f' marker-start="url(#s-{kind})"' if both else "")
    d = "M " + " L ".join(f"{px} {py}" for px, py in pts)
    add(f'<path d="{d}" fill="none" stroke="{col}" stroke-width="{wd}"{dash}{ms} stroke-linejoin="round"/>')

def badge(x, y, n):
    add(f'<circle cx="{x}" cy="{y}" r="11" fill="#111827"/>')
    t(x, y + 4, str(n), 11.5, 700, "#FFFFFF", "middle")

def lab(x, y, s, anchor="middle", fill="#374151", size=11, weight=500):
    # halo (stroke-only copy) drawn first, then the fill copy: works without paint-order support
    base = f'x="{x}" y="{y}" font-family="{FONT}" font-size="{size}" font-weight="{weight}" text-anchor="{anchor}"'
    add(f'<text {base} fill="#FFFFFF" stroke="#FFFFFF" stroke-width="4" stroke-linejoin="round">{escape(s)}</text>')
    add(f'<text {base} fill="{fill}">{escape(s)}</text>')

add(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
add('<defs>')
add('<filter id="sh" x="-5%" y="-5%" width="110%" height="120%"><feDropShadow dx="0" dy="1.5" stdDeviation="2" flood-color="#000" flood-opacity="0.12"/></filter>')
for kind, col in (("https", "#374151"), ("async", "#B45309"), ("offline", "#0F766E"), ("internal", "#9CA3AF")):
    add(f'<marker id="a-{kind}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="{col}"/></marker>')
    add(f'<marker id="s-{kind}" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M10 0 L0 5 L10 10 z" fill="{col}"/></marker>')
add('</defs>')
add(f'<rect width="{W}" height="{H}" fill="#FFFFFF"/>')
t(30, 38, "Sync Partners: system design at a glance", 22, 800, "#111827")
t(30, 58, "Restaurant operations platform, offline-first. High-level components and data flows only; no endpoints, schemas or account details.", 12, 400, "#6B7280")

# ---------- zones ----------
zone(30, 100, 520, 900, "clients", "CLIENTS")
zone(770, 100, 520, 900, "backend", "BACKEND  (NestJS / Node.js)")
zone(1390, 100, 360, 400, "firebase", "FIREBASE")
zone(1390, 640, 360, 160, "external", "EXTERNAL SERVICE")

# manager app container
add('<rect x="50" y="140" width="480" height="520" rx="11" fill="#FFFFFF" stroke="#3B6FD4" stroke-width="1.5"/>')
t(66, 165, "Manager app (Flutter, one codebase)", 14, 700, "#1E3A8A")
t(66, 183, "Web PWA · Android · iOS · Windows · macOS · Linux", 11.5, 400, "#4B5563")
box(65, 205, 450, 60, "Feature modules", ["Orders · menu · tabs · tables · kitchen · delivery · reports"], "clients")
zone(65, 280, 450, 365, "offline", "OFFLINE LAYER", dash=True)
box(80, 315, 190, 75, "Encrypted write queue", ["AES-256-GCM rows,", "bounded, ordered"], "offline")
box(310, 315, 190, 75, "Sync engine", ["backoff · idempotent replay", "delta pull"], "offline")
box(80, 420, 190, 75, "Secure key storage", ["queue key held in the", "platform keystore"], "offline")
box(310, 420, 190, 75, "Local cache", ["versioned snapshots,", "sync cursors"], "offline")
box(80, 525, 420, 100, "Sync Center", ["Review UI: pending · retrying · conflict · manual review", "Resolve with  Keep mine  /  Use server"], "offline")
# internal arrows in offline layer
arrow([(270, 352), (310, 352)], "internal")
arrow([(175, 420), (175, 390)], "internal")
arrow([(405, 390), (405, 420)], "internal", both=True)
arrow([(405, 495), (405, 525)], "internal")
arrow([(290, 265), (290, 315)], "offline")
lab(300, 297, "queued while offline", "start", "#0F766E", 10.5, 600)

# customer/other clients
box(50, 690, 480, 90, "Customer app (PWA)", ["Public menu, ordering and order tracking via QR / link", "Installable web app"], "clients")
box(50, 800, 480, 80, "Telegram bot", ["Ordering channel inside the Telegram chat app"], "clients")
box(50, 900, 480, 80, "Superadmin portal", ["Platform operator console (restaurants, plans, verification)"], "clients")

# ---------- backend ----------
add('<rect x="790" y="140" width="90" height="840" rx="9" fill="#FFFFFF" stroke="#6B4FD0" stroke-width="1.5" filter="url(#sh)"/>')
add('<rect x="790" y="140" width="6" height="840" rx="3" fill="#6B4FD0"/>')
add(f'<g transform="translate(842 560) rotate(-90)">'
    f'<text x="0" y="0" font-family="{FONT}" font-size="14" font-weight="700" fill="#111827" text-anchor="middle">API layer</text>'
    f'<text x="0" y="18" font-family="{FONT}" font-size="11.5" fill="#4B5563" text-anchor="middle">authentication · role checks · restaurant (tenant) scoping</text></g>')

services = [
    (140, 130, "Sync service", ["Idempotency store · version checks", "Delta feed with cursors and tombstones"]),
    (300, 90, "Price-lock service", ["Issues short-lived locks for offline", "cash orders; revalidates on replay"]),
    (420, 110, "Domain modules", ["Orders · menu · inventory · reservations", "Customers · reports · staff roles"]),
    (560, 90, "Notification service", ["Builds and dispatches push messages", "and order-status notifications"]),
    (680, 90, "Gemini service", ["Backend-only AI service. Not exposed", "as a feature in the client apps."]),
    (800, 180, "Database", ["System of record for restaurants,", "menus, orders and sync state"]),
]
for y, h, ti, ls in services:
    box(920, y, 350, h, ti, ls, "backend")
    arrow([(880, y + 40), (920, y + 40)], "internal")
arrow([(1095, 270), (1095, 300)], "internal")
lab(1105, 290, "8  revalidate on replay", "start", "#4B5563", 10, 600)

# ---------- firebase ----------
box(1410, 150, 320, 140, "Hosting", ["Serves the web builds:", "manager PWA and customer PWA", "(static assets over HTTPS)"], "firebase")
box(1410, 320, 320, 140, "Cloud Messaging (FCM)", ["Push delivery to web, Android", "and iOS clients", "(order alerts, sync prompts)"], "firebase")
# external
box(1410, 680, 320, 90, "Gemini API (Google)", ["Hosted model API called by", "the backend Gemini service"], "external")

# ---------- flows ----------
# clients -> API bar
arrow([(530, 190), (790, 190)], "https", both=True)
badge(560, 190, 3); lab(675, 183, "online API calls (HTTPS)")
arrow([(530, 340), (790, 340)], "offline")
badge(560, 340, 1); lab(675, 332, "replay queued writes"); lab(675, 356, "idempotency key + base version", fill="#0F766E", size=10.5)
arrow([(790, 400), (530, 400)], "https")
badge(760, 400, 2); lab(655, 393, "delta pull"); lab(655, 417, "cursor + tombstones", fill="#374151", size=10.5)
arrow([(530, 470), (790, 470)], "https", both=True)
badge(560, 470, 4); lab(675, 463, "price-lock request"); lab(675, 487, "(online, before going offline)", size=10.5)
arrow([(530, 735), (790, 735)], "https", both=True)
badge(560, 735, 5); lab(675, 728, "orders · menu · tracking")
arrow([(530, 840), (790, 840)], "https")
badge(560, 840, 6); lab(675, 833, "bot to API (HTTPS)")
arrow([(530, 940), (790, 940)], "https", both=True)
badge(560, 940, 7); lab(675, 933, "admin API calls")

# gemini external
arrow([(1270, 725), (1410, 725)], "https", both=True)
badge(1300, 725, 9); lab(1340, 745, "model calls", size=10.5)

# notification -> FCM
arrow([(1270, 605), (1350, 605), (1350, 390), (1410, 390)], "async")
badge(1350, 520, 10); lab(1372, 560, "push", "start")

# hosting -> clients (over the top)
arrow([(1570, 150), (1570, 82), (290, 82), (290, 100)], "async")
badge(930, 82, 11); lab(1100, 77, "serves web builds (PWA)")

# FCM -> clients (around the bottom)
arrow([(1730, 390), (1768, 390), (1768, 1040), (290, 1040), (290, 1000)], "async")
badge(1000, 1040, 12); lab(1140, 1034, "push delivered to devices", "start")

# ---------- legend ----------
ly = 1075
add(f'<rect x="30" y="{ly}" width="1720" height="195" rx="12" fill="#F9FAFB" stroke="#D1D5DB" stroke-width="1.2"/>')
t(48, ly + 28, "LEGEND", 12, 800, "#374151")
# zones
lx = 48
for i, (key, name, dash) in enumerate([("clients", "Client apps", False), ("offline", "Offline layer (inside the manager app)", True), ("backend", "Backend services", False), ("firebase", "Firebase", False), ("external", "External service", False)]):
    fill, stroke = C[key]
    yy = ly + 50 + i * 24
    d = ' stroke-dasharray="5 3"' if dash else ""
    add(f'<rect x="{lx}" y="{yy-11}" width="30" height="16" rx="4" fill="{fill}" stroke="{stroke}" stroke-width="1.5"{d}/>')
    t(lx + 42, yy + 2, name, 11.5, 400, "#374151")
# lines
lx2 = 400
for i, (kind, name) in enumerate([("https", "Request / response over HTTPS"), ("offline", "Offline-queued write replay"), ("async", "Asynchronous, push or static delivery"), ("internal", "Internal wiring inside a zone")]):
    yy = ly + 50 + i * 24
    arrow([(lx2, yy - 3), (lx2 + 52, yy - 3)], kind)
    t(lx2 + 66, yy + 1, name, 11.5, 400, "#374151")
# badges key
keys = [
    "Replay queued writes (idempotency key, base version)",
    "Delta pull (cursor, tombstones)",
    "Online API calls from the manager app",
    "Price-lock request while online",
    "Customer PWA: orders, menu, tracking",
    "Telegram bot to API",
    "Superadmin portal to API",
    "Lock revalidated when the order replays",
    "Gemini service calls the hosted model API",
    "Notification service to Cloud Messaging",
    "Hosting serves the web builds",
    "Push delivered to devices",
]
kx0, ky0 = 760, ly + 28
for i, s in enumerate(keys):
    col, row = divmod(i, 6)
    x = kx0 + col * 490
    y = ky0 + 8 + row * 25
    badge(x + 11, y + 6, i + 1)
    t(x + 30, y + 10, s, 11.5, 400, "#374151")
t(48, ly + 182, "Zones are logical groupings, not deployment boundaries. The Gemini service is an internal backend component only.", 10.5, 400, "#6B7280")
add('</svg>')
open("docs/architecture.svg", "w").write("\n".join(out))
print("ok")
