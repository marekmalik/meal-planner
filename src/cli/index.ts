import { Command } from 'commander';
import { createDeps } from '../deps.js';
import { loadLocalEnv } from './env.js';
import { registerEnrich } from './enrich.js';
import { registerHistory } from './history.js';
import { registerLint } from './lint.js';
import { registerPlan } from './plan.js';
import { registerPreview } from './preview.js';
import { liveEmailInput } from './previewLive.js';
import { registerRohlik } from './rohlik.js';
import { registerSchedule } from './schedule.js';
import { registerSend } from './send.js';
import { registerTokens } from './tokens.js';

loadLocalEnv();

const program = new Command('mp').description('Meal planner maintenance CLI');
registerLint(program);
registerPreview(program, liveEmailInput);
registerRohlik(program, async () => createDeps().repo);
registerPlan(program);
registerSend(program);
registerSchedule(program);
registerHistory(program);
registerEnrich(program);
registerTokens(program);

try {
  await program.parseAsync(process.argv);
} catch (e) {
  // OpError and other errors are reported the same way; stack traces only with DEBUG=1.
  const message = e instanceof Error ? e.message : String(e);
  console.error(`✗ ${message}`);
  if (process.env.DEBUG === '1' && e instanceof Error && e.stack) console.error(e.stack);
  process.exitCode = 1;
}
