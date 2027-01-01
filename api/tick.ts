import { createHash, timingSafeEqual } from 'node:crypto';
import { createDeps } from '../src/deps.js';
import { runTick } from '../src/ops/tick.js';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function GET(req: Request): Promise<Response> {
  let deps: ReturnType<typeof createDeps>;
  try {
    deps = createDeps();
  } catch (err) {
    console.error('tick misconfigured:', err instanceof Error ? err.message : err);
    return json(500, { error: 'misconfigured' });
  }

  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer (.+)$/.exec(header);
  const given = match?.[1] ?? '';
  let source: 'pg_cron' | 'vercel';
  if (given !== '' && sameSecret(given, deps.secrets.tickSecret)) source = 'pg_cron';
  else if (given !== '' && sameSecret(given, deps.secrets.cronSecret)) source = 'vercel';
  else return json(401, { error: 'unauthorized' });

  const force = source === 'pg_cron' && new URL(req.url).searchParams.get('force') === '1';
  const outcome = await runTick(deps, { source, force });
  return json(200, outcome);
}

export const POST = GET;
