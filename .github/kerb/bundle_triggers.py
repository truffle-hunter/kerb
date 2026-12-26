#!/usr/bin/env python3
"""Build the scheduled demand triggers and the events list (spec §7.3).

triggers.json  {from, to, no_service: [dates], items: [{t (UTC ISO), service_date, kind, label, place, weight}]}
  last_rail     last departure per service day from Connolly, Pearse, Tara Street, Heuston, Grand Canal Dock (GTFS)
  last_luas     last departure per line from Abbey St./Jervis (Red) and St. Stephen's Green/O'Connell - GPO (Green)
  late_arrival  InterCity/commuter trains terminating at Heuston or Connolly from 21:00
  ferry         passenger-ferry arrivals at their berth time (Dublin Port 2026 slot times; CLDN freight excluded)
`weight` is a within-kind multiplier; the per-kind weight lives in params.json (demand.kind_weight).

events.json    {updated, from, to, items: [{id, venue, venue_point, label, start, end, end_basis, source}]}
"""
import csv
import datetime as dt
import glob
import hashlib
import io
import json
import os
import re
import zipfile
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DUB = ZoneInfo("Europe/Dublin")
UTC = dt.timezone.utc

RAIL_STATIONS = {"Connolly": "Connolly", "Dublin Pearse": "Pearse", "Tara Street": "Tara Street",
                 "Dublin Heuston": "Heuston", "Grand Canal Dock": "Grand Canal Dock"}
TERMINI = {"Heuston", "Connolly"}
LUAS_STOPS = {"Red": ("Abbey St.", "Jervis"), "Green": ("St. Stephen's Green", "O'Connell - GPO")}
FERRY_PLACE = {"Irish Ferries": [-6.19610, 53.34500], "Stena Line": [-6.19885, 53.34765]}  # OSM T1 / T2 nodes
FERRY_FROM = {"BIRKENHEAD": "Birkenhead", "HOLYHEAD": "Holyhead", "CHERBOURG": "Cherbourg"}


# Dublin Port's slot table for each year Kerb carries (data/cache/ferry/ferry-slots-YYYY.txt): its label in meta.json, and
# where it was uploaded. The refresh asks Dublin Port's media list for any table uploaded after the newest (K2,
# tools/fare/check_order.py); the next year's table is added alongside, with its entry here (ADR 0019).
FERRY_TABLES = {2026: ("Dublin Port No. 13 | 2026",
                       "https://www.dublinport.ie/wp-content/uploads/2025/12/13-2025-Ferry-Slot-Times.pdf")}


def dumps(obj):
    """The bundle's one JSON encoding (build_bundle and refresh_dynamic must agree byte for byte)."""
    return (json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "\n").encode("utf-8")


def bundle_version(files):
    """First 12 hex of sha256 over the data files (name, NUL, bytes) in name order, meta.json excluded."""
    h = hashlib.sha256()
    for name in sorted(n for n in files if n != "meta.json"):
        h.update(name.encode() + b"\0" + files[name])
    return h.hexdigest()[:12]


def gtfs_label(root, gtfs_dir=None):
    """'feed of YYYY-MM-DD' from the rail feed's feed_info.txt, so a refreshed feed is named correctly."""
    gtfs_dir = gtfs_dir or os.path.join(root, "data", "cache", "gtfs")
    with zipfile.ZipFile(os.path.join(gtfs_dir, "GTFS_Irish_Rail.zip")) as z, \
            z.open("feed_info.txt") as fh:
        info = next(csv.DictReader(io.TextIOWrapper(fh, encoding="utf-8-sig")))
    d = info["feed_start_date"]
    return f"feed of {d[:4]}-{d[4:6]}-{d[6:]}"


def ferry_tables(root):
    """Every slot table in the source caches, one per year."""
    return sorted(glob.glob(os.path.join(root, "data", "cache", "ferry", "ferry-slots-*.txt")))


def ferry_label(paths):
    """meta.json's sources.ferry_slots for these tables, oldest first."""
    return "; ".join(FERRY_TABLES[y][0] for y in sorted(map(ferry_year, paths)))


def ferry_source(paths):
    """Where the newest of these tables was uploaded."""
    return FERRY_TABLES[max(map(ferry_year, paths))][1]


def ferry_year(path):
    """The year a Dublin Port slot table applies to, from its file name ferry-slots-YYYY.txt (ADR 0019)."""
    m = re.search(r"ferry-slots-(\d{4})\.txt$", os.path.basename(path))
    if not m:
        raise ValueError(f"{path}: expected a file named ferry-slots-YYYY.txt")
    return int(m.group(1))


def iso(t):
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def at_local(date, hhmmss):
    """GTFS-style local time on a service date; hours may exceed 24."""
    h, m, *s = (int(x) for x in hhmmss.split(":"))
    day = date + dt.timedelta(days=h // 24)
    return dt.datetime(day.year, day.month, day.day, h % 24, m, s[0] if s else 0, tzinfo=DUB)


def _read(z, name):
    with z.open(name) as fh:
        return list(csv.DictReader(io.TextIOWrapper(fh, encoding="utf-8-sig")))


class Feed:
    def __init__(self, path):
        with zipfile.ZipFile(path) as z:
            self.stops = {s["stop_id"]: s for s in _read(z, "stops.txt")}
            self.routes = {r["route_id"]: r for r in _read(z, "routes.txt")}
            self.trips = {t["trip_id"]: t for t in _read(z, "trips.txt")}
            self.calendar = _read(z, "calendar.txt")
            self.dates = _read(z, "calendar_dates.txt")
            self.stop_times = _read(z, "stop_times.txt")
        self.first, self.last = {}, {}
        for st in self.stop_times:
            seq, tid = int(st["stop_sequence"]), st["trip_id"]
            if tid not in self.first or seq < self.first[tid][0]:
                self.first[tid] = (seq, st["stop_id"])
            if tid not in self.last or seq > self.last[tid][0]:
                self.last[tid] = (seq, st["stop_id"])

    def services_on(self, date):
        ds, wd = date.strftime("%Y%m%d"), ("monday", "tuesday", "wednesday", "thursday", "friday",
                                            "saturday", "sunday")[date.weekday()]
        on = {c["service_id"] for c in self.calendar if c[wd] == "1" and c["start_date"] <= ds <= c["end_date"]}
        for d in self.dates:
            if d["date"] == ds:
                (on.add if d["exception_type"] == "1" else on.discard)(d["service_id"])
        return on

    def coverage_end(self):
        """Last date any service runs according to the calendar (feed_info's end date is not a timetable)."""
        ends = [c["end_date"] for c in self.calendar] + [d["date"] for d in self.dates if d["exception_type"] == "1"]
        return dt.datetime.strptime(max(ends), "%Y%m%d").date() if ends else None

    def stop_ids(self, name):
        return {sid for sid, s in self.stops.items() if s["stop_name"] == name}

    def place(self, sid):
        s = self.stops[sid]
        return [round(float(s["stop_lon"]), 6), round(float(s["stop_lat"]), 6)]


def _rail(feed, dates, items, no_service):
    targets = {sid: label for name, label in RAIL_STATIONS.items() for sid in feed.stop_ids(name)}
    deps, arrs = {}, []
    for st in feed.stop_times:
        sid = st["stop_id"]
        if sid not in targets:
            continue
        tid = st["trip_id"]
        trip = feed.trips[tid]
        if feed.last[tid][1] == sid:  # terminates here: an arrival, not a departure
            arrs.append((trip, sid, st["arrival_time"]))
        else:
            deps.setdefault(sid, []).append((trip, st["departure_time"]))
    for d in dates:
        on = feed.services_on(d)
        any_rail = False
        for sid, rows in deps.items():
            todays = [(t, tm) for t, tm in rows if t["service_id"] in on]
            if not todays:
                continue
            any_rail = True
            trip, tm = max(todays, key=lambda x: x[1])
            when = at_local(d, tm)
            mode = "DART" if feed.routes[trip["route_id"]]["route_short_name"] == "DART" else "train"
            items.append({"t": iso(when), "service_date": d.isoformat(), "kind": "last_rail",
                          "label": f"Last {mode} from {targets[sid]} {when:%H:%M}", "place": feed.place(sid),
                          "weight": 1.0})
        if not any_rail:
            no_service.append(d.isoformat())
        for trip, sid, tm in arrs:
            if trip["service_id"] not in on or targets[sid] not in TERMINI:
                continue
            if feed.routes[trip["route_id"]]["route_short_name"] == "DART" or tm < "21:00:00":
                continue
            when = at_local(d, tm)
            origin = feed.stops[feed.first[trip["trip_id"]][1]]["stop_name"]
            items.append({"t": iso(when), "service_date": d.isoformat(), "kind": "late_arrival",
                          "label": f"Train from {origin} arrives {targets[sid]} {when:%H:%M}",
                          "place": feed.place(sid), "weight": 1.0})


def _luas(feed, dates, items):
    for line, names in LUAS_STOPS.items():
        for name in names:
            sids = feed.stop_ids(name)
            rows = [(feed.trips[st["trip_id"]], st["departure_time"], st["stop_id"]) for st in feed.stop_times
                    if st["stop_id"] in sids and feed.last[st["trip_id"]][1] != st["stop_id"]
                    and feed.routes[feed.trips[st["trip_id"]]["route_id"]]["route_short_name"] == line]
            for d in dates:
                on = feed.services_on(d)
                todays = [r for r in rows if r[0]["service_id"] in on]
                if not todays:
                    continue
                trip, tm, sid = max(todays, key=lambda r: r[1])
                when = at_local(d, tm)
                items.append({"t": iso(when), "service_date": d.isoformat(), "kind": "last_luas",
                              "label": f"Last Luas ({line}) from {name} {when:%H:%M}", "place": feed.place(sid),
                              "weight": 1.0})


ROW = re.compile(r"^\s*(?P<vessel>[A-Z][A-Z0-9 .'/]+?)\s{2,}(?P<company>Stena Line|Irish Ferries|CLDN)\s+(?P<ad>[AD])\s+"
                 r"(?P<berth>[0-9A-Z/ ]+?)\s+(?:YES\s+)?(?P<slot>\d\d:\d\d - \d\d:\d\d)\s+(?P<narrows>\d\d:\d\d)\s+"
                 r"(?P<bt>\d\d:\d\d)\s+(?P<port>[A-Z]+)(?P<days>.*)$")


def parse_ferry_slots(text):
    """Rows of the Dublin Port slot-time table with the weekdays they run (0 = Monday)."""
    lines = text.splitlines()
    header = next(l for l in lines if re.search(r"Mon\s+Tue\s+Wed\s+Thu\s+Fri\s+Sat\s+Sun", l))
    centres = [header.index(d) + 1 for d in ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")]
    rows = []
    for l in lines:
        m = ROW.match(l)
        if not m:
            continue
        start = m.start("days")
        days = sorted({min(range(7), key=lambda i: abs(centres[i] - (start + k))) for k, ch in enumerate(m.group("days"))
                       if ch == "X"})
        rows.append({**{k: m.group(k).strip() for k in ("vessel", "company", "ad", "berth", "bt", "port")},
                     "days": days})
    return rows


def _ferries(text, dates, items, year):
    """Arrivals on `dates` in the table's own `year` only: no 2026 slot time is shown on a 2027 date (ADR 0019)."""
    for r in parse_ferry_slots(text):
        if r["ad"] != "A" or r["company"] not in FERRY_PLACE:
            continue
        origin = FERRY_FROM.get(r["port"], r["port"].title())
        for d in dates:
            if d.year == year and d.weekday() in r["days"]:
                when = at_local(d, r["bt"] + ":00")
                items.append({"t": iso(when), "service_date": d.isoformat(), "kind": "ferry",
                              "label": f"Ferry from {origin} berths {when:%H:%M} ({r['company']})",
                              "place": FERRY_PLACE[r["company"]], "weight": 1.0})


def build_triggers(root, start, days=28, gtfs_dir=None, ferry_paths=None):
    """Up to `days` days from `start`, clamped to the earliest timetable end, so no day is claimed that a feed
    doesn't cover (otherwise those days would silently show no last DART or Luas).
    gtfs_dir defaults to the frozen test snapshot data/cache/gtfs; deploys pass data/cache/gtfs-live. ferry_paths
    defaults to every slot table in data/cache/ferry; each is applied to its own year only, and ferries_to is the end
    of the run of years from the start's that have a table (K2)."""
    gtfs_dir = gtfs_dir or os.path.join(root, "data", "cache", "gtfs")
    feeds = {name: Feed(os.path.join(gtfs_dir, name))
             for name in ("GTFS_Irish_Rail.zip", "GTFS_LUAS.zip")}
    end = start + dt.timedelta(days=days - 1)
    for name, feed in feeds.items():
        cover = feed.coverage_end()
        if cover is None or cover < start:
            raise ValueError(f"{name} timetable ends {cover} before the build date {start}: download a fresh feed")
        end = min(end, cover)
    dates = [start + dt.timedelta(days=i) for i in range((end - start).days + 1)]
    items, no_service = [], []
    _rail(feeds["GTFS_Irish_Rail.zip"], dates, items, no_service)
    _luas(feeds["GTFS_LUAS.zip"], dates, items)
    years = set()
    for path in ferry_paths or ferry_tables(root):
        year = ferry_year(path)
        if year in years:
            raise ValueError(f"{path}: a second slot table for {year}")
        years.add(year)
        with open(path, encoding="utf-8") as fh:
            _ferries(fh.read(), dates, items, year)
    year = start.year - 1
    while year + 1 in years:
        year += 1
    items.sort(key=lambda i: (i["t"], i["kind"], i["label"]))
    return {"from": dates[0].isoformat(), "to": dates[-1].isoformat(), "no_service": no_service, "items": items,
            "ferries_to": f"{year}-12-31"}


def build_events(root, path=None):
    with open(path or os.path.join(root, "data", "events", "events.csv"), encoding="utf-8") as fh:
        rows = list(csv.DictReader(fh))
    items = []
    for r in rows:
        d = dt.date.fromisoformat(r["date"])
        start = at_local(d, r["start_local"] + ":00")
        end = at_local(d, r["end_local"] + ":00")
        if end <= start:
            end += dt.timedelta(days=1)
        items.append({"id": r["id"], "venue": r["venue"], "venue_point": [float(r["venue_lon"]), float(r["venue_lat"])],
                      "label": r["label"], "start": iso(start), "end": iso(end), "end_basis": r["end_basis"],
                      "source": r["source"], "notes": r["notes"], "retrieved": r["retrieved"]})
    items.sort(key=lambda i: (i["start"], i["id"]))
    return {"updated": max(r["retrieved"] for r in rows), "from": min(r["date"] for r in rows),
            "to": max(r["date"] for r in rows), "items": items}
