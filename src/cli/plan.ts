import type { Command } from 'commander';
import { createDeps } from '../deps.js';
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
        for (const { day, date, recipe: r } of p.items) {
          console.log(`  ${day} ${date}  ${r.title}  (${r.bilkovina}/${r.omacka}, ${r.casMin} min, ${r.stav})`);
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
