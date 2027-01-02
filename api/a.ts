import { createDeps } from '../src/deps.js';
import { verifyToken, type ActionTokenPayload } from '../src/links/token.js';
import { alert } from '../src/ops/alerts.js';
import { addPantryItem, addToCart, pantryItems } from '../src/ops/cart.js';
import { currentItems, itemKey, itemsForTarget, recipeUrl, targetLabelCs } from '../src/ops/common.js';
import { acceptOffers, offerState } from '../src/ops/pantryOffers.js';
import { rerollDay } from '../src/ops/reroll.js';
import { OpError, type Actor, type Deps } from '../src/ops/types.js';
import type { ActionRow, SlotKey } from '../src/types.js';
import {
  alreadyUsedPage,
  cartResultPage,
  confirmPage,
  errorPage,
  pantryOfferPage,
  pantryResultPage,
  rerollResultPage,
  type PantryButtons,
  securityHeaders,
} from '../src/web/pages.js';

const CART_URL = 'https://www.rohlik.cz/objednavka/prehled-kosiku';
const PANTRY_ERROR = 'Seznam spíže se teď nepodařilo načíst nebo uložit. Zkuste to prosím za chvíli znovu.';
const GENERIC_ERROR = 'Něco se pokazilo. Zkuste to prosím za chvíli znovu.';

const OP_ERROR_PAGES: Record<string, { status: number; message: string }> = {
  conflict: { status: 409, message: 'Tohle už někdo mezitím změnil.' },
  no_plan: { status: 409, message: 'Pro tento týden není odeslaný jídelníček.' },
  invalid: { status: 409, message: 'Tuhle akci už nejde provést (den už proběhl, recept nemá nákupní seznam, nebo už není z čeho vybírat).' },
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
async function safePantryItems(deps: Deps, target: ActionRow['target'], planId: string): Promise<string[]> {
  try {
    return await pantryItems(deps, { target, planId });
  } catch (err) {
    console.error('a: pantry list failed:', errorMessage(err));
    return [];
  }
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
    (action.kind === 'reroll' && action.target === 'all') ||
    (action.kind === 'pantry' && action.target !== 'all')
  ) {
    return errorPage(404, 'Tahle akce neexistuje.');
  }

  const actionPath = `/a/${token}`;
  if (action.kind === 'pantry') return handlePantryOffer(req, deps, action, actionPath);
  const againPath = action.kind === 'cart' ? `/a/${token}?again=1` : null;

  if (req.method === 'GET') {
    if (action.usedAt) {
      if (action.kind !== 'cart') return alreadyUsedPage({ kind: action.kind, againPath, cartUrl: CART_URL });
      const plan = await deps.repo.getPlan(action.planId);
      const items = plan ? await safePantryItems(deps, action.target, plan.id) : [];
      return alreadyUsedPage({
        kind: action.kind,
        againPath,
        cartUrl: CART_URL,
        pantryItems: items,
        pantry: pantryButtons(actionPath, pantryAddedFrom(action.result)),
      });
    }
    const plan = await deps.repo.getPlan(action.planId);
    const current = plan ? currentItems(plan) : [];
    return confirmPage({
      kind: action.kind,
      targetLabel: plan ? targetLabelCs(current, action.target) : '',
      recipeTitles: itemsForTarget(current, action.target).map((i) => i.recipeTitle),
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
      const result = await addToCart(deps, { target: action.target, planId: plan.id, actor });
      const { added, notFound, pantry, failed } = result;
      await deps.repo.finishAction(nonce, { added, notFound, pantry, failed });
      return cartResultPage(result, { cartUrl: CART_URL, againPath, pantry: pantryButtons(actionPath, []) });
    }

    const day = action.target as SlotKey;
    const current = currentItems(plan);
    const old = itemsForTarget(current, day)[0];
    const oldTitle = old?.recipeTitle ?? '';
    const view = await rerollDay(deps, { day, weekStart, actor });
    const next = old && view.current.find((c) => itemKey(c.item) === itemKey(old));
    const newTitle = next?.item.recipeTitle ?? '';
    await deps.repo.finishAction(nonce, { oldTitle, newTitle });
    return rerollResultPage({
      dayLabel: targetLabelCs(current, day),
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
    const items = await pantryItems(deps, { target: action.target, planId: plan.id });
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
    const line = await addPantryItem(deps, { target: action.target, planId: plan.id, dotaz, actor });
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

/** Opening the link only shows the offer. A tap adds to the pantry list, and only what this email offered. */
async function handlePantryOffer(req: Request, deps: Deps, action: ActionRow, actionPath: string): Promise<Response> {
  const list = (action.result as { offered?: unknown } | null)?.offered;
  const offered = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  try {
    const params = new URL(req.url).searchParams;
    let state = await offerState(deps, offered);
    if (req.method === 'POST') {
      const wanted = params.get('add');
      const all = params.get('all') === '1';
      if (all === (wanted !== null) || (wanted !== null && !offered.includes(wanted))) {
        return errorPage(400, 'Tahle surovina v nabídce není.');
      }
      const add = all ? state.filter((i) => !i.inPantry).map((i) => i.name) : [wanted!];
      if (add.length > 0) {
        const actor: Actor = { kind: 'link', id: action.nonce.slice(0, 8) };
        state = await acceptOffers(deps, { offered, add, actor });
      }
    }
    return pantryOfferPage({
      items: state,
      path: (name) => `${actionPath}?${name === null ? 'all=1' : `add=${encodeURIComponent(name)}`}`,
    });
  } catch (err) {
    if (err instanceof OpError && err.code === 'not_found') return errorPage(409, 'Seznam spíže v kuchařce není.');
    if (err instanceof OpError && err.code === 'conflict') return errorPage(409, PANTRY_ERROR);
    await alert(deps, 'přidání do spíže', errorMessage(err));
    return errorPage(502, PANTRY_ERROR);
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
