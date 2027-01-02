// Release gate for the database. A release runs its migrations while the previous version of the
// code may still be answering, so a migration must not drop or rename what that version uses.
// Compares the migrations added since the last release tag with the code at that tag.
//
// Usage: node scripts/check-migrations.mjs [<tag of the previous release>]
// A migration that is safe anyway says why on a line of its own:
//   -- safe for the released version: <reason>
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MIGRATIONS = 'supabase/migrations';
const CODE = ['api', 'src'];

const NAME = String.raw`(?:"?\w+"?\.)?"?(\w+)"?`;
const REMOVALS = [
  new RegExp(String.raw`\bdrop\s+(?:table|view|materialized\s+view|function|procedure|type|column)\s+(?:if\s+exists\s+)?${NAME}`, 'gi'),
  // The old name of a renamed column, and of a renamed table, view, type or function.
  new RegExp(String.raw`\brename\s+column\s+${NAME}\s+to\b`, 'gi'),
  new RegExp(String.raw`\brename\s+(?!column\b|constraint\b|to\b)${NAME}\s+to\b`, 'gi'),
  new RegExp(String.raw`\balter\s+(?:table|view|materialized\s+view|type|function)\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s*(?:\([^)]*\)\s*)?rename\s+to\b`, 'gi'),
];
const SAFE = /^\s*--\s*safe for the released version:\s*\S/im;

/** Names of tables, columns and functions that a migration takes away. */
export function removedNames(sql) {
  // Function bodies and comments may talk about dropping something without doing it.
  const code = sql.replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, ' ').replace(/--.*$/gm, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const names = REMOVALS.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[1]));
  return [...new Set(names)];
}

/** What each migration takes away although the released code still uses it. */
export function findConflicts(migrations, usedByRelease) {
  return migrations
    .filter(({ sql }) => !SAFE.test(sql))
    .map(({ file, sql }) => ({ file, names: removedNames(sql).filter(usedByRelease) }))
    .filter(({ names }) => names.length > 0);
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** `git grep` exits with 1 when nothing matches, which is an answer and not a failure. */
function usedAt(tag) {
  return (name) => {
    try {
      return git(['grep', '-lwF', '-e', name, tag, '--', ...CODE]) !== '';
    } catch (error) {
      if (error.status === 1) return false;
      throw error;
    }
  };
}

function main(tag = git(['describe', '--tags', '--abbrev=0', '--match', 'v*'])) {
  const files = git(['diff', '--name-only', '--diff-filter=AM', tag, '--', MIGRATIONS]).split('\n').filter((f) => f.endsWith('.sql'));
  const conflicts = findConflicts(files.map((file) => ({ file, sql: readFileSync(file, 'utf8') })), usedAt(tag));
  for (const { file, names } of conflicts) console.error(`${file} removes or renames ${names.join(', ')}, which ${tag} still uses.`);
  if (conflicts.length > 0) {
    console.error('Release the code that stops using it first, and the migration in the next release.');
    console.error('If it is safe anyway, say why in the migration: -- safe for the released version: <reason>');
    return 1;
  }
  console.log(`${files.length} new migrations since ${tag}, none removes what ${tag} uses.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv[2]);
