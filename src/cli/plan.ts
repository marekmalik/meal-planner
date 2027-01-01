import type { Command } from 'commander';
import { createDeps } from '../deps.js';
import { mealName } from '../ops/describe.js';
import { previewPlan } from '../ops/index.js';

export function parseIntOption(value: string, name: string, min: number, max?: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || (max !== undefined && n > max)) {
    throw new Error(max === undefined ? `${name} must be an integer >= ${min}` : `${name} must be an integer between ${min} and ${max}`);
  }
  return n;
}

export function registerPlan(program: Command): void {
  program
    .command('plan')
    .description('Preview the rotation plan without writing anything')
    .option('--weeks <n>', 'number of weeks to preview (max 12)', '1')
    .action(async (opts: { weeks: string }) => {
      const weeks = parseIntOption(opts.weeks, '--weeks', 1, 12);
      const previews = await previewPlan(createDeps(), { weeks });
      for (const p of previews) {
        console.log(`Week ${p.weekStart}`);
        for (const item of p.items) {
          const r = item.recipe;
          const details = [
            [r.bilkovina, r.omacka].filter(Boolean).join('/'),
            r.casMin === null ? null : `${r.casMin} min`,
            r.stav,
          ].filter(Boolean);
          console.log(`  ${mealName(item, p.items)} ${item.date}  ${r.title}  (${details.join(', ')})`);
        }
        for (const relaxed of p.relaxed) {
          const line =
            p.log.find((l) => l.startsWith('cooldown relaxed') && l.endsWith(`for ${relaxed.day}`)) ??
            `cooldown relaxed to ${relaxed.cooldownUsed} days for ${relaxed.day}`;
          console.log(`  note: ${line}`);
        }
        for (const line of p.log.filter((l) => l.startsWith('ai: '))) console.log(`  ${line}`);
      }
    });
}
