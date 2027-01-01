import { describe, expect, it, vi } from 'vitest';
import { AUTHORIZE_URL, REGISTER_URL, SECRET_NAME, TOKEN_URL, type RohlikAuth } from '../../src/rohlik/auth.js';
import { PENDING_SECRET, WebLoginError, finishWebLogin, startWebLogin } from '../../src/rohlik/webLogin.js';

const NOW = Date.parse('2026-11-28T12:00:00Z');

class Repo {
  store = new Map<string, { value: string; version: number }>();
  async getSecret(name: string) {
    return this.store.get(name) ?? null;
  }
  async putSecret(name: string, value: string, expectedVersion: number | null) {
    const cur = this.store.get(name);
    if ((cur?.version ?? null) !== expectedVersion) return false;
    this.store.set(name, { value, version: (cur?.version ?? 0) + 1 });
    return true;
  }
}

const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

function rohlik(opts: { sub?: string; tokenStatus?: number } = {}) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u === REGISTER_URL) return new Response(JSON.stringify({ client_id: 'cid-web' }), { status: 201 });
    if (u === TOKEN_URL) {
      const body = new URLSearchParams(String(init?.body));
      if (opts.tokenStatus) return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: opts.tokenStatus });
      return new Response(
        JSON.stringify({
          access_token: `at-${body.get('code')}`,
          refresh_token: 'rt-new',
          expires_in: 28800,
          id_token: jwt({ sub: opts.sub ?? 'u1', email: 'marek@example.com' }),
        }),
        { status: 200 },
      );
    }
    throw new Error(`unexpected fetch ${u}`);
  });
}

const stored = (repo: Repo) => JSON.parse(repo.store.get(SECRET_NAME)!.value) as RohlikAuth;
const callback = (authorizeUrl: string, code = 'c1') =>
  `http://localhost:53682/callback?code=${code}&state=${new URL(authorizeUrl).searchParams.get('state')}`;

async function started(opts: { sub?: string; tokenStatus?: number } = {}) {
  const repo = new Repo();
  const fetchFn = rohlik(opts) as unknown as typeof fetch;
  const { authorizeUrl } = await startWebLogin(repo, { fetchFn, now: () => NOW });
  return { repo, fetchFn, authorizeUrl };
}

const code = async (p: Promise<unknown>) => ((await p.catch((e: unknown) => e)) as WebLoginError).code;

describe('startWebLogin', () => {
  it('registers a client and returns a PKCE sign-in URL with the loopback redirect', async () => {
    const { repo, authorizeUrl } = await started();
    const u = new URL(authorizeUrl);
    expect(`${u.origin}${u.pathname}`).toBe(AUTHORIZE_URL);
    expect(u.searchParams.get('client_id')).toBe('cid-web');
    expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:53682/callback');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    const pending = JSON.parse(repo.store.get(PENDING_SECRET)!.value);
    expect(pending.state).toBe(u.searchParams.get('state'));
    expect(pending.used).toBe(false);
    expect(authorizeUrl).not.toContain(pending.verifier);
  });
});

describe('finishWebLogin', () => {
  it('exchanges the pasted code and stores the token with its identity', async () => {
    const { repo, fetchFn, authorizeUrl } = await started();
    const r = await finishWebLogin(repo, `  ${callback(authorizeUrl)}  `, { fetchFn, now: () => NOW });
    expect(r.email).toBe('marek@example.com');
    const a = stored(repo);
    expect(a).toMatchObject({ clientId: 'cid-web', accessToken: 'at-c1', refreshToken: 'rt-new', identity: { sub: 'u1' } });
  });

  it('accepts the address without the scheme', async () => {
    const { repo, fetchFn, authorizeUrl } = await started();
    await finishWebLogin(repo, callback(authorizeUrl).replace('http://', ''), { fetchFn, now: () => NOW });
    expect(stored(repo).accessToken).toBe('at-c1');
  });

  it('is single use', async () => {
    const { repo, fetchFn, authorizeUrl } = await started();
    await finishWebLogin(repo, callback(authorizeUrl), { fetchFn, now: () => NOW });
    expect(await code(finishWebLogin(repo, callback(authorizeUrl, 'c2'), { fetchFn, now: () => NOW }))).toBe('no_pending');
  });

  it('rejects a wrong state without using up the login', async () => {
    const { repo, fetchFn, authorizeUrl } = await started();
    const bad = 'http://localhost:53682/callback?code=c1&state=other';
    expect(await code(finishWebLogin(repo, bad, { fetchFn, now: () => NOW }))).toBe('state_mismatch');
    await finishWebLogin(repo, callback(authorizeUrl), { fetchFn, now: () => NOW });
    expect(stored(repo).accessToken).toBe('at-c1');
  });

  it('rejects an expired login, foreign addresses, a denial and no pending login', async () => {
    const { repo, fetchFn, authorizeUrl } = await started();
    const late = () => NOW + 16 * 60 * 1000;
    expect(await code(finishWebLogin(repo, callback(authorizeUrl), { fetchFn, now: late }))).toBe('expired');
    expect(await code(finishWebLogin(repo, 'https://evil.example/callback?code=a&state=b', { fetchFn, now: () => NOW }))).toBe(
      'invalid_url',
    );
    expect(await code(finishWebLogin(repo, 'not a url at all', { fetchFn, now: () => NOW }))).toBe('invalid_url');
    expect(
      await code(finishWebLogin(repo, 'http://localhost:53682/callback?error=access_denied', { fetchFn, now: () => NOW })),
    ).toBe('rohlik_denied');
    expect(await code(finishWebLogin(new Repo(), callback(authorizeUrl), { fetchFn, now: () => NOW }))).toBe('no_pending');
  });

  it('reports a failed code exchange', async () => {
    const { repo, fetchFn, authorizeUrl } = await started({ tokenStatus: 400 });
    expect(await code(finishWebLogin(repo, callback(authorizeUrl), { fetchFn, now: () => NOW }))).toBe('exchange_failed');
  });

  it('refuses a different Rohlík account than the connected one', async () => {
    const { repo, fetchFn, authorizeUrl } = await started({ sub: 'intruder' });
    const prev = { clientId: 'old', accessToken: 'a', refreshToken: 'r', expiresAt: '', obtainedAt: '', identity: { sub: 'u1', email: null } };
    repo.store.set(SECRET_NAME, { value: JSON.stringify(prev), version: 5 });
    expect(await code(finishWebLogin(repo, callback(authorizeUrl), { fetchFn, now: () => NOW }))).toBe('identity_mismatch');
    expect(stored(repo).clientId).toBe('old');
  });

  it('the email-link path refuses to replace a token whose account is unknown', async () => {
    const { repo, fetchFn, authorizeUrl } = await started();
    repo.store.set(SECRET_NAME, { value: JSON.stringify({ clientId: 'old' }), version: 31 });
    const p = finishWebLogin(repo, callback(authorizeUrl), { fetchFn, now: () => NOW, requireKnownIdentity: true });
    expect(await code(p)).toBe('first_login');
    expect(stored(repo).clientId).toBe('old');
  });

  it('burns the verifier once the login is used', async () => {
    const { repo, fetchFn, authorizeUrl } = await started();
    await finishWebLogin(repo, callback(authorizeUrl), { fetchFn, now: () => NOW });
    expect(JSON.parse(repo.store.get(PENDING_SECRET)!.value)).toMatchObject({ used: true, verifier: '' });
  });

  it('replaces a token that has no identity yet', async () => {
    const { repo, fetchFn, authorizeUrl } = await started();
    repo.store.set(SECRET_NAME, { value: JSON.stringify({ clientId: 'old' }), version: 31 });
    await finishWebLogin(repo, callback(authorizeUrl), { fetchFn, now: () => NOW });
    expect(stored(repo).clientId).toBe('cid-web');
    expect(repo.store.get(SECRET_NAME)!.version).toBe(32);
  });
});
