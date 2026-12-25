# git-archaeologist

[![CI](https://github.com/AI-GrandFather/git-archaeologist/actions/workflows/ci.yml/badge.svg)](https://github.com/AI-GrandFather/git-archaeologist/actions/workflows/ci.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-blue)](./package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](./LICENSE)

Zero-dependency Git repository forensics and software architecture health engine.

Point it at any local Git repository to uncover **Churn × Complexity hotspots**, **hidden temporal coupling across directories**, **time-decayed Bus-Factor risks**, **knowledge silos**, and **bug-fix velocity trends** — via CLI tables, JSON, CI gates, or a self-contained offline HTML Executive Dashboard.

No SaaS account. No AST parser installs. No external npm dependencies. Just Node.js 20+ and `git`.

---

![Terminal demo of git-archaeologist](docs/demo.svg)

Run it without cloning or installing (Node.js 20 or newer):

```bash
npx github:AI-GrandFather/git-archaeologist hotspots ./express --top 12
```

[What changed in the latest version](CHANGELOG.md)

## Why git-archaeologist?

Static linters tell you what looks complicated today. They cannot tell you whether a complicated file actually hurts you.

A 600-line file untouched for three years is stable. A 600-line file edited 40 times in six months by a single engineer — while silently forcing edits in a completely different directory — is an architectural fire.

`git-archaeologist` combines Git history with lightweight structural complexity analysis to surface the highest-ROI refactoring and risk-reduction targets in seconds.

## Features

- **Streaming Git Forensics (`src/git-log.mjs`)**: Streams `git log --numstat --date=unix -M` via `child_process.spawn` (no `maxBuffer` crashes on large repos), tracks transitive file renames (`{old => new}`), skips binary files, and filters lockfiles/build artifacts.
- **Language-Agnostic Complexity Estimator (`src/complexity.mjs`)**: Computes code lines, cyclomatic-proxy branch score, and indentation depth/variance across JS/TS, Python, Go, Rust, Java, C/C++, Ruby, Swift, SQL, and more — stripping comments and strings first with zero parser dependencies.
- **Churn × Complexity Hotspots (`src/hotspots.mjs`)**: Geometric mean of log-normalized churn and structural complexity (0–100) for files and directories.
- **Temporal Coupling Engine (`src/coupling.mjs`)**: Detects pairs of files that co-change together while filtering out giant bulk/formatting commits (`> --max-commit-files`), flagging **Cross-Directory** and **Cross-Module** boundary leaks.
- **Time-Decayed Bus Factor & Knowledge Silos (`src/ownership.mjs`)**: Applies exponential time-decay (default half-life: 180 days) so commits from years ago do not hide current single-owner risk. Flags directory silos and sole-owner critical hotspots (>85% ownership).
- **Offline HTML Executive Dashboard (`src/report-html.mjs`)**: Single-file HTML report with inline SVG Health Gauge, interactive Hotspot Bubble Chart (X = Churn, Y = Complexity, Radius = LOC, Color = Bus-Factor Risk), Co-Change Matrix, Weekly Commit vs. Bug-Fix Sparkline, and live search/filter controls.
- **CI Quality Gate (`ci-gate`)**: Fails builds with exit code `1` when hotspot score, bus factor, cross-directory coupling, or sole-owner silos cross your thresholds.

---

## Quick Start

Requires **Node.js >= 20** and **git** on `PATH`.

```bash
# Run directly from a local clone
git clone https://github.com/AI-GrandFather/git-archaeologist.git
cd git-archaeologist

# Full forensics report on any repo
node bin/git-arch.mjs analyze /path/to/your-repo

# Generate an offline interactive HTML dashboard
node bin/git-arch.mjs analyze /path/to/your-repo --since 12m --html arch-report.html
```

Or link globally:

```bash
npm link
git-arch analyze . --html report.html
```

---

## CLI Commands

| Command | Description |
| --- | --- |
| `git-arch analyze [repoPath]` | Full forensics summary, health score, recommendations, optional `--json` or `--html <file>` |
| `git-arch hotspots [repoPath]` | Ranked Churn × Complexity file hotspots (`--top 20`) |
| `git-arch coupling [repoPath]` | Temporal coupling pairs (`--min-commits 3 --min-ratio 0.5 --cross-dir-only`) |
| `git-arch bus-factor [repoPath]` | Time-decayed repo & per-directory bus factor, silos, single-owner hotspots |
| `git-arch ci-gate [repoPath]` | Exit `0` on pass, `1` on threshold breach (`--max-hotspot`, `--min-bus-factor`, `--max-cross-coupling`, `--max-silo-hotspots`) |

### Common Flags

```text
--since <window>           Commit window (e.g. 12m, 90d, 2y, 2025-01-01)
--ignore <glob>            Additional ignore glob (repeatable)
--no-default-ignores       Disable built-in lockfile/dist/node_modules ignores
--half-life <days>         Exponential decay half-life for bus factor (default: 180)
--max-commit-files <n>     Ignore bulk commits touching > N files (default: 30)
--json                     Emit structured JSON to stdout
--html <file>              Write self-contained interactive HTML dashboard
```

### CI Gate Example (GitHub Actions)

```yaml
- name: Architecture Health Gate
  run: |
    npx github:AI-GrandFather/git-archaeologist ci-gate . \
      --since 12m \
      --max-hotspot 90 \
      --min-bus-factor 2 \
      --max-cross-coupling 5
```

---

## Forensics Math

### 1. Hotspot Score (0–100)
For each active tracked file:
- **Raw Churn** = `commits × (1 + 0.15 × ln(1 + linesAdded + linesDeleted))`
- **Composite Complexity** = `cyclomaticProxy + 2.5 × maxIndentDepth + 4.0 × indentStdDev + 1.8 × log2(codeLines + 1)`
- Both are log-normalized against the repository maximum to `[0, 100]`, then combined via geometric mean:
  `hotspotScore = sqrt(churnScore × complexityScore)`

A file only reaches the top tier when it is **both** frequently changed **and** structurally complex.

### 2. Temporal Coupling
Bulk commits touching more than `maxCommitFiles` (default `30`) are skipped. For every remaining pair `(A, B)` with `sharedCommits >= minCommits`:

`couplingRatio = sharedCommits / min(commitsA, commitsB)`

Pairs where `dirname(A) !== dirname(B)` are flagged as **Cross-Directory** boundary leaks.

### 3. Time-Decayed Bus Factor
Every commit receives an exponential recency weight:

`weight = 2^(-ageDays / halfLifeDays) × (1 + 0.25 × ln(1 + linesChanged))`

The **Bus Factor** is the minimum number of authors whose cumulative weighted share strictly exceeds `50%`.

---

## Programmatic API

```js
import { analyzeRepo, generateHtmlReport } from "@atharmushtaq9/git-archaeologist";
import fs from "node:fs/promises";

const report = await analyzeRepo("./my-repo", {
  since: "12m",
  halfLifeDays: 180,
  minCouplingCommits: 3,
  minCouplingRatio: 0.5,
});

console.log(report.health.score, report.health.grade);
console.log(report.hotspots.files.slice(0, 5));

await fs.writeFile("report.html", generateHtmlReport(report), "utf8");
```

---

## Running Tests

```bash
npm test
```

The test suite constructs a real temporary Git repository with multiple authors, backdated commits spanning 2+ years, file renames, binary/lockfile noise, deliberate hotspots, cross-directory temporal coupling, bulk commits, and a single-owner knowledge silo, then verifies every analyzer, CLI command, CI gate exit code, and HTML report inline script syntax.

---

## License

MIT © 2026 [Mian Muhammad Athar](https://atharbuilds.com)
