import type { Actor, Deps } from './types.js';

const MAX_KEYS = 20;

function summarize(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return { value };
  if (Array.isArray(value)) return { count: value.length };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS)) {
    out[k] = Array.isArray(v) ? { count: v.length } : v !== null && typeof v === 'object' ? '[object]' : v;
  }
  return out;
}

export async function audited<T>(
  deps: Deps,
  actor: Actor,
  tool: string,
  params: unknown,
  fn: () => Promise<T>,
): Promise<T> {
  const write = async (ok: boolean, result: unknown): Promise<void> => {
    try {
      await deps.repo.audit({ actor: `${actor.kind}:${actor.id}`, tool, params, ok, result });
    } catch (err) {
      console.error('audit insert failed:', err instanceof Error ? err.message : err);
    }
  };
  let value: T;
  try {
    value = await fn();
  } catch (err) {
    await write(false, { error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
  await write(true, summarize(value));
  return value;
}
