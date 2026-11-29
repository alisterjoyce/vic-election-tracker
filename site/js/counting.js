/* Counting after election night (App.Counting): shared by the Results page, the Doubtful seats page and the home page.
   Reads data/results.json (scripts/results.py). Each seat's status is this site's assessment of the VEC's figures, never
   the VEC's call, except "Declared", which is the VEC's (see results.json -> call_rule and about.html#results):
     Declared  the VEC has declared the seat
     Won       the lead is larger than every vote that could still change it, plus a buffer
     In doubt  it could realistically still change (see doubtNote)
     Leading   ahead, not yet won, and not close
     Recount   the VEC says the seat is being recounted
   On the home page (#res-home) it also draws the count's summary while counting continues. */
(function () {
  "use strict";
  const App = window.App;
  const { escapeHtml } = App;
  const ui = App.ui;
  const SEATS = 88, MAJORITY = 45;
  const n = (v) => Number(v || 0).toLocaleString("en-AU");
  const blocOf = (p) => ({ LIB: "LNP", NAT: "LNP", LNP: "LNP", ALP: "ALP", GRN: "GRN", ONP: "ONP" })[p] || "OTH";
  const BLOC_NAMES = { LNP: "Coalition", ALP: "Labor", GRN: "Greens", ONP: "One Nation", OTH: "Others" };
  const BLOC_CODE = App.BLOC_COLOR;   // colour codes: Others in the independents' teal
  const LABELS = { declared: "Declared", won: "Won", leading: "Leading", in_doubt: "In doubt", recount: "Recount", none: "No count yet" };
  const TITLES = {
    declared: "Declared by the VEC",
    won: "This site's assessment: the lead is larger than every vote that could still change it",
    leading: "This site's assessment: ahead, not yet won, and not close",
    in_doubt: "This site's assessment: the result could still change",
    recount: "The VEC is recounting this seat",
    none: "No votes counted yet",
  };

  const counting = (res) => Object.values((res && res.districts) || {}).some((d) => d.total);
  // The assessment, with a fallback for a results.json written before results.py had one.
  const assessment = (d) => d.assessment || (d.called_by === "vec" ? "declared" : d.status === "called" ? "won" : d.leader ? "leading" : "none");
  const isDoubt = (d) => ["in_doubt", "recount"].includes(assessment(d));
  const isWon = (d) => ["won", "declared"].includes(assessment(d));
  const tag = (d) => {
    const a = assessment(d);
    return `<span class="st st-${a}" title="${escapeHtml(TITLES[a])}">${escapeHtml(LABELS[a])}</span>`;
  };
  const leaderPct = (d) => (d.leader && d.tcp ? (d.tcp.find((r) => r.id === d.leader.id) || {}).pct : null);
  const trailing = (d) => (d.tcp && d.leader ? d.tcp.find((r) => r.id !== d.leader.id) : null);
  // "by 1,334 votes (51.6%)" on the 2CP count; "ahead on first preferences" without one.
  function marginText(d) {
    if (!d.leader) return "–";
    if (!d.tcp || d.margin_votes == null) return "ahead on first preferences";
    const pct = leaderPct(d);
    return `by ${n(d.margin_votes)} vote${d.margin_votes === 1 ? "" : "s"}${pct != null ? ` (${pct.toFixed(1)}%)` : ""}`;
  }
  const toCount = (d) => (d.to_count ? d.to_count.total : d.uncounted_estimate);
  // "about 11,100 votes to count" (to the nearest 100 from 1,000: it's an estimate)
  const about = (v) => (v >= 1000 ? n(Math.round(v / 100) * 100) : n(v));
  function toCountText(d) {
    const t = toCount(d);
    if (t == null) return "";
    if (!t) return assessment(d) === "declared" ? "" : "no votes left to count on our estimate";
    return `about ${about(t)} vote${t === 1 ? "" : "s"} to count`;
  }
  // The breakdown by type, where the VEC's figures allow it.
  function toCountBreakdown(d) {
    const tc = d.to_count;
    if (!tc || !tc.total) return "";
    const parts = [];
    if (tc.postal) parts.push(`${about(tc.postal)} postal votes returned but not yet counted`);
    if (tc.early) parts.push(`${about(tc.early)} early votes`);
    if (tc.other) parts.push(`about ${about(tc.other)} absent, provisional, late postal and other votes (an estimate from 2022 turnout)`);
    const notBack = tc.postal_not_returned ? ` A further ${n(tc.postal_not_returned)} postal votes had been applied for but not returned by election day; those that arrive by 6 pm Fri 4 Dec are counted.` : "";
    return parts.length ? `Still to come: ${parts.join(", ")}.${notBack}` : notBack.trim();
  }
  const partyLabel = (code) => (code === "IND" ? "Independent" : App.partyName(code));
  // A plain sentence: "Liberal's Jarrod Bingham leads Labor's Broden Borg by 2,418 votes, with about 9,400 votes still to come."
  function sentence(d) {
    const s = sentenceText(d);
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function sentenceText(d) {
    if (!d.leader) return "No votes counted yet.";
    const a = assessment(d);
    const who = (r) => {
      const p = partyLabel(r.party);
      return `${r.party === "IND" ? "independent" : `${escapeHtml(p)}${/s$/.test(p) ? "'" : "'s"}`} ${escapeHtml(ui.niceName(r.name))}`;
    };
    const lead = who(d.leader);
    const t = toCount(d);
    const still = t ? `, with ${toCountText(d)}` : "";
    if (a === "declared") return `The VEC has declared ${escapeHtml(d.name)}: ${who(d.elected || d.leader)} won${d.tcp && d.margin_votes != null ? ` by ${n(d.margin_votes)} votes` : ""}.`;
    const tr = trailing(d);
    if (!tr) return `${lead} leads on first preferences; there's no two-candidate count yet${still}.`;
    const verb = a === "won" ? "has won on this site's assessment, leading" : a === "recount" ? "led before the recount," : "leads";
    return `${lead} ${verb} ${who(tr)} by ${n(d.margin_votes)} vote${d.margin_votes === 1 ? "" : "s"} on the two-candidate count${still}.`;
  }
  // Why a seat is in doubt, in words.
  function doubtNote(d) {
    if (assessment(d) === "recount") return "The VEC says this seat is being recounted.";
    if (d.doubt_reason === "first_preferences") return "There's no two-candidate count yet, so the lead is on first preferences only.";
    if (d.doubt_reason === "final_two") {
      const pair = new Set((d.tcp || []).map((r) => r.id));
      const third = (d.candidates || []).find((r) => !pair.has(r.id));
      return `The VEC's two-candidate count is between ${(d.tcp || []).map((r) => escapeHtml(partyLabel(r.party))).join(" and ")}, but ${third
        ? `${third.party === "IND" ? "an independent" : escapeHtml(partyLabel(third.party)).replace(/s$/, "s'").replace(/([^'])$/, "$1's")} candidate (${third.pct != null ? `${third.pct.toFixed(1)}%` : "–"} of first preferences)`
        : "a third candidate"} is within 2 points of that pair, so the final two may be different.`;
    }
    if (d.trail_needs_pct != null) {
      const tr = trailing(d);
      return `The trailing candidate has ${tr && tr.pct != null ? `${tr.pct.toFixed(1)}%` : "–"} of the two-candidate count so far and would need ${d.trail_needs_pct.toFixed(1)}% of the votes still to come (including those counted but not yet in the two-candidate count).`;
    }
    return "";
  }

  // Seats by bloc: won (declared or won) and ahead (leading, in doubt, recount).
  function blocTotals(res) {
    const t = {};
    Object.values(res.districts || {}).forEach((d) => {
      if (!d.leader || !d.total) return;
      const b = blocOf(d.leader.party);
      t[b] = t[b] || { b, won: 0, ahead: 0 };
      t[b][isWon(d) ? "won" : "ahead"]++;
    });
    return Object.values(t).sort(App.byValue((x) => x.won + x.ahead, (x) => x.b));
  }
  function counts(res) {
    const ds = Object.values(res.districts || {}).filter((d) => d.total && d.leader);
    return { doubt: ds.filter(isDoubt).length, changed: ds.filter((d) => d.changes_hands).length,
      declared: ds.filter((d) => assessment(d) === "declared").length, won: ds.filter(isWon).length, none: SEATS - ds.length };
  }
  // The summary: who is ahead, a hemicycle (won solid, ahead outlined), the 45-seat line, seats in doubt and changing
  // hands. compact: the home page's version.
  function summary(res, { compact = false } = {}) {
    const blocs = blocTotals(res);
    const c = counts(res);
    const top = blocs[0];
    const verdict = !top ? "No votes counted yet"
      : top.won >= MAJORITY ? `${BLOC_NAMES[top.b]} has won a majority on this site's assessment`
      : top.won + top.ahead >= MAJORITY ? `${BLOC_NAMES[top.b]} is ahead in ${top.won + top.ahead} seats, enough for a majority; ${top.won} won so far`
      : `No party is ahead in ${MAJORITY} seats yet; ${BLOC_NAMES[top.b]} is ahead in ${top.won + top.ahead}`;
    const segments = [];
    blocs.forEach((x) => {
      if (x.won) segments.push({ code: BLOC_CODE[x.b], n: x.won });
      if (x.ahead) segments.push({ code: BLOC_CODE[x.b], n: x.ahead, outline: true });
    });
    const aria = `${blocs.map((x) => `${BLOC_NAMES[x.b]} ${x.won} won, ${x.ahead} ahead`).join("; ")}${c.none ? `; ${c.none} with no count` : ""}. ${MAJORITY} seats for a majority.`;
    const hemi = App.hemicycle({ segments, className: "res-hemi-svg", label: `Hemicycle of the 88 seats: ${aria}` });
    const track = `<div class="hb-track res-track" role="img" aria-label="${escapeHtml(aria)}">${blocs.map((x) => {
      const style = `background:var(${App.partyVar(BLOC_CODE[x.b])});color:${App.inkVar(BLOC_CODE[x.b])}`;
      return `${x.won ? `<span class="hb-seg" style="flex:${x.won} 0 0;${style}">${x.won >= 4 ? x.won : ""}</span>` : ""}${x.ahead ? `<span class="hb-seg hb-lead" style="flex:${x.ahead} 0 0;${style}"></span>` : ""}`;
    }).join("")}${c.none ? `<span class="hb-seg hb-und" style="flex:${c.none} 0 0"></span>` : ""}<span class="hb-majority" style="left:${(100 * MAJORITY) / SEATS}%"></span></div>`;
    const rows = `<ul class="cs-parties">${blocs.map((x) => `<li style="--party-color: var(${App.partyVar(BLOC_CODE[x.b])})">
        <span class="cs-name">${escapeHtml(BLOC_NAMES[x.b])}</span><span class="cs-total">${x.won + x.ahead}</span>
        <span class="cs-split">${x.won} won · ${x.ahead} ahead</span></li>`).join("")}</ul>`;
    const stats = `<div class="cs-stats">
        <a class="cs-stat cs-doubt" href="doubtful.html"><span class="cs-stat-v">${c.doubt}</span><span class="cs-stat-l">seat${c.doubt === 1 ? "" : "s"} in doubt →</span></a>
        <a class="cs-stat" href="results.html#status=changed"><span class="cs-stat-v">${c.changed}</span><span class="cs-stat-l">changing hands →</span></a>
        <span class="cs-stat"><span class="cs-stat-v">${c.declared}</span><span class="cs-stat-l">of 88 declared by the VEC</span></span></div>`;
    return `<p class="cs-verdict"><strong>${escapeHtml(verdict)}.</strong></p>
      <div class="cs-grid${compact ? " cs-compact" : ""}"><figure class="cs-hemi">${hemi}<figcaption>Solid: won or declared. Outlined: ahead. ${MAJORITY} for a majority.</figcaption></figure>
      <div class="cs-side">${rows}${track}</div></div>${stats}
      <p class="muted small cs-note">Won, Leading and In doubt are this site's assessment of the VEC's figures, not the VEC's call; Declared is the VEC's. <a href="about.html#results">How seats are assessed</a></p>`;
  }

  // A small line of a seat's margin across its snapshots (results_history.json), drawn for the current leader: above the
  // line while they led, below it while someone else did. Snapshots without a two-candidate margin are skipped.
  function sparkline(rows, d, { w = 220, h = 54 } = {}) {
    if (!rows || !d.leader) return "";
    const pts = rows.filter((r) => r[3] != null).map((r) => ({ t: Date.parse(r[0]), v: r[1] === d.leader.party ? r[3] : -r[3], counted: r[4] }));
    if (pts.length < 2) return `<p class="muted small spark-none">Not enough updates yet to draw a trend.</p>`;
    const t0 = pts[0].t, t1 = pts[pts.length - 1].t || t0 + 1;
    const vmax = Math.max(...pts.map((p) => Math.abs(p.v)), 1);
    const x = (t) => 4 + ((w - 8) * (t - t0)) / Math.max(1, t1 - t0);
    const y = (v) => h / 2 - ((h / 2 - 5) * v) / vmax;
    const path = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
    const first = pts[0], last = pts[pts.length - 1];
    const label = `Margin across ${pts.length} updates: from ${first.v >= 0 ? "" : "behind by "}${n(Math.abs(first.v))} to ${last.v >= 0 ? "" : "behind by "}${n(Math.abs(last.v))} votes for ${partyLabel(d.leader.party)}`;
    return `<figure class="spark"><svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${escapeHtml(label)}">
        <line x1="0" x2="${w}" y1="${h / 2}" y2="${h / 2}" class="spark-zero"/>
        <path d="${path}" class="spark-line" style="stroke: var(${App.partyVar(d.leader.party)})"/>
        ${pts.map((p) => `<circle cx="${x(p.t).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="2.4" style="fill: var(${App.partyVar(p.v >= 0 ? d.leader.party : (trailing(d) || {}).party || "OTH")})"/>`).join("")}
      </svg><figcaption class="small muted">${escapeHtml(label)}, ${escapeHtml(fmtShort(first.t))} to ${escapeHtml(fmtShort(last.t))}.</figcaption></figure>`;
  }
  function fmtShort(t) {
    return new Date(t).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", weekday: "short", hour: "numeric", minute: "2-digit" }).replace(/\s+/g, " ").toLowerCase().replace(/^(\w)/, (m) => m.toUpperCase());
  }

  // How the postal votes counted so far split between the two candidates, against the whole 2CP count.
  function postalSplit(d) {
    const p = d.tcp_types && d.tcp_types.Postal;
    if (!d.tcp || !p || !(p[0] + p[1])) return '<p class="muted small">No postal votes in the two-candidate count yet.</p>';
    const [a, b] = d.tcp;
    const tot = p[0] + p[1];
    const pa = (100 * p[0]) / tot, pb = 100 - pa;
    const overall = a.pct != null ? ` On all votes in the two-candidate count: ${escapeHtml(partyLabel(a.party))} ${a.pct.toFixed(1)}%.` : "";
    return `${ui.splitBar({ code: a.party, label: partyLabel(a.party), value: pa }, { code: b.party, label: partyLabel(b.party), value: pb })}
      <p class="small muted">Postal votes in the two-candidate count so far: ${n(tot)} (${escapeHtml(partyLabel(a.party))} ${n(p[0])}, ${escapeHtml(partyLabel(b.party))} ${n(p[1])}).${overall}${
        d.booths_read_at ? ` By vote type as at ${escapeHtml(fmtShort(Date.parse(d.booths_read_at)))}.` : ""}</p>`;
  }

  // "Updated 12 minutes ago": when the seat's figures last changed.
  const changedAgo = (d) => (d.changed_at ? `updated ${ui.ago(d.changed_at)}` : "");

  // One seat as a row (wider screens) or a card (phones): one link to the seat's results.
  function seatRow(id, d, regionName) {
    const pct = d.counted_pct || 0;
    const lead = d.leader;
    return `<li><a class="seat-row" href="lower.html#${escapeHtml(id)}/results">
      <span class="sr-seat"><span class="sr-name">${escapeHtml(d.name)}</span><span class="sr-region">${escapeHtml(regionName || "")}${d.holder ? ` · held by ${escapeHtml(App.partyShort(d.holder))}` : ""}</span></span>
      <span class="sr-lead">${lead ? `${ui.chip(lead.party, App.partyShort(lead.party))} <span class="sr-cand">${escapeHtml(ui.niceName(lead.name))}</span>` : '<span class="muted">–</span>'}</span>
      <span class="sr-margin">${escapeHtml(marginText(d))}</span>
      <span class="sr-count"><span class="count-progress" aria-hidden="true"><span style="width:${Math.min(100, pct)}%"></span></span><span>${pct.toFixed(1)}% counted</span></span>
      <span class="sr-swing">${d.swing_2cp != null && lead ? `<span title="Change in ${escapeHtml(App.partyShort(lead.party))}'s two-candidate share since 2022">${escapeHtml(App.partyShort(lead.party))} ${App.fmtSwing(d.swing_2cp)}</span>` : '<span class="muted" title="No 2022 figure for the same two parties">–</span>'}</span>
      <span class="sr-status">${tag(d)}${d.changes_hands ? '<span class="st st-change" title="Ahead: a different party from the one that held the seat">Changing hands</span>' : ""}</span>
      <span class="sr-tocount">${escapeHtml(toCountText(d))}</span>
      <span class="sr-upd">${escapeHtml(changedAgo(d))}</span>
    </a></li>`;
  }

  // Home page: the count's summary, while counting continues (its height is reserved in style.css: #res-home-body).
  async function initHome() {
    const box = document.getElementById("res-home");
    if (!box) return;
    let res;
    try { res = await App.loadJSON("results"); } catch { box.hidden = true; return; }
    if (!counting(res)) { box.hidden = true; return; }
    const draw = (doc) => {
      document.getElementById("res-home-body").innerHTML = summary(doc, { compact: true });
      document.getElementById("res-home-upd").textContent = App.updatedLabel(doc.updated);
    };
    draw(res);
    App.pollJSON("results", App.RESULTS_POLL_MS, draw, res.updated);
  }

  App.Counting = { counting, assessment, isDoubt, isWon, tag, LABELS, marginText, toCount, toCountText, toCountBreakdown, sentence, doubtNote,
    summary, sparkline, postalSplit, seatRow, changedAgo, blocOf, leaderPct, trailing, partyLabel, fmtShort };
  initHome();
})();
