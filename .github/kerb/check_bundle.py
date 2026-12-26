#!/usr/bin/env python3
"""Check a staged app (a copy of app/ with a freshly built data/) before it is published (refresh, 2026-11-14).

Fails on anything that would break or mislabel the live app: a missing or unreadable data file, a bundle not
built for today, a timetable that doesn't cover today, a bundle version that doesn't match the files, or a
service-worker precache list that doesn't match what is there. Prints warnings for data that is about to run out.
Run: python3 -I tools/app/check_bundle.py STAGE_DIR [--date YYYY-MM-DD]
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import re
import sys
from zoneinfo import ZoneInfo

EXPLAIN_KEYS = ("min_share", "max_triggers", "busy", "quiet", "close_call", "same_demand", "same_dist_m")
RANK_KEYS = ("k_km", "n", "drive_kmh", "arrival")
PLAN_KEYS = ("forecast_max_age_h", "quiet_min", "max_rows", "end_shift_ahead_h", "dots", "stadium_weight", "night_from_hour",
             "night_to_hour", "ferry_gap_min", "cabs_out", "tariff")
FARE_KEYS = ("traffic", "max_km", "soon_min", "keep_min", "lock")  # C12, ADR 0031
LONG_KEYS = ("km", "airport", "hotel", "trains", "dart", "km_from_airport", "km_to_airport", "nightbus", "record", "trip_prompt_h")
FILES = ("stands.json", "chains.json", "rules.json", "graph.json", "streets.json", "mapctx.json", "triggers.json",
         "events.json", "catchments.json", "params.json", "tariffs.json", "places.json", "roads.json", "meta.json")


def _load(stage):
    out, bad = {}, []
    for name in FILES:
        path = os.path.join(stage, "data", name)
        try:
            with open(path, "rb") as fh:
                blob = fh.read()
            out[name] = (blob, json.loads(blob))
        except FileNotFoundError:
            bad.append(f"{name}: missing")
        except ValueError as e:
            bad.append(f"{name}: not valid JSON ({e})")
    return out, bad


def problems(stage, today):
    files, bad = _load(stage)
    if bad:
        return bad
    meta, trig = files["meta.json"][1], files["triggers.json"][1]
    found = []
    if meta.get("built_at") != today.isoformat():
        found.append(f"meta.json: built_at {meta.get('built_at')}, expected {today}")
    if not (trig["from"] <= today.isoformat() <= trig["to"]):
        found.append(f"timetable (triggers.json) runs {trig['from']} to {trig['to']} and doesn't cover {today}")
    h = hashlib.sha256()
    for name in sorted(n for n in FILES if n != "meta.json"):
        h.update(name.encode() + b"\0" + files[name][0])
    if h.hexdigest()[:12] != meta.get("bundle_version"):
        found.append(f"meta.json: bundle_version {meta.get('bundle_version')} doesn't match the files")
    explain = files["params.json"][1].get("explain") or {}
    missing = [k for k in EXPLAIN_KEYS if k not in explain]
    if missing:  # ADR 0013: the "Why this rank?" sheet can't be built without these
        found.append(f"params.json: explain block lacks {', '.join(missing)}")
    missing = [k for k in RANK_KEYS if k not in (files["params.json"][1].get("rank") or {})]
    if missing:  # ADR 0014: the arrival judging needs the guessed speed and its switch
        found.append(f"params.json: rank block lacks {', '.join(missing)}")
    plan = files["params.json"][1].get("plan")
    missing = ["plan"] if not isinstance(plan, dict) else [k for k in PLAN_KEYS if k not in plan]
    if missing:  # ADR 0015: the Tonight sheet needs its night, thresholds, cabs-out bands and tariff hours
        found.append(f"params.json: plan block lacks {', '.join(missing)}")
    long = files["params.json"][1].get("long")
    missing = ["long"] if not isinstance(long, dict) else [k for k in LONG_KEYS if k not in long]
    if missing:  # ADR 0017: the Long runs card needs its windows, stands, airport km and night-bus facts
        found.append(f"params.json: long block lacks {', '.join(missing)}")
    fare = files["params.json"][1].get("fare")
    missing = ["fare"] if not isinstance(fare, dict) else [k for k in FARE_KEYS if k not in fare]
    if missing:  # ADR 0031: By km needs its traffic guess, the km cap, the rate-change and keep windows and the lock
        found.append(f"params.json: fare block lacks {', '.join(missing)}")
    graph, core = files["graph.json"], files["roads.json"][1].get("core") or {}
    if graph[1].get("v") == 2:  # packed (ADR 0041); an odd kind is an edge and its way back
        n, m = len(graph[1]["lon"]), len(graph[1]["kind"]) + sum(k & 1 for k in graph[1]["kind"])
        with open(os.path.join(stage, "js", "engine", "route.js"), encoding="utf-8") as fh:
            if "unpackGraph" not in fh.read():
                found.append("graph.json: packed, and js/engine/route.js here can't unpack it (build with --plain-graph)")
    else:
        n, m = len(graph[1]["nodes"]) // 2, len(graph[1]["edges"]) // 4
    if core.get("hash") != hashlib.sha256(graph[0]).hexdigest()[:16]:  # K6, ADR 0036: the phone joins it to this graph only
        found.append(f"roads.json: built for another graph.json (hash {core.get('hash')})")
    elif (core.get("n"), core.get("m")) != (n, m):
        found.append(f"roads.json: built for a graph of {core.get('n')} nodes and {core.get('m')} edges")
    if len(files["stands.json"][1].get("stands", [])) < 100:
        found.append("stands.json: fewer than 100 stands")
    with open(os.path.join(stage, "sw.js"), encoding="utf-8") as fh:
        sw = fh.read()
    m = re.search(r"const BUNDLE = '([^']*)';.*?const FILES = (\[.*?\]);", sw, re.S)
    if not m:
        return found + ["sw.js: generated block not found"]
    if m.group(1) != meta.get("bundle_version"):
        found.append(f"sw.js: BUNDLE {m.group(1)} is not the bundle {meta.get('bundle_version')}")
    listed = json.loads(m.group(2))
    on_disk = {"data/" + n for n in os.listdir(os.path.join(stage, "data")) if n.endswith(".json")}
    for f in sorted(on_disk ^ {f for f in listed if f.startswith("data/")}):
        found.append(f"sw.js: precache list and data folder disagree on {f}")
    for f in listed:
        if f != "./" and not os.path.exists(os.path.join(stage, f)):
            found.append(f"sw.js: precaches {f}, which isn't in the stage")
    return found


def warnings(stage, today):
    files, bad = _load(stage)
    if bad:
        return []
    out = []
    trig, meta = files["triggers.json"][1], files["meta.json"][1]
    if dt.date.fromisoformat(trig["to"]) < today + dt.timedelta(days=7):
        out.append(f"timetable runs out {trig['to']}: the NTA feed may not have been republished yet")
    stale = dt.date.fromisoformat(meta["events"]["updated"]) + dt.timedelta(
        days=files["params.json"][1]["legal"]["events_stale_days"])
    if stale < today + dt.timedelta(days=4):
        out.append(f"events list goes stale {stale}: re-check the venues (tools/events/)")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("stage")
    ap.add_argument("--date")
    a = ap.parse_args()
    today = dt.date.fromisoformat(a.date) if a.date else dt.datetime.now(ZoneInfo("Europe/Dublin")).date()
    for w in warnings(a.stage, today):
        print("warning:", w)
    found = problems(a.stage, today)
    for p in found:
        print("problem:", p)
    print("bundle check:", "FAIL" if found else "OK")
    sys.exit(1 if found else 0)


if __name__ == "__main__":
    main()
