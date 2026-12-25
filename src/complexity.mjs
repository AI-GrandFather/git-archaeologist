import fs from "node:fs/promises";
import path from "node:path";

const HASH_COMMENT_EXTS = new Set([
  ".py", ".rb", ".sh", ".bash", ".zsh", ".yml", ".yaml", ".toml", ".r", ".pl", ".ps1", ".makefile",
]);

const DASH_COMMENT_EXTS = new Set([".sql", ".lua", ".hs", ".elm", ".ada"]);

// Prose has no code structure to measure, so it never counts as a hotspot.
const PROSE_EXTS = new Set([".md", ".mdx", ".markdown", ".txt", ".rst", ".adoc", ".log", ".csv", ".tsv", ".svg", ".patch"]);

// Markup, styles and data can be long and nested, but words like "for" and "and" are not branches there.
const NO_BRANCH_EXTS = new Set([
  ".css", ".scss", ".sass", ".less", ".html", ".htm", ".xml", ".json", ".jsonc", ".json5",
  ".yml", ".yaml", ".toml", ".ini", ".plist", ".graphql", ".proto",
]);

// Control-flow keywords and boolean operators that increase branching complexity
const BRANCH_KEYWORD_RE = /\b(?:if|elif|else\s+if|for|while|switch|case|catch|except|rescue|match|when|guard|until|unless)\b/g;
const BOOL_OP_RE = /(&&|\|\||\?\?|\band\b|\bor\b)/g;
const TERNARY_RE = /\?[^?:\n]+:/g;
const FUNC_DECL_RE = /\b(?:function|def|fn|func|sub|proc)\b|=>\s*\{|^[ \t]*(?:async\s+)?(?:public|private|protected|static\s+)*[a-zA-Z_$][\w$]*\s*\([^)]*\)\s*\{/gm;

/**
 * Strip string literals and comments from a single line for cleaner branch counting.
 * Tracks multi-line block comment state across lines.
 */
function stripLineNoise(line, ext, state) {
  let out = "";
  let i = 0;
  const len = line.length;
  const useHash = HASH_COMMENT_EXTS.has(ext);
  const useDash = DASH_COMMENT_EXTS.has(ext);

  while (i < len) {
    if (state.inBlockComment) {
      const end = line.indexOf("*/", i);
      if (end === -1) return out;
      state.inBlockComment = false;
      i = end + 2;
      continue;
    }

    const ch = line[i];
    const next = line[i + 1];

    // Block comment start /*
    if (ch === "/" && next === "*") {
      state.inBlockComment = true;
      i += 2;
      continue;
    }

    // Line comments
    if (ch === "/" && next === "/") break;
    if (useHash && ch === "#") break;
    if (useDash && ch === "-" && next === "-") break;

    // String literals (", ', `)
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += " ";
      i += 1;
      while (i < len) {
        if (line[i] === "\\") {
          i += 2;
          continue;
        }
        if (line[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Compute leading indentation width in spaces (tabs = 4 spaces).
 */
function leadingSpaces(line) {
  let spaces = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === " ") spaces += 1;
    else if (ch === "\t") spaces += 4;
    else break;
  }
  return spaces;
}

/**
 * Analyze structural complexity of source text without any AST parser.
 * Combines cyclomatic-proxy branch counting with indentation depth & variance.
 */
export function analyzeSourceComplexity(source, ext = "") {
  const lowerExt = ext.toLowerCase();
  const lines = source.split(/\r?\n/);
  const totalLines = lines.length;

  let codeLines = 0;
  let blankLines = 0;
  let commentLines = 0;
  let longLines = 0;
  let branchPoints = 0;
  let functionCount = 0;

  const indentSpaces = [];
  const state = { inBlockComment: false };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      blankLines += 1;
      continue;
    }

    if (raw.length > 120) longLines += 1;

    const stripped = stripLineNoise(raw, lowerExt, state);
    const code = stripped.trim();

    if (!code) {
      commentLines += 1;
      continue;
    }

    codeLines += 1;
    indentSpaces.push(leadingSpaces(raw));

    if (NO_BRANCH_EXTS.has(lowerExt)) continue;

    const kwMatches = code.match(BRANCH_KEYWORD_RE);
    if (kwMatches) branchPoints += kwMatches.length;

    const boolMatches = code.match(BOOL_OP_RE);
    if (boolMatches) branchPoints += boolMatches.length;

    const ternMatches = code.match(TERNARY_RE);
    if (ternMatches) branchPoints += ternMatches.length;

    FUNC_DECL_RE.lastIndex = 0;
    if (FUNC_DECL_RE.test(code)) functionCount += 1;
  }

  // Infer indent unit (2 or 4 spaces) from non-zero indents
  let indentUnit = 2;
  const nonZero = indentSpaces.filter((s) => s > 0);
  if (nonZero.length > 0) {
    const minIndent = Math.min(...nonZero);
    indentUnit = minIndent >= 4 ? 4 : Math.max(1, minIndent);
  }

  const depths = indentSpaces.map((s) => s / indentUnit);
  let maxIndentDepth = 0;
  let sumDepth = 0;
  for (let i = 0; i < depths.length; i++) {
    if (depths[i] > maxIndentDepth) maxIndentDepth = depths[i];
    sumDepth += depths[i];
  }
  const avgIndentDepth = depths.length > 0 ? sumDepth / depths.length : 0;

  let sumSq = 0;
  for (let i = 0; i < depths.length; i++) {
    const diff = depths[i] - avgIndentDepth;
    sumSq += diff * diff;
  }
  const indentStdDev = depths.length > 0 ? Math.sqrt(sumSq / depths.length) : 0;

  const cyclomaticProxy = codeLines > 0 ? 1 + branchPoints : 0;

  // Composite complexity blends cyclomatic proxy, nesting depth/variance, and size
  const compositeComplexity = codeLines === 0
    ? 0
    : Number(
        (
          cyclomaticProxy * 1.0 +
          maxIndentDepth * 2.5 +
          indentStdDev * 4.0 +
          Math.log2(codeLines + 1) * 1.8
        ).toFixed(2)
      );

  return {
    totalLines,
    codeLines,
    commentLines,
    blankLines,
    longLines,
    functionCount,
    cyclomaticProxy,
    maxIndentDepth: Number(maxIndentDepth.toFixed(1)),
    avgIndentDepth: Number(avgIndentDepth.toFixed(2)),
    indentStdDev: Number(indentStdDev.toFixed(2)),
    compositeComplexity,
  };
}

/**
 * Estimate complexity for a file on disk.
 * Returns null if the file does not exist, looks binary, or is prose.
 */
export async function estimateComplexity(filePath) {
  if (PROSE_EXTS.has(path.extname(filePath).toLowerCase())) return null;

  let buf;
  try {
    buf = await fs.readFile(filePath);
  } catch {
    return null;
  }

  // Quick binary check: look for NUL bytes in first 4KB
  const checkLen = Math.min(buf.length, 4096);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return null;
  }

  const ext = path.extname(filePath);
  return analyzeSourceComplexity(buf.toString("utf8"), ext);
}
