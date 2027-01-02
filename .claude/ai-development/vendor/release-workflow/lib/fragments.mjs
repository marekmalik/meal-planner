/**
 * Changelog fragments — the parser, the reader and the bump they justify.
 *
 * A fragment is one small Markdown file with `type` and an optional `breaking` in its
 * frontmatter, written the moment a change lands. This module is the only thing that reads them,
 * so the gate that asks for one, the status report and the release that assembles them can never
 * disagree about what a fragment says or what version it implies.
 *
 * It never decides a MAJOR bump from anything but a fragment saying so, and never counts a
 * fragment that failed to parse: `bumpFor` always returns its `basis` alongside the bump, naming
 * the evidence in plain English so a reader can refuse it.
 */

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { parseSemver } from './semver.mjs';

/** The six categories, in the order a changelog section lists them. */
export const TYPES = ['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'];

const VALID_TYPES = new Set(TYPES);

// Every message carries the literal token `<file>`, filled in by readFragments once it knows
// which fragment produced it. Kept as plain sentences, not codes — each names what a reader of
// the assembled changelog loses if the fragment ships broken as written.
const NO_FRONTMATTER =
  '`<file>` has no frontmatter. Without a category nothing can sort it into a version section, ' +
  'so it would be assembled into the changelog as an orphan or dropped — and a dropped entry ' +
  'looks exactly like a change nobody made.';

const MISSING_TYPE =
  '`<file>` has no `type`. The six categories are what decide the version bump; without one ' +
  "the release has to guess, and a guessed bump is a promise about other people's files made " +
  'by nobody.';

function unknownTypeError(value) {
  return (
    `\`<file>\` has \`type: ${value}\`, which is not one of added, changed, deprecated, ` +
    'removed, fixed, security. The set is closed on purpose — a seventh category is one ' +
    'nobody can map to a version bump.'
  );
}

const EMPTY_BODY =
  '`<file>` has a category and no body. That tells a reader something changed and never what, ' +
  'which is worse than no entry — it looks like the record was kept.';

function unknownKeyError(key) {
  return (
    `\`<file>\` carries \`${key}\` in its frontmatter, which nothing reads. A key that looks ` +
    'meaningful and does nothing is how a fragment ends up silently not saying what its ' +
    'author thought it said.'
  );
}

function badBreakingError(type) {
  return (
    `\`<file>\` marks \`breaking\` on \`type: ${type}\`. Only \`changed\` can be breaking — ` +
    '`removed` is already a major on its own, and a break that fixes something is a `changed`.'
  );
}

function stripQuotes(value) {
  const t = value.trim();
  if (t.length >= 2 && ((t[0] === '"' && t.endsWith('"')) || (t[0] === "'" && t.endsWith("'")))) {
    return t.slice(1, -1);
  }
  return t;
}

/** Parses one fragment file's text into `{ type, breaking, body, errors }`. Takes no file name
 *  — the `<file>` token in each error is filled in by the caller, so this stays a pure parse. */
export function parseFragment(text) {
  const raw = typeof text === 'string' ? text : '';
  const lines = raw.split('\n');

  let i = 0;
  while (i < lines.length && lines[i].trim() === '') i++; // leading blank lines are tolerated

  if (lines[i]?.trim() !== '---') {
    return { type: null, breaking: false, body: raw.trim(), errors: [NO_FRONTMATTER] };
  }
  i++;

  const fmLines = [];
  let closed = false;
  for (; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      closed = true;
      i++;
      break;
    }
    fmLines.push(lines[i]);
  }
  if (!closed) {
    return { type: null, breaking: false, body: raw.trim(), errors: [NO_FRONTMATTER] };
  }

  const body = lines.slice(i).join('\n').trim();
  const errors = [];

  let typeValue = null;
  let breakingValue = null;
  for (const line of fmLines) {
    if (!line.trim()) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key === 'type') typeValue = stripQuotes(value);
    else if (key === 'breaking') breakingValue = stripQuotes(value);
    else errors.push(unknownKeyError(key));
  }

  let type = null;
  if (typeValue === null) {
    errors.push(MISSING_TYPE);
  } else if (!VALID_TYPES.has(typeValue.toLowerCase())) {
    errors.push(unknownTypeError(typeValue));
  } else {
    type = typeValue.toLowerCase();
  }

  const breaking = breakingValue !== null && breakingValue.toLowerCase() === 'true';

  if (breaking && type !== null && type !== 'changed') errors.push(badBreakingError(type));
  if (type !== null && body === '') errors.push(EMPTY_BODY);

  return { type, breaking, body, errors };
}

/** Reads every `*.md` fragment for a unit, oldest-filename-first. A missing fragments directory
 *  returns `[]` — a unit with nothing queued to release is a normal state, not a fault. */
export function readFragments(root, unitDef) {
  const fragmentsDir = unitDef?.fragmentsDir ?? unitDef?.fragments;
  if (!fragmentsDir) return [];
  const dir = path.join(root, fragmentsDir);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = entries
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .filter((name) => name.endsWith('.md') && name !== 'README.md' && !name.startsWith('.'))
    .sort();

  return names.map((name) => {
    const file = `${fragmentsDir}/${name}`;
    const text = readFileSync(path.join(dir, name), 'utf8');
    const parsed = parseFragment(text);
    return {
      file,
      type: parsed.type,
      breaking: parsed.breaking,
      body: parsed.body,
      errors: parsed.errors.map((e) => e.replaceAll('<file>', file)),
    };
  });
}

const BUMP_RANK = { patch: 1, minor: 2, major: 3 };

function bumpForType(type, breaking, major0) {
  if (type === 'removed') return major0 ? 'minor' : 'major';
  if (type === 'changed') return !major0 && breaking ? 'major' : 'minor';
  if (type === 'added' || type === 'deprecated') return 'minor';
  if (type === 'fixed' || type === 'security') return 'patch';
  return null;
}

/** The bump a set of fragments justifies, and the plain-English evidence it rests on. Only
 *  error-free fragments count — a fragment that failed to parse says nothing trustworthy about
 *  the release. */
export function bumpFor(version, fragments) {
  const parsed = parseSemver(version);
  const major0 = Boolean(parsed) && parsed.major === 0;
  const valid = (fragments ?? []).filter((f) => f.errors.length === 0);
  if (!valid.length) return { bump: null, basis: 'no fragments' };

  if (valid.length === 1) {
    const f = valid[0];
    return { bump: bumpForType(f.type, f.breaking, major0), basis: `\`${f.type}\` in ${f.file}` };
  }

  const counts = {};
  let bestBump = null;
  let bestType = null;
  for (const type of TYPES) {
    const inType = valid.filter((f) => f.type === type);
    if (!inType.length) continue;
    counts[type] = inType.length;
    const typeBump = inType.reduce((acc, f) => {
      const b = bumpForType(f.type, f.breaking, major0);
      return acc === null || BUMP_RANK[b] > BUMP_RANK[acc] ? b : acc;
    }, null);
    if (bestBump === null || BUMP_RANK[typeBump] > BUMP_RANK[bestBump]) {
      bestBump = typeBump;
      bestType = type;
    }
  }
  const parts = TYPES.filter((t) => counts[t]).map((t) => `${counts[t]} \`${t}\``);
  return { bump: bestBump, basis: `${parts.join(', ')} — the highest is \`${bestType}\`` };
}
