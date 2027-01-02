import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionKind, ActionTarget } from '../../src/types.js';
import { signToken } from '../../src/links/token.js';
import { makeDeps, TEST_CONFIG, type FakeEnv } from '../helpers/fakes.js';

let env: FakeEnv;

vi.mock('../../src/deps.js', () => ({
  createDeps: () => ({ ...env.deps, secrets: {} }),
}));

const { GET, POST } = await import('../../api/a.js');

const LIST = '# Spíž\n\n## Koření\n\n- sůl\n';
const OFFERED = ['garam masala', 'worcesterská omáčka', 'kimchi'];

/** GitHub with one file on main. `race` runs before a write is judged, like someone else's commit. */
function github(opts: { race?: () => void; status?: number } = {}) {
  const file = { raw: LIST, version: 1 };
  const writes: { url: string; body: { branch: string; message: string; sha: string; content: string } }[] = [];
  env.recipes.pantry = async () => file.raw;
  const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
    if ((init.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify({ sha: `v${file.version}`, content: Buffer.from(file.raw, 'utf8').toString('base64') }));
    }
    if (opts.status) return new Response('{}', { status: opts.status });
    const body = JSON.parse(init.body as string);
    opts.race?.();
    if (body.sha !== `v${file.version}`) return new Response('{}', { status: 409 });
    writes.push({ url, body });
    file.raw = Buffer.from(body.content, 'base64').toString('utf8');
    file.version += 1;
    return new Response('{}');
  });
  vi.stubGlobal('fetch', fetchFn);
  return { file, writes, fetchFn };
}

const nonce = 'nonce-pantry';
let planId: string;

function request(method: 'GET' | 'POST', query = '', over: { kind?: ActionKind; target?: ActionTarget; exp?: number } = {}): Request {
  const token = signToken(
    { kind: over.kind ?? 'pantry', planId, target: over.target ?? 'all', nonce, exp: over.exp ?? Date.parse('2026-11-08T22:59:59Z') / 1000 },
    TEST_CONFIG.linkSigningKey,
  );
  return new Request(`https://mp.example.com/api/a?token=${token}${query}`, { method });
}
const add = (name: string) => POST(request('POST', `&add=${encodeURIComponent(name)}`));
const count = (html: string, what: string) => html.split(what).length - 1;

beforeEach(async () => {
  env = makeDeps({ now: '2026-11-03T17:30:00Z' });
  const { plan } = await env.repo.claimPlan('2026-11-02');
  planId = plan.id;
  await env.repo.createAction({ nonce, kind: 'pantry', planId, target: 'all' });
  await env.repo.finishAction(nonce, { offered: OFFERED });
  await env.repo.recordBought(OFFERED.map((query, i) => ({ query, productId: i + 1, productName: query })));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the pantry link', () => {
  it('only shows the offer when it is opened, as often as needed', async () => {
    const gh = github();
    for (let i = 0; i < 2; i++) {
      const res = await GET(request('GET', '&add=kimchi'));
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('Co přidat do spíže?');
      expect(count(html, '<form')).toBe(4);
    }
    expect(gh.fetchFn).not.toHaveBeenCalled();
    expect(env.repo.audits).toEqual([]);
  });

  it('adds one ingredient to the end of the list on main', async () => {
    const gh = github();
    const html = await (await add('garam masala')).text();
    expect(count(html, '>Ve spíži<')).toBe(1);
    expect(gh.file.raw).toBe(`${LIST}- garam masala\n`);
    expect(gh.writes).toHaveLength(1);
    expect(gh.writes[0]!.url).toBe('https://api.github.com/repos/owner/recipes/contents/recepty/_spiz.md');
    expect(gh.writes[0]!.body).toMatchObject({ branch: 'main', sha: 'v1' });
    expect(env.repo.bought.get('garam masala')!.inPantryAt).not.toBeNull();
    expect(env.repo.bought.get('kimchi')!.inPantryAt).toBeNull();
    expect(env.repo.audits.at(-1)).toMatchObject({ tool: 'add_to_pantry_list', ok: true, params: { add: ['garam masala'] } });
  });

  it('writes a second tap on the same ingredient only once', async () => {
    const gh = github();
    await add('garam masala');
    const res = await add('garam masala');
    expect(res.status).toBe(200);
    expect(gh.writes).toHaveLength(1);
  });

  it('adds everything that still waits with one write, and a second tap changes nothing', async () => {
    const gh = github();
    await add('kimchi');
    const html = await (await POST(request('POST', '&all=1'))).text();
    expect(count(html, '>Ve spíži<')).toBe(3);
    expect(html).not.toContain('<form');
    expect(gh.file.raw).toBe(`${LIST}- kimchi\n- garam masala\n- worcesterská omáčka\n`);
    expect(gh.writes).toHaveLength(2);
    expect((await POST(request('POST', '&all=1'))).status).toBe(200);
    expect(gh.writes).toHaveLength(2);
  });

  it('keeps both of two quick taps', async () => {
    const gh = github();
    const [a, b] = await Promise.all([add('garam masala'), add('kimchi')]);
    expect([a!.status, b!.status]).toEqual([200, 200]);
    expect(gh.file.raw.split('\n').filter((l) => l.startsWith('- ')).sort()).toEqual(['- garam masala', '- kimchi', '- sůl']);
  });

  it('keeps an edit made in the meantime and gives up when the list keeps changing', async () => {
    let edits = 0;
    const gh = github({
      race: () => {
        if (edits++ > 0) return;
        gh.file.raw = '# Spíž\n\n## Koření\n\n- pepř\n- sůl\n';
        gh.file.version += 1;
      },
    });
    expect((await add('kimchi')).status).toBe(200);
    expect(gh.file.raw).toBe('# Spíž\n\n## Koření\n\n- pepř\n- sůl\n- kimchi\n');

    const busy = github({ race: () => void (busy.file.version += 1) });
    expect((await add('garam masala')).status).toBe(409);
    expect(busy.writes).toEqual([]);
  });

  it('accepts only what this email offered', async () => {
    const gh = github();
    for (const query of ['&add=kaviar', '&add=', '', '&all=1&add=kimchi', '&all=0', '&again=1', '&pantry=kimchi']) {
      expect((await POST(request('POST', query))).status).toBe(400);
    }
    expect(gh.fetchFn).not.toHaveBeenCalled();
  });

  it('rejects an expired or changed link and a link that belongs to another action', async () => {
    const gh = github();
    const statuses = [
      await POST(request('POST', '&all=1', { exp: Date.parse('2026-11-01') / 1000 })),
      await POST(new Request(request('POST').url.replace(/\.[^.]+$/, '.AAAA') + '&all=1', { method: 'POST' })),
      await POST(request('POST', '&all=1', { kind: 'cart' })),
      await POST(request('POST', '&all=1', { target: 'thu' })),
    ].map((r) => r.status);
    expect(statuses).toEqual([403, 403, 404, 404]);
    expect(gh.fetchFn).not.toHaveBeenCalled();
  });

  it('never starts a list that is missing or empty', async () => {
    const gh = github();
    gh.file.raw = '# Spíž\n';
    expect((await add('kimchi')).status).toBe(409);
    env.recipes.pantry = async () => null;
    expect((await GET(request('GET'))).status).toBe(409);
    expect(gh.writes).toEqual([]);
  });

  it('says so when GitHub refuses the write, without the token', async () => {
    github({ status: 403 });
    const res = await add('kimchi');
    expect(res.status).toBe(502);
    expect(await res.text()).toContain('Seznam spíže se teď nepodařilo načíst nebo uložit.');
    expect(JSON.stringify(env.mailer.sent)).not.toContain('gh-test');
    expect(env.repo.bought.get('kimchi')!.inPantryAt).toBeNull();
  });
});
