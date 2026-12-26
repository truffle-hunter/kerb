#!/usr/bin/env python3
"""Deterministic events re-check (ADR 0019 decision 4): no judgement step, so it can run unattended.

- Confirm: a row dated today or later whose date and start time are on its own source page gets `retrieved` = today.
  At 3Arena, where one page lists many acts, the act's name must match too. A page entry without a start time
  (RDS fairs) never confirms anything.
- Add (3Arena only): acts on the 3Arena page within 6 weeks with no row on that night, at most 10 a run, under the
  curated rule (time published = doors; end 23:00, a guess; the same note). Only while the gate is open: today's page
  must show every listed 3Arena row from today on (at least one), and every date line on it must have been read
  (ADR 0025 check d: an unread line closes the gate and goes to a hand session), so a parser that misreads the page
  adds nothing. Doors outside 18:00-19:00, the only doors the 23:00 end has evidence for, are refused (check e).
- A row whose source is not a venue listing is never fetched: it is listed as not checkable unattended (ADR 0025 §6).
- Fails closed: a page that can't be fetched or gives no dated entries confirms and adds nothing.
- Never deletes a row or changes its date, time, venue, label or end.

The venues it reads are one registry, `LISTINGS` (ADR 0025 §5): for each venue the listing page, its reader, how a
confirm matches the act's name, and the add rule or none. A later venue is a registry entry, a reader, a saved page and
an expected file (tests/py/test_events_reproduce.py); `recheck()` itself names no venue.

The parser reads only the venue listing formats seen on 2026-12-05 (tests/py/fixtures/events-2026-12-05):
- 3Arena: the act's name, then lines "Sat 05 Dec 2026 – 6:30pm", which may end "[Sold Out]" or "[Limited
  Availability]" (seen 2026-12-22). Any other tag, such as a cancellation, leaves the line unread for a person.
- Aviva: "5 Dec 2026" (or "5 Feb" with the year in the next text), then the name, then "Sat 17:00" / "Kick Off: 20:10".
- RDS: the name, then "Wednesday December 2 – Sunday December 6 2026" or "Saturday March 20 2027" (no hours).
A printed weekday that doesn't match its date (the RDS page's "Sunday January 3 2026") rejects the date, and so do
ranges that end before they start or last over 31 days. Page chrome like "05/12/2026 - 10/06/2028" is never read.

Run: python3 -I recheck_events.py --csv IN --out OUT --pages DIR --date D --summary OUT.md [--hand HAND.txt] [--fetch]
  --fetch downloads the pages into DIR (pages.json maps each URL to its file); without it DIR is read as saved.
"""
import argparse
import collections
import csv
import datetime as dt
import html.parser
import io
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from typing import Callable, NamedTuple, Optional
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import validate_events as V  # noqa: E402

ARENA_NOTE = "time published is doors; end assumed 23:00 (one setlist.fm example: 3Arena show on 1 Nov 2026 ended 23:15)"
ARENA_END = "23:00"
ADD_WINDOW_DAYS = 42
HAND_DAYS = 14  # a timed event missing from the list this close turns the unattended run red (final review finding 1)
MAX_RANGE_DAYS = 31
UA = "kerb-events/1.0"
GATE_SHUT = "not added: the add gate is closed"

M3 = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec"
MF = "January|February|March|April|May|June|July|August|September|October|November|December"
W3 = "Mon|Tue|Wed|Thu|Fri|Sat|Sun"
WF = "Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday"
DASH = r" ?[–—-] ?"
ARENA_DT = re.compile(rf"(?P<wd>{W3}) (?P<d>\d{{1,2}}) (?P<m>{M3}) (?P<y>\d{{4}}){DASH}"
                      rf"(?P<h>\d{{1,2}})(?::(?P<mi>\d\d))? ?(?P<ap>am|pm)"
                      r"(?: \[(?:Sold Out|Limited Availability)\])?", re.I)  # still on; any other tag stays unread
DAY_MON_YEAR = re.compile(rf"(?P<d>\d{{1,2}}) (?P<m>{MF}|{M3}) (?P<y>\d{{4}})")
DAY_MON = re.compile(rf"(?P<d>\d{{1,2}}) (?P<m>{MF}|{M3})")
YEAR = re.compile(r"\d{4}")
AVIVA_TIME = (re.compile(rf"(?P<wd>{W3}) (?P<h>\d{{1,2}}):(?P<mi>\d\d)"),
              re.compile(r"Kick ?Off:? (?P<h>\d{1,2}):(?P<mi>\d\d)", re.I),
              re.compile(r"Doors:? (?P<h>\d{1,2}):(?P<mi>\d\d) ?(?P<ap>AM|PM)?", re.I))
RDS_RANGE = re.compile(rf"(?P<wd1>{WF}) (?P<m1>{MF}) (?P<d1>\d{{1,2}}){DASH}(?P<wd2>{WF}) (?P<m2>{MF}) (?P<d2>\d{{1,2}}) "
                       rf"(?P<y>\d{{4}})")
RDS_ONE = re.compile(rf"(?P<wd>{WF}) (?P<m>{MF}) (?P<d>\d{{1,2}}) (?P<y>\d{{4}})")
DATEY = re.compile(rf"\b({MF}|{M3})\b.*\b20\d\d\b|\b20\d\d\b.*\b({MF}|{M3})\b")
TEXT_TAGS = {"li", "span", "strong", "p", "b", "em", "td", "div"}


class _Nodes(html.parser.HTMLParser):
    """The page's text nodes in order, as (innermost tag, whitespace-collapsed text); scripts and styles skipped."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.stack, self.skip = [], [], 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript", "svg"):
            self.skip += 1
        if tag not in ("br", "img", "hr", "meta", "link", "input"):
            self.stack.append(tag)

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript", "svg") and self.skip:
            self.skip -= 1
        if tag in self.stack:
            while self.stack and self.stack.pop() != tag:
                pass

    def handle_data(self, data):
        text = " ".join(data.split())
        if text and not self.skip:
            self.out.append((self.stack[-1] if self.stack else "", text))


def _nodes(html_text):
    p = _Nodes()
    p.feed(html_text)
    p.close()
    return p.out


def _month(name):
    return [m.lower() for m in M3.split("|")].index(name[:3].lower()) + 1


def _date(y, m, d, wd=None):
    """(date, None), or (None, why) for an impossible date or a printed weekday that doesn't match it."""
    try:
        day = dt.date(int(y), _month(m), int(d))
    except ValueError:
        return None, "no such date"
    if wd and day.strftime("%a").lower() != wd[:3].lower():
        return None, f"printed as {wd}, but {day} is a {day:%A}"
    return day, None


def _hm(h, mi, ap=None):
    h, mi = int(h), int(mi or 0)
    if ap:
        h = h % 12 + (12 if ap.lower() == "pm" else 0)
    return f"{h:02d}:{mi:02d}" if h < 24 and mi < 60 else None


def _entry(day, start, name):
    return {"date": day.isoformat(), "start": start, "name": name}


def _arena(nodes, entries, rejects):
    name = None
    for tag, text in nodes:
        m = ARENA_DT.fullmatch(text)
        if not m:
            # Only a plain <li> name names the dates after it; any other text (a linked name, a name that reads
            # like a date, page chrome) clears it, so an unnamed date is rejected, never given the act before it.
            name = text.rstrip(": ").strip() if tag == "li" and not DATEY.search(text) else None
            if name is None and tag in TEXT_TAGS and DATEY.search(text):
                rejects.append(f"{text}: not read as a date")
            continue
        day, why = _date(m["y"], m["m"], m["d"], m["wd"])
        start = _hm(m["h"], m["mi"], m["ap"])
        if why or not start:
            rejects.append(f"{text}: {why or 'no such time'}")
        elif not name:
            rejects.append(f"{text}: no act name before it")
        else:
            entries.append(dict(_entry(day, start, name), line=text))  # check d counts each date line read


def _aviva(nodes, entries, rejects):
    i = 0
    while i < len(nodes):
        tag, text = nodes[i]
        m, nxt = DAY_MON_YEAR.fullmatch(text), i + 1
        if m:
            y, mon, d = m["y"], m["m"], m["d"]
        else:
            m = DAY_MON.fullmatch(text)
            if not (m and i + 1 < len(nodes) and YEAR.fullmatch(nodes[i + 1][1])):
                if tag in TEXT_TAGS and DATEY.search(text):
                    rejects.append(f"{text}: not read as a date")
                i += 1
                continue
            y, mon, d, nxt = nodes[i + 1][1], m["m"], m["d"], i + 2
        day, why = _date(y, mon, d)
        if why or nxt >= len(nodes):
            rejects.append(f"{text}: {why or 'no event name after it'}")
            i = nxt
            continue
        name, start, after = nodes[nxt][1], None, nxt + 1
        if after < len(nodes):
            for pat in AVIVA_TIME:
                t = pat.fullmatch(nodes[after][1])
                if t:
                    wd = t.groupdict().get("wd")
                    if wd and day.strftime("%a").lower() != wd.lower():
                        rejects.append(f"{nodes[after][1]}: printed as {wd}, but {day} is a {day:%A}")
                    else:
                        start = _hm(t["h"], t["mi"], t.groupdict().get("ap"))
                    after += 1
                    break
        entries.append(_entry(day, start, name))
        i = after


def _rds(nodes, entries, rejects):
    name = ""
    for tag, text in nodes:
        m = RDS_RANGE.fullmatch(text)
        if m:
            a, wa = _date(m["y"], m["m1"], m["d1"], m["wd1"])
            b, wb = _date(m["y"], m["m2"], m["d2"], m["wd2"])
            if wa or wb:
                rejects.append(f"{text}: {wa or wb}")
            elif b < a:
                rejects.append(f"{text}: ends before it starts")
            elif (b - a).days >= MAX_RANGE_DAYS:
                rejects.append(f"{text}: longer than {MAX_RANGE_DAYS} days")
            else:
                entries.extend(_entry(a + dt.timedelta(days=k), None, name) for k in range((b - a).days + 1))
            continue
        m = RDS_ONE.fullmatch(text)
        if m:
            day, why = _date(m["y"], m["m"], m["d"], m["wd"])
            if why:
                rejects.append(f"{text}: {why}")
            else:
                entries.append(_entry(day, None, name))
            continue
        if tag == "strong" and not YEAR.fullmatch(text):
            name = text


def parse_page(html_text, venue):
    """The page's dated entries [{date, start|None, name}] and the date-like text it refused, with reasons."""
    entries, rejects = [], []
    LISTINGS[venue].read(_nodes(html_text or ""), entries, rejects)
    return entries, rejects


def _norm(s):
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def _act(label):
    return label[:-len(" (3Arena)")] if label.endswith(" (3Arena)") else label


def _on_page(row, entries):
    """The row's date and start are on the page; at a venue whose listing names acts, under the row's act name too."""
    act = LISTINGS[row["venue"]].act if row["venue"] in LISTINGS else None
    return any(e["date"] == row["date"] and e["start"] == row["start_local"]
               and (act is None or _norm(e["name"]) == _norm(act(row["label"])))
               for e in entries or [])


def pages_for(rows, today):
    """The venue listing pages, and only those (ADR 0025 §6): a row whose source is another page is listed as not
    checkable unattended, never read with a reader made for a listing. `rows` and `today` are kept for callers."""
    return sorted(L.url for L in LISTINGS.values())


def _cut(text, most=80):
    return text if len(text) <= most else text[:most - 1] + "…"


def fetch(urls, opener=urllib.request.urlopen, retries=2, pause=5):
    """{url: page text | None}. Only https pages on the validator's allowed hosts are fetched, and only if they stay there."""
    out = {}
    for url in urls:
        out[url] = None
        p = urllib.parse.urlparse(url)
        if p.scheme != "https" or p.hostname not in V.HOSTS:
            continue
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        for attempt in range(retries + 1):
            try:
                with opener(req, timeout=30) as res:
                    if urllib.parse.urlparse(res.geturl()).hostname in V.HOSTS:
                        out[url] = res.read().decode("utf-8", errors="replace")
                break
            except Exception:  # noqa: BLE001  (a failed page fails closed; the summary names it)
                if attempt < retries:
                    time.sleep(pause)
    return out


def _arena_row(day, start, name, today, fieldnames):
    lon, lat = V.VENUES["3arena"]
    row = {"id": f"3arena-{day}-{start.replace(':', '')}", "venue": "3arena", "venue_lon": str(lon), "venue_lat": str(lat),
           "label": f"{name} (3Arena)", "date": day, "start_local": start, "end_local": ARENA_END, "end_basis": "guess",
           "source": LISTINGS["3arena"].url, "retrieved": today, "notes": ARENA_NOTE}
    return {k: row.get(k, "") for k in fieldnames}


class Listing(NamedTuple):
    """A venue listing page the re-check reads (ADR 0025 §5). A venue with an add rule also gives `starts`, the doors
    its end rule has evidence for (check e), and `shape`, a pattern that finds each of the page's date lines (check d)."""
    name: str  # as the gate and the label suffix say it
    url: str  # the Transport for Ireland listing page
    read: Callable  # reader(nodes, entries, rejects)
    act: Optional[Callable]  # label -> the act name a confirm must find on the page; None: date and start only
    add: Optional[Callable]  # the curated rule, (day, start, name, today, fieldnames) -> row; None: added by hand only
    starts: Optional[tuple]  # (first, last) doors, "HH:MM", inclusive
    shape: Optional[re.Pattern]
    not_added: str  # why the run lists, not adds, this venue's events


SHAPE_3ARENA = re.compile(rf"\b(?:{W3})[a-z]* \d{{1,2}} (?:{M3})[a-z]* \d{{4}}", re.I)
LISTINGS = {
    "3arena": Listing("3Arena", "https://www.transportforireland.ie/events/3-arena-dublin-2026-27-concerts-comedy-sport/",
                      _arena, _act, _arena_row, ("18:00", "19:00"), SHAPE_3ARENA, ""),
    "aviva": Listing("Aviva", "https://www.transportforireland.ie/events/2026-events-at-the-aviva-stadium/",
                     _aviva, None, None, None, None, "Aviva rows are added by hand (the end depends on the sport)"),
    "rds": Listing("RDS", "https://www.transportforireland.ie/events/2026-events-at-the-rds/",
                   _rds, None, None, None, None, "RDS rows are added by hand (no hours published)"),
}


def unread(html_text, venue, entries):
    """Check d (ADR 0025 §2d): the text of each date line the venue's `shape` finds on the page that gave no entry, in
    page order. Empty for a venue without a shape (no add rule)."""
    shape = LISTINGS[venue].shape
    if shape is None:
        return []
    left = collections.Counter(e.get("line") for e in entries)
    out = []
    for _, text in _nodes(html_text or ""):
        if shape.search(text):
            if left[text]:
                left[text] -= 1
            else:
                out.append(text)
    return out


def candidate(venue, entry, today, fieldnames):
    """(row, None) for the row a page entry {date, start, name} would add, or (None, why) (ADR 0025 §2e): the venue has
    no add rule, the validator refuses the row, or its doors are outside the range the venue's end rule has evidence
    for. The validator speaks first."""
    L = LISTINGS[venue]
    if not L.add:
        return None, L.not_added
    row = L.add(entry["date"], entry["start"], entry["name"], today.isoformat(), fieldnames)
    found = V._row_problems(row, today, is_new=True)
    if found:
        return None, "; ".join(found)
    lo, hi = L.starts
    if not lo <= entry["start"] <= hi:
        return None, f"doors at {entry['start']}: the {row['end_local']} end has evidence only for doors {lo}–{hi}"
    return row, None


def recheck(rows, pages, today):
    """Result {rows, confirmed, added, unconfirmed, uncheckable, unlisted: [(venue, date, name, reason)], failed_pages,
    add_gate, rejects: {url: [text]}, hand: [reason]}. `pages` maps URL to page text, or None when it couldn't be fetched.
    `hand` lists what only a hand session can fix; the unattended run publishes, then goes red while it is not empty:
    a page that gave no events, a date line on a venue page with an add rule that was not read (check d), a closed add
    gate that kept a 3Arena act out, a timed event on a venue page but not in the list within HAND_DAYS, and a list
    with no event from today on. (RDS fairs publish no hours: summary only.)"""
    today_s, venues = today.isoformat(), {L.url: v for v, L in LISTINGS.items()}
    fieldnames = list(rows[0]) if rows else ["id", "venue", "venue_lon", "venue_lat", "label", "date", "start_local",
                                             "end_local", "end_basis", "source", "retrieved", "notes"]
    parsed, failed, rejects = {}, [], {}
    for url in sorted(pages):
        venue = venues.get(url)
        entries, rejects[url] = parse_page(pages[url], venue) if pages[url] is not None and venue else ([], [])
        if entries:
            parsed[url] = entries
        else:
            failed.append(url)
    out, confirmed, unconfirmed = [], [], []
    for r in rows:
        r = dict(r)
        if r["date"] >= today_s:
            if _on_page(r, parsed.get(r["source"])):
                r["retrieved"] = today_s
                confirmed.append(r["id"])
            else:
                unconfirmed.append(r["id"])
        out.append(r)

    uncheckable = [r["id"] for r in rows if r["date"] >= today_s and r["source"] not in venues]
    gates, unread_lines = {}, {}  # one per venue with an add rule
    for venue, L in LISTINGS.items():
        if not L.add:
            continue
        known = [r for r in rows if r["venue"] == venue and r["date"] >= today_s]
        missing = [r["id"] for r in known if r["id"] not in confirmed]
        unread_lines[venue] = unread(pages[L.url], venue, parsed[L.url]) if L.url in parsed else []
        n = len(unread_lines[venue])
        if L.url not in parsed:
            gates[venue] = f"closed: the {L.name} page gave no events ({L.url})"
        elif n == 1:
            gates[venue] = f"closed: 1 date line on today's {L.name} page was not read"
        elif n:
            gates[venue] = f"closed: {n} date lines on today's {L.name} page were not read"
        elif not known:
            gates[venue] = f"closed: no listed {L.name} row from today on to reproduce, so a misread page can't be ruled out"
        elif missing:
            gates[venue] = f"closed: {', '.join(missing)} not on today's {L.name} page"
        else:
            gates[venue] = f"open: all {len(known)} listed {L.name} rows from today on are on today's page"

    last = (today + dt.timedelta(days=ADD_WINDOW_DAYS)).isoformat()
    soon = (today + dt.timedelta(days=HAND_DAYS)).isoformat()
    added, unlisted = [], []
    hand = [f"{url}: the page gave no events, so none of its rows were confirmed" for url in failed]
    hand += [f"{venue}: date line '{_cut(t)}' on the venue page was not read (save the page as a dated fixture before "
             f"changing the reader)" for venue, lines in unread_lines.items() for t in lines]
    for url, entries in sorted(parsed.items()):
        venue = venues[url]
        for d, s, n in sorted({(e["date"], e["start"] or "", e["name"]) for e in entries if today_s <= e["date"] <= last}):
            def skip(why):
                unlisted.append((venue, d, n, why))
                if s and (d <= soon or why == GATE_SHUT):
                    hand.append(f"{venue} {d} {s} {n}: on the venue page, not in the list ({why})")
            listed = [r for r in out + added if r["venue"] == venue and r["date"] == d]
            L = LISTINGS[venue]
            if not L.add:
                if not listed:
                    skip(L.not_added)
                continue
            if not s or any(r["start_local"] == s for r in listed):
                continue
            if listed:
                skip(f"listed at {listed[0]['start_local']}; page says {s}")
                continue
            if not gates[venue].startswith("open"):
                skip(GATE_SHUT)
                continue
            row, why = candidate(venue, {"date": d, "start": s, "name": n}, today, fieldnames)
            if why:
                skip(why)
            elif len(added) >= V.MAX_ADDED:
                skip(f"over the {V.MAX_ADDED}-row cap for one run")
            else:
                added.append(row)
    if not any(r["date"] >= today_s for r in out + added):
        hand.append("the events list has no event from today on: every event stand reads unknown")
    return {"rows": out + added, "confirmed": confirmed, "added": [r["id"] for r in added], "unconfirmed": unconfirmed,
            "uncheckable": uncheckable, "unlisted": unlisted, "failed_pages": failed, "add_gate": "; ".join(gates.values()), "rejects": rejects,
            "hand": hand}


def read_csv(blob):
    reader = csv.DictReader(io.StringIO(blob.decode("utf-8"), newline=""))
    return reader.fieldnames, list(reader)


def to_csv_bytes(rows, fieldnames):
    """The events list as it is kept: csv module quoting, CRLF line ends (byte-identical round trip)."""
    buf = io.StringIO(newline="")
    w = csv.DictWriter(buf, fieldnames=fieldnames, lineterminator="\r\n")
    w.writeheader()
    w.writerows(rows)
    return buf.getvalue().encode("utf-8")


def summary(res, today):
    ids = lambda xs: ", ".join(xs) if xs else "none"  # noqa: E731
    lines = [f"# Events re-check {today}", "",
             f"- Pages failed (nothing confirmed or added from them): {ids(res['failed_pages'])}",
             f"- Confirmed: {len(res['confirmed'])} ({ids(res['confirmed'])})",
             f"- Added: {len(res['added'])} ({ids(res['added'])})",
             f"- Add gate: {res['add_gate']}",
             f"- Unconfirmed, dated today or later (they stop counting 14 days after their last check): "
             f"{len(res['unconfirmed'])} ({ids(res['unconfirmed'])})",
             f"- Not checkable unattended (source is not a venue listing the re-check reads; it goes stale 14 days after "
             f"its last hand check): {len(res['uncheckable'])} ({ids(res['uncheckable'])})",
             f"- On a page but not listed, for a hand session: {len(res['unlisted'])}"]
    lines += [f"  - {v} {d} {n}: {why}" for v, d, n, why in res["unlisted"]]
    lines += [f"- Needs a hand session (the run goes red after publishing): {len(res['hand'])}"]
    lines += [f"  - {h}" for h in res["hand"]]
    lines += [f"- Date-like text not read on {u}: {len(r)}" for u, r in sorted(res["rejects"].items()) if r]
    return "\n".join(lines) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", required=True, help="the events list to re-check (never edited)")
    ap.add_argument("--out", required=True, help="where to write the re-checked list")
    ap.add_argument("--pages", required=True, help="folder of pages: written with --fetch, read without")
    ap.add_argument("--date", help="today (Dublin), default the real today")
    ap.add_argument("--summary", help="write a markdown summary here")
    ap.add_argument("--hand", help="write what needs a hand session here, one line each (empty when nothing does)")
    ap.add_argument("--fetch", action="store_true", help="download the pages (allowed hosts only) into --pages")
    a = ap.parse_args()
    today = dt.date.fromisoformat(a.date) if a.date else dt.datetime.now(ZoneInfo("Europe/Dublin")).date()
    with open(a.csv, "rb") as fh:
        fieldnames, rows = read_csv(fh.read())
    if a.fetch:
        os.makedirs(a.pages, exist_ok=True)
        pages, index = fetch(pages_for(rows, today)), {}
        for i, (url, text) in enumerate(sorted(pages.items())):
            index[url] = None if text is None else f"{i:02d}.html"
            if text is not None:
                with open(os.path.join(a.pages, index[url]), "w", encoding="utf-8") as fh:
                    fh.write(text)
        with open(os.path.join(a.pages, "pages.json"), "w", encoding="utf-8") as fh:
            json.dump(index, fh, indent=1, sort_keys=True)
    else:
        with open(os.path.join(a.pages, "pages.json"), encoding="utf-8") as fh:
            index = json.load(fh)
        pages = {}
        for url, name in index.items():
            if name is None:
                pages[url] = None
            else:
                with open(os.path.join(a.pages, name), encoding="utf-8") as fh:
                    pages[url] = fh.read()
    res = recheck(rows, pages, today)
    with open(a.out, "wb") as fh:
        fh.write(to_csv_bytes(res["rows"], fieldnames))
    text = summary(res, today)
    if a.summary:
        with open(a.summary, "w", encoding="utf-8") as fh:
            fh.write(text)
    if a.hand:
        with open(a.hand, "w", encoding="utf-8") as fh:
            fh.write("".join(h + "\n" for h in res["hand"]))
    print(text, end="")


if __name__ == "__main__":
    main()
