import { addDays, DAY_CS, dateOfDay, formatDateCs, linkExpiry, sendsWeekAhead, weekStartOf } from '../core/week.js';
import { renderWeeklyEmail, type EmailDay } from '../email/template.js';
import { newNonce, signToken } from '../links/token.js';
import type { ActionKind, ActionTarget, Plan, SlotKey } from '../types.js';
import {
  capitalize, currentItems, currentSlots, itemKey, mealLabel, recipesBySlug, recipeUrl, recipientsFor, targetOf, todayPrague,
} from './common.js';
import { countOffers, pantryOffers, type PantryOffer } from './pantryOffers.js';
import type { Deps } from './types.js';

export async function createActionLink(deps: Deps, plan: Plan, kind: ActionKind, target: ActionTarget, result?: unknown): Promise<string> {
  const nonce = newNonce();
  await deps.repo.createAction({ nonce, kind, planId: plan.id, target });
  if (result !== undefined) await deps.repo.finishAction(nonce, result);
  const token = signToken(
    { kind, planId: plan.id, target, nonce, exp: Math.floor(linkExpiry(plan.weekStart).getTime() / 1000) },
    deps.config.linkSigningKey,
  );
  return `${deps.config.appUrl}/a/${token}`;
}

/** Best effort: an email without the offer beats no email. */
async function pantryOfferFor(deps: Deps, plan: Plan): Promise<{ offers: PantryOffer[]; url: string } | null> {
  const offers = await pantryOffers(deps);
  if (offers.length === 0) return null;
  try {
    return { offers, url: await createActionLink(deps, plan, 'pantry', 'all', { offered: offers.map((o) => o.name) }) };
  } catch (err) {
    console.error('email: pantry link failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

export async function sendPlanEmail(
  deps: Deps,
  plan: Plan,
  opts: { isUpdate: boolean; changedKey?: SlotKey },
): Promise<string> {
  const bySlug = await recipesBySlug(deps);
  const items = currentItems(plan);
  // Cleared meals count too, so a link keeps meaning one meal when the cleared one is filled again.
  const slots = currentSlots(plan);
  const days: EmailDay[] = [];
  for (const item of items) {
    const recipe = bySlug.get(item.recipeSlug);
    if (!recipe) throw new Error(`Recipe ${item.recipeSlug} not found`);
    const target = targetOf(item, slots);
    days.push({
      day: item.day,
      dayLabel: capitalize(DAY_CS[item.day]),
      dateLabel: formatDateCs(item.date),
      mealLabel: mealLabel(item, slots),
      recipe,
      recipeUrl: recipeUrl(deps, recipe),
      cartUrl: recipe.nakup.length > 0 ? await createActionLink(deps, plan, 'cart', target) : '',
      rerollUrl: await createActionLink(deps, plan, 'reroll', target),
      changed: itemKey(item) === opts.changedKey,
    });
  }
  const cartAllUrl = days.some((d) => d.recipe.nakup.length > 0) ? await createActionLink(deps, plan, 'cart', 'all') : '';

  const first = items[0];
  const last = items[items.length - 1];
  const weekLabel =
    first && last && first.date !== last.date
      ? `${formatDateCs(first.date)} – ${formatDateCs(last.date)}`
      : first
        ? formatDateCs(first.date)
        : '';

  const today = todayPrague(deps);
  const cutoff = addDays(today, -3);
  const history = await deps.repo.history(addDays(today, -30));
  const seen = new Set<string>();
  const novinkyToConfirm: { title: string; recipeUrl: string }[] = [];
  for (const h of history) {
    if (h.stav !== 'novinka' || h.date > cutoff || seen.has(h.recipeSlug)) continue;
    const r = bySlug.get(h.recipeSlug);
    if (!r || r.stav !== 'novinka') continue;
    seen.add(h.recipeSlug);
    novinkyToConfirm.push({ title: r.title, recipeUrl: recipeUrl(deps, r) });
  }

  const offer = opts.isUpdate ? null : await pantryOfferFor(deps, plan);
  const settings = await deps.repo.getSettings();
  const rendered = renderWeeklyEmail({
    weekLabel,
    days,
    cartAllUrl,
    novinkyToConfirm,
    ...(offer ? { pantryOffer: { names: offer.offers.map((o) => o.name), url: offer.url } } : {}),
    isUpdate: opts.isUpdate,
    ...(plan.part ? { partial: true } : {}),
    ...((plan.part ? plan.weekStart > weekStartOf(today) : sendsWeekAhead(settings)) ? { expiresLabel: formatDateCs(dateOfDay(plan.weekStart, 'sun')) } : {}),
  });
  const { messageId } = await deps.mailer.send({
    to: recipientsFor(deps, settings),
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    inReplyTo: opts.isUpdate ? plan.emailMessageId : null,
  });
  if (offer) await countOffers(deps, offer.offers);
  return messageId;
}
