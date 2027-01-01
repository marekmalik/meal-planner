import { describe, expect, it, vi } from 'vitest';
import {
  RohlikReauthRequired,
  SECRET_NAME,
  ensureFresh,
  getAccessToken,
  identityFromIdToken,
  refreshAuth,
  type RohlikAuth,
} from '../../src/rohlik/auth.js';

const NOW = Date.parse('2026-10-25T12:00:00Z');
const now = () => NOW;

class FakeRepo {
  store = new Map<string, { value: string; version: number }>();
  /** When set, the next putSecret simulates a concurrent writer that stored this auth first. */
  raceWith: RohlikAuth | null = null;

  async getSecret(name: string) {
    return this.store.get(name) ?? null;
  }
  async putSecret(name: string, value: string, expectedVersion: number | null) {
    if (this.raceWith) {
      const cur = this.store.get(name);
      this.store.set(name, { value: JSON.stringify(this.raceWith), version: (cur?.version ?? 0) + 1 });
      this.raceWith = null;
    }
    const cur = this.store.get(name);
    if ((cur?.version ?? null) !== expectedVersion) return false;
    this.store.set(name, { value, version: (cur?.version ?? 0) + 1 });
    return true;
  }
}

const auth = (over: Partial<RohlikAuth> = {}): RohlikAuth => ({
  clientId: 'cid',
  accessToken: 'old-access',
  refreshToken: 'old-refresh',
  expiresAt: new Date(NOW + 60 * 60 * 1000).toISOString(),
  obtainedAt: new Date(NOW - 60 * 60 * 1000).toISOString(),
  ...over,
});

const seeded = (a: RohlikAuth) => {
  const repo = new FakeRepo();
  repo.store.set(SECRET_NAME, { value: JSON.stringify(a), version: 1 });
  return repo;
};

const tokenFetch = () =>
  vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
    new Response(JSON.stringify({ access_token: 'new-access', expires_in: 28800 }), { status: 200 }),
  );

describe('getAccessToken', () => {
  it('returns a valid token without fetching', async () => {
    const fetchFn = tokenFetch();
    const token = await getAccessToken(seeded(auth()), { now, fetchFn: fetchFn as unknown as typeof fetch });
    expect(token).toBe('old-access');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refreshes an expired token and writes with CAS', async () => {
    const repo = seeded(auth({ expiresAt: new Date(NOW + 60 * 1000).toISOString() }));
    const fetchFn = tokenFetch();
    const token = await getAccessToken(repo, { now, fetchFn: fetchFn as unknown as typeof fetch });
    expect(token).toBe('new-access');
    const body = new URLSearchParams(String(fetchFn.mock.calls[0]![1]!.body));
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('client_id')).toBe('cid');
    expect(body.get('resource')).toBe('https://mcp.rohlik.cz/mcp');
    const stored = await repo.getSecret(SECRET_NAME);
    expect(stored!.version).toBe(2);
    const parsed = JSON.parse(stored!.value) as RohlikAuth;
    expect(parsed.accessToken).toBe('new-access');
    expect(parsed.refreshToken).toBe('old-refresh');
  });

  it('re-reads after a CAS conflict', async () => {
    const repo = seeded(auth({ expiresAt: new Date(NOW - 1000).toISOString() }));
    repo.raceWith = auth({ accessToken: 'other-access', expiresAt: new Date(NOW + 8 * 3600 * 1000).toISOString() });
    const token = await getAccessToken(repo, { now, fetchFn: tokenFetch() as unknown as typeof fetch });
    expect(token).toBe('other-access');
  });

  it('throws a race error when the re-read token is not valid', async () => {
    const repo = seeded(auth({ expiresAt: new Date(NOW - 1000).toISOString() }));
    repo.raceWith = auth({ accessToken: 'other-access', expiresAt: new Date(NOW - 1000).toISOString() });
    await expect(getAccessToken(repo, { now, fetchFn: tokenFetch() as unknown as typeof fetch })).rejects.toThrow(
      'Rohlík token race; retry',
    );
  });

  it('reports not connected', async () => {
    await expect(getAccessToken(new FakeRepo(), { now })).rejects.toThrow('Rohlík is not connected. Run: mp rohlik login');
  });

  it('surfaces refresh errors without token values', async () => {
    const repo = seeded(auth({ expiresAt: new Date(NOW - 1000).toISOString() }));
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    const err = await getAccessToken(repo, { now, fetchFn: fetchFn as unknown as typeof fetch }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(RohlikReauthRequired);
    expect((err as Error).message).toContain('Rohlík token refresh failed (400): invalid_grant');
    expect((err as Error).message).toContain('reconnect_rohlik');
    expect((err as Error).message).not.toContain('old-refresh');
  });
});

describe('ensureFresh', () => {
  it('reports not connected, fresh, and refreshed', async () => {
    const fetchFn = tokenFetch() as unknown as typeof fetch;
    expect(await ensureFresh(new FakeRepo(), { now, fetchFn })).toBe('not_connected');
    expect(await ensureFresh(seeded(auth()), { now, fetchFn })).toBe('fresh');
    const old = seeded(auth({ obtainedAt: new Date(NOW - 25 * 3600 * 1000).toISOString() }));
    expect(await ensureFresh(old, { now, fetchFn })).toBe('refreshed');
  });
});

const jwt = (claims: Record<string, unknown>) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

describe('identity', () => {
  it('reads sub and email from an id_token', () => {
    expect(identityFromIdToken(jwt({ sub: 'u1', email: 'a@b.cz' }))).toEqual({ sub: 'u1', email: 'a@b.cz' });
    expect(identityFromIdToken(jwt({ sub: 'u1' }))).toEqual({ sub: 'u1', email: null });
    expect(identityFromIdToken(jwt({ email: 'a@b.cz' }))).toBeNull();
    expect(identityFromIdToken('garbage')).toBeNull();
    expect(identityFromIdToken(undefined)).toBeNull();
  });

  it('keeps the identity across refreshes', async () => {
    const identity = { sub: 'u1', email: 'a@b.cz' };
    const next = await refreshAuth(auth({ identity }), tokenFetch() as unknown as typeof fetch);
    expect(next.identity).toEqual(identity);
    expect(next.accessToken).toBe('new-access');
  });
});
