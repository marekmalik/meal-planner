import type { Command } from 'commander';
import { createDeps } from '../deps.js';
import { runTick } from '../ops/index.js';

export function registerSend(program: Command): void {
  program
    .command('send')
    .description('Run the weekly tick now (sends the email when due)')
    .option('--force', 'send even when not due')
    .action(async (opts: { force?: boolean }) => {
      const outcome = await runTick(createDeps(), { source: 'manual', force: opts.force ?? false });
      console.log(`Outcome: ${outcome.kind}`);
      if ('weekStart' in outcome) console.log(`weekStart: ${outcome.weekStart}`);
      if ('reason' in outcome) console.log(`reason: ${outcome.reason}`);
      if ('error' in outcome) console.log(`error: ${outcome.error}`);
      if (outcome.kind === 'failed') process.exitCode = 1;
    });
}
