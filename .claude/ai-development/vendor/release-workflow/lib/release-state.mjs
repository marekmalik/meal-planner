/**
 * Shared release state — one reading of "what is shippable" for every unit the release config
 * declares. Every Stop gate and every release skill reads this module rather than re-deriving any
 * of it, so they can never disagree about the baseline.
 *
 * Three things it refuses to do, by design:
 *
 *   1. It never runs `git describe`. Describe answers "what tag is nearest", not "what tag is
 *      the highest SemVer" — the two diverge the moment a patch tag lands after a minor, and
 *      describe would quietly shrink the release range to nothing anyone asked about. The
 *      baseline here is always the SemVer-highest reachable tag, found by comparing every
 *      candidate with the plugin's own comparator.
 *   2. It never concludes a MAJOR bump from anything but a fragment saying so. Commit subjects
 *      are plain imperative English, not a taxonomy, and guessing MAJOR from prose would be a
 *      promise about someone else's files made by nobody. `proposedBump` always travels with
 *      `bumpBasis` naming the fragments it rests on.
 *   3. It never writes anything durable. No network, no stdin, no output — the one optimisation
 *      it allows itself is a `$TMPDIR` read-through cache of git history walks, keyed on HEAD
 *      and the range queried, so three Stop gates in one turn cost one walk. A cache miss, a
 *      corrupt cache file or an unwritable temp dir all fall back to the live walk silently:
 *      the cache is latency, never the source of truth.
 */

import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CONFIG_FILENAME, classifyPath, loadConfig, unitNames, validateConfig } from './config.mjs';
import { bumpFor, readFragments } from './fragments.mjs';
import { git, gitOrNull } from './git.mjs';
import { matchGlob } from './glob.mjs';
import { compareSemver, parseSemver, suggestNext } from './semver.mjs';
import { committedVersion, describeVersionValues, readVersion } from './version.mjs';

// A never-tagged unit walks the whole history, which outgrows git.mjs's default buffer in a repo
// of a few hundred commits; an overflow reads as "no output", so the unit would report nothing to
// ship instead of failing.
const HISTORY = { maxBuffer: 64_000_000, timeout: 15_000 };

/** Days without a new fragment after which the queue counts as settled and a release is due. */
export const QUIET_DAYS = 7;

/** Days the oldest fragment may wait before a release is due, however busy the queue still is. */
export const MAX_DAYS = 30;

const DAY_MS = 86_400_000;

function commitsSince(cwd, range) {
  const raw = git(cwd, ['log', '--format=%H%x00%s', range], HISTORY);
  if (!raw) return [];
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const nul = line.indexOf('\x00');
      return { sha: line.slice(0, nul), subject: line.slice(nul + 1) };
    });
}

/**
 * The paths tracked at HEAD, or `null` when git cannot list them (no commit yet). A never-tagged
 * unit ranges over the whole history, so without this every file the repo ever deleted would
 * come back as an unclassified path to route.
 */
function trackedAtHead(cwd) {
  const raw = gitOrNull(cwd, ['ls-tree', '-r', '--name-only', '-z', 'HEAD'], { maxBuffer: 16_000_000 });
  return raw === null ? null : new Set(raw.split('\0').filter(Boolean));
}

function changedPathsRaw(cwd, lastTag) {
  const raw = lastTag
    ? git(cwd, ['diff', '--name-only', `${lastTag}..HEAD`], HISTORY)
    : git(cwd, ['log', '--name-only', '--format='], HISTORY);
  if (!raw) return [];
  return [...new Set(raw.split('\n').filter(Boolean))];
}

// readReleaseState is called from up to three Stop gates in the same turn; each walks the same
// git history for the same unit's range. Cached by (root, HEAD, range) in $TMPDIR as JSON, read
// through on every call. A missing, corrupt or stale cache entry just costs the next call a
// live walk — this is latency, never a source of truth.
export const CACHE_DIR = path.join(tmpdir(), 'ai-development', 'release-workflow', 'state-cache');

function cacheKey(root, head, range) {
  return createHash('sha1').update(`${root}\n${head}\n${range}`).digest('hex');
}

function readCache(root, head, range) {
  try {
    const parsed = JSON.parse(readFileSync(path.join(CACHE_DIR, `${cacheKey(root, head, range)}.json`), 'utf8'));
    if (parsed && Array.isArray(parsed.commits) && Array.isArray(parsed.changedPaths)) return parsed;
  } catch {
    /* no cache yet, unreadable, or the wrong shape — the live walk below is the answer either way */
  }
  return null;
}

function writeCache(root, head, range, data) {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    const file = path.join(CACHE_DIR, `${cacheKey(root, head, range)}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, file); // atomic, so a parallel gate reads a whole entry or none
  } catch {
    /* a cache that cannot be written just costs the next call a walk */
  }
}

function walkRange(cwd, root, head, range, lastTag) {
  if (!head) return { commits: commitsSince(cwd, range), changedPaths: changedPathsRaw(cwd, lastTag) };
  const cached = readCache(root, head, range);
  if (cached) return { commits: cached.commits, changedPaths: cached.changedPaths };
  const commits = commitsSince(cwd, range);
  const changedPaths = changedPathsRaw(cwd, lastTag);
  writeCache(root, head, range, { commits, changedPaths });
  return { commits, changedPaths };
}

/**
 * Does the unit's changelog, as committed at HEAD, carry a section for `version`?
 *
 * This is what tells a release apart from a working bump. A unit's version number is often also
 * something else's — a plugin manifest, a cache key — so the number moves during ordinary
 * development for reasons that have nothing to do with shipping. The changelog does not: a
 * version section is only ever written by the assembly step of a release, in the same commit as
 * the version files. Read at HEAD like `committedVersion`, because the claim being corroborated
 * is about the committed bump and not about the working tree.
 *
 * Both heading forms count: `## [1.2.3] - 2026-01-01` and `## 1.2.3 — 2026-01-01`, with or
 * without a leading `v`, because a changelog written before this plugin arrived is not rewritten.
 */
function changelogHasVersion(cwd, changelog, version) {
  if (!version || !changelog) return false;
  const raw = git(cwd, ['show', `HEAD:${changelog}`]);
  if (!raw) return false;
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(String.raw`^##\s+\[?v?${escaped}\]?(\s|$)`, 'm').test(raw);
}

/**
 * The ref that stands for the released branch, or `null` when there is none to compare with. The
 * remote's copy comes first because a release is what was pushed, and a local copy of a branch
 * nobody works on goes stale without anyone noticing.
 */
function publishedRef(cwd, publishTo) {
  if (!publishTo) return null;
  for (const ref of [`refs/remotes/origin/${publishTo}`, `refs/heads/${publishTo}`]) {
    if (git(cwd, ['rev-parse', '-q', '--verify', ref])) return ref;
  }
  return null;
}

/** How HEAD relates to the released branch; both answers are `null` when there is no such ref. */
function comparePublished(cwd, publishTo) {
  const ref = publishedRef(cwd, publishTo);
  if (ref === null) return { containsPublished: null, unpublished: null };
  // A failure means "not an ancestor" here, because the ref was verified just above.
  const containsPublished = gitOrNull(cwd, ['merge-base', '--is-ancestor', ref, 'HEAD']) !== null;
  const count = git(cwd, ['rev-list', '--count', `${ref}..HEAD`]);
  return { containsPublished, unpublished: /^\d+$/.test(count) ? Number(count) : null };
}

/**
 * When each fragment file last landed, in milliseconds, by path. An uncommitted one is absent. The
 * first-parent history dates a merged branch by its merge, because a fragment waits for a release
 * from the day it landed and not from the day somebody started the work.
 */
function fragmentTimes(cwd, files) {
  const raw = git(
    cwd,
    ['log', '--first-parent', '-m', '--no-renames', '--diff-filter=A', '--format=%x00%ct', '--name-only', 'HEAD', '--', ...files],
    HISTORY
  );
  const times = new Map();
  for (const record of raw.split('\0')) {
    const [seconds, ...paths] = record.split('\n').filter(Boolean);
    // Git prints newest first, so the first time seen for a path is the one that counts: a file
    // name that was used in an earlier release and added again waits since the second time.
    for (const p of paths) if (!times.has(p)) times.set(p, Number(seconds) * 1000);
  }
  return times;
}

function emptyQueue() {
  return { fragments: 0, quietDays: null, oldestDays: null, security: false, due: false, reason: null };
}

function daysBetween(now, then) {
  return Math.max(0, Math.floor((now - then) / DAY_MS));
}

/**
 * What waits for a release across every unit, and whether it has waited long enough.
 *
 * The clock counts fragments and not commits. A dependency bot commits at any time, and a clock
 * that restarted on its commits would never reach a quiet week. A fragment is written only for a
 * change somebody will read about, which is what a release is for.
 *
 * It stays out of the `$TMPDIR` cache, whose entries are keyed on HEAD, because this answer
 * changes with `now` while HEAD stands still.
 */
function readQueue(cwd, fragments, now) {
  const valid = fragments.filter((f) => f.errors.length === 0);
  if (valid.length === 0) return emptyQueue();
  const times = fragmentTimes(cwd, valid.map((f) => f.file));
  const committed = valid.filter((f) => times.has(f.file));
  if (committed.length === 0) return emptyQueue();

  const added = committed.map((f) => times.get(f.file));
  const quietDays = daysBetween(now, Math.max(...added));
  const oldestDays = daysBetween(now, Math.min(...added));
  const security = committed.some((f) => f.type === 'security');
  let reason = null;
  if (security) reason = 'security';
  else if (quietDays >= QUIET_DAYS) reason = 'quiet';
  else if (oldestDays >= MAX_DAYS) reason = 'age';
  return { fragments: committed.length, quietDays, oldestDays, security, due: reason !== null, reason };
}

/**
 * The one reading of "what is shippable", for every unit and for the repo as a whole. `now` is in
 * milliseconds and decides only whether the queue has waited long enough.
 */
export function readReleaseState(root, config = loadConfig({ cwd: root }), { now = Date.now() } = {}) {
  const cwd = root;
  const head = git(cwd, ['rev-parse', 'HEAD']);
  const branch = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const dirtyEntries = (git(cwd, ['status', '--porcelain', '-uall']) || '').split('\n').filter(Boolean);
  const dirty = dirtyEntries.length > 0;
  const names = unitNames(config);
  const isUnit = new Set(names);

  // Two different questions, kept apart on purpose.
  //
  // `dirty` is the plain truth about the tree. `releaseDirty` asks the narrower thing a release
  // needs: could anything here change what this release contains? A tracked modification can —
  // it might belong in the release commit or might get swept into it. An untracked file inside a
  // release unit can too: it is plausibly part of what is shipping, and its absence is the
  // mistake. An untracked file that is meta or published can do neither — nothing stages it and
  // no version section describes it.
  //
  // Collapsing the two means a stray note in a plans directory refuses a release, which teaches
  // people to reach for the override; separating them keeps the refusal for cases that are
  // actually about the release. Untracked-and-unclassified still blocks, because "nobody has
  // decided what this path is" is exactly when shipping is the wrong move.
  const releaseDirty = dirtyEntries.some((line) => {
    if (line.slice(0, 2) !== '??') return true;
    const kind = classifyPath(line.slice(3).replace(/^"|"$/g, ''), config);
    return isUnit.has(kind) || kind === 'unclassified';
  });
  const unpushedRaw = git(cwd, ['rev-list', '--count', '@{u}..HEAD']);
  const unpushed = /^\d+$/.test(unpushedRaw) ? Number(unpushedRaw) : null;

  const anomalies = [];
  const unclassifiedSeen = new Set();
  const tracked = trackedAtHead(cwd);
  const units = {};
  // `onTrunk` is the literal question: is this the trunk branch? `onReleaseLine` is the wider one
  // a release asks: may a release be cut from here at all? A project that maintains an older line
  // names those branches in `releaseBranches`, and a patch cut there is as legitimate as one on
  // trunk — without the two being separate, either every patch line looks wrong or trunk stops
  // meaning anything. The published branch counts as well, because a fix that cannot wait for the
  // trunk is released from there.
  const releaseBranches = Array.isArray(config.releaseBranches) ? config.releaseBranches : [];
  const onTrunk = branch === config.trunk;
  const publishTo = config.publishTo || '';
  const onPublished = publishTo !== '' && branch === publishTo;
  const repoState = {
    config,
    trunk: config.trunk,
    branch,
    onTrunk,
    onReleaseLine: onTrunk || onPublished || releaseBranches.some((pattern) => matchGlob(pattern, branch)),
    dirty,
    releaseDirty,
    unpushed,
    publishTo,
    onPublished,
    ...comparePublished(cwd, publishTo),
    queue: emptyQueue(),
  };

  // A mechanism that is not set up is not a violation. Without a config there are no units, no
  // routing and nothing to call an anomaly beyond the missing file itself.
  if (!config.present) {
    return {
      ...repoState,
      anomalies: [
        `No ${CONFIG_FILENAME} at ${root} — run setup-release-workflow to create one.`,
      ],
      units,
    };
  }
  // A config that is present but wrong still describes units, so every complaint about it is
  // reported first and the loop below runs for whatever units it does declare.
  anomalies.push(...validateConfig(config));
  // Only the trunk owes this: a topic branch that lags behind a release catches up when it lands.
  if (onTrunk && repoState.containsPublished === false) {
    anomalies.push(
      `\`${config.trunk}\` does not contain everything on \`${publishTo}\`. Run ` +
        `\`git fetch origin && git merge origin/${publishTo}\` on \`${config.trunk}\` and push it before a release.`
    );
  }

  for (const unitName of names) {
    const def = config.units[unitName];
    const versionInfo = readVersion(root, def);
    const version = versionInfo.version;
    const versionsInSync = Boolean(versionInfo.inSync);

    // Only a unit with more than one value can disagree with itself; for a single location
    // "disagreement" and "unreadable" are the same fault, and the next anomaly says it better.
    if (Object.keys(versionInfo.values).length > 1 && !versionsInSync) {
      anomalies.push(`${def.label} version files disagree: ${describeVersionValues(versionInfo.values)}.`);
    }
    if (version === null) anomalies.push(`${def.label} has no readable version.`);

    const tagNames = git(cwd, ['tag', '--list', `${def.tagPrefix}*`, '--merged', 'HEAD'])
      .split('\n')
      .filter(Boolean);
    let lastTag = null;
    let lastTagVersion = null;
    let lastTagParsed = null;
    for (const name of tagNames) {
      const stripped = name.slice(def.tagPrefix.length);
      const parsed = parseSemver(stripped);
      if (!parsed) continue;
      if (!lastTagParsed || compareSemver(parsed, lastTagParsed) > 0) {
        lastTagParsed = parsed;
        lastTag = name;
        lastTagVersion = stripped;
      }
    }

    const range = lastTag ? `${lastTag}..HEAD` : 'HEAD';
    const { commits, changedPaths: rawChanged } = walkRange(cwd, root, head, range, lastTag);
    const changedPaths = [...new Set(rawChanged.filter((p) => classifyPath(p, config) === unitName))].sort();
    // A deleted path cannot ship and leaves nothing to route, so only a live one is an anomaly.
    // The unit's own changedPaths keep deletions: removing a unit's file is still a change to it.
    for (const p of rawChanged) {
      if (tracked && !tracked.has(p)) continue;
      if (classifyPath(p, config) === 'unclassified') unclassifiedSeen.add(p);
    }

    const fragments = readFragments(root, def);
    for (const f of fragments) anomalies.push(...f.errors);

    const { bump: proposedBump, basis: bumpBasis } = bumpFor(version, fragments);
    const nextVersion = proposedBump ? suggestNext(version, proposedBump) : null;

    // A unit with no tag at all is NOT half-way through a release, so it reports false here.
    // The alternative — treating "no baseline" as "the committed version is ahead of it" —
    // makes release-gate demand a tag from the moment the repo exists and never stop, because
    // nothing about the state ever changes. A gate that talks when it has nothing to say gets
    // switched off within a week, and then it protects nothing.
    //
    // The cost is one narrow gap: a unit's very FIRST release, interrupted between the bump
    // commit and the tag, goes uncaught. Every release after it is covered, because by then a
    // baseline tag exists. That trade is deliberate — a cut does both steps in one run, so the
    // gap needs an interrupted first cut to open at all.
    const committed = committedVersion(root, def).version;
    const bumpCommitted = Boolean(
      parseSemver(committed) && lastTagVersion !== null && compareSemver(committed, lastTagVersion) > 0
    );

    const versionInChangelog = changelogHasVersion(cwd, def.changelog, committed);

    const shippable = fragments.some((f) => f.errors.length === 0) && changedPaths.length > 0;

    units[unitName] = {
      label: def.label,
      tagPrefix: def.tagPrefix,
      changelog: def.changelog,
      fragmentsDir: def.fragmentsDir,
      paths: def.paths,
      gates: def.gates,
      postRelease: def.postRelease,
      githubRelease: def.githubRelease,
      publicSurface: def.publicSurface,
      version,
      versionsInSync,
      lastTag,
      lastTagVersion,
      commitsSince: commits,
      changedPaths,
      fragments,
      proposedBump,
      bumpBasis,
      nextVersion,
      bumpCommitted,
      versionInChangelog,
      shippable,
    };
  }

  for (const p of [...unclassifiedSeen].sort()) {
    anomalies.push(
      `\`${p}\` changed but no unit, meta or published pattern in ${CONFIG_FILENAME} claims it — ` +
        'route it before this release ships.'
    );
  }

  const queue = readQueue(cwd, Object.values(units).flatMap((unit) => unit.fragments), now);
  return { ...repoState, queue, anomalies, units };
}
