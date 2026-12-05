#!/usr/bin/env python3
"""Smoke test of a Kerb site on the real clock (ADR 0019 §5). The unattended refresh runs it on its staged copy before
publishing and on the live site after. It fails when the app does not boot with a recommendation, when the page
throws, or when today (Europe/Dublin) is outside the timetable window. Whether "Data out of date" shows is reported
with its reason but does not fail: fresher timetables beat stale ones while the events list waits for a hand re-check.
Run: python -I -B smoke.py URL   (URL ends in /; needs Playwright with Chromium)
"""
import argparse
import datetime as dt
import sys
from zoneinfo import ZoneInfo

POS = "-6.2592,53.3472"  # O'Connell Bridge
EVENTS_STALE_DAYS = 14  # params.legal.events_stale_days
FETCH = "async (f) => (await fetch(f, { cache: 'no-store' })).json()"


def _why_out_of_date(today, trig, meta):
    why = []
    if not trig["from"] <= today.isoformat() <= trig["to"]:
        why.append(f"the timetables run {trig['from']} to {trig['to']}")
    updated = meta["events"]["updated"]
    age = (today - dt.date.fromisoformat(updated)).days
    if age > EVENTS_STALE_DAYS:
        why.append(f"the events list was last confirmed {updated}, {age} days ago (over {EVENTS_STALE_DAYS})")
    return "; ".join(why) or "no reason found in the data (check the app's freshness rule)"


def check(url, today, timeout_s=30):
    """(problems, notes) for the Kerb site at url, as a fresh phone would see it today."""
    from playwright.sync_api import Error, sync_playwright
    problems, notes = [], []
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            page = browser.new_context(viewport={"width": 390, "height": 844}, reduced_motion="reduce").new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(f"{url}?dev=1&pos={POS}")  # dev=1 only lets the test set a position; the clock stays real
            try:
                page.wait_for_function("window.__kerb && window.__kerb.settled === true", timeout=timeout_s * 1000)
            except Error:
                problems.append(f"the app did not finish booting within {timeout_s} s")
                return problems + [f"page error: {e}" for e in errors], notes
            if page.locator("[data-test=firstrun-ok]").is_visible():
                page.click("[data-test=firstrun-ok]")
            rec = page.locator("[data-test=rec-name]")
            name = rec.first.inner_text().strip() if rec.count() else ""
            if not name:
                problems.append("no recommendation shown")
            state = page.locator("[data-test=data-state]").first.inner_text().strip()
            trig, meta = page.evaluate(FETCH, "data/triggers.json"), page.evaluate(FETCH, "data/meta.json")
            page.wait_for_timeout(500)  # let a late page error surface
            problems += [f"page error: {e}" for e in errors]
        finally:
            browser.close()
    if not trig["from"] <= today.isoformat() <= trig["to"]:
        problems.append(f"today ({today}) is outside the timetable window {trig['from']} to {trig['to']}")
    notes += [f"bundle {meta['bundle_version']}, built {meta['built_at']}", f"recommendation: {name or '(none)'}",
              f"timetables {trig['from']} to {trig['to']}, ferry slot times to {trig.get('ferries_to', '?')}",
              f"events list confirmed {meta['events']['updated']}", f"data state shown: {state}"]
    if "out of date" in state.lower():
        notes.append(f"'Data out of date' shows because {_why_out_of_date(today, trig, meta)}")
    return problems, notes


def main():
    ap = argparse.ArgumentParser(description="Smoke-test a Kerb site at URL on the real clock.")
    ap.add_argument("url", metavar="URL", help="the site, ending in / (a local server or the live Pages URL)")
    ap.add_argument("--timeout", type=int, default=30, help="seconds to wait for the app to boot")
    a = ap.parse_args()
    today = dt.datetime.now(ZoneInfo("Europe/Dublin")).date()
    problems, notes = check(a.url, today, a.timeout)
    for n in notes:
        print("smoke:", n)
    for p in problems:
        print("problem:", p)
    print("smoke:", "FAIL" if problems else "OK", a.url)
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
