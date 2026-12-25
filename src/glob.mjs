/**
 * Zero-dependency glob matcher and date-window parser.
 */

export const DEFAULT_IGNORES = [
  // Lockfiles
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "Cargo.lock",
  "Gemfile.lock",
  "poetry.lock",
  "composer.lock",
  "go.sum",
  "flake.lock",
  "*.lock",
  "**/package-lock.json",
  "**/yarn.lock",
  "**/pnpm-lock.yaml",
  // Dependencies & build output
  "node_modules/**",
  "**/node_modules/**",
  "vendor/**",
  "**/vendor/**",
  "dist/**",
  "**/dist/**",
  "build/**",
  "**/build/**",
  "out/**",
  "coverage/**",
  "target/**",
  ".next/**",
  ".nuxt/**",
  ".git/**",
  // Generated / minified / binary-like assets
  "*.min.js",
  "*.min.css",
  "*.map",
  "**/*.min.js",
  "**/*.min.css",
  "**/*.map",
  "*.png",
  "*.jpg",
  "*.jpeg",
  "*.gif",
  "*.webp",
  "*.ico",
  "*.woff",
  "*.woff2",
  "*.ttf",
  "*.eot",
  "*.pdf",
  "*.zip",
  "*.tar",
  "*.gz",
  "*.wasm",
  "**/*.png",
  "**/*.jpg",
  "**/*.jpeg",
  "**/*.gif",
  "**/*.ico",
  "**/*.woff2",
  "**/*.pdf",
  "**/*.wasm",
];

/**
 * Compile a glob pattern into a RegExp.
 * Supports **, *, ?, and simple character classes [...].
 */
export function globToRegExp(pattern) {
  const normalized = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  let regex = "^";
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 3;
        } else {
          regex += ".*";
          i += 2;
        }
      } else {
        regex += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      regex += "[^/]";
      i += 1;
    } else if (ch === "[") {
      const close = normalized.indexOf("]", i + 1);
      if (close !== -1) {
        regex += normalized.slice(i, close + 1);
        i = close + 1;
      } else {
        regex += "\\[";
        i += 1;
      }
    } else if (".+^$(){}|\\".includes(ch)) {
      regex += "\\" + ch;
      i += 1;
    } else {
      regex += ch;
      i += 1;
    }
  }

  regex += "$";
  return new RegExp(regex);
}

/**
 * Build a fast ignore predicate from an array of glob patterns.
 */
export function createIgnoreMatcher(extraPatterns = [], useDefaults = true) {
  const raw = useDefaults
    ? [...DEFAULT_IGNORES, ...extraPatterns]
    : [...extraPatterns];

  const expanded = [];
  for (const pat of raw) {
    if (!pat || typeof pat !== "string") continue;
    const trimmed = pat.trim();
    if (!trimmed) continue;
    expanded.push(trimmed);
    // Allow directory shorthand like "dist/" to match everything inside
    if (trimmed.endsWith("/")) {
      expanded.push(trimmed + "**");
      expanded.push("**/" + trimmed + "**");
    } else if (!trimmed.includes("/")) {
      expanded.push("**/" + trimmed);
    }
  }

  const regexes = expanded.map(globToRegExp);
  return function isIgnored(filePath) {
    const norm = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
    for (let i = 0; i < regexes.length; i++) {
      if (regexes[i].test(norm)) return true;
    }
    return false;
  };
}

/**
 * Parse a shorthand duration like "12m", "90d", "2y", "6w" or ISO date into
 * a git-compatible --since string (ISO-8601 UTC date) or pass through raw date strings.
 */
export function parseSinceOption(since, nowMs = Date.now()) {
  if (!since) return null;
  const trimmed = String(since).trim();
  if (!trimmed) return null;

  const match = /^(\d+)\s*([dwmy])$/i.exec(trimmed);
  if (match) {
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    const d = new Date(nowMs);
    if (unit === "d") d.setUTCDate(d.getUTCDate() - amount);
    else if (unit === "w") d.setUTCDate(d.getUTCDate() - amount * 7);
    else if (unit === "m") d.setUTCMonth(d.getUTCMonth() - amount);
    else if (unit === "y") d.setUTCFullYear(d.getUTCFullYear() - amount);
    return d.toISOString();
  }

  // Pass ISO dates or git relative dates ("6 months ago") straight through
  return trimmed;
}
