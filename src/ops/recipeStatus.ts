import { recipesRepoWriter } from '../recipes/githubWrite.js';
import type { RecipeStav } from '../types.js';
import { audited } from './audit.js';
import { OpError, type Actor, type Deps, type SetRecipeStatusResult } from './types.js';

const STAV_CS: Record<RecipeStav, string> = { overeno: 'ověřeno', novinka: 'novinka', archiv: 'archiv' };

/** Rewrites only the stav line so the pull request diff shows exactly the status change. */
export function withStav(raw: string, stav: RecipeStav): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
  if (!m) throw new OpError('invalid', 'Recipe has no frontmatter');
  const fm = m[1]!;
  const next = /^stav:.*$/m.test(fm) ? fm.replace(/^stav:.*$/m, `stav: ${stav}`) : `stav: ${stav}\n${fm}`;
  return raw.slice(0, m.index) + raw.slice(m.index, m.index + m[0].length).replace(fm, next) + raw.slice(m.index + m[0].length);
}

/** Changes a recipe's status through a pull request; the rotation sees it once the PR is merged. */
export async function setRecipeStatus(
  deps: Deps,
  { slug, stav, actor }: { slug: string; stav: RecipeStav; actor: Actor },
): Promise<SetRecipeStatusResult> {
  return audited(deps, actor, 'set_recipe_status', { slug, stav }, async () => {
    const recipe = await deps.recipes.get(slug);
    if (!recipe) throw new OpError('not_found', `Unknown recipe ${slug}`);
    const base = { slug, title: recipe.title, from: recipe.stav, to: stav };
    if (recipe.stav === stav) return { ...base, changed: false, prUrl: null };

    const { recipesDir, recipesRepo, githubToken } = deps.config;
    if (!recipe.path.startsWith(`${recipesDir}/`) || recipe.path.includes('..')) {
      throw new OpError('invalid', 'Invalid recipe path');
    }
    const content = withStav(recipe.raw, stav);
    const github = recipesRepoWriter({ recipesRepo, githubToken });
    const fileSha = await github.fileSha(recipe.path);
    if (fileSha === null) throw new OpError('not_found', `Recipe ${slug} is not on main`);
    const branch = await github.createBranch(`stav/${slug}`);
    await github.putFile({
      path: recipe.path,
      content,
      message: `Set recipe status: ${recipe.title} -> ${stav}`,
      branch,
      fileSha,
    });
    const prUrl = await github.openPullRequest({
      title: `Stav receptu: ${recipe.title} → ${STAV_CS[stav]}`,
      head: branch,
      body: `Změnu stavu (${recipe.stav ? STAV_CS[recipe.stav] : 'bez stavu'} → ${STAV_CS[stav]}) požádal uživatel ${actor.id} přes Clauda. Platí po sloučení.`,
    });
    return { ...base, changed: true, prUrl };
  });
}
