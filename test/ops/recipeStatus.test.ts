import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/ops/audit.js', () => ({
  audited: async (_deps: unknown, _actor: unknown, _tool: string, _params: unknown, fn: () => Promise<unknown>) => fn(),
}));

import { setRecipeStatus, withStav } from '../../src/ops/recipeStatus.js';
import type { Actor, Deps } from '../../src/ops/types.js';
import type { Recipe } from '../../src/types.js';

const actor: Actor = { kind: 'mcp', id: 'octocat' };
const RAW = '---\nstav: novinka\nporce: 4\n---\n# Chana masala\n\nstav: v textu se nemění\n';

function deps(recipe: Partial<Recipe> | null): Deps {
  return {
    recipes: {
      list: async () => [],
      get: async () =>
        recipe ? ({ slug: 'chana-masala', title: 'Chana masala', stav: 'novinka', path: 'recepty/hlavni-jidla/chana-masala.md', raw: RAW, ...recipe } as Recipe) : null,
    },
    config: { recipesRepo: 'owner/recipes', recipesDir: 'recepty', githubToken: 'gh-secret-token' },
  } as unknown as Deps;
}

afterEach(() => vi.unstubAllGlobals());

describe('withStav', () => {
  it('changes only the frontmatter stav line', () => {
    expect(withStav(RAW, 'overeno')).toBe(RAW.replace('stav: novinka', 'stav: overeno'));
    expect(withStav('---\nporce: 2\n---\nx', 'archiv')).toBe('---\nstav: archiv\nporce: 2\n---\nx');
    expect(() => withStav('# no frontmatter', 'overeno')).toThrow(/frontmatter/);
  });
});

describe('setRecipeStatus', () => {
  it('opens a pull request that updates the file on a stav/ branch', async () => {
    const calls: { method: string; url: string; body: any }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        const call = { method: init.method ?? 'GET', url, body: init.body ? JSON.parse(init.body as string) : undefined };
        calls.push(call);
        if (call.method === 'GET' && url.includes('/contents/')) return new Response(JSON.stringify({ sha: 'blob1' }));
        if (url.endsWith('/git/ref/heads/main')) return new Response(JSON.stringify({ object: { sha: 'main1' } }));
        if (url.endsWith('/git/refs')) return new Response('{}', { status: 201 });
        if (call.method === 'PUT') return new Response('{}', { status: 200 });
        if (url.endsWith('/pulls')) return new Response(JSON.stringify({ html_url: 'https://github.com/owner/recipes/pull/9' }), { status: 201 });
        return new Response('{}', { status: 500 });
      }),
    );
    const r = await setRecipeStatus(deps({}), { slug: 'chana-masala', stav: 'overeno', actor });
    expect(r).toEqual({ slug: 'chana-masala', title: 'Chana masala', from: 'novinka', to: 'overeno', changed: true, prUrl: 'https://github.com/owner/recipes/pull/9' });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET', 'POST', 'PUT', 'POST']);
    expect(calls[2]!.body.ref).toBe('refs/heads/stav/chana-masala');
    const put = calls[3]!;
    expect(put.body.sha).toBe('blob1');
    expect(put.body.branch).toBe('stav/chana-masala');
    expect(Buffer.from(put.body.content, 'base64').toString('utf8')).toBe(RAW.replace('stav: novinka', 'stav: overeno'));
    expect(calls[4]!.body.title).toBe('Stav receptu: Chana masala → ověřeno');
  });

  it('does nothing when the status is already set', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const r = await setRecipeStatus(deps({ stav: 'overeno' }), { slug: 'chana-masala', stav: 'overeno', actor });
    expect(r.changed).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects an unknown recipe', async () => {
    await expect(setRecipeStatus(deps(null), { slug: 'x', stav: 'overeno', actor })).rejects.toMatchObject({ code: 'not_found' });
  });
});
