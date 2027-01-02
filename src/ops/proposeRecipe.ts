import { serializeRecipe } from '../recipes/enrich.js';
import { applyPantry, parsePantry } from '../recipes/pantry.js';
import { lintRecipe } from '../recipes/lint.js';
import { ingredientsHash, parseRecipe, splitFrontmatter } from '../recipes/parse.js';
import { recipesRepoWriter } from '../recipes/githubWrite.js';
import { audited } from './audit.js';
import { OpError, type Actor, type Deps, type ProposeRecipeResult } from './types.js';
import { CATEGORY_DIR, CATEGORY_FIELDS, type RecipeIssue, type RecipeTyp } from '../types.js';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function failure(issues: RecipeIssue[]): ProposeRecipeResult {
  return { ok: false, issues, prUrl: null, branch: null, path: null };
}

/** Names on the pantry list now. A list that cannot be read must not stop the recipe; it only keeps its own marks. */
async function pantryNow(deps: Deps): Promise<string[]> {
  try {
    return parsePantry((await deps.recipes.pantry?.()) ?? '');
  } catch (err) {
    console.warn('pantry list not read:', err instanceof Error ? err.message : err);
    return [];
  }
}

export async function proposeRecipe(
  deps: Deps,
  args: { markdown: string; slug: string; category: RecipeTyp; stav: 'novinka' | 'overeno'; actor: Actor },
): Promise<ProposeRecipeResult> {
  const { slug, category, stav, actor } = args;
  return audited(deps, actor, 'propose_recipe', { slug, stav }, async () => {
    if (!SLUG_RE.test(slug) || slug.length > 80) {
      return failure([{ slug, level: 'error', message: 'invalid slug (use lowercase ASCII words joined by hyphens)' }]);
    }

    const { recipesDir, recipesRepo, githubToken } = deps.config;
    const path = `${recipesDir}/${CATEGORY_DIR[category]}/${slug}.md`;
    if (!path.startsWith(`${recipesDir}/`) || path.includes('..')) {
      throw new OpError('invalid', 'Invalid recipe path');
    }

    const fm = splitFrontmatter(args.markdown);
    if (fm.data === null) {
      return failure([{ slug, level: 'error', message: 'missing frontmatter' }]);
    }
    // The user decides whether the dish is new or already tried; the argument wins over the markdown.
    const data: Record<string, unknown> = { ...fm.data, stav };
    // Same rule as enrich: a hash only makes sense next to a nakup list the category allows.
    const nakupAllowed = [...CATEGORY_FIELDS[category].required, ...CATEGORY_FIELDS[category].optional].includes('nakup');
    const pantry = nakupAllowed && Array.isArray(data.nakup) && data.nakup.length > 0 ? await pantryNow(deps) : [];
    if (nakupAllowed && Array.isArray(data.nakup) && data.nakup.length > 0) {
      data.nakup = applyPantry(data.nakup, pantry);
      data.nakup_hash = ingredientsHash(fm.body);
    } else if (nakupAllowed) delete data.nakup_hash;
    const normalized = serializeRecipe(data, fm.body, category);

    const issues = lintRecipe(path, normalized);
    if (issues.some((i) => i.level === 'error')) return failure(issues);
    const { title, nakup } = parseRecipe(path, normalized).recipe;

    // Slugs are unique across all category folders, not just within one.
    if ((await deps.recipes.get(slug)) !== null) throw new OpError('conflict', `Recipe ${slug} already exists`);

    const github = recipesRepoWriter({ recipesRepo, githubToken });
    if ((await github.fileSha(path)) !== null) throw new OpError('conflict', `Recipe ${slug} already exists`);
    const branch = await github.createBranch(`recept/${slug}`);
    await github.putFile({ path, content: normalized, message: `Add recipe: ${title}`, branch });
    const label = stav === 'overeno' ? 'ověřené jídlo' : 'novinka';
    const prUrl = await github.openPullRequest({
      title: `Nový recept: ${title}`,
      head: branch,
      body:
        `Recept navrhl Claude na žádost uživatele ${actor.id}. Po sloučení se objeví v jídelníčku jako ${label}.\n\n` +
        'Zkontrolujte prosím ingredience a nákupní seznam (nakup).',
    });

    const names = (spiz: boolean) => nakup.filter((n) => n.spiz === spiz).map((n) => n.dotaz);
    return {
      ok: true,
      issues: issues.filter((i) => i.level === 'warning'),
      prUrl,
      branch,
      path,
      ...(pantry.length > 0 ? { pantry: names(true), toBuy: names(false) } : {}),
    };
  });
}
