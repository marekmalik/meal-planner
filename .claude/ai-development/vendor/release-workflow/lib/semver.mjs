/**
 * SemVer 2.0.0 — the version arithmetic every release script in this plugin shares.
 *
 * Pure: no filesystem, no git, no environment, no dependency. Precedence is written out from the
 * spec because the two rules that decide a release are the two a naive implementation gets
 * backwards — numeric pre-release identifiers compare as numbers, and build metadata is never
 * compared at all.
 */

export const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const NUMERIC_ID = /^\d+$/;

export function parseSemver(input) {
  if (typeof input !== 'string') return null;
  const m = SEMVER_RE.exec(input.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
    build: m[5] ? m[5].split('.') : [],
  };
}

/** Whether a value is a version this plugin will write. No leading "v" — versions in files are
 *  always bare, and the prefix belongs to the tag alone. */
export function isSemver(input) {
  return typeof input === 'string' && SEMVER_RE.test(input.trim());
}

function coerce(input) {
  if (typeof input === 'string') return parseSemver(input);
  if (input && Number.isInteger(input.major) && Array.isArray(input.prerelease)) return input;
  return null;
}

function cmpNum(a, b) {
  return a === b ? 0 : a < b ? -1 : 1;
}

/** SemVer 2.0.0 §11: a numeric identifier always sorts below an alphanumeric one, numeric
 *  identifiers compare as numbers (so 2 < 11, which a plain string sort gets backwards), and
 *  everything else compares as ASCII. */
function cmpIdentifier(a, b) {
  const na = NUMERIC_ID.test(a);
  const nb = NUMERIC_ID.test(b);
  if (na && nb) return cmpNum(Number(a), Number(b));
  if (na) return -1;
  if (nb) return 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

function cmpPrerelease(a, b) {
  // No pre-release outranks any pre-release: 1.0.0 > 1.0.0-rc.1.
  if (!a.length && !b.length) return 0;
  if (!a.length) return 1;
  if (!b.length) return -1;
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    const c = cmpIdentifier(a[i], b[i]);
    if (c !== 0) return c;
  }
  // All compared identifiers equal — the larger set of fields wins: 1.0.0-alpha.1 > 1.0.0-alpha.
  return cmpNum(a.length, b.length);
}

/**
 * SemVer 2.0.0 precedence. Build metadata is never compared — 1.0.0+a and 1.0.0+b are the same
 * release — and anything unparseable sorts below anything parseable, so a stray tag name can
 * never win a comparison it has no business being in.
 */
export function compareSemver(a, b) {
  const pa = coerce(a);
  const pb = coerce(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  return (
    cmpNum(pa.major, pb.major) ||
    cmpNum(pa.minor, pb.minor) ||
    cmpNum(pa.patch, pb.patch) ||
    cmpPrerelease(pa.prerelease, pb.prerelease)
  );
}

/**
 * The next version for a bump, or null when arithmetic is the wrong tool.
 *
 * While major is 0 every bump lands as MINOR at most: 0.x promises nothing, so there is no
 * compatibility to break and nothing to call MAJOR. A pre-release input returns null on
 * purpose — graduating 1.0.0-beta.7 is a judgement call about whether the beta is over, and
 * this module does not make judgement calls about the product.
 */
export function suggestNext(version, bump) {
  const v = coerce(version);
  if (!v || v.prerelease.length) return null;
  if (v.major === 0) {
    if (bump === 'patch') return `0.${v.minor}.${v.patch + 1}`;
    if (bump === 'minor' || bump === 'major') return `0.${v.minor + 1}.0`;
    return null;
  }
  if (bump === 'major') return `${v.major + 1}.0.0`;
  if (bump === 'minor') return `${v.major}.${v.minor + 1}.0`;
  if (bump === 'patch') return `${v.major}.${v.minor}.${v.patch + 1}`;
  return null;
}
