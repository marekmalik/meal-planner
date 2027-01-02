#!/usr/bin/env node
/**
 * rw-reminder — is a release due, in one word a workflow can branch on.
 *
 * A project that publishes from a second branch collects finished changes on its trunk, and nothing
 * about a quiet branch reminds anyone that they are there. A scheduled workflow runs this, reads
 * the word and keeps one issue true. Whether a release is due is `readReleaseState`'s answer; this
 * only says it, and writes the text of the issue.
 *
 * The text carries no day count and no date. The workflow comments when the text changes, so a
 * number that moves every day would turn one reminder into a daily notification.
 *
 * It is copied into projects together with the libraries it imports, so it may import only
 * `lib/config.mjs`, `lib/hook-io.mjs`, `lib/release-state.mjs` and Node built-ins.
 *
 * Usage: node rw-reminder.mjs [--root <dir>] [--body <file>]
 * Prints `due`, `waiting` or `none`. Exit 0 = read, 1 = bad usage.
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig } from './lib/config.mjs';
import { isMain } from './lib/hook-io.mjs';
import { readReleaseState } from './lib/release-state.mjs';

const BASE_DEPS = {
  env: process.env,
  log: (line) => console.log(line),
  stderr: (line) => process.stderr.write(`${line}\n`),
  writeFile: (file, text) => writeFileSync(file, text),
  loadConfig,
  readReleaseState,
};

const USAGE = 'usage: node rw-reminder.mjs [--root <dir>] [--body <file>]';

// The order of TYPES in lib/fragments.mjs, which is the source. It is repeated here because this
// script is copied into projects with a fixed set of libraries, and that one is not its to import.
const TYPE_ORDER = ['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'];

/** Why the release is due, keyed by `state.queue.reason`. */
const REASONS = {
  security: (trunk) => `A security fix is waiting on \`${trunk}\` and has not been released.`,
  quiet: (trunk) =>
    `Nothing new has landed on \`${trunk}\` for a week, and finished changes are waiting there.`,
  age: (trunk) => `The oldest change on \`${trunk}\` has been waiting for a month.`,
};

/** `--root` wins over the environment by becoming it, which is the only root every reader sees. */
function withRoot(deps, root) {
  if (root === undefined) return deps;
  return { ...deps, env: { ...deps.env, CLAUDE_PROJECT_DIR: resolve(root) } };
}

/** By category first, then by file name, so the same queue always gives the same text. */
function byTypeThenFile(a, b) {
  const order = TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type);
  if (order !== 0) return order;
  if (a.file === b.file) return 0;
  return a.file < b.file ? -1 : 1;
}

/** One fragment as one list item. A line break in its body would end the item early. */
function fragmentLine(fragment) {
  const body = fragment.body.replace(/\s+/g, ' ').trim();
  return `- ${body} (${fragment.type}${fragment.breaking ? ', breaking' : ''})`;
}

/** The unit's heading and list, or null when it has nothing that could be released. */
function unitSection(unit) {
  const fragments = unit.fragments.filter((f) => f.errors.length === 0).sort(byTypeThenFile);
  if (!unit.nextVersion || fragments.length === 0) return null;
  return `## ${unit.label} ${unit.version} → ${unit.nextVersion}\n\n${fragments.map(fragmentLine).join('\n')}`;
}

/**
 * The text of the reminder issue for a state whose release is due.
 * @param {Record<string, any>} state readReleaseState's return
 * @returns {string}
 */
export function reminderBody(state) {
  const sections = Object.values(state.units).map(unitSection).filter((section) => section !== null);
  const blocks = [
    REASONS[state.queue.reason](state.trunk),
    ...sections,
    `**What to do.** Try \`${state.trunk}\`, then ask Claude in this repository to "release it". ` +
      'Nothing is released until you ask.',
  ];
  return `${blocks.join('\n\n')}\n`;
}

/** A project without a separate released branch has nothing to be reminded of. */
function answerFor(state) {
  if (!state.publishTo) return 'none';
  if (state.queue.due) return 'due';
  return state.queue.fragments > 0 ? 'waiting' : 'none';
}

/** `--root` and `--body` take a value; anything else is a mistake, reported as null. */
function parseArgs(argv) {
  const flags = { help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help') {
      flags.help = true;
      continue;
    }
    if (arg !== '--root' && arg !== '--body') return null;
    const value = argv[i + 1];
    if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) return null;
    flags[arg.slice(2)] = value;
    i += 1;
  }
  return flags;
}

export function main(argv = [], deps = {}) {
  const all = { ...BASE_DEPS, ...deps };
  const flags = parseArgs(argv);
  if (flags === null) {
    all.stderr(USAGE);
    return 1;
  }
  if (flags.help) {
    all.log(USAGE);
    return 0;
  }

  const config = all.loadConfig(withRoot({ env: all.env }, flags.root));
  const state = all.readReleaseState(config.projectRoot, config);
  const answer = answerFor(state);
  if (answer === 'due' && flags.body !== undefined) all.writeFile(flags.body, reminderBody(state));
  all.log(answer);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
