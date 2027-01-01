import type { Command } from 'commander';
import { createDeps } from '../deps.js';
import { getHistory } from '../ops/index.js';
import { parseIntOption } from './plan.js';

export function registerHistory(program: Command): void {
  program
    .command('history')
    .description('Show past plans')
    .option('--weeks <n>', 'number of weeks', '8')
    .action(async (opts: { weeks: string }) => {
      const weeks = parseIntOption(opts.weeks, '--weeks', 1);
      const history = await getHistory(createDeps(), { weeks });
      for (const week of history) {
        console.log(`${week.weekStart} [${week.status}]`);
        for (const item of week.items) {
          const name = item.recipeTitle ?? 'nothing cooked';
          const title = item.replaced ? `~~${name}~~ (replaced)` : name;
          console.log(`  ${item.day} ${item.date} ${title}`);
        }
      }
    });
}
