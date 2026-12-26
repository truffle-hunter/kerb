#!/usr/bin/env python3
"""When the unattended refresh publishes (ADR 0019 §5, plan review ruling 2): when the fares order read from the
Statute Book changed (C12, ADR 0031: its order or start date, not the day it was read), or the toll years TII's notices
were read to or the newer Dublin Port slot table (K2), when the published data was
built 3 or more days ago, when a new timetable feed was taken, or when events rows were added. Otherwise nothing new
is published, which keeps phone downloads rare and the data never more than 4 days old.
Run: python -I publish_rule.py PUBLISHED_SITE STAGED_SITE --events-old CSV --events-new CSV
It prints the decision and its reason, and in GitHub Actions writes publish=true|false to $GITHUB_OUTPUT.
"""
import argparse
import csv
import datetime as dt
import json
import os

MAX_AGE_DAYS = 3


def _canon(items):
    return sorted(json.dumps(i, sort_keys=True) for i in items)


def took_feed(old_meta, new_meta, old_triggers, new_triggers):
    """A new feed: the GTFS label changed, or any trigger item on a date both windows cover differs."""
    if old_meta["sources"]["gtfs"] != new_meta["sources"]["gtfs"]:
        return True
    lo = max(old_triggers["from"], new_triggers["from"])
    hi = min(old_triggers["to"], new_triggers["to"])
    shared = lambda t: _canon(i for i in t["items"] if lo <= i["service_date"] <= hi)  # noqa: E731
    return shared(old_triggers) != shared(new_triggers)


def _fares(meta):
    """The order and start date a meta carries, or None when no reading was ever made (before C12, or after a full
    deploy until the next refresh)."""
    f = meta.get("fares")
    return (f["order"], f["from"]) if f else None


def _tolls(meta):
    """The years TII's notices were read to (K2), or None before any reading."""
    t = meta.get("tolls")
    return sorted(t["years"].items()) if t else None


def _slots(meta):
    """The newer slot table read (K2), False when none was, or None before any reading."""
    s = meta.get("slots")
    return None if not s else (s["newer"] or False)


def should_publish(old_meta, new_meta, took_feed, added):
    """(publish?, reason)."""
    seen = _fares(new_meta)
    if seen and seen != _fares(old_meta):
        when = f" from {seen[1]}" if seen[1] else ", start date not read"  # final review R4: a newer order, undated
        return True, f"the fares order read changed: {seen[0]}{when}"
    # K2 review 2: a toll year or slot table read today reaches the phone today, as a new fares order does
    years = _tolls(new_meta)
    if years is not None and years != _tolls(old_meta):
        return True, "TII's toll notices read changed: " + ", ".join(f"{k} {y}" for k, y in years)
    newer = _slots(new_meta)
    if newer is not None and newer != _slots(old_meta):
        return True, "Dublin Port's slot tables read changed: " + (f"{newer['title']} uploaded {newer['date']}" if newer else "none newer")
    age = (dt.date.fromisoformat(new_meta["built_at"]) - dt.date.fromisoformat(old_meta["built_at"])).days
    if age >= MAX_AGE_DAYS:
        return True, f"the published data was built {age} days ago"
    if took_feed:
        return True, f"a new timetable feed ({new_meta['sources']['gtfs']})"
    if added:
        return True, f"{added} events rows added"
    return False, f"nothing new to publish (data built {age} days ago, same feed, no rows added)"


def _load(site, name):
    with open(os.path.join(site, "data", name), encoding="utf-8") as fh:
        return json.load(fh)


def _ids(path):
    with open(path, encoding="utf-8", newline="") as fh:
        return {r["id"] for r in csv.DictReader(fh)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("published", help="the published site (the Pages checkout)")
    ap.add_argument("staged", help="the staged site after refresh_dynamic.py")
    ap.add_argument("--events-old", required=True, help="the list of record as published")
    ap.add_argument("--events-new", required=True, help="the list after the re-check")
    a = ap.parse_args()
    old_meta, new_meta = _load(a.published, "meta.json"), _load(a.staged, "meta.json")
    fed = took_feed(old_meta, new_meta, _load(a.published, "triggers.json"), _load(a.staged, "triggers.json"))
    added = len(_ids(a.events_new) - _ids(a.events_old))
    decision, reason = should_publish(old_meta, new_meta, fed, added)
    print(("publish: " if decision else "") + reason)
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as fh:
            fh.write(f"publish={'true' if decision else 'false'}\n")


if __name__ == "__main__":
    main()
