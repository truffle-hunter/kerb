#!/usr/bin/env python3
"""Rebuild only the dynamic part of a published Kerb site: data/triggers.json, data/events.json and data/meta.json
(ADR 0019 decision 3). Everything else (stands, graph, map, catchments, params) is kept byte for byte, so this needs
no private cache: only the public TFI timetables, the events list and the Dublin Port slot text.

The three files are byte-identical to what tools/app/build_bundle.py writes for the same date, timetables and events
(tests/py/test_refresh_dynamic.py). Then the service worker's generated block is rewritten and the site is checked.
With --fares it also reads which taxi fares order the Statute Book has (tools/fare/check_order.py, C12, ADR 0031), which
years TII has toll notices for and whether Dublin Port has uploaded a newer slot table (K2), and writes them to meta.json
as "fares", "tolls" and "slots"; a day one cannot be read keeps its last reading.
Run: python3 -I refresh_dynamic.py SITE --date YYYY-MM-DD --gtfs-dir DIR --events CSV --ferry ferry-slots-YYYY.txt
    [--ferry ferry-slots-YYYY.txt …] [--fares]
"""
import argparse
import datetime as dt
import glob
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(1, os.path.join(HERE, os.pardir, "fare"))  # check_order.py: its sibling in .github/kerb/, tools/fare/ here
import bundle_triggers as bt  # noqa: E402
import check_bundle  # noqa: E402
import write_sw  # noqa: E402


def refresh(site, date, gtfs_dir, events_csv, ferry_paths, observe=None):
    """Rewrite the three dynamic files of `site` for `date` and the site's sw.js; return the new meta. `observe()`,
    when given, returns today's readings, {"fares": …, "tolls": …, "slots": …}; one that is None keeps the published one."""
    data = os.path.join(site, "data")
    files = {}
    for path in sorted(glob.glob(os.path.join(data, "*.json"))):
        with open(path, "rb") as fh:
            files[os.path.basename(path)] = fh.read()
    old = json.loads(files["meta.json"])
    trig = bt.build_triggers(None, date, days=28, gtfs_dir=gtfs_dir, ferry_paths=ferry_paths)
    events = bt.build_events(None, events_csv)
    files["triggers.json"] = bt.dumps(trig)
    files["events.json"] = bt.dumps(events)
    meta = dict(old)
    meta.update({
        "bundle_version": bt.bundle_version(files), "built_at": date.isoformat(),
        "sources": {**old["sources"], "gtfs": bt.gtfs_label(None, gtfs_dir), "ferry_slots": bt.ferry_label(ferry_paths)},
        "triggers": {"from": trig["from"], "to": trig["to"]},
        "events": {"updated": events["updated"], "from": events["from"], "to": events["to"]},
    })
    for key, seen in (observe() if observe else {}).items():
        if seen:
            meta[key] = seen
    files["meta.json"] = bt.dumps(meta)
    for name in ("triggers.json", "events.json", "meta.json"):
        with open(os.path.join(data, name), "wb") as fh:
            fh.write(files[name])
    write_sw.main(app=site)
    return meta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("site", help="a published site folder (its data/ is rewritten in place)")
    ap.add_argument("--date", required=True, help="build date (Dublin)")
    ap.add_argument("--gtfs-dir", required=True, help="folder with GTFS_Irish_Rail.zip and GTFS_LUAS.zip")
    ap.add_argument("--events", required=True, help="events CSV (the list of record)")
    ap.add_argument("--ferry", required=True, action="append", help="a Dublin Port slot table, named ferry-slots-YYYY.txt; "
                    "once per year carried (K2)")
    ap.add_argument("--fares", action="store_true", help="read the fares order in force from the Statute Book (network)")
    a = ap.parse_args()
    date = dt.date.fromisoformat(a.date)
    site = os.path.abspath(a.site)
    observe = None
    if a.fares:
        import check_order  # noqa: E402
        with open(os.path.join(site, "data", "tariffs.json"), encoding="utf-8") as fh:
            newest = max(json.load(fh)["orders"], key=lambda o: o["from"])
        observe = lambda: {"fares": check_order.observe(check_order.fetch_url, newest, date),  # noqa: E731
                           "tolls": check_order.observe_tolls(check_order.fetch_url, date),
                           "slots": check_order.observe_slots(check_order.fetch_url, bt.ferry_source(a.ferry), date)}
    try:
        meta = refresh(site, date, a.gtfs_dir, a.events, a.ferry, observe)
    except (KeyError, FileNotFoundError, ValueError) as e:
        print(f"problem: refresh failed: {e!r}")
        sys.exit(1)
    print("bundle_version", meta["bundle_version"])
    if a.fares:
        f = meta.get("fares")
        print(f"fares: {f['order']} from {f['from'] or 'a date not read'}, read {f['looked']}" if f
              else "fares: never read (the Statute Book could not be read)")
        t, s = meta.get("tolls"), meta.get("slots")
        print(f"tolls: TII notices to {t['years']}, read {t['looked']}" if t else "tolls: never read (TII's page could not be read)")
        print(("slots: " + (f"{s['newer']['title']} uploaded {s['newer']['date']}" if s["newer"] else "none newer than Kerb's")
               + f", read {s['looked']}") if s else "slots: never read (Dublin Port's media list could not be read)")
    found = check_bundle.problems(site, date)
    for p in found:
        print("problem:", p)
    print("bundle check:", "FAIL" if found else "OK")
    sys.exit(1 if found else 0)


if __name__ == "__main__":
    main()
