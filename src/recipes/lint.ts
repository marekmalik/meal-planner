import { REQUIRED_SECTIONS, frontmatterIssues } from './schema.js';
import { TITLE_RE, ingredientsHash, parseRecipe, sectionLines, splitFrontmatter } from './parse.js';
import type { RecipeIssue } from '../types.js';

const IMAGE_RE = /!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g;

/** Field name a parser issue refers to, so the schema does not report the same field twice. */
function parserIssueField(message: string): string | null {
  const m = /^invalid value for (\w+):/.exec(message) ?? /^invalid (\w+):/.exec(message) ?? /^(\w+)\[\d+\]:/.exec(message);
  return m ? m[1]! : null;
}

export function lintRecipe(path: string, raw: string): RecipeIssue[] {
  const { recipe, issues: parserIssues } = parseRecipe(path, raw);
  const slug = recipe.slug;
  const issues: RecipeIssue[] = [...parserIssues];
  const error = (message: string) => issues.push({ slug, level: 'error', message });
  const warning = (message: string) => issues.push({ slug, level: 'warning', message });

  const { data, body } = splitFrontmatter(raw);
  const lines = body.replace(/\r\n/g, '\n').split('\n');

  // Without a category the parser already reported the misplaced file, so the schema is skipped.
  if (data !== null && recipe.typ !== null) {
    const reported = new Set(parserIssues.map((i) => parserIssueField(i.message)).filter((f): f is string => f !== null));
    // The parser already reports a typ key; the strict schema would flag it again.
    reported.add('typ');
    for (const issue of frontmatterIssues(recipe.typ, data)) {
      if (issue.field !== null && reported.has(issue.field)) continue;
      error(issue.message);
    }
  }

  if (!lines.some((l) => TITLE_RE.test(l))) error('missing # title');

  const positions = REQUIRED_SECTIONS.map((name) => lines.findIndex((l) => l.startsWith(name)));
  REQUIRED_SECTIONS.forEach((name, i) => {
    if (positions[i] === -1) error(`missing section ${name}`);
  });
  const found = positions.filter((p) => p !== -1);
  if (found.some((p, i) => i > 0 && p < found[i - 1]!)) {
    error('sections out of order (expected Ingredience, Příprava před vařením, Postup)');
  }

  const prep = sectionLines(body, '### Příprava před vařením');
  if (prep && prep.some((l) => /^\s*-\s+/.test(l) && !/^\s*-\s+\[[ x]\]/.test(l))) {
    warning('preparation items must be checkboxes');
  }

  const postup = sectionLines(body, '### Postup');
  if (postup && !postup.some((l) => /^\d+\.\s/.test(l))) error('Postup must be an ordered list');

  const forbidden: [string, (l: string) => boolean][] = [
    ['horizontal rule', (l) => l === '---' || l === '***' || l === '___'],
    ['code block', (l) => /^\s*```/.test(l)],
    ['table', (l) => /^\|.*\|\s*$/.test(l)],
  ];
  for (const [element, test] of forbidden) {
    if (lines.some(test)) warning(`${element} not allowed in recipe body`);
  }

  const misplacedImage = lines.some((l) =>
    [...l.matchAll(IMAGE_RE)].some(([, p]) => !/^[a-z][a-z0-9+.-]*:/i.test(p!) && !p!.startsWith('/') && !p!.startsWith('../_img/')),
  );
  if (misplacedImage) warning('images belong in ../_img/');

  const hash = data?.nakup_hash;
  const nakup = data?.nakup;
  if (typeof hash === 'string') {
    if (hash !== ingredientsHash(body)) warning('ingredients changed since the last mp enrich');
  } else if (Array.isArray(nakup) && nakup.length > 0) {
    warning('missing nakup_hash (run mp enrich)');
  }

  return issues;
}

export function lintAll(files: { path: string; raw: string }[]): RecipeIssue[] {
  return files.flatMap((f) => lintRecipe(f.path, f.raw));
}
