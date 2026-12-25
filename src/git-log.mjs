import { spawn } from "node:child_process";
import path from "node:path";
import { createIgnoreMatcher, parseSinceOption } from "./glob.mjs";

const RECORD_SEP = "\x1e";
const FIELD_SEP = "\x1f";

const BUG_FIX_RE = /(?:^|\b)(?:fix(?:es|ed)?|bug(?:fix)?|hotfix|revert|regression|patch|crash|broken)(?:\b|\(|:)/i;
const REVERT_RE = /^revert\b/i;

/**
 * Classify a commit subject line.
 */
export function classifyCommit(subject) {
  const s = (subject || "").trim();
  const isRevert = REVERT_RE.test(s);
  const isBugFix = isRevert || BUG_FIX_RE.test(s);
  let type = "other";
  const conv = /^([a-z]+)(?:\([^)]*\))?!?:/i.exec(s);
  if (conv) {
    type = conv[1].toLowerCase();
  } else if (isRevert) {
    type = "revert";
  } else if (isBugFix) {
    type = "fix";
  }
  return { isBugFix, isRevert, type };
}

/**
 * Parse a git --numstat file path, handling rename syntax:
 *   "src/{old => new}/file.js" -> { oldPath: "src/old/file.js", newPath: "src/new/file.js" }
 *   "{a.js => b.js}"           -> { oldPath: "a.js", newPath: "b.js" }
 *   "old.js => new.js"         -> { oldPath: "old.js", newPath: "new.js" }
 *   "plain/file.js"            -> { oldPath: null, newPath: "plain/file.js" }
 */
export function parseNumstatPath(rawPath) {
  const cleaned = rawPath.trim().replace(/^"(.*)"$/, "$1");

  const braceMatch = /^(.*)\{([^{}]*) => ([^{}]*)\}(.*)$/.exec(cleaned);
  if (braceMatch) {
    const [, prefix, oldMid, newMid, suffix] = braceMatch;
    const oldPath = normalizeGitPath(prefix + oldMid + suffix);
    const newPath = normalizeGitPath(prefix + newMid + suffix);
    return { oldPath, newPath, renamed: oldPath !== newPath };
  }

  const arrowIdx = cleaned.indexOf(" => ");
  if (arrowIdx !== -1) {
    const oldPath = normalizeGitPath(cleaned.slice(0, arrowIdx));
    const newPath = normalizeGitPath(cleaned.slice(arrowIdx + 4));
    return { oldPath, newPath, renamed: oldPath !== newPath };
  }

  return { oldPath: null, newPath: normalizeGitPath(cleaned), renamed: false };
}

function normalizeGitPath(p) {
  return p.replace(/\/+/g, "/").replace(/^\//, "").replace(/\/$/, "");
}

/**
 * Run a small git command and return stdout.
 */
function runGitSmall(repoPath, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn("git", args, {
      cwd: repoPath,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    proc.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim() || `git ${args.join(" ")} exited with code ${code}`));
    });
  });
}

/**
 * Gather basic metadata for a git repository.
 */
export async function getRepoInfo(repoPath) {
  const absPath = path.resolve(repoPath);
  const topLevel = await runGitSmall(absPath, ["rev-parse", "--show-toplevel"]);
  const [branch, head, remote] = await Promise.all([
    runGitSmall(topLevel, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "HEAD"),
    runGitSmall(topLevel, ["rev-parse", "--short", "HEAD"]).catch(() => "unknown"),
    runGitSmall(topLevel, ["config", "--get", "remote.origin.url"]).catch(() => ""),
  ]);

  return {
    root: topLevel,
    name: path.basename(topLevel),
    branch,
    head,
    remote,
  };
}

/**
 * List currently tracked files in the repository.
 */
export async function listTrackedFiles(repoPath, options = {}) {
  const { ignore = [], useDefaultIgnores = true } = options;
  const isIgnored = createIgnoreMatcher(ignore, useDefaultIgnores);
  const raw = await runGitSmall(repoPath, ["ls-files", "-z"]);
  if (!raw) return [];
  return raw
    .split("\0")
    .filter(Boolean)
    .map(normalizeGitPath)
    .filter((f) => !isIgnored(f));
}

/**
 * Stream `git log --numstat --date=unix` via child_process.spawn.
 * Handles arbitrarily large repositories without buffer overflows,
 * tracks transitive file renames back to current canonical paths,
 * skips binary files, and filters ignored globs.
 */
export async function streamGitLog(repoPath, options = {}) {
  const {
    since = null,
    until = null,
    maxCount = null,
    ignore = [],
    useDefaultIgnores = true,
    includeMerges = false,
  } = options;

  const isIgnored = createIgnoreMatcher(ignore, useDefaultIgnores);
  const sinceArg = parseSinceOption(since);

  const args = [
    "log",
    "--numstat",
    "--date=unix",
    "-M",
    `--format=%x1e%H%x1f%at%x1f%an%x1f%ae%x1f%s`,
  ];

  if (!includeMerges) args.push("--no-merges");
  if (sinceArg) args.push(`--since=${sinceArg}`);
  if (until) args.push(`--until=${until}`);
  if (maxCount && Number(maxCount) > 0) args.push(`-n${Number(maxCount)}`);

  const commits = [];
  // Because git log streams newest -> oldest, when we encounter a rename
  // oldPath -> newPath, we map oldPath to resolve(newPath).
  const renameMap = new Map();

  function resolveCanonical(filePath) {
    let cur = filePath;
    const seen = new Set();
    while (renameMap.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = renameMap.get(cur);
    }
    return cur;
  }

  let currentCommit = null;
  let binarySkipped = 0;
  let ignoredSkipped = 0;
  let renamesTracked = 0;

  function flushCommit() {
    if (currentCommit) {
      commits.push(currentCommit);
      currentCommit = null;
    }
  }

  function processLine(line) {
    if (!line) return;

    if (line.startsWith(RECORD_SEP)) {
      flushCommit();
      const parts = line.slice(1).split(FIELD_SEP);
      if (parts.length < 5) return;
      const [hash, tsStr, authorName, authorEmail, ...subjectParts] = parts;
      const subject = subjectParts.join(FIELD_SEP);
      const timestamp = Number(tsStr) || 0;
      const cls = classifyCommit(subject);
      currentCommit = {
        hash,
        timestamp,
        authorName: authorName.trim() || "Unknown",
        authorEmail: authorEmail.trim().toLowerCase() || "unknown@local",
        subject,
        isBugFix: cls.isBugFix,
        isRevert: cls.isRevert,
        type: cls.type,
        files: [],
      };
      return;
    }

    if (!currentCommit) return;

    // Numstat line: "<added>\t<deleted>\t<path>"
    const tab1 = line.indexOf("\t");
    if (tab1 === -1) return;
    const tab2 = line.indexOf("\t", tab1 + 1);
    if (tab2 === -1) return;

    const addStr = line.slice(0, tab1).trim();
    const delStr = line.slice(tab1 + 1, tab2).trim();
    const rawPath = line.slice(tab2 + 1);

    // Binary files appear as "-\t-\t<path>"
    if (addStr === "-" && delStr === "-") {
      binarySkipped += 1;
      return;
    }

    const added = Number.parseInt(addStr, 10) || 0;
    const deleted = Number.parseInt(delStr, 10) || 0;
    const parsed = parseNumstatPath(rawPath);

    if (parsed.renamed && parsed.oldPath) {
      const target = resolveCanonical(parsed.newPath);
      renameMap.set(parsed.oldPath, target);
      renamesTracked += 1;
    }

    const canonicalPath = resolveCanonical(parsed.newPath);
    if (isIgnored(canonicalPath)) {
      ignoredSkipped += 1;
      return;
    }

    currentCommit.files.push({
      path: canonicalPath,
      originalPath: parsed.newPath,
      renamedFrom: parsed.renamed ? parsed.oldPath : null,
      added,
      deleted,
    });
  }

  await new Promise((resolve, reject) => {
    const proc = spawn("git", args, {
      cwd: repoPath,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let remainder = "";
    let stderr = "";

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      const combined = remainder + chunk;
      const lines = combined.split(/\r?\n/);
      remainder = lines.pop() ?? "";
      for (let i = 0; i < lines.length; i++) {
        processLine(lines[i]);
      }
    });

    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    proc.on("error", reject);
    proc.on("close", (code) => {
      if (remainder) processLine(remainder);
      flushCommit();
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(stderr.trim() || `git log failed with exit code ${code}`));
      }
    });
  });

  // Sort chronologically newest -> oldest is already git default; keep stats
  return {
    commits,
    renameMap,
    stats: {
      totalCommits: commits.length,
      binarySkipped,
      ignoredSkipped,
      renamesTracked,
    },
  };
}
