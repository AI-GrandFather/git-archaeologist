const USE_COLOR = process.stdout.isTTY && !process.env.NO_COLOR;

const C = {
  reset: USE_COLOR ? "\x1b[0m" : "",
  bold: USE_COLOR ? "\x1b[1m" : "",
  dim: USE_COLOR ? "\x1b[2m" : "",
  red: USE_COLOR ? "\x1b[31m" : "",
  green: USE_COLOR ? "\x1b[32m" : "",
  yellow: USE_COLOR ? "\x1b[33m" : "",
  blue: USE_COLOR ? "\x1b[34m" : "",
  magenta: USE_COLOR ? "\x1b[35m" : "",
  cyan: USE_COLOR ? "\x1b[36m" : "",
};

const ANSI_RE = /\x1b\[[0-9;]*m/g;

function stripAnsi(s) {
  return String(s).replace(ANSI_RE, "");
}

function padRight(s, width) {
  const len = stripAnsi(s).length;
  return len >= width ? String(s) : String(s) + " ".repeat(width - len);
}

function padLeft(s, width) {
  const len = stripAnsi(s).length;
  return len >= width ? String(s) : " ".repeat(width - len) + String(s);
}

function truncate(s, max) {
  const str = String(s);
  if (str.length <= max) return str;
  if (max <= 3) return str.slice(0, max);
  return "..." + str.slice(str.length - (max - 3));
}

export function renderTable(headers, rows, aligns = []) {
  const widths = headers.map((h, idx) => {
    let w = stripAnsi(h).length;
    for (const r of rows) {
      const len = stripAnsi(r[idx] ?? "").length;
      if (len > w) w = len;
    }
    return w;
  });

  const sep = widths.map((w) => "-".repeat(w)).join("  ");
  const headLine = headers
    .map((h, idx) =>
      aligns[idx] === "right" ? padLeft(C.bold + h + C.reset, widths[idx]) : padRight(C.bold + h + C.reset, widths[idx])
    )
    .join("  ");

  const body = rows.map((r) =>
    r
      .map((cell, idx) =>
        aligns[idx] === "right" ? padLeft(cell ?? "", widths[idx]) : padRight(cell ?? "", widths[idx])
      )
      .join("  ")
  );

  return [headLine, C.dim + sep + C.reset, ...body].join("\n");
}

function tierBadge(tier) {
  if (tier === "critical") return C.red + C.bold + "CRIT" + C.reset;
  if (tier === "high") return C.yellow + C.bold + "HIGH" + C.reset;
  if (tier === "medium") return C.cyan + "MED " + C.reset;
  return C.green + "LOW " + C.reset;
}

function healthColor(score) {
  if (score >= 80) return C.green;
  if (score >= 60) return C.yellow;
  return C.red;
}

export function renderSparkline(values) {
  const ticks = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
  if (!values.length) return "(no data)";
  const max = Math.max(...values, 1);
  return values
    .map((v) => ticks[Math.min(ticks.length - 1, Math.floor((v / max) * (ticks.length - 1)))])
    .join("");
}

function formatDate(tsSec) {
  if (!tsSec) return "n/a";
  return new Date(tsSec * 1000).toISOString().slice(0, 10);
}

export function formatHotspotsReport(report, top = 15) {
  const lines = [];
  const files = report.hotspots.files.slice(0, top);
  lines.push(`${C.bold}${C.cyan}HOTSPOTS (Churn × Complexity)${C.reset}  ${C.dim}top ${files.length} of ${report.hotspots.files.length} files${C.reset}`);

  if (files.length === 0) {
    lines.push("  No active files found in the selected commit window.");
    return lines.join("\n");
  }

  const rows = files.map((f, i) => [
    String(i + 1),
    tierBadge(f.riskTier),
    String(f.hotspotScore.toFixed(1)),
    String(f.commits),
    String(f.cyclomaticProxy),
    String(f.codeLines),
    f.primaryOwner ? `${f.primaryOwner} (${f.primaryOwnerPercent}%)` : "n/a",
    truncate(f.path, 48),
  ]);

  lines.push(
    renderTable(
      ["#", "Tier", "Score", "Commits", "Cyclo", "LOC", "Primary Owner", "File"],
      rows,
      ["right", "left", "right", "right", "right", "right", "left", "left"]
    )
  );
  return lines.join("\n");
}

export function formatCouplingReport(report, top = 15, crossDirOnly = false) {
  const lines = [];
  let pairs = report.coupling.pairs;
  if (crossDirOnly) pairs = pairs.filter((p) => p.crossDirectory);
  const shown = pairs.slice(0, top);

  lines.push(
    `${C.bold}${C.cyan}TEMPORAL COUPLING${C.reset}  ${C.dim}${shown.length} of ${pairs.length} pairs (skipped ${report.coupling.summary.skippedBulkCommits} bulk commits > ${report.coupling.summary.maxCommitFiles} files)${C.reset}`
  );

  if (shown.length === 0) {
    lines.push("  No coupled file pairs exceeded thresholds.");
    return lines.join("\n");
  }

  const rows = shown.map((p) => [
    p.crossDirectory ? C.red + C.bold + "CROSS-DIR" + C.reset : C.dim + "same-dir " + C.reset,
    `${p.couplingPercent}%`,
    `${p.sharedCommits}/${Math.min(p.commitsA, p.commitsB)}`,
    truncate(p.fileA, 38),
    truncate(p.fileB, 38),
  ]);

  lines.push(
    renderTable(
      ["Boundary", "Ratio", "Shared", "File A", "File B"],
      rows,
      ["left", "right", "right", "left", "left"]
    )
  );
  return lines.join("\n");
}

export function formatBusFactorReport(report, topDirs = 12) {
  const lines = [];
  const bf = report.ownership.repoBusFactor;
  const bfColor = bf.busFactor <= 1 ? C.red : bf.busFactor === 2 ? C.yellow : C.green;

  lines.push(
    `${C.bold}${C.cyan}BUS FACTOR & KNOWLEDGE SILOS${C.reset}  ${C.dim}(half-life: ${bf.halfLifeDays}d)${C.reset}`
  );
  lines.push(
    `  Repo Bus Factor: ${bfColor}${C.bold}${bf.busFactor}${C.reset}  |  Top Author: ${bf.topAuthor || "n/a"} (${Math.round((bf.topAuthorShare || 0) * 100)}%)  |  Bug-Fix Ratio: ${report.ownership.bugFixStats.bugFixPercent}% (${report.ownership.bugFixStats.totalBugFixes}/${report.ownership.bugFixStats.totalCommits})`
  );

  const dirs = report.ownership.directories.slice(0, topDirs);
  if (dirs.length > 0) {
    lines.push("");
    const rows = dirs.map((d) => [
      d.isSilo ? C.red + C.bold + "SILO" + C.reset : C.green + "OK  " + C.reset,
      String(d.busFactor),
      String(d.authorCount),
      String(d.commits),
      `${d.topAuthor || "n/a"} (${d.topAuthorPercent}%)`,
      truncate(d.directory, 40),
    ]);
    lines.push(
      renderTable(
        ["Status", "BF", "Authors", "Commits", "Primary Owner", "Directory"],
        rows,
        ["left", "right", "right", "right", "left", "left"]
      )
    );
  }

  if (report.ownership.singleOwnerHotspots.length > 0) {
    lines.push("");
    lines.push(`${C.bold}${C.yellow}SINGLE-OWNER CRITICAL HOTSPOTS (>85% ownership)${C.reset}`);
    const sRows = report.ownership.singleOwnerHotspots.slice(0, 8).map((s) => [
      tierBadge(s.riskTier),
      String(s.hotspotScore.toFixed(1)),
      `${s.primaryOwner} (${s.primaryOwnerPercent}%)`,
      String(s.commits),
      truncate(s.path, 48),
    ]);
    lines.push(
      renderTable(
        ["Tier", "Score", "Sole Owner", "Commits", "File"],
        sRows,
        ["left", "right", "left", "right", "left"]
      )
    );
  }

  return lines.join("\n");
}

export function formatFullSummary(report) {
  const lines = [];
  const hc = healthColor(report.health.score);
  lines.push(`${C.bold}git-archaeologist${C.reset}  ${C.dim}— ${report.repo.name} (${report.repo.branch} @ ${report.repo.head})${C.reset}`);
  lines.push(
    `Window: ${formatDate(report.repo.oldestCommit)} -> ${formatDate(report.repo.newestCommit)}  |  Commits: ${report.repo.analyzedCommits}  |  Tracked Files: ${report.repo.trackedFiles}  |  Authors: ${report.ownership.authors.length}`
  );
  lines.push(
    `Architecture Health: ${hc}${C.bold}${report.health.score}/100 (Grade ${report.health.grade})${C.reset}  ${C.dim}[penalties: hotspots -${report.health.penalties.hotspots}, coupling -${report.health.penalties.coupling}, bus-factor -${report.health.penalties.busFactor}, bugs -${report.health.penalties.bugFixes}]${C.reset}`
  );

  if (report.ownership.weeklyTrends.length > 0) {
    const recent = report.ownership.weeklyTrends.slice(-16);
    const spark = renderSparkline(recent.map((w) => w.commits));
    lines.push(`Weekly Commit Velocity (${recent.length}w): ${C.cyan}${spark}${C.reset}`);
  }

  lines.push("");
  lines.push(formatHotspotsReport(report, 10));
  lines.push("");
  lines.push(formatCouplingReport(report, 8, false));
  lines.push("");
  lines.push(formatBusFactorReport(report, 8));
  lines.push("");
  lines.push(`${C.bold}${C.magenta}RECOMMENDATIONS${C.reset}`);
  for (const rec of report.health.recommendations) {
    lines.push(`  • ${rec}`);
  }
  return lines.join("\n");
}
