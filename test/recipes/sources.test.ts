import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RECIPE_TYP } from '../../src/types.js';
import { GitHubRecipeSource } from '../../src/recipes/github.js';
import { LocalRecipeSource } from '../../src/recipes/local.js';

const TOKEN = 'test-token-not-a-secret';

const TREE = [
  { type: 'blob', path: 'README.md' },
  { type: 'tree', path: 'recepty' },
  { type: 'blob', path: 'recepty/root.md' },
  { type: 'tree', path: 'recepty/hlavni-jidla' },
  { type: 'blob', path: 'recepty/hlavni-jidla/b.md' },
  { type: 'blob', path: 'recepty/hlavni-jidla/a.md' },
  { type: 'blob', path: 'recepty/hlavni-jidla/notes.txt' },
  { type: 'blob', path: 'recepty/hlavni-jidla/_index.md' },
  { type: 'blob', path: 'recepty/hlavni-jidla/deep/c.md' },
  { type: 'blob', path: 'recepty/napoje/caj.md' },
  { type: 'blob', path: 'recepty/_img/x.md' },
  { type: 'blob', path: 'recepty/_img/a.png' },
  { type: 'blob', path: 'recepty/archiv/old.md' },
  { type: 'blob', path: 'jine/hlavni-jidla/z.md' },
];

function mockFetch(status = 200, truncated = false) {
  return vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const url = String(input);
    if (status !== 200) return new Response('nope', { status });
    if (url.includes('/git/trees/')) return Response.json({ sha: 'x', tree: TREE, truncated });
    const name = url.split('/').pop()!.split('?')[0]!.replace('.md', '');
    return new Response(`---\nstav: overeno\nporce: 2\n---\n# Recipe ${name}\n`);
  });
}

describe('GitHubRecipeSource', () => {
  it('lists recipes from the tree and caches the listing', async () => {
    const fetch = mockFetch();
    const src = new GitHubRecipeSource({ token: TOKEN, repo: 'owner/recipes', dir: 'recepty', fetch });
    const recipes = await src.list();
    expect(recipes.map((r) => [r.slug, r.path, r.title, r.typ])).toEqual([
      ['a', 'recepty/hlavni-jidla/a.md', 'Recipe a', 'hlavni-jidlo'],
      ['b', 'recepty/hlavni-jidla/b.md', 'Recipe b', 'hlavni-jidlo'],
      ['caj', 'recepty/napoje/caj.md', 'Recipe caj', 'napoj'],
      ['root', 'recepty/root.md', 'Recipe root', null],
    ]);

    const calls = fetch.mock.calls.map(([url, init]) => ({ url: String(url), headers: init?.headers as Record<string, string> }));
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.github.com/repos/owner/recipes/git/trees/main?recursive=1',
      'https://api.github.com/repos/owner/recipes/contents/recepty/hlavni-jidla/a.md?ref=main',
      'https://api.github.com/repos/owner/recipes/contents/recepty/hlavni-jidla/b.md?ref=main',
      'https://api.github.com/repos/owner/recipes/contents/recepty/napoje/caj.md?ref=main',
      'https://api.github.com/repos/owner/recipes/contents/recepty/root.md?ref=main',
    ]);
    for (const c of calls) {
      expect(c.headers).toMatchObject({
        Authorization: `Bearer ${TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'meal-planner',
      });
    }
    expect(calls[0]!.headers.Accept).toBe('application/vnd.github+json');
    expect(calls[1]!.headers.Accept).toBe('application/vnd.github.raw');

    await src.list();
    expect((await src.get('b'))?.title).toBe('Recipe b');
    expect(await src.get('missing')).toBeNull();
    expect(await src.files()).toHaveLength(4);
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('honours a custom ref', async () => {
    const fetch = mockFetch();
    await new GitHubRecipeSource({ token: TOKEN, repo: 'o/r', dir: 'recepty', ref: 'dev', fetch }).list();
    expect(String(fetch.mock.calls[0]![0])).toBe('https://api.github.com/repos/o/r/git/trees/dev?recursive=1');
  });

  it('throws on a truncated tree', async () => {
    const src = new GitHubRecipeSource({ token: TOKEN, repo: 'o/r', dir: 'recepty', fetch: mockFetch(200, true) });
    await expect(src.list()).rejects.toThrow('GitHub tree truncated');
  });

  it('throws an error without the token', async () => {
    const src = new GitHubRecipeSource({ token: TOKEN, repo: 'o/r', dir: 'recepty', fetch: mockFetch(404) });
    const err = await src.list().catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('GitHub 404 for recepty');
    expect((err as Error).message).not.toContain(TOKEN);
  });
});

describe('LocalRecipeSource', () => {
  const dir = join(import.meta.dirname, '../fixtures/recepty');

  it('lists fixtures by category folder with repo paths', async () => {
    const src = new LocalRecipeSource(dir);
    const recipes = await src.list();
    expect(recipes).toHaveLength(22);
    for (const r of recipes) expect(r.path).toMatch(/^recepty\/[a-z-]+\/[a-z0-9-]+\.md$/);
    expect(recipes.every((r) => r.typ !== null)).toBe(true);
    const order = recipes.map((r) => RECIPE_TYP.indexOf(r.typ!));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const mains = recipes.filter((r) => r.typ === 'hlavni-jidlo').map((r) => r.path);
    expect(mains).toHaveLength(14);
    expect(mains).toEqual([...mains].sort());
    expect(await src.files()).toHaveLength(22);
  });

  it('gets a recipe by slug from any category folder', async () => {
    const src = new LocalRecipeSource(dir);
    const palacinky = await src.get('palacinky');
    expect(palacinky?.title).toBe('Palačinky');
    expect(palacinky?.typ).toBe('snidane-a-svacina');
    expect(palacinky?.path).toBe('recepty/snidane-a-svaciny/palacinky.md');
    expect(await src.get('does-not-exist')).toBeNull();
  });

  it('reads the new category folders and leaves out their descriptions', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'recepty-'));
    try {
      await mkdir(join(tmp, 'peceni'));
      await writeFile(join(tmp, 'peceni', '_index.md'), '# Pečení\n');
      await writeFile(join(tmp, 'peceni', 'muffiny.md'), '# Muffiny\n');
      const recipes = await new LocalRecipeSource(tmp).list();
      expect(recipes.map((r) => [r.slug, r.typ])).toEqual([['muffiny', 'peceni']]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('lists root files first, so lint can flag them', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'recepty-'));
    try {
      await mkdir(join(tmp, 'polevky'));
      await writeFile(join(tmp, 'polevky', 'b.md'), '# B\n');
      await writeFile(join(tmp, 'z.md'), '# Z\n');
      const src = new LocalRecipeSource(tmp);
      const root = basename(tmp);
      expect((await src.files()).map((f) => f.path)).toEqual([`${root}/z.md`, `${root}/polevky/b.md`]);
      expect((await src.get('z'))?.typ).toBeNull();
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
