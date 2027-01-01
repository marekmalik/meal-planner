import { isSendDue, sendsWeekAhead, weekStartOf, windowClosed } from '../core/week.js';
import { connectUrl } from '../links/connectToken.js';
import { RohlikReauthRequired, ensureFresh } from '../rohlik/auth.js';
import { alert } from './alerts.js';
import { targetWeekStart, todayPrague } from './common.js';
import { sendWeek } from './plan.js';
import type { Deps, TickOutcome } from './types.js';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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

  if (force) {
    const current = await deps.repo.getPlanByWeek(currentWeek);
    return sendWeek(deps, targetWeekStart(deps, settings, current), { force: true });
  }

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
