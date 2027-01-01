import { DAY_CS } from '../src/core/week.js';
import { createDeps } from '../src/deps.js';
import { verifyToken, type ActionTokenPayload } from '../src/links/token.js';
import { alert } from '../src/ops/alerts.js';
import { addPantryItem, addToCart, pantryItems } from '../src/ops/cart.js';
import { currentItems, recipeUrl, type CookedItem } from '../src/ops/common.js';
import { rerollDay } from '../src/ops/reroll.js';
import { OpError, type Actor, type Deps } from '../src/ops/types.js';
import type { ActionRow, Day } from '../src/types.js';
import {
  alreadyUsedPage,
  cartResultPage,
  confirmPage,
  errorPage,
  pantryResultPage,
  rerollResultPage,
  type PantryButtons,
  securityHeaders,
} from '../src/web/pages.js';

const CART_URL = 'https://www.rohlik.cz/objednavka/prehled-kosiku';
const GENERIC_ERROR = 'Něco se pokazilo. Zkuste to prosím za chvíli znovu.';

const OP_ERROR_PAGES: Record<string, { status: number; message: string }> = {
  conflict: { status: 409, message: 'Tohle už někdo mezitím změnil.' },
  no_plan: { status: 409, message: 'Pro tento týden není odeslaný jídelníček.' },
  invalid: { status: 409, message: 'Tuhle akci už nejde provést (den už proběhl nebo recept nemá nákupní seznam).' },
  not_found: { status: 404, message: 'Recept z jídelníčku už v kuchařce není.' },
  upstream: { status: 502, message: 'Rohlík teď neodpovídá. Zkuste to prosím za chvíli znovu.' },
};

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function tokenFrom(req: Request): string {
  const url = new URL(req.url);
  const q = url.searchParams.get('token');
  if (q) return q;
  const segments = url.pathname.split('/').filter((s) => s !== '');
  return decodeURIComponent(segments[segments.length - 1] ?? '');
}

const MAX_PANTRY_QUERY = 100;

function pantryAddedFrom(result: unknown): string[] {
  const list = (result as { pantryAdded?: unknown } | null)?.pantryAdded;
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
}

function pantryButtons(actionPath: string, added: string[]): PantryButtons {
  return { path: (d) => `${actionPath}?pantry=${encodeURIComponent(d)}`, added };
}

/** Best effort: a page without the pantry buttons beats an error page. */
async function safePantryItems(deps: Deps, target: ActionRow['target'], weekStart: string): Promise<string[]> {
  try {
    return await pantryItems(deps, { target, weekStart });
  } catch (err) {
    console.error('a: pantry list failed:', errorMessage(err));
    return [];
  }
}

function itemsFor(items: CookedItem[], target: ActionRow['target']): CookedItem[] {
  return target === 'all' ? items : items.filter((i) => i.day === target);
}

async function handle(req: Request): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: securityHeaders() });
  }

  let deps: Deps;
  try {
    deps = createDeps();
  } catch (err) {
    console.error('a: misconfigured:', errorMessage(err));
    return errorPage(500, GENERIC_ERROR);
  }

  const token = tokenFrom(req);
  const verified = verifyToken(token, deps.config.linkSigningKey, deps.now().getTime());
  if (!verified.ok) return errorPage(403, 'Odkaz je neplatný nebo už vypršel.');
  const payload: ActionTokenPayload = verified.payload;
  const { nonce } = payload;

  const action = await deps.repo.getAction(nonce);
  if (
    !action ||
    action.planId !== payload.planId ||
    action.kind !== payload.kind ||
    action.target !== payload.target ||
    (action.kind === 'reroll' && action.target === 'all')
  ) {
    return errorPage(404, 'Tahle akce neexistuje.');
  }

  const actionPath = `/a/${token}`;
  const againPath = action.kind === 'cart' ? `/a/${token}?again=1` : null;

  if (req.method === 'GET') {
    if (action.usedAt) {
      if (action.kind !== 'cart') return alreadyUsedPage({ kind: action.kind, againPath, cartUrl: CART_URL });
      const plan = await deps.repo.getPlan(action.planId);
      const items = plan ? await safePantryItems(deps, action.target, plan.weekStart) : [];
      return alreadyUsedPage({
        kind: action.kind,
        againPath,
        cartUrl: CART_URL,
        pantryItems: items,
        pantry: pantryButtons(actionPath, pantryAddedFrom(action.result)),
      });
    }
    const plan = await deps.repo.getPlan(action.planId);
    const items = plan ? itemsFor(currentItems(plan), action.target) : [];
    const targetLabel =
      action.target === 'all' ? items.map((i) => DAY_CS[i.day]).join(' a ') : DAY_CS[action.target];
    return confirmPage({
      kind: action.kind,
      targetLabel,
      recipeTitles: items.map((i) => i.recipeTitle),
      actionPath,
    });
  }

  const params = new URL(req.url).searchParams;
  const pantryQuery = params.get('pantry');
  if (pantryQuery !== null) return handlePantry(deps, action, actionPath, pantryQuery.trim());

  const again = params.get('again') === '1';
  try {
    if (again && action.kind === 'cart') await deps.repo.releaseAction(nonce);
    const claimed = await deps.repo.claimAction(nonce);
    if (!claimed) return alreadyUsedPage({ kind: action.kind, againPath, cartUrl: CART_URL });
  } catch (err) {
    console.error('a: claim failed:', errorMessage(err));
    return errorPage(500, GENERIC_ERROR);
  }

  try {
    const plan = await deps.repo.getPlan(action.planId);
    if (!plan) throw new OpError('no_plan', `Plan ${action.planId} not found`);
    const weekStart = plan.weekStart;
    const actor: Actor = { kind: 'link', id: nonce.slice(0, 8) };

    if (action.kind === 'cart') {
      const result = await addToCart(deps, { target: action.target, weekStart, actor });
      const { added, notFound, pantry, failed } = result;
      await deps.repo.finishAction(nonce, { added, notFound, pantry, failed });
      return cartResultPage(result, { cartUrl: CART_URL, againPath, pantry: pantryButtons(actionPath, []) });
    }

    const day = action.target as Day;
    const oldTitle = itemsFor(currentItems(plan), day)[0]?.recipeTitle ?? '';
    const view = await rerollDay(deps, { day, weekStart, actor });
    const next = view.current.find((c) => c.item.day === day);
    const newTitle = next?.item.recipeTitle ?? '';
    await deps.repo.finishAction(nonce, { oldTitle, newTitle });
    return rerollResultPage({
      dayLabel: DAY_CS[day],
      oldTitle,
      newTitle,
      recipeUrl: next?.recipe ? recipeUrl(deps, next.recipe) : '',
    });
  } catch (err) {
    try {
      await deps.repo.releaseAction(nonce);
    } catch (e) {
      console.error('a: release failed:', errorMessage(e));
    }
    if (err instanceof OpError) {
      const p = OP_ERROR_PAGES[err.code];
      if (p) return errorPage(p.status, p.message);
    }
    await alert(deps, 'tlačítko v e-mailu', errorMessage(err));
    return errorPage(500, GENERIC_ERROR);
  }
}

/** Adds one pantry staple after the cart action ran; the signed cart link authorizes it like the cart itself. */
async function handlePantry(deps: Deps, action: ActionRow, actionPath: string, dotaz: string): Promise<Response> {
  if (action.kind !== 'cart') return errorPage(404, 'Tahle akce neexistuje.');
  if (!action.usedAt) return errorPage(409, 'Nejdřív přidejte do košíku suroviny z receptu.');
  if (dotaz === '' || dotaz.length > MAX_PANTRY_QUERY) return errorPage(400, 'Tahle položka v receptu není.');

  try {
    const plan = await deps.repo.getPlan(action.planId);
    if (!plan) throw new OpError('no_plan', `Plan ${action.planId} not found`);
    const prior = pantryAddedFrom(action.result);
    const items = await pantryItems(deps, { target: action.target, weekStart: plan.weekStart });
    if (prior.some((d) => d.toLowerCase() === dotaz.toLowerCase())) {
      return alreadyUsedPage({
        kind: 'cart',
        againPath: null,
        cartUrl: CART_URL,
        pantryItems: items,
        pantry: pantryButtons(actionPath, prior),
      });
    }
    const actor: Actor = { kind: 'link', id: action.nonce.slice(0, 8) };
    const line = await addPantryItem(deps, { target: action.target, weekStart: plan.weekStart, dotaz, actor });
    const added = line.status === 'added' ? [...prior, line.item.dotaz] : prior;
    if (added !== prior) {
      const base = action.result && typeof action.result === 'object' ? action.result : {};
      await deps.repo.finishAction(action.nonce, { ...base, pantryAdded: added });
    }
    return pantryResultPage({ line, pantryItems: items, pantry: pantryButtons(actionPath, added), cartUrl: CART_URL });
  } catch (err) {
    if (err instanceof OpError) {
      if (err.code === 'not_found') return errorPage(404, 'Tahle položka v receptu není.');
      const p = OP_ERROR_PAGES[err.code];
      if (p) return errorPage(p.status, p.message);
    }
    await alert(deps, 'přidání ze spíže', errorMessage(err));
    return errorPage(500, GENERIC_ERROR);
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
