import path from "node:path";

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

function directoryDistance(a, b) {
  const da = dirOf(a);
  const db = dirOf(b);
  if (da === db) return 0;
  const pa = da === "(root)" ? [] : da.split("/");
  const pb = db === "(root)" ? [] : db.split("/");
  let common = 0;
  while (common < pa.length && common < pb.length && pa[common] === pb[common]) {
    common += 1;
  }
  return (pa.length - common) + (pb.length - common);
}

/**
 * Temporal Coupling Engine.
 * Finds pairs of files (A, B) that co-change across commits while ignoring
 * giant bulk/format commits (> maxCommitFiles files).
 *
 * Coupling ratio = sharedCommits / min(commitsA, commitsB)
 * Highlights cross-directory hidden architectural coupling.
 */
export function computeTemporalCoupling(commits, options = {}) {
  const {
    minCommits = 3,
    minRatio = 0.5,
    maxCommitFiles = 30,
    existingFiles = null,
    limit = 100,
  } = options;

  const existingSet = existingFiles ? new Set(existingFiles) : null;
  const fileCommitCounts = new Map();
  const pairCounts = new Map();

  let analyzedCommits = 0;
  let skippedBulkCommits = 0;

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    const uniqueFiles = [];
    const seen = new Set();

    for (let j = 0; j < c.files.length; j++) {
      const p = c.files[j].path;
      if (existingSet && !existingSet.has(p)) continue;
      if (!seen.has(p)) {
        seen.add(p);
        uniqueFiles.push(p);
      }
    }

    if (uniqueFiles.length === 0) continue;

    if (uniqueFiles.length > maxCommitFiles) {
      skippedBulkCommits += 1;
      continue;
    }

    analyzedCommits += 1;

    for (let a = 0; a < uniqueFiles.length; a++) {
      const fa = uniqueFiles[a];
      fileCommitCounts.set(fa, (fileCommitCounts.get(fa) || 0) + 1);
    }

    if (uniqueFiles.length < 2) continue;
    uniqueFiles.sort();

    for (let a = 0; a < uniqueFiles.length; a++) {
      for (let b = a + 1; b < uniqueFiles.length; b++) {
        const key = `${uniqueFiles[a]}\0${uniqueFiles[b]}`;
        pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
      }
    }
  }

  const pairs = [];
  for (const [key, sharedCommits] of pairCounts.entries()) {
    if (sharedCommits < minCommits) continue;

    const sep = key.indexOf("\0");
    const fileA = key.slice(0, sep);
    const fileB = key.slice(sep + 1);
    const commitsA = fileCommitCounts.get(fileA) || sharedCommits;
    const commitsB = fileCommitCounts.get(fileB) || sharedCommits;

    const minC = Math.min(commitsA, commitsB);
    const couplingRatio = minC > 0 ? sharedCommits / minC : 0;
    if (couplingRatio < minRatio) continue;

    const jaccard = sharedCommits / (commitsA + commitsB - sharedCommits);
    const crossDirectory = dirOf(fileA) !== dirOf(fileB);
    const crossTopModule = topModuleOf(fileA) !== topModuleOf(fileB);

    pairs.push({
      fileA,
      fileB,
      dirA: dirOf(fileA),
      dirB: dirOf(fileB),
      commitsA,
      commitsB,
      sharedCommits,
      couplingRatio: Number(couplingRatio.toFixed(3)),
      couplingPercent: Math.round(couplingRatio * 100),
      jaccard: Number(jaccard.toFixed(3)),
      crossDirectory,
      crossTopModule,
      directoryDistance: directoryDistance(fileA, fileB),
    });
  }

  pairs.sort(
    (a, b) =>
      Number(b.crossDirectory) - Number(a.crossDirectory) ||
      b.couplingRatio - a.couplingRatio ||
      b.sharedCommits - a.sharedCommits
  );

  const limitedPairs = limit > 0 ? pairs.slice(0, limit) : pairs;

  // Build compact matrix for top coupled files (max 10 files) for dashboard visualization
  const fileCouplingScore = new Map();
  for (const p of limitedPairs) {
    fileCouplingScore.set(p.fileA, (fileCouplingScore.get(p.fileA) || 0) + p.sharedCommits * p.couplingRatio);
    fileCouplingScore.set(p.fileB, (fileCouplingScore.get(p.fileB) || 0) + p.sharedCommits * p.couplingRatio);
  }
  const matrixFiles = [...fileCouplingScore.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([f]) => f);

  const pairLookup = new Map();
  for (const p of pairs) {
    pairLookup.set(`${p.fileA}\0${p.fileB}`, p);
    pairLookup.set(`${p.fileB}\0${p.fileA}`, p);
  }

  const matrix = matrixFiles.map((rowFile) =>
    matrixFiles.map((colFile) => {
      if (rowFile === colFile) return 100;
      const p = pairLookup.get(`${rowFile}\0${colFile}`);
      return p ? p.couplingPercent : 0;
    })
  );

  const crossDirPairs = pairs.filter((p) => p.crossDirectory);

  return {
    pairs: limitedPairs,
    matrix: { files: matrixFiles, values: matrix },
    summary: {
      analyzedCommits,
      skippedBulkCommits,
      totalCoupledPairs: pairs.length,
      crossDirectoryPairs: crossDirPairs.length,
      crossTopModulePairs: pairs.filter((p) => p.crossTopModule).length,
      maxCommitFiles,
      minCommits,
      minRatio,
    },
  };
}
