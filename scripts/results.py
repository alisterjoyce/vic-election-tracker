#!/usr/bin/env python3
"""Election-night results from the VEC's public results website.

The VEC declined media-feed access; its results website carries the same first-preference and
two-candidate-preferred (2CP) figures at the same update frequency. This script reads those pages
and writes:

  site/data/results.json            every district: candidates' first preferences, 2CP, count progress,
                                    this site's call (see CALL RULE), seat tally against the 45-seat line
  site/data/results_lc.json         every region: group and candidate votes, quota, quotas filled
  site/data/results_2026/<id>.json  each district in the shared vec-contest-v1 format (scripts/results_format.py),
                                    with voting centres, so the seat page's result panel and booth map reuse
                                    the 2022 code; results_2026/index.json drives the home map's Result mode
  site/data/results_2026/_fetch.json  fetch bookkeeping (ETag, Last-Modified, page hash), not shown anywhere

Page addresses come from scripts/results_urls.json (the URL map): the 2026 profile's base is filled in once
the VEC publishes its 2026 pages. The 2022 profile points at the final 2022 pages and is the test stand-in.

Politeness: one request a second, a descriptive User-Agent, conditional requests (If-None-Match /
If-Modified-Since) where the server offers validators (the VEC currently sends neither, with
"Cache-Control: no-store"), and a district's two voting-centre pages are fetched only when its main page
changed. Tolerance: a page that fails or doesn't parse is logged and skipped; the district keeps its
previous figures and the run carries on. The script exits 0 unless the configuration itself is unusable.

CALL RULE (this site's projection, not the VEC's): a seat is "called" when the leader's 2CP margin in votes
exceeds the estimated uncounted vote plus a safety buffer, i.e. the trailing candidate couldn't catch up
even with every remaining vote. Uncounted = enrolment x the district's 2022 turnout (TURNOUT_DEFAULT if
unknown) - votes counted, or, if larger, the early and postal votes the VEC says were cast before election day
(early_votes.json, by district) that aren't in the count yet. Buffer = max(CALL_BUFFER_MIN votes, CALL_BUFFER_PCT % of enrolment), for rechecks
and the chance the VEC's indicative 2CP pair is the wrong pair. A seat the VEC has declared (an elected
member shown) is "called" by the VEC. With votes but no call: "leading". No votes yet: "undecided".

Usage:
    python scripts/results.py                         # the active profile (2026), writing site/data
    python scripts/results.py --profile 2022 --data-dir <copy of site/data>   # test against the 2022 pages
    python scripts/results.py --check-urls            # does every page in the URL map answer?
    python scripts/results.py --selftest-samples "<VEC samples folder>" --data-dir <data written by a test run>
"""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import re
import sys
import tempfile
import time
import unicodedata
import urllib.robotparser
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from zoneinfo import ZoneInfo

import lxml.html
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from results_format import FORMAT, VOTE_TYPES, party_code  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DATA_DIR = ROOT / "site" / "data"
CONFIG = Path(__file__).with_name("results_urls.json")
MELBOURNE = ZoneInfo("Australia/Melbourne")
USER_AGENT = ("vic-election-tracker/1.0 (election-night results from the VEC's public results pages, every 5 minutes, "
              "one request a second; +https://alisterjoyce.github.io/vic-election-tracker/)")
DELAY = 1.0           # seconds between requests (one at a time)
MANY_GAP = 0.25       # seconds between request starts when fetching in parallel (get_many: at most 4 in flight)
TIMEOUT = 30
SEATS, MAJORITY = 88, 45
REGION_POSITIONS = 5
CALL_BUFFER_PCT = 1.0     # % of enrolment
CALL_BUFFER_MIN = 250     # votes
# "In doubt" (this site's assessment): a seat not yet won where the trailing candidate would need to do no more than
# DOUBT_POINTS better on the votes still to come than on the two-candidate count so far; or led on first preferences
# only; or where the VEC's two-candidate pair may be the wrong pair (a third candidate within FINAL_TWO_POINTS of it).
DOUBT_POINTS = 10.0
FINAL_TWO_POINTS = 2.0
FAST_BOOTHS = 12          # fast pass: read the booth pages too when no more than this many seats changed
MAX_SNAPSHOTS = 96        # results_history.json: snapshots kept per seat (the oldest thinned out first)
VEC_ROOT = "https://www.vec.vic.gov.au/"
MEDIA_PAGE = VEC_ROOT + "about-us/media/media-releases"   # the VEC's media releases (robots.txt allows /about-us/)
ELECTION_DAY = "2026-11-28"
TURNOUT_DEFAULT = 0.89    # share of enrolment expected to vote, when the 2022 figure isn't available
BLOCS = {"LIB": "LNP", "NAT": "LNP", "LNP": "LNP", "ALP": "ALP", "GRN": "GRN", "ONP": "ONP"}
# Row labels on the voting-centre pages -> media-feed vote types
TYPE_ROWS = {"ordinary votes total": "Ordinary", "early votes total": "Early", "early votes": "Early",
             "absent votes": "Absent", "marked as voted votes": "MarkedAsVoted", "postal votes": "Postal",
             "provisional votes": "Provisional", "mobile voting": "MobileVotingEarly"}
# Rows that are neither a place nor a vote type: "Other early votes" (the current template, e.g. the 2026 Nepean
# by-election's 2CP page) is the early votes not shown by centre, already inside "Early votes total".
NOT_PLACES = {"other early votes"}
# Section headings (rows with no figures) -> the kind of place listed under them
SECTION_ROWS = {"ordinary votes": "ordinary", "voting centres": "ordinary", "early votes": "early",
                "early voting centres": "early", "declaration votes": "declaration"}
# 2022 pages: "Total enrolment as at close of rolls: 49,984"; the current template (2025-26 by-elections): "Total enrolled voters: 50,910"
ENROLMENT_RE = r"Total enrol(?:ment|led voters)[^:\d]{0,40}:\s*([\d,]+)"

log = logging.getLogger("results")

RESULTS_SCHEMA = {
    "description": ("2026 Legislative Assembly results from the VEC's public results website, read every 5 minutes on "
                    "election night by scripts/results.py. 'Called' is this site's projection (see call_rule), not the VEC's; "
                    "a seat the VEC has declared is called by the VEC. Source: Victorian Electoral Commission."),
    "fields": {
        "source": "{name, url}: the VEC results pages this was read from",
        "profile": "Which URL-map profile produced it ('2026'; '2022' only in tests)",
        "counting_starts": "When counting begins (ISO, Melbourne time)",
        "updated": "When this file last changed (UTC)",
        "vec_updated": "The latest 'last updated' time shown on any VEC page read (raw text as published)",
        "call_rule": "{buffer_pct_of_enrolment, buffer_min_votes, turnout_default, text}",
        "tally": ("{called: {bloc: seats}, leading: {bloc: seats}, undecided, counted_seats, majority, assessed {bloc: {declared, won, "
                  "leading, in_doubt, recount}}, counts {declared, won, leading, in_doubt, recount, changed_hands}}; blocs ALP, LNP, GRN, ONP, OTH"),
        "districts": ("{district id: {name, url, vec_updated, fetched, enrolment, formal, informal, total, counted_pct (of enrolment), "
                      "centres_counted, centres_total, declared, elected {name, party}, candidates [{id, name, party, party_name, votes, pct}], "
                      "tcp [{id, name, party, votes, pct}] or null, tcp_basis (2cp | distribution), leader {id, name, party, basis}, "
                      "margin_votes, uncounted_estimate, status (called | leading | undecided), called_by (vec | site | null), "
                      "holder (party before the election), changes_hands, swing_2cp (leader's 2CP change since 2022, same pair only), "
                      "declaration_votes {early_cast, postal_returned, postal_applications, as_of (the VEC's pre-election figures, early_votes.json), "
                      "early_counted, postal_counted (formal first preferences of those types so far), outstanding} or null "
                      "when the VEC published no district figures, "
                      "assessment (this site's, see call_rule: declared | won | leading | in_doubt | recount | none), doubt_reason "
                      "(close | first_preferences | final_two | null), trail_needs_pct (share of the votes that could still move the "
                      "margin the trailing candidate would need), tcp_counted, tcp_pending (formal votes not yet in the 2CP count), "
                      "to_count {total (votes still to come, the estimate above), postal (returned, not counted), early (cast, not "
                      "counted), other (absent, provisional, late postal and the rest: estimate), postal_not_returned (applied for, "
                      "not returned by election day)} or null, tcp_types {vote type: [votes for tcp[0], votes for tcp[1]]} (as at "
                      "booths_read_at), vec_stage (the page's 'Provisional' / 'Final' results), recount (the VEC's page or a media "
                      "release mentions a recount), recount_source, dop_url (the VEC's distribution of preferences, once linked), "
                      "vec_updated_iso, changed_at (when this seat's figures last changed, UTC), booths_read_at (when its booth "
                      "pages were last read)}"),
        "notices": "VEC media releases from election day that name a recount or a declaration: [{url, date, title, recount [ids], declared [ids]}]",
    },
}
LC_SCHEMA = {
    "description": ("2026 Legislative Council results by region from the VEC's public results website (scripts/results.py). "
                    "Quota = formal votes / (positions + 1) + 1, rounded down, unless the VEC publishes one. Source: Victorian Electoral Commission."),
    "fields": {
        "updated": "When this file last changed (UTC)",
        "regions": ("{region id: {name, url, vec_updated, fetched, enrolment, formal, informal, total, counted_pct, positions, quota, "
                    "quota_source (vec | computed), elected [ballot names, in order of election], declared (all five elected), "
                    "vec_stage, recount, dop_url (the VEC's distribution of preferences, once linked), vec_updated_iso, "
                    "groups [{group, name (null for an unnamed group), party, votes (total), pct, quotas, ticket_votes (above the line), "
                    "candidates [{name, votes}] (empty: the 2026 summary pages give group totals only)}], ungrouped [{name, party, votes, pct, quotas}]}}"),
    },
}


# ---------------------------------------------------------------- small helpers
def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()).strip("-")


def name_key(s: str) -> str:
    return re.sub(r"[^a-z]", "", unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower())


def clean(s) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def num(s):
    s = clean(s).replace(",", "")
    return int(s) if re.fullmatch(r"-?\d+", s) else None


def read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default
    except json.JSONDecodeError as exc:
        log.error("%s is not valid JSON (%s); treating it as missing", path.name, exc)
        return default


def write_json(path: Path, data, compact=False) -> None:
    text = (json.dumps(data, ensure_ascii=False, separators=(",", ":")) if compact
            else json.dumps(data, ensure_ascii=False, indent=2)) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def warn_ci(message: str) -> None:
    if os.environ.get("GITHUB_ACTIONS"):
        print(f"::warning title=results.py::{message}")


def main_el(html: str):
    doc = lxml.html.fromstring(html)
    return (doc.xpath("//main") or doc.xpath("//*[@id='main']") or [doc])[0]


def cells(row) -> list[str]:
    return [clean(c.text_content()) for c in row.xpath("./td|./th")]


def heading_before(el) -> str:
    h = el.xpath("preceding::*[self::h1 or self::h2 or self::h3 or self::h4][1]")
    return clean(h[0].text_content()) if h else ""


# "Last updated: 7:42 pm, Saturday 28 November 2026" (2022) or "Last updated: Sunday, 29 November 2026 20:05:07" (2026: a
# 24-hour time with seconds, after the date)
VEC_TIME = re.compile(r"(?:last updated|results updated|updated|as at)\s*:?\s*"
                      r"((?:\d{1,2}[:.]\d{2}\s*[ap]\.?m\.?,?\s*)?(?:\w+day,?\s*)?\d{1,2}\s+[A-Za-z]+\s+\d{4}"
                      r"(?:,?\s*(?:at\s*)?\d{1,2}[:.]\d{2}(?:[:.]\d{2})?(?:\s*[ap]\.?m\.?)?)?)",
                      re.I)


def vec_updated(text: str):
    """The page's own 'last updated' stamp: (raw text, ISO or None). Final 2022 pages have none."""
    for m in VEC_TIME.finditer(text):
        raw = clean(m.group(1))
        if "close of rolls" in text[max(0, m.start() - 40):m.start() + 5].lower():
            continue
        t = re.search(r"(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([ap])?", raw, re.I)
        d = re.search(r"(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})", raw)
        iso = None
        if d:
            try:
                day = datetime.strptime(f"{d.group(1)} {d.group(2)[:3]} {d.group(3)}", "%d %b %Y")
                if t:
                    hh = int(t.group(1)) % 12 + (12 if t.group(4).lower() == "p" else 0) if t.group(4) else int(t.group(1))
                    day = day.replace(hour=hh, minute=int(t.group(2)), second=int(t.group(3) or 0))
                iso = day.replace(tzinfo=MELBOURNE).isoformat()
            except ValueError:
                pass
        return raw, iso
    return None, None


# ---------------------------------------------------------------- fetching
def page_sha(html: str) -> str:
    """A hash of the page's <main> text without its 'Last updated' stamps: the VEC regenerates every page every few
    minutes with a new stamp, and only a change in the figures should count as a change."""
    return hashlib.sha256(VEC_TIME.sub("", clean(main_el(html).text_content())).encode()).hexdigest()


class Fetcher:
    """One request per DELAY seconds; conditional requests where the server offers validators; a hash of each
    page's <main> text to tell whether it changed when it doesn't."""

    def __init__(self, state: dict):
        self.session = requests.Session()
        self.session.headers["User-Agent"] = USER_AGENT
        self.state = state
        self.last = 0.0
        self.count = 0
        self.robots = {}   # host -> RobotFileParser (None if robots.txt couldn't be read: then allowed, as the VEC's allowed us)

    def _pause(self):
        wait = self.last + DELAY - time.monotonic()
        if wait > 0:
            time.sleep(wait)

    def allowed(self, url: str) -> bool:
        """robots.txt, read once per host per run (checked 26 Nov 2026: www.vec.vic.gov.au disallows /assets/, /sitecore/,
        /*.ashx and the like, not /results/)."""
        parts = urlsplit(url)
        host = f"{parts.scheme}://{parts.netloc}"
        if host not in self.robots:
            self._pause()
            rp = urllib.robotparser.RobotFileParser()
            try:
                resp = self.session.get(host + "/robots.txt", timeout=TIMEOUT)
                rp.parse(resp.text.splitlines() if resp.status_code == 200 else [])
            except requests.RequestException as exc:
                log.warning("robots.txt for %s unreadable (%s); carrying on", host, exc)
                rp = None
            finally:
                self.last = time.monotonic()
                self.count += 1
            self.robots[host] = rp
        rp = self.robots[host]
        return rp is None or rp.can_fetch(USER_AGENT, url)

    def get(self, url: str, conditional=True):
        """(html or None, changed). None with changed=False means 304 Not Modified. Raises on HTTP errors."""
        if not self.allowed(url):
            raise PermissionError(f"robots.txt disallows {url}")
        self._pause()
        st = self.state.get(url, {})
        headers = {}
        if conditional and st.get("etag"):
            headers["If-None-Match"] = st["etag"]
        if conditional and st.get("last_modified"):
            headers["If-Modified-Since"] = st["last_modified"]
        try:
            resp = self.session.get(url, headers=headers, timeout=TIMEOUT)
        finally:
            self.last = time.monotonic()
            self.count += 1
        if resp.status_code == 304:
            return None, False
        resp.raise_for_status()
        html = resp.text
        sha = page_sha(html)
        changed = sha != st.get("sha")
        self.state[url] = {"etag": resp.headers.get("ETag"), "last_modified": resp.headers.get("Last-Modified"),
                           "sha": sha, "fetched": now_iso()}
        return html, changed

    def get_many(self, urls: list, workers: int = 4, conditional=True) -> dict:
        """Fetches urls with at most `workers` requests in flight (never more than 4) and request starts at least
        MANY_GAP seconds apart. {url: (html, changed)} or {url: Exception}. Same validators and hashes as get()."""
        import threading
        from concurrent.futures import ThreadPoolExecutor
        workers = max(1, min(4, workers))
        lock, local = threading.Lock(), threading.local()
        out = {}
        for u in urls:   # robots.txt once per host, before the pool starts
            if not self.allowed(u):
                out[u] = PermissionError(f"robots.txt disallows {u}")
        todo = [u for u in dict.fromkeys(urls) if u not in out]

        def one(url):
            if not hasattr(local, "s"):
                local.s = requests.Session()
                local.s.headers["User-Agent"] = USER_AGENT
            with lock:
                wait = self.last + MANY_GAP - time.monotonic()
                self.last = time.monotonic() + max(0.0, wait)
                st = dict(self.state.get(url, {}))
            if wait > 0:
                time.sleep(wait)
            headers = {}
            if conditional and st.get("etag"):
                headers["If-None-Match"] = st["etag"]
            if conditional and st.get("last_modified"):
                headers["If-Modified-Since"] = st["last_modified"]
            try:
                resp = local.s.get(url, headers=headers, timeout=TIMEOUT)
            except requests.RequestException as exc:
                return url, exc
            finally:
                with lock:
                    self.count += 1
            if resp.status_code == 304:
                return url, (None, False)
            try:
                resp.raise_for_status()
            except requests.HTTPError as exc:
                return url, exc
            html = resp.text
            sha = page_sha(html)
            with lock:
                changed = sha != self.state.get(url, {}).get("sha")
                self.state[url] = {"etag": resp.headers.get("ETag"), "last_modified": resp.headers.get("Last-Modified"),
                                   "sha": sha, "fetched": now_iso()}
            return url, (html, changed)

        with ThreadPoolExecutor(max_workers=workers) as pool:
            for url, r in pool.map(one, todo):
                out[url] = r
        return out


# ---------------------------------------------------------------- page parsers (tolerant: missing parts are None)
def parse_district_page(html: str) -> dict:
    m = main_el(html)
    text = clean(m.text_content())
    h1 = clean((m.xpath(".//h1") or [None])[0].text_content()) if m.xpath(".//h1") else ""
    name = re.sub(r"\s*District results.*$", "", h1, flags=re.I).strip()
    if not name:
        raise ValueError("no 'District results' heading")
    out = {"name": name, "enrolment": None, "formal": None, "informal": None, "total": None, "fp": [], "tcp": None,
           "distribution": None, "elected": None, "centres_counted": None, "centres_total": None}
    for key, pat in [("enrolment", ENROLMENT_RE), ("formal", r"Formal votes:\s*([\d,]+)"),
                     ("informal", r"Informal votes:\s*([\d,]+)"), ("total", r"Total votes:\s*([\d,]+)")]:
        mm = re.search(pat, text, re.I)
        out[key] = num(mm.group(1)) if mm else None
    mm = re.search(r"(\d+)\s+of\s+(\d+)\s+(?:voting centres|polling places|centres)", text, re.I)
    if mm:
        out["centres_counted"], out["centres_total"] = int(mm.group(1)), int(mm.group(2))
    out["vec_updated"], out["vec_updated_iso"] = vec_updated(text)
    out.update(page_status(m, text))
    for t in m.xpath(".//table"):
        head_cells = [clean(th.text_content()).lower() for th in t.xpath(".//thead//th")]
        heads = " | ".join(head_cells)
        section = heading_before(t).lower()
        # Columns by their labels: the 2026 first-preference table is Candidate | Party | 1st pref. votes, its 2CP table
        # Party | Candidate | Preferred votes (2022: Candidate first in both).
        ncol = next((i for i, h in enumerate(head_cells) if "candidate" in h), 0)
        pcol = next((i for i, h in enumerate(head_cells) if "party" in h), 1 if ncol == 0 else 0)
        vcol = next((i for i, h in enumerate(head_cells) if "votes" in h and "%" not in h), 2)
        rows = []
        for r in t.xpath(".//tbody/tr"):
            c = cells(r)
            if len(c) > max(ncol, pcol, vcol) and num(c[vcol]) is not None:
                rows.append({"name": c[ncol], "party_name": c[pcol], "votes": num(c[vcol])})
        if not rows:
            continue
        if "1st pref" in heads or "first pref" in heads:
            out["fp"] = rows
        elif "after distribution" in heads or "distribution" in section:
            out["distribution"] = rows
        elif "2cp" in heads or "two candidate" in section or "two-candidate" in section or "2cp" in section:
            out["tcp"] = rows
    if not out["fp"]:
        raise ValueError("no first-preference table")
    out["elected"] = (elected_from(text, out["fp"]) or [None])[0]
    return out


def elected_from(text: str, rows: list[dict]) -> list[dict]:
    """Elected members, in order, from the text after 'Elected member(s)' (2022) or 'Successful candidate(s)' (2026: until
    the result is known it holds only "The successful candidate's name will display here ..."): every candidate name
    (from the table, or for a region the VEC's nominations) found there, in the order printed. A name alone can't be
    told apart from the party that follows it, so names are matched, not read."""
    m = re.search(r"(?:Elected members?|Successful candidates?)\b(.*?)(?:Votes counted|First preference|$)", text, re.S)
    if not m:
        return []
    key = name_key(m.group(1))
    hits = []
    for r in rows:
        k = name_key(r["name"])
        pos = key.find(k) if len(k) >= 4 else -1
        if pos >= 0:
            hits.append((pos, -len(k), r))
    found, taken = [], []
    for pos, neg, r in sorted(hits, key=lambda h: (h[0], h[1])):
        if any(a <= pos < b for a, b in taken):
            continue   # a shorter name inside one already found
        taken.append((pos, pos - neg))
        found.append(r)
    return [{"name": r["name"], "party_name": r.get("party_name")} for r in found]


def page_status(m, text: str) -> dict:
    """What the top of a district or region page says about the count: the VEC's stage ('Provisional results', later
    'Final results'), whether it mentions a recount, and its link to a distribution of preferences once published."""
    head = text.split("Votes counted")[0]
    stage = re.search(r"\b(Provisional|Final|Declared)\s+results\b", head, re.I)
    dop = next((urljoin(VEC_ROOT, a.get("href").strip()) for a in m.xpath(".//a[@href]")
                if re.search(r"distribution of preferences", clean(a.text_content()), re.I)), None)
    return {"vec_stage": stage.group(1).capitalize() if stage else None,
            "recount": bool(re.search(r"\bre-?count(?:ing|ed)?\b", head, re.I)), "dop_url": dop}


def _head_rows(table) -> list[list[str]]:
    """The header as [names, parties]. 2022 pages have two header rows (names, then parties); the current template
    (2025-26 by-elections) has one, each cell holding the name in an <a> and the party in a <div> under it."""
    trs = table.xpath(".//thead/tr")
    if len(trs) == 1:
        ths = trs[0].xpath("./th|./td")
        if any(th.xpath(".//a") and th.xpath(".//div") for th in ths):
            names, parties = [], []
            for th in ths:
                a = th.xpath(".//a")
                divs = [clean(d.text_content()) for d in th.xpath(".//div") if clean(d.text_content())]
                names.append(clean(a[0].text_content()) if a else clean(th.text_content()))
                parties.append(divs[-1] if divs else "")
            return [names, parties]
    return [cells(r) for r in trs]


def _vote_cols(head_rows):
    """Column index -> (name, party) for candidate columns, plus the informal and total column indexes."""
    names = head_rows[0] if head_rows else []
    parties = head_rows[1] if len(head_rows) > 1 else [""] * len(names)
    width = max(len(names), len(parties))
    names += [""] * (width - len(names))
    parties += [""] * (width - len(parties))
    cand, informal, total = {}, None, None
    for i in range(1, width):
        label = (parties[i] or names[i]).lower()
        if "informal" in label:
            informal = i
        elif "total" in label:
            total = i
        elif re.search(r"mis+-?sort", label):   # "Mis-sorts" (2022), "Miss-sorts" (2026 by-elections)
            continue
        elif names[i]:
            cand[i] = (names[i], parties[i])
    return cand, informal, total


def parse_vc_page(html: str, kind: str) -> dict:
    """First preferences (kind='fp') or 2CP (kind='tcp') by voting centre."""
    m = main_el(html)
    tables = m.xpath(".//table")
    if not tables:
        raise ValueError("no table")
    t = tables[0]
    cand, informal_col, total_col = _vote_cols(_head_rows(t))
    if not cand:
        raise ValueError("no candidate columns")
    order = sorted(cand)
    booths, by_type, section, totals = [], {}, "ordinary", None
    for r in t.xpath(".//tbody/tr"):
        c = cells(r)
        if not c:
            continue
        label, low = c[0], c[0].lower()
        values = {i: num(c[i]) if i < len(c) else None for i in order}
        has_numbers = any(v is not None for v in values.values())
        if low.startswith("percentage") or low in NOT_PLACES:
            continue
        # "Total" (2022), "Total first preference votes", "Total two candidate preferred votes" (current template)
        if low == "total" or (low.startswith("total ") and low.endswith(" votes")):
            if has_numbers:
                totals = {i: v or 0 for i, v in values.items()}
            continue
        if not has_numbers and low in SECTION_ROWS:
            section = SECTION_ROWS[low]
            continue
        if low in TYPE_ROWS:
            if has_numbers:
                by_type[TYPE_ROWS[low]] = {i: v or 0 for i, v in values.items()}
            continue
        if low.endswith(" total") or low.endswith(" votes total"):
            continue
        if section == "declaration":
            continue   # an unlisted declaration-vote type: not a place
        booths.append({"name": label, "classification": "EarlyVotingCentre" if section == "early" else "VotingCentre",
                       "votes": values if has_numbers else None,
                       "informal": num(c[informal_col]) if informal_col is not None and informal_col < len(c) else None,
                       "total": num(c[total_col]) if total_col is not None and total_col < len(c) else None})
    return {"kind": kind, "candidates": [cand[i] for i in order], "cols": order, "booths": booths, "by_type": by_type, "totals": totals}


def parse_region_page(html: str) -> dict:
    m = main_el(html)
    text = clean(m.text_content())
    h1 = clean(m.xpath(".//h1")[0].text_content()) if m.xpath(".//h1") else ""
    name = re.sub(r"\s*Region results.*$", "", h1, flags=re.I).strip()
    if not name:
        raise ValueError("no 'Region results' heading")
    out = {"name": name, "layout": "rows"}
    # "Quota: 12,345" only: the 2026 table's "Indicative quota" column holds each group's quotas (0.70), not the quota.
    for key, pat in [("enrolment", ENROLMENT_RE), ("formal", r"Formal votes:\s*([\d,]+)"),
                     ("informal", r"Informal votes:\s*([\d,]+)"), ("total", r"Total votes:\s*([\d,]+)"),
                     ("quota", r"(?<!indicative )\bQuota\s*:\s*([\d,]+)")]:
        mm = re.search(pat, text, re.I)
        out[key] = num(mm.group(1)) if mm else None
    out["vec_updated"], out["vec_updated_iso"] = vec_updated(text)
    out.update(page_status(m, text))
    out["text"] = text
    # 2026 region summary page: one row per group (letter | Group Name | Above the line | Below the line | Total votes
    # counted | % | Indicative quota), then each ungrouped candidate with no letter. No candidate figures within groups.
    for t in m.xpath(".//table"):
        heads = [clean(th.text_content()).lower() for th in t.xpath(".//thead//th")]
        if not any("above the line" in h for h in heads):
            continue
        col = lambda *words: next((i for i, h in enumerate(heads) if any(w in h for w in words)), None)
        atl, btl, tot, nm = col("above the line"), col("below the line"), col("total votes"), col("name")
        groups, ungrouped = [], []
        for r in t.xpath(".//tbody/tr"):
            c = cells(r)
            if not c or tot is None or tot >= len(c) or num(c[tot]) is None:
                continue
            letter = c[0] if re.fullmatch(r"[A-Z]{1,2}", c[0] or "") else None
            row = {"name": c[nm if nm is not None else 1], "atl": num(c[atl]) if atl is not None else None,
                   "btl": num(c[btl]) if btl is not None else None, "votes": num(c[tot])}
            if letter:
                groups.append({"group": letter, **row})
            else:
                ungrouped.append(row)
        if groups:
            out.update(layout="summary", groups=groups, ungrouped=ungrouped)
            return out
    rows, group = [], None
    for t in m.xpath(".//table"):
        heads = [clean(th.text_content()).lower() for th in t.xpath(".//thead//th")]
        if not any("1st pref" in h or "first pref" in h or "votes" in h for h in heads):
            continue
        gcol = next((i for i, h in enumerate(heads) if h.startswith("group")), None)
        vcol = next((i for i, h in enumerate(heads) if "1st pref" in h or "first pref" in h or h == "votes"), 2)
        for r in t.xpath(".//tbody/tr"):
            c = cells(r)
            if not c:
                continue
            g = re.match(r"^Group\s+([A-Z]{1,2})\b[\s:–-]*(.*)$", c[0])
            if g and (len(c) < 3 or num(c[vcol] if vcol < len(c) else "") is None):
                group = {"group": g.group(1), "name": clean(g.group(2)) or None}
                continue
            votes = num(c[vcol]) if vcol < len(c) else None
            if votes is None:
                continue
            is_ticket = bool(re.search(r"ticket|above the line|group votes", c[0], re.I))
            rows.append({"name": c[0], "party_name": c[1] if len(c) > 2 and vcol != 1 else "", "votes": votes,
                         "group": (c[gcol] if gcol is not None and gcol < len(c) else None) or (group or {}).get("group"),
                         "group_name": (group or {}).get("name"), "ticket": is_ticket})
        break
    if not rows:
        raise ValueError("no first-preference table")
    out["rows"] = rows
    out["elected"] = [e["name"] for e in elected_from(text, [r for r in rows if not r["ticket"]])]
    return out


# ---------------------------------------------------------------- building the outputs
def booths_2022(data_dir: Path, did: str) -> dict:
    r = read_json(data_dir / "results_2022" / f"{did}.json", {}) or {}
    return {name_key(p["name"]): p for p in r.get("polling_places", [])}


def turnout_2022(data_dir: Path, did: str):
    r = read_json(data_dir / "results_2022" / f"{did}.json", {}) or {}
    e, t = (r.get("contest") or {}).get("enrolment"), (r.get("first_preferences") or {}).get("total")
    return t / e if e and t else None


def tcp_2022(data_dir: Path, did: str) -> dict:
    """{party: 2CP %} for the 2022 final pair (the distribution if it ended with two, else the VEC's 2CP)."""
    r = read_json(data_dir / "results_2022" / f"{did}.json", {}) or {}
    cand = {c["id"]: c for c in r.get("candidates", [])}
    pair = (r.get("distribution") or {}).get("candidates") or {}
    if len(pair) != 2:
        pair = (r.get("tcp") or {}).get("candidates") or {}
    total = sum(pair.values())
    return {cand[i]["party"]: 100 * v / total for i, v in pair.items() if i in cand} if total else {}


def build_contest(did: str, event: dict, page: dict, vc: dict | None, tcp: dict | None, old_booths: dict, url: str, phase: str,
                  prefer_page_tcp: bool = False) -> dict:
    """The district in vec-contest-v1, the shape results_2022/ and the booth map use."""
    # Candidates in ballot order: the voting-centre page's columns, else the first-preference table's rows. The booth
    # pages' headers cut a hyphenated surname short ("ADIN" for "ADIN-JAMES, Fiona", 2026), so each header name is
    # matched to the district page's full name (the same name, else the only one it starts).
    fp_names = [r["name"] for r in page["fp"]]

    def full(n):
        k = name_key(n)
        same = [f for f in fp_names if name_key(f) == k]
        starts = [f for f in fp_names if k and len(k) >= 3 and name_key(f).startswith(k)]
        return same[0] if same else starts[0] if len(starts) == 1 else n
    order = [(full(n), p) for n, p in vc["candidates"]] if vc else [(r["name"], r["party_name"]) for r in page["fp"]]
    candidates, by_key = [], {}
    for i, (name, party_name) in enumerate(order, 1):
        cid = f"c{i}"
        independent = not (party_name or "").strip() or "independent" in (party_name or "").lower()
        candidates.append({"id": cid, "name": name, "party": party_code(party_name, independent), "party_name": party_name or None,
                           "ballot_position": i, "independent": independent,
                           "elected": bool(page.get("elected")) and name_key(page["elected"]["name"]) == name_key(name)})
        by_key[name_key(name)] = cid
    ids = lambda rows: {by_key[name_key(r["name"])]: r["votes"] for r in rows or [] if name_key(r["name"]) in by_key}
    fp_by_type = {}
    if vc:
        for t, vals in vc["by_type"].items():
            fp_by_type[t] = {f"c{vc['cols'].index(i) + 1}": v for i, v in vals.items()}
    tcp_out = None
    if tcp:
        pair_ids = [by_key.get(name_key(full(n))) for n, _ in tcp["candidates"]]
        if all(pair_ids):
            col_id = dict(zip(tcp["cols"], pair_ids))
            by_type = {t: {col_id[i]: v for i, v in vals.items()} for t, vals in tcp["by_type"].items()}
            if tcp.get("totals"):   # the VEC's own "Total" row
                totals = {col_id[i]: v for i, v in tcp["totals"].items()}
            else:                   # booths, plus every vote type except Ordinary (the booths' own total)
                totals = {cid: 0 for cid in pair_ids}
                for b in tcp["booths"]:
                    for i, v in (b["votes"] or {}).items():
                        totals[col_id[i]] += v or 0
                for t, vals in by_type.items():
                    if t != "Ordinary":
                        for cid, v in vals.items():
                            totals[cid] += v or 0
            tcp_out = {"candidates": totals, "by_type": {t: by_type[t] for t in VOTE_TYPES if t in by_type}}
    elif page.get("tcp"):
        tcp_out = {"candidates": ids(page["tcp"]), "by_type": {}}
    places = {}
    for b in (vc or {}).get("booths", []):
        key = name_key(b["name"])
        old = old_booths.get(key, {})
        fp = {f"c{vc['cols'].index(i) + 1}": v for i, v in (b["votes"] or {}).items()} if b["votes"] else {}
        places[key] = {"id": f"{did}-{slug(b['name'])}", "name": b["name"], "classification": b["classification"],
                       "lat": old.get("lat"), "lon": old.get("lon"), "first_preferences": fp,
                       "formal": sum(v or 0 for v in fp.values()) if fp else None,
                       "informal": b["informal"], "total": b["total"], "tcp": None}
    for b in (tcp or {}).get("booths", []):
        key = name_key(b["name"])
        if key in places and b["votes"]:
            col_id = dict(zip(tcp["cols"], [by_key.get(name_key(full(n))) for n, _ in tcp["candidates"]]))
            places[key]["tcp"] = {col_id[i]: v for i, v in b["votes"].items() if col_id.get(i)}
    # Fast pass: vc and tcp are the booth pages as last read (cached); the district page's own 2CP summary is fresher.
    if prefer_page_tcp and page.get("tcp"):
        fresh = ids(page["tcp"])
        if len(fresh) == 2:
            same_pair = bool(tcp_out) and set(tcp_out["candidates"]) == set(fresh)
            tcp_out = {"candidates": fresh, "by_type": tcp_out["by_type"] if same_pair else {}}
            if not same_pair:   # the VEC changed the 2CP pair since the booth pages were read: drop the old pair's booths
                for p in places.values():
                    p["tcp"] = None
    dist = ids(page.get("distribution"))
    return {
        "format": FORMAT,
        "event": {"name": event["event"], "date": event["election_date"], "source": url},
        "phase": phase,
        "updated": page.get("vec_updated_iso") or now_iso(),
        "contest": {"district": did, "name": page["name"], "enrolment": page["enrolment"], "declared": bool(page.get("elected"))},
        "candidates": candidates,
        "first_preferences": {"candidates": ids(page["fp"]), "by_type": {t: fp_by_type[t] for t in VOTE_TYPES if t in fp_by_type},
                              "formal": page["formal"], "informal": page["informal"], "total": page["total"]},
        "tcp": tcp_out,
        "distribution": {"candidates": dist} if dist else None,
        "polling_places": list(places.values()),
    }


EARLY_TYPES = ("Early", "EVCEarly", "MobileVotingEarly")   # first-preference vote types counted as early votes


def early_votes_2026(data_dir: Path, did: str) -> dict | None:
    """The district's early votes cast and postal votes returned before election day, from early_votes.json (as the VEC
    published them; None where it didn't)."""
    d = ((read_json(data_dir / "early_votes.json", {}) or {}).get("districts") or {}).get(did) or {}
    return d if d.get("early") is not None or d.get("postal_returned") is not None else None


def declaration_votes(data_dir: Path, did: str, fp: dict) -> dict | None:
    """Early and postal votes the VEC says were cast, against those in the count so far (formal first preferences by
    vote type), so the seat shows how many of them are still to come. None if the VEC published no district figures."""
    cast = early_votes_2026(data_dir, did)
    if not cast:
        return None
    by_type = fp.get("by_type") or {}
    counted = lambda types: sum(sum((by_type.get(t) or {}).values()) for t in types)
    early_counted, postal_counted = counted(EARLY_TYPES), counted(("Postal",))
    early, postal = cast.get("early"), cast.get("postal_returned")
    outstanding = max(0, (early or 0) - early_counted) + max(0, (postal or 0) - postal_counted)
    return {"early_cast": early, "postal_returned": postal, "postal_applications": cast.get("postal_applications"), "as_of": cast.get("as_of"),
            "early_counted": early_counted, "postal_counted": postal_counted, "outstanding": outstanding}


def summarise(did: str, contest: dict, page: dict, url: str, holder: str | None, data_dir: Path) -> dict:
    cand = {c["id"]: c for c in contest["candidates"]}
    fp = contest["first_preferences"]
    formal = fp["formal"] or sum(fp["candidates"].values()) or 0
    total = fp["total"] or 0
    enrol = contest["contest"]["enrolment"]
    rows = lambda votes: sorted(({"id": i, "name": cand[i]["name"], "party": cand[i]["party"], "party_name": cand[i]["party_name"],
                                  "votes": v, "pct": round(100 * v / sum(votes.values()), 2) if sum(votes.values()) else None}
                                 for i, v in votes.items() if i in cand), key=lambda r: -r["votes"])
    dist = (contest.get("distribution") or {}).get("candidates") or {}
    pair, basis = (dist, "distribution") if len(dist) == 2 else (((contest.get("tcp") or {}).get("candidates") or {}), "2cp")
    tcp_rows = rows(pair) if len(pair) == 2 and sum(pair.values()) else None
    booths = [p for p in contest["polling_places"] if p["classification"] == "VotingCentre"]
    centres_counted = page.get("centres_counted") if page.get("centres_counted") is not None else sum(1 for p in booths if p["first_preferences"])
    centres_total = page.get("centres_total") if page.get("centres_total") is not None else len(booths)
    turnout = turnout_2022(data_dir, did) or TURNOUT_DEFAULT
    uncounted = max(0, round((enrol or 0) * turnout) - total) if enrol else None
    decl = declaration_votes(data_dir, did, fp)
    if decl and decl["outstanding"] and (uncounted is None or decl["outstanding"] > uncounted):
        uncounted = decl["outstanding"]   # early and postal votes known to be waiting are a floor under the estimate
    buffer = max(CALL_BUFFER_MIN, round((enrol or 0) * CALL_BUFFER_PCT / 100))
    out = {"name": contest["contest"]["name"], "url": url, "vec_updated": page.get("vec_updated"), "fetched": now_iso(),
           "enrolment": enrol, "formal": formal or None, "informal": fp["informal"], "total": total or None,
           "counted_pct": round(100 * total / enrol, 1) if enrol and total else 0.0,
           "centres_counted": centres_counted, "centres_total": centres_total,
           "declared": contest["contest"]["declared"],
           "elected": next(({"name": c["name"], "party": c["party"]} for c in contest["candidates"] if c["elected"]), None),
           "candidates": rows(fp["candidates"]), "tcp": tcp_rows, "tcp_basis": basis if tcp_rows else None,
           "leader": None, "margin_votes": None, "uncounted_estimate": uncounted, "status": "undecided", "called_by": None,
           "holder": holder, "changes_hands": False, "swing_2cp": None, "declaration_votes": decl}
    if not total:
        return out
    if tcp_rows:
        lead, second = tcp_rows[0], tcp_rows[1]
        out["leader"] = {"id": lead["id"], "name": lead["name"], "party": lead["party"], "basis": basis}
        out["margin_votes"] = lead["votes"] - second["votes"]
        before = tcp_2022(data_dir, did)
        if set(before) == {lead["party"], second["party"]} and lead["pct"] is not None:
            out["swing_2cp"] = round(lead["pct"] - before[lead["party"]], 1)
        # Never call without an estimate of what's left (no enrolment figure): that would call seats on the first booth.
        if uncounted is not None and out["margin_votes"] > uncounted + buffer:
            out["status"], out["called_by"] = "called", "site"
        else:
            out["status"] = "leading"
    else:
        lead = out["candidates"][0]
        out["leader"] = {"id": lead["id"], "name": lead["name"], "party": lead["party"], "basis": "first preferences"}
        out["status"] = "leading"
    if out["elected"]:
        e = next(c for c in contest["candidates"] if c["elected"])
        out["leader"] = {"id": e["id"], "name": e["name"], "party": e["party"], "basis": out["leader"]["basis"] if out["leader"] else "declared"}
        out["status"], out["called_by"] = "called", "vec"
    out["changes_hands"] = bool(holder and out["leader"] and out["leader"]["party"] != holder)
    assess(out, page, contest, decl, uncounted, buffer)
    return out


def assess(out: dict, page: dict, contest: dict, decl: dict | None, uncounted, buffer: int) -> None:
    """This site's assessment of the seat (labelled so wherever it's shown; never the VEC's call), the votes still to
    count by type, and the 2CP by vote type. Adds: assessment, doubt_reason, trail_needs_pct, tcp_counted, tcp_pending,
    to_count, tcp_types, vec_stage, recount, dop_url.
      declared  the VEC has declared the seat (a successful candidate shown)
      recount   the VEC's page says the seat is being recounted (or its media release does: see recounts_from_media)
      won       the leader's 2CP margin is larger than every vote that could still change it (votes still to come, plus
                formal votes not yet in the 2CP count) plus the buffer: the call rule above
      in_doubt  not won, and the trailing candidate would need to do no more than DOUBT_POINTS better on what's left than
                on the 2CP so far; or there is no 2CP count yet; or a third candidate is within FINAL_TWO_POINTS of the
                VEC's pair on first preferences (the final two may differ)
      leading   not won, and none of the above
      none      no votes counted"""
    out.update(vec_stage=page.get("vec_stage"), recount=bool(page.get("recount")), dop_url=page.get("dop_url"),
               assessment="none", doubt_reason=None, trail_needs_pct=None, tcp_counted=None, tcp_pending=None, tcp_types=None)
    # Votes still to come, by type where the VEC publishes the figures it's built from (early_votes.json); the rest is
    # absent, provisional and late postal votes and anything else, estimated from 2022 turnout.
    if uncounted is not None:
        postal = max(0, (decl or {}).get("postal_returned", 0) - (decl or {}).get("postal_counted", 0)) if decl and decl.get("postal_returned") is not None else None
        early = max(0, (decl or {}).get("early_cast", 0) - (decl or {}).get("early_counted", 0)) if decl and decl.get("early_cast") is not None else None
        out["to_count"] = {"total": uncounted, "postal": postal, "early": early,
                           "other": max(0, uncounted - (postal or 0) - (early or 0)),
                           "postal_not_returned": max(0, (decl or {}).get("postal_applications", 0) - (decl or {}).get("postal_returned", 0))
                           if decl and decl.get("postal_applications") else None}
    else:
        out["to_count"] = None
    tcp = out.get("tcp")
    if tcp:
        out["tcp_counted"] = sum(r["votes"] for r in tcp)
        out["tcp_pending"] = max(0, (out.get("formal") or 0) - out["tcp_counted"]) if out.get("tcp_basis") == "2cp" else 0
        by_type = (contest.get("tcp") or {}).get("by_type") or {}
        ids = [r["id"] for r in tcp]
        types = {t: [v.get(ids[0], 0), v.get(ids[1], 0)] for t, v in by_type.items() if sum(v.values())}
        out["tcp_types"] = types or None
    if not out.get("total"):
        return
    if out.get("elected"):
        out["assessment"] = "declared"
        return
    if out["recount"]:
        out["assessment"] = "recount"
        return
    if not tcp:
        out["assessment"], out["doubt_reason"] = "in_doubt", "first_preferences"
        return
    # Every vote that could still move the 2CP margin: votes still to come plus formal votes not yet in the 2CP count.
    could_move = (uncounted or 0) + (out["tcp_pending"] or 0)
    margin = out["margin_votes"] or 0
    if uncounted is not None and margin > could_move + buffer:
        out["assessment"] = "won"
    else:
        out["assessment"] = "leading"
        trail_pct = tcp[1]["pct"] or 0
        if could_move > 0:
            needs = 100 * (0.5 + margin / (2 * could_move))
            out["trail_needs_pct"] = round(needs, 1)
            if needs - trail_pct <= DOUBT_POINTS:
                out["assessment"], out["doubt_reason"] = "in_doubt", "close"
        if out["assessment"] == "leading":
            pair = {r["id"] for r in tcp}
            fp = out["candidates"]
            pair_fp = [r["pct"] or 0 for r in fp if r["id"] in pair]
            third = next((r for r in fp if r["id"] not in pair), None)
            if third and pair_fp and (third["pct"] or 0) >= min(pair_fp) - FINAL_TWO_POINTS:
                out["assessment"], out["doubt_reason"] = "in_doubt", "final_two"
    # status (called | leading) follows the assessment, so "called by this site" and "won" are one test
    if out["assessment"] == "won":
        out["status"], out["called_by"] = "called", "site"
    elif out.get("called_by") == "site":
        out["status"], out["called_by"] = "leading", None


def tally(districts: dict) -> dict:
    t = {"called": {}, "leading": {}, "undecided": 0, "counted_seats": 0, "majority": MAJORITY}
    for d in districts.values():
        if d["status"] == "undecided" or not d.get("leader"):
            t["undecided"] += 1
            continue
        b = BLOCS.get(d["leader"]["party"], "OTH")
        t[d["status"]][b] = t[d["status"]].get(b, 0) + 1
        t["counted_seats"] += 1
    t["undecided"] += SEATS - len(districts)   # districts with no page yet
    # This site's assessment by bloc ({bloc: {declared, won, leading, in_doubt, recount}}) and the counts across blocs
    t["assessed"], t["counts"] = {}, {"declared": 0, "won": 0, "leading": 0, "in_doubt": 0, "recount": 0, "changed_hands": 0}
    for d in districts.values():
        a = d.get("assessment")
        if not d.get("leader") or a not in t["counts"]:
            continue
        b = BLOCS.get(d["leader"]["party"], "OTH")
        t["assessed"].setdefault(b, {})[a] = t["assessed"].get(b, {}).get(a, 0) + 1
        t["counts"][a] += 1
        t["counts"]["changed_hands"] += 1 if d.get("changes_hands") else 0
    return t


def nominations_region(data_dir: Path, rid: str) -> dict:
    """The region's ballot from vec_nominations.json: {'groups': {letter: party code}, 'candidates': [{name (ballot name),
    party, group}]}, for group parties and for matching the names of the elected."""
    reg = (((read_json(data_dir / "vec_nominations.json", {}) or {}).get("regions")) or {}).get(rid) or {}
    cands = reg.get("candidates") or []
    groups = {}
    for c in cands:
        if c.get("group"):
            groups.setdefault(c["group"], set()).add(c.get("party") or "OTH")
    codes = {g: ("LNP" if {"LIB", "NAT"} & ps and ps <= {"LIB", "NAT", "LNP"} else next(iter(ps)) if len(ps) == 1 else "OTH")
             for g, ps in groups.items()}
    return {"groups": codes, "candidates": [{"name": c.get("ballot_name") or c.get("name") or "", "party": c.get("party"),
                                             "group": c.get("group")} for c in cands]}


def build_region_summary(page: dict, noms: dict) -> tuple[list, list]:
    """Groups and ungrouped candidates from the 2026 summary layout (group totals only)."""
    groups = []
    for g in page["groups"]:
        party = noms["groups"].get(g["group"]) or party_code(g["name"], g["name"].lower().startswith("group "))
        groups.append({"group": g["group"], "name": None if re.fullmatch(r"Group [A-Z]{1,2}", g["name"]) else g["name"],
                       "party": party, "votes": g["votes"], "ticket_votes": g["atl"] or 0,
                       "candidates": []})
    by_name = {name_key(c["name"]): c for c in noms["candidates"]}
    ungrouped = [{"name": u["name"], "party": (by_name.get(name_key(u["name"])) or {}).get("party") or "IND", "votes": u["votes"]}
                 for u in page["ungrouped"]]
    return groups, ungrouped


def build_region(rid: str, page: dict, url: str, data_dir: Path | None = None) -> dict:
    noms = nominations_region(data_dir, rid) if data_dir else {"groups": {}, "candidates": []}
    if page.get("layout") == "summary":
        groups, ungrouped = build_region_summary(page, noms)
        elected = [e["name"] for e in elected_from(page.get("text", ""), noms["candidates"])]
        return region_out(page, url, groups, ungrouped, elected or page.get("elected") or [])
    groups, ungrouped, current = [], [], None
    for r in page["rows"]:
        party = party_code(r["party_name"], not r["party_name"])
        # Without group letters, a group is a run of one party; Liberal and National runs together are one joint
        # Coalition ticket (as in regional regions).
        key = r["group"] or ("LNP-joint" if party in ("LIB", "NAT") else r["party_name"])
        if r["group"] is None and not r["party_name"]:
            ungrouped.append({"name": r["name"], "party": "IND", "votes": r["votes"]})
            current = None
            continue
        if current is None or current["_key"] != key:
            current = {"_key": key, "group": r["group"], "name": r["group_name"] or r["party_name"] or None, "party": party,
                       "votes": 0, "ticket_votes": 0, "candidates": []}
            groups.append(current)
        current["votes"] += r["votes"]
        current.setdefault("_parties", set()).add(party)
        if r["ticket"]:
            current["ticket_votes"] += r["votes"]
        else:
            current["candidates"].append({"name": r["name"], "votes": r["votes"]})
    for g in groups:
        g.pop("_key")
        if {"LIB", "NAT"} <= g.pop("_parties", set()):   # a joint Coalition ticket
            g["party"], g["name"] = "LNP", g["name"] if g["group"] else "Liberal/Nationals (joint ticket)"
    return region_out(page, url, groups, ungrouped, page.get("elected") or [])


def region_out(page: dict, url: str, groups: list, ungrouped: list, elected: list) -> dict:
    formal = page["formal"] or sum(g["votes"] for g in groups) + sum(u["votes"] for u in ungrouped)
    quota = page.get("quota") or (formal // (REGION_POSITIONS + 1) + 1 if formal else None)
    for g in groups:
        g["pct"] = round(100 * g["votes"] / formal, 2) if formal else None
        g["quotas"] = round(g["votes"] / quota, 3) if quota else None
    for u in ungrouped:
        u["pct"] = round(100 * u["votes"] / formal, 2) if formal else None
        u["quotas"] = round(u["votes"] / quota, 3) if quota else None
    groups.sort(key=lambda g: -g["votes"])
    enrol, total = page.get("enrolment"), page.get("total")
    return {"name": page["name"], "url": url, "vec_updated": page.get("vec_updated"), "vec_updated_iso": page.get("vec_updated_iso"),
            "fetched": now_iso(), "enrolment": enrol, "formal": formal, "informal": page.get("informal"), "total": total,
            "counted_pct": round(100 * total / enrol, 1) if enrol and total else 0.0,
            "positions": REGION_POSITIONS, "quota": quota, "quota_source": "vec" if page.get("quota") else "computed",
            "elected": elected, "declared": len(elected) >= REGION_POSITIONS, "vec_stage": page.get("vec_stage"),
            "recount": bool(page.get("recount")), "dop_url": page.get("dop_url"), "groups": groups, "ungrouped": ungrouped}


# ---------------------------------------------------------------- the run
def load_config(name: str | None) -> dict:
    cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    prof = cfg["profiles"][name or cfg["active"]]
    return {**prof, "profile": name or cfg["active"]}


def page_url(cfg: dict, kind: str, sid: str) -> str | None:
    """overrides (by hand) first, then the links found on the results index page this run, then the pattern."""
    for source in (cfg["overrides"], cfg.get("_found") or {}):
        if source.get(f"{kind}:{sid}"):
            return source[f"{kind}:{sid}"]
    if not cfg.get("base"):
        return None
    return cfg[f"{kind}_page"].format(base=cfg["base"].rstrip("/"), slug=sid)


def _main_links(html: str, url: str) -> list[tuple[str, str]]:
    """(link text, absolute URL) for every link in <main> to an HTML page on the same host."""
    host = urlsplit(url).netloc
    out = []
    for a in main_el(html).xpath(".//a[@href]"):
        href = urljoin(url, a.get("href").strip()).split("#")[0]
        if urlsplit(href).netloc == host and not re.search(r"\.(xlsx?|csv|pdf|zip)$", href, re.I):
            out.append((clean(a.text_content()), href))
    return out


def sub_links(html: str, url: str) -> dict:
    """A district page's own links to its voting-centre pages ('Latest results by voting centre', 'Two candidate
    preferred results by voting centre'), so a differently written address (the 2026 Nepean by-election's are
    'Nepean-District-results-by-voting-centre' and 'Nepean-2CP-results-by-voting-centre') still works. Patterns are the fallback."""
    found = {}
    for text, href in _main_links(html, url):
        low = text.lower()
        if re.search(r"(two[- ]candidate[- ]preferred|2cp).*voting centre", low):
            found.setdefault("district_tcp", href)
        elif "results by voting centre" in low:
            found.setdefault("district_vc", href)
    return found


def discover(cfg: dict, fetcher, districts: list, regions: list) -> None:
    """Fills cfg['base'] from the VEC's state election results page when the map has none (with a warning to put it
    in the map), then reads the results index page's links ('Albert Park District results', 'Eastern Victoria
    Region results') into cfg['_found'], so a page whose address doesn't follow the pattern is still read."""
    disc = cfg.get("discover") or {}
    if not cfg.get("base") and disc.get("page"):
        try:
            html, _ = fetcher.get(disc["page"], conditional=False)
            hit = next((href for text, href in _main_links(html, disc["page"]) if re.search(disc["link_text"], text, re.I)), None)
        except Exception as exc:  # noqa: BLE001
            log.warning("Couldn't read %s to look for the results pages: %s", disc["page"], str(exc)[:200])
            hit = None
        if not hit:
            log.info("The VEC's results page (%s) doesn't link the %s results yet: nothing to fetch.", disc["page"], cfg["event"])
            return
        cfg["base"] = hit.rstrip("/")
        log.warning("Found the %s results pages at %s; put this in scripts/results_urls.json as the 2026 'base'.", cfg["event"], cfg["base"])
        warn_ci(f"results base found by discovery, not in the URL map: {cfg['base']} (fill scripts/results_urls.json)")
    if not cfg.get("base"):
        return
    # One index page (2022) or several (2026: districts and regions on separate pages).
    pages = cfg["index_page"] if isinstance(cfg["index_page"], list) else [cfg["index_page"]]
    names = {("district", name_key(d["name"])): d["id"] for d in districts}
    names.update({("region", name_key(r["name"])): r["id"] for r in regions})
    found = {}
    under = cfg["base"].rstrip("/").lower() + "/"
    for index in (p.format(base=cfg["base"].rstrip("/")) for p in pages):
        try:
            html, _ = fetcher.get(index, conditional=False)
        except Exception as exc:  # noqa: BLE001
            log.warning("Results index page unreadable (%s): %s; using the URL patterns", index, str(exc)[:200])
            continue
        for text, href in _main_links(html, index):
            if not href.lower().startswith(under):
                continue   # e.g. the 2022 index links Narracan to the supplementary election's page, elsewhere on the site
            m = re.match(r"(.+?)\s+(District|Region)\b", text)
            sid = m and names.get((m.group(2).lower(), name_key(m.group(1))))
            if sid:
                found.setdefault(f"{m.group(2).lower()}:{sid}", href)
    index = ", ".join(p.format(base=cfg["base"].rstrip("/")) for p in pages)
    cfg["_found"] = found
    pattern = sum(1 for k, u in found.items() if u.rstrip("/").lower() == page_url({**cfg, "_found": {}}, *k.split(":")).rstrip("/").lower())
    log.info("Results index %s links %d of %d districts and regions (%d at the patterned address)",
             index, len(found), len(districts) + len(regions), pattern)


def patch_contest(old: dict, page: dict) -> dict | None:
    """Fast pass without the booth pages (GitHub runs): the district's last contest file (results_2026/<id>.json, from
    the last slow pass) with the district page's fresh first preferences, totals, 2CP and declaration. Booth figures and
    votes by type stay as last read; the 2CP by type is kept only while the VEC's pair is the same pair (and dropped,
    with the booths' 2CP, if it changed). None if the page's candidates don't match the file's (then booths are read)."""
    by_key = {name_key(c["name"]): c["id"] for c in old.get("candidates", [])}
    ids = lambda rows: {by_key[name_key(r["name"])]: r["votes"] for r in rows or [] if name_key(r["name"]) in by_key}
    fp = ids(page["fp"])
    if len(fp) != len(page["fp"]) or not fp:
        return None
    c = json.loads(json.dumps(old))
    elected = page.get("elected")
    for cand in c["candidates"]:
        cand["elected"] = bool(elected) and name_key(elected["name"]) == name_key(cand["name"])
    c["contest"]["enrolment"] = page["enrolment"] or c["contest"].get("enrolment")
    c["contest"]["declared"] = bool(elected)
    c["updated"] = page.get("vec_updated_iso") or now_iso()
    c["first_preferences"].update(candidates=fp, formal=page["formal"], informal=page["informal"], total=page["total"])
    fresh = ids(page.get("tcp"))
    if len(fresh) == 2:
        same = bool(c.get("tcp")) and set(c["tcp"]["candidates"]) == set(fresh)
        c["tcp"] = {"candidates": fresh, "by_type": c["tcp"]["by_type"] if same else {}}
        if not same:
            for p in c["polling_places"]:
                p["tcp"] = None
    dist = ids(page.get("distribution"))
    c["distribution"] = {"candidates": dist} if dist else c.get("distribution")
    return c


def page_from_summary(s: dict) -> dict:
    """The page-level facts summarise() needs, from a seat's last summary (a seat whose page didn't change this run is
    summarised again from its contest file, so a change of rule or of early_votes.json reaches every seat)."""
    return {k: s.get(k) for k in ("centres_counted", "centres_total", "vec_updated", "vec_updated_iso", "vec_stage", "recount", "dop_url")}


KEY_FIGURES = ("total", "formal", "margin_votes", "tcp", "elected", "recount", "leader")


def key_changed(a: dict | None, b: dict) -> bool:
    return not a or any(strip_volatile(a.get(k)) != strip_volatile(b.get(k)) for k in KEY_FIGURES)


# ---------------------------------------------------------------- snapshots for trends (results_history.json)
HISTORY_SCHEMA = {
    "description": ("Snapshots of each seat's key figures whenever they change, from results.json (scripts/results.py), so "
                    "pages can draw how a seat's count has moved. At most MAX_SNAPSHOTS per seat (96), the oldest thinned first."),
    "fields": {
        "updated": "When this file last changed (UTC)",
        "columns": "The order of each snapshot's values",
        "districts": ("{district id: [[t (when the figures changed, UTC), leader's party, leader's ballot name, margin_votes (2CP; null on "
                      "first preferences), counted_pct (of enrolment), assessment (declared | won | leading | in_doubt | recount), "
                      "leader's 2CP % or null, votes still to come (estimate) or null], ...]} oldest first"),
    },
}
HISTORY_COLUMNS = ["t", "party", "name", "margin", "counted_pct", "assessment", "lead_pct", "to_count"]


def snapshot(s: dict) -> list | None:
    lead = s.get("leader")
    if not lead or not s.get("total"):
        return None
    pct = next((r["pct"] for r in (s.get("tcp") or []) if r["id"] == lead["id"]), None)
    a = s.get("assessment") or ("declared" if s.get("called_by") == "vec" else "won" if s.get("status") == "called" else "leading")
    return [s.get("changed_at") or s.get("fetched"), lead["party"], lead["name"], s.get("margin_votes") if s.get("tcp") else None,
            s.get("counted_pct"), a, pct, (s.get("to_count") or {}).get("total", s.get("uncounted_estimate"))]


def thin(snaps: list, cap: int = MAX_SNAPSHOTS) -> list:
    """Drop every second snapshot from the oldest half until the list fits, so the trend keeps its shape."""
    while len(snaps) > cap:
        half = len(snaps) // 2
        snaps = snaps[:half][::2] + snaps[half:]
    return snaps


def add_snapshots(hist: dict, districts: dict) -> bool:
    changed = False
    for did, s in districts.items():
        snap = snapshot(s)
        if not snap:
            continue
        rows = hist.setdefault(did, [])
        if rows and rows[-1][1:6] == snap[1:6] and rows[-1][7] == snap[7]:
            continue   # same leader, margin, count, assessment and votes to come: nothing new to draw
        if rows and snap[0] and rows[-1][0] and snap[0] < rows[-1][0]:
            continue
        rows.append(snap)
        hist[did] = thin(rows)
        changed = True
    return changed


def write_history(data_dir: Path, districts: dict) -> bool:
    path = data_dir / "results_history.json"
    doc = read_json(path, {}) or {}
    hist = doc.get("districts") or {}
    if not add_snapshots(hist, districts) and doc.get("_schema") == HISTORY_SCHEMA:
        return False
    write_json(path, {"_schema": HISTORY_SCHEMA, "updated": now_iso(), "columns": HISTORY_COLUMNS,
                      "districts": dict(sorted(hist.items()))}, compact=True)
    return True


def backfill_history(data_dir: Path) -> int:
    """results_history.json from every committed version of results.json (git history), oldest first."""
    import subprocess
    rel = "site/data/results.json"
    log_out = subprocess.run(["git", "log", "--reverse", "--format=%H", "--", rel], cwd=ROOT, capture_output=True, text=True, check=True).stdout.split()
    hist = {}
    for h in log_out:
        try:
            doc = json.loads(subprocess.run(["git", "show", f"{h}:{rel}"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True).stdout)
        except (subprocess.CalledProcessError, json.JSONDecodeError):
            continue
        ds = doc.get("districts") or {}
        for s in ds.values():
            s.setdefault("changed_at", doc.get("updated"))
        add_snapshots(hist, ds)
    cur = read_json(data_dir / "results.json", {}) or {}
    add_snapshots(hist, cur.get("districts") or {})
    write_json(data_dir / "results_history.json", {"_schema": HISTORY_SCHEMA, "updated": now_iso(), "columns": HISTORY_COLUMNS,
                                                    "districts": dict(sorted(hist.items()))}, compact=True)
    log.info("results_history.json: %d versions of results.json read, %d snapshots for %d seats", len(log_out),
             sum(len(v) for v in hist.values()), len(hist))
    return 0


# ---------------------------------------------------------------- each run's record (results_runs.json): the heartbeat check
RUNS_SCHEMA = {
    "description": ("Each results run that read the VEC's pages (scripts/results.py --trigger, from .github/workflows/results.yml): what "
                    "started it and when, newest first. The footer shows 'Results checked <time>' from 'last'; the Results page shows "
                    "'Updates delayed' when no run has started for COUNTING_GAP_MINUTES during counting hours (8 am to 10 pm Melbourne "
                    "time). The workflow reads last_by_pass to skip a run that would repeat one that has just happened."),
    "fields": {
        "updated": "When this file was written (UTC)",
        "last": "The latest run: {trigger (heartbeat: cron-job.org's call to the GitHub API; schedule: GitHub's own schedule; manual: run "
                "by hand; local: the local loop), pass (fast | slow), started, finished (UTC), pages (pages fetched), changed (the "
                "results files it changed)}",
        "last_by_pass": "{fast: run, slow: run}: the latest of each pass",
        "recent": "The last RUNS_KEPT runs, newest first (same fields)",
        "counting_hours": "{from, to (hours, Melbourne time), max_gap_minutes}: when the Results page expects a run at least every max_gap_minutes",
    },
}
RUNS_KEPT = 40
COUNTING_GAP_MINUTES = 20


def record_run(data_dir: Path, trigger: str, pass_: str, started: str, stats: dict) -> None:
    path = data_dir / "results_runs.json"
    doc = read_json(path, {}) or {}
    entry = {"trigger": trigger, "pass": pass_, "started": started, "finished": now_iso(),
             "pages": stats.get("fetched"), "changed": stats.get("changed") or []}
    by_pass = dict(doc.get("last_by_pass") or {})
    by_pass[pass_] = entry
    write_json(path, {"_schema": RUNS_SCHEMA, "updated": now_iso(), "last": entry, "last_by_pass": by_pass,
                      "recent": ([entry] + list(doc.get("recent") or []))[:RUNS_KEPT],
                      "counting_hours": {"from": 8, "to": 22, "max_gap_minutes": COUNTING_GAP_MINUTES}})
    log.info("Run recorded: %s %s pass, started %s", trigger, pass_, started)


# ---------------------------------------------------------------- the VEC's media releases: recounts and declarations
def media_notices(fetcher, seen: dict, districts: list) -> dict:
    """The VEC's media releases from election day on (slow pass only; robots.txt allows /about-us/): each new release is
    read once and kept in _fetch.json ('media'). Returns {url: {date, title, recount [district ids], declared [ids]}}:
    a district is in 'recount' when a sentence of the release names it (as '<Name> District' or 'District of <Name>')
    and a recount; in 'declared' when such a sentence names it and a declaration."""
    try:
        html, _ = fetcher.get(MEDIA_PAGE, conditional=False)
    except Exception as exc:  # noqa: BLE001
        log.warning("VEC media releases unreadable (%s): %s", MEDIA_PAGE, str(exc)[:200])
        return seen
    names = [(d["id"], re.escape(d["name"])) for d in districts]
    for text, href in _main_links(html, MEDIA_PAGE):
        m = re.match(r"(\d{1,2} [A-Za-z]+ \d{4})\s*[-–]\s*(.+)$", text)
        if not m or href in seen:
            continue
        try:
            date = datetime.strptime(m.group(1), "%d %B %Y").date().isoformat()
        except ValueError:
            continue
        if date < ELECTION_DAY:
            continue
        try:
            body_html, _ = fetcher.get(href, conditional=False)
        except Exception as exc:  # noqa: BLE001
            log.warning("VEC media release unreadable (%s): %s", href, str(exc)[:200])
            continue
        body = clean(main_el(body_html).text_content())
        recount, declared = set(), set()
        for sentence in re.split(r"(?<=[.!?])\s+", body):
            for did, pat in names:
                if re.search(rf"\b{pat}\s+District\b|\bDistrict of {pat}\b", sentence):
                    if re.search(r"\bre-?count", sentence, re.I):
                        recount.add(did)
                    if re.search(r"\bdeclar", sentence, re.I):
                        declared.add(did)
        seen[href] = {"date": date, "title": clean(m.group(2)), "recount": sorted(recount), "declared": sorted(declared)}
        if recount or declared:
            log.warning("VEC media release %s (%s): recount %s, declared %s", m.group(2)[:80], date, sorted(recount), sorted(declared))
            warn_ci(f"VEC media release '{m.group(2)[:80]}': recount {sorted(recount) or 'none'}, declared {sorted(declared) or 'none'}")
    return seen


def strip_volatile(d):
    """Compare outputs without fetch times or the VEC's 'last updated' stamps (it regenerates every page every few
    minutes), so an unchanged count doesn't rewrite files."""
    if isinstance(d, dict):
        return {k: strip_volatile(v) for k, v in d.items() if k not in ("fetched", "updated", "vec_updated", "vec_updated_iso", "changed_at")}
    if isinstance(d, list):
        return [strip_volatile(x) for x in d]
    return d


def run(cfg: dict, data_dir: Path, only: set | None = None, fast: bool = False, workers: int = 1,
        sub_cache: dict | None = None, stats: dict | None = None) -> int:
    districts = (read_json(data_dir / "districts.json", {}) or {}).get("districts", [])
    regions = (read_json(data_dir / "regions.json", {}) or {}).get("regions", [])
    if not districts:
        log.error("districts.json missing or empty in %s", data_dir)
        return 1
    res_path, lc_path, out_dir = data_dir / "results.json", data_dir / "results_lc.json", data_dir / "results_2026"
    fetch_path = out_dir / "_fetch.json"
    old = read_json(res_path, {}) or {}
    old_lc = read_json(lc_path, {}) or {}
    fetch_doc = read_json(fetch_path, {}) or {}
    state = fetch_doc.get("pages", {})
    booths_read = fetch_doc.get("booths_read", {})   # district id -> its page's hash when its booth pages were last read
    media = fetch_doc.get("media", {})               # the VEC's media releases read so far (media_notices)
    phase = "final" if cfg["profile"] != "2026" else "ElectionNight"
    res = {"_schema": RESULTS_SCHEMA, "source": {"name": "Victorian Electoral Commission", "url": cfg.get("base")},
           "profile": cfg["profile"], "counting_starts": cfg["counting_starts"], "updated": old.get("updated"),
           "vec_updated": old.get("vec_updated"),
           "call_rule": {"buffer_pct_of_enrolment": CALL_BUFFER_PCT, "buffer_min_votes": CALL_BUFFER_MIN, "turnout_default": TURNOUT_DEFAULT,
                         "doubt_points": DOUBT_POINTS, "final_two_points": FINAL_TWO_POINTS,
                         "text": ("Won (this site's assessment, not the VEC's): the leader's two-candidate-preferred margin is larger than every "
                                  "vote that could still change it plus a buffer (the larger of 250 votes and 1% of enrolment), so the trailing "
                                  "candidate couldn't catch up even with every remaining vote. Votes that could still change it = votes still to "
                                  "come (enrolment x the seat's 2022 turnout - votes counted, or, if larger, the early and postal votes the VEC "
                                  "says were cast that aren't counted yet) plus formal votes not yet in the two-candidate count. In doubt: not "
                                  f"won, and the trailing candidate would need to do no more than {DOUBT_POINTS:g} points better on the votes "
                                  "still to come than on the two-candidate count so far; or there's no two-candidate count yet; or a third "
                                  f"candidate is within {FINAL_TWO_POINTS:g} points of the VEC's pair on first preferences. Leading: neither. "
                                  "Declared: the VEC has declared the seat.")},
           "tally": None, "districts": dict(old.get("districts") or {})}
    lc = {"_schema": LC_SCHEMA, "source": res["source"], "profile": cfg["profile"], "updated": old_lc.get("updated"),
          "regions": dict(old_lc.get("regions") or {})}
    fetcher = Fetcher(state)
    discover(cfg, fetcher, districts, regions)
    if not cfg.get("base") and not cfg["overrides"]:
        log.info("No results page addresses yet (profile %s has no base URL): nothing to fetch. Fill scripts/results_urls.json.", cfg["profile"])
    # Close-of-roll enrolment by district (early_votes.json), used only where a results page prints none we can read
    roll = (((read_json(data_dir / "early_votes.json", {}) or {}).get("enrolment") or {}).get("districts")) or {}
    skipped, parsed, no_enrolment, rebuilt = [], 0, [], set()
    holders = {d["id"]: (d.get("margin") or {}).get("party") or d.get("party") for d in districts}
    index = {}
    # Fast pass: district pages only. A changed seat is rebuilt from its page plus, for its booths and votes by type,
    # sub_cache (the local loop's booth pages as last parsed) or else its last contest file (patch_contest). Slow pass:
    # booth pages too, for every district whose page changed since its booths were last read (booths_read, kept in
    # _fetch.json; the local loop's sub_cache keeps its own), and the region pages and the VEC's media releases.
    cache = sub_cache if sub_cache is not None else {}
    targets = [(d["id"], page_url(cfg, "district", d["id"])) for d in districts if not only or d["id"] in only]
    targets = [(did, url) for did, url in targets if url]
    pre = fetcher.get_many([u for _, u in targets], workers) if workers > 1 else {}
    work = []   # (did, url, page, sub urls to read or None, the patched contest (fast pass) or None)
    for did, url in targets:
        try:
            got = pre.get(url)
            if isinstance(got, Exception):
                raise got
            html, changed = got if got else fetcher.get(url)
            sha = fetcher.state.get(url, {}).get("sha")
            subs_stale = (cache.get(did, {}).get("main_sha") if sub_cache is not None else booths_read.get(did)) != sha
            if not changed and did in res["districts"] and (out_dir / f"{did}.json").exists() and not (subs_stale and not fast):
                continue   # page unchanged since the last run: keep its figures, skip the voting-centre pages
            if html is None:
                html, _ = fetcher.get(url, conditional=False)   # 304 but nothing stored: fetch it in full
            page = parse_district_page(html)
        except Exception as exc:  # noqa: BLE001 - log, keep the previous figures, carry on
            log.warning("%s: district page skipped (%s): %s", did, url, str(exc)[:200])
            skipped.append(did)
            continue
        if not page["enrolment"] and roll.get(did):
            page["enrolment"] = roll[did]   # the page printed none we could read: the VEC's close-of-roll figure
            no_enrolment.append(did)
        if fast and did in cache:
            work.append((did, url, page, None, None))
            continue
        found = sub_links(html, url)
        subs = {kind: found.get(kind) or page_url(cfg, kind, did) for kind in ("district_vc", "district_tcp")}
        subs = {k: u for k, u in subs.items() if u}
        if fast and sub_cache is None and (out_dir / f"{did}.json").exists():
            patched = patch_contest(read_json(out_dir / f"{did}.json", {}) or {}, page)
            if patched is not None:
                work.append((did, url, page, subs, patched))
                continue
            log.info("%s: the page's candidates don't match its last contest file: reading its booth pages", did)
        work.append((did, url, page, subs, None))
    # Fast pass: when only a few seats changed (the usual case once election night is over), read their booth pages too,
    # so their votes by type (and the early and postal votes still to come) stay current; a big batch is patched from
    # the last contest files and left to the hourly slow pass.
    patched_n = sum(1 for w in work if w[4] is not None)
    if fast and patched_n <= FAST_BOOTHS:
        work = [(did, url, page, subs, None if subs else contest) for did, url, page, subs, contest in work]
    else:
        work = [(did, url, page, None if contest is not None else subs, contest) for did, url, page, subs, contest in work]
    sub_urls = [u for *_, subs, _p in work if subs for u in subs.values()]
    sub_pre = fetcher.get_many(sub_urls, workers, conditional=False) if workers > 1 else {}
    for did, url, page, subs, contest in work:
        if contest is not None:
            vc = tcp = None
        elif subs is None:
            vc, tcp = cache[did].get("vc"), cache[did].get("tcp")
        else:
            vc = tcp = None
            for kind, sub in subs.items():
                try:
                    got = sub_pre.get(sub)
                    if isinstance(got, Exception):
                        raise got
                    sub_html, _ = got if got else fetcher.get(sub, conditional=False)
                    parsed_sub = parse_vc_page(sub_html, "fp" if kind == "district_vc" else "tcp")
                    if kind == "district_vc":
                        vc = parsed_sub
                    else:
                        tcp = parsed_sub
                except Exception as exc:  # noqa: BLE001
                    log.warning("%s: %s page skipped (%s): %s", did, kind.split("_")[1], sub, str(exc)[:200])
            if sub_cache is not None and (vc or tcp):
                sub_cache[did] = {"vc": vc, "tcp": tcp, "main_sha": fetcher.state.get(url, {}).get("sha")}
            if vc and tcp:
                booths_read[did] = fetcher.state.get(url, {}).get("sha")
        try:
            if contest is None:
                contest = build_contest(did, cfg, page, vc, tcp, booths_2022(data_dir, did), url, phase, prefer_page_tcp=subs is None)
            summary = summarise(did, contest, page, url, holders.get(did), data_dir)
        except Exception as exc:  # noqa: BLE001
            log.warning("%s: couldn't build the result (%s)", did, str(exc)[:200])
            skipped.append(did)
            continue
        old_contest = read_json(out_dir / f"{did}.json")
        if strip_volatile(old_contest) != strip_volatile(contest):
            write_json(out_dir / f"{did}.json", contest, compact=True)
        prev = res["districts"].get(did)
        summary["changed_at"] = now_iso() if key_changed(prev, summary) else (prev.get("changed_at") or prev.get("fetched"))
        summary["booths_read_at"] = now_iso() if subs and (vc or tcp) else (prev or {}).get("booths_read_at")
        res["districts"][did] = summary
        rebuilt.add(did)
        parsed += 1
    # Seats whose page didn't change: summarised again from their contest file, so a new rule, new early_votes.json
    # figures or a media release reach them too (no fetching).
    for did, prev in list(res["districts"].items()):
        if did in rebuilt or not prev.get("total"):
            continue
        contest = read_json(out_dir / f"{did}.json")
        if not contest:
            continue
        try:
            summary = summarise(did, contest, page_from_summary(prev), prev.get("url"), holders.get(did), data_dir)
        except Exception as exc:  # noqa: BLE001
            log.warning("%s: couldn't re-summarise (%s)", did, str(exc)[:200])
            continue
        summary["fetched"] = prev.get("fetched")
        summary["changed_at"] = now_iso() if key_changed(prev, summary) else (prev.get("changed_at") or prev.get("fetched"))
        summary["booths_read_at"] = prev.get("booths_read_at")
        res["districts"][did] = summary
    # Recounts and declarations from the VEC's media releases (slow pass): a recount stands until the seat is declared.
    if not fast and cfg["profile"] == "2026" and not only:
        media = media_notices(fetcher, media, districts)
    recounts = {did: url for url, n in media.items() for did in n.get("recount", [])}
    for did, s in res["districts"].items():
        if did in recounts and not s.get("elected") and s.get("total"):
            s["recount"], s["recount_source"] = True, recounts[did]
            if s.get("assessment") != "recount":
                s["assessment"], s["doubt_reason"] = "recount", None
                if s.get("called_by") == "site":
                    s["status"], s["called_by"] = "leading", None
    res["notices"] = [{"url": u, **n} for u, n in sorted(media.items(), key=lambda kv: kv[1]["date"], reverse=True)
                      if n.get("recount") or n.get("declared")]
    for r in regions:
        rid = r["id"]
        if (only and rid not in only) or fast:
            continue   # the fast pass leaves the Council to the slow pass
        url = page_url(cfg, "region", rid)
        if not url:
            continue
        try:
            html, changed = fetcher.get(url)
            if not changed and rid in lc["regions"]:
                continue
            if html is None:
                html, _ = fetcher.get(url, conditional=False)
            lc["regions"][rid] = build_region(rid, parse_region_page(html), url, data_dir)
        except Exception as exc:  # noqa: BLE001
            log.warning("%s: region page skipped (%s): %s", rid, url, str(exc)[:200])
            skipped.append(rid)

    res["districts"] = dict(sorted(res["districts"].items()))
    res["tally"] = tally(res["districts"])
    stamps = [d.get("vec_updated") for d in res["districts"].values() if d.get("vec_updated")]
    res["vec_updated"] = max(stamps, default=res["vec_updated"])
    for did, s in res["districts"].items():
        if s.get("leader"):
            pct = next((r["pct"] for r in (s["tcp"] or []) if r["id"] == s["leader"]["id"]), None)
            index[did] = {"leader": s["leader"]["party"], "declared": s["declared"],
                          "text": (f"{'Declared' if s['called_by'] == 'vec' else 'Called' if s['status'] == 'called' else 'Leading'}: "
                                   f"{s['leader']['name']} ({s['leader']['party']})"
                                   + (f", {pct:.1f}% 2CP" if pct is not None else ", on first preferences")
                                   + f"; {s['counted_pct']:.1f}% of enrolment counted")}
    changed_files = []
    if strip_volatile(old) != strip_volatile(res):
        res["updated"] = now_iso()
        write_json(res_path, res)
        changed_files.append(res_path.name)
    if write_history(data_dir, res["districts"]):
        changed_files.append("results_history.json")
    if strip_volatile(old_lc) != strip_volatile(lc):
        lc["updated"] = now_iso()
        write_json(lc_path, lc)
        changed_files.append(lc_path.name)
    idx_path = out_dir / "index.json"
    idx_old = read_json(idx_path, {}) or {}
    idx = {"_schema": idx_old.get("_schema"), "updated": res.get("vec_updated") or res.get("updated"), "districts": index}
    if idx_old.get("districts") != index:
        write_json(idx_path, idx)
        changed_files.append("results_2026/index.json")
    write_json(fetch_path, {"_note": "results.py fetch bookkeeping: validators and page hashes, when each district's booth pages "
                                     "were last read, the VEC media releases read. Not data; not shown.",
                            "pages": state, "booths_read": booths_read, "media": media})
    t = res["tally"]
    log.info("Results (%s): %d pages fetched, %d districts parsed, %d skipped; called %s, leading %s, undecided %d; changed: %s",
             cfg["profile"], fetcher.count, parsed, len(skipped), t["called"], t["leading"], t["undecided"], changed_files or "nothing")
    if stats is not None:
        stats.update(fetched=fetcher.count, parsed=parsed, skipped=skipped, changed=changed_files, tally=t,
                     with_votes=sum(1 for s in res["districts"].values() if s.get("total")))
    if skipped:
        warn_ci(f"results.py skipped {len(skipped)} page(s): {', '.join(skipped[:12])}")
    if no_enrolment:
        log.warning("No enrolment figure read on %d district page(s) (%s); used the close-of-roll figure. Check the page's wording.",
                    len(no_enrolment), ", ".join(no_enrolment[:12]))
        warn_ci(f"results.py read no enrolment on {len(no_enrolment)} district page(s); check ENROLMENT_RE against the page")
    return 0


def check_urls(cfg: dict, data_dir: Path) -> int:
    """Fetches every district and region page once (after discovery, as a run would) and reports. Exit 1 if any fails."""
    districts = (read_json(data_dir / "districts.json", {}) or {}).get("districts", [])
    regions = (read_json(data_dir / "regions.json", {}) or {}).get("regions", [])
    fetcher = Fetcher({})
    discover(cfg, fetcher, districts, regions)
    bad = 0
    targets = [("district", d["id"]) for d in districts] + [("region", r["id"]) for r in regions]
    for kind, sid in targets:
        url = page_url(cfg, kind, sid)
        if not url:
            print(f"no URL: {kind} {sid} (profile {cfg['profile']} has no base)")
            bad += 1
            continue
        try:
            fetcher.get(url, conditional=False)
            print(f"ok    {url}")
        except Exception as exc:  # noqa: BLE001
            print(f"FAIL  {url}: {str(exc)[:120]}")
            bad += 1
    print(f"{len(targets) - bad} of {len(targets)} pages answered")
    return 1 if bad else 0


# ---------------------------------------------------------------- self-test against the VEC's 2026 sample XML
def selftest_samples(folder: Path, data_dir: Path) -> int:
    """Confirms the website-derived files have the 2026 shapes: each results_2026 contest has the same keys as the
    media-feed sample converted by vec_feed.py; every party in the 2026 sample candidate list maps to a code; and the
    sample upper-house groups map onto results_lc.json's group fields."""
    import vec_feed  # noqa: E402 - same folder
    folder = Path(folder)
    problems = []
    lh = sorted(folder.glob("*mediafile*lhv2_*.zip"))
    cands = vec_feed.parse_candidates(vec_feed.read_xml(next(folder.glob("*Candidates*.xml"))))
    locs = vec_feed.parse_locations(vec_feed.read_xml(next(folder.glob("*PollingLocations*.xml"))))
    sample = next(iter(vec_feed.convert(vec_feed.read_xml(lh[-1]), cands, locs).values()))
    ours = [read_json(p) for p in sorted((data_dir / "results_2026").glob("*.json")) if not p.name.startswith(("_", "index"))]
    if not ours:
        problems.append("no results_2026 contests in the data folder: run a test profile first")
    for c in ours[:200]:
        if set(c) != set(sample):
            problems.append(f"{c['contest']['district']}: contest keys differ from the feed sample: {set(c) ^ set(sample)}")
        if sample["polling_places"] and c["polling_places"] and set(c["polling_places"][0]) != set(sample["polling_places"][0]):
            problems.append(f"{c['contest']['district']}: polling place keys differ: {set(c['polling_places'][0]) ^ set(sample['polling_places'][0])}")
        if set(c["candidates"][0]) != set(sample["candidates"][0]):
            problems.append(f"{c['contest']['district']}: candidate keys differ")
        if set(c["first_preferences"]) != set(sample["first_preferences"]):
            problems.append(f"{c['contest']['district']}: first_preferences keys differ")
    unmapped = sorted({v["party_name"] for v in cands.values() if v.get("party_name") and party_code(v["party_name"]) == "OTH"})
    # Upper house: sample groups -> the fields results_lc.json uses
    uh = sorted(folder.glob("*verboseuhv2_*.zip"))
    lc = read_json(data_dir / "results_lc.json", {}) or {}
    if uh and lc.get("regions"):
        root = vec_feed.read_xml(uh[-1])
        contest = next(e for e in root.iter() if vec_feed.ln(e) == "Contest")
        groups = vec_feed.kids(vec_feed.kid(contest, "FirstPreferences"), "Group")
        g = groups[0]
        sample_group = {"group": None, "name": vec_feed.text(vec_feed.path(g, "GroupIdentifier", "GroupName")),
                        "party": party_code(vec_feed.text(vec_feed.path(g, "GroupIdentifier", "GroupName"))),
                        "votes": vec_feed.intval(vec_feed.path(g, "GroupVotes", "Votes")),
                        "ticket_votes": vec_feed.intval(vec_feed.path(g, "TicketVotes", "Votes")),
                        "pct": None, "quotas": None, "candidates": []}
        ours_group = next(iter(lc["regions"].values()))["groups"][0]
        if set(sample_group) != set(ours_group):
            problems.append(f"results_lc group fields differ from the feed's groups: {set(sample_group) ^ set(ours_group)}")
        quota_el = vec_feed.kid(contest, "Quota")
        print(f"upper-house sample: {len(groups)} groups, quota element {'present' if quota_el is not None else 'absent'}"
              f"{' (provisional, empty)' if quota_el is not None and not vec_feed.text(quota_el) else ''}; "
              f"positions {vec_feed.text(vec_feed.kid(contest, 'NumberOfPositions'))}")
    print(f"lower-house sample: {sample['contest']['name']}, {len(sample['candidates'])} candidates, {len(sample['polling_places'])} polling places")
    print(f"checked {len(ours)} website-derived contests against the feed sample's keys")
    if unmapped:
        print("2026 sample party names with no code here (shown as Other):", unmapped)
    for p in problems[:20]:
        print("PROBLEM", p)
    print("selftest:", "ok" if not problems else f"{len(problems)} problem(s)")
    return 1 if problems else 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--profile", help="URL-map profile (default: the map's 'active', 2026)")
    ap.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR)
    ap.add_argument("--only", help="comma-separated district/region ids (testing)")
    ap.add_argument("--check-urls", action="store_true", help="fetch every page in the URL map once and report")
    ap.add_argument("--selftest-samples", type=Path, help="compare the data folder's results with the VEC's 2026 sample XML")
    ap.add_argument("--fast", action="store_true", help="fast pass: district pages only (booths from the last contest files)")
    ap.add_argument("--workers", type=int, default=1, help="requests in flight (1 = one a second; at most 4)")
    ap.add_argument("--backfill-history", action="store_true", help="rebuild results_history.json from the git history of results.json")
    ap.add_argument("--trigger", choices=["heartbeat", "schedule", "manual", "local"],
                    help="record this run (what started it) in results_runs.json: the workflow passes it; tests leave it out")
    ap.add_argument("--started", help="when the run started (ISO, UTC); default: now")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    data_dir = a.data_dir.resolve()
    if a.selftest_samples:
        return selftest_samples(a.selftest_samples, data_dir)
    if a.backfill_history:
        return backfill_history(data_dir)
    try:
        cfg = load_config(a.profile)
    except (OSError, KeyError, json.JSONDecodeError) as exc:
        log.error("URL map unusable (%s): %s", CONFIG.name, exc)
        return 1
    if cfg["profile"] != "2026" and data_dir == DEFAULT_DATA_DIR.resolve():
        log.error("The %s profile is a test stand-in: run it with --data-dir pointing at a copy, never site/data", cfg["profile"])
        return 1
    if a.check_urls:
        return check_urls(cfg, data_dir)
    started = a.started or now_iso()
    stats = {}
    code = run(cfg, data_dir, set(a.only.split(",")) if a.only else None, fast=a.fast, workers=max(1, min(4, a.workers)), stats=stats)
    if a.trigger and code == 0:
        record_run(data_dir, a.trigger, "fast" if a.fast else "slow", started, stats)
    return code


if __name__ == "__main__":
    sys.exit(main())
