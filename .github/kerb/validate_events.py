#!/usr/bin/env python3
"""Validate data/events/events.csv against its last committed version (decision 2026-11-14, events re-check).

The weekly re-check may add sourced future events and re-stamp `retrieved` on rows whose source it fetched that
day. It fails closed on anything else: an unknown venue or a moved or non-numeric venue point, a new row in the
past, a source outside the allow-list, a retrieved date in the future, going backwards, or (on a new or changed row)
not today, impossible times or a new event longer than 5 hours, a label over 80 characters or with markup, an id
that doesn't match its row, more than 10 additions, a changed date / time / venue without a line
"CHANGE <id> <today>", or a deletion without a line "DELETE <id> <today>" in docs/events-review.md.
New venues are added here by hand. tools/deploy_pages.sh runs this against the list last published
(.deploy/published-events.csv), so committing first can't hide a change.
Run: python3 -I tools/events/validate_events.py [--csv data/events/events.csv] [--base-file F | --base REV] [--date D]
"""
import argparse
import csv
import datetime as dt
import io
import math
import os
import re
import subprocess
import sys
import urllib.parse
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
VENUES = {"aviva": (-6.2283, 53.3352), "rds": (-6.2292, 53.3263), "3arena": (-6.22842, 53.34749),
          "croke-park": (-6.25103, 53.36032)}  # Croke Park: hand rows only (ADR 0026)
HOSTS = {"www.transportforireland.ie", "transportforireland.ie", "www.3arena.ie", "3arena.ie",
         "www.avivastadium.ie", "avivastadium.ie", "www.rds.ie", "rds.ie"}
END_BASIS = {"curfew", "published", "typical", "guess"}
MAX_ADDED = 10
MAX_NEW_MIN = 300  # a new or changed event over 5 hours (all-day fairs) is added by hand after review
HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
LABEL = re.compile(r"^[^\x00-\x1f<>]{1,80}$")
NOTE = re.compile(r"^(DELETE|CHANGE) (\S+) (\d{4}-\d{2}-\d{2})\b", re.M)
KEY_FIELDS = ("date", "start_local", "end_local", "venue")


def _minutes(hhmm):
    return int(hhmm[:2]) * 60 + int(hhmm[3:])


def _row_problems(r, today, is_new, old=None):
    rid = r.get("id", "?")
    out = []
    if r.get("venue") not in VENUES:
        out.append(f"{rid}: unknown venue {r.get('venue')!r} (add it to VENUES in this script by hand)")
    else:
        lon, lat = VENUES[r["venue"]]
        try:
            vlon, vlat = float(r["venue_lon"]), float(r["venue_lat"])
            moved = not (math.isfinite(vlon) and math.isfinite(vlat)) or abs(vlon - lon) > 0.0005 or abs(vlat - lat) > 0.0005
        except ValueError:
            moved = True
        if moved:
            out.append(f"{rid}: venue point {r.get('venue_lon')},{r.get('venue_lat')} is not where {r['venue']} is")
    try:
        day = dt.date.fromisoformat(r["date"])
    except ValueError:
        return out + [f"{rid}: date {r.get('date')!r} is not YYYY-MM-DD"]
    if is_new and day < today:
        out.append(f"{rid}: new or changed row dated {day}, in the past")
    if not (HHMM.match(r.get("start_local", "")) and HHMM.match(r.get("end_local", ""))):
        out.append(f"{rid}: time {r.get('start_local')}-{r.get('end_local')} is not HH:MM")
    else:
        length = (_minutes(r["end_local"]) - _minutes(r["start_local"])) % (24 * 60)
        most = MAX_NEW_MIN if is_new else 600
        if not 30 <= length <= most:
            out.append(f"{rid}: time {r['start_local']}-{r['end_local']} lasts {length} min (30 to {most} allowed)")
        if r.get("id") != f"{r.get('venue')}-{r['date']}-{r['start_local'].replace(':', '')}":
            out.append(f"{rid}: id doesn't match venue-date-start")
    src = urllib.parse.urlparse(r.get("source", ""))
    if src.scheme != "https" or src.hostname not in HOSTS:
        out.append(f"{rid}: source {r.get('source')!r} is not an https page on an allowed site")
    try:
        got = dt.date.fromisoformat(r["retrieved"])
        if got > today:
            out.append(f"{rid}: retrieved {r['retrieved']} is after today")
        elif is_new and got != today:
            out.append(f"{rid}: retrieved {r['retrieved']}: a new or changed row must be checked today")
        if old and r["retrieved"] < old.get("retrieved", ""):
            out.append(f"{rid}: retrieved went backwards ({old['retrieved']} to {r['retrieved']})")
    except ValueError:
        out.append(f"{rid}: retrieved {r.get('retrieved')!r} is not YYYY-MM-DD")
    if r.get("end_basis") not in END_BASIS:
        out.append(f"{rid}: end_basis {r.get('end_basis')!r} not one of {sorted(END_BASIS)}")
    if not LABEL.match(r.get("label", "")) or not r["label"].strip():
        out.append(f"{rid}: label must be 1-80 characters with no markup or line breaks")
    return out


def _notes(review_text, today):
    return {(m.group(1), m.group(2)) for m in NOTE.finditer(review_text) if m.group(3) == today.isoformat()}


def problems(rows, base_rows, today, review_text=""):
    base = {r["id"]: r for r in base_rows}
    notes = _notes(review_text, today)
    ids = [r.get("id") for r in rows]
    out = [f"{i}: duplicate id" for i in sorted({i for i in ids if ids.count(i) > 1})]
    added = [r for r in rows if r.get("id") not in base]
    if len(added) > MAX_ADDED:
        out.append(f"added {len(added)} rows in one run (at most {MAX_ADDED})")
    for r in rows:
        old = base.get(r.get("id"))
        changed = old is not None and {k: v for k, v in old.items() if k != "retrieved"} != \
            {k: v for k, v in r.items() if k != "retrieved"}
        out += _row_problems(r, today, is_new=old is None or changed, old=old)
        if old and any(old.get(k) != r.get(k) for k in KEY_FIELDS) and ("CHANGE", r["id"]) not in notes:
            out.append(f"{r['id']}: date, time or venue changed without a line 'CHANGE {r['id']} {today}' "
                       "in docs/events-review.md")
    for gone in sorted(set(base) - set(ids)):
        if ("DELETE", gone) not in notes:
            out.append(f"{gone}: deleted without a line 'DELETE {gone} {today}' in docs/events-review.md")
    return out


def _read(text):
    return list(csv.DictReader(io.StringIO(text)))


def load_base(base_file, base_rev, rel):
    """The list to compare against: the last published copy when there is one, else the git revision."""
    if base_file and os.path.exists(base_file):
        with open(base_file, encoding="utf-8") as fh:
            return _read(fh.read())
    return _read(subprocess.run(["git", "-C", ROOT, "show", f"{base_rev}:{rel}"], check=True, capture_output=True,
                                text=True).stdout)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", default=os.path.join(ROOT, "data", "events", "events.csv"))
    ap.add_argument("--base", default="HEAD", help="git revision of the last accepted list (if no --base-file)")
    ap.add_argument("--base-file", help="CSV of the last published list (tools/deploy_pages.sh passes it)")
    ap.add_argument("--date")
    a = ap.parse_args()
    today = dt.date.fromisoformat(a.date) if a.date else dt.datetime.now(ZoneInfo("Europe/Dublin")).date()
    rel = os.path.relpath(os.path.abspath(a.csv), ROOT)
    if a.base_file and not os.path.exists(a.base_file):
        print(f"note: no published copy at {a.base_file} yet; comparing with git {a.base}")
    base = load_base(a.base_file, a.base, rel)
    with open(a.csv, encoding="utf-8") as fh:
        rows = _read(fh.read())
    review = os.path.join(ROOT, "docs", "events-review.md")
    review_text = open(review, encoding="utf-8").read() if os.path.exists(review) else ""
    found = problems(rows, base, today, review_text)
    for p in found:
        print("problem:", p)
    print(f"events list: {'FAIL' if found else 'OK'} ({len(rows)} rows, latest retrieved "
          f"{max(r['retrieved'] for r in rows)})")
    sys.exit(1 if found else 0)


if __name__ == "__main__":
    main()
