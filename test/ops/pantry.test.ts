import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/ops/audit.js', () => ({
  audited: async (_deps: unknown, _actor: unknown, _tool: string, _params: unknown, fn: () => Promise<unknown>) => fn(),
}));

import { getPantry, updatePantry } from '../../src/ops/pantry.js';
import type { Actor, Deps } from '../../src/ops/types.js';
import { makeRecipe, nakup } from '../helpers/fakes.js';

const actor: Actor = { kind: 'mcp', id: 'octocat' };
const LIST = '# Spíž\n\n## Koření\n\n- černý pepř\n- sůl\n\n## Ostatní\n\n- česnek\n';

function deps(pantry: string | null): Deps {
  const recipe = makeRecipe('a', 'overeno', 'kure', 'jina', 20, {
    nakup: [nakup('sůl', { spiz: true }), nakup('kuře'), nakup('pepř černý', { spiz: true }), nakup('černý pepř', { spiz: true })],
  });
  return {
    recipes: { list: async () => [recipe], get: async () => null, pantry: async () => pantry },
    config: { recipesRepo: 'owner/recipes', recipesDir: 'recepty', githubToken: 't' },
  } as unknown as Deps;
}

function github(exists = true) {
  const calls: { method: string; url: string; body: any }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const call = { method: init.method ?? 'GET', url, body: init.body ? JSON.parse(init.body as string) : undefined };
    calls.push(call);
    if (call.method === 'GET' && url.includes('/contents/')) return new Response(JSON.stringify({ sha: 'blob1' }), { status: exists ? 200 : 404 });
    if (url.endsWith('/git/ref/heads/main')) return new Response(JSON.stringify({ object: { sha: 'main1' } }));
    if (url.endsWith('/pulls')) return new Response(JSON.stringify({ html_url: 'https://pr/1' }), { status: 201 });
    return new Response('{}', { status: 201 });
  }));
  return { calls, file: () => Buffer.from(calls.find((c) => c.method === 'PUT')!.body.content, 'base64').toString('utf8') };
}

afterEach(() => vi.unstubAllGlobals());

describe('getPantry', () => {
  it('returns the names, or says that there is no list', async () => {
    expect(await getPantry(deps(LIST))).toEqual({ exists: true, items: ['černý pepř', 'sůl', 'česnek'] });
    expect(await getPantry(deps(null))).toEqual({ exists: false, items: [] });
  });
});

describe('updatePantry', () => {
  it('opens a pull request that changes only the affected lines', async () => {
    const gh = github();
    const r = await updatePantry(deps(LIST), { add: ['med', 'pepř černý'], remove: ['česneku', 'vanilka'], actor });
    expect(r).toEqual({ added: ['med'], removed: ['česneku'], unchanged: ['pepř černý', 'vanilka'], prUrl: 'https://pr/1' });
    expect(gh.file()).toBe('# Spíž\n\n## Koření\n\n- černý pepř\n- sůl\n\n## Ostatní\n\n- med\n');
    const put = gh.calls.find((c) => c.method === 'PUT')!;
    expect(put.url).toContain('/contents/recepty/_spiz.md');
    expect(put.body).toMatchObject({ branch: 'spiz/med', sha: 'blob1' });
  });

  it('starts a missing list with what the recipes mark today', async () => {
    const gh = github(false);
    await updatePantry(deps(null), { add: ['med'], actor });
    expect(gh.file()).toBe('# Spíž\n\nSuroviny, které máme doma. Do košíku se nepřidávají.\n\n- pepř černý\n- sůl\n- med\n');
    expect(gh.calls.find((c) => c.method === 'PUT')!.body.sha).toBeUndefined();
  });

  it('opens nothing when the list already says so', async () => {
    const gh = github();
    expect((await updatePantry(deps(LIST), { add: ['sůl'], actor })).prUrl).toBeNull();
    expect(gh.calls).toEqual([]);
  });

  it('rejects an empty request, contradictions, odd names and an empty list', async () => {
    const gh = github();
    for (const args of [
      {}, { add: ['med'], remove: ['medu'] }, { add: ['a | spiz'] }, { add: ['- '] }, { add: ['x\n- y'] }, { remove: ['černý pepř', 'sůl', 'česnek'] },
    ]) {
      await expect(updatePantry(deps(LIST), { ...args, actor })).rejects.toMatchObject({ code: 'invalid' });
    }
    expect(gh.calls).toEqual([]);
  });
});
