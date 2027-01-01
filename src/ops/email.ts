import { addDays, DAY_CS, formatDateCs, linkExpiry } from '../core/week.js';
import { renderWeeklyEmail, type EmailDay } from '../email/template.js';
import { newNonce, signToken } from '../links/token.js';
import type { ActionKind, ActionTarget, Day, Plan } from '../types.js';
import { capitalize, currentItems, recipesBySlug, recipeUrl, recipientsFor, todayPrague } from './common.js';
import type { Deps } from './types.js';

export async function createActionLink(deps: Deps, plan: Plan, kind: ActionKind, target: ActionTarget): Promise<string> {
  const nonce = newNonce();
  await deps.repo.createAction({ nonce, kind, planId: plan.id, target });
  const token = signToken(
    { kind, planId: plan.id, target, nonce, exp: Math.floor(linkExpiry(plan.weekStart).getTime() / 1000) },
    deps.config.linkSigningKey,
  );
  return `${deps.config.appUrl}/a/${token}`;
}

export async function sendPlanEmail(
  deps: Deps,
  plan: Plan,
  opts: { isUpdate: boolean; changedDay?: Day },
): Promise<string> {
  const bySlug = await recipesBySlug(deps);
  const items = currentItems(plan);
  const days: EmailDay[] = [];
  for (const item of items) {
    const recipe = bySlug.get(item.recipeSlug);
    if (!recipe) throw new Error(`Recipe ${item.recipeSlug} not found`);
    days.push({
      day: item.day,
      dayLabel: capitalize(DAY_CS[item.day]),
      dateLabel: formatDateCs(item.date),
      recipe,
      recipeUrl: recipeUrl(deps, recipe),
      cartUrl: await createActionLink(deps, plan, 'cart', item.day),
      rerollUrl: await createActionLink(deps, plan, 'reroll', item.day),
      changed: item.day === opts.changedDay,
    });
  }
  const cartAllUrl = await createActionLink(deps, plan, 'cart', 'all');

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

  const rendered = renderWeeklyEmail({ weekLabel, days, cartAllUrl, novinkyToConfirm, isUpdate: opts.isUpdate });
  const settings = await deps.repo.getSettings();
  const { messageId } = await deps.mailer.send({
    to: recipientsFor(deps, settings),
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    inReplyTo: opts.isUpdate ? plan.emailMessageId : null,
  });
  return messageId;
}
