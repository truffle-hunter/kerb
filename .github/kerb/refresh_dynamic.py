#!/usr/bin/env python3
"""Rebuild only the dynamic part of a published Kerb site: data/triggers.json, data/events.json and data/meta.json
(ADR 0019 decision 3). Everything else (stands, graph, map, catchments, params) is kept byte for byte, so this needs
no private cache: only the public TFI timetables, the events list and the Dublin Port slot text.

The three files are byte-identical to what tools/app/build_bundle.py writes for the same date, timetables and events
(tests/py/test_refresh_dynamic.py). Then the service worker's generated block is rewritten and the site is checked.
Run: python3 -I refresh_dynamic.py SITE --date YYYY-MM-DD --gtfs-dir DIR --events CSV --ferry ferry-slots-YYYY.txt
"""
import argparse
import datetime as dt
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bundle_triggers as bt  # noqa: E402
import check_bundle  # noqa: E402
import write_sw  # noqa: E402


def refresh(site, date, gtfs_dir, events_csv, ferry_path):
    """Rewrite the three dynamic files of `site` for `date` and the site's sw.js; return the new meta."""
    data = os.path.join(site, "data")
    files = {}
    for path in sorted(glob.glob(os.path.join(data, "*.json"))):
        with open(path, "rb") as fh:
            files[os.path.basename(path)] = fh.read()
    old = json.loads(files["meta.json"])
    trig = bt.build_triggers(None, date, days=28, gtfs_dir=gtfs_dir, ferry_path=ferry_path)
    events = bt.build_events(None, events_csv)
    files["triggers.json"] = bt.dumps(trig)
    files["events.json"] = bt.dumps(events)
    meta = dict(old)
    meta.update({
        "bundle_version": bt.bundle_version(files), "built_at": date.isoformat(),
        "sources": {**old["sources"], "gtfs": bt.gtfs_label(None, gtfs_dir), "ferry_slots": bt.FERRY_SLOTS_LABEL},
        "triggers": {"from": trig["from"], "to": trig["to"]},
        "events": {"updated": events["updated"], "from": events["from"], "to": events["to"]},
    })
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
    ap.add_argument("--ferry", required=True, help="Dublin Port slot text, named ferry-slots-YYYY.txt")
    a = ap.parse_args()
    date = dt.date.fromisoformat(a.date)
    site = os.path.abspath(a.site)
    try:
        meta = refresh(site, date, a.gtfs_dir, a.events, a.ferry)
    except (KeyError, FileNotFoundError, ValueError) as e:
        print(f"problem: refresh failed: {e!r}")
        sys.exit(1)
    print("bundle_version", meta["bundle_version"])
    found = check_bundle.problems(site, date)
    for p in found:
        print("problem:", p)
    print("bundle check:", "FAIL" if found else "OK")
    sys.exit(1 if found else 0)


if __name__ == "__main__":
    main()
