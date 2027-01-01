import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/ops/audit.js', () => ({
  audited: async (_deps: unknown, _actor: unknown, _tool: string, _params: unknown, fn: () => Promise<unknown>) => fn(),
}));

import { fixRecipes, reviewRecipes } from '../../src/ops/recipeReview.js';
import type { Actor, Deps } from '../../src/ops/types.js';
import type { Recipe } from '../../src/types.js';

const actor: Actor = { kind: 'mcp', id: 'octocat' };
const OK =
  '---\nstav: overeno\nporce: 2\n---\n# Čaj\n\n### Ingredience\n\n- **1 l vody**\n\n### Příprava před vařením\n\nPřipravte si vše.\n\n- [ ] Ohřejte vodu.\n\n### Postup\n\n1. Uvařte čaj.\n';
const DRIFTED = OK.replace('stav: overeno', 'typ: napoj\nstav: overeno').replace('1. Uvařte čaj.\n', '1. Uvařte čaj.\n\n![[Pasted image 1.png]]\n');

function deps(): Deps {
  const recipes = [
    { path: 'recepty/napoje/caj.md', raw: OK },
    { path: 'recepty/napoje/caj-2.md', raw: DRIFTED },
  ];
  return {
    recipes: { list: async () => recipes as unknown as Recipe[], get: async () => null },
    config: { recipesRepo: 'owner/recipes', recipesDir: 'recepty', githubToken: 'gh-secret-token' },
    now: () => new Date('2026-10-26T10:00:00Z'),
  } as unknown as Deps;
}

function stubGithub(): { method: string; url: string; body: any }[] {
  const calls: { method: string; url: string; body: any }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const call = { method: init.method ?? 'GET', url, body: init.body ? JSON.parse(init.body as string) : undefined };
      calls.push(call);
      const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (url.includes('/git/trees/main')) {
        return ok({ truncated: false, tree: [
          { type: 'blob', path: 'recepty/napoje/caj.md', sha: 'a' },
          { type: 'blob', path: 'recepty/napoje/caj-2.md', sha: 'b' },
          { type: 'blob', path: 'Pasted image 1.png', sha: 'img1' },
        ] });
      }
      if (url.endsWith('/git/ref/heads/main')) return ok({ object: { sha: 'main1' } });
      if (url.includes('/git/commits/main1')) return ok({ tree: { sha: 'tree1' } });
      if (url.endsWith('/git/trees')) return ok({ sha: 'tree2' }, 201);
      if (url.endsWith('/git/commits')) return ok({ sha: 'commit2' }, 201);
      if (url.endsWith('/git/refs')) return ok({}, 201);
      if (url.endsWith('/pulls')) return ok({ html_url: 'https://github.com/owner/recipes/pull/5' }, 201);
      return ok({}, 500);
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('recipe review', () => {
  it('reviews without writing and lists only recipes that need something', async () => {
    const calls = stubGithub();
    const v = await reviewRecipes(deps());
    expect(v.cleanCount).toBe(1);
    expect(v.recipes.map((r) => r.slug)).toEqual(['caj-2']);
    expect(v.recipes[0]!.changes).toEqual(expect.arrayContaining(['removed field typ']));
    expect(v.moves).toEqual([{ from: 'Pasted image 1.png', to: 'recepty/_img/caj-2.png' }]);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('fixes everything in one pull request', async () => {
    const calls = stubGithub();
    const r = await fixRecipes(deps(), { actor });
    expect(r.prUrl).toBe('https://github.com/owner/recipes/pull/5');
    const tree = calls.find((c) => c.url.endsWith('/git/trees'))!.body.tree as any[];
    expect(tree).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'recepty/napoje/caj-2.md' }),
      expect.objectContaining({ path: 'recepty/_img/caj-2.png', sha: 'img1' }),
      expect.objectContaining({ path: 'Pasted image 1.png', sha: null }),
    ]));
    const written = tree.find((t) => t.path === 'recepty/napoje/caj-2.md').content as string;
    expect(written).not.toContain('typ:');
    expect(written).toContain('![](../_img/caj-2.png)');
    expect(calls.find((c) => c.url.endsWith('/git/refs'))!.body.ref).toBe('refs/heads/revize/2026-10-26');
    expect(calls.find((c) => c.url.endsWith('/pulls'))!.body.title).toBe('Revize receptů (1)');
  });

  it('opens no pull request when nothing changes', async () => {
    const calls = stubGithub();
    const r = await fixRecipes(deps(), { slugs: ['caj'], actor });
    expect(r.prUrl).toBeNull();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});
