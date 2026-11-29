/* Doubtful seats: every seat this site assesses as in doubt (or the VEC is recounting), closest first by the two-candidate
   margin in votes (seats with no two-candidate margin last). Each card: a plain sentence, the margin, the votes still to
   come, how the margin has moved across this site's snapshots (data/results_history.json) and how postal votes have
   split so far (results.json -> tcp_types). No predictions of our own. */
(function () {
  "use strict";
  const App = window.App;
  const C = App.Counting;
  const { loadJSON, escapeHtml } = App;
  const ui = App.ui;
  const $ = (id) => document.getElementById(id);
  const n = (v) => Number(v || 0).toLocaleString("en-AU");
  let districts = {}, regions = {};

  const closeness = (a, b) => (a[1].margin_votes ?? Infinity) - (b[1].margin_votes ?? Infinity) || a[1].name.localeCompare(b[1].name);

  function card(id, d, hist) {
    const tc = d.to_count || {};
    const region = (regions[(districts[id] || {}).region] || {}).name || "";
    const tilesHtml = ui.tiles([
      { value: d.margin_votes != null && d.tcp ? n(d.margin_votes) : "–", label: d.tcp ? "vote margin (2CP)" : "no two-candidate count", code: d.leader && d.leader.party,
        sub: d.leader ? ui.chip(d.leader.party, App.partyShort(d.leader.party)) : "" },
      { value: C.toCount(d) != null ? n(C.toCount(d)) : "–", label: "votes still to come (estimate)" },
      { value: `${(d.counted_pct || 0).toFixed(1)}%`, label: "of enrolment counted" },
    ]);
    return `<article class="card dbt-card" id="${escapeHtml(id)}" aria-labelledby="${escapeHtml(id)}-h">
      <div class="card-head"><h2 id="${escapeHtml(id)}-h"><a href="lower.html#${escapeHtml(id)}/results">${escapeHtml(d.name)}</a></h2>
        <span class="dbt-tags">${C.tag(d)}${d.changes_hands ? '<span class="st st-change">Changing hands</span>' : ""}</span></div>
      <p class="muted small dbt-sub">${escapeHtml(region)}${d.holder ? ` · held by ${escapeHtml(App.partyName(d.holder))}` : ""} · ${escapeHtml(C.changedAgo(d))}</p>
      <p class="dbt-sentence">${C.sentence(d)}</p>
      ${tilesHtml}
      <p class="small">${escapeHtml(C.doubtNote(d))}</p>
      ${tc.total ? `<p class="small muted">${escapeHtml(C.toCountBreakdown(d))}</p>` : ""}
      <div class="dbt-grid">
        <div><h3 class="dbt-h3">How the margin has moved</h3>${C.sparkline(hist, d)}</div>
        <div><h3 class="dbt-h3">Postal votes so far</h3>${C.postalSplit(d)}</div>
      </div>
      <div class="btn-row"><a class="icon-btn" href="lower.html#${escapeHtml(id)}/results">Full count and booths</a>
        ${d.url ? `<a class="icon-btn" href="${escapeHtml(d.url)}" rel="noopener" target="_blank">VEC page ↗</a>` : ""}
        ${d.recount_source ? `<a class="icon-btn" href="${escapeHtml(d.recount_source)}" rel="noopener" target="_blank">VEC recount notice ↗</a>` : ""}</div>
    </article>`;
  }

  function render(res, history) {
    const all = Object.entries(res.districts || {}).filter(([, d]) => d.total);
    const list = all.filter(([, d]) => C.isDoubt(d)).sort(closeness);
    $("dbt-updated").textContent = App.updatedLabel(res.updated);
    $("dbt-lead").innerHTML = list.length
      ? `<strong>${list.length} of ${all.length} seat${all.length === 1 ? "" : "s"}</strong> could still change on this site's assessment, ${
        list.filter(([, d]) => d.doubt_reason === "close").length} of them because the margin is close${
        list.filter(([, d]) => d.doubt_reason === "final_two").length ? `, ${list.filter(([, d]) => d.doubt_reason === "final_two").length} because the final two candidates may differ from the VEC's two-candidate count` : ""}${
        list.filter(([, d]) => C.assessment(d) === "recount").length ? `, ${list.filter(([, d]) => C.assessment(d) === "recount").length} being recounted` : ""}.`
      : "No seat is in doubt on this site's assessment.";
    $("dbt-jump").innerHTML = list.map(([id, d]) => `<a href="#${escapeHtml(id)}">${escapeHtml(d.name)}</a>`).join("");
    const hist = (history && history.districts) || {};
    $("dbt-list").innerHTML = list.map(([id, d]) => card(id, d, hist[id])).join("");
    $("dbt-rule").textContent = res.call_rule ? res.call_rule.text : "";
  }

  async function init() {
    let res, history;
    try {
      [res, history] = await Promise.all([loadJSON("results"), loadJSON("results_history").catch(() => null)]);
      const [ds, rs] = await Promise.all([loadJSON("districts"), loadJSON("regions")]);
      ds.districts.forEach((d) => { districts[d.id] = d; });
      rs.regions.forEach((r) => { regions[r.id] = r; });
    } catch (err) {
      App.showError($("dbt-list"), err);
      return;
    }
    if (!C.counting(res)) {
      $("dbt-lead").textContent = "Counting begins 6 pm Sat 28 Nov.";
      $("dbt-list").innerHTML = "";
      return;
    }
    render(res, history);
    // A seat named in the hash (doubtful.html#melton): scroll to it once drawn.
    const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (target) target.scrollIntoView();
    App.pollJSON("results", App.RESULTS_POLL_MS, (doc) => {
      App.loadFresh("results_history").then((h) => { history = h; }).catch(() => {}).finally(() => render(doc, history));
    }, res.updated);
  }

  init();
})();
