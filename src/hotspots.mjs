import path from "node:path";
import { estimateComplexity } from "./complexity.mjs";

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

function riskTier(score) {
  if (score >= 75) return "critical";
  if (score >= 55) return "high";
  if (score >= 35) return "medium";
  return "low";
}

/**
 * Compute Churn x Complexity Hotspot Scores (0-100) for all files and directories.
 */
export async function computeHotspots(repoRoot, commits, options = {}) {
  const { existingFiles = null } = options;
  const existingSet = existingFiles ? new Set(existingFiles) : null;

  // Aggregate per-file churn from commit history
  const fileMap = new Map();
  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    for (let j = 0; j < c.files.length; j++) {
      const f = c.files[j];
      if (existingSet && !existingSet.has(f.path)) continue;

      let entry = fileMap.get(f.path);
      if (!entry) {
        entry = {
          path: f.path,
          directory: dirOf(f.path),
          module: topModuleOf(f.path),
          commits: 0,
          bugFixCommits: 0,
          linesAdded: 0,
          linesDeleted: 0,
          churnLines: 0,
          lastModified: 0,
          authors: new Set(),
        };
        fileMap.set(f.path, entry);
      }

      entry.commits += 1;
      if (c.isBugFix) entry.bugFixCommits += 1;
      entry.linesAdded += f.added;
      entry.linesDeleted += f.deleted;
      entry.churnLines += f.added + f.deleted;
      if (c.timestamp > entry.lastModified) entry.lastModified = c.timestamp;
      entry.authors.add(c.authorEmail);
    }
  }

  // Estimate current structural complexity on disk in bounded parallel batches
  const entries = [...fileMap.values()];
  const measured = [];
  const BATCH = 16;

  for (let i = 0; i < entries.length; i += BATCH) {
    const slice = entries.slice(i, i + BATCH);
    const results = await Promise.all(
      slice.map(async (entry) => {
        const abs = path.join(repoRoot, entry.path);
        const comp = await estimateComplexity(abs);
        if (!comp) return null; // deleted or binary on disk
        return {
          ...entry,
          authorCount: entry.authors.size,
          authors: undefined,
          complexity: comp,
        };
      })
    );
    for (const r of results) {
      if (r) measured.push(r);
    }
  }

  if (measured.length === 0) {
    return { files: [], directories: [], summary: { totalMeasured: 0, critical: 0, high: 0, medium: 0, low: 0 } };
  }

  // Normalize Churn and Complexity to 0-100 using log1p scaling against repo max
  // Churn blends commit frequency (primary) and lines churned (secondary)
  const rawChurns = measured.map((m) => m.commits * (1 + Math.log1p(m.churnLines) * 0.15));
  const rawComps = measured.map((m) => m.complexity.compositeComplexity);

  const maxChurn = Math.max(...rawChurns, 1);
  const maxComp = Math.max(...rawComps, 1);

  const files = measured.map((m, idx) => {
    const churnScore = Number(
      Math.min(100, (Math.log1p(rawChurns[idx]) / Math.log1p(maxChurn)) * 100).toFixed(1)
    );
    const complexityScore = Number(
      Math.min(100, (Math.log1p(rawComps[idx]) / Math.log1p(maxComp)) * 100).toFixed(1)
    );
    // Geometric mean ensures BOTH high churn and high complexity are required for top hotspot scores
    const hotspotScore = Number(Math.sqrt(churnScore * complexityScore).toFixed(1));
    const bugFixRatio = m.commits > 0 ? Number((m.bugFixCommits / m.commits).toFixed(3)) : 0;

    return {
      path: m.path,
      directory: m.directory,
      module: m.module,
      commits: m.commits,
      bugFixCommits: m.bugFixCommits,
      bugFixRatio,
      linesAdded: m.linesAdded,
      linesDeleted: m.linesDeleted,
      churnLines: m.churnLines,
      authorCount: m.authorCount,
      lastModified: m.lastModified,
      codeLines: m.complexity.codeLines,
      cyclomaticProxy: m.complexity.cyclomaticProxy,
      maxIndentDepth: m.complexity.maxIndentDepth,
      compositeComplexity: m.complexity.compositeComplexity,
      churnScore,
      complexityScore,
      hotspotScore,
      riskTier: riskTier(hotspotScore),
    };
  });

  files.sort((a, b) => b.hotspotScore - a.hotspotScore || b.commits - a.commits);

  // Directory-level aggregation
  const dirMap = new Map();
  for (const f of files) {
    let d = dirMap.get(f.directory);
    if (!d) {
      d = {
        directory: f.directory,
        fileCount: 0,
        totalCommits: 0,
        totalChurnLines: 0,
        totalCodeLines: 0,
        sumHotspot: 0,
        maxHotspot: 0,
        criticalCount: 0,
        highCount: 0,
      };
      dirMap.set(f.directory, d);
    }
    d.fileCount += 1;
    d.totalCommits += f.commits;
    d.totalChurnLines += f.churnLines;
    d.totalCodeLines += f.codeLines;
    d.sumHotspot += f.hotspotScore;
    if (f.hotspotScore > d.maxHotspot) d.maxHotspot = f.hotspotScore;
    if (f.riskTier === "critical") d.criticalCount += 1;
    if (f.riskTier === "high") d.highCount += 1;
  }

  const directories = [...dirMap.values()]
    .map((d) => ({
      directory: d.directory,
      fileCount: d.fileCount,
      totalCommits: d.totalCommits,
      totalChurnLines: d.totalChurnLines,
      totalCodeLines: d.totalCodeLines,
      avgHotspot: Number((d.sumHotspot / d.fileCount).toFixed(1)),
      maxHotspot: d.maxHotspot,
      criticalCount: d.criticalCount,
      highCount: d.highCount,
    }))
    .sort((a, b) => b.maxHotspot - a.maxHotspot || b.avgHotspot - a.avgHotspot);

  const summary = {
    totalMeasured: files.length,
    critical: files.filter((f) => f.riskTier === "critical").length,
    high: files.filter((f) => f.riskTier === "high").length,
    medium: files.filter((f) => f.riskTier === "medium").length,
    low: files.filter((f) => f.riskTier === "low").length,
    maxHotspotScore: files[0]?.hotspotScore ?? 0,
  };

  return { files, directories, summary };
}
