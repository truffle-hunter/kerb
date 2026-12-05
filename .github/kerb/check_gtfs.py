#!/usr/bin/env python3
"""Check freshly downloaded GTFS feeds before they replace the live cache (automatic refresh, 2026-11-14).

Each of GTFS_Irish_Rail.zip and GTFS_LUAS.zip must open as a GTFS zip, run some service today or in the next two
days (a feed that only starts next week would leave today with no last trains), and end no earlier than the feed
already kept in --kept (so a short holiday feed is still taken when it beats the old one). A feed ending within 7
days is accepted with a warning. The unattended refresh (ADR 0019) has no kept feeds; it passes --floor, the published
triggers.to, instead: a feed ending before it would shorten what is already published, so it is not taken.
Prints one line per problem and exits 1 if there are any.
Run: python3 -I tools/app/check_gtfs.py DIR [--kept data/cache/gtfs-live] [--floor YYYY-MM-DD] [--date YYYY-MM-DD]
"""
import argparse
import datetime as dt
import os
import sys
import zipfile
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bundle_triggers import Feed  # noqa: E402

FEEDS = ("GTFS_Irish_Rail.zip", "GTFS_LUAS.zip")
SOON_DAYS = 7


def _feed(path):
    try:
        return Feed(path), None
    except (zipfile.BadZipFile, KeyError, ValueError, OSError) as e:
        return None, f"{e.__class__.__name__}: {e}"


def problems(directory, today, kept_dir=None, floor=None):
    out = []
    for name in FEEDS:
        path = os.path.join(directory, name)
        if not os.path.exists(path):
            out.append(f"{name}: missing")
            continue
        feed, err = _feed(path)
        if err:
            out.append(f"{name}: not a readable GTFS zip ({err})")
            continue
        end = feed.coverage_end()
        if end is None or end < today:
            out.append(f"{name}: timetable ends {end}, before {today}")
            continue
        if not any(feed.services_on(today + dt.timedelta(days=i)) for i in range(3)):
            out.append(f"{name}: no service from {today} to {today + dt.timedelta(days=2)} (does the feed start later?)")
        if floor and end < floor:
            out.append(f"{name}: timetable ends {end}, before the published triggers end ({floor})")
        old = os.path.join(kept_dir, name) if kept_dir else None
        if old and os.path.exists(old):
            kept, _ = _feed(old)
            kept_end = kept.coverage_end() if kept else None
            if kept_end and end < kept_end:
                out.append(f"{name}: timetable ends {end}, earlier than the feed already kept ({kept_end})")
    return out


def warnings(directory, today):
    out = []
    for name in FEEDS:
        feed, err = _feed(os.path.join(directory, name))
        end = feed.coverage_end() if feed else None
        if end and end < today + dt.timedelta(days=SOON_DAYS):
            out.append(f"{name}: timetable ends {end}, within {SOON_DAYS} days")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir")
    ap.add_argument("--kept", help="the feeds currently in use (data/cache/gtfs-live)")
    ap.add_argument("--floor", help="the published triggers.to: a feed must cover at least this far")
    ap.add_argument("--date")
    a = ap.parse_args()
    today = dt.date.fromisoformat(a.date) if a.date else dt.datetime.now(ZoneInfo("Europe/Dublin")).date()
    found = problems(a.dir, today, a.kept, dt.date.fromisoformat(a.floor) if a.floor else None)
    for p in found:
        print("problem:", p)
    for w in [] if found else warnings(a.dir, today):
        print("warning:", w)
    if not found:
        print("GTFS feeds OK: " + ", ".join(f"{n} to {Feed(os.path.join(a.dir, n)).coverage_end()}" for n in FEEDS))
    sys.exit(1 if found else 0)


if __name__ == "__main__":
    main()
