import { createDeps } from '../deps.js';
import { mealLabel } from '../ops/common.js';
import { previewPlan } from '../ops/index.js';
import { DAY_CS, formatDateCs } from '../core/week.js';
import type { EmailDay, WeeklyEmailInput } from '../email/template.js';

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export async function liveEmailInput(): Promise<WeeklyEmailInput> {
  const deps = createDeps();
  const [p] = await previewPlan(deps, {});
  if (!p) throw new Error('No plan preview available');
  const { appUrl, recipesRepo } = deps.config;
  const actionUrl = `${appUrl}/a/preview`;

  const days: EmailDay[] = p.items.map((item) => ({
    day: item.day,
    dayLabel: capitalize(DAY_CS[item.day]),
    dateLabel: formatDateCs(item.date),
    mealLabel: mealLabel(item, p.items),
    recipe: item.recipe,
    recipeUrl: `https://github.com/${recipesRepo}/blob/main/${item.recipe.path}`,
    cartUrl: item.recipe.nakup.length > 0 ? actionUrl : '',
    rerollUrl: actionUrl,
    changed: false,
  }));

  const first = p.items[0];
  const last = p.items[p.items.length - 1];
  const weekLabel =
    first && last && first.date !== last.date
      ? `${formatDateCs(first.date)} – ${formatDateCs(last.date)}`
      : first
        ? formatDateCs(first.date)
        : '';

  return {
    weekLabel,
    days,
    cartAllUrl: p.items.some((i) => i.recipe.nakup.length > 0) ? actionUrl : '',
    novinkyToConfirm: [],
    isUpdate: false,
  };
}
