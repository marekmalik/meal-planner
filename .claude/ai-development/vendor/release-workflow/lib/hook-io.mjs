/**
 * hook-io — the wire between Claude Code and a hook in this plugin.
 *
 * Reading stdin, shaping a PreToolUse decision and choosing an exit code are the same three
 * lines in every hook; getting one of them wrong is a hook that blocks a session it meant to
 * let through. They live here once so each hook file is only its `decide` function.
 *
 * The contract every hook implements: `async (payload, deps = {}) => { exitCode, message?,
 * json? }`. Exit 0 proceeds, 2 blocks with `message` on stderr for the assistant to read.
 * A hook must never fail closed on its own bug, so any throw exits 0 silently.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Streams and exit function a hook uses; injected whole in tests, defaulted to process. */
const BASE_IO = {
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  exit: process.exit,
};

/**
 * The hook payload Claude Code writes to stdin, or null when it is absent or not JSON.
 * @param {AsyncIterable<string|Buffer>} stream
 * @returns {Promise<object|null>}
 */
export async function readPayload(stream = process.stdin) {
  try {
    let raw = '';
    for await (const chunk of stream) raw += chunk;
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** Last lines of a command's output — enough to name the failure, not a wall of text. */
export function tail(text, lines = 30) {
  return String(text ?? '')
    .split('\n')
    .filter((line, index, all) => line !== '' || index !== all.length - 1)
    .slice(-lines)
    .join('\n');
}

/**
 * A PreToolUse verdict: 'allow', 'deny' or 'ask'. The reason is shown to the human on an ask
 * and read by the assistant on a deny, so it names the rule, never just the refusal.
 */
export function preToolDecision(kind, reason) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: kind,
      permissionDecisionReason: reason,
    },
  };
}

/** A PreToolUse note that decides nothing: context the assistant sees before the tool runs. */
export function preToolContext(text) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: text,
    },
  };
}

/** Is this module the entry point, rather than an import from a test? */
export function isMain(importMetaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  // Node resolves symlinks for import.meta.url and leaves argv[1] as typed. Compared raw, a script
  // run through a symlinked directory (/tmp on macOS, a linked plugin cache) is never the main
  // module and silently does nothing, so both sides are resolved first.
  const real = (file) => {
    try {
      return realpathSync(file);
    } catch {
      return path.resolve(file);
    }
  };
  try {
    return real(fileURLToPath(importMetaUrl)) === real(argv1);
  } catch {
    return false;
  }
}

/**
 * Run one hook end to end: read the payload, ask `decide`, emit whatever it returned.
 * `json` goes to stdout (Claude Code parses it), `message` to stderr (the assistant reads it).
 * @param {(payload: object|null) => Promise<{exitCode?: number, message?: string, json?: object}>} decide
 * @param {{stdin?: AsyncIterable, stdout?: {write: Function}, stderr?: {write: Function}, exit?: Function}} io
 */
export async function runHook(decide, io = {}) {
  const { stdin, stdout, stderr, exit } = { ...BASE_IO, ...io };
  try {
    const payload = await readPayload(stdin);
    const result = (await decide(payload)) ?? {};
    if (result.json) stdout.write(JSON.stringify(result.json));
    if (result.message) stderr.write(`${result.message}\n`);
    return exit(result.exitCode ?? 0);
  } catch {
    return exit(0);
  }
}
