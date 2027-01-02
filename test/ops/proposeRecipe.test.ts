import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/ops/audit.js', () => ({
  audited: async (_deps: unknown, _actor: unknown, _tool: string, _params: unknown, fn: () => Promise<unknown>) => fn(),
}));

import { proposeRecipe } from '../../src/ops/proposeRecipe.js';
import { OpError, type Actor, type Deps } from '../../src/ops/types.js';
import type { Recipe } from '../../src/types.js';

const actor: Actor = { kind: 'mcp', id: 'octocat' };

function makeDeps(existing: string[] = []): Deps {
  return {
    recipes: {
      list: async () => [],
      get: async (slug: string) => (existing.includes(slug) ? ({ slug } as Recipe) : null),
    },
    config: {
      appUrl: 'https://app.example',
      recipesRepo: 'owner/recipes',
      recipesDir: 'recepty',
      githubToken: 'gh-secret-token',
      linkSigningKey: 'k',
      alertEmail: 'a@example.com',
      recipientsOverride: null,
    },
  } as unknown as Deps;
}

const MARKDOWN = `---
stav: overeno
porce: 4
cas_min: 30
bilkovina: kure
omacka: smetanova
nakup:
  - kuřecí prsa | 500 g
  - smetana ke šlehání | 200 ml
---

# Kuře na smetaně

### Ingredience

- **500 g kuřecích prsou**
- **200 ml smetany**

### Příprava před vařením

- [ ] Nakrájejte maso.

### Postup

1. Opečte maso.
2. Přidejte smetanu.
`;

interface Call {
  method: string;
  url: string;
  body: unknown;
  headers: Record<string, string>;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function stubFetch(responder: (call: Call, index: number) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const call: Call = {
        method: init.method ?? 'GET',
        url,
        body: init.body ? JSON.parse(init.body as string) : undefined,
        headers: init.headers as Record<string, string>,
      };
      calls.push(call);
      return responder(call, calls.length - 1);
    }),
  );
  return calls;
}

function happy(call: Call): Response {
  const base = 'https://api.github.com/repos/owner/recipes';
  if (call.method === 'GET' && call.url.startsWith(`${base}/contents/`)) return json(404, { message: 'Not Found' });
  if (call.method === 'GET' && call.url === `${base}/git/ref/heads/main`) return json(200, { object: { sha: 'abc123' } });
  if (call.method === 'POST' && call.url === `${base}/git/refs`) return json(201, {});
  if (call.method === 'PUT') return json(201, {});
  if (call.method === 'POST' && call.url === `${base}/pulls`) return json(201, { html_url: 'https://github.com/owner/recipes/pull/7' });
  return json(500, {});
}

beforeEach(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('proposeRecipe', () => {
  it('opens a pull request with 5 calls in order', async () => {
    const calls = stubFetch(happy);
    const result = await proposeRecipe(makeDeps(), { markdown: MARKDOWN, slug: 'kure-na-smetane', category: 'hlavni-jidlo', stav: 'novinka', actor });
    expect(result).toEqual({
      ok: true,
      issues: [],
      prUrl: 'https://github.com/owner/recipes/pull/7',
      branch: 'recept/kure-na-smetane',
      path: 'recepty/hlavni-jidla/kure-na-smetane.md',
    });
    const base = 'https://api.github.com/repos/owner/recipes';
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${base}/contents/recepty/hlavni-jidla/kure-na-smetane.md?ref=main`,
      `GET ${base}/git/ref/heads/main`,
      `POST ${base}/git/refs`,
      `PUT ${base}/contents/recepty/hlavni-jidla/kure-na-smetane.md`,
      `POST ${base}/pulls`,
    ]);
    expect(calls[2]!.body).toEqual({ ref: 'refs/heads/recept/kure-na-smetane', sha: 'abc123' });
    expect(calls[0]!.headers.Authorization).toBe('Bearer gh-secret-token');
    expect(calls[0]!.headers['Content-Type']).toBe('application/json');
    const put = calls[3]!.body as { message: string; content: string; branch: string };
    expect(put.message).toBe('Add recipe: Kuře na smetaně');
    expect(put.branch).toBe('recept/kure-na-smetane');
    const pr = calls[4]!.body as { title: string; head: string; base: string; body: string };
    expect(pr.title).toBe('Nový recept: Kuře na smetaně');
    expect(pr.head).toBe('recept/kure-na-smetane');
    expect(pr.base).toBe('main');
    expect(pr.body).toContain('uživatele octocat');
  });

  it('uses the stav argument over the markdown and sets nakup_hash', async () => {
    const calls = stubFetch(happy);
    await proposeRecipe(makeDeps(), { markdown: MARKDOWN, slug: 'kure-na-smetane', category: 'hlavni-jidlo', stav: 'novinka', actor });
    const put = calls[3]!.body as { content: string };
    const content = Buffer.from(put.content, 'base64').toString('utf8');
    expect(content).toContain('stav: novinka');
    expect(content).not.toContain('stav: overeno');
    expect(content).toMatch(/nakup_hash: [0-9a-f]{40}/);
    const tried = stubFetch(happy);
    await proposeRecipe(makeDeps(), { markdown: MARKDOWN.replace('stav: overeno', 'stav: novinka'), slug: 'kure-na-smetane', category: 'hlavni-jidlo', stav: 'overeno', actor });
    const triedContent = Buffer.from((tried[3]!.body as { content: string }).content, 'base64').toString('utf8');
    expect(triedContent).toContain('stav: overeno');
    expect(content.endsWith('# Kuře na smetaně\n\n### Ingredience\n\n- **500 g kuřecích prsou**\n- **200 ml smetany**\n\n### Příprava před vařením\n\n- [ ] Nakrájejte maso.\n\n### Postup\n\n1. Opečte maso.\n2. Přidejte smetanu.\n')).toBe(true);
  });

  it('throws conflict when the recipe exists', async () => {
    stubFetch((call) => (call.method === 'GET' && call.url.includes('/contents/') ? json(200, {}) : happy(call)));
    const err = await proposeRecipe(makeDeps(), { markdown: MARKDOWN, slug: 'kure-na-smetane', category: 'hlavni-jidlo', stav: 'novinka', actor }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpError);
    expect((err as OpError).code).toBe('conflict');
    expect((err as OpError).message).toBe('Recipe kure-na-smetane already exists');
  });

  it('throws conflict when the slug exists in any category before calling GitHub', async () => {
    const calls = stubFetch(happy);
    const err = await proposeRecipe(makeDeps(['kure-na-smetane']), { markdown: MARKDOWN, slug: 'kure-na-smetane', category: 'hlavni-jidlo', stav: 'novinka', actor }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpError);
    expect((err as OpError).code).toBe('conflict');
    expect((err as OpError).message).toBe('Recipe kure-na-smetane already exists');
    expect(calls).toHaveLength(0);
  });

  it('puts the file in the folder of its category', async () => {
    const calls = stubFetch(happy);
    const markdown = `---
stav: overeno
porce: 2
---

# Polévka

### Ingredience

- **1 l vývaru**

### Příprava před vařením

- [ ] Ohřejte vývar.

### Postup

1. Uvařte.
`;
    const result = await proposeRecipe(makeDeps(), { markdown, slug: 'polevka', category: 'polevka', stav: 'novinka', actor });
    expect(result.ok).toBe(true);
    expect(result.path).toBe('recepty/polevky/polevka.md');
    expect(calls[0]!.url).toBe('https://api.github.com/repos/owner/recipes/contents/recepty/polevky/polevka.md?ref=main');
    const content = Buffer.from((calls[3]!.body as { content: string }).content, 'base64').toString('utf8');
    expect(content.startsWith('---\nstav: novinka\nporce: 2\n---\n')).toBe(true);
  });

  it('accepts a napoj without adding nakup_hash', async () => {
    const calls = stubFetch(happy);
    const markdown = MARKDOWN.replace(/^---\n[\s\S]*?\n---\n/, '---\nstav: overeno\nporce: 2\n---\n');
    const result = await proposeRecipe(makeDeps(), { markdown, slug: 'caj', category: 'napoj', stav: 'novinka', actor });
    expect(result.ok).toBe(true);
    expect(result.path).toBe('recepty/napoje/caj.md');
    const content = Buffer.from((calls[3]!.body as { content: string }).content, 'base64').toString('utf8');
    expect(content).not.toContain('nakup');
  });

  it('rejects fields the category does not use', async () => {
    const calls = stubFetch(happy);
    const result = await proposeRecipe(makeDeps(), { markdown: MARKDOWN, slug: 'kure-na-smetane', category: 'napoj', stav: 'novinka', actor });
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.message)).toContain('field bilkovina is not used for napoj');
    expect(calls).toHaveLength(0);
  });

  it('retries a taken branch with -2', async () => {
    let refAttempts = 0;
    const calls = stubFetch((call) => {
      if (call.method === 'POST' && call.url.endsWith('/git/refs')) {
        refAttempts++;
        return refAttempts === 1 ? json(422, { message: 'Reference already exists' }) : json(201, {});
      }
      return happy(call);
    });
    const result = await proposeRecipe(makeDeps(), { markdown: MARKDOWN, slug: 'kure-na-smetane', category: 'hlavni-jidlo', stav: 'novinka', actor });
    expect(result.branch).toBe('recept/kure-na-smetane-2');
    const refBodies = calls.filter((c) => c.url.endsWith('/git/refs')).map((c) => (c.body as { ref: string }).ref);
    expect(refBodies).toEqual(['refs/heads/recept/kure-na-smetane', 'refs/heads/recept/kure-na-smetane-2']);
  });

  it('gives up after -5 with a conflict', async () => {
    stubFetch((call) => (call.method === 'POST' && call.url.endsWith('/git/refs') ? json(422, {}) : happy(call)));
    await expect(proposeRecipe(makeDeps(), { markdown: MARKDOWN, slug: 'kure-na-smetane', category: 'hlavni-jidlo', stav: 'novinka', actor })).rejects.toThrow('Branch name taken');
  });

  it('maps other GitHub failures to upstream without the token', async () => {
    stubFetch((call) => (call.method === 'PUT' ? json(500, {}) : happy(call)));
    const err = (await proposeRecipe(makeDeps(), { markdown: MARKDOWN, slug: 'kure-na-smetane', category: 'hlavni-jidlo', stav: 'novinka', actor }).catch((e: unknown) => e)) as OpError;
    expect(err.code).toBe('upstream');
    expect(err.message).toBe('GitHub 500 on create file');
    expect(err.message).not.toContain('gh-secret-token');
  });

  it('rejects an invalid slug without fetching', async () => {
    const calls = stubFetch(happy);
    const result = await proposeRecipe(makeDeps(), { markdown: MARKDOWN, slug: '../Kuře', category: 'hlavni-jidlo', stav: 'novinka', actor });
    expect(result.ok).toBe(false);
    expect(result.issues[0]!.message).toBe('invalid slug (use lowercase ASCII words joined by hyphens)');
    expect(result.prUrl).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('returns lint errors without fetching', async () => {
    const calls = stubFetch(happy);
    const broken = MARKDOWN.replace('### Postup\n\n1. Opečte maso.\n2. Přidejte smetanu.\n', '');
    const result = await proposeRecipe(makeDeps(), { markdown: broken, slug: 'kure-na-smetane', category: 'hlavni-jidlo', stav: 'novinka', actor });
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.level === 'error' && i.message === 'missing section ### Postup')).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it('reports missing frontmatter without fetching', async () => {
    const calls = stubFetch(happy);
    const result = await proposeRecipe(makeDeps(), { markdown: '# Jen nadpis\n', slug: 'jen-nadpis', category: 'hlavni-jidlo', stav: 'novinka', actor });
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([{ slug: 'jen-nadpis', level: 'error', message: 'missing frontmatter' }]);
    expect(calls).toHaveLength(0);
  });
});

describe('proposeRecipe with a pantry list', () => {
  const propose = async (pantry: () => Promise<string | null>) => {
    const calls = stubFetch(happy);
    const deps = makeDeps();
    deps.recipes.pantry = pantry;
    const markdown = MARKDOWN.replace(
      '  - smetana ke šlehání | 200 ml\n',
      '  - máslo | 30 g\n  - pepř černý | nebio\n  - citrony | 2 ks | spiz\n  - smetana ke šlehání | 200 ml\n',
    );
    const result = await proposeRecipe(deps, { markdown, slug: 'kure', category: 'hlavni-jidlo', stav: 'novinka', actor });
    const put = calls.find((c) => c.method === 'PUT')!.body as { content: string };
    const content = Buffer.from(put.content, 'base64').toString('utf8');
    return { result, nakup: content.split('\n').filter((l) => l.startsWith('  - ')).map((l) => l.slice(4)) };
  };

  it('marks the shopping list by the current pantry', async () => {
    const { result, nakup } = await propose(async () => '# Spíž\n\n- máslo\n- černý pepř\n');
    expect(nakup).toEqual([
      'kuřecí prsa | 500 g', 'máslo | 30 g | spiz', 'pepř černý | nebio | spiz', 'citrony | 2 ks', 'smetana ke šlehání | 200 ml',
    ]);
    expect(result).toMatchObject({ ok: true, pantry: ['máslo', 'pepř černý'], toBuy: ['kuřecí prsa', 'citrony', 'smetana ke šlehání'] });
  });

  it.each([
    ['a missing list', async () => null],
    ['an empty list', async () => '# Spíž\n'],
    ['a list that cannot be read', async () => { throw new Error('GitHub 502'); }],
  ])('keeps the marks of the recipe with %s', async (_name, pantry) => {
    const { result, nakup } = await propose(pantry);
    expect(result.ok).toBe(true);
    expect(result.pantry).toBeUndefined();
    expect(nakup).toContain('máslo | 30 g');
    expect(nakup).toContain('citrony | 2 ks | spiz');
  });
});
