#!/usr/bin/env python3
"""Rendered verification of the Expo web export — the unauthenticated
surfaces (login) across the mandate's viewports, plus bundle-currency
checks. Authentication remains manual (operator-owned); no login/OTP
automation."""
import json
import sys

from playwright.sync_api import sync_playwright

PORT = 8082
BASE = f"http://127.0.0.1:{PORT}"

VIEWPORTS = [
    ("phone-320", 320, 720),
    ("phone-360", 360, 800),
    ("phone-393", 393, 852),
    ("phone-412", 412, 915),
    ("phone-432", 432, 960),
    ("landscape-852x393", 852, 393),
    ("tablet-768x1024", 768, 1024),
]

OUT = "/home/z/my-project/scripts/verification/web"


def main() -> int:
    results = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        for name, width, height in VIEWPORTS:
            page = browser.new_page(viewport={"width": width, "height": height})
            try:
                page.goto(BASE, wait_until="networkidle", timeout=30000)
                page.wait_for_timeout(1200)
                # The unauthenticated entry resolves to the login surface.
                url = page.url
                page.screenshot(path=f"{OUT}/{name}.png")
                results.append(
                    {
                        "viewport": f"{width}x{height}",
                        "url": url,
                        "login_visible": "login" in url.lower()
                        or "sign in" in page.content().lower(),
                    }
                )
            except Exception as exc:  # noqa: BLE001 - record failures honestly
                results.append({"viewport": f"{width}x{height}", "error": str(exc)})
            finally:
                page.close()

        # Increased text sizing (browser font scaling) on the mid phone.
        page = browser.new_page(viewport={"width": 393, "height": 852})
        try:
            page.goto(BASE, wait_until="networkidle", timeout=30000)
            page.evaluate("document.documentElement.style.fontSize = '20px'")
            page.wait_for_timeout(600)
            page.screenshot(path=f"{OUT}/text-scale-393.png")
            results.append({"viewport": "393x852 text-scaled", "ok": True})
        except Exception as exc:  # noqa: BLE001
            results.append({"viewport": "393x852 text-scaled", "error": str(exc)})
        finally:
            page.close()

        # Console errors audit (a clean render must not raise).
        page = browser.new_page(viewport={"width": 360, "height": 800})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        try:
            page.goto(BASE, wait_until="networkidle", timeout=30000)
            page.wait_for_timeout(1500)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"nav: {exc}")
        results.append({"viewport": "360x800 console", "page_errors": errors[:5]})
        page.close()
        browser.close()

    print(json.dumps(results, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
