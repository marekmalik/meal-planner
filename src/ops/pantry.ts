import { recipesRepoWriter } from '../recipes/githubWrite.js';
import { pantryName, pantryPath, parsePantry } from '../recipes/pantry.js';
import { ingredientKey } from '../rohlik/matching.js';
import { audited } from './audit.js';
import { OpError, type Actor, type Deps, type PantryView, type UpdatePantryResult } from './types.js';

const MAX_ITEMS = 50;
const MAX_NAME = 60;

const NEW_LIST = '# Spíž\n\nSuroviny, které máme doma. Do košíku se nepřidávají.\n';

export async function getPantry(deps: Deps): Promise<PantryView> {
  const raw = (await deps.recipes.pantry?.()) ?? null;
  return { exists: raw !== null, items: raw === null ? [] : parsePantry(raw) };
}

function names(list: string[]): string[] {
  const seen = new Map<string, string>();
  for (const value of list) {
    const name = value.trim();
    if (name.length > MAX_NAME || name.includes('|') || /[\r\n]/.test(name) || pantryName(`- ${name}`) !== name) {
      throw new OpError('invalid', `Invalid ingredient name "${name.slice(0, MAX_NAME)}"`);
    }
    if (!seen.has(ingredientKey(name))) seen.set(ingredientKey(name), name);
  }
  return [...seen.values()];
}

/** What the recipes mark as pantry today: a new list starts with it, so that nothing starts to be bought by surprise. */
async function markedInRecipes(deps: Deps): Promise<string[]> {
  const found = new Map<string, string>();
  for (const recipe of await deps.recipes.list()) {
    for (const item of recipe.nakup) {
      const key = ingredientKey(item.dotaz);
      if (item.spiz && !found.has(key)) found.set(key, item.dotaz);
    }
  }
  return [...found.values()].sort((a, b) => a.localeCompare(b, 'cs'));
}

/** Changes the pantry list through a pull request; only the affected lines differ. */
export async function updatePantry(
  deps: Deps,
  args: { add?: string[]; remove?: string[]; actor: Actor },
): Promise<UpdatePantryResult> {
  const { actor } = args;
  return audited(deps, actor, 'update_pantry', { add: args.add, remove: args.remove }, async () => {
    const add = names(args.add ?? []);
    const remove = names(args.remove ?? []);
    if (add.length + remove.length === 0) throw new OpError('invalid', 'Give at least one ingredient to add or remove');
    if (add.length + remove.length > MAX_ITEMS) throw new OpError('invalid', `At most ${MAX_ITEMS} ingredients at once`);
    const removeKeys = new Set(remove.map(ingredientKey));
    if (add.some((n) => removeKeys.has(ingredientKey(n)))) throw new OpError('invalid', 'An ingredient cannot be both added and removed');

    const current = (await deps.recipes.pantry?.()) ?? null;
    const raw = current ?? `${NEW_LIST}\n${(await markedInRecipes(deps)).map((n) => `- ${n}\n`).join('')}`;
    const known = new Set(parsePantry(raw).map(ingredientKey));
    const added = add.filter((n) => !known.has(ingredientKey(n)));
    const removed = remove.filter((n) => known.has(ingredientKey(n)));
    const unchanged = [...add, ...remove].filter((n) => !added.includes(n) && !removed.includes(n));
    if (added.length + removed.length === 0) return { added, removed, unchanged, prUrl: null };

    const kept = raw
      .split('\n')
      .filter((line) => {
        const name = pantryName(line);
        return name === null || !removeKeys.has(ingredientKey(name));
      })
      .join('\n')
      .trimEnd();
    const endsWithItem = pantryName(kept.split('\n').at(-1)!) !== null;
    const content = `${[kept, ...(added.length > 0 && !endsWithItem ? [''] : []), ...added.map((n) => `- ${n}`)].join('\n')}\n`;
    if (parsePantry(content).length === 0) {
      throw new OpError('invalid', 'The list would be empty, and an empty list means that the recipes keep their own pantry marks');
    }

    const { recipesDir, recipesRepo, githubToken } = deps.config;
    const path = pantryPath(recipesDir);
    const github = recipesRepoWriter({ recipesRepo, githubToken });
    const fileSha = (await github.fileSha(path)) ?? undefined;
    const what = [
      ...(added.length > 0 ? [`přidat ${added.join(', ')}`] : []),
      ...(removed.length > 0 ? [`odebrat ${removed.join(', ')}`] : []),
    ].join('; ');
    const branch = await github.createBranch(`spiz/${ingredientKey((added[0] ?? removed[0])!).replace(/ /g, '-')}`);
    await github.putFile({ path, content, message: 'Update the pantry list', branch, fileSha });
    const prUrl = await github.openPullRequest({
      title: `Spíž: ${what}`.slice(0, 200),
      head: branch,
      body: `Změnu seznamu spíže požádal uživatel ${actor.id} přes Clauda (${what}). Platí po sloučení.`,
    });
    return { added, removed, unchanged, prUrl };
  });
}
