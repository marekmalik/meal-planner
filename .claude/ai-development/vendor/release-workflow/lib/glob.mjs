/**
 * glob — the small path matcher behind every route the release config declares.
 *
 * Deliberately not a full glob engine: four constructs (`**`, `*`, `?`, and the bare-basename
 * rule) cover every pattern a unit, `meta` or `published` list needs, and a dependency for the
 * rest would be the plugin's only one. The semantics are fixed here and tested in glob.test.mjs;
 * `config.mjs` and `version.mjs` code against them.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const BASE_DEPS = {
  readdir: (abs) => readdirSync(abs, { withFileTypes: true }),
  exists: existsSync,
};

/** Directories a walk never enters: neither holds a file any unit owns. */
const SKIP_DIRS = new Set(['.git', 'node_modules']);

/**
 * Compiled patterns, keyed by the pattern as written. `classifyPath` re-tests the same handful of
 * unit, `meta` and `published` patterns against every changed path of a turn, so compiling once
 * per pattern rather than once per test is the difference that matters here.
 */
const COMPILED = new Map();

/** Backslashes to `/`, no repeated `/`, no leading `./` — the form both sides are compared in. */
function normalisePath(value) {
  const posix = value.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  return posix.startsWith('./') ? posix.slice(2) : posix;
}

/** A pattern normalises as a path does, and a trailing `/` reads as `/**`: `site/` ≡ `site/**`. */
function normalisePattern(pattern) {
  const posix = normalisePath(pattern);
  return posix.endsWith('/') ? `${posix}**` : posix;
}

/** One segment's regex source: `*` and `?` stay inside the segment, everything else is literal. */
function segmentSource(segment) {
  return segment
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]');
}

/**
 * A pattern with a `/` is anchored at the repo root, and each `**` carries its own separators:
 * leading, middle and trailing `**` differ, which is why this is built segment by segment rather
 * than by substitution over the whole string.
 */
function anchoredSource(pattern) {
  const segments = pattern.split('/');
  let source = '^';
  let needsSeparator = false;
  segments.forEach((segment, index) => {
    const isFirst = index === 0;
    const isLast = index === segments.length - 1;
    if (segment === '**') {
      if (isFirst && isLast) source += '.+';
      else if (isFirst) {
        source += '(?:.*/)?';
        needsSeparator = false;
      } else if (isLast) source += '/.+';
      else {
        source += '/(?:.*/)?';
        needsSeparator = false;
      }
      return;
    }
    if (needsSeparator) source += '/';
    source += segmentSource(segment);
    needsSeparator = true;
  });
  return `${source}$`;
}

/** A pattern with no `/` is a basename at any depth, so it may start after any separator. */
function basenameSource(pattern) {
  return `(?:^|/)${segmentSource(pattern)}$`;
}

/**
 * Compile one pattern to an anchored RegExp.
 *
 * `**` matches any depth including zero (`a/**\/b` matches `a/b`); a trailing `/**` needs at
 * least one more segment (`.claude/**` matches `.claude/x`, never `.claude`); `*` and `?` stay
 * within a segment; a pattern with no `/` matches the basename at any depth; a leading `./` is
 * stripped and a trailing `/` reads as `/**`. Every other character is literal.
 * @param {string} pattern
 * @returns {RegExp}
 */
export function globToRegExp(pattern) {
  const cached = COMPILED.get(pattern);
  if (cached) return cached;
  const normalised = normalisePattern(pattern);
  const source = normalised.includes('/') ? anchoredSource(normalised) : basenameSource(normalised);
  const compiled = new RegExp(source);
  COMPILED.set(pattern, compiled);
  return compiled;
}

/**
 * Does `rel` (repo-relative, posix) match `pattern`?
 * @param {string} pattern
 * @param {string} rel
 * @returns {boolean}
 */
export function matchGlob(pattern, rel) {
  if (typeof rel !== 'string' || rel === '') return false;
  return globToRegExp(pattern).test(normalisePath(rel));
}

/** The longest leading run of literal segments — the only directory a walk has to start from. */
function literalPrefix(pattern) {
  const literal = [];
  for (const segment of pattern.split('/')) {
    if (hasGlobChars(segment)) break;
    literal.push(segment);
  }
  return literal.join('/');
}

/**
 * Every existing file under `root` matching `pattern`, as sorted repo-relative posix paths.
 * Walks from the longest literal prefix, skipping `.git` and `node_modules`; a literal pattern is
 * returned as itself when it exists. Never throws.
 * @param {string} root absolute
 * @param {string} pattern
 * @param {{ readdir?: Function, exists?: Function }} deps
 * @returns {string[]}
 */
export function expandGlob(root, pattern, deps = {}) {
  const { readdir, exists } = { ...BASE_DEPS, ...deps };
  const normalised = normalisePattern(pattern);
  try {
    if (!hasGlobChars(normalised)) {
      return exists(join(root, normalised)) ? [normalised] : [];
    }
    const found = [];
    const walk = (abs, rel) => {
      let entries;
      try {
        entries = readdir(abs);
      } catch {
        return;
      }
      for (const entry of entries) {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) walk(join(abs, entry.name), childRel);
        } else if (entry.isFile() && matchGlob(normalised, childRel)) {
          found.push(childRel);
        }
      }
    };
    const start = literalPrefix(normalised);
    walk(join(root, start), start);
    return found.sort();
  } catch {
    // A location that cannot be walked is "matched nothing", and the caller already refuses on an
    // empty list. Throwing here would turn an unreadable directory into a failed hook instead.
    return [];
  }
}

/**
 * Does the pattern carry any glob character (`*`, `?`, `[`)? A literal path needs no walk.
 * @param {string} pattern
 * @returns {boolean}
 */
export function hasGlobChars(pattern) {
  return /[*?[]/.test(pattern);
}
