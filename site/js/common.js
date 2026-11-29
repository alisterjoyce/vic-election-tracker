/* Shared helpers for every page: data loading, theme, formats, party palette,
   header chrome (search, key-dates strip), watchlist, poll smoothing, seat-outlook maths, footer.
   Conventions (palette, formats, copyright) are documented in CLAUDE.md. */
(function () {
  "use strict";

  // The site root (where index.html lives), so pages in subfolders such as data/ load the same files.
  const ROOT = new URL("..", document.currentScript ? document.currentScript.src : location.href);

  // Colours are CSS variables (style.css); unlisted parties fall back to --p-oth.
  const PARTIES = {
    ALP: { name: "Labor", color: "--p-alp" },
    LNP: { name: "Liberal/National", color: "--p-lnp" },
    LIB: { name: "Liberal", color: "--p-lib" },
    NAT: { name: "Nationals", color: "--p-nat" },
    GRN: { name: "Greens", color: "--p-grn" },
    ONP: { name: "One Nation", color: "--p-onp" },
    LCV: { name: "Legalise Cannabis", color: "--p-lcv" },
    VS: { name: "Victorian Socialists", color: "--p-vs" },
    AJP: { name: "Animal Justice", color: "--p-ajp" },
    LBT: { name: "Libertarian", color: "--p-lbt" },
    FF: { name: "Family First", color: "--p-ff" },
    ND: { name: "New Democrats", color: "--p-oth" },
    WEST: { name: "West Party", color: "--p-oth" },
    SAL: { name: "Socialist Alliance", color: "--p-oth" },
    SFF: { name: "Shooters, Fishers and Farmers", color: "--p-oth" },
    DLP: { name: "Democratic Labour", color: "--p-oth" },
    SUS: { name: "Sustainable Australia", color: "--p-oth" },
    ILAB: { name: "Independent Labor", color: "--p-ind" },
    IND: { name: "Independent", color: "--p-ind" },
    OTH: { name: "Other", color: "--p-oth" },
  };

  // Neutral ordering (CLAUDE.md, "Neutral ordering"). Parties, wherever several are listed (legends, tables, filters,
  // bars): one fixed order, alphabetical by the party's name, with independents and "Other" last. Never by polls,
  // odds or seats held.
  const PARTY_LAST = ["ILAB", "IND", "OTH"];
  function partyOrder(a, b) {
    const la = PARTY_LAST.indexOf(a), lb = PARTY_LAST.indexOf(b);
    if (la !== lb) return la - lb;   // -1 (not an independent or Other) sorts first
    return ((PARTIES[a] && PARTIES[a].name) || a || "").localeCompare((PARTIES[b] && PARTIES[b].name) || b || "");
  }
  // The ordering rule for anything that shows a number per party or candidate (a seat count, a vote share, a win
  // chance, a price as a chance): largest first, ties in the fixed party order; items without a number last.
  // byValue(value, key) -> comparator; value(item) is the number, key(item) the party or bloc code (default: the item).
  function byValue(value, key = (x) => x) {
    return (a, b) => {
      const va = value(a), vb = value(b);
      const na = va == null || Number.isNaN(va), nb = vb == null || Number.isNaN(vb);
      if (na !== nb) return na ? 1 : -1;
      return (na ? 0 : vb - va) || partyOrder(key(a), key(b));
    };
  }
  // Candidates: the VEC's ballot order (ballot_position: for the Council, the position among all the region's
  // candidates, groups in letter order then ungrouped), else alphabetical by surname, then given names.
  function surnameOf(c) {
    if (c.ballot_name && c.ballot_name.includes(",")) return c.ballot_name.split(",")[0].trim();
    const parts = givenFirst(c.name || "").trim().split(/\s+/);
    return parts[parts.length - 1] || "";
  }
  function candidateOrder(a, b) {
    const pa = a.ballot_position ?? Infinity, pb = b.ballot_position ?? Infinity;
    if (pa !== pb) return pa - pb;
    return surnameOf(a).localeCompare(surnameOf(b), "en-AU", { sensitivity: "base" })
      || givenFirst(a.name || "").localeCompare(givenFirst(b.name || ""), "en-AU", { sensitivity: "base" });
  }

  // Short labels where the code alone would mislead (LNP is a Queensland party).
  const SHORT = { LNP: "L/NP", ILAB: "Ind. Labor" };
  const COALITION = ["LNP", "LIB", "NAT"];

  const STATUSES = {
    announced: "Announced",
    reported: "Reported",
    endorsed: "Endorsed",
    vec_nominated: "VEC-nominated",
    withdrawn: "Withdrawn",
    superseded: "Superseded",
    not_standing: "Not standing",
  };

  const cache = {};

  function loadJSON(name) {
    if (!cache[name]) {
      cache[name] = fetch(new URL(`data/${name}.json`, ROOT), { cache: "no-cache" }).then((r) => {
        if (!r.ok) throw new Error(`${name}.json: HTTP ${r.status}`);
        return r.json();
      });
    }
    return cache[name];
  }

  // Election night: data/<name>.json past every cache (a ?t= cache-buster and no-store), replacing the page's copy.
  function loadFresh(name) {
    const p = fetch(new URL(`data/${name}.json?t=${Date.now()}`, ROOT), { cache: "no-store" }).then((r) => {
      if (!r.ok) throw new Error(`${name}.json: HTTP ${r.status}`);
      return r.json();
    });
    p.then(() => { cache[name] = p; }, () => {});
    return p;
  }

  // Checks data/<name>.json every `every` ms while the page is visible (and as soon as it's shown again), and calls
  // onChange(doc) whenever its `updated` differs from the last one seen (`seen`: the copy the page drew from).
  const RESULTS_POLL_MS = 60000;
  function pollJSON(name, every, onChange, seen) {
    let last = seen;
    let busy = false;
    const tick = () => {
      if (document.hidden || busy) return;
      busy = true;
      loadFresh(name).then((doc) => {
        if (doc && doc.updated && doc.updated !== last) { last = doc.updated; onChange(doc); }
      }).catch(() => {}).finally(() => { busy = false; });
    };
    setInterval(tick, every);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });
  }

  // "Updated 7:42 pm" (Melbourne time) from an ISO time.
  function updatedLabel(iso) {
    if (!iso) return "";
    const t = new Date(iso).toLocaleTimeString("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", minute: "2-digit" });
    return `Updated ${t.replace(/\s+/g, " ").toLowerCase()}`;
  }

  function escapeHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[c]);
  }

  function partyName(code) {
    return (PARTIES[code] && PARTIES[code].name) || code || "Unknown";
  }

  function partyShort(code) {
    return SHORT[code] || code || "?";
  }

  function partyVar(code) {
    return (PARTIES[code] && PARTIES[code].color) || "--p-oth";
  }

  function partyColor(code) {
    return getComputedStyle(document.documentElement).getPropertyValue(partyVar(code)).trim();
  }

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function partyBadge(code, { full = true } = {}) {
    const label = full ? partyName(code) : partyShort(code);
    return `<span class="party" style="--party-color: var(${partyVar(code)})" title="${escapeHtml(partyName(code))}">${escapeHtml(label)}</span>`;
  }

  function statusBadge(status) {
    const label = STATUSES[status] || status || "Unknown";
    const cls = STATUSES[status] ? status : "neutral";
    return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
  }

  function slugify(s) {
    return String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }

  /* ---- Formats (CLAUDE.md: "22 Oct 2026", margins to 1 dp, signed swings, prices as 1.72) ---- */
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function parseDate(iso) {
    // Date-only strings are treated as local midnight so they don't shift a day.
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      const [y, m, d] = iso.split("-").map(Number);
      return new Date(y, m - 1, d);
    }
    return new Date(iso);
  }

  // "22 Oct 2026". Accepts "YYYY-MM-DD", an ISO timestamp or a Date.
  function fmtDate(value) {
    if (!value) return "";
    const d = value instanceof Date ? value : parseDate(value);
    if (isNaN(d)) return "";
    return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  }

  // "Oct 2026" (chart axes)
  function fmtMonth(value) {
    const d = value instanceof Date ? value : new Date(value);
    return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  }

  // Melbourne wall-clock parts for a timestamp.
  function melbourneParts(date) {
    const parts = {};
    new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Melbourne", year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short",
    }).formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
    return parts;
  }

  // "Data updated 31 Oct 2026, 6:04 am Melbourne time" (footer and the home page's headline card).
  function dataUpdatedText(iso) {
    const p = melbourneParts(new Date(iso));
    return `Data updated ${Number(p.day)} ${MONTHS[Number(p.month) - 1]} ${p.year}, ${p.hour}:${p.minute} ${(p.dayPeriod || "").toLowerCase()} Melbourne time`;
  }

  // "30 Oct 2026, 1:18 pm AEDT" in Melbourne time.
  function fmtDateTime(iso) {
    const p = melbourneParts(new Date(iso));
    return `${Number(p.day)} ${MONTHS[Number(p.month) - 1]} ${p.year}, ${p.hour}:${p.minute} ${(p.dayPeriod || "").toLowerCase()} ${p.timeZoneName || ""}`.trim();
  }

  // Today's date in Melbourne as "YYYY-MM-DD".
  function melbourneToday(now = new Date()) {
    const p = melbourneParts(now);
    return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
  }

  // Whole calendar days from date a to date b ("YYYY-MM-DD").
  function daysBetween(a, b) {
    const utc = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
    return Math.round((utc(b) - utc(a)) / 86400000);
  }

  const fmt1 = (n) => Number(n).toFixed(1);
  const fmtPrice = (p) => (p == null ? "" : Number(p).toFixed(2));
  const fmtMargin = (party, pct) => `${partyShort(party)} ${fmt1(pct)}`;
  // "+9.7" / "−2.1" (true minus sign)
  const fmtSwing = (v) => `${v >= 0 ? "+" : "−"}${fmt1(Math.abs(v))}`;

  /* ---- Poll of polls (shared by the home chart and the seat outlook) ---- */
  const DAY = 86400000;
  const BANDWIDTH_DAYS = 21; // standard deviation of the Gaussian smoothing kernel

  // Polls sorted by fieldwork midpoint, each with a timestamp `t`.
  function preparePolls(pollData) {
    return ((pollData && pollData.polls) || [])
      .filter((p) => p.end_date)
      .map((p) => {
        const end = parseDate(p.end_date).getTime();
        const start = p.start_date ? parseDate(p.start_date).getTime() : end;
        return { ...p, t: (start + end) / 2 };
      })
      .sort((a, b) => a.t - b.t);
  }

  // Which polls the average leaves out, following electiontracker.au's published rule (its poll methodology,
  // rules D and G: https://github.com/coldix/elections/blob/main/docs/poll-methodology.md): polls commissioned by a
  // party, union or advocacy group, and polls whose sample is under 800 or not published. polls.json's
  // commissioned_by.category says who paid. Returns the reason, or null when the poll counts.
  const AVG_MIN_SAMPLE = 800;
  const AVG_EXCLUDED = { party: "a party", union: "a union", advocacy: "an advocacy group" };
  function pollExclusion(p) {
    const cat = p && p.commissioned_by && p.commissioned_by.category;
    if (AVG_EXCLUDED[cat]) return `Commissioned by ${AVG_EXCLUDED[cat]}`;
    if (!p.sample_size) return "Sample size not published";
    if (p.sample_size < AVG_MIN_SAMPLE) return `Sample under ${AVG_MIN_SAMPLE.toLocaleString("en-AU")}`;
    return null;
  }
  // "Media: Herald Sun", "Party: Victorian Greens", "Pollster's own poll", "Not stated".
  const COMMISSION_LABELS = { media: "Media", pollster: "Pollster's own poll", party: "Party", union: "Union", advocacy: "Advocacy group" };
  function commissionLabel(p) {
    const c = (p && p.commissioned_by) || {};
    const cat = COMMISSION_LABELS[c.category];
    const name = c.name || (p && p.client);
    if (!cat) return name || "Not stated";
    return name && c.category !== "pollster" ? `${cat}: ${name}` : cat;
  }

  // Centred Gaussian-kernel average of value(p), weighted by sqrt(sample size), over the polls pollExclusion keeps.
  // Returns daily points [{x: time, y: value, lo, hi}] from the first to the last poll (lo-hi: the 95% interval).
  function smoothedSeries(polls, value) {
    const pts = polls.filter((p) => !pollExclusion(p) && value(p) != null);
    if (!pts.length) return [];
    const tauAll = seriesTau2(pts, value);
    const out = [];
    const first = pts[0].t, last = pts[pts.length - 1].t;
    const days = Math.ceil((last - first) / DAY);
    for (let i = 0; i <= days; i++) {
      const pt = kernelPoint(pts, Math.min(first + i * DAY, last), value, tauAll);
      if (pt) out.push(pt);
    }
    return out;
  }

  // The 95% interval is the weighted average's standard error, sqrt(sum w^2 (s_i^2 + tau^2)) / sum w, times 1.96.
  // s_i^2 = v(100 - v) / n is each poll's sampling variance (n = its sample, 1,000 where none is published). tau^2 is
  // how far polls spread around the average beyond what sampling explains: the spread of the polls in the window
  // less their sampling variance, pooled with the same figure for the whole series (worth TAU_PRIOR polls), so a
  // window holding one or two polls doesn't swing between nothing and everything. It leaves out error that every
  // pollster shares.
  const Z95 = 1.96;
  const TAU_PRIOR = 2;
  const sampling2 = (y, n) => { const v = Math.min(Math.max(y, 0.5), 99.5); return (v * (100 - v)) / n; };
  function kernelWeights(pts, t, value) {
    const bw = BANDWIDTH_DAYS * DAY;
    const near = [];
    for (const p of pts) {
      const z = (t - p.t) / bw;
      if (Math.abs(z) > 3) continue;
      const n = p.sample_size || 1000;
      const y = value(p);
      near.push([Math.exp(-0.5 * z * z) * Math.sqrt(n / 1000), y, sampling2(y, n)]);
    }
    return near;
  }
  // The whole series' tau^2: each poll's squared distance from the average at its own date, less its sampling variance.
  function seriesTau2(pts, value) {
    let sum = 0;
    pts.forEach((p) => {
      const near = kernelWeights(pts, p.t, value);
      const w = near.reduce((a, [wt]) => a + wt, 0);
      const mean = near.reduce((a, [wt, y]) => a + wt * y, 0) / w;
      sum += (value(p) - mean) ** 2 - sampling2(value(p), p.sample_size || 1000);
    });
    return pts.length > 1 ? Math.max(0, (sum / pts.length) * (pts.length / (pts.length - 1))) : 0;
  }

  // The average at time t, rounded to one decimal, with its 95% interval {lo, hi}, or null when no poll is within
  // 3 bandwidths. tauAll: seriesTau2 for the same polls.
  function kernelPoint(pts, t, value, tauAll = 0) {
    const near = kernelWeights(pts, t, value);
    let w = 0, v = 0, w2 = 0;
    near.forEach(([wt, y]) => { w += wt; v += wt * y; w2 += wt * wt; });
    if (w <= 0) return null;
    const mean = v / w;
    const nEff = (w * w) / w2;
    let spread = 0, sampling = 0;
    near.forEach(([wt, y, s2]) => { spread += wt * (y - mean) ** 2; sampling += wt * s2; });
    // (nEff - 1) x the window's own estimate, nEff/(nEff-1) x spread/w - sampling/w, written so it never divides by ~0.
    const local = (nEff * spread) / w - ((nEff - 1) * sampling) / w;
    const tau2 = Math.max(0, (TAU_PRIOR * tauAll + local) / (TAU_PRIOR + nEff - 1));
    const se = Math.sqrt(near.reduce((a, [wt, , s2]) => a + wt * wt * (s2 + tau2), 0)) / w;
    const r1 = (x) => Math.round(x * 10) / 10;
    return { x: t, y: r1(mean), lo: r1(mean - Z95 * se), hi: r1(mean + Z95 * se) };
  }

  // "46.0–48.6": a point's 95% interval, or "" when it has none.
  const fmtRange = (pt) => (pt && pt.lo != null ? `${pt.lo.toFixed(1)}–${pt.hi.toFixed(1)}` : "");

  // The last point of smoothedSeries(polls, value) (at the newest poll with a value) without the whole series.
  function smoothedLatest(polls, value) {
    const pts = polls.filter((p) => !pollExclusion(p) && value(p) != null);
    return pts.length ? kernelPoint(pts, pts[pts.length - 1].t, value, seriesTau2(pts, value)) : null;
  }

  // Polls that set a new high or low for a party when they came out. polls: preparePolls output; keys: party
  // codes; value(p, key): the figure or null. Polls are taken in order of fieldwork end. A record needs at least
  // RECORD_MIN_PRIOR earlier polls with that party (so the first few polls of the term don't all count), and a
  // tie doesn't set one. Returns Map poll id -> [{key, kind: "high" | "low", value, prev, prevPoll, current, n}]:
  // prev/prevPoll are the record it broke; current is true while no later poll has gone past it; n is how
  // many polls carry that party's figure.
  const RECORD_MIN_PRIOR = 5;
  function pollRecords(polls, keys, value) {
    const order = [...polls].sort((a, b) => (a.end_date < b.end_date ? -1 : a.end_date > b.end_date ? 1 : a.t - b.t));
    const out = new Map();
    keys.forEach((key) => {
      let lo = null, hi = null, n = 0;
      const found = [];
      order.forEach((p) => {
        const v = value(p, key);
        if (v == null || isNaN(v)) return;
        if (n >= RECORD_MIN_PRIOR) {
          if (v < lo.v) found.push({ poll: p, key, kind: "low", value: v, prev: lo.v, prevPoll: lo.p });
          if (v > hi.v) found.push({ poll: p, key, kind: "high", value: v, prev: hi.v, prevPoll: hi.p });
        }
        if (!lo || v < lo.v) lo = { v, p };
        if (!hi || v > hi.v) hi = { v, p };
        n++;
      });
      found.forEach((r) => {
        r.current = r.poll === (r.kind === "low" ? lo.p : hi.p);
        r.n = n;
        if (!out.has(r.poll.id)) out.set(r.poll.id, []);
        out.get(r.poll.id).push(r);
      });
    });
    return out;
  }

  /* ---- Seat outlook maths (district page and My seats) ---- */
  // Statewide swing to the Coalition: current poll-of-polls L/NP 2PP minus
  // the previous election's L/NP 2PP.
  function statewideSwing(meta, pollData) {
    const prev = meta && meta.previous_election;
    const base = prev && prev.tpp && prev.tpp.LNP;
    const series = smoothedSeries(preparePolls(pollData), (p) => (p.tpp && p.tpp.LNP != null ? p.tpp.LNP : null));
    if (base == null || !series.length) return null;
    const current = series[series.length - 1].y;
    return { current, base, swing: current - base, year: (prev.date || "").slice(0, 4) };
  }

  // Uniform swing applied to a Labor-v-Coalition margin; null for other contests.
  function swingAdjusted(m, s) {
    if (!m || m.pct == null || !s) return null;
    if (m.party === "ALP" && COALITION.includes(m.vs)) {
      const after = m.pct - s.swing;   // Labor's margin after the swing
      return { before: fmtMargin("ALP", m.pct), after: after >= 0 ? fmtMargin("ALP", after) : fmtMargin(m.vs, -after),
               winner: after >= 0 ? "ALP" : m.vs };
    }
    if (COALITION.includes(m.party) && m.vs === "ALP") {
      const after = m.pct + s.swing;   // Coalition's margin after the swing
      return { before: fmtMargin(m.party, m.pct), after: after >= 0 ? fmtMargin(m.party, after) : fmtMargin("ALP", -after),
               winner: after >= 0 ? m.party : "ALP" };
    }
    return null;
  }

  // Seats at a uniform swing, by the pendulum's rule: Labor-v-Coalition contests swing, every other
  // contest stays with its holder. Returns {winners: {district id: party}, tally: {bloc: seats}}.
  const BLOCS = ["GRN", "ALP", "LNP", "ONP", "OTH"];   // partyOrder: Greens, Labor, Liberal/National, One Nation, Others
  const blocOf = (p) => (COALITION.includes(p) ? "LNP" : BLOCS.includes(p) ? p : "OTH");
  // Upper-house groups' quotas filled: one bar each, a full quota at the first tick (half way), two at the end.
  function quotaBars(groups) {
    return `<ul class="quota-bars">${groups.map((g) => `<li><span class="qb-name">${escapeHtml(g.name || partyName(g.party))}</span>
      <span class="qb-track"><span class="qb-fill" style="width:${Math.min(100, 50 * g.quotas)}%;background:var(${partyVar(g.party)})"></span><span class="qb-one" title="One quota"></span></span>
      <span class="qb-num">${Number(g.quotas).toFixed(2)}</span></li>`).join("")}</ul>`;
  }
  // A seat model's credit, linked to its page: "Australian Election Forecasts (aeforecasts.com)" wherever it's shown.
  const modelLink = (m) => `<a href="${escapeHtml(m.source_url || "#")}" rel="noopener" target="_blank">${escapeHtml(m.credit || m.name)}</a>`;
  function projectSeats(districts, s) {
    const winners = {}, tally = Object.fromEntries(BLOCS.map((b) => [b, 0]));
    districts.forEach((d) => {
      const adj = swingAdjusted(d.margin, s);
      const w = adj ? adj.winner : (d.margin && d.margin.party) || d.party;
      winners[d.id] = w;
      tally[blocOf(w)]++;
    });
    return { winners, tally };
  }

  // Seat totals from every current model in seat_models.json (currentModel), and per bloc the median, lowest and highest
  // across them: the home page's seat projection and both home share cards. A forecast counts its expected seats
  // (the sum of its win chances), a projection its published totals, an MRP its predicted winners (only with a
  // winner in all 88 seats). A bloc a model doesn't give (a projection's Others, unless its totals make 88) is
  // left out of that bloc's figures. Returns {models: [{model, seats: {bloc: n | null}, when, basis}], summary:
  // {bloc: {median, lo, hi, n}}}.
  const ASSEMBLY_SEATS = 88;
  // A model the pages count: published, and not replaced by a newer one from the same source (an older MRP stays in
  // seat_models.json as history, with superseded_by).
  const currentModel = (m) => !!(m && m.published && !m.superseded_by);
  // An older model only partly replaced (updated_by: the newer one from the same pollster, published for some seats)
  // still counts, but in a seat the newer one gives a winner or runner-up for, the newer one is used instead.
  function replacedIn(doc, m, districtId) {
    if (!m || !m.updated_by) return false;
    const newer = ((doc && doc.models) || []).find((x) => x.id === m.updated_by);
    return !!(newer && currentModel(newer) && ((doc && doc.seats) || [])
      .some((r) => r.model === newer.id && r.district === districtId && (r.winner || r.runner_up)));
  }
  function modelSeats(doc) {
    const rows = (doc && doc.seats) || [];
    const models = [];
    ((doc && doc.models) || []).filter(currentModel).forEach((m) => {
      let seats = null, when = "", basis = "";
      if (m.kind === "forecast" && m.expected_seats) {
        seats = Object.fromEntries(BLOCS.map((b) => [b, Number(m.expected_seats[b] || 0)]));
        when = m.model_date ? `model of ${fmtDate(m.model_date)}` : "";
        basis = "expected seats";
      } else if (m.kind === "projection" && m.totals) {
        seats = Object.fromEntries(BLOCS.map((b) => [b, m.totals[b] != null ? Number(m.totals[b]) : null]));
        const known = BLOCS.reduce((sum, b) => sum + (seats[b] || 0), 0);
        if (seats.OTH == null && known === ASSEMBLY_SEATS) seats.OTH = 0;
        when = m.published_date ? `published ${fmtDate(m.published_date)}` : "";
        basis = `seat totals${m.totals.toss_up ? ` (${m.totals.toss_up} toss-ups)` : ""}`;
      } else if (m.kind === "mrp") {
        const won = rows.filter((r) => r.model === m.id && r.winner);
        if (won.length === ASSEMBLY_SEATS) {
          seats = Object.fromEntries(BLOCS.map((b) => [b, 0]));
          won.forEach((r) => { seats[blocOf(r.winner)]++; });
          when = m.published_date ? `published ${fmtDate(m.published_date)}` : m.fieldwork ? `fieldwork ${m.fieldwork}` : "";
          basis = "predicted winners";
        }
      }
      if (seats) models.push({ model: m, seats, when, basis });
    });
    const summary = {};
    BLOCS.forEach((b) => {
      const v = models.map((x) => x.seats[b]).filter((n) => n != null).sort((x, y) => x - y);
      if (!v.length) return;
      const k = v.length;
      summary[b] = { median: k % 2 ? v[(k - 1) / 2] : (v[k / 2 - 1] + v[k / 2]) / 2, lo: v[0], hi: v[k - 1], n: k };
    });
    return { models, summary };
  }

  /* ---- Seat graphics: the hemicycle and the seat-range chart (home, results, pendulum, prediction, share cards) ---- */
  const BLOC_LABEL = { GRN: "Greens", ALP: "Labor", LNP: "Coalition", ONP: "One Nation", OTH: "Others", UND: "Undecided" };
  const BLOC_COLOR = { GRN: "GRN", ALP: "ALP", LNP: "LNP", ONP: "ONP", OTH: "IND" };   // colour codes: Others in the independents' teal

  // Whole seats from fractional counts (e.g. the models' medians): each bloc gets its whole part, then the seats
  // left go to the largest fractions, up to the rounded total (scaled down if it exceeds `total`). Any seats short of
  // `total` stay unplaced. {bloc: n} -> {bloc: whole n}.
  function apportion(values, total = ASSEMBLY_SEATS) {
    const keys = Object.keys(values).filter((k) => values[k] > 0);
    const sum = keys.reduce((s, k) => s + values[k], 0);
    const scale = sum > total ? total / sum : 1;
    const target = Math.min(total, Math.round(sum * scale));
    const out = {}, rem = [];
    keys.forEach((k) => { const v = values[k] * scale; out[k] = Math.floor(v); rem.push([v - out[k], k]); });
    let left = target - keys.reduce((s, k) => s + out[k], 0);
    rem.sort((a, b) => b[0] - a[0] || BLOCS.indexOf(a[1]) - BLOCS.indexOf(b[1]));
    for (let i = 0; left > 0 && rem.length; i = (i + 1) % rem.length, left--) out[rem[i][1]]++;
    return out;
  }

  // An 88-dot half circle: rows of seats from the inside out, filled left to right by angle, so each party is a
  // wedge. segments: [{code (party colour code), n, outline (true: leading, not called)}] in the order drawn
  // (callers pass the largest party first, by byValue); seats beyond them are grey (undecided or unplaced). The majority seat is marked with a
  // radial line. Returns an inline SVG string that follows the theme (colours are CSS variables).
  function hemicycle({ segments = [], total = ASSEMBLY_SEATS, majority = 45, label = "", rows = 5, className = "" } = {}) {
    const R = 100, r0 = 40;
    const radii = Array.from({ length: rows }, (_, i) => r0 + ((R - r0) * i) / (rows - 1));
    const sumR = radii.reduce((a, b) => a + b, 0);
    const raw = radii.map((r) => (total * r) / sumR);
    const per = raw.map(Math.floor);
    let left = total - per.reduce((a, b) => a + b, 0);
    raw.map((v, i) => [v - per[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { per[i]++; left--; } });
    const pts = [];
    radii.forEach((r, i) => {
      const n = per[i];
      for (let j = 0; j < n; j++) {
        const a = Math.PI * (1 - (n === 1 ? 0.5 : j / (n - 1)));
        pts.push({ a, r, x: r * Math.cos(a), y: -r * Math.sin(a) });
      }
    });
    pts.sort((p, q) => q.a - p.a || p.r - q.r);   // left to right; inside first where angles tie
    const dotR = Math.min((Math.PI * R) / (per[rows - 1] - 1), (R - r0) / (rows - 1)) * 0.42;
    const fills = [];
    segments.forEach((s) => { for (let k = 0; k < s.n && fills.length < total; k++) fills.push(s); });
    const dots = pts.map((p, i) => {
      const s = fills[i];
      const style = !s ? "fill:var(--border)"
        : s.outline ? `fill:var(--surface);stroke:var(${partyVar(s.code)});stroke-width:${(dotR * 0.42).toFixed(2)}`
          : `fill:var(${partyVar(s.code)})`;
      const rr = s && s.outline ? dotR * 0.8 : dotR;
      return `<circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="${rr.toFixed(2)}" style="${style}"/>`;
    }).join("");
    const a1 = pts[majority - 1].a, a2 = pts[Math.min(majority, total - 1)].a, am = (a1 + a2) / 2;
    const line = (r) => `${(r * Math.cos(am)).toFixed(2)} ${(-r * Math.sin(am)).toFixed(2)}`;
    const pad = dotR + 2;
    return `<svg class="hemi${className ? ` ${className}` : ""}" viewBox="${-R - pad} ${-R - pad - 10} ${2 * (R + pad)} ${R + 2 * pad + 10}" role="img" aria-label="${escapeHtml(label)}" focusable="false">
      ${dots}<path d="M${line(r0 - pad)} L${line(R + pad + 2)}" style="stroke:var(--text);stroke-width:1.6"/>
      <text x="${(R + pad + 8) * Math.cos(am)}" y="${-(R + pad + 6) * Math.sin(am)}" text-anchor="middle" style="fill:var(--muted);font-size:9px;font-family:var(--font-body)">${majority}</text></svg>`;
  }

  // Seat-range chart: one row per bloc (largest median first, by byValue; a bloc every model puts under half a seat is left
  // out), the span from the lowest to the highest model, a dot at the median, on an 88-seat scale with the
  // majority line; then the key. ms: modelSeats(). Returns HTML (style.css .mv*).
  function seatRangeChart(ms, { seats = ASSEMBLY_SEATS, majority = 45, what = "Seat projection" } = {}) {
    const blocs = BLOCS.filter((b) => ms.summary[b] && ms.summary[b].hi >= 0.5).sort(byValue((b) => ms.summary[b].median));   // largest median first
    const r = Math.round;
    const pos = (n) => `${((100 * Math.min(n, seats)) / seats).toFixed(2)}%`;
    const fig = (s) => (r(s.lo) === r(s.hi) ? `${r(s.median)}` : `${r(s.median)} (${r(s.lo)} to ${r(s.hi)})`);
    const rows = blocs.map((b) => {
      const s = ms.summary[b], v = partyVar(BLOC_COLOR[b]);
      return `<div class="mv-row"><span class="mv-name">${BLOC_LABEL[b]}</span>
        <span class="mv-track"><span class="mv-range" style="left:${pos(s.lo)};width:calc(${pos(s.hi)} - ${pos(s.lo)});background:var(${v})"></span><span class="hb-majority" style="left:${pos(majority)}"></span><span class="mv-mid" style="left:${pos(s.median)};background:var(${v})"></span></span>
        <span class="mv-num"><b>${r(s.median)}</b>${r(s.lo) !== r(s.hi) ? ` <span class="mv-rng">${r(s.lo)}–${r(s.hi)}</span>` : ""}</span></div>`;
    }).join("");
    const label = `${what}: median of ${ms.models.length} seat models, with the lowest and highest: ${blocs.map((b) => `${BLOC_LABEL[b]} ${fig(ms.summary[b])}`).join(", ")}. ${majority} seats needed for a majority.`;
    return `<div class="mv" role="img" aria-label="${escapeHtml(label)}">${rows}</div>
      <ul class="hb-key"><li><span class="mv-key-mid"></span>Median of ${ms.models.length} models</li><li><span class="mv-key-rng"></span>Lowest to highest</li><li class="hb-maj-key"><span class="hb-maj-mark"></span>${majority} for a majority</li></ul>`;
  }

  // Each seat's calls from the sources that rate seats one by one: every current seat model with a winner per
  // seat (forecasts first, so Australian Election Forecasts, then the YouGov MRP) and Sportsbet's outright favourite
  // (not joint favourites or a partial market). RedBridge publishes statewide totals only, so it makes no seat calls.
  // {district id: {calls: [{source, label, party}], pick, agree, disagree}}: pick is the party most sources name (a
  // tie goes to the source listed first), agree how many name it, disagree how many name someone else. A joint
  // Coalition call (LNP) agrees with a Liberal or a National one. Used by the prediction page and the home map.
  function seatCalls(modelsDoc, oddsDoc) {
    const out = {};
    const add = (id, c) => { (out[id] = out[id] || { calls: [] }).calls.push(c); };
    const models = ((modelsDoc && modelsDoc.models) || []).filter((m) => currentModel(m) && (m.kind === "forecast" || m.kind === "mrp"))
      .sort((a, b) => (a.kind === "forecast" ? 0 : 1) - (b.kind === "forecast" ? 0 : 1));
    models.forEach((m) => ((modelsDoc && modelsDoc.seats) || []).filter((r) => r.model === m.id && r.winner && !replacedIn(modelsDoc, m, r.district))
      .forEach((r) => add(r.district, { source: m.id, label: m.name, party: r.winner })));
    ((oddsDoc && oddsDoc.seats) || []).forEach((s) => {
      if (s.favourite && !s.partial && !(s.joint_favourites || []).length) add(s.district, { source: "sportsbet", label: "Sportsbet favourite", party: s.favourite });
    });
    const same = (a, b) => a === b || (a === "LNP" && COALITION.includes(b)) || (b === "LNP" && COALITION.includes(a));
    Object.values(out).forEach((e) => {
      let best = null, n = -1;
      e.calls.forEach((c) => { const k = e.calls.filter((x) => same(x.party, c.party)).length; if (k > n) { best = c.party; n = k; } });
      e.pick = best; e.agree = n; e.disagree = e.calls.length - n;
    });
    return out;
  }

  // The models' medians as a hemicycle (home page, weekly card), whole seats by apportion().
  function modelsHemicycle(ms, opts = {}) {
    const med = Object.fromEntries(BLOCS.filter((b) => ms.summary[b]).map((b) => [b, ms.summary[b].median]));
    const whole = apportion(med);
    const segments = BLOCS.filter((b) => whole[b]).sort(byValue((b) => whole[b])).map((b) => ({ code: BLOC_COLOR[b], n: whole[b], bloc: b }));   // largest first
    return hemicycle({ segments, label: `Hemicycle of the 88 seats: the models' medians, rounded to whole seats: ${segments.map((s) => `${BLOC_LABEL[s.bloc]} ${s.n}`).join(", ")}. 45 seats needed for a majority.`, ...opts });
  }

  /* ---- Candidates: ids, headshots and initials avatars ---- */
  // "<district or region id>/<slug of Given Surname>", matching scripts/build_headshots.py.
  function givenFirst(name) {
    if (!name || !name.includes(",")) return name || "";
    const [sur, ...rest] = name.split(",");
    return `${rest.join(",").trim()} ${sur.trim()}`;
  }

  function candidateId(seat, name) {
    return `${seat}/${slugify(givenFirst(name))}`;
  }

  let headshots = null;
  function loadHeadshots() {
    if (!headshots) {
      headshots = loadJSON("headshots")
        .then((d) => Object.fromEntries((d.headshots || []).map((h) => [h.id, h])))
        .catch(() => ({}));
    }
    return headshots;
  }

  function initials(name) {
    const parts = givenFirst(name).replace(/[^\p{L}\s'-]/gu, " ").split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
  }

  // Text on a party colour: black or white, whichever contrasts more (WCAG AA for every party, light and dark).
  // inkVar is for the page (a CSS variable, so it follows the theme toggle: --ink-* in style.css);
  // inkFor is the current theme's colour itself, for canvas.
  function inkVar(code) {
    return `var(${partyVar(code).replace("--p-", "--ink-")})`;
  }
  function inkFor(code) {
    const set = getComputedStyle(document.documentElement).getPropertyValue(partyVar(code).replace("--p-", "--ink-")).trim();
    if (set) return set;
    const m = (partyColor(code) || "").match(/^#?([0-9a-f]{6})$/i);
    if (!m) return "#fff";
    const n = parseInt(m[1], 16);
    const lin = (c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
    const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    return lum > 0.179 ? "#000" : "#fff";   // 0.179: where black and white contrast equally
  }

  // Photo if one exists (from a loadHeadshots() map), otherwise a party-colour initials circle.
  function avatar(shots, seat, name, party, { size = 40 } = {}) {
    const shot = shots && shots[candidateId(seat, name)];
    const style = `width:${size}px;height:${size}px`;
    if (shot) {
      const src = size > 120 ? shot.files["320"] : shot.files["160"];
      // Large photos are a profile's main image (its LCP): fetch them straight away.
      const load = size > 120 ? 'fetchpriority="high"' : 'loading="lazy" decoding="async"';
      return `<img class="avatar" src="${escapeHtml(src)}" alt="" width="${size}" height="${size}" ${load} style="${style}" title="Photo: ${escapeHtml(shot.source.credit)}">`;
    }
    return `<span class="avatar avatar-initials" aria-hidden="true" style="${style};font-size:${Math.round(size * 0.38)}px;background:var(${partyVar(party)});color:${inkVar(party)}">${escapeHtml(initials(name))}</span>`;
  }

  // "Photos: Victorian Labor (Jane Citizen), ..." for the photos shown in a list. Names are the
  // tracker's spelling (ABC is the authority), not the spelling published with the photo.
  function photoCredits(shots, people) {
    const used = people.map(([seat, name]) => {
      const shot = shots && shots[candidateId(seat, name)];
      return shot && { shot, name };
    }).filter(Boolean);
    if (!used.length) return "";
    const byCredit = {};
    used.forEach((u) => { (byCredit[u.shot.source.credit] = byCredit[u.shot.source.credit] || []).push(u); });
    return `<p class="photo-credits muted small">Photos: ${Object.entries(byCredit).map(([credit, list]) =>
      `${escapeHtml(credit)} (${list.map((u) => `<a href="${escapeHtml(u.shot.source.page)}" rel="noopener" target="_blank">${escapeHtml(u.name)}</a>`).join(", ")})`).join("; ")}.</p>`;
  }

  function profileHref(seat, name) {
    return `candidate.html#${candidateId(seat, name)}`;
  }

  // Name linked to the candidate's profile page.
  function profileLink(seat, name, label = name) {
    return `<a class="profile-link" href="${escapeHtml(profileHref(seat, name))}">${escapeHtml(label)}</a>`;
  }

  const isPlaceholder = (name) => /^TB[CD]$/i.test(String(name || "").trim());

  // Everyone with a profile: active candidates (both houses), upper-house ticket
  // names and current MLCs, merged by candidate id. Earlier sources win per field:
  // tickets, then candidates.json, then the MLC list.
  function buildPeople(cd, rd, dd) {
    const districts = Object.fromEntries(((dd && dd.districts) || []).map((d) => [d.id, d]));
    const regions = Object.fromEntries(((rd && rd.regions) || []).map((r) => [r.id, r]));
    const byId = new Map();
    const add = (seat, name, fields) => {
      if (!name || isPlaceholder(name)) return;
      const id = candidateId(seat, name);
      let p = byId.get(id);
      if (!p) {
        const place = districts[seat] || regions[seat] || {};
        p = { id, name, seat, house: districts[seat] ? "lower" : "upper", seatName: place.name || seat };
        byId.set(id, p);
      }
      Object.entries(fields).forEach(([k, v]) => { if (v != null && p[k] == null) p[k] = v; });
    };
    Object.values(regions).forEach((r) => (r.tickets || []).forEach((t) => (t.candidates || []).forEach((name, i) =>
      add(r.id, name, { party: t.party, status: t.status, ticket_position: i + 1, group: t.group, on_ticket: true, contesting: true }))));
    ((cd && cd.candidates) || []).forEach((c) => {
      if (c.status === "superseded" || c.status === "not_standing") return;
      const seat = c.district || c.region;
      if (!districts[seat] && !regions[seat]) return;
      add(seat, c.name, { party: c.party, status: c.status, ticket_position: c.ticket_position, incumbent: c.incumbent || null,
        source: c.source, source_url: c.source_url, notes: c.notes || null, date_added: c.date_added, updated: c.updated, contesting: true,
        website: c.website, ballot_position: c.ballot_position, ballot_name: c.ballot_name, group: c.group,
        party_name: c.party_name, former_names: c.former_names, moved_to: c.moved_to, vec_url: c.vec_url, status_history: c.status_history });
    });
    Object.values(regions).forEach((r) => (r.mlcs || []).forEach((m) =>
      add(r.id, m.name, { party: m.party, mlc: { party: m.party, retiring: !!m.retiring, notes: m.notes || "" } })));
    return [...byId.values()];
  }

  let people = null;
  function loadPeople() {
    if (!people) {
      people = Promise.all([loadJSON("candidates"), loadJSON("regions"), loadJSON("districts")])
        .then(([cd, rd, dd]) => buildPeople(cd, rd, dd));
    }
    return people;
  }

  /* ---- News (data/news.json): headline, outlet, date and link only ---- */
  function newsList(items, { more = 0 } = {}) {
    if (!items || !items.length) return '<p class="empty">No recent stories found.</p>';
    const li = (it) => `<li><a href="${escapeHtml(it.url)}" target="_blank" rel="noopener">${escapeHtml(it.title)}</a>
        <span class="muted small">${escapeHtml(it.outlet || "")}${it.outlet ? " · " : ""}${escapeHtml(fmtDate(it.published))}</span></li>`;
    const shown = more ? items.slice(0, more) : items;
    const rest = more ? items.slice(more) : [];
    return `<ul class="news-list">${shown.map(li).join("")}</ul>
      ${rest.length ? `<details class="news-more"><summary>${rest.length} more</summary><ul class="news-list">${rest.map(li).join("")}</ul></details>` : ""}`;
  }

  function hashId() {
    return decodeURIComponent(location.hash.replace(/^#/, "")).trim().toLowerCase();
  }

  /* ---- The ABC's 2026 results pages (linked from each seat's and region's results once counting starts) ---- */
  // In 2022 a seat's ABC results were on its guide page (districts.json abc_url) and a region's on
  // guide/results-<code>; 2026 is taken to follow (checked 23 Nov 2026: the seat guides exist, the region results
  // pages don't yet). If the ABC uses other addresses on the night, change them here.
  const ABC_2026 = "https://www.abc.net.au/news/elections/vic/2026/";
  const ABC_REGION_CODES = { "eastern-victoria": "evic", "north-eastern-metropolitan": "neme", "northern-metropolitan": "nmet",
    "northern-victoria": "nvic", "south-eastern-metropolitan": "seme", "southern-metropolitan": "met", "western-metropolitan": "wmet", "western-victoria": "wvic" };
  function abcResultsLink(kind, x) {
    const url = kind === "district" ? (x.abc_url || `${ABC_2026}guide/electorates`)
      : ABC_REGION_CODES[x.id] ? `${ABC_2026}guide/results-${ABC_REGION_CODES[x.id]}` : `${ABC_2026}guide/lc-results`;
    return `<p class="abc-results small"><a class="icon-btn" href="${escapeHtml(url)}" target="_blank" rel="noopener">ABC results: ${escapeHtml(x.name)}${kind === "region" ? " Region" : ""} ↗</a>
      <span class="muted">The ABC's own count and analysis, on its site.</span></p>`;
  }

  /* ---- Shared card styles for the seat and region pages (App.ui): big-number tiles, person cards, ranked lists,
     probability bars, link cards, party chips, "More" for long text and "Show as table" (desktop only) ---- */
  const ord = (n) => { const s = ["th", "st", "nd", "rd"], v = n % 100; return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`; };
  // A party-colour chip: the party's colour with its --ink-* text (CLAUDE.md, "Text on a party colour").
  const chip = (code, text) => `<span class="pchip" style="--party-color: var(${partyVar(code)}); --party-ink: ${inkVar(code)}">${escapeHtml(text != null ? text : partyName(code))}</span>`;
  // Big-number tiles: [{value, label, sub (HTML), code (party for a colour edge)}].
  const tiles = (items) => `<div class="tiles">${items.map((t) => `<div class="tile"${t.code ? ` style="--party-color: var(${partyVar(t.code)})"` : ""}>
      <div class="tile-v">${t.value}</div><div class="tile-l">${escapeHtml(t.label)}</div>${t.sub ? `<div class="tile-s">${t.sub}</div>` : ""}</div>`).join("")}</div>`;
  // A person card: {badge (ballot number), avatar, name (HTML), code + party (chip text), line (one line), body (HTML
  // shown on a tap; none means a plain card), extra (HTML after the chip, e.g. a Retiring badge)}.
  function personCard(p) {
    const head = `${p.badge != null ? `<span class="pc-badge" aria-label="Ballot position ${escapeHtml(p.badge)}">${escapeHtml(p.badge)}</span>` : ""}
      ${p.avatar || ""}<span class="pc-main"><span class="pc-name">${p.name}</span>
      <span class="pc-sub">${p.code ? chip(p.code, p.party) : ""}${p.extra || ""}</span>
      ${p.line != null ? `<span class="pc-line">${p.line}</span>` : ""}</span>`;
    return p.body ? `<details class="pcard"><summary>${head}<span class="pc-chev" aria-hidden="true"></span></summary><div class="pc-body">${p.body}</div></details>`
      : `<div class="pcard">${head}</div>`;
  }
  // A ranked list: items [{label (HTML), code (party chip), value (HTML, right)}], the first `show` visible and the
  // rest behind a "Show ..." control; `top` items highlighted. Numbered by position unless numbered: false.
  function rankedList(items, { show = items.length, top = 0, more = "Show all", numbered = true, start = 1 } = {}) {
    const li = (it, i) => `<li class="${i < top ? "rl-top" : ""}"${it.code ? ` style="--party-color: var(${partyVar(it.code)})"` : ""}>${numbered ? `<span class="rl-n">${i + start}</span>` : ""}
      <span class="rl-label">${it.label}</span>${it.value != null ? `<span class="rl-v">${it.value}</span>` : ""}</li>`;
    const head = items.slice(0, show), rest = items.slice(show);
    return `<ol class="rlist${numbered ? "" : " rl-plain"}">${head.map(li).join("")}</ol>${rest.length ? `<details class="rl-more"><summary>${escapeHtml(more)}</summary>
      <ol class="rlist${numbered ? "" : " rl-plain"}" start="${show + start}">${rest.map((it, i) => li(it, i + show)).join("")}</ol></details>` : ""}`;
  }
  // A horizontal stacked probability bar: segs [{code, label, value (percent)}], drawn largest first, with a legend of
  // the largest three and the rest combined. A segment wide enough shows its figure in the party's ink colour.
  function probBar(segs, { label = "", sub = "", legend = 3 } = {}) {
    const list = segs.filter((s) => s.value > 0).sort(byValue((s) => s.value, (s) => s.code || "OTH"));
    const total = list.reduce((a, s) => a + s.value, 0) || 1;
    const pct = (v) => `${v < 1 && v > 0 ? "<1" : Math.round(v)}%`;
    const shown = list.slice(0, legend), rest = list.slice(legend);
    const restV = rest.reduce((a, s) => a + s.value, 0);
    const aria = list.map((s) => `${s.label} ${pct(s.value)}`).join(", ");
    return `<div class="pbar-wrap">${label ? `<div class="pbar-h"><span class="pbar-l">${label}</span>${sub ? `<span class="pbar-s">${sub}</span>` : ""}</div>` : ""}
      <div class="pbar" role="img" aria-label="${escapeHtml(`${label.replace(/<[^>]+>/g, "")}: ${aria}`)}">${list.map((s) => `<span style="width:${(100 * s.value) / total}%;background:var(${partyVar(s.code || "OTH")});color:${inkVar(s.code || "OTH")}">${(100 * s.value) / total >= 14 ? pct(s.value) : ""}</span>`).join("")}</div>
      <ul class="pbar-key">${shown.map((s) => `<li><span class="pk-dot" style="background:var(${partyVar(s.code || "OTH")})"></span>${escapeHtml(s.label)} <strong>${pct(s.value)}</strong></li>`).join("")}${restV > 0 ? `<li><span class="pk-dot" style="background:var(--border)"></span>${rest.length === 1 ? escapeHtml(rest[0].label) : `${rest.length} others`} <strong>${pct(restV)}</strong></li>` : ""}</ul></div>`;
  }
  // A two-sided bar (a 2CP result): a and b {code, label, value}.
  const splitBar = (a, b, sub = "") => `<div class="sbar-wrap"><div class="sbar-h"><span>${chip(a.code, a.label)} <strong>${a.value.toFixed(1)}%</strong></span><span><strong>${b.value.toFixed(1)}%</strong> ${chip(b.code, b.label)}</span></div>
      <div class="sbar" role="img" aria-label="${escapeHtml(`${a.label} ${a.value.toFixed(1)}%, ${b.label} ${b.value.toFixed(1)}%`)}"><span style="width:${a.value}%;background:var(${partyVar(a.code)})"></span><span style="width:${b.value}%;background:var(${partyVar(b.code)})"></span></div>${sub ? `<div class="sbar-s">${sub}</div>` : ""}</div>`;
  // A link card: a whole-card link with a title and one line under it.
  const linkCard = (href, title, sub = "", external = false) => `<a class="lcard" href="${escapeHtml(href)}"${external ? ' target="_blank" rel="noopener"' : ""}><span class="lc-t">${escapeHtml(title)}${external ? " ↗" : " →"}</span>${sub ? `<span class="lc-s">${sub}</span>` : ""}</a>`;
  // Text clamped to three lines with a "More" button (shown only when the text is longer: App.ui.initClamps measures
  // it, synchronously after rendering and when a section opens, so nothing moves once painted).
  const clamp = (html, cls = "") => `<div class="clamp${cls ? ` ${cls}` : ""}"><div class="clamp-body">${html}</div><button type="button" class="clamp-btn" hidden>More</button></div>`;
  function initClamps(root) {
    (root || document).querySelectorAll(".clamp:not(.open)").forEach((c) => {
      const body = c.firstElementChild, btn = c.lastElementChild;
      if (!body.offsetParent) return;   // hidden: measured when it opens
      btn.hidden = body.scrollHeight <= body.clientHeight + 2;
    });
  }
  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".clamp-btn");
    if (!btn) return;
    const c = btn.parentElement, open = c.classList.toggle("open");
    btn.textContent = open ? "Less" : "More";
    btn.setAttribute("aria-expanded", String(open));
  });
  // A table shown only on wider screens, under a "Show as table" control (phones get the cards instead).
  const asTable = (html, label = "Show as table") => `<details class="as-table"><summary>${escapeHtml(label)}</summary>${lazy(html)}</details>`;
  // Content that waits in an inert <template> until its <details> first opens (no layout, glossary or CSV work before).
  const lazy = (html) => `<template data-lazy>${html}</template>`;
  document.addEventListener("toggle", (e) => {
    const d = e.target;
    if (!(d instanceof HTMLDetailsElement) || !d.open) return;
    d.querySelectorAll("template[data-lazy]").forEach((t) => { if (t.closest("details") === d) t.replaceWith(t.content.cloneNode(true)); });
  }, true);
  // "2 hours ago", "3 days ago"; older than a fortnight, the date.
  function ago(iso) {
    const t = Date.parse(iso);
    if (!t) return "";
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
    const d = Math.round(h / 24);
    return d <= 14 ? `${d} day${d === 1 ? "" : "s"} ago` : fmtDate(iso);
  }
  // Headline cards: the first `show`, the rest behind "More headlines".
  function newsCards(items, show = 5) {
    if (!items || !items.length) return '<p class="empty">No recent stories found.</p>';
    const card = (it) => `<li><a class="ncard" href="${escapeHtml(it.url)}" target="_blank" rel="noopener"><span class="nc-t">${escapeHtml(it.title)}</span>
      <span class="nc-s">${escapeHtml(it.outlet || "")}${it.outlet ? " · " : ""}${escapeHtml(ago(it.published))}</span></a></li>`;
    const rest = items.slice(show);
    return `<ul class="ncards">${items.slice(0, show).map(card).join("")}</ul>${rest.length ? `<details class="rl-more"><summary>More headlines (${rest.length})</summary><ul class="ncards">${rest.map(card).join("")}</ul></details>` : ""}`;
  }
  // "McGHIE, Steve" (a ballot-paper name) -> "Steve McGhie": given names first, capitals only where names have them.
  function niceName(name) {
    const cap = (w) => w.replace(/[A-Za-z][^\s'-]*/g, (x) => (/^Mc[A-Z]/.test(x) ? `Mc${x[2]}${x.slice(3).toLowerCase()}`
      : x === x.toUpperCase() && x.length > 1 ? x[0] + x.slice(1).toLowerCase() : x));
    return givenFirst(String(name || "")).split(" ").map(cap).join(" ");
  }
  const ui = { lazy, niceName, ord, chip, tiles, personCard, rankedList, probBar, splitBar, linkCard, clamp, initClamps, asTable, ago, newsCards };

  /* ---- Collapsible sections (seat and region pages): a heading button per section with a one-line summary, a
     sticky jump bar of pills that appears once the "At a glance" block is scrolled past, and a "…" menu ---- */
  // Phones start with every section collapsed; wider screens with every section open.
  const phoneView = () => window.matchMedia("(max-width: 640px)").matches;
  // One section. summary: HTML for the line under the title while collapsed (one line; [data-sec-sum] to update it).
  function section(prefix, key, title, summary, html, open) {
    const id = `${prefix}-${key}`;
    return `<section class="sec${open ? " is-open" : ""}" id="${id}" data-sec="${key}" aria-labelledby="${id}-h">
      <h3 class="sec-h" id="${id}-h"><button type="button" class="sec-btn" aria-expanded="${open}" aria-controls="${id}-body">
        <span class="sec-title">${escapeHtml(title)}</span><span class="sec-chev" aria-hidden="true"></span>
        <span class="sec-sum" data-sec-sum>${summary}</span></button></h3>
      <div class="sec-body" id="${id}-body"${open ? "" : " hidden"}>${html}</div></section>`;
  }
  // Replace a section's summary line (inside root).
  function setSectionSummary(root, key, html) {
    const el = root && root.querySelector(`.sec[data-sec="${key}"] [data-sec-sum]`);
    if (el) el.innerHTML = html;
  }
  // The jump bar's pills: items [[key, label]], href(key) the section's shareable link.
  function jumpPills(items, href) {
    return `<div class="jb-inner">${items.map(([key, text]) => `<a class="jb-pill" href="${escapeHtml(href(key))}" data-jump="${escapeHtml(key)}">${escapeHtml(text)}</a>`).join("")}</div>`;
  }
  // Pixels the sticky header covers at the top of the window (it is static on phones).
  function stickyTop() {
    const h = document.querySelector(".site-header");
    return h && getComputedStyle(h).position === "sticky" ? Math.round(h.getBoundingClientRect().height) : 0;
  }

  // Wires the sections in root. opts: onOpen(key, how) each time a section opens ("init" for those open at the
  // start, then "user", "jump" or "link"); onHash(key | null, key) when the user opens a section (key) or closes one
  // (null); bar: the jump bar element (filled with jumpPills); glance: the "At a glance" block, after which the bar
  // appears. Returns {open(key, {scroll, how}), destroy()}.
  function initSections(root, { onOpen, onHash, bar, glance } = {}) {
    const secs = [...root.querySelectorAll(".sec")];
    const get = (key) => secs.find((s) => s.dataset.sec === key);
    const isOpen = (sec) => sec.classList.contains("is-open");
    const setTop = () => {
      const t = stickyTop();
      document.documentElement.style.setProperty("--jb-top", `${t}px`);
      return t;
    };
    let top = setTop();
    function setOpen(sec, open, how) {
      sec.classList.toggle("is-open", open);
      sec.querySelector(".sec-btn").setAttribute("aria-expanded", String(open));
      sec.querySelector(".sec-body").hidden = !open;
      if (open && onOpen) onOpen(sec.dataset.sec, how);
      if (open) { initClamps(sec); glossarize(sec.querySelector(".sec-body")); }
    }
    function open(key, { scroll = true, how = "link" } = {}) {
      const sec = get(key);
      if (!sec) return null;
      if (!isOpen(sec)) setOpen(sec, true, how);
      if (scroll) sec.scrollIntoView({ block: "start" });
      return sec;
    }
    const onClick = (e) => {
      const btn = e.target.closest(".sec-btn");
      if (btn && root.contains(btn)) {
        const sec = btn.closest(".sec"), on = !isOpen(sec);
        setOpen(sec, on, "user");
        if (onHash) onHash(on ? sec.dataset.sec : null, sec.dataset.sec);
        return;
      }
      const go = e.target.closest("[data-sec-go]");
      if (go && root.contains(go)) {
        e.preventDefault();
        if (open(go.dataset.secGo, { how: "link" }) && onHash) onHash(go.dataset.secGo, go.dataset.secGo);
      }
    };
    root.addEventListener("click", onClick);
    secs.filter(isOpen).forEach((s) => onOpen && onOpen(s.dataset.sec, "init"));

    const cleanup = [() => root.removeEventListener("click", onClick)];
    if (bar && "IntersectionObserver" in window) {
      const pills = [...bar.querySelectorAll("[data-jump]")];
      bar.onclick = (e) => {
        const pill = e.target.closest("[data-jump]");
        if (!pill || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;   // let a new-tab click through
        e.preventDefault();
        if (open(pill.dataset.jump, { how: "jump" }) && onHash) onHash(pill.dataset.jump, pill.dataset.jump);
      };
      // Shown once the "At a glance" block is above the window, while the panel is still on screen.
      let pastGlance = false, panelOn = true;
      const io = new IntersectionObserver((entries) => {
        entries.forEach((e) => {
          if (e.target === glance) pastGlance = !e.isIntersecting && e.boundingClientRect.top < 0;
          else panelOn = e.isIntersecting;
        });
        const was = bar.hidden;
        bar.hidden = !(pastGlance && panelOn);
        if (was && !bar.hidden) mark();
      });
      if (glance) io.observe(glance);
      io.observe(root);
      // The section in view: the first one crossing the band under the bar, else the last one whose top is above it.
      const seen = new Map();
      let spy = null;
      function mark() {
        let cur = secs.find((s) => seen.get(s));
        if (!cur) cur = secs.filter((s) => s.getBoundingClientRect().top < top + 72).pop();
        pills.forEach((p) => {
          if (cur && p.dataset.jump === cur.dataset.sec) {
            p.setAttribute("aria-current", "true");
            const inner = p.parentElement;
            if (!bar.hidden) inner.scrollLeft = Math.max(0, p.offsetLeft - (inner.clientWidth - p.offsetWidth) / 2);
          } else p.removeAttribute("aria-current");
        });
      }
      const watch = () => {
        if (spy) spy.disconnect();
        spy = new IntersectionObserver((entries) => { entries.forEach((e) => seen.set(e.target, e.isIntersecting)); mark(); },
          { rootMargin: `-${top + 72}px 0px -55% 0px` });
        secs.forEach((s) => spy.observe(s));
      };
      watch();
      const onResize = () => { const t = setTop(); if (t !== top) { top = t; watch(); } };
      window.addEventListener("resize", onResize);
      cleanup.push(() => { io.disconnect(); if (spy) spy.disconnect(); window.removeEventListener("resize", onResize); bar.hidden = true; bar.onclick = null; });
    }
    return { open, destroy() { cleanup.forEach((f) => f()); } };
  }

  // A "…" menu button: items are HTML for <a> or <button> elements; each gets role="menuitem". Opens on a click (and
  // on ArrowDown or ArrowUp), moves with the arrow keys, Home and End, and closes on Escape, Tab, a choice or a tap
  // outside. A [data-copy-link] item copies the page's address.
  function moreMenu(id, label, items) {
    return `<div class="more"><button type="button" class="icon-btn more-btn" id="${id}-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="${id}" aria-label="${escapeHtml(label)}"><span aria-hidden="true">…</span></button>
      <div class="more-list" id="${id}" role="menu" aria-labelledby="${id}-btn" hidden>${items.map((html) => html.replace(/^\s*<(a|button)\b/, '<$1 role="menuitem" tabindex="-1"')).join("")}</div></div>`;
  }
  (function initMoreMenus() {
    const itemsOf = (list) => [...list.querySelectorAll('[role="menuitem"]')];
    const listOf = (btn) => document.getElementById(btn.getAttribute("aria-controls"));
    const close = (btn, refocus) => {
      const list = listOf(btn);
      btn.setAttribute("aria-expanded", "false");
      if (list) list.hidden = true;
      if (refocus) btn.focus();
    };
    const closeAll = (except) => document.querySelectorAll('.more-btn[aria-expanded="true"]').forEach((b) => { if (b !== except) close(b, false); });
    const openMenu = (btn, focusAt) => {
      closeAll(btn);
      const list = listOf(btn);
      if (!list) return;
      btn.setAttribute("aria-expanded", "true");
      list.hidden = false;
      const items = itemsOf(list);
      if (focusAt === "first") items[0].focus();
      else if (focusAt === "last") items[items.length - 1].focus();
    };
    document.addEventListener("click", (e) => {
      const btn = e.target.closest(".more-btn");
      if (btn) {
        if (btn.getAttribute("aria-expanded") === "true") close(btn, false);
        else openMenu(btn, e.detail === 0 ? "first" : null);   // Enter or Space: straight into the menu
        return;
      }
      const item = e.target.closest('.more-list [role="menuitem"]');
      if (item) {
        const owner = document.getElementById(item.closest(".more-list").getAttribute("aria-labelledby"));
        if (item.hasAttribute("data-copy-link")) {
          e.preventDefault();
          copyLink(item);
          setTimeout(() => close(owner, document.activeElement === item), 900);
        } else close(owner, false);
        return;
      }
      if (!e.target.closest(".more-list")) closeAll();
    });
    document.addEventListener("keydown", (e) => {
      const t = e.target instanceof Element ? e.target : null;
      const btn = t && t.closest(".more-btn");
      if (btn && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        openMenu(btn, e.key === "ArrowUp" ? "last" : "first");
        return;
      }
      const listEl = t && t.closest(".more-list");
      if (!listEl) { if (e.key === "Escape") closeAll(); return; }
      const owner = document.getElementById(listEl.getAttribute("aria-labelledby"));
      const items = itemsOf(listEl), i = items.indexOf(document.activeElement);
      if (e.key === "Escape") { e.preventDefault(); close(owner, true); return; }
      if (e.key === "Tab") { close(owner, false); return; }
      const j = { ArrowDown: (i + 1) % items.length, ArrowUp: (i - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
      if (j != null) { e.preventDefault(); items[j].focus(); }
    });
  })();

  /* ---- Watchlist (localStorage; works without a backend, degrades to this page only) ---- */
  const WATCH_KEY = "vic2026.watchlist";
  let memoryWatch = null;   // fallback when storage is blocked

  function getWatchlist() {
    if (memoryWatch) return memoryWatch.slice();
    try {
      const v = JSON.parse(localStorage.getItem(WATCH_KEY) || "[]");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch (e) {
      return [];
    }
  }

  function storageWorks() {
    try {
      localStorage.setItem(WATCH_KEY + ".test", "1");
      localStorage.removeItem(WATCH_KEY + ".test");
      return true;
    } catch (e) {
      return false;
    }
  }

  function setWatchlist(ids) {
    const unique = [...new Set(ids)];
    try {
      localStorage.setItem(WATCH_KEY, JSON.stringify(unique));
      memoryWatch = null;
    } catch (e) {
      memoryWatch = unique;   // keep it for this page view at least
    }
    document.dispatchEvent(new CustomEvent("watchlistchange", { detail: unique }));
  }

  function isWatched(id) {
    return getWatchlist().includes(id);
  }

  function toggleWatch(id) {
    const list = getWatchlist();
    const on = !list.includes(id);
    setWatchlist(on ? [...list, id] : list.filter((x) => x !== id));
    return on;
  }

  function starButton(id, name) {
    const on = isWatched(id);
    return `<button type="button" class="star${on ? " on" : ""}" data-star="${escapeHtml(id)}" aria-pressed="${on}"
      title="${on ? "Remove from" : "Add to"} My seats" aria-label="${on ? "Remove" : "Add"} ${escapeHtml(name)} ${on ? "from" : "to"} My seats">${on ? "★" : "☆"}</button>`;
  }

  // One delegated handler for every star on the page.
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-star]");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    toggleWatch(btn.dataset.star);
  });
  document.addEventListener("watchlistchange", () => {
    document.querySelectorAll("[data-star]").forEach((btn) => {
      const on = isWatched(btn.dataset.star);
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", String(on));
      btn.textContent = on ? "★" : "☆";
      btn.title = `${on ? "Remove from" : "Add to"} My seats`;
    });
  });

  /* ---- Theme ---- */
  function currentTheme() {
    const set = document.documentElement.getAttribute("data-theme");
    if (set) return set;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function initTheme() {
    const btn = document.getElementById("theme-toggle");
    if (!btn) return;
    const label = () => {
      const dark = currentTheme() === "dark";
      btn.innerHTML = `<span aria-hidden="true">${dark ? "☀" : "☾"}</span><span class="theme-word"> ${dark ? "Light" : "Dark"}</span>`;
      btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
      // The toolbar colour (theme-color) follows a theme picked here; otherwise the media queries decide.
      if (document.documentElement.hasAttribute("data-theme")) {
        document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.content = cssVar("--surface") || m.content; });
      }
    };
    label();
    btn.addEventListener("click", () => {
      const next = currentTheme() === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("theme", next); } catch (e) { /* storage unavailable */ }
      label();
      document.dispatchEvent(new CustomEvent("themechange"));
    });
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      label();
      document.dispatchEvent(new CustomEvent("themechange"));
    });
  }

  /* ---- Key-dates strip (under the header on every page) ---- */
  // Today: the narrowest event covering today. Next: the next milestone (events marked "ongoing" are stretches
  // between milestones, e.g. counting, and never count as one).
  function keyDateEvents(kd, today) {
    const events = (kd.events || []).map((e) => ({ ...e, to: e.to || e.from }));
    const current = events.filter((e) => e.from <= today && today <= e.to)
      .sort((a, b) => daysBetween(a.from, a.to) - daysBetween(b.from, b.to))[0];
    const milestones = events.filter((e) => !e.ongoing).sort((a, b) => a.from.localeCompare(b.from));
    return { current, next: milestones.find((e) => e.from > today), startsToday: milestones.find((e) => e.from === today) };
  }
  // The key-dates strip's phone line as {label: "Today" | "Next", text}: a milestone on its own day, else the next
  // milestone ("Wed 25 Nov, postal vote applications close"), else what is on today. null when there's nothing.
  function keyDateNext(meta) {
    const kd = meta && meta.key_dates;
    if (!kd) return null;
    const { current, next, startsToday } = keyDateEvents(kd, melbourneToday(new Date()));
    const cap = (x) => x[0].toUpperCase() + x.slice(1);
    const dayMonth = (iso) => fmtDate(iso).replace(/ \d{4}$/, "");
    if (startsToday) return { label: "Today", text: cap(startsToday.short || startsToday.text) };
    if (next) return { label: "Next", text: `${dayMonth(next.from)}, ${next.short || next.text}` };
    if (current) return { label: "Today", text: cap(current.short || current.text) };
    return null;
  }
  function renderKeyDates(meta) {
    const kd = meta && meta.key_dates;
    const header = document.querySelector(".site-header");
    if (!kd || !header) return;
    // Pages carry an empty, height-reserved #key-dates so filling it doesn't push the page down.
    let strip = document.getElementById("key-dates");
    if (!strip) {
      strip = document.createElement("div");
      strip.className = "key-dates";
      strip.setAttribute("role", "region");
      strip.setAttribute("aria-label", "Key dates");
      header.after(strip);
    }

    const now = new Date();
    const today = melbourneToday(now);
    const items = (kd.countdowns || []).map((c) => {
      const date = c.at.slice(0, 10);
      const passed = now >= new Date(c.at);
      const days = daysBetween(today, date);
      let when;
      if (passed) when = c.after || "passed";
      else if (days <= 0) when = c.today || "today";
      else when = `${days} day${days === 1 ? "" : "s"}`;
      return `<li class="${passed ? "done" : ""}"><span class="kd-label">${escapeHtml(c.label)}</span>
        <span class="kd-when">${escapeHtml(when)}</span><span class="kd-date">${escapeHtml(fmtDate(date))}</span></li>`;
    }).join("");

    const { current, next } = keyDateEvents(kd, today);
    const nextNote = next ? ` <strong>Next,</strong> ${escapeHtml(fmtDate(next.from))}: ${escapeHtml(next.text)}` : "";
    const note = (current ? `<strong>Today:</strong> ${escapeHtml(current.text)}` : "<strong>Today:</strong> no scheduled milestone.") + nextNote;
    // The phone line: "Today:" on a milestone's own day, otherwise what's next.
    const kn = keyDateNext(meta);
    const line = kn ? `<strong>${kn.label}:</strong> ${escapeHtml(kn.text)}` : "<strong>Today:</strong> no scheduled milestone.";
    // Phones show only the summary button; it opens the full strip (CSS hides one or the other).
    strip.innerHTML = `<div class="container">
      <button type="button" class="kd-summary" aria-expanded="false" aria-controls="kd-full"><span class="kd-line">${line}</span><span class="kd-caret" aria-hidden="true"></span></button>
      <div class="kd-full" id="kd-full"><ul class="kd-list">${items}</ul><p class="kd-today">${note}</p></div></div>`;
    const btn = strip.querySelector(".kd-summary");
    btn.addEventListener("click", () => {
      const open = btn.getAttribute("aria-expanded") !== "true";
      btn.setAttribute("aria-expanded", String(open));
      strip.classList.toggle("kd-open", open);
    });
  }

  /* ---- Header search: districts, regions, candidates, localities, postcodes ---- */
  const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  let searchIndex = null;

  async function buildSearchIndex() {
    if (searchIndex) return searchIndex;
    const optional = (n) => loadJSON(n).catch(() => null);
    const [dd, rd, cd, ld] = await Promise.all([optional("districts"), optional("regions"), optional("candidates"), optional("localities")]);
    const districts = (dd && dd.districts) || [];
    const regions = (rd && rd.regions) || [];
    const dName = Object.fromEntries(districts.map((d) => [d.id, d.name]));
    const rName = Object.fromEntries(regions.map((r) => [r.id, r.name]));
    const items = [];
    districts.forEach((d) => items.push({ type: "District", label: d.name, sub: rName[d.region] || "", href: `lower.html#${d.id}`, key: norm(d.name), rank: 0,
      district: [d.id, d.name] }));
    regions.forEach((r) => items.push({ type: "Region", label: r.name, sub: "Legislative Council region", href: `upper.html#${r.id}`, key: norm(r.name), rank: 0 }));
    buildPeople(cd, rd, dd).forEach((p) => {
      if (p.status === "withdrawn" && !p.mlc) return;
      items.push({ type: p.contesting ? "Candidate" : "MLC", label: p.name, sortKey: `${surnameOf(p)} ${givenFirst(p.name)}`,
        sub: `${p.contesting ? "" : "MLC, "}${partyName(p.party)}, ${p.seatName}`, party: p.party,
        href: `candidate.html#${p.id}`, key: norm(p.name), rank: 2 });
    });
    const shareText = (s) => (s < 0.995 ? ` (${Math.round(s * 100)}% of area)` : "");
    ((ld && ld.localities) || []).forEach((l) => {
      l.d.forEach(([id, share]) => items.push({
        type: "Suburb", label: `${l.n}${l.p.length ? " " + l.p.join(", ") : ""}`, sub: `${dName[id] || id}${shareText(share)}`,
        href: `lower.html#${id}`, key: norm(l.n), postcodes: l.p, rank: 1, share, district: [id, dName[id] || id],
      }));
    });
    ((ld && ld.postcodes) || []).forEach((p) => {
      p.d.forEach(([id, share]) => items.push({
        type: "Postcode", label: p.p, sub: `${dName[id] || id}${shareText(share)}`, href: `lower.html#${id}`,
        key: p.p, postcodes: [p.p], rank: 0, share, district: [id, dName[id] || id],
      }));
    });
    searchIndex = items;
    return items;
  }

  function searchItems(items, query, limit) {
    const q = norm(query);
    if (!q) return [];
    const isPostcode = /^\d{3,4}$/.test(q);
    const scored = [];
    for (const it of items) {
      let score = null;
      if (isPostcode) {
        if (it.type === "Postcode" && it.key.startsWith(q)) score = it.key === q ? 0 : 3;
        else if (it.type === "Suburb" && it.postcodes.some((p) => p.startsWith(q))) score = it.postcodes.includes(q) ? 1 : 4;
      } else if (it.type !== "Postcode") {
        if (it.key === q) score = 0;
        else if (it.key.startsWith(q)) score = 1;
        else if (it.key.split(" ").some((w) => w.startsWith(q))) score = 2;
        else if (q.length >= 3 && it.key.includes(q)) score = 3;
      }
      if (score != null) scored.push({ it, score: score * 10 + it.rank - (it.share || 0) });
    }
    // Equal scores: alphabetical, people by surname (CLAUDE.md, "Neutral ordering").
    scored.sort((a, b) => a.score - b.score || (a.it.sortKey || a.it.label).localeCompare(b.it.sortKey || b.it.label, "en-AU", { sensitivity: "base" }));
    // A postcode can cover a dozen or more suburbs; show them all.
    return scored.slice(0, limit || (isPostcode ? 24 : 12)).map((s) => s.it);
  }

  /* ---- Main navigation: four groups, dropdowns on desktop, a menu button on phones ---- */
  // The single source of the site's navigation; pages carry only a no-JS fallback.
  const NAV = [
    { label: "Overview", items: [["Home", "index.html"], ["Voting", "voting.html"], ["Results", "results.html"], ["Doubtful seats", "doubtful.html"], ["Map", "index.html#state-map"], ["Key contests", "contests.html"], ["Pendulum", "pendulum.html"],
      ["Scenarios", "pendulum.html#scenarios"], ["Build your own prediction", "predict.html"], ["Timeline", "timeline.html"]] },
    { label: "Lower house", items: [["Seats", "lower.html"], ["Your ballot", "ballot.html"], ["Candidates", "candidate.html"], ["My seats", "myseats.html"]] },
    { label: "Upper house", items: [["Regions", "upper.html"], ["Quota calculator", "upper.html#quota"]] },
    { label: "About", items: [["Methodology", "about.html"], ["Data", "data/"], ["Polls", "poll.html"], ["Policies", "policies.html"],
      ["Glossary", "glossary.html"], ["Independence", "independence.html"], ["Disclaimer", "disclaimer.html"], ["Privacy", "privacy.html"], ["Terms of use", "terms.html"]] },
  ];

  function initNav() {
    const nav = document.querySelector(".site-header .nav");
    if (!nav) return;
    // The current page relative to the site root ("lower.html", "data/", "" for the home page).
    const page = decodeURIComponent(location.pathname).slice(decodeURIComponent(ROOT.pathname).length)
      .replace(/(^|\/)index\.html$/, "$1") || "index.html";
    const isHere = (href) => !href.includes("#") && (href === page || (href === "index.html" && page === ""));
    nav.id = "main-nav";
    nav.innerHTML = NAV.map((g, i) => {
      const current = g.items.some(([, href]) => href.split("#")[0] === page || (page === "" && href.startsWith("index.html")));
      return `<div class="nav-group${current ? " is-current" : ""}">
          <button type="button" class="nav-top" aria-expanded="false" aria-controls="nav-menu-${i}">${escapeHtml(g.label)}<span class="nav-caret" aria-hidden="true"></span></button>
          <ul class="nav-menu" id="nav-menu-${i}">${g.items.map(([label, href]) =>
            `<li><a href="${new URL(href, ROOT).href}"${isHere(href) ? ' aria-current="page"' : ""}>${escapeHtml(label)}</a></li>`).join("")}</ul>
        </div>`;
    }).join("");

    initResultsNav(nav, page);

    let toggle = nav.parentNode.querySelector(".nav-toggle");
    if (!toggle) {
      toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "icon-btn nav-toggle";
      toggle.setAttribute("aria-controls", "main-nav");
      toggle.setAttribute("aria-expanded", "false");
      toggle.innerHTML = '<span class="nav-burger" aria-hidden="true"></span>Menu';
      nav.parentNode.insertBefore(toggle, nav);
    }

    const groups = [...nav.querySelectorAll(".nav-group")];
    const closeAll = (except) => groups.forEach((g) => {
      if (g === except) return;
      g.classList.remove("open");
      g.querySelector(".nav-top").setAttribute("aria-expanded", "false");
    });
    const header = nav.closest(".site-header");
    const setMenu = (open) => {
      if (open && header) {
        document.documentElement.style.setProperty("--nav-top", `${Math.max(0, Math.round(header.getBoundingClientRect().bottom))}px`);
      }
      nav.classList.toggle("open", open);
      toggle.setAttribute("aria-expanded", String(open));
      document.documentElement.classList.toggle("nav-open", open);   // CSS locks the page's scroll while open
    };
    groups.forEach((g) => {
      const btn = g.querySelector(".nav-top");
      btn.addEventListener("click", () => {
        const open = !g.classList.contains("open");
        closeAll(g);
        g.classList.toggle("open", open);
        btn.setAttribute("aria-expanded", String(open));
        if (open) g.querySelector("a").focus({ preventScroll: true });
      });
    });
    toggle.addEventListener("click", () => setMenu(!nav.classList.contains("open")));
    document.addEventListener("click", (e) => {
      if (!nav.contains(e.target)) closeAll();
      if (!nav.contains(e.target) && !toggle.contains(e.target)) setMenu(false);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      const open = groups.find((g) => g.classList.contains("open"));
      if (open) { closeAll(); open.querySelector(".nav-top").focus(); }
      if (nav.classList.contains("open")) { setMenu(false); toggle.focus(); }
    });
    // Following a same-page link (Map, Scenarios, Quota calculator) closes the menus.
    nav.addEventListener("click", (e) => { if (e.target.closest("a, .nav-install-btn")) { closeAll(); setMenu(false); } });
    initInstall(nav);
  }

  // "Results" and "Doubtful seats" stay out of the menu until results.json has votes in it (scripts/results.py, from
  // 6 pm on 28 Nov), except on those pages themselves. Checked after the first paint, so it costs the page nothing.
  function initResultsNav(nav, page) {
    const items = [...nav.querySelectorAll("a")].filter((a) => /^(results|doubtful)\.html$/.test(a.getAttribute("href") || ""))
      .filter((a) => a.getAttribute("href") !== page).map((a) => a.closest("li"));
    if (!items.length || page === "results.html" || page === "doubtful.html") return;
    items.forEach((li) => { li.hidden = true; });
    afterPaint(() => loadJSON("results")).then((r) => {
      if (Object.values((r && r.districts) || {}).some((d) => d.total)) items.forEach((li) => { li.hidden = false; });
    }, () => {});
  }

  /* ---- App: the service worker (sw.js), its update toast, and "Install app" in the menu ---- */
  const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let installPrompt = null;   // Android and desktop Chromium: the deferred beforeinstallprompt event
  const installListeners = [];
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt = e;
    installListeners.forEach((fn) => fn());
  });

  // The last menu group (About) gets "Install app" where the browser can install the site (it fired
  // beforeinstallprompt) and on iPhone/iPad, where it opens instructions instead. Hidden once installed.
  function initInstall(nav) {
    const menu = nav.querySelector(".nav-group:last-child .nav-menu");
    if (!menu) return;
    const li = document.createElement("li");
    li.className = "nav-install";
    li.innerHTML = '<button type="button" class="nav-install-btn">Install app</button>';
    menu.append(li);
    const update = () => { li.hidden = isStandalone() || !(installPrompt || isIOS()); };
    update();
    installListeners.push(update);
    window.addEventListener("appinstalled", () => { installPrompt = null; li.hidden = true; });
    li.querySelector("button").addEventListener("click", async () => {
      if (installPrompt) {
        const prompt = installPrompt;
        installPrompt = null;
        prompt.prompt();
        try { await prompt.userChoice; } catch (e) { /* dismissed */ }
        update();
      } else if (isIOS()) {
        showIosInstall();
      }
    });
  }

  function showIosInstall() {
    let sheet = document.getElementById("ios-install");
    if (!sheet) {
      sheet = document.createElement("dialog");
      sheet.id = "ios-install";
      sheet.className = "ios-sheet";
      sheet.setAttribute("aria-labelledby", "ios-install-title");
      sheet.innerHTML = `<h2 id="ios-install-title">Add to your Home Screen</h2>
        <ol>
          <li>Tap the <b>Share</b> button <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" class="ios-share-icon"><path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg> in Safari's toolbar.</li>
          <li>Scroll down and tap <b>Add to Home Screen</b>.</li>
          <li>Tap <b>Add</b>. The tracker then opens from your Home Screen like an app.</li>
        </ol>
        <form method="dialog"><button type="submit" class="icon-btn">Got it</button></form>`;
      sheet.addEventListener("click", (e) => { if (e.target === sheet) sheet.close(); });   // a tap on the backdrop
      document.body.append(sheet);
    }
    if (sheet.showModal) sheet.showModal(); else sheet.setAttribute("open", "");
  }

  function showUpdateToast(onTap, text = "Update available, tap to refresh") {
    if (document.querySelector(".sw-toast")) return;
    const wrap = document.createElement("div");
    wrap.className = "sw-toast";
    wrap.setAttribute("role", "status");
    wrap.innerHTML = `<button type="button">${escapeHtml(text)}</button>`;
    const btn = wrap.querySelector("button");
    btn.addEventListener("click", () => { btn.disabled = true; btn.textContent = "Updating…"; onTap(); });
    document.body.append(wrap);
  }

  // A page left open (or an app sent to the background) comes back to a refresh that happened meanwhile:
  // after 5 minutes away, check meta.json and offer a reload if the data is newer than what's shown.
  let shownUpdate = null;   // meta.last_updated as rendered in the footer
  function watchForNewData() {
    let hiddenAt = 0;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
      if (!shownUpdate || Date.now() - hiddenAt < 5 * 60 * 1000) return;
      fetch(new URL("data/meta.json", ROOT), { cache: "no-cache" }).then((r) => r.json()).then((m) => {
        if (m.last_updated && m.last_updated > shownUpdate) showUpdateToast(() => location.reload(), "New data available, tap to refresh");
      }).catch(() => {});
    });
  }

  // Registered after the page has loaded, so precaching never competes with the first paint.
  function initServiceWorker() {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
    let reloadOnChange = false;   // only after "tap to refresh", never on the first install
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloadOnChange) { reloadOnChange = false; location.reload(); }
    });
    const register = () => navigator.serviceWorker.register(new URL("sw.js", ROOT)).then((reg) => {
      const offer = (worker) => showUpdateToast(() => { reloadOnChange = true; worker.postMessage({ type: "SKIP_WAITING" }); });
      if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const worker = reg.installing;
        if (!worker) return;
        worker.addEventListener("statechange", () => {
          if (worker.state === "installed" && navigator.serviceWorker.controller) offer(worker);
        });
      });
      // An installed app can stay open for days: look for a new version whenever it comes back.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reg.update().catch(() => {});
      });
      watchForNewData();
    }).catch((err) => console.warn("Service worker not registered:", err));
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
  }

  const SEARCH_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M15.5 15.5L21 21" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
  // Result groups, in the order the dropdown shows them, with how many of each to show.
  const SEARCH_GROUPS = [
    { name: "Seats", types: ["District", "Region"], max: 6 },
    { name: "Candidates", types: ["Candidate", "MLC"], max: 8 },
    { name: "Suburbs", types: ["Suburb"], max: 8 },
    { name: "Postcodes", types: ["Postcode"], max: 8 },
    { name: "Your ballot", types: ["Ballot"], max: 2 },   // last, so Enter still goes to the first seat, suburb or postcode
  ];

  // The search box: in the home page's headline card (#hero-search), elsewhere in the header. On the home page
  // the header keeps a compact button that brings the same box into view and focuses it.
  function initSearch() {
    const header = document.querySelector(".site-header .container");
    if (!header) return;
    const heroSlot = document.getElementById("hero-search");
    const headSlot = header.querySelector(".search");
    let wrap = heroSlot;
    if (!wrap) {
      wrap = headSlot || document.createElement("div");
      if (!headSlot) header.insertBefore(wrap, document.getElementById("theme-toggle"));
    }
    wrap.classList.add("search");
    wrap.setAttribute("role", "search");
    wrap.innerHTML = `
      <label class="sr-only" for="site-search">Search a seat, candidate, suburb or postcode</label>
      <span class="search-icon">${SEARCH_ICON}</span>
      <input id="site-search" type="search" autocomplete="off" spellcheck="false" enterkeyhint="go"
        placeholder="Search a seat, candidate, suburb or postcode"
        role="combobox" aria-expanded="false" aria-controls="site-search-results" aria-autocomplete="list">
      <kbd class="search-kbd" aria-hidden="true" title="Press / to search">/</kbd>
      <button type="button" class="search-clear" aria-label="Clear search" hidden><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>
      <ul id="site-search-results" class="search-results" role="listbox" aria-label="Search results" hidden></ul>`;

    const input = wrap.querySelector("input");
    const list = wrap.querySelector("ul");
    const clear = wrap.querySelector(".search-clear");
    let results = [];
    let active = -1;

    const focusSearch = () => {
      if (heroSlot) {
        const r = wrap.getBoundingClientRect();
        if (r.top < 0 || r.bottom > innerHeight) wrap.scrollIntoView({ block: "center" });
      }
      input.focus({ preventScroll: !!heroSlot });
      input.select();
    };
    if (heroSlot && headSlot) {   // home page: the header's compact button opens the hero's search
      headSlot.classList.add("search-compact");
      headSlot.innerHTML = `<button type="button" class="icon-btn search-open" aria-label="Search a seat, candidate, suburb or postcode" aria-controls="site-search">${SEARCH_ICON}</button>`;
      headSlot.querySelector("button").addEventListener("click", focusSearch);
    }

    const setText = (has) => { clear.hidden = !has; wrap.classList.toggle("has-text", has); };
    const close = () => {
      list.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      active = -1;
    };
    const go = (it) => {
      if (!it) return;
      close();
      input.value = "";
      setText(false);
      input.blur();
      location.href = new URL(it.href, ROOT).href;
    };
    const option = (it, i) => {
      const dot = it.party ? `<span class="sr-dot" style="background:var(${partyVar(it.party)})" title="${escapeHtml(partyName(it.party))}"></span>` : "";
      return `<li id="sr-${i}" role="option" aria-selected="${i === active}" class="${i === active ? "active" : ""}" data-i="${i}">
          <span class="sr-label">${dot}${escapeHtml(it.label)}</span>
          <span class="sr-sub">${escapeHtml(it.sub)}</span>
        </li>`;
    };
    const paint = () => {
      if (!results.length) {
        list.innerHTML = '<li class="sr-empty" role="option" aria-disabled="true">No matches</li>';
      } else {
        let i = 0;
        list.innerHTML = SEARCH_GROUPS.map((g) => {
          const items = results.filter((it) => g.types.includes(it.type));
          if (!items.length) return "";
          return `<li class="sr-group" role="presentation">${g.name}</li>` + items.map((it) => option(it, i++)).join("");
        }).join("");
      }
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      if (active >= 0) {
        input.setAttribute("aria-activedescendant", `sr-${active}`);
        const li = list.querySelector(`#sr-${active}`);
        if (li) li.scrollIntoView({ block: "nearest" });
      } else {
        input.removeAttribute("aria-activedescendant");
      }
    };
    // The scored matches, grouped (Seats, Candidates, Suburbs, Postcodes) so the arrow keys follow the list's order.
    // "Your ballot" (ballot.html) for the first two districts the matches point to: a district, suburb or postcode.
    const withBallots = (matches) => {
      const seen = new Map();
      matches.forEach((it) => { if (it.district && !seen.has(it.district[0])) seen.set(it.district[0], it.district[1]); });
      return matches.concat([...seen].slice(0, 2).map(([id, name]) => ({ type: "Ballot", label: `Your ballot: ${name}`,
        sub: "Both ballot papers and how-to-vote cards", href: `ballot.html#${id}` })));
    };
    const grouped = (matches) => SEARCH_GROUPS.flatMap((g) => withBallots(matches).filter((it) => g.types.includes(it.type)).slice(0, g.max));

    input.addEventListener("focus", () => { buildSearchIndex(); }, { once: true });
    input.addEventListener("input", async () => {
      const q = input.value;
      setText(!!q);
      if (!q.trim()) { close(); return; }
      const items = await buildSearchIndex();
      if (input.value !== q) return;   // a newer keystroke is in flight
      results = grouped(searchItems(items, q, 60));
      active = results.length ? 0 : -1;
      paint();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (!list.hidden) close();
        else if (input.value) { input.value = ""; setText(false); }
        else input.blur();
        return;
      }
      if (list.hidden) {
        if (e.key === "ArrowDown" && input.value.trim()) { e.preventDefault(); input.dispatchEvent(new Event("input")); }
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!results.length) return;
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
        paint();
      } else if (e.key === "Enter") {
        e.preventDefault();
        go(results[active] || results[0]);
      }
    });
    clear.addEventListener("click", () => {
      input.value = "";
      setText(false);
      close();
      input.focus();
    });
    list.addEventListener("mousedown", (e) => {
      const li = e.target.closest("li[data-i]");
      if (li) { e.preventDefault(); go(results[Number(li.dataset.i)]); }
    });
    document.addEventListener("click", (e) => { if (!wrap.contains(e.target)) close(); });
    // "/" anywhere outside a text field focuses the search.
    document.addEventListener("keydown", (e) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      e.preventDefault();
      focusSearch();
    });
  }

  /* ---- Footer + sample banner ---- */
  // Every page's static footer carries the trust links and the authorisation line (so they show without JavaScript);
  // a page that lacks them gets them here.
  function ensureFooterLegal() {
    const box = document.querySelector(".site-footer .container");
    if (!box || box.querySelector(".footer-legal")) return;
    const link = (href, text) => `<a href="${new URL(href, ROOT).href}">${text}</a>`;
    box.insertAdjacentHTML("beforeend", `<p class="footer-legal">${link("independence.html", "Independence")} · ${link("disclaimer.html", "Disclaimer")} · `
      + `${link("privacy.html", "Privacy")} · ${link("terms.html", "Terms of use")}</p><p class="footer-auth">Authorised by Alister Joyce, Melbourne</p>`);
  }

  // "Results checked 9:45 pm" under the footer's data line: when a results run last read the VEC's pages
  // (data/results_runs.json, written by every run of results.yml). Shown only while that's recent (the count is on),
  // loaded after the first paint.
  function footerResultsChecked(footer) {
    afterPaint(() => loadJSON("results_runs")).then((runs) => {
      const t = runs && runs.last && Date.parse(runs.last.started);
      if (!t || Date.now() - t > 3 * DAY) return;
      const p = document.createElement("p");
      p.className = "footer-results";
      p.innerHTML = `<a href="${new URL("results.html", ROOT).href}">Results</a> checked <time datetime="${escapeHtml(runs.last.started)}">${escapeHtml(resultsCheckedText(t))}</time>`;
      footer.after(p);
    }, () => {});
  }
  // "9:45 pm" today, else "Sun 29 Nov, 9:45 pm" (Melbourne time)
  function resultsCheckedText(t) {
    const opts = { timeZone: "Australia/Melbourne", hour: "numeric", minute: "2-digit" };
    const day = (d) => new Date(d).toLocaleDateString("en-AU", { timeZone: "Australia/Melbourne" });
    const time = new Date(t).toLocaleTimeString("en-AU", opts).replace(/\s+/g, " ").toLowerCase();
    if (day(t) === day(Date.now())) return time;
    return `${new Date(t).toLocaleDateString("en-AU", { timeZone: "Australia/Melbourne", weekday: "short", day: "numeric", month: "short" }).replace(",", "")}, ${time}`;
  }
  // The Results page's "Updates delayed": no results run has started for runs.counting_hours.max_gap_minutes (20)
  // between counting_hours.from and .to (8 am to 10 pm Melbourne time), or for 90 minutes overnight (hourly runs).
  function resultsDelayed(runs, now = Date.now()) {
    const t = runs && runs.last && Date.parse(runs.last.started);
    if (!t) return null;
    const ch = runs.counting_hours || { from: 8, to: 22, max_gap_minutes: 20 };
    const hour = Number(new Date(now).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", hourCycle: "h23" }));
    const limit = hour >= ch.from && hour < ch.to ? ch.max_gap_minutes : 90;
    const mins = Math.floor((now - t) / 60000);
    return mins > limit ? { mins, limit, text: resultsCheckedText(t) } : null;
  }

  function renderChrome(meta) {
    ensureFooterLegal();
    const footer = document.getElementById("last-updated");
    if (footer) {
      if (meta && meta.last_updated) {
        footer.innerHTML = `<time datetime="${escapeHtml(meta.last_updated)}">${escapeHtml(dataUpdatedText(meta.last_updated))}</time>`;
        shownUpdate = meta.last_updated;
      } else {
        footer.textContent = "Data last updated: unknown";
      }
      const rec = meta && meta.reconciliation;
      if (rec && rec.date) {
        const p = document.createElement("p");
        const total = rec.tracked_all ?? (rec.totals && rec.totals.tracker);
        p.textContent = `${Number(total).toLocaleString("en-AU")} candidates tracked, last reconciled ${fmtDate(rec.date)}`;
        p.title = `Lower house: ${rec.totals.tracker} in the tracker, ${rec.totals.abc_list} on the ABC list; ` +
          `${rec.only_in_tracker} only in the tracker, ${rec.only_on_abc} only on the ABC list`;
        footer.after(p);
      }
      footerResultsChecked(footer);
    }

    const banner = document.getElementById("sample-banner");
    if (banner && meta && meta.sample_data) {
      const sample = Object.keys(meta.sample_data).filter((k) => meta.sample_data[k]);
      if (sample.length) {
        banner.textContent = `Sample data: ${sample.join(", ")} currently contain placeholder rows, not real information.`;
        banner.hidden = false;
      }
    }
    renderKeyDates(meta);
  }

  function showError(el, err) {
    console.error(err);
    if (el) el.innerHTML = `<p class="empty">Couldn't load data (${escapeHtml(err.message)}). If you opened the file directly, serve the folder over HTTP instead.</p>`;
  }

  async function copyLink(btn) {
    try {
      await navigator.clipboard.writeText(location.href);
      const old = btn.textContent;
      btn.textContent = "Copied";
      setTimeout(() => { btn.textContent = old; }, 1500);
    } catch (e) {
      window.prompt("Copy this link:", location.href);
    }
  }

  /* ---- "Download CSV" under every table (tables in map popups excepted) ---- */
  // textContent, not innerText: innerText applies CSS (uppercase headers) and is empty inside closed <details>.
  function csvCell(cell) {
    const field = cell.querySelector("input, select");
    const raw = cell.dataset.csv != null ? cell.dataset.csv : field ? field.value : cell.textContent;   // data-csv: explicit value
    const text = raw.replace(/\s+/g, " ").trim();
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function tableToCsv(table) {
    // Drop control columns (the My seats star) from every row, header included.
    const first = table.tBodies[0] && table.tBodies[0].rows[0];
    const skip = new Set(first ? [...first.cells].map((c, i) => (c.classList.contains("star-cell") ? i : -1)).filter((i) => i >= 0) : []);
    return [...table.rows].map((row) => [...row.cells].filter((c, i) => !skip.has(i)).map(csvCell).join(",")).join("\r\n");
  }

  // Named after the nearest heading above the table, e.g. "sydenham-voting-centres-2026-10-31.csv".
  function csvFilename(table) {
    let heading = null;
    for (let el = table.closest(".table-scroll, details") || table; el && !heading; el = el.parentElement) {
      for (let sib = el.previousElementSibling; sib && !heading; sib = sib.previousElementSibling) {
        heading = /^H[1-4]$/.test(sib.tagName) ? sib : [...sib.querySelectorAll("h1, h2, h3, h4")].pop() || null;
      }
      if (el.matches && el.matches("main")) break;
    }
    const base = slugify((heading && heading.textContent) || "table");
    const page = slugify(document.title.split("·")[0]);
    return `${page && !base.startsWith(page) ? `${page}-` : ""}${base}-${melbourneToday()}.csv`;
  }

  function addCsvButtons() {
    document.querySelectorAll("main table:not([data-csv])").forEach((table) => {
      table.dataset.csv = "1";
      if (table.closest(".leaflet-container") || table.dataset.noCsv != null) return;
      const bar = document.createElement("div");
      bar.className = "csv-bar";
      bar.innerHTML = '<button type="button" class="icon-btn csv-btn">Download CSV</button>';
      bar.querySelector("button").addEventListener("click", () => {
        // The byte-order mark makes Excel read the file as UTF-8.
        const blob = new Blob(["﻿" + tableToCsv(table)], { type: "text/csv;charset=utf-8" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = csvFilename(table);
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      });
      (table.closest(".table-scroll") || table).insertAdjacentElement("afterend", bar);
    });
  }

  let csvQueued = false;
  new MutationObserver(() => {
    if (csvQueued) return;
    csvQueued = true;
    setTimeout(() => { csvQueued = false; addCsvButtons(); }, 50);
  }).observe(document.documentElement, { childList: true, subtree: true });

  // Libraries a page only needs after its first paint (maps, share images), loaded on demand from
  // cdnjs with SRI, once per page. Keeping them off the critical path lets the content paint first.
  const LIBS = {
    leaflet: {
      css: ["https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css", "sha384-c6Rcwz4e4CITMbu/NBmnNS8yN2sC3cUElMEMfP3vqqKFp7GOYaaBBCqmaWBjmkjb"],
      js: ["https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js", "sha384-NElt3Op+9NBMCYaef5HxeJmU4Xeard/Lku8ek6hoPTvYkQPh3zLIrJP7KiRocsxO"],
    },
    chart: {   // Chart.js: the home page's poll-of-polls chart (poll.html still loads it with a script tag)
      js: ["https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js", "sha384-bs/nf9FbdNouRbMiFcrcZfLXYPKiPaGVGplVbv7dLGECccEXDW+S3zjqSKR5ZEaD"],
    },
    htmlToImage: {
      js: ["https://cdnjs.cloudflare.com/ajax/libs/html-to-image/1.11.11/html-to-image.min.js", "sha512-7tWCgq9tTYS/QkGVyKrtLpqAoMV9XIUxoou+sPUypsaZx56cYR/qio84fPK9EvJJtKvJEwt7vkn6je5UVzGevw=="],
    },
  };
  const libs = {};
  function loadLib(name) {
    if (!libs[name]) {
      const add = (tag, props) => new Promise((resolve, reject) => {
        const el = Object.assign(document.createElement(tag), props, { crossOrigin: "anonymous", referrerPolicy: "no-referrer" });
        el.onload = resolve;
        el.onerror = () => reject(new Error(`The ${name} library failed to load`));
        document.head.append(el);
      });
      const { css, js } = LIBS[name];
      libs[name] = Promise.all([
        css && add("link", { rel: "stylesheet", href: css[0], integrity: css[1] }),
        add("script", { src: js[0], integrity: js[1] }),
      ]).catch((err) => { delete libs[name]; throw err; });
    }
    return libs[name];
  }

  // Runs fn once the browser has painted what's on the page now and its web fonts have arrived
  // (for work that can wait: fetching it any sooner would hold up the fonts).
  function afterPaint(fn) {
    return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
      .then(() => document.fonts && document.fonts.ready)
      .then(() => fn && fn());
  }

  /* ---- Glossary terms: a dotted underline and a short definition on tap, linking to glossary.html ---- */
  // One entry per term: id (glossary.html#<id>), the term as headed there, the patterns that mark it in page text,
  // and the one-line definition the popover shows (the glossary page has the fuller wording). Keep the two in step.
  const GLOSSARY = [
    { id: "2pp", term: "Two-party preferred (2PP)", re: /\b2PP\b|\btwo-party[- ]preferred\b/i,
      short: "The vote after preferences, counted as if only Labor and the Coalition were in the race." },
    { id: "2cp", term: "Two-candidate preferred (2CP)", re: /\b2CP\b|\btwo-candidate[- ]preferred\b/i,
      short: "The vote after preferences between the two candidates left at the end of a seat's count, whoever they are." },
    { id: "primary-vote", term: "Primary vote", re: /\bprimary votes?\b|\bfirst[- ]preferences?\b/i,
      short: "The number 1 votes a party or candidate gets, before any preferences are counted." },
    { id: "swing", term: "Swing", re: /\bswings?\b/i,
      short: "The change in a party's share of the vote since the last election, in percentage points." },
    { id: "notional-margin", term: "Notional margin", re: /\bnotional margins?\b|\bnotional\b/i,
      short: "How far the leading side was above 50% at the last election, recalculated for today's boundaries." },
    { id: "quota", term: "Quota", re: /\bquotas?\b/i,
      short: "The share of the vote that elects one upper-house member: one-sixth of the formal vote, plus one (16.7%)." },
    { id: "above-the-line", term: "Above the line", re: /\babove[- ]the[- ]line\b/i,
      short: "Numbering group boxes on the upper-house paper (at least 5); the vote follows each group's own order of candidates." },
    { id: "below-the-line", term: "Below the line", re: /\bbelow[- ]the[- ]line\b/i,
      short: "Numbering individual candidates on the upper-house paper (at least 5) in your own order." },
    { id: "preference-flow", term: "Preference flow", re: /\bpreference flows?\b/i,
      short: "Where a candidate's votes go next, by voters' later numbers, once that candidate is excluded from the count." },
    { id: "how-to-vote-card", term: "How-to-vote card", re: /\bhow-to-vote cards?\b/i,
      short: "A party's or candidate's suggested way to number the ballot, registered with the VEC. Voters don't have to follow it." },
    { id: "ballot-draw", term: "Ballot draw", re: /\bballot draw\b|\bdrew for the ballot\b/i,
      short: "The VEC's random draw, after nominations close, that sets the order of candidates (and groups) on the ballot paper." },
    { id: "early-votes", term: "Early votes", re: /\bearly vot(?:es?|ing)\b/i,
      short: "Votes cast in person at an early voting centre in the days before election day." },
    { id: "postal-votes", term: "Postal votes", re: /\bpostal vot(?:es?|ing)\b/i,
      short: "Votes sent back by post (or dropped at a voting centre) by people who applied for a postal vote." },
    { id: "final-two", term: "Final two", re: /\bfinal two\b|\bfinal pair(?:s|ings?)?\b/i,
      short: "The two candidates left at the end of a seat's count; whoever has more of the 2CP vote wins." },
  ];
  // Where terms aren't marked: inside links and controls, headings, code, graphics, the share-card renderer, the
  // glossary page itself and anything marked data-no-gloss.
  const GLOSS_SKIP = "a, button, select, option, textarea, input, label, summary, h1, h2, script, style, svg, canvas, code, .jump-bar, [hidden], template, .gloss-pop, [data-no-gloss], .hc-host";
  const glossUsed = new WeakMap();   // container -> Set of term ids already marked in it (each term once per card or section)

  function glossarize(root) {
    if (!root || (root.closest && root.closest(GLOSS_SKIP))) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.trim().length > 2 && !n.parentElement.closest(GLOSS_SKIP) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach((node) => {
      const box = node.parentElement.closest(".card, section, article, main") || document.body;
      const used = glossUsed.get(box) || new Set();
      glossUsed.set(box, used);
      let text = node;
      for (;;) {
        let best = null;
        GLOSSARY.forEach((g) => {
          if (used.has(g.id)) return;
          const m = g.re.exec(text.nodeValue);
          if (m && (!best || m.index < best.m.index)) best = { g, m };
        });
        if (!best) break;
        used.add(best.g.id);
        const start = text.splitText(best.m.index);
        const rest = start.splitText(best.m[0].length);
        const a = document.createElement("a");
        a.className = "gloss";
        a.href = new URL(`glossary.html#${best.g.id}`, ROOT).href;
        a.dataset.gloss = best.g.id;
        a.title = best.g.short;
        a.textContent = start.nodeValue;
        start.replaceWith(a);
        text = rest;
      }
    });
  }

  function initGlossary() {
    const main = document.querySelector("main");
    if (!main || main.hasAttribute("data-no-gloss")) return;
    let pending = new Set(), timer = null;
    const observer = new MutationObserver((records) => {
      records.forEach((r) => r.addedNodes.forEach((n) => { if (n.nodeType === 1 || n.nodeType === 3) pending.add(n.nodeType === 1 ? n : n.parentElement); }));
      clearTimeout(timer);
      timer = setTimeout(run, 150);
    });
    function run() {
      const roots = [...pending].filter((n) => n && n.isConnected);
      pending = new Set();
      observer.disconnect();   // our own changes aren't news
      roots.forEach(glossarize);
      observer.observe(main, { childList: true, subtree: true });
    }
    afterPaint(() => { glossarize(main); observer.observe(main, { childList: true, subtree: true }); });

    // The definition on tap (or Enter): a small popover under the term with a link to the glossary entry.
    let pop = null, owner = null;
    const close = (refocus) => {
      if (!pop) return;
      pop.remove(); pop = null;
      if (owner) { owner.setAttribute("aria-expanded", "false"); if (refocus) owner.focus(); }
      owner = null;
    };
    document.addEventListener("click", (e) => {
      const a = e.target.closest("a.gloss");
      if (!a) { if (pop && !e.target.closest(".gloss-pop")) close(false); return; }
      e.preventDefault();
      if (owner === a) { close(false); return; }
      close(false);
      const g = GLOSSARY.find((x) => x.id === a.dataset.gloss);
      if (!g) return;
      pop = document.createElement("div");
      pop.className = "gloss-pop";
      pop.id = "gloss-pop";
      pop.setAttribute("role", "dialog");
      pop.setAttribute("aria-label", g.term);
      pop.innerHTML = `<strong>${escapeHtml(g.term)}</strong><p>${escapeHtml(g.short)}</p><a href="${escapeHtml(a.href)}">In the glossary</a>`;
      document.body.append(pop);
      const r = a.getBoundingClientRect(), w = Math.min(300, window.innerWidth - 24);
      pop.style.width = `${w}px`;
      pop.style.left = `${Math.max(12, Math.min(window.scrollX + r.left, window.scrollX + window.innerWidth - w - 12))}px`;
      pop.style.top = `${window.scrollY + r.bottom + 6}px`;
      owner = a;
      a.setAttribute("aria-expanded", "true");
      a.setAttribute("aria-controls", "gloss-pop");
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && pop) close(true); });
  }

  function start() {
    initServiceWorker();
    initTheme();
    initNav();
    initSearch();
    initGlossary();
    loadJSON("meta").then(renderChrome).catch((err) => {
      console.error(err);
      renderChrome(null);
    });
  }
  document.addEventListener("DOMContentLoaded", () => {
    // Chart.js loads after this file, so its defaults are set once every deferred script has run.
    if (window.Chart) {
      Chart.defaults.font.family = cssVar("--font-body") || "system-ui, sans-serif";
    }
  });

  window.App = {
    PARTIES, STATUSES, COALITION, partyOrder, byValue, candidateOrder, surnameOf, loadJSON, escapeHtml, partyName, partyShort, partyVar, partyColor, partyBadge, statusBadge,
    loadFresh, pollJSON, RESULTS_POLL_MS, updatedLabel, resultsDelayed, resultsCheckedText,
    slugify, parseDate, fmtDate, fmtMonth, fmtDateTime, dataUpdatedText, fmtPrice, fmtMargin, fmtSwing, melbourneToday, daysBetween,
    hashId, cssVar, currentTheme, showError, copyLink, ui, section, setSectionSummary, jumpPills, initSections, moreMenu, phoneView, keyDateNext, GLOSSARY, glossarize, abcResultsLink,
    DAY, preparePolls, pollExclusion, commissionLabel, AVG_MIN_SAMPLE, smoothedSeries, smoothedLatest, fmtRange, pollRecords, statewideSwing, swingAdjusted, projectSeats, modelSeats, currentModel, replacedIn, seatCalls, apportion, hemicycle, seatRangeChart, modelsHemicycle, BLOC_LABEL, BLOC_COLOR, BLOCS, blocOf, modelLink, quotaBars,
    getWatchlist, setWatchlist, isWatched, toggleWatch, starButton, storageWorks,
    buildSearchIndex, searchItems,
    candidateId, givenFirst, loadHeadshots, avatar, photoCredits, initials, inkFor, inkVar, newsList,
    ROOT, tableToCsv, loadLib, afterPaint,
    profileHref, profileLink, isPlaceholder, buildPeople, loadPeople,
  };

  // Scripts are deferred and this one loads first, so the page is already parsed: build the header,
  // search and key-dates strip now instead of waiting for the chart and map libraries to download.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
