import { addDays, DAY_CS, dateOfDay, formatDateCs, pragueToUtc, sortDays, weekStartOf } from '../core/week.js';
import { BILKOVINA, DAYS, NOVINKY_MODES, type Day, type NovinkyMode, type Settings } from '../types.js';
import { audited } from './audit.js';
import { targetWeekStart, todayPrague } from './common.js';
import { OpError, type Actor, type Deps, type SchedulePatch, type ScheduleView } from './types.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NEXT_SEND_WEEKS = 10;
const NOVINKY_CS: Record<NovinkyMode, string> = { none: 'žádné', sometimes: 'občas', often: 'častěji' };

function joinCs(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} a ${items[items.length - 1]}`;
}

export function formatTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function view(deps: Deps, s: Settings): ScheduleView {
  const today = todayPrague(deps);
  const now = deps.now();
  let summary = `${DAY_CS[s.sendDay]} ${formatTime(s.sendHour, s.sendMinute)}, vaří se ${joinCs(
    sortDays(s.cookDays).map((d) => DAY_CS[d]),
  )}`;
  if (s.pausedUntil && s.pausedUntil >= today) summary += `, pozastaveno do ${formatDateCs(s.pausedUntil)}`;
  summary += `, povoleno: ${s.allowedBilkovina.join(', ')}, novinky: ${NOVINKY_CS[s.novinky]}`;
  if (s.nextMeals.length > 0) summary += `, na přání: ${s.nextMeals.join(', ')}`;

  let nextSendAt: string | null = null;
  const thisWeek = weekStartOf(today);
  for (let k = 0; k <= NEXT_SEND_WEEKS; k++) {
    const ws = addDays(thisWeek, 7 * k);
    const at = pragueToUtc(dateOfDay(ws, s.sendDay), s.sendHour, s.sendMinute);
    if (at.getTime() >= now.getTime() && (s.pausedUntil === null || ws > s.pausedUntil)) {
      nextSendAt = at.toISOString();
      break;
    }
  }
  return { ...s, summary, nextSendAt };
}

export async function getSchedule(deps: Deps): Promise<ScheduleView> {
  return view(deps, await deps.repo.getSettings());
}

function invalid(message: string): never {
  throw new OpError('invalid', message);
}

export async function setSchedule(
  deps: Deps,
  { patch, actor }: { patch: SchedulePatch; actor: Actor },
): Promise<ScheduleView> {
  return audited(deps, actor, 'set_schedule', patch, async () => {
    if (patch.sendHour !== undefined && (!Number.isInteger(patch.sendHour) || patch.sendHour < 0 || patch.sendHour > 23)) {
      invalid('sendHour must be an integer 0–23');
    }
    if (
      patch.sendMinute !== undefined &&
      (!Number.isInteger(patch.sendMinute) || patch.sendMinute < 0 || patch.sendMinute > 59)
    ) {
      invalid('sendMinute must be an integer 0–59');
    }
    if (patch.cookDays !== undefined) {
      const days = patch.cookDays;
      if (
        days.length < 1 ||
        days.length > 3 ||
        new Set(days).size !== days.length ||
        !days.every((d) => (DAYS as readonly string[]).includes(d))
      ) {
        invalid('cookDays must be 1–3 unique valid days');
      }
    }
    if (
      patch.cooldownDays !== undefined &&
      (!Number.isInteger(patch.cooldownDays) || patch.cooldownDays < 0 || patch.cooldownDays > 60)
    ) {
      invalid('cooldownDays must be an integer 0–60');
    }
    if (patch.recipients !== undefined) {
      if (patch.recipients.length === 0 || !patch.recipients.every((r) => EMAIL_RE.test(r))) {
        invalid('recipients must be a non-empty list of email addresses');
      }
    }
    if (patch.allowedBilkovina !== undefined) {
      const list = patch.allowedBilkovina;
      if (
        list.length === 0 ||
        new Set(list).size !== list.length ||
        !list.every((b) => (BILKOVINA as readonly string[]).includes(b))
      ) {
        invalid('allowedBilkovina must be a non-empty list of unique valid proteins');
      }
    }
    if (patch.novinky !== undefined && !(NOVINKY_MODES as readonly string[]).includes(patch.novinky)) {
      invalid(`novinky must be one of ${NOVINKY_MODES.join(', ')}`);
    }
    const current = await deps.repo.getSettings();
    const sendDay: Day = patch.sendDay ?? current.sendDay;
    const cookDays = sortDays(patch.cookDays ?? current.cookDays);
    if (!(DAYS.indexOf(sendDay) < DAYS.indexOf(cookDays[0]!))) {
      invalid('Send day must come before the first cooking day');
    }
    const update: Partial<Settings> = {};
    if (patch.sendDay !== undefined) update.sendDay = patch.sendDay;
    if (patch.sendHour !== undefined) update.sendHour = patch.sendHour;
    if (patch.sendMinute !== undefined) update.sendMinute = patch.sendMinute;
    if (patch.cookDays !== undefined) update.cookDays = cookDays;
    if (patch.cooldownDays !== undefined) update.cooldownDays = patch.cooldownDays;
    if (patch.recipients !== undefined) update.recipients = patch.recipients;
    if (patch.allowedBilkovina !== undefined) {
      update.allowedBilkovina = [...patch.allowedBilkovina].sort((a, b) => BILKOVINA.indexOf(a) - BILKOVINA.indexOf(b));
    }
    if (patch.novinky !== undefined) update.novinky = patch.novinky;
    return view(deps, await deps.repo.updateSettings(update));
  });
}

export async function pause(deps: Deps, { weeks, actor }: { weeks: number; actor: Actor }): Promise<ScheduleView> {
  return audited(deps, actor, 'pause', { weeks }, async () => {
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 8) invalid('weeks must be an integer 1–8');
    const settings = await deps.repo.getSettings();
    const current = await deps.repo.getPlanByWeek(weekStartOf(todayPrague(deps)));
    const pausedUntil = addDays(targetWeekStart(deps, settings, current), 7 * weeks - 1);
    return view(deps, await deps.repo.updateSettings({ pausedUntil }));
  });
}

export async function resume(deps: Deps, { actor }: { actor: Actor }): Promise<ScheduleView> {
  return audited(deps, actor, 'resume', {}, async () => view(deps, await deps.repo.updateSettings({ pausedUntil: null })));
}
