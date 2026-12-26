#!/usr/bin/env python3
"""Which taxi fares order the Statute Book has (C12, ADR 0031 and 0032). The daily refresh calls observe() and writes
the answer to data/meta.json as "fares": {"order", "from", "looked"}; the phone compares it with the orders it carries
(app/js/engine/fare.js newOrder) and stops pricing on the day a newer order comes into operation.

The site sets no robots exclusions and its data is reused under the Oireachtas (Open Data) PSI Licence, CC BY 4.0
(data/signals/evidence/eisb-robots-terms-2026-12-15.txt). observe() reads each year's list of statutory instruments
from the bundled order's year to this year, takes the newest "Taxi Regulation (Maximum Fares) … Order", and reads its
start date from article 2 of its print page. It returns None on any fetch or parse failure, never an exception: a
missing reading keeps the last one, and the gate below turns the run red after a week of them. Two cases are not
failures (final review R3, R4): this year's list not yet up (404) reads as empty, and a newer order whose start date it
cannot read is reported with "from": None, so the gate goes red the day it is listed. The phone does not act on a
reading without a date (fare.js newOrder): it keeps pricing on the order it carries.

K2 (docs/roadmap-k.md, the New Year): observe_tolls() reads which years TII's statutory notices page has a charge
notice for, for each toll Kerb carries, and observe_slots() whether Dublin Port's public media list has a ferry slot
table uploaded after the one Kerb carries (data/signals/evidence/tii-statutory-notices-2026-12-15.txt and
dublinport-media-slots-2026-12-15.txt: no robots exclusions on either; one request a day each). The refresh writes them
to meta.json as "tolls" and "slots"; a day one cannot be read keeps the last reading. Kerb never carries a year's
prices or slot times into the next (ADR 0019, 0032): the readings only decide whether a gap is anyone's to fix.

Gate, run as the refresh's last step, after publishing (tools/pages/refresh.yml):
  python -I check_order.py --gate SITE --date YYYY-MM-DD
It prints one ::error:: line per problem and exits 1: a fares order Kerb does not carry, the order it carries read
with another start date, or no reading for STALE_DAYS days; a slot table uploaded after the one Kerb carries; and,
for a toll with no price or ferries with no slot times within AHEAD_DAYS, a source that has published the missing
year or cannot be read. A source that has not published yet is no problem: it prints a ::notice:: line instead.
"""
import argparse
import datetime as dt
import html
import json
import os
import re
import sys
import urllib.error
import urllib.request

LIST = "https://www.irishstatutebook.ie/eli/{year}/si/"
PRINT = "https://www.irishstatutebook.ie/eli/{year}/si/{n}/made/en/print"
STALE_DAYS = 7
AHEAD_DAYS = 14
GRACE_DAYS = 7  # a gap past this with no notice found is red: the source may use a title the reader misses (K2 review 1)
TOLLS = "https://www.tii.ie/en/roads-tolling/tolling-information/statutory-notices/"
NOTICE = {"m50": re.compile(r"M50 Applicable (?:and|&) Default Toll Charge Notice (\d{4})"),  # one per toll id in tariffs.json
          "port-tunnel": re.compile(r"Dublin Tunnel Maximum Toll Charge Notice (\d{4})")}
SLOTS = "https://www.dublinport.ie/wp-json/wp/v2/media?search=ferry%20slot%20times&per_page=20&_fields=date,title,source_url"
SLOT_TITLE = re.compile(r"Ferry\W+Slot\W+Times", re.I)
# Each list entry links its own page; 2024's list puts a row on one line, the lists from 2025 on spread it over many.
LINK = re.compile(r'<a href="/(\d{4})/en/si/(\d+)\.html">\s*([^<]*?)\s*</a>')
FARES = re.compile(r"Taxi Regulation \(Maximum Fares\)[^<]*Order")
MONTHS = {m: i for i, m in enumerate(("January", "February", "March", "April", "May", "June", "July", "August",
                                      "September", "October", "November", "December"), 1)}
START = re.compile(r"(?:shall come|comes) into operation on (?:the )?(\d{1,2})(?:st|nd|rd|th)?(?: day of)? (" + "|".join(MONTHS) + r"),? (\d{4})")


def fetch_url(url):
    req = urllib.request.Request(url, headers={"User-Agent": "kerb-refresh/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", errors="replace")


def _year(order_id):
    return int(re.fullmatch(r"S\.I\. \d+/(\d{4})", order_id).group(1))


def observe(fetch, bundled_order, today):
    """{"order": "S.I. n/yyyy", "from": "yyyy-mm-dd", "looked": today} for the newest fares order listed from the
    bundled order's year to today's, or None when a page cannot be fetched or read."""
    try:
        found = []
        for year in range(_year(bundled_order["id"]), today.year + 1):
            try:
                page = fetch(LIST.format(year=year))
            except urllib.error.HTTPError as e:
                if e.code == 404 and year == today.year:  # early January: the new year's list is not up yet (R3)
                    continue
                raise
            found += [(int(y), int(n)) for y, n, title in LINK.findall(page) if FARES.match(title)]
        year, n = max(found)  # empty raises: the bundled order is in its own year's list, so none means a new page shape
        order = f"S.I. {n}/{year}"
        m = START.search(re.sub(r"\s+", " ", html.unescape(fetch(PRINT.format(year=year, n=n)))))
        if not m:  # the order Kerb carries: its page changed shape. A newer one: still say it exists (R4)
            return None if order == bundled_order["id"] else {"order": order, "from": None, "looked": today.isoformat()}
        start = dt.date(int(m.group(3)), MONTHS[m.group(2)], int(m.group(1)))
        return {"order": order, "from": start.isoformat(), "looked": today.isoformat()}
    except Exception:  # noqa: BLE001  a reading Kerb cannot trust is no reading (the gate reports a week of them)
        return None


def observe_tolls(fetch, today):
    """{"years": {toll id: the newest year TII's statutory notices page has a charge notice for}, "looked": today}, or
    None when the page cannot be fetched or names no notice for a toll in NOTICE (a new page shape)."""
    try:
        text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", fetch(TOLLS))))
        return {"years": {tid: max(int(y) for y in rx.findall(text)) for tid, rx in NOTICE.items()},  # none raises
                "looked": today.isoformat()}
    except Exception:  # noqa: BLE001  a reading Kerb cannot trust is no reading (the gate says so when it matters)
        return None


def observe_slots(fetch, carried, today):
    """{"newer": the newest slot table uploaded after `carried` (the address of the one Kerb carries) as {"title",
    "date", "url"}, or None; "looked": today}, or None when the list cannot be fetched or read, or does not hold
    `carried`, so nothing can be said to be newer."""
    try:
        ups = [{"title": html.unescape(u["title"]["rendered"]), "date": u["date"][:10], "url": u["source_url"]}
               for u in json.loads(fetch(SLOTS)) if SLOT_TITLE.search(html.unescape(u["title"]["rendered"]))]
        mine = next(u for u in ups if u["url"] == carried)  # none raises
        newer = [u for u in ups if u["date"] > mine["date"]]
        return {"newer": max(newer, key=lambda u: u["date"]) if newer else None, "looked": today.isoformat()}
    except Exception:  # noqa: BLE001
        return None


def _seen(reading, today):
    """None when `reading` is fresh enough to act on, else how it reads in a problem."""
    if not reading:
        return "never read"
    return None if (today - dt.date.fromisoformat(reading["looked"])).days <= STALE_DAYS else f"last read {reading['looked']}"


def ahead(meta, tariffs, today, ferries_to=None):
    """(problems, notes) for the tolls and ferries over the next AHEAD_DAYS days (K2). `ferries_to` is the last day
    the bundle's slot times cover (triggers.json); None skips the ferries."""
    problems, notes = [], []
    horizon = [today + dt.timedelta(days=i) for i in range(AHEAD_DAYS + 1)]
    r = meta.get("tolls")
    for tid in dict.fromkeys(t["id"] for t in tariffs["tolls"]):
        rows = [t for t in tariffs["tolls"] if t["id"] == tid]
        gap = next((d for d in horizon if not any(t["from"] <= d.isoformat() <= t["to"] for t in rows)), None)
        if gap is None:
            continue
        if gap == today:  # a gap already open is dated from its first day, so its age counts (K2 review 1)
            ended = [dt.date.fromisoformat(t["to"]) for t in rows if t["to"] < today.isoformat()]
            gap = max(ended) + dt.timedelta(days=1) if ended else today
        name, seen = rows[0]["name"], _seen(r, today)
        if seen:
            problems.append(f"no toll price for {gap} for {name}, and TII's notices were {seen}: check "
                            "tools/fare/check_order.py against its statutory notices page")
        elif tid not in r["years"]:
            problems.append(f"no toll price for {gap} for {name}, and check_order.py finds no notice for it on TII's page: "
                            "add its title to NOTICE")
        elif r["years"][tid] >= gap.year:
            problems.append(f"no toll price for {gap} for {name}, and TII has published its {gap.year} notice: add it to "
                            "tools/fare/build_tariffs.py")
        elif (today - gap).days > GRACE_DAYS:
            problems.append(f"no toll price since {gap} for {name}, and TII's page still names no {gap.year} notice "
                            f"check_order.py can read, {(today - gap).days} days on: look at its statutory notices page by "
                            "hand; if the notice is there under another title, fix NOTICE")
        else:
            notes.append(f"TII has not published its {gap.year} {name} notice (read {r['looked']}): from {gap} the Fare "
                         f"sheet's {name} chip says so, with no price")
    s = meta.get("slots")
    if s and not _seen(s, today) and s["newer"]:
        n = s["newer"]
        problems.append(f"Dublin Port uploaded {n['title']} on {n['date']}, after the slot table Kerb carries: add it as "
                        "data/cache/ferry/ferry-slots-YYYY.txt with its entry in FERRY_TABLES (tools/app/bundle_triggers.py, "
                        "ADR 0019) and deploy; if it is a table Kerb carries uploaded again, update that entry's address")
    elif ferries_to and dt.date.fromisoformat(ferries_to) < horizon[-1]:
        seen, late = _seen(s, today), (today - dt.date.fromisoformat(ferries_to)).days - 1
        if seen:
            problems.append(f"ferry arrivals end {ferries_to}, and Dublin Port's uploads were {seen}: check "
                            "tools/fare/check_order.py against its media list")
        elif late > GRACE_DAYS:
            problems.append(f"ferry arrivals ended {ferries_to}, and Dublin Port's media list still shows no slot table after "
                            f"Kerb's, {late} days on: look at its site by hand; if the table is there under another title, "
                            "fix SLOT_TITLE")
        else:
            notes.append(f"Dublin Port has not uploaded a slot table after the one Kerb carries (read {s['looked']}): "
                         f"ferry arrivals end {ferries_to}, and Tonight says why")
    return problems, notes


def gate(meta, tariffs, today, ferries_to=None):
    """What needs a full deploy, one plain line each (empty when nothing does)."""
    out = []
    f = meta.get("fares")
    if not f:
        out.append("the fares order has never been read from the Statute Book: check tools/fare/check_order.py against its pages")
    else:
        carried = {o["id"]: o["from"] for o in tariffs["orders"]}
        if f["order"] in carried and f["from"] != carried[f["order"]]:  # plan decision 2: a misread, or a corrected order
            out.append(f"the Statute Book gives {f['order']} from {f['from']}, and Kerb carries it from {carried[f['order']]}: "
                       "check its article 2 against tools/fare/build_tariffs.py and tools/fare/check_order.py")
        elif f["order"] not in carried and f["from"]:
            out.append(f"the Statute Book has {f['order']}, in operation from {f['from']}, and Kerb does not carry it: from that "
                       "day the Fare sheet prices nothing. Add it to tools/fare/build_tariffs.py")
        elif f["order"] not in carried:
            out.append(f"the Statute Book has {f['order']}, whose start date Kerb could not read, and Kerb does not carry it: "
                       "the Fare sheet keeps pricing on the old order. Read its article 2 and add it to tools/fare/build_tariffs.py")
        age = (today - dt.date.fromisoformat(f["looked"])).days
        if age > STALE_DAYS:
            out.append(f"the fares order was last read {f['looked']}, {age} days ago: check tools/fare/check_order.py "
                       "against the Statute Book's pages")
    return out + ahead(meta, tariffs, today, ferries_to)[0]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gate", required=True, metavar="SITE", help="a staged or published site: reads data/meta.json and data/tariffs.json")
    ap.add_argument("--date", required=True, help="today (Dublin)")
    a = ap.parse_args()
    with open(os.path.join(a.gate, "data", "meta.json"), encoding="utf-8") as fh:
        meta = json.load(fh)
    with open(os.path.join(a.gate, "data", "tariffs.json"), encoding="utf-8") as fh:
        tariffs = json.load(fh)
    with open(os.path.join(a.gate, "data", "triggers.json"), encoding="utf-8") as fh:
        ferries_to = json.load(fh)["ferries_to"]
    today = dt.date.fromisoformat(a.date)
    for n in ahead(meta, tariffs, today, ferries_to)[1]:
        print(f"::notice::Nothing to deploy yet: {n}")
    found = gate(meta, tariffs, today, ferries_to)
    for p in found:
        print(f"::error::Needs a full deploy (docs/decisions/0032-fare-meter-c12.md): {p}")
    if found:
        sys.exit(1)
    print(f"Fares order {meta['fares']['order']} read {meta['fares']['looked']}; nothing needs a full deploy.")


if __name__ == "__main__":
    main()
