/**
 * config — the single reading of `.claude/ai-development/release-workflow.json`.
 *
 * Every hook and script in this plugin runs from an unpredictable cwd and in a project it knows
 * nothing about. This module is the one answer to "which units exist, what paths belong to each,
 * where do the version, the changelog and the fragments live, and what is trunk called" — so no
 * other file carries a project value, and a project that never ran setup is a normal state every
 * caller can recognise (`present: false`) rather than a crash.
 *
 * Paths inside the config are relative to the project root, never to the config file, so a path
 * reads the same in the config as it does in a command typed at the root.
 *
 * Dependencies are injected ({ env, cwd, exists, readFile }) so tests never touch the real
 * filesystem or the real environment.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { matchGlob } from './glob.mjs';

/** File every hook and script reads, relative to the project root. Absent is normal; the hooks then stand down. */
export const CONFIG_FILENAME = '.claude/ai-development/release-workflow.json';

/** Mirrors templates/release-workflow.json's top level. Keep the two in step. */
export const DEFAULTS = Object.freeze({
  trunk: 'main',
  publishTo: '',
  units: {},
  published: [],
  meta: [],
  releaseBranches: [],
});

/** What every unit carries after normalisation, whatever the file said. */
export const UNIT_DEFAULTS = Object.freeze({
  paths: [],
  tagPrefix: '',
  changelog: '',
  fragments: '',
  version: [],
  gates: [],
  postRelease: [],
  githubRelease: false,
  publicSurface: '',
});

const BASE_DEPS = {
  env: process.env,
  cwd: process.cwd,
  exists: existsSync,
  readFile: (p) => readFileSync(p, 'utf8'),
};

/** Fill in the real filesystem and environment for whatever the caller left out. */
export function withDeps(deps = {}) {
  return { ...BASE_DEPS, ...deps };
}

/**
 * Absolute project root: CLAUDE_PROJECT_DIR when Claude Code set it, else the cwd.
 * `cwd` may be a function (process.cwd) or a plain string, which keeps tests terse.
 */
export function projectRoot(deps = {}) {
  const { env, cwd } = withDeps(deps);
  const fromEnv = env?.CLAUDE_PROJECT_DIR;
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return resolve(fromEnv);
  const here = typeof cwd === 'function' ? cwd() : cwd;
  return resolve(typeof here === 'string' && here.length > 0 ? here : '.');
}

/** A JSON object, as opposed to an array or null — the shape both the config and a unit must have. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

/** A configured list of paths or commands, with anything that is not a usable string dropped. */
function stringList(value) {
  return Array.isArray(value) ? value.filter(isNonEmptyString) : [];
}

/** `version` is the one list of objects; a malformed entry is dropped rather than reaching a writer. */
function objectList(value) {
  return Array.isArray(value) ? value.filter(isPlainObject) : [];
}

/**
 * One unit as every caller sees it: the defaults filled in, the lists guaranteed to be lists, and
 * `label` falling back to the unit's own name.
 */
function normaliseUnit(name, unit) {
  const normalised = { ...UNIT_DEFAULTS, ...(isPlainObject(unit) ? unit : {}) };
  normalised.label = isNonEmptyString(normalised.label) ? normalised.label : name;
  normalised.paths = stringList(normalised.paths);
  normalised.gates = stringList(normalised.gates);
  normalised.postRelease = stringList(normalised.postRelease);
  normalised.version = objectList(normalised.version);
  normalised.githubRelease = Boolean(normalised.githubRelease);
  // Git prints paths without a doubled slash, so a folder written as `.changes/` has to lose its own
  // before a fragment's path can be looked up in the history.
  if (isNonEmptyString(normalised.fragments)) normalised.fragments = normalised.fragments.replace(/\/+$/, '');
  normalised.publicSurface = typeof normalised.publicSurface === 'string' ? normalised.publicSurface : '';
  // fragmentsDir aliases fragments because the other modules read fragmentsDir; deriving it from
  // the normalised value keeps the two in agreement.
  normalised.fragmentsDir = normalised.fragments;
  return normalised;
}

/**
 * DEFAULTS merged with `<projectRoot>/<CONFIG_FILENAME>` when it parses, units normalised
 * (`label` defaults to the unit name, arrays to `[]`, `githubRelease` to false, `publicSurface`
 * to `''`, `fragmentsDir` aliasing `fragments`), `publishTo` emptied when it names the trunk, plus
 * `projectRoot`, `configPath`, `present` and an optional `error`. Never throws.
 * @returns {Record<string, any>}
 */
export function loadConfig(deps = {}) {
  const { exists, readFile } = withDeps(deps);
  const root = projectRoot(deps);
  const configPath = resolve(root, CONFIG_FILENAME);
  // Fresh containers rather than DEFAULTS' own: Object.freeze is shallow, so a caller sorting
  // config.published in place would otherwise reorder the defaults for the whole process.
  const config = {
    ...DEFAULTS,
    units: {},
    published: [],
    meta: [],
    releaseBranches: [],
    projectRoot: root,
    configPath,
    present: false,
  };
  let raw;
  try {
    if (!exists(configPath)) return config;
    config.present = true;
    raw = readFile(configPath);
  } catch (err) {
    config.error = `${CONFIG_FILENAME}: ${err.message}`;
    return config;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    config.error = `${CONFIG_FILENAME}: ${err.message}`;
    return config;
  }
  if (!isPlainObject(parsed)) {
    config.error = `${CONFIG_FILENAME}: not a JSON object`;
    return config;
  }
  // Unknown top-level keys are carried through untouched, so a config written for a later version
  // of the plugin loses nothing here. `$comment` is the one key that is documentation only.
  for (const [key, value] of Object.entries(parsed)) {
    if (key === '$comment' || value === undefined) continue;
    config[key] = value;
  }
  config.trunk = isNonEmptyString(parsed.trunk) ? parsed.trunk : DEFAULTS.trunk;
  // One branch cannot be both where work lands and what holds only released versions, so a
  // `publishTo` that names the trunk says the same as leaving it out.
  config.publishTo =
    isNonEmptyString(parsed.publishTo) && parsed.publishTo !== config.trunk ? parsed.publishTo : DEFAULTS.publishTo;
  config.published = stringList(parsed.published);
  config.meta = stringList(parsed.meta);
  config.releaseBranches = stringList(parsed.releaseBranches);
  if (parsed.units === undefined) {
    config.units = {};
  } else if (!isPlainObject(parsed.units)) {
    config.units = {};
    config.error = `${CONFIG_FILENAME}: "units" must be an object`;
  } else {
    const units = {};
    for (const [name, unit] of Object.entries(parsed.units)) units[name] = normaliseUnit(name, unit);
    config.units = units;
  }
  return config;
}

/** Unit names in declaration order. */
export function unitNames(config) {
  return isPlainObject(config?.units) ? Object.keys(config.units) : [];
}

/** A path with backslashes, a leading `./` and any trailing slashes taken off, for comparison. */
function normalisePath(value) {
  return String(value)
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
}

/** True when `path` is one of the units' fragments directories, or a file anywhere inside one. */
function inFragmentsDir(path, units) {
  for (const unit of Object.values(units)) {
    if (!isNonEmptyString(unit?.fragments)) continue;
    const dir = normalisePath(unit.fragments);
    if (dir.length === 0) continue;
    if (path === dir || path.startsWith(`${dir}/`)) return true;
  }
  return false;
}

/**
 * Route one repo-relative path, in this order: any unit's fragments directory, then `meta`, then
 * the units in declaration order, then `published`, else `unclassified`.
 * @returns {string} unit name | 'published' | 'meta' | 'unclassified'
 */
export function classifyPath(rel, config) {
  if (!isNonEmptyString(rel)) return 'unclassified';
  const path = rel.replace(/\\/g, '/').replace(/^\.\//, '');
  if (path.length === 0) return 'unclassified';
  const units = isPlainObject(config?.units) ? config.units : {};
  const meta = stringList(config?.meta);
  const published = stringList(config?.published);
  const matches = (patterns) => patterns.some((pattern) => matchGlob(pattern, path));
  // Fragments first, before any unit. A fragment records a change; it is never itself a change
  // that owes a fragment. A unit may keep its fragments inside its own `paths` (they sit beside
  // the changelog they will be assembled into), and without this the unit glob would claim them.
  if (inFragmentsDir(path, units)) return 'meta';
  // Then the rest of `meta`. It is checked before the units so that a unit asking for everything
  // (`"paths": ["**"]`, the single-unit shape) still leaves a `.plans/` note or a lockfile out of
  // what is shippable.
  if (matches(meta)) return 'meta';
  for (const [name, unit] of Object.entries(units)) {
    if (matches(stringList(unit?.paths))) return name;
  }
  if (matches(published)) return 'published';
  return 'unclassified';
}

/** A usable `pattern` location: it compiles multiline and captures the number as `version`. */
function isVersionPattern(pattern) {
  if (!pattern.includes('(?<version>')) return false;
  try {
    new RegExp(pattern, 'm');
    return true;
  } catch {
    return false;
  }
}

/** Sentences describing what is wrong with the config; `[]` when nothing is, or when it is absent. */
export function validateConfig(config) {
  // A mechanism that is not set up is not a violation: the absent config is release-state's one
  // anomaly to report, not a list of complaints about a file the project never wrote.
  if (!config?.present) return [];
  if (config.error) return [config.error];
  const sentences = [];
  const entries = isPlainObject(config.units) ? Object.entries(config.units) : [];
  if (entries.length === 0) {
    sentences.push('No units are configured — every release unit needs an entry under "units".');
  }
  for (const [name, unit] of entries) {
    if (stringList(unit?.paths).length === 0) {
      sentences.push(`Unit "${name}" has no "paths" — nothing can be routed to it.`);
    }
    if (!isNonEmptyString(unit?.tagPrefix)) {
      sentences.push(`Unit "${name}" has no "tagPrefix" — a release tag needs one.`);
    }
    if (!isNonEmptyString(unit?.changelog)) {
      sentences.push(`Unit "${name}" has no "changelog" — a release has nowhere to write its section.`);
    }
    if (!isNonEmptyString(unit?.fragments)) {
      sentences.push(`Unit "${name}" has no "fragments" directory — a change has nowhere to record itself.`);
    }
    const locations = objectList(unit?.version);
    if (locations.length === 0) {
      sentences.push(`Unit "${name}" has no "version" locations — nothing carries its number.`);
    }
    for (const location of locations) {
      const file = isNonEmptyString(location.file) ? location.file : '';
      const hasPointer = isNonEmptyString(location.pointer);
      const hasPattern = isNonEmptyString(location.pattern);
      const badFormat = location.format !== undefined && location.format !== 'plain';
      // Exactly one way of finding the number: a pointer into JSON, a whole file, or a pattern.
      const ways = [hasPointer, hasPattern, location.format === 'plain'].filter(Boolean).length;
      if (ways !== 1 || badFormat) {
        sentences.push(`Unit "${name}" version location "${file}" needs a "pointer", a "pattern" or "format": "plain".`);
      }
      if (hasPointer && !location.pointer.startsWith('/')) {
        sentences.push(`Unit "${name}" version pointer "${location.pointer}" must start with "/".`);
      }
      if (hasPattern && !isVersionPattern(location.pattern)) {
        sentences.push(`Unit "${name}" version location "${file}" pattern must be a regular expression with a named group "version".`);
      }
    }
  }
  const firstUse = new Map();
  for (const [name, unit] of entries) {
    const prefix = isNonEmptyString(unit?.tagPrefix) ? unit.tagPrefix : '';
    if (prefix.length === 0) continue;
    const first = firstUse.get(prefix);
    if (first === undefined) {
      firstUse.set(prefix, name);
      continue;
    }
    sentences.push(`Units "${first}" and "${name}" share the tag prefix "${prefix}" — a tag could belong to either.`);
  }
  return sentences;
}
