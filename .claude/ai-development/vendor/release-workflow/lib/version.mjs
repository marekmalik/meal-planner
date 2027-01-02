/**
 * version — the one reading, and the one writing, of a release unit's version number.
 *
 * A unit's number lives wherever the config says it does: one plain-text file, or a dozen JSON
 * values that must always agree — one manifest per vendored plugin, every entry of a listing that
 * points at them. Nothing here knows a project's layout, and a location is a `{ file, pointer }`,
 * a `{ file, format: 'plain' }` or a `{ file, pattern }` the config named. A JSON file is
 * rewritten in two-space form; a `pattern` file keeps every byte outside the captured number.
 *
 * This module never reconciles a disagreement by picking a side: which value was meant is a
 * judgement call, not something to overwrite, so a write attempted over a drifted set throws
 * instead of guessing.
 *
 * No stdin, no stdout, no network, no side effect beyond the version files it is asked to write.
 * Library only — nothing here is a registered hook.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git } from './git.mjs';
import { expandGlob, hasGlobChars } from './glob.mjs';
import { getAll, setAll } from './json-pointer.mjs';
import { isSemver } from './semver.mjs';

const BASE_DEPS = {
  readFile: (abs) => readFileSync(abs, 'utf8'),
  writeFile: (abs, text) => writeFileSync(abs, text),
  exists: existsSync,
  readdir: (abs) => readdirSync(abs, { withFileTypes: true }),
  git,
};

/**
 * Every concrete version location a unit declares, with globs expanded and the entries in config
 * order.
 *
 * A `file` carrying glob characters becomes one location per existing match, because a config
 * cannot list plugin manifests it has never seen. A literal `file` becomes one location whether
 * or not it exists: a missing version file has to read as a value that disagrees, never as one
 * fewer thing to compare.
 * @param {string} root absolute project root
 * @param {Record<string, any>} unitDef normalised unit
 * @param {{ readdir?: Function, exists?: Function }} deps
 * @returns {{ file: string, pointer?: string, pattern?: string, format?: string }[]}
 */
export function versionLocations(root, unitDef, deps = {}) {
  const { readdir, exists } = { ...BASE_DEPS, ...deps };
  const entries = Array.isArray(unitDef?.version) ? unitDef.version : [];
  const locations = [];
  for (const entry of entries) {
    const file = typeof entry?.file === 'string' ? entry.file : '';
    if (file === '') continue;
    const shape = {};
    if (typeof entry.pointer === 'string' && entry.pointer.length > 0) shape.pointer = entry.pointer;
    if (typeof entry.pattern === 'string' && entry.pattern.length > 0) shape.pattern = entry.pattern;
    if (entry.format !== undefined) shape.format = entry.format;
    if (hasGlobChars(file)) {
      for (const match of expandGlob(root, file, { readdir, exists })) locations.push({ file: match, ...shape });
    } else {
      locations.push({ file, ...shape });
    }
  }
  return locations;
}

/** True when there is at least one value and all are the same string; an empty set does not agree. */
function allAgree(values) {
  const list = Object.values(values);
  return list.length > 0 && list.every((v) => typeof v === 'string' && v === list[0]);
}

function parseJson(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** A location's `pattern` compiled, or null when it is absent or the config's text does not compile. */
function patternOf(location, flags = 'm') {
  if (typeof location?.pattern !== 'string' || location.pattern.length === 0) return null;
  try {
    return new RegExp(location.pattern, flags);
  } catch {
    return null;
  }
}

/**
 * One value per location — or per leaf, where a `*` pointer fans out — keyed `<file>#<pointer>`
 * for a JSON value, `<file>#pattern` for a matched one and `<file>` for a plain one, so a
 * disagreement can name where each side of it came from. `readText` decides which tree is being
 * read: the working one or HEAD.
 */
function collect(locations, readText) {
  const values = {};
  for (const location of locations) {
    const raw = readText(location.file);
    if (typeof location.pointer === 'string' && location.pointer.length > 0) {
      for (const leaf of getAll(parseJson(raw), location.pointer)) {
        values[`${location.file}#${leaf.pointer}`] = typeof leaf.value === 'string' ? leaf.value : null;
      }
      continue;
    }
    if (typeof location.pattern === 'string' && location.pattern.length > 0) {
      const regexp = patternOf(location);
      const match = regexp === null || typeof raw !== 'string' ? null : regexp.exec(raw);
      values[`${location.file}#pattern`] = match?.groups?.version ?? null;
      continue;
    }
    const text = typeof raw === 'string' ? raw.trim() : '';
    values[location.file] = text === '' ? null : text;
  }
  const inSync = allAgree(values);
  return { version: inSync ? Object.values(values)[0] : null, inSync, values };
}

/**
 * The unit's version as the working tree carries it. A unit whose locations expand to nothing has
 * no version and is not in sync — there is nothing to be in sync with.
 * @returns {{ version: string|null, inSync: boolean, values: Record<string, string|null> }}
 */
export function readVersion(root, unitDef, deps = {}) {
  const { readFile } = { ...BASE_DEPS, ...deps };
  return collect(versionLocations(root, unitDef, deps), (file) => {
    try {
      return readFile(path.join(root, file));
    } catch {
      return null;
    }
  });
}

/**
 * The unit's version as committed at HEAD — never the working tree. A version bump sitting dirty
 * in the tree is uncommitted work and belongs to the checkpoint gate, not to this reading of what
 * has actually shipped.
 *
 * Globs still expand against the working tree, because HEAD cannot be walked without a second
 * traversal of git's index. A manifest added this session therefore reads `null` at HEAD until it
 * is committed, which makes the half-cut-release check fail open rather than closed.
 * @returns {{ version: string|null, inSync: boolean, values: Record<string, string|null> }}
 */
export function committedVersion(root, unitDef, deps = {}) {
  const { git: run } = { ...BASE_DEPS, ...deps };
  return collect(versionLocations(root, unitDef, deps), (file) => run(root, ['show', `HEAD:${file}`]) || null);
}

/** One phrase per value, for error and anomaly messages. */
export function describeVersionValues(values) {
  return Object.entries(values)
    .map(([key, value]) => `${key} says ${value ?? 'nothing'}`)
    .join(', ');
}

/**
 * Write `version` to every location the unit declares; returns the files written, repo-relative,
 * in location order. Refuses — by throwing — a drifted set, a version that is not SemVer, and a
 * unit with nowhere to write.
 * @returns {string[]}
 */
export function writeVersion(root, unitDef, version, deps = {}) {
  const { readFile, writeFile } = { ...BASE_DEPS, ...deps };
  const label = typeof unitDef?.label === 'string' && unitDef.label.length > 0 ? unitDef.label : 'The unit';
  const locations = versionLocations(root, unitDef, deps);
  // Emptiness before drift: with no locations there is nothing to compare either, so the drift
  // check would describe an empty set instead of naming the actual problem.
  if (locations.length === 0) {
    throw new Error(`${label} has no version locations to write.`);
  }
  const before = readVersion(root, unitDef, deps);
  if (!before.inSync) {
    throw new Error(
      `${label} version files disagree before the write: ${describeVersionValues(before.values)}. ` +
        'Reconcile them by hand — this is a judgement call, not an overwrite.'
    );
  }
  if (!isSemver(version)) {
    throw new Error(`"${version}" is not a valid SemVer version.`);
  }

  const written = [];
  for (const location of locations) {
    const abs = path.join(root, location.file);
    if (typeof location.pointer === 'string' && location.pointer.length > 0) {
      const json = JSON.parse(readFile(abs));
      setAll(json, location.pointer, version);
      writeFile(abs, `${JSON.stringify(json, null, 2)}\n`);
    } else if (typeof location.pattern === 'string' && location.pattern.length > 0) {
      // Only the captured number is replaced, so a build suffix after it, a trailing comment and
      // every other line survive a write byte for byte.
      const text = readFile(abs);
      const regexp = patternOf(location, 'md');
      const match = regexp === null ? null : regexp.exec(text);
      const span = match?.indices?.groups?.version;
      if (!span) {
        throw new Error(`${label}: the pattern for ${location.file} matched nothing.`);
      }
      writeFile(abs, `${text.slice(0, span[0])}${version}${text.slice(span[1])}`);
    } else {
      writeFile(abs, `${version}\n`);
    }
    if (!written.includes(location.file)) written.push(location.file);
  }
  return written;
}
