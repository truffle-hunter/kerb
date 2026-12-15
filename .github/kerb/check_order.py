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

Gate, run as the refresh's last step, after publishing (tools/pages/refresh.yml):
  python -I check_order.py --gate SITE --date YYYY-MM-DD
It prints one ::error:: line per problem and exits 1: a fares order Kerb does not carry, the order it carries read
with another start date, a toll with no price for today, or no reading for STALE_DAYS days.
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


def gate(meta, tariffs, today):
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
    day = today.isoformat()
    for tid in dict.fromkeys(t["id"] for t in tariffs["tolls"]):
        rows = [t for t in tariffs["tolls"] if t["id"] == tid]
        if not any(t["from"] <= day <= t["to"] for t in rows):
            name = rows[0]["name"]
            out.append(f"no toll price for {day} for {name}: the Fare sheet's {name} chip says its toll is not loaded. "
                       "Add the TII notice to tools/fare/build_tariffs.py")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--gate", required=True, metavar="SITE", help="a staged or published site: reads data/meta.json and data/tariffs.json")
    ap.add_argument("--date", required=True, help="today (Dublin)")
    a = ap.parse_args()
    with open(os.path.join(a.gate, "data", "meta.json"), encoding="utf-8") as fh:
        meta = json.load(fh)
    with open(os.path.join(a.gate, "data", "tariffs.json"), encoding="utf-8") as fh:
        tariffs = json.load(fh)
    found = gate(meta, tariffs, dt.date.fromisoformat(a.date))
    for p in found:
        print(f"::error::Needs a full deploy (docs/decisions/0032-fare-meter-c12.md): {p}")
    if found:
        sys.exit(1)
    print(f"Fares order {meta['fares']['order']} read {meta['fares']['looked']}; tolls priced for today.")


if __name__ == "__main__":
    main()
