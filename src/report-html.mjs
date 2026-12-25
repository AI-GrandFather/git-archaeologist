/**
 * Self-contained interactive HTML Executive Dashboard (zero external CDNs).
 */

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function buildHealthGaugeSvg(score, grade) {
  const clamped = Math.max(0, Math.min(100, Number(score) || 0));
  const radius = 56;
  const cx = 74;
  const cy = 74;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);
  const color = clamped >= 80 ? "#22c55e" : clamped >= 60 ? "#f59e0b" : "#ef4444";

  return `<svg viewBox="0 0 148 148" width="136" height="136" aria-label="Architecture Health Score">
    <circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="#1e293b" stroke-width="12" />
    <circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${color}" stroke-width="12"
      stroke-linecap="round"
      stroke-dasharray="${circumference.toFixed(2)}"
      stroke-dashoffset="${dashOffset.toFixed(2)}"
      transform="rotate(-90 ${cx} ${cy})" />
    <text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="#f8fafc" font-size="30" font-weight="700">${clamped}</text>
    <text x="${cx}" y="${cy + 18}" text-anchor="middle" fill="${color}" font-size="13" font-weight="600">GRADE ${escapeHtml(grade)}</text>
  </svg>`;
}

function buildTrendSparklineSvg(weeklyTrends) {
  const data = weeklyTrends.slice(-26);
  if (data.length === 0) {
    return `<svg viewBox="0 0 640 150" class="chart-svg"><text x="320" y="80" text-anchor="middle" fill="#94a3b8" font-size="13">No weekly commit history in selected window</text></svg>`;
  }

  const W = 640;
  const H = 160;
  const padL = 36;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(...data.map((d) => d.commits), 1);
  const stepX = data.length > 1 ? plotW / (data.length - 1) : plotW;
  const barW = Math.max(4, Math.min(18, plotW / Math.max(data.length, 1) - 3));

  const commitPts = data.map((d, i) => {
    const x = data.length === 1 ? padL + plotW / 2 : padL + i * stepX;
    const y = padT + plotH - (d.commits / maxVal) * plotH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const areaPts = [
    `${padL},${padT + plotH}`,
    ...commitPts,
    `${(data.length === 1 ? padL + plotW / 2 : padL + (data.length - 1) * stepX).toFixed(1)},${padT + plotH}`,
  ].join(" ");

  const bugBars = data.map((d, i) => {
    const cx = data.length === 1 ? padL + plotW / 2 : padL + i * stepX;
    const h = (d.bugFixes / maxVal) * plotH;
    const y = padT + plotH - h;
    return `<rect x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="2" fill="#f97316" opacity="0.85"><title>${escapeHtml(d.week)}: ${d.commits} commits, ${d.bugFixes} bug fixes (${d.bugFixPercent}%)</title></rect>`;
  }).join("");

  const firstLabel = data[0]?.week || "";
  const midLabel = data[Math.floor(data.length / 2)]?.week || "";
  const lastLabel = data[data.length - 1]?.week || "";

  return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" aria-label="Weekly Commit and Bug-Fix Trend">
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" />
    <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#334155" />
    <text x="${padL - 6}" y="${padT + 8}" text-anchor="end" fill="#94a3b8" font-size="10">${maxVal}</text>
    <text x="${padL - 6}" y="${padT + plotH}" text-anchor="end" fill="#94a3b8" font-size="10">0</text>
    <polygon points="${areaPts}" fill="#38bdf8" opacity="0.16" />
    <polyline points="${commitPts.join(" ")}" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-linejoin="round" />
    ${bugBars}
    <text x="${padL}" y="${H - 8}" fill="#94a3b8" font-size="10">${escapeHtml(firstLabel)}</text>
    <text x="${padL + plotW / 2}" y="${H - 8}" text-anchor="middle" fill="#94a3b8" font-size="10">${escapeHtml(midLabel)}</text>
    <text x="${W - padR}" y="${H - 8}" text-anchor="end" fill="#94a3b8" font-size="10">${escapeHtml(lastLabel)}</text>
  </svg>`;
}

function buildHotspotBubbleSvg(files) {
  const top = files.slice(0, 60);
  const W = 680;
  const H = 320;
  const padL = 48;
  const padR = 24;
  const padT = 20;
  const padB = 38;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  if (top.length === 0) {
    return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg"><text x="${W / 2}" y="${H / 2}" text-anchor="middle" fill="#94a3b8" font-size="13">No files to plot</text></svg>`;
  }

  const maxLoc = Math.max(...top.map((f) => f.codeLines), 1);

  const circles = top.map((f, idx) => {
    const x = padL + (f.churnScore / 100) * plotW;
    const y = padT + plotH - (f.complexityScore / 100) * plotH;
    const r = Math.max(5, Math.min(22, 5 + Math.sqrt(f.codeLines / maxLoc) * 17));
    const bfRiskColor = f.primaryOwnerShare >= 0.85
      ? "#ef4444"
      : f.busFactor <= 1
        ? "#f59e0b"
        : "#22c55e";
    return `<circle class="bubble" data-idx="${idx}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}"
      fill="${bfRiskColor}" fill-opacity="0.72" stroke="#f8fafc" stroke-opacity="0.45" stroke-width="1.2">
      <title>${escapeHtml(f.path)} | Hotspot: ${f.hotspotScore} | Commits: ${f.commits} | Cyclomatic: ${f.cyclomaticProxy} | LOC: ${f.codeLines} | Owner: ${escapeHtml(f.primaryOwner || "n/a")} (${f.primaryOwnerPercent}%)</title>
    </circle>`;
  }).join("");

  return `<svg id="bubble-svg" viewBox="0 0 ${W} ${H}" class="chart-svg" aria-label="Hotspot Bubble Chart">
    <rect x="${padL + plotW * 0.5}" y="${padT}" width="${plotW * 0.5}" height="${plotH * 0.5}" fill="#ef4444" opacity="0.06" />
    <text x="${W - padR - 6}" y="${padT + 14}" text-anchor="end" fill="#fca5a5" font-size="10" opacity="0.85">DANGER ZONE (High Churn + High Complexity)</text>
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" />
    <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="#334155" />
    <line x1="${padL + plotW / 2}" y1="${padT}" x2="${padL + plotW / 2}" y2="${padT + plotH}" stroke="#334155" stroke-dasharray="4 4" />
    <line x1="${padL}" y1="${padT + plotH / 2}" x2="${W - padR}" y2="${padT + plotH / 2}" stroke="#334155" stroke-dasharray="4 4" />
    <text x="${padL + plotW / 2}" y="${H - 8}" text-anchor="middle" fill="#94a3b8" font-size="11">Normalized Churn Score (0 - 100)</text>
    <text x="14" y="${padT + plotH / 2}" text-anchor="middle" fill="#94a3b8" font-size="11" transform="rotate(-90 14 ${padT + plotH / 2})">Complexity Score (0 - 100)</text>
    ${circles}
  </svg>`;
}

function buildCouplingMatrixHtml(matrix) {
  if (!matrix || !matrix.files || matrix.files.length === 0) {
    return `<p class="muted">No coupled file matrix available at current thresholds.</p>`;
  }
  const shortName = (p) => p.split("/").slice(-2).join("/");
  const headerCells = matrix.files
    .map((f, i) => `<th title="${escapeHtml(f)}">#${i + 1}</th>`)
    .join("");
  const rows = matrix.files
    .map((f, rIdx) => {
      const cells = matrix.values[rIdx]
        .map((val, cIdx) => {
          if (rIdx === cIdx) return `<td class="mx-diag">—</td>`;
          const alpha = (val / 100) * 0.85;
          const bg = val > 0 ? `rgba(249, 115, 22, ${alpha.toFixed(2)})` : "transparent";
          const txt = val > 0 ? `${val}%` : "";
          return `<td style="background:${bg}" title="${escapeHtml(f)} <-> ${escapeHtml(matrix.files[cIdx])}: ${val}%">${txt}</td>`;
        })
        .join("");
      return `<tr><th class="mx-row" title="${escapeHtml(f)}">#${rIdx + 1} ${escapeHtml(shortName(f))}</th>${cells}</tr>`;
    })
    .join("");

  return `<div class="table-wrap"><table class="matrix-table"><thead><tr><th>File</th>${headerCells}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

/**
 * Generate the complete self-contained HTML Executive Dashboard.
 */
export function generateHtmlReport(report) {
  const payload = {
    hotspots: report.hotspots.files.slice(0, 200),
    coupling: report.coupling.pairs.slice(0, 150),
    directories: report.ownership.directories.slice(0, 80),
  };

  const gaugeSvg = buildHealthGaugeSvg(report.health.score, report.health.grade);
  const bubbleSvg = buildHotspotBubbleSvg(report.hotspots.files);
  const trendSvg = buildTrendSparklineSvg(report.ownership.weeklyTrends);
  const matrixHtml = buildCouplingMatrixHtml(report.coupling.matrix);

  const recItems = report.health.recommendations
    .map((r) => `<li>${escapeHtml(r)}</li>`)
    .join("");

  const siloCards = report.ownership.singleOwnerHotspots.length === 0
    ? `<p class="muted">No single-owner critical hotspots (&gt;85% weighted ownership) detected.</p>`
    : report.ownership.singleOwnerHotspots.slice(0, 8).map((s) => `
      <div class="silo-card">
        <div class="silo-top">
          <span class="badge badge-${escapeHtml(s.riskTier)}">${escapeHtml(s.riskTier.toUpperCase())}</span>
          <span class="silo-score">Score ${s.hotspotScore}</span>
        </div>
        <div class="silo-path" title="${escapeHtml(s.path)}">${escapeHtml(s.path)}</div>
        <div class="silo-meta">${escapeHtml(s.primaryOwner || "Unknown")} owns <strong>${s.primaryOwnerPercent}%</strong> (${s.commits} commits, ${s.codeLines} LOC)</div>
      </div>`).join("");

  const authorRows = report.ownership.authors.slice(0, 15).map((a) => `
    <tr>
      <td><strong>${escapeHtml(a.name)}</strong><div class="sub">${escapeHtml(a.email)}</div></td>
      <td class="num">${a.commits}</td>
      <td class="num">${Math.round(a.bugFixRatio * 100)}%</td>
      <td class="num">+${a.linesAdded} / -${a.linesDeleted}</td>
      <td>${escapeHtml(a.primaryModules.join(", ") || "(root)")}</td>
    </tr>`).join("");

  const dateRange = report.repo.oldestCommit && report.repo.newestCommit
    ? `${new Date(report.repo.oldestCommit * 1000).toISOString().slice(0, 10)} → ${new Date(report.repo.newestCommit * 1000).toISOString().slice(0, 10)}`
    : "n/a";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>git-archaeologist — ${escapeHtml(report.repo.name)}</title>
<style>
  :root {
    --bg: #0b1120; --surface: #111827; --surface2: #1e293b; --border: #263348;
    --text: #f1f5f9; --muted: #94a3b8; --accent: #38bdf8;
    --red: #ef4444; --amber: #f59e0b; --green: #22c55e; --orange: #f97316;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
  .wrap { max-width: 1280px; margin: 0 auto; padding: 24px 20px 64px; }
  header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 20px; padding: 22px 24px; background: var(--surface); border: 1px solid var(--border); border-radius: 14px; margin-bottom: 20px; }
  h1 { margin: 0 0 6px; font-size: 22px; letter-spacing: -0.02em; }
  h2 { margin: 0 0 12px; font-size: 16px; color: #e2e8f0; }
  .meta { color: var(--muted); font-size: 13px; }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .kpi { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; }
  .kpi-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  .kpi-val { font-size: 24px; font-weight: 700; margin-top: 4px; }
  .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(460px, 1fr)); gap: 18px; margin-bottom: 20px; }
  .panel { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 18px 20px; margin-bottom: 20px; }
  .chart-svg { width: 100%; height: auto; display: block; }
  .legend { display: flex; flex-wrap: wrap; gap: 14px; font-size: 12px; color: var(--muted); margin-top: 8px; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 5px; vertical-align: middle; }
  .controls { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; align-items: center; }
  input[type="search"], select { background: var(--surface2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 7px 10px; font-size: 13px; }
  label.toggle { font-size: 13px; color: var(--muted); display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); }
  th { color: var(--muted); font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr:hover td { background: rgba(56, 189, 248, 0.05); }
  .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 700; }
  .badge-critical { background: rgba(239, 68, 68, 0.18); color: #fca5a5; }
  .badge-high { background: rgba(245, 158, 11, 0.18); color: #fcd34d; }
  .badge-medium { background: rgba(56, 189, 248, 0.18); color: #7dd3fc; }
  .badge-low { background: rgba(34, 197, 94, 0.18); color: #86efac; }
  .badge-cross { background: rgba(249, 115, 22, 0.2); color: #fdba74; }
  .badge-same { background: rgba(148, 163, 184, 0.16); color: #cbd5e1; }
  .silo-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
  .silo-card { background: var(--surface2); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; }
  .silo-top { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
  .silo-score { font-size: 12px; color: var(--muted); }
  .silo-path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; word-break: break-all; margin-bottom: 6px; }
  .silo-meta { font-size: 12px; color: var(--muted); }
  .muted { color: var(--muted); font-size: 13px; }
  .sub { font-size: 11px; color: var(--muted); }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .recs { margin: 8px 0 0; padding-left: 18px; font-size: 13px; color: #cbd5e1; }
  .recs li { margin-bottom: 5px; }
  .bubble { cursor: pointer; transition: opacity 0.15s; }
  .bubble:hover { opacity: 1; stroke-width: 2.2; }
  #bubble-detail { margin-top: 8px; padding: 8px 12px; background: var(--surface2); border-radius: 8px; font-size: 12px; color: #e2e8f0; min-height: 36px; }
  .matrix-table th, .matrix-table td { text-align: center; padding: 6px 8px; font-size: 11px; }
  .matrix-table th.mx-row { text-align: left; font-family: ui-monospace, monospace; max-width: 210px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mx-diag { color: var(--muted); }
  footer { text-align: center; color: var(--muted); font-size: 12px; margin-top: 32px; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>git-archaeologist — ${escapeHtml(report.repo.name)}</h1>
      <div class="meta">Branch <strong>${escapeHtml(report.repo.branch)}</strong> @ <code>${escapeHtml(report.repo.head)}</code> · Window: ${escapeHtml(dateRange)} · Generated ${escapeHtml(report.meta.generatedAt.slice(0, 19).replace("T", " "))} UTC</div>
      <ul class="recs">${recItems}</ul>
    </div>
    <div>${gaugeSvg}</div>
  </header>

  <section class="kpi-grid">
    <div class="kpi"><div class="kpi-label">Commits Analyzed</div><div class="kpi-val">${report.repo.analyzedCommits}</div></div>
    <div class="kpi"><div class="kpi-label">Measured Files</div><div class="kpi-val">${report.hotspots.summary.totalMeasured}</div></div>
    <div class="kpi"><div class="kpi-label">Repo Bus Factor</div><div class="kpi-val">${report.ownership.repoBusFactor.busFactor}</div></div>
    <div class="kpi"><div class="kpi-label">Critical Hotspots</div><div class="kpi-val">${report.hotspots.summary.critical}</div></div>
    <div class="kpi"><div class="kpi-label">Cross-Dir Couplings</div><div class="kpi-val">${report.coupling.summary.crossDirectoryPairs}</div></div>
    <div class="kpi"><div class="kpi-label">Bug-Fix Ratio</div><div class="kpi-val">${report.ownership.bugFixStats.bugFixPercent}%</div></div>
  </section>

  <div class="grid-2">
    <section class="panel">
      <h2>Hotspot Bubble Chart (Churn × Complexity)</h2>
      ${bubbleSvg}
      <div class="legend">
        <span><span class="dot" style="background:#ef4444"></span>Sole Owner (&ge;85%)</span>
        <span><span class="dot" style="background:#f59e0b"></span>Bus Factor = 1</span>
        <span><span class="dot" style="background:#22c55e"></span>Shared Ownership (BF &ge; 2)</span>
        <span>Radius = LOC</span>
      </div>
      <div id="bubble-detail">Click any bubble to inspect file forensics.</div>
    </section>

    <section class="panel">
      <h2>Weekly Commit Velocity &amp; Bug-Fix Trend</h2>
      ${trendSvg}
      <div class="legend">
        <span><span class="dot" style="background:#38bdf8"></span>Total Commits / Week</span>
        <span><span class="dot" style="background:#f97316"></span>Bug-Fix Commits / Week</span>
      </div>
      <h2 style="margin-top:18px;">Single-Owner Critical Hotspots</h2>
      <div class="silo-grid">${siloCards}</div>
    </section>
  </div>

  <section class="panel">
    <h2>File Hotspots</h2>
    <div class="controls">
      <input id="hs-search" type="search" placeholder="Filter by file path or owner..." />
      <select id="hs-tier">
        <option value="all">All Risk Tiers</option>
        <option value="critical">Critical</option>
        <option value="high">High</option>
        <option value="medium">Medium</option>
        <option value="low">Low</option>
      </select>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Tier</th><th class="num">Score</th><th>File</th><th class="num">Commits</th><th class="num">Cyclo</th><th class="num">LOC</th><th>Primary Owner</th></tr>
        </thead>
        <tbody id="hs-body"></tbody>
      </table>
    </div>
  </section>

  <section class="panel">
    <h2>Temporal Coupling &amp; Cross-Boundary Leaks</h2>
    <div class="controls">
      <input id="cp-search" type="search" placeholder="Filter coupled file paths..." />
      <label class="toggle"><input id="cp-cross" type="checkbox" /> Cross-directory only</label>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Boundary</th><th class="num">Coupling</th><th class="num">Shared</th><th>File A</th><th>File B</th></tr>
        </thead>
        <tbody id="cp-body"></tbody>
      </table>
    </div>
    <h2 style="margin-top:20px;">Co-Change Matrix (Top Coupled Files)</h2>
    ${matrixHtml}
  </section>

  <div class="grid-2">
    <section class="panel">
      <h2>Bus Factor by Directory</h2>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Status</th><th class="num">BF</th><th class="num">Authors</th><th class="num">Commits</th><th>Primary Owner</th><th>Directory</th></tr></thead>
          <tbody id="dir-body"></tbody>
        </table>
      </div>
    </section>

    <section class="panel">
      <h2>Author Activity</h2>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Author</th><th class="num">Commits</th><th class="num">Bug-Fix %</th><th class="num">Lines +/-</th><th>Primary Modules</th></tr></thead>
          <tbody>${authorRows}</tbody>
        </table>
      </div>
    </section>
  </div>

  <footer>Generated by <strong>git-archaeologist</strong> · Zero-Dependency Git Repository Forensics</footer>
</div>

<script id="arch-data" type="application/json">${safeJsonForScript(payload)}</script>
<script>
(function () {
  var dataEl = document.getElementById("arch-data");
  var DATA = dataEl ? JSON.parse(dataEl.textContent || "{}") : { hotspots: [], coupling: [], directories: [] };

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderHotspots() {
    var q = (document.getElementById("hs-search").value || "").toLowerCase();
    var tier = document.getElementById("hs-tier").value;
    var rows = DATA.hotspots.filter(function (f) {
      if (tier !== "all" && f.riskTier !== tier) return false;
      if (q && f.path.toLowerCase().indexOf(q) === -1 && String(f.primaryOwner || "").toLowerCase().indexOf(q) === -1) return false;
      return true;
    }).slice(0, 60);

    var html = rows.map(function (f) {
      return "<tr>"
        + "<td><span class='badge badge-" + esc(f.riskTier) + "'>" + esc(f.riskTier.toUpperCase()) + "</span></td>"
        + "<td class='num'><strong>" + f.hotspotScore.toFixed(1) + "</strong></td>"
        + "<td class='mono'>" + esc(f.path) + "</td>"
        + "<td class='num'>" + f.commits + "</td>"
        + "<td class='num'>" + f.cyclomaticProxy + "</td>"
        + "<td class='num'>" + f.codeLines + "</td>"
        + "<td>" + esc(f.primaryOwner || "n/a") + " (" + (f.primaryOwnerPercent || 0) + "%)</td>"
        + "</tr>";
    }).join("");
    document.getElementById("hs-body").innerHTML = html || "<tr><td colspan='7' class='muted'>No matching files.</td></tr>";
  }

  function renderCoupling() {
    var q = (document.getElementById("cp-search").value || "").toLowerCase();
    var crossOnly = document.getElementById("cp-cross").checked;
    var rows = DATA.coupling.filter(function (p) {
      if (crossOnly && !p.crossDirectory) return false;
      if (q && p.fileA.toLowerCase().indexOf(q) === -1 && p.fileB.toLowerCase().indexOf(q) === -1) return false;
      return true;
    }).slice(0, 60);

    var html = rows.map(function (p) {
      var badge = p.crossDirectory
        ? "<span class='badge badge-cross'>CROSS-BOUNDARY</span>"
        : "<span class='badge badge-same'>SAME-DIR</span>";
      return "<tr>"
        + "<td>" + badge + "</td>"
        + "<td class='num'><strong>" + p.couplingPercent + "%</strong></td>"
        + "<td class='num'>" + p.sharedCommits + "/" + Math.min(p.commitsA, p.commitsB) + "</td>"
        + "<td class='mono'>" + esc(p.fileA) + "</td>"
        + "<td class='mono'>" + esc(p.fileB) + "</td>"
        + "</tr>";
    }).join("");
    document.getElementById("cp-body").innerHTML = html || "<tr><td colspan='5' class='muted'>No matching coupled pairs.</td></tr>";
  }

  function renderDirectories() {
    var html = DATA.directories.slice(0, 30).map(function (d) {
      var badge = d.isSilo
        ? "<span class='badge badge-critical'>SILO</span>"
        : "<span class='badge badge-low'>OK</span>";
      return "<tr>"
        + "<td>" + badge + "</td>"
        + "<td class='num'><strong>" + d.busFactor + "</strong></td>"
        + "<td class='num'>" + d.authorCount + "</td>"
        + "<td class='num'>" + d.commits + "</td>"
        + "<td>" + esc(d.topAuthor || "n/a") + " (" + d.topAuthorPercent + "%)</td>"
        + "<td class='mono'>" + esc(d.directory) + "</td>"
        + "</tr>";
    }).join("");
    document.getElementById("dir-body").innerHTML = html || "<tr><td colspan='6' class='muted'>No directory data.</td></tr>";
  }

  var bubbleSvg = document.getElementById("bubble-svg");
  if (bubbleSvg) {
    bubbleSvg.addEventListener("click", function (ev) {
      var target = ev.target;
      if (!target || !target.getAttribute) return;
      var idxStr = target.getAttribute("data-idx");
      if (idxStr == null) return;
      var f = DATA.hotspots[Number(idxStr)];
      if (!f) return;
      var detail = document.getElementById("bubble-detail");
      detail.innerHTML = "<strong>" + esc(f.path) + "</strong> — Hotspot <strong>" + f.hotspotScore.toFixed(1)
        + "</strong> (" + esc(f.riskTier) + ") · " + f.commits + " commits · Cyclomatic " + f.cyclomaticProxy
        + " · Max depth " + f.maxIndentDepth + " · " + f.codeLines + " LOC · Primary owner: "
        + esc(f.primaryOwner || "n/a") + " (" + (f.primaryOwnerPercent || 0) + "%)";
    });
  }

  document.getElementById("hs-search").addEventListener("input", renderHotspots);
  document.getElementById("hs-tier").addEventListener("change", renderHotspots);
  document.getElementById("cp-search").addEventListener("input", renderCoupling);
  document.getElementById("cp-cross").addEventListener("change", renderCoupling);

  renderHotspots();
  renderCoupling();
  renderDirectories();
})();
</script>
</body>
</html>`;
}
