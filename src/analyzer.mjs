import { getRepoInfo, listTrackedFiles, streamGitLog } from "./git-log.mjs";
import { computeHotspots } from "./hotspots.mjs";
import { computeTemporalCoupling } from "./coupling.mjs";
import { computeOwnership } from "./ownership.mjs";

function gradeFor(score) {
  if (score >= 88) return "A";
  if (score >= 75) return "B";
  if (score >= 60) return "C";
  if (score >= 45) return "D";
  return "F";
}

/**
 * Compute overall Repository Architecture Health Score (0-100) with transparent penalties.
 */
function computeHealthScore(hotspots, coupling, ownership) {
  // 1. Hotspot penalty (up to 30 pts)
  const critCount = hotspots.summary.critical || 0;
  const highCount = hotspots.summary.high || 0;
  const hotspotPenalty = Math.min(30, critCount * 7 + highCount * 2.5);

  // 2. Cross-directory temporal coupling penalty (up to 25 pts)
  const crossDir = coupling.summary.crossDirectoryPairs || 0;
  const crossTop = coupling.summary.crossTopModulePairs || 0;
  const couplingPenalty = Math.min(25, crossTop * 5 + Math.max(0, crossDir - crossTop) * 2.5);

  // 3. Bus-factor & knowledge silo penalty (up to 30 pts)
  const bf = ownership.repoBusFactor.busFactor;
  let busFactorPenalty = 0;
  if (bf <= 1 && ownership.authors.length > 0) busFactorPenalty += 14;
  else if (bf === 2) busFactorPenalty += 4;
  busFactorPenalty += Math.min(10, ownership.singleOwnerHotspots.length * 3);
  busFactorPenalty += Math.min(6, ownership.siloDirectories.length * 2);
  busFactorPenalty = Math.min(30, busFactorPenalty);

  // 4. Bug-fix ratio penalty (up to 15 pts)
  const bugRatio = ownership.bugFixStats.bugFixRatio || 0;
  // Ratios above 25% begin penalizing health
  const bugFixPenalty = bugRatio > 0.25 ? Math.min(15, Math.round((bugRatio - 0.25) * 40)) : 0;

  const rawScore = Math.max(0, Math.min(100, Math.round(100 - hotspotPenalty - couplingPenalty - busFactorPenalty - bugFixPenalty)));

  const recommendations = [];
  if (hotspots.files[0] && hotspots.files[0].hotspotScore >= 65) {
    const top = hotspots.files[0];
    recommendations.push(
      `Refactor top hotspot ${top.path} (score ${top.hotspotScore}, ${top.commits} commits, cyclomatic ${top.cyclomaticProxy}).`
    );
  }
  const topCross = coupling.pairs.find((p) => p.crossDirectory);
  if (topCross) {
    recommendations.push(
      `Decouple cross-directory pair ${topCross.fileA} <-> ${topCross.fileB} (${topCross.couplingPercent}% co-change across ${topCross.sharedCommits} commits).`
    );
  }
  if (ownership.singleOwnerHotspots.length > 0) {
    const s = ownership.singleOwnerHotspots[0];
    recommendations.push(
      `Pair-review / cross-train on ${s.path} (${s.primaryOwner} holds ${s.primaryOwnerPercent}% weighted ownership on a ${s.riskTier} hotspot).`
    );
  }
  if (ownership.repoBusFactor.busFactor === 1 && ownership.authors.length >= 1) {
    recommendations.push(
      `Repository Bus Factor is 1 (${ownership.repoBusFactor.topAuthor} owns ${Math.round(ownership.repoBusFactor.topAuthorShare * 100)}% of recent weighted changes).`
    );
  }
  if (bugRatio >= 0.35) {
    recommendations.push(
      `Bug-fix commit ratio is ${Math.round(bugRatio * 100)}% — add regression tests around top hotspots before adding features.`
    );
  }
  if (recommendations.length === 0) {
    recommendations.push("Architecture health looks solid. Keep monitoring hotspots and cross-module coupling in CI.");
  }

  return {
    score: rawScore,
    grade: gradeFor(rawScore),
    penalties: {
      hotspots: Number(hotspotPenalty.toFixed(1)),
      coupling: Number(couplingPenalty.toFixed(1)),
      busFactor: Number(busFactorPenalty.toFixed(1)),
      bugFixes: Number(bugFixPenalty.toFixed(1)),
    },
    recommendations,
  };
}

/**
 * Run full Git Repository Forensics analysis.
 */
export async function analyzeRepo(repoPath = ".", options = {}) {
  const {
    since = null,
    until = null,
    maxCount = null,
    ignore = [],
    useDefaultIgnores = true,
    minCouplingCommits = 3,
    minCouplingRatio = 0.5,
    maxCommitFiles = 30,
    halfLifeDays = 180,
    siloOwnershipThreshold = 0.85,
    referenceTimestamp = null,
  } = options;

  const repo = await getRepoInfo(repoPath);
  const [trackedFiles, logResult] = await Promise.all([
    listTrackedFiles(repo.root, { ignore, useDefaultIgnores }),
    streamGitLog(repo.root, { since, until, maxCount, ignore, useDefaultIgnores }),
  ]);

  const { commits, stats: logStats } = logResult;

  const hotspots = await computeHotspots(repo.root, commits, {
    existingFiles: trackedFiles,
  });

  const coupling = computeTemporalCoupling(commits, {
    minCommits: minCouplingCommits,
    minRatio: minCouplingRatio,
    maxCommitFiles,
    existingFiles: trackedFiles,
  });

  const ownership = computeOwnership(commits, hotspots.files, {
    halfLifeDays,
    siloOwnershipThreshold,
    referenceTimestamp,
    existingFiles: trackedFiles,
  });

  // Annotate hotspot files with their bus-factor ownership metadata for easy consumption & charts
  for (const f of hotspots.files) {
    const own = ownership.fileOwnership[f.path];
    if (own) {
      f.busFactor = own.busFactor;
      f.primaryOwner = own.primaryOwner;
      f.primaryOwnerShare = own.primaryOwnerShare;
      f.primaryOwnerPercent = own.primaryOwnerPercent;
    } else {
      f.busFactor = 0;
      f.primaryOwner = null;
      f.primaryOwnerShare = 0;
      f.primaryOwnerPercent = 0;
    }
  }

  const health = computeHealthScore(hotspots, coupling, ownership);

  const timestamps = commits.map((c) => c.timestamp).filter((t) => t > 0);
  const oldestCommit = timestamps.length ? Math.min(...timestamps) : null;
  const newestCommit = timestamps.length ? Math.max(...timestamps) : null;

  return {
    meta: {
      tool: "git-archaeologist",
      version: "1.1.0",
      generatedAt: new Date().toISOString(),
      options: {
        since,
        until,
        ignore,
        minCouplingCommits,
        minCouplingRatio,
        maxCommitFiles,
        halfLifeDays,
      },
    },
    repo: {
      ...repo,
      trackedFiles: trackedFiles.length,
      analyzedCommits: commits.length,
      oldestCommit,
      newestCommit,
      logStats,
    },
    health,
    hotspots,
    coupling,
    ownership,
  };
}
