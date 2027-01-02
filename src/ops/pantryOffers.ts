import { parsePantry } from '../recipes/pantry.js';
import { ingredientKey } from '../rohlik/matching.js';
import type { BoughtItem } from '../types.js';
import { addToPantryList, isPantryName } from './pantry.js';
import { OpError, type Actor, type Deps } from './types.js';

/** An ingredient nobody adds disappears after this many emails, until it is bought again. */
const MAX_EMAILS = 2;
const MAX_ITEMS = 6;
const MAX_JUDGED = 40;
const TIME_LIMIT_MS = 15_000;

/** An ingredient offered for the pantry list; `row` is its newest purchase. */
export interface PantryOffer {
  name: string;
  row: BoughtItem;
}

interface Candidate extends PantryOffer {
  key: string;
  productIds: number[];
  keeps: boolean | null;
}

function logged(what: string) {
  return (err: unknown): void => console.error(`pantry offers: ${what}:`, err instanceof Error ? err.message : err);
}

/** One candidate per ingredient in any word form, newest purchase first, without what is at home or was offered enough. */
function candidates(bought: BoughtItem[], atHome: Set<string>): Candidate[] {
  const byKey = new Map<string, Candidate>();
  for (const row of bought) {
    const key = ingredientKey(row.query);
    const known = byKey.get(key);
    if (known) {
      known.productIds.push(row.productId);
      known.keeps ??= row.keeps;
    } else {
      byKey.set(key, { key, name: row.query.trim(), row, productIds: [row.productId], keeps: row.keeps });
    }
  }
  return [...byKey.values()].filter(
    (c) => !atHome.has(c.key) && c.row.offers < MAX_EMAILS && c.row.inPantryAt === null && c.keeps !== false && isPantryName(c.name),
  );
}

async function deliveredProducts(deps: Deps): Promise<Set<number>> {
  const client = await deps.rohlik();
  try {
    return await client.purchasedProductIds();
  } finally {
    await client.close();
  }
}

async function prepare(deps: Deps): Promise<PantryOffer[]> {
  const judge = deps.pantryJudge;
  const list = judge ? parsePantry((await deps.recipes.pantry?.()) ?? '') : [];
  if (!judge || list.length === 0) return [];

  const open = candidates(await deps.repo.listBought(), new Set(list.map(ingredientKey)));
  if (open.length === 0) return [];
  const history = await deliveredProducts(deps);
  const delivered = open.filter((c) => c.productIds.some((id) => history.has(id)));

  const unjudged = delivered.filter((c) => c.keeps === null).slice(0, MAX_JUDGED);
  if (unjudged.length > 0) {
    try {
      const verdicts = await judge.judge(unjudged.map((c) => ({ key: c.key, ingredient: c.name, product: c.row.productName })));
      for (const c of unjudged) c.keeps = verdicts.get(c.key) ?? null;
      const judged = unjudged.filter((c) => c.keeps !== null);
      await Promise.all(judged.map((c) => deps.repo.updateBought(c.row.query, { keeps: c.keeps }).catch(logged('verdict not saved'))));
    } catch (err) {
      logged('AI failed')(err);
    }
  }
  return delivered.filter((c) => c.keeps === true).slice(0, MAX_ITEMS).map(({ name, row }) => ({ name, row }));
}

/** What the next email offers for the pantry list. Never throws and never holds the email up for long. */
export async function pantryOffers(deps: Deps, limitMs = TIME_LIMIT_MS): Promise<PantryOffer[]> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${limitMs} ms`)), limitMs);
  });
  try {
    return await Promise.race([prepare(deps), limit]);
  } catch (err) {
    logged('left out')(err);
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Counts the email that has just gone out. It must not throw, because a failed plan is sent again. */
export async function countOffers(deps: Deps, offers: PantryOffer[]): Promise<void> {
  await Promise.all(
    offers.map(({ row }) => deps.repo.updateBought(row.query, { offers: row.offers + 1 }).catch(logged('email not counted'))),
  );
}

type OfferState = { name: string; inPantry: boolean }[];

function stateOf(offered: string[], list: string[]): OfferState {
  const atHome = new Set(list.map(ingredientKey));
  return offered.map((name) => ({ name, inPantry: atHome.has(ingredientKey(name)) }));
}

/** The offered ingredients and whether they are on the pantry list now. */
export async function offerState(deps: Deps, offered: string[]): Promise<OfferState> {
  const raw = (await deps.recipes.pantry?.()) ?? null;
  if (raw === null) throw new OpError('not_found', 'The household has no pantry list');
  return stateOf(offered, parsePantry(raw));
}

/** Adds offered ingredients to the pantry list. One that is later taken off the list is offered again only after it is bought again. */
export async function acceptOffers(deps: Deps, args: { offered: string[]; add: string[]; actor: Actor }): Promise<OfferState> {
  const { items } = await addToPantryList(deps, { add: args.add, actor: args.actor });
  try {
    const keys = new Set(args.add.map(ingredientKey));
    const rows = (await deps.repo.listBought()).filter((r) => keys.has(ingredientKey(r.query)));
    const inPantryAt = deps.now().toISOString();
    await Promise.all(rows.map((r) => deps.repo.updateBought(r.query, { inPantryAt })));
  } catch (err) {
    logged('answer not saved')(err);
  }
  return stateOf(args.offered, items);
}
