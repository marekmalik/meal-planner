import { isBatchDue, nextBatch } from '../core/batch.js';
import { isSendDue, sendsWeekAhead, weekStartOf, windowClosed } from '../core/week.js';
import { connectUrl } from '../links/connectToken.js';
import { RohlikReauthRequired, ensureFresh } from '../rohlik/auth.js';
import { alert } from './alerts.js';
import { targetWeekStart, todayPrague, upcomingPlans } from './common.js';
import { sendWeek } from './plan.js';
import type { Settings } from '../types.js';
import type { Deps, TickOutcome } from './types.js';

const CLAIM_TIMEOUT_MS = 15 * 60_000;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Sends the next few meals when their time has come. */
async function tickBatch(deps: Deps, settings: Settings, force: boolean): Promise<TickOutcome> {
  const plans = await upcomingPlans(deps);
  const batch = nextBatch(settings, todayPrague(deps), plans);
  if (!batch) return { kind: 'not_due', reason: 'no meal without a plan' };
  // A plan being sent right now has no days yet, so they could be planned twice.
  const sending = plans.some(
    (p) => p.weekStart === batch.weekStart && p.status === 'sending' && deps.now().getTime() - Date.parse(p.updatedAt) < CLAIM_TIMEOUT_MS,
  );
  if (sending) return { kind: 'busy', weekStart: batch.weekStart };
  if (!force && !isBatchDue(deps.now(), settings, batch)) return { kind: 'not_due', reason: 'not yet time' };
  return sendWeek(deps, batch.weekStart, { force: false, batch });
}

/** Days of this week left over after a switch from a few meals at a time to the weekly email; null when there are none due. */
async function tickRestOfWeek(deps: Deps, settings: Settings): Promise<TickOutcome | null> {
  const today = todayPrague(deps);
  const week = weekStartOf(today);
  const plans = await deps.repo.getPlansByWeek(week);
  if (!plans.some((p) => p.part && p.status === 'sent')) return null;
  const batch = nextBatch({ ...settings, mealsPerEmail: null }, today, plans);
  if (!batch || batch.weekStart !== week || !isBatchDue(deps.now(), settings, batch)) return null;
  return sendWeek(deps, week, { force: false, batch });
}

export async function runTick(
  deps: Deps,
  { source, force = false }: { source: 'pg_cron' | 'vercel' | 'manual'; force?: boolean },
): Promise<TickOutcome> {
  try {
    await deps.repo.heartbeat(source);
  } catch (err) {
    const message = errorMessage(err);
    await alert(deps, 'heartbeat', message);
    return { kind: 'failed', error: message };
  }

  const reconnect = () => ({
    href: connectUrl(deps.config.appUrl, deps.config.linkSigningKey, deps.now().getTime()),
    label: 'Připojit Rohlík znovu',
  });
  try {
    const fresh = await ensureFresh(deps.repo);
    if (fresh === 'not_connected') {
      await alert(
        deps,
        'Rohlík není připojený',
        'Napiš Claudovi „připoj Rohlík“ (nástroj reconnect_rohlik, jde to i z mobilu), nebo spusť npm run mp -- rohlik login.',
      );
    }
  } catch (err) {
    if (err instanceof RohlikReauthRequired) {
      await alert(
        deps,
        'Rohlík token',
        `Přihlášení k Rohlíku vypršelo (vydrží asi 30 dní). Připoj ho znovu tlačítkem níže (jde to i z mobilu), nebo napiš Claudovi „připoj Rohlík“.\n\n${err.message}`,
        reconnect(),
      );
    } else {
      await alert(deps, 'Rohlík token', errorMessage(err));
    }
  }

  const settings = await deps.repo.getSettings();
  const now = deps.now();
  const today = todayPrague(deps);
  const currentWeek = weekStartOf(today);

  if (settings.mealsPerEmail !== null) return tickBatch(deps, settings, force);

  if (force) {
    const current = await deps.repo.getPlanByWeek(currentWeek);
    return sendWeek(deps, targetWeekStart(deps, settings, current), { force: true });
  }

  const rest = await tickRestOfWeek(deps, settings);
  if (rest) return rest;

  const d = isSendDue(now, settings);
  if (d.due) return sendWeek(deps, d.weekStart, { force: false });

  const paused = settings.pausedUntil !== null && settings.pausedUntil >= today;
  if (windowClosed(now, settings) && !paused) {
    const existing = await deps.repo.getPlanByWeek(currentWeek);
    // Sent a week ahead, a week without a plan is one from before the change of settings, not a missed email.
    if (existing?.status === 'failed' || (existing === null && !sendsWeekAhead(settings))) {
      const { plan, claimed } = await deps.repo.claimPlan(currentWeek);
      if (claimed) {
        await deps.repo.setPlanStatus(plan.id, 'skipped');
        await alert(
          deps,
          'jídelníček nebyl odeslán',
          'Okno pro odeslání skončilo dřív, než se e-mail podařilo poslat.',
        );
        return { kind: 'skipped', weekStart: currentWeek, reason: 'send window closed' };
      }
    }
  }
  return { kind: 'not_due', reason: d.reason };
}
