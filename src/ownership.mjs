import path from "node:path";

const SECONDS_PER_DAY = 86400;

function dirOf(filePath) {
  const d = path.posix.dirname(filePath);
  return d === "." ? "(root)" : d;
}

function topModuleOf(filePath) {
  const parts = filePath.split("/");
  if (parts.length <= 1) return "(root)";
  if (parts[0] === "src" && parts.length > 2) return `${parts[0]}/${parts[1]}`;
  return parts[0];
}

/**
 * Exponential time-decay weight: 2^(-ageDays / halfLifeDays).
 * Ensures stale commits from years ago do not mask current Bus-Factor risk.
 */
export function decayWeight(commitTimestamp, referenceTimestamp, halfLifeDays = 180) {
  const ageDays = Math.max(0, (referenceTimestamp - commitTimestamp) / SECONDS_PER_DAY);
  if (halfLifeDays <= 0) return 1;
  return Math.exp((-Math.LN2 * ageDays) / halfLifeDays);
}

/**
 * Compute Bus Factor: minimum number of authors accounting for strictly > threshold (50%)
 * of total weighted contributions.
 */
export function computeBusFactorFromWeights(authorWeightsMap, threshold = 0.5) {
  const entries = [...authorWeightsMap.entries()]
    .filter(([, w]) => w > 0)
    .sort((a, b) => b[1] - a[1]);

  if (entries.length === 0) {
    return { busFactor: 0, totalWeight: 0, topAuthor: null, topAuthorShare: 0, distribution: [] };
  }

  const totalWeight = entries.reduce((acc, [, w]) => acc + w, 0);
  let cumulative = 0;
  let busFactor = 0;

  const distribution = entries.map(([email, weight]) => {
    const share = weight / totalWeight;
    return { email, weight: Number(weight.toFixed(4)), share: Number(share.toFixed(4)) };
  });

  for (let i = 0; i < distribution.length; i++) {
    cumulative += distribution[i].share;
    busFactor += 1;
    if (cumulative > threshold) break;
  }

  return {
    busFactor,
    totalWeight: Number(totalWeight.toFixed(4)),
    topAuthor: distribution[0].email,
    topAuthorShare: distribution[0].share,
    distribution,
  };
}

/**
 * Format Unix timestamp into Monday-aligned ISO week start date (YYYY-MM-DD).
 */
function isoWeekStart(tsSec) {
  const d = new Date(tsSec * 1000);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

/**
 * Bus Factor, Knowledge Silos, Author Activity, and Weekly Commit/Bug-Fix Trends.
 */
export function computeOwnership(commits, hotspotsFiles = [], options = {}) {
  const {
    halfLifeDays = 180,
    busFactorThreshold = 0.5,
    siloOwnershipThreshold = 0.85,
    referenceTimestamp = null,
    existingFiles = null,
  } = options;

  const existingSet = existingFiles ? new Set(existingFiles) : null;
  const hotspotByPath = new Map(hotspotsFiles.map((f) => [f.path, f]));

  const latestTs = referenceTimestamp
    ?? (commits.length > 0 ? Math.max(...commits.map((c) => c.timestamp)) : Math.floor(Date.now() / 1000));

  const authorNames = new Map();
  const repoWeights = new Map();
  const dirWeights = new Map();
  const dirCommitCounts = new Map();
  const fileWeights = new Map();
  const authorStatsMap = new Map();
  const weeklyMap = new Map();

  let totalBugFixes = 0;
  let totalReverts = 0;

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    const email = c.authorEmail;
    if (!authorNames.has(email)) authorNames.set(email, c.authorName);

    const decay = decayWeight(c.timestamp, latestTs, halfLifeDays);

    if (c.isBugFix) totalBugFixes += 1;
    if (c.isRevert) totalReverts += 1;

    // Author stats
    let aStat = authorStatsMap.get(email);
    if (!aStat) {
      aStat = {
        email,
        name: c.authorName,
        commits: 0,
        bugFixCommits: 0,
        reverts: 0,
        linesAdded: 0,
        linesDeleted: 0,
        weightedScore: 0,
        firstCommit: c.timestamp,
        lastCommit: c.timestamp,
        activeDays: new Set(),
        directories: new Map(),
      };
      authorStatsMap.set(email, aStat);
    }
    aStat.commits += 1;
    if (c.isBugFix) aStat.bugFixCommits += 1;
    if (c.isRevert) aStat.reverts += 1;
    if (c.timestamp < aStat.firstCommit) aStat.firstCommit = c.timestamp;
    if (c.timestamp > aStat.lastCommit) aStat.lastCommit = c.timestamp;
    aStat.activeDays.add(new Date(c.timestamp * 1000).toISOString().slice(0, 10));

    // Weekly trend bucket
    const week = isoWeekStart(c.timestamp);
    let wk = weeklyMap.get(week);
    if (!wk) {
      wk = {
        week,
        commits: 0,
        bugFixes: 0,
        linesAdded: 0,
        linesDeleted: 0,
        authors: new Set(),
      };
      weeklyMap.set(week, wk);
    }
    wk.commits += 1;
    if (c.isBugFix) wk.bugFixes += 1;
    wk.authors.add(email);

    // File & directory weighted ownership
    const touchedDirs = new Set();
    let commitWeight = 0;

    for (let j = 0; j < c.files.length; j++) {
      const f = c.files[j];
      const delta = f.added + f.deleted;
      aStat.linesAdded += f.added;
      aStat.linesDeleted += f.deleted;
      wk.linesAdded += f.added;
      wk.linesDeleted += f.deleted;

      if (existingSet && !existingSet.has(f.path)) continue;

      const fileWeight = decay * (1 + Math.log1p(delta) * 0.25);
      commitWeight += fileWeight;

      let fw = fileWeights.get(f.path);
      if (!fw) {
        fw = new Map();
        fileWeights.set(f.path, fw);
      }
      fw.set(email, (fw.get(email) || 0) + fileWeight);

      const dir = dirOf(f.path);
      let dw = dirWeights.get(dir);
      if (!dw) {
        dw = new Map();
        dirWeights.set(dir, dw);
      }
      dw.set(email, (dw.get(email) || 0) + fileWeight);
      touchedDirs.add(dir);

      const mod = topModuleOf(f.path);
      aStat.directories.set(mod, (aStat.directories.get(mod) || 0) + fileWeight);
    }

    for (const d of touchedDirs) {
      dirCommitCounts.set(d, (dirCommitCounts.get(d) || 0) + 1);
    }

    // Even commits with 0 remaining tracked files contribute base decay to author/repo
    const effectiveWeight = commitWeight > 0 ? commitWeight : decay;
    repoWeights.set(email, (repoWeights.get(email) || 0) + effectiveWeight);
    aStat.weightedScore += effectiveWeight;
  }

  // Repo-wide Bus Factor
  const repoBfRaw = computeBusFactorFromWeights(repoWeights, busFactorThreshold);
  const repoBusFactor = {
    busFactor: repoBfRaw.busFactor,
    topAuthor: repoBfRaw.topAuthor ? authorNames.get(repoBfRaw.topAuthor) || repoBfRaw.topAuthor : null,
    topAuthorEmail: repoBfRaw.topAuthor,
    topAuthorShare: repoBfRaw.topAuthorShare,
    halfLifeDays,
    distribution: repoBfRaw.distribution.map((d) => ({
      name: authorNames.get(d.email) || d.email,
      email: d.email,
      share: d.share,
      percent: Math.round(d.share * 100),
    })),
  };

  // Per-directory Bus Factor & Knowledge Silos
  const directories = [];
  for (const [dir, wMap] of dirWeights.entries()) {
    const bf = computeBusFactorFromWeights(wMap, busFactorThreshold);
    const commitsCount = dirCommitCounts.get(dir) || 0;
    const isSilo = bf.busFactor === 1 && bf.topAuthorShare >= 0.8 && commitsCount >= 3;
    directories.push({
      directory: dir,
      commits: commitsCount,
      authorCount: wMap.size,
      busFactor: bf.busFactor,
      topAuthor: bf.topAuthor ? authorNames.get(bf.topAuthor) || bf.topAuthor : null,
      topAuthorEmail: bf.topAuthor,
      topAuthorShare: bf.topAuthorShare,
      topAuthorPercent: Math.round(bf.topAuthorShare * 100),
      isSilo,
    });
  }
  directories.sort((a, b) => a.busFactor - b.busFactor || b.topAuthorShare - a.topAuthorShare || b.commits - a.commits);

  // Per-file ownership & Single-Owner Critical Hotspots
  const fileOwnership = {};
  const singleOwnerHotspots = [];

  for (const [filePath, wMap] of fileWeights.entries()) {
    const bf = computeBusFactorFromWeights(wMap, busFactorThreshold);
    const ownerName = bf.topAuthor ? authorNames.get(bf.topAuthor) || bf.topAuthor : null;
    const info = {
      busFactor: bf.busFactor,
      authorCount: wMap.size,
      primaryOwner: ownerName,
      primaryOwnerEmail: bf.topAuthor,
      primaryOwnerShare: bf.topAuthorShare,
      primaryOwnerPercent: Math.round(bf.topAuthorShare * 100),
    };
    fileOwnership[filePath] = info;

    const hs = hotspotByPath.get(filePath);
    if (
      hs &&
      bf.topAuthorShare >= siloOwnershipThreshold &&
      (hs.hotspotScore >= 50 || hs.commits >= 5)
    ) {
      singleOwnerHotspots.push({
        path: filePath,
        directory: hs.directory,
        hotspotScore: hs.hotspotScore,
        riskTier: hs.riskTier,
        commits: hs.commits,
        codeLines: hs.codeLines,
        primaryOwner: ownerName,
        primaryOwnerEmail: bf.topAuthor,
        primaryOwnerShare: bf.topAuthorShare,
        primaryOwnerPercent: Math.round(bf.topAuthorShare * 100),
      });
    }
  }
  singleOwnerHotspots.sort((a, b) => b.hotspotScore - a.hotspotScore || b.primaryOwnerShare - a.primaryOwnerShare);

  // Author activity summary
  const authors = [...authorStatsMap.values()]
    .map((a) => {
      const topDirs = [...a.directories.entries()]
        .sort((x, y) => y[1] - x[1])
        .slice(0, 3)
        .map(([d]) => d);
      return {
        name: a.name,
        email: a.email,
        commits: a.commits,
        bugFixCommits: a.bugFixCommits,
        bugFixRatio: a.commits > 0 ? Number((a.bugFixCommits / a.commits).toFixed(3)) : 0,
        reverts: a.reverts,
        linesAdded: a.linesAdded,
        linesDeleted: a.linesDeleted,
        activeDays: a.activeDays.size,
        weightedScore: Number(a.weightedScore.toFixed(2)),
        firstCommit: a.firstCommit,
        lastCommit: a.lastCommit,
        primaryModules: topDirs,
      };
    })
    .sort((a, b) => b.weightedScore - a.weightedScore || b.commits - a.commits);

  // Weekly trends sorted chronologically oldest -> newest
  const weeklyTrends = [...weeklyMap.values()]
    .sort((a, b) => a.week.localeCompare(b.week))
    .map((w) => ({
      week: w.week,
      commits: w.commits,
      bugFixes: w.bugFixes,
      bugFixRatio: w.commits > 0 ? Number((w.bugFixes / w.commits).toFixed(3)) : 0,
      bugFixPercent: w.commits > 0 ? Math.round((w.bugFixes / w.commits) * 100) : 0,
      activeAuthors: w.authors.size,
      linesAdded: w.linesAdded,
      linesDeleted: w.linesDeleted,
    }));

  const overallBugFixRatio = commits.length > 0 ? Number((totalBugFixes / commits.length).toFixed(3)) : 0;

  return {
    repoBusFactor,
    directories,
    siloDirectories: directories.filter((d) => d.isSilo),
    fileOwnership,
    singleOwnerHotspots,
    authors,
    weeklyTrends,
    bugFixStats: {
      totalCommits: commits.length,
      totalBugFixes,
      totalReverts,
      bugFixRatio: overallBugFixRatio,
      bugFixPercent: Math.round(overallBugFixRatio * 100),
    },
  };
}
