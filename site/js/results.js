/* Results page: the 2026 count from data/results.json and data/results_lc.json (scripts/results.py, from the VEC's
   public results pages). A summary, then every seat as a sortable, filterable list (App.Counting.seatRow: a row on wider
   screens, a card on phones) and each region's count. The choices live in the hash, so a view can be shared:
   results.html#sort=margin&status=doubt&region=northern-victoria&lead=LIB&held=ALP.
   Won, Leading and In doubt are this site's assessment, never the VEC's call; Declared is the VEC's. */
(function () {
  "use strict";
  const App = window.App;
  const C = App.Counting;
  const { loadJSON, escapeHtml } = App;
  const $ = (id) => document.getElementById(id);
  const DEFAULTS = { sort: "updated", status: "all", region: "", lead: "", held: "" };
  const SORTS = {
    updated: (a, b) => (Date.parse(b[1].changed_at || 0) || 0) - (Date.parse(a[1].changed_at || 0) || 0) || a[1].name.localeCompare(b[1].name),
    margin: (a, b) => (a[1].margin_votes ?? Infinity) - (b[1].margin_votes ?? Infinity) || a[1].name.localeCompare(b[1].name),
    name: (a, b) => a[1].name.localeCompare(b[1].name),
    counted: (a, b) => (b[1].counted_pct || 0) - (a[1].counted_pct || 0) || a[1].name.localeCompare(b[1].name),
  };
  const STATUS = {
    all: () => true,
    doubt: (d) => C.isDoubt(d),
    changed: (d) => d.changes_hands,
    won: (d) => C.isWon(d),
  };
  let res = null, lc = null, districts = {}, regions = {};

  function readState() {
    const p = new URLSearchParams(location.hash.slice(1));
    const s = { ...DEFAULTS };
    Object.keys(DEFAULTS).forEach((k) => { if (p.get(k)) s[k] = p.get(k); });
    if (!SORTS[s.sort]) s.sort = DEFAULTS.sort;
    if (!STATUS[s.status]) s.status = DEFAULTS.status;
    return s;
  }
  function writeState(s) {
    const p = new URLSearchParams();
    Object.keys(DEFAULTS).forEach((k) => { if (s[k] && s[k] !== DEFAULTS[k]) p.set(k, s[k]); });
    const hash = p.toString();
    history.replaceState(null, "", hash ? `#${hash}` : location.pathname + location.search);
  }

  // Party filters list the parties actually leading (or that held seats), in the fixed party order.
  function partyOptions(codes, current) {
    return `<option value="">Any party</option>${[...new Set(codes)].sort(App.partyOrder).map((c) =>
      `<option value="${escapeHtml(c)}"${c === current ? " selected" : ""}>${escapeHtml(C.partyLabel(c))}</option>`).join("")}`;
  }
  function renderControls(s) {
    const ds = Object.values(res.districts).filter((d) => d.total);
    $("f-sort").value = s.sort;
    $("f-status").value = s.status;
    $("f-region").innerHTML = `<option value="">All regions</option>${Object.values(regions).sort((a, b) => a.name.localeCompare(b.name))
      .map((r) => `<option value="${escapeHtml(r.id)}"${r.id === s.region ? " selected" : ""}>${escapeHtml(r.name)}</option>`).join("")}`;
    $("f-lead").innerHTML = partyOptions(ds.filter((d) => d.leader).map((d) => d.leader.party), s.lead);
    $("f-held").innerHTML = partyOptions(ds.map((d) => d.holder).filter(Boolean), s.held);
  }

  function renderList() {
    const s = readState();
    const all = Object.entries(res.districts).filter(([, d]) => d.total);
    const rows = all.filter(([id, d]) => STATUS[s.status](d)
      && (!s.region || (districts[id] || {}).region === s.region)
      && (!s.lead || (d.leader && d.leader.party === s.lead))
      && (!s.held || d.holder === s.held)).sort(SORTS[s.sort]);
    $("res-count").textContent = `${rows.length} of ${all.length} seat${all.length === 1 ? "" : "s"}`;
    $("res-list").innerHTML = rows.length
      ? `<ol class="seat-rows">${rows.map(([id, d]) => C.seatRow(id, d, (regions[(districts[id] || {}).region] || {}).name)).join("")}</ol>`
      : '<p class="empty">No seat matches these choices.</p>';
    $("res-reset").hidden = Object.keys(DEFAULTS).every((k) => s[k] === DEFAULTS[k]);
  }

  function onControl() {
    writeState({ sort: $("f-sort").value, status: $("f-status").value, region: $("f-region").value, lead: $("f-lead").value, held: $("f-held").value });
    renderList();
  }

  function renderNotices() {
    const list = (res.notices || []).filter((x) => (x.recount || []).length || (x.declared || []).length);
    $("res-notices").hidden = !list.length;
    if (!list.length) return;
    const names = (ids) => ids.map((id) => `<a href="lower.html#${escapeHtml(id)}/results">${escapeHtml((res.districts[id] || districts[id] || { name: id }).name)}</a>`).join(", ");
    $("res-notices-list").innerHTML = `<ul class="res-notices">${list.map((x) => `<li><a href="${escapeHtml(x.url)}" rel="noopener" target="_blank">${escapeHtml(x.title)}</a>
      <span class="muted small">${escapeHtml(App.fmtDate(x.date))}</span>${x.recount.length ? `<br><span class="small">Recount: ${names(x.recount)}</span>` : ""}${
      x.declared.length ? `<br><span class="small">Declared: ${names(x.declared)}</span>` : ""}</li>`).join("")}</ul>`;
  }

  // The Legislative Council: each region's progress, quotas filled on first preferences, and once the VEC publishes
  // them, the five elected (in order) and its distribution of preferences.
  function renderCouncil() {
    const list = Object.entries((lc && lc.regions) || {}).filter(([, r]) => r.total);
    if (!list.length) return;
    $("res-lc").innerHTML = `<div class="lc-grid">${list.sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, r]) => {
      const groups = r.groups.filter((g) => g.quotas >= 0.15).slice(0, 7).map((g) => ({ ...g, name: g.name || `Group ${g.group}` }));
      const stage = r.declared ? '<span class="st st-declared">Declared</span>' : r.recount ? '<span class="st st-recount">Recount</span>'
        : `<span class="st st-leading">${escapeHtml(r.vec_stage ? `${r.vec_stage} count` : "Counting")}</span>`;
      return `<div class="lc-region"><h3><a href="upper.html#${escapeHtml(id)}">${escapeHtml(r.name)}</a> ${stage}</h3>
        <div class="count-progress" role="img" aria-label="${r.counted_pct.toFixed(1)}% of enrolment counted"><span style="width:${Math.min(100, r.counted_pct)}%"></span></div>
        <p class="muted small">${r.counted_pct.toFixed(1)}% of enrolment counted · quota ${r.quota ? r.quota.toLocaleString("en-AU") : "–"}${
          r.quota_source === "computed" ? " (formal votes ÷ 6, plus 1)" : ""}</p>
        ${r.elected.length ? `<p class="small"><strong>Elected${r.elected.length < r.positions ? ` so far (${r.elected.length} of ${r.positions})` : ""}:</strong> ${r.elected.map((x, i) => `${i + 1}. ${escapeHtml(App.ui.niceName(x))}`).join(", ")}</p>` : ""}
        ${App.quotaBars(groups)}
        ${r.dop_url ? `<p class="small"><a href="${escapeHtml(r.dop_url)}" rel="noopener" target="_blank">Distribution of preferences (VEC) ↗</a></p>`
          : '<p class="muted small">First preferences only: the VEC publishes the distribution of preferences once the count is complete.</p>'}</div>`;
    }).join("")}</div>`;
    $("res-lc-card").hidden = false;
  }

  // "Updates delayed": the latest results run (data/results_runs.json) is older than expected. Checked every minute.
  function checkDelay() {
    App.loadFresh("results_runs").then((runs) => {
      const late = App.resultsDelayed(runs);
      const box = $("res-delayed");
      box.hidden = !late;
      if (late) {
        box.innerHTML = `<strong>Updates delayed.</strong> The VEC's pages were last checked at ${escapeHtml(late.text)} (${late.mins} minutes ago); this site
          normally checks every 5 minutes from 8 am to 10 pm and every hour overnight. The figures below may be behind the
          <a href="https://www.vec.vic.gov.au/results/2026-results" rel="noopener" target="_blank">VEC's own pages</a>.`;
      }
    }).catch(() => {});
  }

  function render() {
    $("res-updated").textContent = [App.updatedLabel(res.updated), res.vec_updated ? `VEC figures as at ${res.vec_updated}` : ""].filter(Boolean).join(" · ");
    $("res-summary").innerHTML = C.summary(res);
    $("res-seats-card").hidden = false;
    renderList();
    renderNotices();
    renderCouncil();
  }

  async function init() {
    try {
      [res, lc] = await Promise.all([loadJSON("results"), loadJSON("results_lc").catch(() => null)]);
      const [ds, rs] = await Promise.all([loadJSON("districts"), loadJSON("regions")]);
      ds.districts.forEach((d) => { districts[d.id] = d; });
      rs.regions.forEach((r) => { regions[r.id] = r; });
    } catch (err) {
      App.showError($("res-summary"), err);
      return;
    }
    $("res-rule").textContent = res.call_rule ? res.call_rule.text : "";
    if (!C.counting(res)) {
      $("res-summary").innerHTML = `<div class="res-wait"><p class="res-wait-big">Counting begins 6 pm Sat 28 Nov</p>
        <p class="muted">Results will appear here as the Victorian Electoral Commission publishes them; this page checks for new figures every minute.</p></div>`;
      App.pollJSON("results", App.RESULTS_POLL_MS, (doc) => { if (C.counting(doc)) location.reload(); }, res.updated);
      return;
    }
    renderControls(readState());
    ["f-sort", "f-status", "f-region", "f-lead", "f-held"].forEach((id) => $(id).addEventListener("change", onControl));
    $("res-reset").addEventListener("click", () => { writeState(DEFAULTS); renderControls(DEFAULTS); renderList(); });
    window.addEventListener("hashchange", () => { renderControls(readState()); renderList(); });
    render();
    checkDelay();
    setInterval(() => { if (!document.hidden) checkDelay(); }, App.RESULTS_POLL_MS);
    // New figures: checked every minute while the page is open, redrawn in place (the choices are kept).
    App.pollJSON("results", App.RESULTS_POLL_MS, (doc) => {
      res = doc;
      App.loadFresh("results_lc").then((l) => { lc = l; }).catch(() => {}).finally(render);
    }, res.updated);
  }

  init();
})();
