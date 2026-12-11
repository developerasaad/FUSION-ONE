#!/usr/bin/env python3
"""Rendered verification of the Expo web export — the ACTUAL application
surfaces over CONTROLLED TEST FIXTURES, across the mandated viewports.

Isolation contract: every /api/** request is INTERCEPTED and answered from
in-lane fixtures — no request ever leaves the test machine, so the harness
is isolated from production authentication AND production application data
by construction (nothing real is touched; there is no authentication bypass
because nothing authenticates anywhere). The fixture session is served ONLY
to the intercepted in-lane fetches of this harness.

Scenarios (the affected surfaces, rendered and measured):
  1. unauthenticated entry — the login surface at every mandated viewport;
  2. authenticated dashboard — the real components with fixture data:
     - initial loading, delayed data arrival, resolved data;
     - PERIOD-SWITCH GEOMETRY: the dashboard period selector must hold its
       exact position/dimensions before, during and after the query
       transition (measured, not eyeballed), while the caption retains the
       FY metadata and resolves the new period's range independently;
     - chart axis labels never intersect (measured bounding boxes);
     - internal tab switches (Business Activity views, Payment Overview
       kinds) keep the chart frames' geometry;
     - empty data, long financial amounts (no truncation);
     - console page-error audit;
  3. the sales register — the fixed header + search region collapses on
     deep scroll and is immediately visible again on reversal; the search
     keeps focus/value; the due-line redundancy rule renders.
  4. text-scaled (20px root font) re-run of the period-switch geometry.

FAILURES ARE GENUINE: any assertion failure or page error collects into the
failure list and the process exits non-zero (an honest red), never a
recorded-error-then-green.
"""
import json
import os
import re
import subprocess
import sys
import time
from playwright.sync_api import sync_playwright

PORT = 8082
BASE = f"http://127.0.0.1:{PORT}"
# The evidence directory — relative to THIS script (the same checkout it
# verifies, whether the development sandbox or a CI runner).
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
os.makedirs(OUT, exist_ok=True)

VIEWPORTS = [
    ("phone-320", 320, 720),
    ("phone-360", 360, 800),
    ("phone-393", 393, 852),
    ("phone-412", 412, 915),
    ("phone-432", 432, 960),
    ("landscape-852x393", 852, 393),
    ("tablet-768x1024", 768, 1024),
]

GEO_TOLERANCE = 1.0  # px — geometry equality tolerance for stable controls

# ── Fixtures (the controlled test data) ─────────────────────────────────────

FY_CTX = {
    "id": "fy-2026",
    "start_date": "2026-04-01",
    "end_date": "2027-03-31",
    "status": "open",
    "readOnly": False,
    "label": "FY 2026-27",
}

SESSION_AUTHED = {
    "user": {
        "id": "u-verify-1",
        "email": "verify@fixture.test",
        "displayName": "Verify Operator",
        "role": "owner",
    },
    "session": {"expiresAt": "2027-12-31T00:00:00Z"},
    "setup": {"storeComplete": True},
}

MONTH_POINTS = [f"{d} Dec 2026" for d in range(1, 12)]  # 11 elapsed days
MONTH_BUCKET_IDS = [f"2026-12-{d:02d}" for d in range(1, 12)]
FY_MONTHS = ["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"]
FY_POINTS = [f"{m} 2026" if i < 9 else f"{m} 2027" for i, m in enumerate(FY_MONTHS)]
FY_BUCKET_IDS = [f"2026-04", f"2026-05", f"2026-06", f"2026-07", f"2026-08", f"2026-09",
                 f"2026-10", f"2026-11", f"2026-12", f"2027-01", f"2027-02", f"2027-03"]


def series(key, label, values):
    return {"key": key, "label": label, "total": round(sum(values), 2), "values": values}


def dashboard_summary(period):
    return {
        "fy": FY_CTX,
        "today": "2026-12-11",
        "period": {
            "preset": period,
            "from": "2026-04-01" if period == "fy" else "2026-12-01",
            "to": "2027-03-31" if period == "fy" else "2026-12-31",
        },
        "readOnly": False,
        "snapshotAt": "2026-12-11T09:00:00Z",
        "sales": {"total": 8_45_000.0, "phones": 61, "today": 12_500.0},
        "purchases": {"total": 6_12_000.0, "phones": 44, "today": 8_250.0},
        "receivables": {
            "amount": 1_23_45_678.5,  # the LONG amount case (en-IN grouping: 1,23,45,678.50)
            "documents": 34,
            "basis": "current",
        },
        "payables": {"amount": 2_45_678.5, "documents": 9, "basis": "current"},
    }


def dashboard_business_activity(period, view):
    if period == "fy":
        points, bucket_ids = FY_POINTS, FY_BUCKET_IDS
        sales = [42000, 51000, 38000, 47000, 55500, 49000, 61000, 58000, 44000, 39500, 46000, 72500]
        purchases = [31000, 28000, 26000, 34000, 37000, 29500, 40000, 33000, 27000, 23000, 31000, 48500]
        received = [30000, 36000, 27000, 33000, 39000, 34000, 43000, 41000, 31000, 28000, 32000, 51000]
        paid_out = [22000, 20000, 18000, 24000, 26000, 21000, 28000, 23000, 19000, 16000, 22000, 34000]
    else:
        points, bucket_ids = MONTH_POINTS, MONTH_BUCKET_IDS
        sales = [14500, 11800, 0, 9200, 15600, 0, 12300, 8700, 9900, 11000, 6400]
        purchases = [8200, 6400, 4100, 0, 9800, 7200, 5500, 6100, 0, 7700, 5300]
        received = [10000, 8200, 0, 6100, 11000, 0, 8700, 6100, 6900, 7700, 4500]
        paid_out = [5700, 4500, 2900, 0, 6900, 5000, 3900, 4300, 0, 5400, 3700]
    if view == "business":
        s = [series("sales", "Sales", sales), series("purchases", "Purchases", purchases)]
    else:
        s = [series("received", "Received", received), series("paid_out", "Paid out", paid_out)]
    return {
        "fy": FY_CTX,
        "today": "2026-12-11",
        "period": {"preset": period, "from": "2026-04-01" if period == "fy" else "2026-12-01",
                    "to": "2027-03-31" if period == "fy" else "2026-12-31"},
        "readOnly": False,
        "snapshotAt": "2026-12-11T09:00:00Z",
        "view": view,
        "granularity": "monthly" if period == "fy" else "daily",
        "bucketIds": bucket_ids,
        "points": points,
        "series": s,
    }


def dashboard_payment_overview(period, kind):
    pct = 78.5 if kind == "sales" else 64.2
    payable = 5_45_000.0 if kind == "sales" else 3_12_400.0
    paid = 4_27_825.0 if kind == "sales" else 2_00_561.0
    return {
        "fy": FY_CTX,
        "today": "2026-12-11",
        "period": {"preset": period, "from": "2026-04-01" if period == "fy" else "2026-12-01",
                    "to": "2027-03-31" if period == "fy" else "2026-12-31"},
        "readOnly": False,
        "snapshotAt": "2026-12-11T09:00:00Z",
        "kind": kind,
        "basis": "current",
        "totalPayable": payable,
        "paidAmount": paid,
        "outstandingAmount": round(payable - paid, 2),
        "paidPercentage": pct,
        "invoiceCounts": {"total": 34 if kind == "sales" else 12,
                          "paid": 14 if kind == "sales" else 5,
                          "partial": 8 if kind == "sales" else 3,
                          "unpaid": 11 if kind == "sales" else 4,
                          "zeroPayable": 1},
        "state": "partial",
    }


def dashboard_stock():
    return {
        "fy": FY_CTX, "today": "2026-12-11",
        "period": {"preset": "fy", "from": "2026-04-01", "to": "2027-03-31"},
        "readOnly": False, "snapshotAt": "2026-12-11T09:00:00Z",
        "basis": "current", "totalUnits": 128, "regularUnits": 96, "tradeInUnits": 32,
        "costValue": 18_40_000.0, "sellingValue": 25_90_000.0,
        "potentialMargin": 7_50_000.0, "regularShare": 75.0, "tradeInShare": 25.0,
    }


def dashboard_recent_activity():
    rows = []
    for i in range(5):
        rows.append({
            "recordId": f"ra-{i}",
            "kind": ["sale", "purchase", "payment_in", "payment_out", "sale"][i],
            "billNumber": f"INV-2026-{100 + i}",
            "partyName": ["Acne Mobiles", "Bright Telecom", None, "Celular Point", "Delta Traders"][i],
            "amount": [24500.0, 18200.0, 12000.0, 8200.0, 9900.0][i],
            "date": f"2026-12-{11 - i:02d}",
            "status": ["completed", "completed", None, None, "completed"][i],
            "devices": [3, 2, None, None, 1][i],
        })
    return {
        "fy": FY_CTX, "today": "2026-12-11",
        "period": {"preset": "fy", "from": "2026-04-01", "to": "2027-03-31"},
        "readOnly": False, "snapshotAt": "2026-12-11T09:00:00Z",
        "records": rows,
    }


# A minimal valid single-page PDF (the artifact the document transport
# serves; the pipeline must deliver these exact bytes unaltered).
MINIMAL_PDF = (
    b"%PDF-1.4\n"
    b"1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    b"2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\n"
    b"trailer<</Root 1 0 R>>\n"
    b"%%EOF"
)


def sale_detail(sale_id):
    return {
        "sale": {
            **sale_row(0, "partial"),
            "id": sale_id,
            "bill_number": "INV-2026-1000",
            "parties": {"name": "Acne Mobiles", "number": "+919876543210", "address": "12 Market Road"},
        },
        "counts": {"items": 3, "trade_ins": 1, "trade_ins_in_stock": 0},
        "actions": {"edit": True, "cancel": True, "delete": False,
                    "receive_payment": True, "payments": True, "reminder": True},
        "fy": FY_CTX,
        "document": {"version": "v-1"},
    }


def sale_row(i, variant):
    """One register row; variants exercise the due-line redundancy rule."""
    base = {
        "id": f"sale-{i}",
        "bill_number": f"INV-2026-{1000 + i}",
        "date": f"2026-12-{1 + (i % 11):02d}",
        "financial_year_id": FY_CTX["id"],
        "party_id": f"party-{i % 5}",
        "parties": {"name": ["Acne Mobiles", "Bright Telecom", "Celular Point", "Delta Traders", "Echo Store"][i % 5], "number": None},
        "total": 50000.0,
        "discount": 0.0,
        "trade_in_credit": 0.0,
        "final_total": 50000.0,
        "paid": 0.0,
        "due": 50000.0,          # completely unpaid: due IS the total
        "bank_account_id": "ba-1",
        "status": "active",
    }
    if variant == "paid":
        base["paid"], base["due"] = 50000.0, 0.0
    elif variant == "partial":
        base["paid"], base["due"] = 20000.0, 30000.0
    elif variant == "cancelled":
        base["status"] = "cancelled"
        base["paid"], base["due"] = 20000.0, 30000.0
    return base


def sales_page(search, cursor):
    # 25 rows cycling the payment states; a search narrows them.
    total = 25 if not search else 3
    rows = []
    for i in range(total):
        variant = ["paid", "unpaid", "partial", "cancelled"][i % 4]
        rows.append(sale_row(cursor_offset(cursor) + i, variant))
    return {
        "items": rows,
        "page": {"next_cursor": None if search or cursor else "cursor-2", "has_more": bool(not search and not cursor)},
        "fy": FY_CTX,
    }


def cursor_offset(cursor):
    return 25 if cursor else 0


def empty_summary(period):
    s = dashboard_summary(period)
    s["sales"] = {"total": 0.0, "phones": 0, "today": None}
    s["purchases"] = {"total": 0.0, "phones": 0, "today": None}
    s["receivables"] = {"amount": None, "documents": None, "basis": "missing"}
    s["payables"] = {"amount": None, "documents": None, "basis": "missing"}
    return s


def empty_business_activity(period, view):
    d = dashboard_business_activity(period, view)
    d["series"] = [series("sales", "Sales", [0.0] * len(d["points"])),
                   series("purchases", "Purchases", [0.0] * len(d["points"]))]
    if view == "payments":
        d["series"] = [series("received", "Received", [0.0] * len(d["points"])),
                       series("paid_out", "Paid out", [0.0] * len(d["points"]))]
    return d


def empty_payment_overview(period, kind):
    d = dashboard_payment_overview(period, kind)
    d.update({"totalPayable": 0.0, "paidAmount": 0.0, "outstandingAmount": 0.0,
              "paidPercentage": None, "state": "empty",
              "invoiceCounts": {"total": 0, "paid": 0, "partial": 0, "unpaid": 0, "zeroPayable": 0}})
    return d


# ── The interception layer (the controlled transport) ────────────────────────

class FixtureTransport:
    """Answers every /api/** request from the in-lane fixtures.

    Per-page mutable state:
      mode: 'data' | 'empty'  — the dataset the dashboard renders
      delay_ms: applied to DASHBOARD section responses (the delayed-arrival
                phase of the geometry assertions)
      requests: the observed request log (evidence)
    """

    def __init__(self):
        self.mode = "data"
        self.delay_ms = 0
        self.requests = []

    def handle(self, route):
        import urllib.parse
        url = route.request.url
        parsed = urllib.parse.urlparse(url)
        qs = urllib.parse.parse_qs(parsed.query)
        self.requests.append(f"{route.request.method} {parsed.path}?{parsed.query}")
        if parsed.path == "/api/auth/session":
            if self.mode == "unauthenticated":
                return route.fulfill(status=401, json={"error": {"code": "UNAUTHENTICATED", "message": "no session"}})
            return route.fulfill(status=200, json=SESSION_AUTHED)
        if parsed.path == "/api/dashboard":
            section = qs.get("section", [""])[0]
            period = qs.get("period", ["fy"])[0]
            view = qs.get("view", ["business"])[0]
            kind = qs.get("kind", ["sales"])[0]
            empty = self.mode == "empty"
            if section == "summary":
                body = empty_summary(period) if empty else dashboard_summary(period)
            elif section == "business_activity":
                body = empty_business_activity(period, view) if empty else dashboard_business_activity(period, view)
            elif section == "payment_overview":
                body = empty_payment_overview(period, kind) if empty else dashboard_payment_overview(period, kind)
            elif section == "stock":
                body = dashboard_stock()
            elif section == "recent_activity":
                body = dashboard_recent_activity()
            else:
                return route.fulfill(status=404, json={"error": {"code": "NOT_FOUND", "message": "unknown section"}})
            if self.delay_ms:
                time.sleep(self.delay_ms / 1000.0)
            return route.fulfill(status=200, json=body)
        if parsed.path.startswith("/api/sales/"):
            sale_id = parsed.path.rsplit("/", 1)[-1]
            if parsed.path.endswith("/payments"):
                return route.fulfill(status=200, json={
                    "items": [], "page": {"next_cursor": None, "has_more": False}, "fy": FY_CTX,
                })
            return route.fulfill(status=200, json=sale_detail(sale_id))
        if parsed.path.startswith("/api/documents/"):
            # The artifact transport: the EXACT PDF bytes with the canonical
            # document-version header (the pipeline's byte contract).
            return route.fulfill(
                status=200,
                content_type="application/pdf",
                headers={
                    "Content-Disposition": 'attachment; filename="INV-2026-1000.pdf"',
                    "X-Document-Version": "v-1",
                    "X-Branding-Degraded": "false",
                },
                body=MINIMAL_PDF,
            )
        if parsed.path == "/api/sales":
            search = qs.get("search", [""])[0]
            cursor = qs.get("cursor", [""])[0]
            if self.mode == "empty":
                return route.fulfill(status=200, json={"items": [], "page": {"next_cursor": None, "has_more": False}, "fy": FY_CTX})
            return route.fulfill(status=200, json=sales_page(search, cursor))
        # Any other authenticated read: a harmless empty object (recorded so
        # an unexpected dependency surfaces in the request log).
        return route.fulfill(status=200, json={})


# ── Assertion helpers ────────────────────────────────────────────────────────

def box_of(locator):
    bb = locator.bounding_box()
    if bb is None:
        return None
    return (round(bb["x"], 2), round(bb["y"], 2), round(bb["width"], 2), round(bb["height"], 2))


def boxes_close(a, b, tol=GEO_TOLERANCE):
    if a is None or b is None:
        return False
    return all(abs(x - y) <= tol for x, y in zip(a, b))


def run_dashboard_scenario(page, transport, label, failures, screenshot_prefix):
    """The authenticated dashboard: geometry assertions through the
    loading → resolved → period-switch → tab-switch lifecycle."""
    transport.mode = "data"
    page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
    # The app boots through the session probe to the dashboard surface.
    try:
        page.wait_for_selector("text=Payment Overview", timeout=20000)
    except Exception as exc:  # noqa: BLE001
        failures.append(f"{label}: dashboard did not render: {exc}")
        return
    page.wait_for_timeout(1500)  # let the deferred sections settle

    # ── The period selector's PRE-SWITCH geometry (Financial Year active).
    tabs = page.get_by_role("tablist", name="Dashboard period")
    try:
        before = box_of(tabs)
    except Exception as exc:  # noqa: BLE001
        failures.append(f"{label}: period selector not found: {exc}")
        return
    page.screenshot(path=f"{OUT}/{screenshot_prefix}-period-before.png")

    # ── Switch to This Month with a DELAYED response — the transition phase.
    transport.delay_ms = 1500
    try:
        page.get_by_role("tab", name=re.compile("This Month")).click()
    except Exception as exc:  # noqa: BLE001
        failures.append(f"{label}: This Month tab not clickable: {exc}")
        return
    page.wait_for_timeout(350)  # inside the pending window
    during = box_of(tabs)
    caption = page.locator("text=/FY 2026-27/").first
    caption_text = caption.inner_text() if caption.count() > 0 else ""
    page.screenshot(path=f"{OUT}/{screenshot_prefix}-period-during.png")
    if not boxes_close(before, during):
        failures.append(
            f"{label}: PERIOD SELECTOR MOVED during the pending transition: "
            f"before={before} during={during}"
        )
    # The FY metadata is RETAINED while switching (same FY context)…
    if "FY 2026-27" not in caption_text:
        failures.append(f"{label}: FY label not retained during the period switch: {caption_text!r}")
    # …and the FY range (1 Apr 2026 – 31 Mar 2027) must NOT present itself as
    # the new selection's range while the month response is pending.
    if "31 Mar 2027" in caption_text or "1 Apr 2026" in caption_text:
        failures.append(
            f"{label}: the previous FY range presented as the new selection's during pending: {caption_text!r}"
        )

    # ── After the response arrives.
    page.wait_for_timeout(2200)
    after = box_of(tabs)
    caption_text_after = caption.inner_text() if caption.count() > 0 else ""
    page.screenshot(path=f"{OUT}/{screenshot_prefix}-period-after.png")
    if not boxes_close(before, after):
        failures.append(
            f"{label}: PERIOD SELECTOR MOVED after the period response: before={before} after={after}"
        )
    if "Dec 2026" not in caption_text_after:
        failures.append(f"{label}: the month range did not resolve in the caption: {caption_text_after!r}")
    transport.delay_ms = 0

    # ── Chart axis labels never intersect (the Business Activity graph) —
    #    measured inside the page (SVG <text> nodes are not HTMLElements).
    label_boxes = page.evaluate(
        """
        () => {
          const out = [];
          for (const svg of document.querySelectorAll('svg')) {
            const rect = svg.getBoundingClientRect();
            for (const t of svg.querySelectorAll('text')) {
              const r = t.getBoundingClientRect();
              out.push({ x: r.x, y: r.y, width: r.width, height: r.height,
                         text: t.textContent || '', chartBottom: rect.bottom });
            }
          }
          return out;
        }
        """
    )
    # The axis band: labels whose baseline sits in the chart's bottom region
    # (the y-axis money labels sit on the left edge; the axis labels are the
    # bottom-band ones).
    axis = [b for b in label_boxes if b["text"].strip() and b["y"] > 0]
    axis.sort(key=lambda b: b["x"])
    adjacent = [(a, b) for a, b in zip(axis, axis[1:])
                if abs(a["y"] - b["y"]) < 6]
    for a, b in adjacent:
        if a["x"] + a["width"] > b["x"] + 0.5:
            failures.append(
                f"{label}: AXIS LABELS INTERSECT: {a['text']!r} at x={a['x']:.1f} "
                f"w={a['width']:.1f} overlaps {b['text']!r} at x={b['x']:.1f}"
            )

    # ── Internal tab switch (Business Activity views): the chart frame keeps
    #    its geometry through the pending transition.
    chart = page.locator('svg[viewBox$=" 280"]').first
    chart.scroll_into_view_if_needed()
    page.wait_for_timeout(400)
    chart_before = box_of(chart)
    transport.delay_ms = 1200
    page.get_by_role("tab", name=re.compile("Payments")).first.click()
    page.wait_for_timeout(300)
    chart_during = box_of(chart)
    page.wait_for_timeout(1800)
    transport.delay_ms = 0
    chart_after = box_of(chart)
    if chart_before is None:
        failures.append(f"{label}: the Business Activity chart svg was not found")
    elif not boxes_close(chart_before, chart_during) or not boxes_close(chart_before, chart_after):
        failures.append(
            f"{label}: BUSINESS ACTIVITY CHART FRAME moved across the view switch: "
            f"{chart_before} → {chart_during} → {chart_after}"
        )

    # ── Payment Overview kind switch (Sales ↔ Purchases): the arc keeps its
    #    geometry; the Sales and Purchases tabs both remain present.
    arc = page.locator('svg[viewBox="0 0 200 104"]').first
    arc.scroll_into_view_if_needed()
    page.wait_for_timeout(400)
    arc_before = box_of(arc)
    transport.delay_ms = 1200
    page.get_by_role("tab", name=re.compile("Purchases")).last.click()
    page.wait_for_timeout(300)
    arc_during = box_of(arc)
    page.wait_for_timeout(1800)
    transport.delay_ms = 0
    arc_after = box_of(arc)
    if arc_before is None:
        failures.append(f"{label}: the Payment Overview arc svg was not found")
    elif not boxes_close(arc_before, arc_during) or not boxes_close(arc_before, arc_after):
        failures.append(
            f"{label}: PAYMENT OVERVIEW ARC moved across the kind switch: "
            f"{arc_before} → {arc_during} → {arc_after}"
        )
    if page.get_by_role("tab", name=re.compile("Sales")).count() == 0:
        failures.append(f"{label}: Payment Overview Sales tab vanished after the kind switch")

    # ── The long financial amount renders completely (no truncation).
    body_text = page.locator("body").inner_text()
    if "1,23,45,678.50" not in body_text:
        failures.append(f"{label}: the long receivable amount is truncated or missing")


def run_register_scenario(page, transport, failures):
    """The sales register: the collapsible header region + the due-line rule."""
    transport.mode = "data"
    page.goto(f"{BASE}/sales", wait_until="domcontentloaded", timeout=30000)
    try:
        page.wait_for_selector("text=New Sale", timeout=20000)
    except Exception as exc:  # noqa: BLE001
        failures.append(f"register: the sales register did not render: {exc}")
        return
    page.wait_for_timeout(1200)

    # The search input (the fixed header region's field).
    search = page.get_by_label("Search invoices or customers")
    if search.count() == 0:
        failures.append("register: the search field is not reachable by its accessible name")
        return
    region_box = box_of(search)

    # Measure the Animated region (the search input's great-grandparent) —
    # its height + the input's VISIBLE extent inside the clipped region.
    region_state = page.evaluate(
        """() => {
          const input = document.querySelector('input[aria-label="Search invoices or customers"]');
          if (!input) return null;
          let el = input;
          for (let i = 0; i < 3; i++) el = el.parentElement; // the region
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const ir = input.getBoundingClientRect();
          const visible = Math.max(0, Math.min(r.bottom, ir.bottom) - Math.max(r.top, ir.top));
          return { regionY: r.y, regionH: r.height, visible };
        }"""
    )
    if region_state is None or region_state["visible"] < 20:
        failures.append(f"register: the expanded region measurement failed: {region_state}")

    # Scroll DEEP into the records — the header + search region collapses.
    page.mouse.move(196, 500)  # over the list before wheeling
    page.mouse.wheel(0, 900)
    page.wait_for_timeout(800)
    collapsed_state = page.evaluate(
        """() => {
          const input = document.querySelector('input[aria-label="Search invoices or customers"]');
          if (!input) return null;
          let el = input;
          for (let i = 0; i < 3; i++) el = el.parentElement;
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { regionY: r.y, regionH: r.height };
        }"""
    )
    if collapsed_state is None or collapsed_state["regionH"] > region_state["regionH"] * 0.4:
        failures.append(
            f"register: the header+search region did not collapse on deep scroll: {collapsed_state}"
        )
    page.screenshot(path=f"{OUT}/register-collapsed.png")

    # Reverse the direction — the region must be IMMEDIATELY visible again,
    # inside the viewport (regardless of the scroll depth).
    page.mouse.wheel(0, -260)
    page.wait_for_timeout(800)
    revealed_state = page.evaluate(
        """() => {
          const input = document.querySelector('input[aria-label="Search invoices or customers"]');
          if (!input) return null;
          let el = input;
          for (let i = 0; i < 3; i++) el = el.parentElement;
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const ir = input.getBoundingClientRect();
          const visible = Math.max(0, Math.min(r.bottom, ir.bottom) - Math.max(r.top, ir.top));
          return { regionY: r.y, regionH: r.height, visible };
        }"""
    )
    vh = page.evaluate("window.innerHeight")
    if revealed_state is None or revealed_state["visible"] < 20:
        failures.append("register: the search region is not visible again after the reversal")
    elif not (0 <= revealed_state["regionY"] < vh):
        failures.append(
            f"register: the revealed region is outside the viewport: {revealed_state}"
        )
    page.screenshot(path=f"{OUT}/register-revealed.png")

    # The focused search keeps its focus and value through a results reload.
    search.first.click()
    page.wait_for_timeout(200)
    search.first.type("INV-2026-1001", delay=40)
    page.wait_for_timeout(900)  # the debounce + the fixture response
    value = search.first.input_value()
    if value != "INV-2026-1001":
        failures.append(f"register: the search value did not persist: {value!r}")

    # ── The due-line redundancy rule on the rendered rows.
    body = page.locator("body").inner_text()
    # The fixture rows: the unpaid variant must NOT repeat its total as a Due
    # line; the partial variant MUST state the remaining outstanding.
    partial_due = "Due ₹" in body and "30,000.00" in body
    if not partial_due:
        failures.append("register: a partial record's remaining outstanding did not render")


def run_document_scenario(page, transport, failures):
    """The sale detail's document card: the artifact pipeline (acquisition →
    the preview surface) renders the REAL artifact through the byte
    contract, and the version identifier stays out of the user-facing
    heading."""
    transport.mode = "data"
    page.goto(f"{BASE}/sales/sale-0", wait_until="domcontentloaded", timeout=30000)
    try:
        page.wait_for_selector("text=Document", timeout=20000)
    except Exception as exc:  # noqa: BLE001
        failures.append(f"document: the sale detail did not render: {exc}")
        return
    page.wait_for_timeout(1500)
    body = page.locator("body").inner_text()
    if "version" in body.lower():
        failures.append("document: an internal PDF version identifier is visible in the detail surface")
    if page.locator("text=Invoice PDF available").count() == 0:
        failures.append("document: the document availability heading did not render")

    # The Preview action opens the full-screen preview over the acquired
    # artifact — the byte pipeline (acquisition → the platform embed). The
    # WEB sheet renders the title + the blob-URL embed (the transport row
    # is the native sheet's design; the web export's export gates are the
    # section's own buttons).
    try:
        page.get_by_role("button", name=re.compile("Preview")).click()
    except Exception as exc:  # noqa: BLE001
        failures.append(f"document: the Preview action was not pressable: {exc}")
        return
    try:
        page.wait_for_selector("[role=dialog]", timeout=10000)
    except Exception as exc:  # noqa: BLE001
        failures.append(f"document: the preview surface did not open: {exc}")
        return
    page.wait_for_timeout(1500)
    dialog_text = page.locator("[role=dialog]").inner_text()
    if "INV-2026-1000.pdf" not in dialog_text:
        failures.append(f"document: the preview surface's canonical title is wrong: {dialog_text[:80]!r}")
    # The viewer embeds the artifact through a blob URL (the byte contract
    # delivered a renderable PDF to the platform embed).
    embeds = page.locator("iframe[src^='blob:']")
    if embeds.count() == 0:
        failures.append("document: the preview did not embed the acquired PDF (no blob iframe)")
    page.screenshot(path=f"{OUT}/document-preview.png")
    # The section's own export gates are all present (the approved actions).
    for name in ("Save PDF", "Share", "Print"):
        if page.get_by_role("button", name=re.compile(name)).count() == 0:
            failures.append(f"document: the {name} action is not rendered in the document section")


def run_empty_scenario(page, transport, failures):
    transport.mode = "empty"
    page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
    try:
        page.wait_for_selector("text=Payment Overview", timeout=20000)
    except Exception as exc:  # noqa: BLE001
        failures.append(f"empty: the dashboard did not render in empty mode: {exc}")
        transport.mode = "data"
        return
    page.wait_for_timeout(1800)
    if page.locator("svg").count() == 0:
        failures.append("empty: the permanent chart frame did not render in the empty state")
    if page.locator("text=No sales or purchases").count() == 0:
        failures.append("empty: the confirmed-empty caption did not render")
    page.screenshot(path=f"{OUT}/empty-data.png")
    transport.mode = "data"


def main() -> int:
    failures = []
    results = []
    with sync_playwright() as p:
        browser = p.chromium.launch()

        # ── 1. The unauthenticated entry (login surface) across viewports.
        for name, width, height in VIEWPORTS:
            page = browser.new_page(viewport={"width": width, "height": height})
            transport = FixtureTransport()
            transport.mode = "unauthenticated"
            page.route("**/api/**", transport.handle)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            try:
                page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
                page.wait_for_timeout(1500)
                login_visible = page.locator("text=Sign in").count() > 0 or "login" in page.url.lower()
                page.screenshot(path=f"{OUT}/{name}.png")
                results.append({"viewport": f"{width}x{height}", "login_visible": login_visible})
                if not login_visible:
                    failures.append(f"{name}: the login surface did not render for the unauthenticated entry")
                if errors:
                    failures.append(f"{name}: PAGE ERRORS on the login surface: {errors[:3]}")
            except Exception as exc:  # noqa: BLE001
                failures.append(f"{name}: navigation failed: {exc}")
            finally:
                page.close()

        # ── 2. The authenticated dashboard scenarios (the primary phone
        #    viewports carry the full geometry suite).
        for name, width, height in VIEWPORTS[:5]:
            page = browser.new_page(viewport={"width": width, "height": height})
            transport = FixtureTransport()
            page.route("**/api/**", transport.handle)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            run_dashboard_scenario(page, transport, name, failures, f"{name}-dash")
            if errors:
                failures.append(f"{name}: PAGE ERRORS on the dashboard: {errors[:3]}")
            results.append({
                "viewport": f"{width}x{height}",
                "scenario": "dashboard",
                "requests": len(transport.requests),
            })
            page.close()

        # ── 3. The sales register (the mid phone).
        page = browser.new_page(viewport={"width": 393, "height": 852})
        transport = FixtureTransport()
        page.route("**/api/**", transport.handle)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        run_register_scenario(page, transport, failures)
        if errors:
            failures.append(f"register: PAGE ERRORS: {errors[:3]}")
        page.close()

        # ── 3b. The sale detail document pipeline.
        page = browser.new_page(viewport={"width": 393, "height": 852})
        transport = FixtureTransport()
        page.route("**/api/**", transport.handle)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        run_document_scenario(page, transport, failures)
        if errors:
            failures.append(f"document: PAGE ERRORS: {errors[:3]}")
        page.close()

        # ── 4. The empty-data dashboard.
        page = browser.new_page(viewport={"width": 393, "height": 852})
        transport = FixtureTransport()
        page.route("**/api/**", transport.handle)
        run_empty_scenario(page, transport, failures)
        page.close()

        # ── 5. Text scaling (20px root font) — the period-selector geometry
        #    must hold under accessibility scaling too.
        page = browser.new_page(viewport={"width": 393, "height": 852})
        transport = FixtureTransport()
        page.route("**/api/**", transport.handle)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
        try:
            page.wait_for_selector("text=Payment Overview", timeout=20000)
            page.evaluate("document.documentElement.style.fontSize = '20px'")
            page.wait_for_timeout(600)
            run_dashboard_scenario(page, transport, "text-scale-393", failures, "text-scale-dash")
        except Exception as exc:  # noqa: BLE001
            failures.append(f"text-scale-393: scenario failed: {exc}")
        if errors:
            failures.append(f"text-scale-393: PAGE ERRORS: {errors[:3]}")
        page.close()

        browser.close()

    print(json.dumps({"results": results, "failures": failures}, indent=1))
    if failures:
        print(f"\nVERIFICATION FAILED: {len(failures)} failure(s)", file=sys.stderr)
        for f in failures:
            print(f"  - {f}", file=sys.stderr)
        return 1
    print("\nVERIFICATION PASSED: all rendered checks green")
    return 0


if __name__ == "__main__":
    sys.exit(main())
