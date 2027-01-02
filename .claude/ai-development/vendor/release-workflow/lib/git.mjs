/**
 * git — the one way this plugin shells out to git.
 *
 * Every caller wants the same four things: run from a given directory, never inherit stdin, never
 * hang on a slow filesystem, and never throw. Two flavours exist because two callers disagree on
 * what failure should look like: most code wants `''` so a missing branch reads as "no branch",
 * while anything parsing `-z` output needs `null` to tell "git failed" from "nothing is dirty".
 */
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

const DEFAULTS = { timeout: 4000, maxBuffer: 400_000 };

/** Trimmed stdout, or `''` on any failure. */
export function git(cwd, args, opts = {}) {
  const out = gitOrNull(cwd, args, opts);
  return out === null ? '' : out.trim();
}

/** Untrimmed stdout, or `null` on any failure — for `-z` output, where trimming and '' are both wrong. */
export function gitOrNull(cwd, args, opts = {}) {
  const { timeout, maxBuffer } = { ...DEFAULTS, ...opts };
  try {
    // core.quotepath=false: otherwise git octal-escapes non-ASCII paths ("foo/b\303\251.md") and
    // classifyPath's globs report an ordinary path as unclassified.
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      timeout,
      maxBuffer,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

/**
 * The repository's top-level directory as a real path, or `null` outside a repo.
 *
 * Realpath because the journal and `git status` must agree on a prefix: on macOS `/var` is a link
 * to `/private/var`, so a repo under a temp dir reports one prefix and a naive join the other.
 */
export function repoRoot(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  try {
    return realpathSync(top);
  } catch {
    return top;
  }
}
