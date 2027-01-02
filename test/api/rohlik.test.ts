import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signConnectToken } from '../../src/links/connectToken.js';
import { REGISTER_URL, SECRET_NAME, TOKEN_URL } from '../../src/rohlik/auth.js';
import { makeDeps, type FakeEnv } from '../helpers/fakes.js';

let env: FakeEnv;
vi.mock('../../src/deps.js', () => ({ createDeps: () => env.deps }));
const { GET, POST } = await import('../../api/rohlik.js');

const BASE = 'https://mp.example.com/api/rohlik';
const token = () => signConnectToken(env.deps.config.linkSigningKey, env.deps.now().getTime());
const post = (fields: Record<string, string>) =>
  POST(
    new Request(`${BASE}?op=connect`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    }),
  );

describe('api/rohlik', () => {
  beforeEach(() => {
    env = makeDeps({ now: '2026-11-28T12:00:00Z' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL | Request) => {
        if (String(url) === REGISTER_URL) return new Response(JSON.stringify({ client_id: 'cid-web' }), { status: 201 });
        if (String(url) === TOKEN_URL) {
          const id_token = `h.${Buffer.from(JSON.stringify({ sub: 'u1', email: 'm@example.com' })).toString('base64url')}.s`;
          return new Response(
            JSON.stringify({ access_token: 'at-web', refresh_token: 'rt-web', expires_in: 28800, id_token }),
            { status: 200 },
          );
        }
        throw new Error(`unexpected fetch ${String(url)}`);
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('refuses a missing or forged link', async () => {
    expect((await GET(new Request(`${BASE}?op=connect`))).status).toBe(403);
    expect((await GET(new Request(`${BASE}?op=start&t=abc.def`))).status).toBe(403);
    expect((await post({ t: 'abc.def', url: 'x' })).status).toBe(403);
    expect((await GET(new Request(`${BASE}?op=nope`))).status).toBe(404);
  });

  const withIdentity = () => {
    const cur = JSON.parse(env.repo.secrets.get(SECRET_NAME)!.value);
    env.repo.secrets.set(SECRET_NAME, { value: JSON.stringify({ ...cur, identity: { sub: 'u1', email: null } }), version: 1 });
  };

  it('refuses the email path while the connected account is unknown', async () => {
    const t = token();
    const start = await GET(new Request(`${BASE}?op=start&t=${t}`));
    const state = new URL(start.headers.get('location')!).searchParams.get('state');
    const res = await post({ t, url: `http://localhost:53682/callback?code=c1&state=${state}` });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('První připojení udělejte přes Claude');
    expect(JSON.parse(env.repo.secrets.get(SECRET_NAME)!.value).clientId).toBe('c');
  });

  it('shows the page, redirects to Rohlík and stores the token from the pasted address', async () => {
    withIdentity();
    const t = token();
    const pageRes = await GET(new Request(`${BASE}?op=connect&t=${t}`));
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain(`/rohlik/start?t=${t}`);
    expect(html).toContain('name="url"');

    const start = await GET(new Request(`${BASE}?op=start&t=${t}`));
    expect(start.status).toBe(302);
    const location = new URL(start.headers.get('location')!);
    expect(location.origin).toBe('https://identity.rohlik.cz');

    const pasted = `http://localhost:53682/callback?code=c1&state=${location.searchParams.get('state')}`;
    const done = await post({ t, url: pasted });
    expect(done.status).toBe(200);
    expect(await done.text()).toContain('Přihlášení jako m@example.com');
    expect(JSON.parse(env.repo.secrets.get(SECRET_NAME)!.value)).toMatchObject({ clientId: 'cid-web', accessToken: 'at-web' });
    expect(env.repo.audits.map((a) => a.tool)).toEqual(['reconnect_rohlik', 'finish_rohlik_login']);
    expect(JSON.stringify(env.repo.audits)).not.toContain('c1');
  });

  it('shows the page again with a Czech error for a wrong address', async () => {
    const res = await post({ t: token(), url: 'https://example.com/whatever' });
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain('Tohle není adresa');
    expect(html).toContain('name="url"');
  });
});
