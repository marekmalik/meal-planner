import type { Command } from 'commander';
import { createDeps } from '../deps.js';
import { mealName } from '../ops/describe.js';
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
          const all = week.items.filter(
            (x) => x === item || (!x.replaced && !(item.replaced && x.day === item.day && x.slot === item.slot)),
          );
          console.log(`  ${mealName(item, all)} ${item.date} ${title}`);
        }
      }
    });
}
