#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { analyzeRepo } from "../src/analyzer.mjs";
import { generateHtmlReport } from "../src/report-html.mjs";
import {
  formatBusFactorReport,
  formatCouplingReport,
  formatFullSummary,
  formatHotspotsReport,
} from "../src/format-cli.mjs";

const VERSION = "1.0.0";

const HELP = `git-archaeologist v${VERSION} — Zero-Dependency Git Repository Forensics

Usage:
  git-arch analyze [repoPath] [options]      Full forensics summary (JSON / HTML dashboard)
  git-arch hotspots [repoPath] [options]     Churn × Complexity ranked hotspots
  git-arch coupling [repoPath] [options]     Hidden temporal coupling & cross-dir leaks
  git-arch bus-factor [repoPath] [options]   Time-decayed bus factor & knowledge silos
  git-arch ci-gate [repoPath] [options]      Fail CI if architecture thresholds are breached

Common Options:
  --since <window>           Commit window (e.g. 12m, 90d, 2y, 2025-01-01)
  --ignore <glob>            Additional ignore glob (repeatable)
  --no-default-ignores       Disable built-in lockfile/dist/node_modules ignores
  --half-life <days>         Exponential decay half-life for bus factor (default: 180)
  --max-commit-files <n>     Ignore bulk commits touching > N files (default: 30)
  --json                     Emit structured JSON to stdout
  --html <file>              Write self-contained interactive HTML dashboard

Command-Specific Options:
  --top <n>                  Limit displayed rows (default: 20)
  --min-commits <n>          Minimum shared commits for coupling (default: 3)
  --min-ratio <0-1>          Minimum coupling ratio (default: 0.5)
  --cross-dir-only           Show only cross-directory temporal coupling
  --max-hotspot <score>      [ci-gate] Fail if max hotspot score > threshold
  --min-bus-factor <n>       [ci-gate] Fail if repo bus factor < threshold
  --max-cross-coupling <n>   [ci-gate] Fail if cross-directory pairs > threshold
  --max-silo-hotspots <n>    [ci-gate] Fail if single-owner critical hotspots > threshold
  -h, --help                 Show this help message
  -v, --version              Show version
`;

function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    return { command: "help" };
  }
  if (args.includes("-v") || args.includes("--version")) {
    return { command: "version" };
  }

  const knownCommands = new Set(["analyze", "hotspots", "coupling", "bus-factor", "ci-gate"]);
  let command = "analyze";
  let idx = 0;

  if (knownCommands.has(args[0])) {
    command = args[0];
    idx = 1;
  }

  const positionals = [];
  const opts = {
    since: null,
    ignore: [],
    useDefaultIgnores: true,
    halfLifeDays: 180,
    maxCommitFiles: 30,
    minCommits: 3,
    minRatio: 0.5,
    top: 20,
    crossDirOnly: false,
    json: false,
    html: null,
    maxHotspot: null,
    minBusFactor: null,
    maxCrossCoupling: null,
    maxSiloHotspots: null,
  };

  function nextVal(flag) {
    if (idx + 1 >= args.length) {
      throw new Error(`Missing value for ${flag}`);
    }
    idx += 1;
    return args[idx];
  }

  for (; idx < args.length; idx++) {
    const a = args[idx];
    if (a === "--since") opts.since = nextVal(a);
    else if (a === "--ignore") opts.ignore.push(nextVal(a));
    else if (a === "--no-default-ignores") opts.useDefaultIgnores = false;
    else if (a === "--half-life") opts.halfLifeDays = Number(nextVal(a));
    else if (a === "--max-commit-files") opts.maxCommitFiles = Number(nextVal(a));
    else if (a === "--min-commits") opts.minCommits = Number(nextVal(a));
    else if (a === "--min-ratio") opts.minRatio = Number(nextVal(a));
    else if (a === "--top") opts.top = Number(nextVal(a));
    else if (a === "--cross-dir-only") opts.crossDirOnly = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--html") opts.html = nextVal(a);
    else if (a === "--max-hotspot") opts.maxHotspot = Number(nextVal(a));
    else if (a === "--min-bus-factor") opts.minBusFactor = Number(nextVal(a));
    else if (a === "--max-cross-coupling") opts.maxCrossCoupling = Number(nextVal(a));
    else if (a === "--max-silo-hotspots") opts.maxSiloHotspots = Number(nextVal(a));
    else if (a.startsWith("-")) throw new Error(`Unknown flag: ${a}`);
    else positionals.push(a);
  }

  return {
    command,
    repoPath: positionals[0] || ".",
    opts,
  };
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv);
  } catch (err) {
    console.error(`Error: ${err.message}\nRun 'git-arch --help' for usage.`);
    process.exit(2);
  }

  if (parsed.command === "help") {
    console.log(HELP);
    return;
  }
  if (parsed.command === "version") {
    console.log(VERSION);
    return;
  }

  const { command, repoPath, opts } = parsed;

  let report;
  try {
    report = await analyzeRepo(repoPath, {
      since: opts.since,
      ignore: opts.ignore,
      useDefaultIgnores: opts.useDefaultIgnores,
      minCouplingCommits: opts.minCommits,
      minCouplingRatio: opts.minRatio,
      maxCommitFiles: opts.maxCommitFiles,
      halfLifeDays: opts.halfLifeDays,
    });
  } catch (err) {
    console.error(`git-archaeologist failed: ${err.message}`);
    process.exit(2);
  }

  if (opts.html) {
    const outPath = path.resolve(opts.html);
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, generateHtmlReport(report), "utf8");
    if (!opts.json) {
      console.error(`HTML dashboard written to ${outPath}`);
    }
  }

  if (command === "analyze") {
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else console.log(formatFullSummary(report));
    return;
  }

  if (command === "hotspots") {
    if (opts.json) {
      console.log(JSON.stringify({
        repo: report.repo,
        summary: report.hotspots.summary,
        files: report.hotspots.files.slice(0, opts.top),
        directories: report.hotspots.directories,
      }, null, 2));
    } else {
      console.log(formatHotspotsReport(report, opts.top));
    }
    return;
  }

  if (command === "coupling") {
    const pairs = opts.crossDirOnly
      ? report.coupling.pairs.filter((p) => p.crossDirectory)
      : report.coupling.pairs;
    if (opts.json) {
      console.log(JSON.stringify({
        repo: report.repo,
        summary: report.coupling.summary,
        pairs: pairs.slice(0, opts.top),
      }, null, 2));
    } else {
      console.log(formatCouplingReport(report, opts.top, opts.crossDirOnly));
    }
    return;
  }

  if (command === "bus-factor") {
    if (opts.json) {
      console.log(JSON.stringify({
        repo: report.repo,
        ownership: report.ownership,
      }, null, 2));
    } else {
      console.log(formatBusFactorReport(report, opts.top));
    }
    return;
  }

  if (command === "ci-gate") {
    const violations = [];
    const maxHs = report.hotspots.summary.maxHotspotScore ?? 0;
    const repoBf = report.ownership.repoBusFactor.busFactor;
    const crossCoupling = report.coupling.summary.crossDirectoryPairs;
    const siloHotspots = report.ownership.singleOwnerHotspots.length;

    if (opts.maxHotspot !== null && maxHs > opts.maxHotspot) {
      violations.push(
        `Max hotspot score ${maxHs} exceeded --max-hotspot ${opts.maxHotspot} (file: ${report.hotspots.files[0]?.path || "n/a"})`
      );
    }
    if (opts.minBusFactor !== null && repoBf < opts.minBusFactor) {
      violations.push(
        `Repository bus factor ${repoBf} is below --min-bus-factor ${opts.minBusFactor}`
      );
    }
    if (opts.maxCrossCoupling !== null && crossCoupling > opts.maxCrossCoupling) {
      violations.push(
        `Cross-directory coupled pairs (${crossCoupling}) exceeded --max-cross-coupling ${opts.maxCrossCoupling}`
      );
    }
    if (opts.maxSiloHotspots !== null && siloHotspots > opts.maxSiloHotspots) {
      violations.push(
        `Single-owner critical hotspots (${siloHotspots}) exceeded --max-silo-hotspots ${opts.maxSiloHotspots}`
      );
    }

    const result = {
      passed: violations.length === 0,
      healthScore: report.health.score,
      grade: report.health.grade,
      metrics: {
        maxHotspotScore: maxHs,
        repoBusFactor: repoBf,
        crossDirectoryPairs: crossCoupling,
        singleOwnerHotspots: siloHotspots,
      },
      violations,
    };

    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.passed) {
      console.log(`PASS: git-archaeologist ci-gate (Health ${result.healthScore}/100, Max Hotspot ${maxHs}, Bus Factor ${repoBf}, Cross-Dir Coupling ${crossCoupling})`);
    } else {
      console.error("FAIL: git-archaeologist ci-gate violated thresholds:");
      for (const v of violations) console.error(`  - ${v}`);
    }

    process.exit(result.passed ? 0 : 1);
  }
}

main();
