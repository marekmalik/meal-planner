import { parsePantry } from '../recipes/pantry.js';
import { buildCart, candidatesFor, ingredientKey, mergeItems, rulesSuggestion, searchQueries, summarize } from '../rohlik/matching.js';
import {
  DEFAULT_CATEGORY,
  type ActionTarget, type CartLine, type CartResult, type NakupItem, type Plan, type RohlikCart, type RohlikClient, type RohlikProduct,
} from '../types.js';
import { audited } from './audit.js';
import { activeWeek, currentItems, itemsForTarget, recipesBySlug, todayPrague, upcomingPlans } from './common.js';
import {
  OpError, type Actor, type AddProductsItem, type AddProductsResult, type CartCandidateItem, type CartCandidatesArgs, type CartCandidatesView, type Deps, type ShoppingLine,
} from './types.js';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The pantry list as it is now: GitHub marks the recipes by it only after a while. Empty when there is none or it cannot be read. */
async function pantryKeys(deps: Deps): Promise<Set<string>> {
  try {
    const raw = await deps.recipes.pantry?.();
    return raw === null || raw === undefined ? new Set() : new Set(parsePantry(raw).map(ingredientKey));
  } catch (err) {
    console.error('cart: pantry list failed:', errorMessage(err));
    return new Set();
  }
}

/** Best effort: the shopping is done, so a failed record must not fail it. */
async function recordBought(deps: Deps, items: { query: string; productId: number; productName: string }[]): Promise<void> {
  if (items.length === 0) return;
  try {
    await deps.repo.recordBought(items);
  } catch (err) {
    console.error('cart: bought items not recorded:', errorMessage(err));
  }
}

/** Recipe nakup entries for the plan items the target covers. */
export async function planEntries(
  deps: Deps,
  plan: Plan,
  target: ActionTarget,
): Promise<{ item: NakupItem; recipeSlug: string }[]> {
  const items = itemsForTarget(currentItems(plan), target);
  if (items.length === 0 && target !== 'all') throw new OpError('invalid', `${target} is not a cooking day in this plan`);

  const bySlug = await recipesBySlug(deps);
  const pantry = await pantryKeys(deps);
  const entries: { item: NakupItem; recipeSlug: string }[] = [];
  let skipped = 0;
  for (const it of items) {
    const recipe = bySlug.get(it.recipeSlug);
    if (!recipe) throw new OpError('not_found', `Recipe ${it.recipeSlug} not found`);
    if (recipe.nakup.length === 0) {
      // Only main dishes have to carry a shopping list.
      if (items.length > 1 && recipe.typ !== DEFAULT_CATEGORY) {
        skipped++;
        continue;
      }
      throw new OpError('invalid', `Recipe ${recipe.slug} has no nakup list (run mp enrich)`);
    }
    for (const n of recipe.nakup) {
      const item = !n.spiz && pantry.has(ingredientKey(n.dotaz)) ? { ...n, spiz: true } : n;
      entries.push({ item, recipeSlug: recipe.slug });
    }
  }
  if (skipped > 0 && skipped === items.length) throw new OpError('invalid', 'None of these recipes has a nakup list');
  return entries;
}

/** Which plan a request is about: one email's own plan, a week, or by default the current one. */
interface PlanRef {
  planId?: string;
  weekStart?: string;
}

/** With a few meals at a time, "everything" is the newest email that still has a meal ahead; the earlier ones are already bought. */
async function newestPart(deps: Deps): Promise<Plan | undefined> {
  if ((await deps.repo.getSettings()).mealsPerEmail === null) return undefined;
  const today = todayPrague(deps);
  const first = (p: Plan): string => currentItems(p)[0]?.date ?? '';
  return (await upcomingPlans(deps))
    .filter((p) => p.status === 'sent' && currentItems(p).some((i) => i.date >= today))
    .sort((a, b) => first(a).localeCompare(first(b)))
    .at(-1);
}

export async function sentPlan(deps: Deps, { planId, weekStart }: PlanRef, target?: ActionTarget): Promise<Plan> {
  if (planId !== undefined) {
    const own = await deps.repo.getPlan(planId);
    if (!own || own.status !== 'sent') throw new OpError('no_plan', `No sent plan ${planId}`);
    return own;
  }
  if (weekStart === undefined && target === 'all') {
    const newest = await newestPart(deps);
    if (newest) return newest;
  }
  const ws = weekStart ?? (await activeWeek(deps, target));
  const plan = await deps.repo.getPlanByWeek(ws);
  if (!plan || plan.status !== 'sent') throw new OpError('no_plan', `No sent plan for week ${ws}`);
  return plan;
}

/** Pantry staples (`spiz`) of the target's recipes, deduplicated by query, in recipe order. */
export async function pantryItems(deps: Deps, { target, ...ref }: { target: ActionTarget } & PlanRef): Promise<string[]> {
  const entries = await planEntries(deps, await sentPlan(deps, ref, target), target);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    const key = ingredientKey(e.item.dotaz);
    if (!e.item.spiz || seen.has(key)) continue;
    seen.add(key);
    out.push(e.item.dotaz);
  }
  return out;
}

export async function addToCart(
  deps: Deps,
  { target, actor, ...ref }: { target: ActionTarget; actor: Actor } & PlanRef,
): Promise<CartResult> {
  return audited(deps, actor, 'add_to_cart', { target, ...ref }, async () => {
    const entries = await planEntries(deps, await sentPlan(deps, ref, target), target);
    const lines = await fillCart(deps, entries);
    return { lines, ...summarize(lines) };
  });
}

/** Adds one pantry staple the household ran out of; the query must be a `spiz` item of the target's recipes. */
export async function addPantryItem(
  deps: Deps,
  { target, dotaz, actor, ...ref }: { target: ActionTarget; dotaz: string; actor: Actor } & PlanRef,
): Promise<CartLine> {
  return audited(deps, actor, 'add_pantry_item', { target, ...ref, dotaz }, async () => {
    const entries = await planEntries(deps, await sentPlan(deps, ref, target), target);
    const wanted = dotaz.toLowerCase();
    const entry = entries.find((e) => e.item.spiz && e.item.dotaz.toLowerCase() === wanted);
    if (!entry) throw new OpError('not_found', `No pantry item "${dotaz}" in this plan`);
    const lines = await fillCart(deps, [{ item: { ...entry.item, spiz: false }, recipeSlug: entry.recipeSlug }]);
    return lines[0]!;
  });
}

async function fillCart(deps: Deps, entries: { item: NakupItem; recipeSlug: string }[]): Promise<CartLine[]> {
  let client: RohlikClient;
  try {
    client = await deps.rohlik();
  } catch (err) {
    throw new OpError('upstream', errorMessage(err));
  }
  try {
    const history = await client.purchasedProductIds();
    const prefs = await deps.repo.getProductPrefs([...new Set(entries.map((e) => e.item.dotaz.toLowerCase()))]);
    const lines = await buildCart(entries, { search: (q) => client.search(q), history, prefs, picker: deps.picker });
    const added = lines.filter((l) => l.status === 'added' && l.product !== null);
    const toAdd = added.map((l) => ({ productId: l.product!.productId, quantity: l.quantity }));
    try {
      await client.addToCart(toAdd);
    } catch (err) {
      const note = errorMessage(err);
      for (const l of added) {
        l.status = 'add_failed';
        l.note = note;
      }
    }
    for (const l of lines) {
      if (l.status === 'added' && l.product) {
        await deps.repo.setProductPref(l.item.dotaz.toLowerCase(), l.product.productId, l.product.productName);
      }
    }
    await recordBought(
      deps,
      lines.flatMap((l) =>
        l.status === 'added' && l.product
          ? [{ query: l.item.dotaz, productId: l.product.productId, productName: l.product.productName }]
          : [],
      ),
    );
    return lines;
  } finally {
    await client.close();
  }
}

async function connectRohlik(deps: Deps): Promise<RohlikClient> {
  try {
    return await deps.rohlik();
  } catch (err) {
    throw new OpError('upstream', errorMessage(err));
  }
}

type Entry = { item: NakupItem; recipeSlug: string };

const MAX_RECIPES = 5;
const MAX_LINES = 40;

async function recipeEntries(deps: Deps, slugs: string[]): Promise<Entry[]> {
  if (slugs.length > MAX_RECIPES) throw new OpError('invalid', `At most ${MAX_RECIPES} recipes`);
  const entries: Entry[] = [];
  for (const slug of slugs) {
    const recipe = await deps.recipes.get(slug);
    if (!recipe) throw new OpError('not_found', `Unknown recipe ${slug}`);
    if (recipe.nakup.length === 0) {
      throw new OpError(
        'invalid',
        `Recipe ${slug} has no shopping list; read it with get_recipe and pass its ingredients as items`,
      );
    }
    for (const item of recipe.nakup) entries.push({ item, recipeSlug: recipe.slug });
  }
  return entries;
}

function lineEntries(lines: ShoppingLine[]): Entry[] {
  if (lines.length > MAX_LINES) throw new OpError('invalid', `At most ${MAX_LINES} items`);
  return lines.map((l) => {
    const query = typeof l.query === 'string' ? l.query.trim() : '';
    if (query === '' || query.length > 200) throw new OpError('invalid', 'Each item needs a query of at most 200 characters');
    if (l.amount !== undefined && !(Number.isFinite(l.amount) && l.amount > 0)) {
      throw new OpError('invalid', `Invalid amount for ${query}`);
    }
    const item: NakupItem = {
      raw: query,
      dotaz: query,
      mnozstvi: l.amount ?? null,
      jednotka: l.amount !== undefined ? (l.unit ?? null) : null,
      bio: true,
      spiz: false,
    };
    return { item, recipeSlug: '' };
  });
}

/**
 * Shopping-list items with their Rohlík candidates and the rules' suggestion, for Claude to choose from.
 * The recipes and items sources are one-off shopping: they read nothing from and write nothing to the plan.
 */
export async function cartCandidates(deps: Deps, args: CartCandidatesArgs): Promise<CartCandidatesView> {
  const { target, weekStart, includePantry = false, recipes, items } = args;
  const sources = [target !== undefined, recipes !== undefined, items !== undefined].filter(Boolean).length;
  if (sources !== 1) throw new OpError('invalid', 'Pass exactly one of target, recipes or items');

  if (target !== undefined) {
    const plan = await sentPlan(deps, { weekStart }, target);
    const entries = await planEntries(deps, plan, target);
    const view = await candidatesForEntries(deps, entries, includePantry);
    return { source: 'plan', weekStart: plan.weekStart, target, ...view };
  }
  if (recipes !== undefined) {
    if (recipes.length === 0) throw new OpError('invalid', 'recipes must not be empty');
    const view = await candidatesForEntries(deps, await recipeEntries(deps, recipes), includePantry);
    return { source: 'recipes', weekStart: null, target: null, ...view };
  }
  if (items!.length === 0) throw new OpError('invalid', 'items must not be empty');
  const view = await candidatesForEntries(deps, lineEntries(items!), includePantry);
  return { source: 'items', weekStart: null, target: null, ...view };
}

async function candidatesForEntries(
  deps: Deps,
  entries: Entry[],
  includePantry: boolean,
): Promise<{ items: CartCandidateItem[]; pantryNotSearched: string[] }> {
  const merged = mergeItems(entries);
  const pantryNotSearched = includePantry ? [] : [...new Set(merged.filter((e) => e.item.spiz).map((e) => e.item.dotaz))];
  const selected: { entry: Entry; index: number; pantry: boolean }[] = [];
  merged.forEach((e, index) => {
    if (!e.item.spiz) selected.push({ entry: e, index, pantry: false });
    else if (includePantry) selected.push({ entry: { item: { ...e.item, spiz: false }, recipeSlug: e.recipeSlug }, index, pantry: true });
  });

  const client = await connectRohlik(deps);
  try {
    const queries = [...new Set(selected.flatMap((s) => searchQueries(s.entry.item)))];
    const results = queries.length > 0 ? await client.search(queries) : new Map<string, RohlikProduct[]>();
    const history = await client.purchasedProductIds();
    const prefs = await deps.repo.getProductPrefs([...new Set(selected.map((s) => s.entry.item.dotaz.toLowerCase()))]);

    const items = selected.map(({ entry: { item, recipeSlug }, index, pantry }): CartCandidateItem => {
      const ctx = { history, preferred: prefs.get(item.dotaz.toLowerCase()) };
      const searchFailed = !searchQueries(item).some((q) => results.has(q));
      return {
        key: String(index),
        recipeSlug,
        query: item.dotaz,
        amount: item.mnozstvi,
        unit: item.jednotka,
        preferBio: item.bio,
        pantry,
        searchFailed,
        candidates: searchFailed ? [] : candidatesFor(item, results, ctx),
        suggestion: rulesSuggestion(item, results, ctx),
      };
    });
    return { items, pantryNotSearched };
  } finally {
    await client.close();
  }
}

const isText = (s: unknown): boolean => typeof s === 'string' && s.trim() !== '' && s.length <= 200;

/** Adds exactly the products Claude chose and remembers each choice for the query. */
export async function addProducts(
  deps: Deps,
  { items, actor, remember = true }: { items: AddProductsItem[]; actor: Actor; remember?: boolean },
): Promise<AddProductsResult> {
  return audited(deps, actor, 'add_products', { items, remember }, async () => {
    if (!Array.isArray(items) || items.length < 1 || items.length > 40) {
      throw new OpError('invalid', 'items must contain 1–40 products');
    }
    for (const it of items) {
      if (!Number.isInteger(it.productId) || it.productId <= 0) {
        throw new OpError('invalid', `invalid productId ${it.productId}`);
      }
      if (!Number.isInteger(it.quantity) || it.quantity < 1 || it.quantity > 10) {
        throw new OpError('invalid', `quantity must be an integer 1–10 (product ${it.productId})`);
      }
      if (!isText(it.query) || !isText(it.productName)) {
        throw new OpError('invalid', `query and productName must be non-empty, at most 200 characters (product ${it.productId})`);
      }
    }

    const client = await connectRohlik(deps);
    try {
      try {
        await client.addToCart(items.map(({ productId, quantity }) => ({ productId, quantity })));
      } catch (err) {
        throw new OpError('upstream', errorMessage(err));
      }
      // One-off shopping outside the plan is not remembered as a choice.
      if (remember) {
        for (const it of items) {
          await deps.repo.setProductPref(it.query.toLowerCase(), it.productId, it.productName);
        }
      }
      await recordBought(deps, items.map(({ query, productId, productName }) => ({ query: query.trim(), productId, productName })));
      return { added: items };
    } finally {
      await client.close();
    }
  });
}

/** Current Rohlík cart contents (read-only). */
export async function getRohlikCart(deps: Deps): Promise<RohlikCart> {
  const client = await connectRohlik(deps);
  try {
    return await client.cart();
  } finally {
    await client.close();
  }
}
