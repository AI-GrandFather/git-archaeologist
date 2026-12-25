import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  analyzeRepo,
  analyzeSourceComplexity,
  classifyCommit,
  computeBusFactorFromWeights,
  decayWeight,
  generateHtmlReport,
  globToRegExp,
  parseNumstatPath,
  parseSinceOption,
} from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../bin/git-arch.mjs");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.stack || err.message}`);
  }
}

function git(cwd, args, envExtra = {}) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...envExtra },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function writeRel(repoDir, relPath, content) {
  const abs = path.join(repoDir, relPath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
}

function commitAs(repoDir, { name, email, isoDate, message }) {
  git(repoDir, ["add", "-A"]);
  git(repoDir, ["commit", "-m", message, "--allow-empty"], {
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
    GIT_AUTHOR_DATE: isoDate,
    GIT_COMMITTER_DATE: isoDate,
  });
}

function complexPricingCode(version) {
  return `// Pricing Engine v${version}
export function calculatePrice(order, user, rules) {
  let total = 0;
  if (!order || !order.items || order.items.length === 0) {
    return 0;
  }
  for (const item of order.items) {
    if (item.disabled || item.qty <= 0) {
      continue;
    }
    let unit = item.price;
    if (user && user.tier === "enterprise") {
      if (item.category === "compute" && item.qty > 10) {
        unit = unit * 0.8;
      } else if (item.category === "storage" || item.qty > 50) {
        unit = unit * 0.85;
      } else {
        unit = unit * 0.92;
      }
    } else if (user && user.tier === "pro") {
      if (rules && rules.promoCode && (rules.promoCode === "SAVE20" || rules.promoCode === "VIP")) {
        unit = unit * 0.82;
      } else {
        unit = unit * 0.95;
      }
    }
    switch (item.taxClass) {
      case "digital":
        unit = unit * 1.08;
        break;
      case "exempt":
        break;
      default:
        unit = unit * 1.05;
    }
    total += unit * item.qty;
  }
  const discount = order.coupon ? (order.coupon.percent > 30 ? 0.3 : order.coupon.percent / 100) : 0;
  try {
    return Math.max(0, Number((total * (1 - discount) + ${version} * 0.01).toFixed(2)));
  } catch (err) {
    return total;
  }
}
`;
}

async function buildFixtureRepo() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "git-arch-fixture-"));
  git(dir, ["init", "-b", "main"]);

  // 1. Stale historical commits (~2.5 years ago) by Legacy Author "Eve"
  //    These should decay heavily so they do NOT mask recent bus-factor risk.
  for (let i = 1; i <= 8; i++) {
    await writeRel(dir, "src/core/old-router.mjs", `export const routeV = ${i};\nexport function route(p) { return p || "/"; }\n`);
    await writeRel(dir, "README.md", `# Fixture Repo v${i}\n`);
    commitAs(dir, {
      name: "Eve Historical",
      email: "eve@example.com",
      isoDate: `2024-03-0${i}T10:00:00Z`,
      message: `feat(core): legacy router iteration ${i}`,
    });
  }

  // 2. Rename src/core/old-router.mjs -> src/core/router.mjs (plus binary & lockfile to be ignored)
  git(dir, ["mv", "src/core/old-router.mjs", "src/core/router.mjs"]);
  await writeRel(dir, "package-lock.json", JSON.stringify({ lockfileVersion: 3, packages: {} }, null, 2));
  await writeRel(dir, "assets/logo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  commitAs(dir, {
    name: "Alice Dev",
    email: "alice@example.com",
    isoDate: "2026-09-01T12:00:00Z",
    message: "refactor(core): rename old-router to router and add assets",
  });

  // 3. Deliberate Hotspot + Cross-Directory Temporal Coupling:
  //    src/billing/pricing-engine.mjs <-> src/auth/entitlements.mjs co-changed 6 times
  for (let i = 1; i <= 6; i++) {
    const author = i % 2 === 0
      ? { name: "Alice Dev", email: "alice@example.com" }
      : { name: "Bob Eng", email: "bob@example.com" };
    await writeRel(dir, "src/billing/pricing-engine.mjs", complexPricingCode(i));
    await writeRel(
      dir,
      "src/auth/entitlements.mjs",
      `export function hasEntitlement(user, plan) {\n  if (!user) return false;\n  return user.tier === plan || user.rev === ${i};\n}\n`
    );
    commitAs(dir, {
      ...author,
      isoDate: `2026-10-0${i}T14:00:00Z`,
      message: i % 2 === 0
        ? `fix(billing): handle tier edge case ${i}`
        : `feat(billing): update pricing & entitlement check ${i}`,
    });
  }

  // Additional churn on pricing-engine.mjs so it is unambiguously the #1 hotspot
  for (let i = 7; i <= 10; i++) {
    await writeRel(dir, "src/billing/pricing-engine.mjs", complexPricingCode(i));
    commitAs(dir, {
      name: "Alice Dev",
      email: "alice@example.com",
      isoDate: `2026-11-0${i - 6}T15:00:00Z`,
      message: i === 10 ? "hotfix(billing): revert rounding regression" : `fix(billing): tax calculation patch ${i}`,
    });
  }

  // 4. Single-owner Knowledge Silo directory: src/legacy/report-export.mjs (only Dave edits it)
  for (let i = 1; i <= 6; i++) {
    await writeRel(
      dir,
      "src/legacy/report-export.mjs",
      `export function exportCsv(rows) {\n  if (!rows || rows.length === 0) return "";\n  let out = "v${i}\\n";\n  for (const r of rows) {\n    if (r.active && (r.score > 10 || r.force)) {\n      out += r.id + "," + r.score + "\\n";\n    }\n  }\n  return out;\n}\n`
    );
    commitAs(dir, {
      name: "Dave Silo",
      email: "dave@example.com",
      isoDate: `2026-11-1${i}T09:00:00Z`,
      message: `feat(legacy): csv export tweak ${i}`,
    });
  }

  // 5. Healthy shared module: src/utils/format.mjs edited by Carol & Bob
  for (let i = 1; i <= 4; i++) {
    const author = i % 2 === 0
      ? { name: "Carol Ops", email: "carol@example.com" }
      : { name: "Bob Eng", email: "bob@example.com" };
    await writeRel(dir, "src/utils/format.mjs", `export const fmt = (n) => Number(n).toFixed(${i % 3});\n`);
    commitAs(dir, {
      ...author,
      isoDate: `2026-12-0${i}T11:00:00Z`,
      message: `chore(utils): format helper ${i}`,
    });
  }

  // 6. Giant bulk formatting commit touching 35 files (should be ignored by coupling engine!)
  for (let k = 1; k <= 35; k++) {
    await writeRel(dir, `bulk/file-${k}.mjs`, `export const id = ${k}; // formatted\n`);
  }
  commitAs(dir, {
    name: "Carol Ops",
    email: "carol@example.com",
    isoDate: "2026-12-10T16:00:00Z",
    message: "style: bulk format 35 generated files",
  });

  return dir;
}

console.log("Running git-archaeologist test suite...\n");

// --- Unit Tests ---

await test("parseNumstatPath handles braced, arrow, and plain paths", () => {
  assert.deepEqual(parseNumstatPath("src/{old => new}/app.mjs"), {
    oldPath: "src/old/app.mjs",
    newPath: "src/new/app.mjs",
    renamed: true,
  });
  assert.deepEqual(parseNumstatPath("src/{ => nested}/mod.mjs"), {
    oldPath: "src/mod.mjs",
    newPath: "src/nested/mod.mjs",
    renamed: true,
  });
  assert.deepEqual(parseNumstatPath("a.js => b.js"), {
    oldPath: "a.js",
    newPath: "b.js",
    renamed: true,
  });
  assert.deepEqual(parseNumstatPath("plain/file.ts"), {
    oldPath: null,
    newPath: "plain/file.ts",
    renamed: false,
  });
});

await test("globToRegExp & parseSinceOption work as expected", () => {
  assert.equal(globToRegExp("dist/**").test("dist/a/b.js"), true);
  assert.equal(globToRegExp("*.lock").test("yarn.lock"), true);
  assert.equal(globToRegExp("src/*.mjs").test("src/nested/a.mjs"), false);
  const sinceIso = parseSinceOption("90d", Date.UTC(2026, 11, 25));
  assert.ok(sinceIso.startsWith("2026-09-26"));
});

await test("analyzeSourceComplexity scores nested branching code higher than trivial code", () => {
  const simple = analyzeSourceComplexity("export const x = 1;\nexport const y = 2;\n", ".mjs");
  const complex = analyzeSourceComplexity(complexPricingCode(1), ".mjs");
  assert.ok(complex.cyclomaticProxy > simple.cyclomaticProxy + 10);
  assert.ok(complex.maxIndentDepth >= 4);
  assert.ok(complex.compositeComplexity > simple.compositeComplexity * 3);
  // Comments/strings with 'if' should not inflate complexity
  const noisy = analyzeSourceComplexity("// if while for && ||\nconst s = 'if (a && b) while (c)';\n", ".mjs");
  assert.equal(noisy.cyclomaticProxy, 1);
});

await test("decayWeight decays exponentially with half-life", () => {
  const ref = 1_798_000_000;
  const half = decayWeight(ref - 180 * 86400, ref, 180);
  const quarter = decayWeight(ref - 360 * 86400, ref, 180);
  assert.ok(Math.abs(half - 0.5) < 1e-6);
  assert.ok(Math.abs(quarter - 0.25) < 1e-6);
});

await test("computeBusFactorFromWeights computes minimum authors >50%", () => {
  const bf1 = computeBusFactorFromWeights(new Map([["a", 70], ["b", 30]]));
  assert.equal(bf1.busFactor, 1);
  const bf2 = computeBusFactorFromWeights(new Map([["a", 35], ["b", 30], ["c", 35]]));
  assert.equal(bf2.busFactor, 2);
  const bf3 = computeBusFactorFromWeights(new Map([["a", 25], ["b", 25], ["c", 25], ["d", 25]]));
  assert.equal(bf3.busFactor, 3);
});

await test("classifyCommit detects conventional fixes, hotfixes, and reverts", () => {
  assert.equal(classifyCommit("fix(auth): token expiry").isBugFix, true);
  assert.equal(classifyCommit("Revert \"feat: bad deploy\"").isRevert, true);
  assert.equal(classifyCommit("feat(ui): add dark mode").isBugFix, false);
});

// --- Integration Tests against Real Git Repo ---

const fixtureDir = await buildFixtureRepo();
let report;

try {
  await test("analyzeRepo streams git log, tracks renames, and ignores lockfiles/binaries", async () => {
    report = await analyzeRepo(fixtureDir, {
      minCouplingCommits: 3,
      minCouplingRatio: 0.5,
      maxCommitFiles: 30,
      halfLifeDays: 180,
    });

    assert.equal(report.repo.branch, "main");
    assert.ok(report.repo.analyzedCommits >= 25);
    assert.ok(report.repo.logStats.binarySkipped >= 1, "binary file should be skipped");
    assert.ok(report.repo.logStats.ignoredSkipped >= 1, "lockfile should be ignored");
    assert.ok(report.repo.logStats.renamesTracked >= 1, "rename should be tracked");

    // Rename tracking: src/core/router.mjs should inherit all 8 historical commits from old-router.mjs + rename commit = 9
    const router = report.hotspots.files.find((f) => f.path === "src/core/router.mjs");
    assert.ok(router, "renamed file src/core/router.mjs must exist in hotspots");
    assert.equal(router.commits, 9, `expected 9 merged commits on router.mjs, got ${router.commits}`);

    // Lockfile and binary must not appear
    assert.equal(report.hotspots.files.some((f) => f.path.includes("package-lock.json")), false);
    assert.equal(report.hotspots.files.some((f) => f.path.includes("logo.png")), false);
  });

  await test("hotspots ranks high-churn complex pricing-engine.mjs as #1 hotspot", () => {
    assert.ok(report.hotspots.files.length >= 5);
    const top = report.hotspots.files[0];
    assert.equal(top.path, "src/billing/pricing-engine.mjs");
    assert.ok(top.hotspotScore >= 90, `expected top hotspot score >= 90, got ${top.hotspotScore}`);
    assert.equal(top.riskTier, "critical");
    assert.equal(top.commits, 10);
  });

  await test("coupling detects cross-directory pricing <-> entitlements pair and skips 35-file bulk commit", () => {
    assert.equal(report.coupling.summary.skippedBulkCommits, 1);
    const pair = report.coupling.pairs.find(
      (p) =>
        (p.fileA === "src/auth/entitlements.mjs" && p.fileB === "src/billing/pricing-engine.mjs") ||
        (p.fileB === "src/auth/entitlements.mjs" && p.fileA === "src/billing/pricing-engine.mjs")
    );
    assert.ok(pair, "expected cross-directory coupled pair between auth and billing");
    assert.equal(pair.sharedCommits, 6);
    assert.equal(pair.couplingRatio, 1);
    assert.equal(pair.crossDirectory, true);
    assert.equal(pair.crossTopModule, true);
    // Bulk files should NOT appear in coupled pairs
    assert.equal(report.coupling.pairs.some((p) => p.fileA.startsWith("bulk/")), false);
  });

  await test("ownership detects time-decayed bus factor, knowledge silos, and bug-fix trends", () => {
    // Legacy author Eve (2024) should have tiny weighted share compared to 2026 authors
    const eve = report.ownership.repoBusFactor.distribution.find((d) => d.email === "eve@example.com");
    assert.ok(eve, "Eve should be in distribution");
    assert.ok(eve.share < 0.05, `Eve's 2.5-year-old commits should decay below 5%, got ${eve.share}`);

    // src/legacy should be flagged as a Knowledge Silo owned 100% by Dave
    const legacyDir = report.ownership.directories.find((d) => d.directory === "src/legacy");
    assert.ok(legacyDir, "src/legacy directory should exist");
    assert.equal(legacyDir.busFactor, 1);
    assert.equal(legacyDir.isSilo, true);
    assert.equal(legacyDir.topAuthorEmail, "dave@example.com");
    assert.equal(legacyDir.topAuthorPercent, 100);

    // Single-owner critical/high hotspot should flag src/legacy/report-export.mjs
    const siloHs = report.ownership.singleOwnerHotspots.find((s) => s.path === "src/legacy/report-export.mjs");
    assert.ok(siloHs, "expected src/legacy/report-export.mjs in singleOwnerHotspots");

    // Bug-fix stats & weekly trends
    assert.ok(report.ownership.bugFixStats.totalBugFixes >= 6);
    assert.ok(report.ownership.weeklyTrends.length >= 4);
  });

  await test("generateHtmlReport builds self-contained HTML with valid SVG & syntax-verified inline JS", () => {
    const html = generateHtmlReport(report);
    assert.ok(html.startsWith("<!DOCTYPE html>"));
    assert.equal(html.includes("https://cdn"), false, "must not load external CDNs");
    assert.ok(html.includes('aria-label="Architecture Health Score"'));
    assert.ok(html.includes('aria-label="Hotspot Bubble Chart"'));
    assert.ok(html.includes('aria-label="Weekly Commit and Bug-Fix Trend"'));
    assert.ok(html.includes("matrix-table"));

    // Extract all inline non-JSON <script> blocks and verify syntax with new Function
    const scriptRe = /<script(?:\s+([^>]*))?>([\s\S]*?)<\/script>/gi;
    let match;
    let jsBlocksChecked = 0;
    while ((match = scriptRe.exec(html)) !== null) {
      const attrs = match[1] || "";
      const code = match[2] || "";
      if (attrs.includes("application/json")) {
        // Verify embedded JSON parses cleanly
        JSON.parse(code);
        continue;
      }
      // Syntax check via Function constructor (does not execute)
      new Function(code);
      jsBlocksChecked += 1;
    }
    assert.ok(jsBlocksChecked >= 1, "expected at least one inline JS block to verify");
  });

  await test("CLI commands: analyze --json --html, hotspots, coupling, bus-factor", async () => {
    const htmlOut = path.join(fixtureDir, "dashboard.html");

    const resAnalyze = spawnSync(process.execPath, [CLI_PATH, "analyze", fixtureDir, "--json", "--html", htmlOut], {
      encoding: "utf8",
    });
    assert.equal(resAnalyze.status, 0, resAnalyze.stderr);
    const parsed = JSON.parse(resAnalyze.stdout);
    assert.equal(parsed.hotspots.files[0].path, "src/billing/pricing-engine.mjs");
    const stat = await fs.stat(htmlOut);
    assert.ok(stat.size > 4000);

    const resHotspots = spawnSync(process.execPath, [CLI_PATH, "hotspots", fixtureDir, "--top", "5"], { encoding: "utf8" });
    assert.equal(resHotspots.status, 0, resHotspots.stderr);
    assert.ok(resHotspots.stdout.includes("pricing-engine.mjs"));

    const resCoupling = spawnSync(process.execPath, [CLI_PATH, "coupling", fixtureDir, "--cross-dir-only"], { encoding: "utf8" });
    assert.equal(resCoupling.status, 0, resCoupling.stderr);
    assert.ok(resCoupling.stdout.includes("CROSS-DIR"));

    const resBf = spawnSync(process.execPath, [CLI_PATH, "bus-factor", fixtureDir], { encoding: "utf8" });
    assert.equal(resBf.status, 0, resBf.stderr);
    assert.ok(resBf.stdout.includes("SILO"));
  });

  await test("CLI ci-gate enforces thresholds with exit code 0 (pass) and 1 (fail)", () => {
    const passRun = spawnSync(
      process.execPath,
      [CLI_PATH, "ci-gate", fixtureDir, "--max-hotspot", "100", "--min-bus-factor", "1"],
      { encoding: "utf8" }
    );
    assert.equal(passRun.status, 0, passRun.stderr);
    assert.ok(passRun.stdout.includes("PASS"));

    const failRun = spawnSync(
      process.execPath,
      [CLI_PATH, "ci-gate", fixtureDir, "--max-hotspot", "50", "--min-bus-factor", "5", "--json"],
      { encoding: "utf8" }
    );
    assert.equal(failRun.status, 1, "expected exit code 1 when thresholds breached");
    const payload = JSON.parse(failRun.stdout);
    assert.equal(payload.passed, false);
    assert.ok(payload.violations.length >= 2);
  });
} finally {
  await fs.rm(fixtureDir, { recursive: true, force: true });
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
